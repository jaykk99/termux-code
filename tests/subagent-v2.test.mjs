/**
 * Subagents v2: frontmatter fields, disallowedTools, isolated worktrees,
 * concurrent batch with cap 2-3, summaries only, background task manager.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

import { parseAgentMarkdown, toolAllowed, deniedToolMessage, loadAgents, resolveSpawnAgent } from '../lib/agents.mjs';
import { parseSubagentFrontMatter, normalizeSubagentFields, parseSubagentConfig } from '../lib/subagent-config.mjs';
import {
  runSubagentBatch, createTaskManager, formatBatchSummaries, formatTaskList,
  createIsolatedWorktree, cleanupIsolatedWorktree, MAX_SUBAGENT_CONCURRENCY,
} from '../lib/subagent-runner.mjs';
import { runTool } from '../lib/tools.mjs';

const tmp = () => mkdtemp(path.join(os.tmpdir(), 'tc-subv2-'));

function git(cwd, args) {
  return execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
}

async function makeRepo() {
  const root = await tmp();
  git(root, ['init']);
  git(root, ['config', 'user.email', 'test@example.com']);
  git(root, ['config', 'user.name', 'Test']);
  await writeFile(path.join(root, 'base.txt'), 'base\n');
  git(root, ['add', '.']);
  git(root, ['commit', '-m', 'base']);
  return root;
}

test('subagent frontmatter parses all v2 fields', async () => {
  const text = [
    '---',
    'name: reviewer',
    'description: Reviews code safely',
    'tools: Read, Grep',
    'disallowedTools: Bash, write_file',
    'maxTurns: 7',
    'skills: review, testing',
    'mcpServers: [docs, repo]',
    'hooks: true',
    'memory: off',
    'effort: high',
    'background: true',
    'model: dolphin',
    '---',
    'You are the reviewer.',
  ].join('\n');
  assert.equal(parseSubagentFrontMatter(text).fields.maxturns, '7');
  const parsed = parseAgentMarkdown(text, { file: '/x/reviewer.md', scope: 'project' });
  assert.ok(parsed.agent);
  assert.deepEqual(parsed.agent.disallowedTools, ['bash', 'write_file']);
  assert.equal(parsed.agent.maxTurns, 7);
  assert.deepEqual(parsed.agent.skills, ['review', 'testing']);
  assert.deepEqual(parsed.agent.mcpServers, ['docs', 'repo']);
  assert.equal(parsed.agent.hooks, true);
  assert.equal(parsed.agent.memory, 'off');
  assert.equal(parsed.agent.effort, 'high');
  assert.equal(parsed.agent.background, true);
  assert.equal(parsed.agent.model, 'dolphin');

  const defaults = parseAgentMarkdown('---\nname: plain\n---\nBody', { file: '/x/plain.md' }).agent;
  assert.equal(defaults.disallowedTools, null);
  assert.equal(defaults.maxTurns, null);
  assert.deepEqual(defaults.skills, []);
  assert.deepEqual(defaults.mcpServers, []);
  assert.equal(defaults.hooks, null);
  assert.equal(defaults.memory, null);
  assert.equal(defaults.effort, null);
  assert.equal(defaults.background, false);
});

test('subagent-config normalizes bad values safely and parses hooks/memory', () => {
  const n = normalizeSubagentFields({
    maxturns: '9999', effort: 'warp', memory: 'false', hooks: 'false',
    disallowedtools: 'Bash, Read', background: 'no',
  }, { canonicalTool: (t) => (t === 'Bash' ? 'bash' : t === 'Read' ? 'read_file' : t) });
  assert.equal(n.maxTurns, 100);
  assert.equal(n.effort, null);
  assert.equal(n.memory, 'off');
  assert.equal(n.hooks, false);
  assert.deepEqual(n.disallowedTools, ['bash', 'read_file']);
  assert.equal(n.background, false);
  const cfg = parseSubagentConfig('---\nname: bad name!\n---\n');
  assert.ok(cfg.rejected);
  assert.match(cfg.rejected.reason, /invalid agent name/);
  const missingHooks = normalizeSubagentFields({ hooks: 'PreToolUse:/tmp/h.mjs' });
  assert.equal(missingHooks.hooks, 'PreToolUse:/tmp/h.mjs');
});

test('disallowedTools is enforced by toolAllowed and explained by deniedToolMessage', () => {
  const agent = parseAgentMarkdown('---\nname: safe\ntools: read_file, bash\ndisallowedTools: Bash\n---\nBody', { file: '/x/safe.md' }).agent;
  assert.equal(toolAllowed(agent, 'bash'), false, 'disallowed tool is denied even when listed in tools');
  assert.equal(toolAllowed(agent, 'Bash'), false, 'Claude alias is denied too');
  assert.equal(toolAllowed(agent, 'read_file'), true);
  const msg = deniedToolMessage(agent, 'bash');
  assert.match(msg, /disallowed for subagent "safe"/);
});

test('loadAgents exposes v2 fields from project files and project wins', async () => {
  const root = await tmp();
  const home = await tmp();
  try {
    await mkdir(path.join(root, '.termux-code', 'agents'), { recursive: true });
    await writeFile(path.join(root, '.termux-code', 'agents', 'reader.md'), '---\nname: reader\ndescription: reads\ntools: Read\ndisallowedTools: Bash\nmaxTurns: 3\nskills: alpha\nmcpServers: docs\nhooks: false\nmemory: on\neffort: low\nbackground: false\n---\nRead only.');
    const { agents } = await loadAgents(root, { home });
    assert.equal(agents.length, 1);
    assert.equal(agents[0].maxTurns, 3);
    assert.deepEqual(agents[0].skills, ['alpha']);
    assert.deepEqual(agents[0].disallowedTools, ['bash']);
    assert.equal(agents[0].hooks, false);
    assert.equal(resolveSpawnAgent(agents, 'reader').def.name, 'reader');
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  }
});

test('batch runs subagents at the same time in isolated worktrees and returns summaries only', async () => {
  const root = await makeRepo();
  try {
    const seen = [];
    // Parallelism is proven by a barrier, not a wall clock (audit-455):
    // each job blocks until BOTH are inside runOne, so peak >= 2 can only
    // happen if they truly overlap, however slow git subprocesses are.
    // The old elapsed<480ms assert assumed git worktree setup was free
    // and flaked under load. A serial runner hits the barrier timeout
    // and fails the peak assert instead of hanging.
    let active = 0;
    let peak = 0;
    let releaseBarrier;
    const barrier = new Promise((r) => { releaseBarrier = r; });
    const batch = await runSubagentBatch({
      jobs: [
        { prompt: 'job one', agent: 'reader' },
        { prompt: 'job two' },
      ],
      root,
      concurrency: 2,
      worktrees: true,
      runOne: async (job, meta) => {
        seen.push({ job, worktree: meta.worktree, repoRoot: root });
        await writeFile(path.join(meta.isolated, `sub-${job.index}.txt`), `work by ${job.index}\n`);
        active += 1;
        peak = Math.max(peak, active);
        if (active >= 2) releaseBarrier();
        await Promise.race([barrier, new Promise((r) => setTimeout(r, 10_000))]);
        active -= 1;
        return { summary: `summary ${job.index}` };
      },
    });
    assert.equal(batch.results.length, 2);
    assert.deepEqual(batch.summaries, ['summary 0', 'summary 1']);
    assert.equal(batch.concurrency, 2);
    assert.ok(peak >= 2, `both jobs must be inside runOne at once; peak was ${peak}`);
    assert.notEqual(seen[0].worktree.path, seen[1].worktree.path);
    assert.notEqual(seen[0].worktree.path, root);
    assert.equal(seen[0].worktree.kind, 'git-worktree');
    // Worktree edits are merged back into the parent workspace.
    assert.equal(await readFile(path.join(root, 'sub-0.txt'), 'utf8'), 'work by 0\n');
    assert.equal(await readFile(path.join(root, 'sub-1.txt'), 'utf8'), 'work by 1\n');
    // Clean worktrees are removed after the merge.
    await assert.rejects(stat(seen[0].worktree.path), { code: 'ENOENT' });
    await assert.rejects(stat(seen[1].worktree.path), { code: 'ENOENT' });
    const formatted = formatBatchSummaries(batch);
    assert.match(formatted, /Subagent batch: 2 summaries/);
    assert.match(formatted, /summary 0[\s\S]*summary 1/);
    assert.doesNotMatch(formatted, /work by 0/, 'parent must not receive the transcript or file contents');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('batch concurrency is capped at 3 even when more jobs are requested', async () => {
  const root = await tmp();
  try {
    let active = 0;
    let peak = 0;
    const batch = await runSubagentBatch({
      jobs: [1, 2, 3, 4, 5].map((n) => ({ prompt: `job ${n}` })),
      root, concurrency: 9, worktrees: true,
      runOne: async (job) => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 40));
        active -= 1;
        return `summary ${job.index}`;
      },
    });
    assert.equal(MAX_SUBAGENT_CONCURRENCY, 3);
    assert.equal(batch.concurrency, 3);
    assert.ok(peak <= 3, `peak concurrency was ${peak}`);
    assert.equal(batch.results.length, 5);
    assert.ok(batch.results.every((r) => r.kind === 'temp-copy'));
    assert.equal(batch.results[0].worktree.startsWith(root), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('worktree create/cleanup works for git and non-git workspaces', async () => {
  const repo = await makeRepo();
  const plain = await tmp();
  try {
    const wt = await createIsolatedWorktree(repo, 'unit');
    assert.equal(wt.ok, true);
    assert.equal(wt.kind, 'git-worktree');
    await writeFile(path.join(wt.path, 'inside.txt'), 'x');
    await cleanupIsolatedWorktree(wt);
    await assert.rejects(stat(wt.path), { code: 'ENOENT' });
    await writeFile(path.join(plain, 'a.txt'), 'a');
    const copy = await createIsolatedWorktree(plain, 'unit2');
    assert.equal(copy.ok, true);
    assert.equal(copy.kind, 'temp-copy');
    assert.equal(await readFile(path.join(copy.path, 'a.txt'), 'utf8'), 'a');
    await cleanupIsolatedWorktree(copy);
    await assert.rejects(stat(copy.path), { code: 'ENOENT' });
  } finally {
    await rm(repo, { recursive: true, force: true });
    await rm(plain, { recursive: true, force: true });
  }
});

test('background task manager returns at once, lists, waits and delivers results later', async () => {
  const root = await tmp();
  try {
    const done = [];
    let release;
    const gate = new Promise((r) => { release = r; });
    const manager = createTaskManager({
      root, concurrency: 2, worktrees: true,
      runOne: async (job) => { await gate; return `late summary for ${job.prompt}`; },
      onDone: (task) => done.push(task.id),
    });
    const started = manager.start({ prompt: 'slow job', agent: 'reader' });
    assert.match(started.id, /^t-/);
    assert.equal(manager.list().length, 1);
    assert.equal(manager.list()[0].status, 'running');
    assert.equal(manager.pendingCount(), 1);
    assert.equal(manager.drainCompleted().length, 0);
    release();
    const finished = await manager.wait(started.id);
    assert.equal(finished.status, 'done');
    assert.equal(finished.summary, 'late summary for slow job');
    assert.deepEqual(done, [started.id]);
    const delivered = manager.drainCompleted();
    assert.equal(delivered.length, 1);
    assert.equal(delivered[0].id, started.id);
    assert.equal(manager.drainCompleted().length, 0, 'a delivered result is not delivered twice');
    assert.match(formatTaskList(manager.list()), new RegExp(`${started.id} done reader`));
    assert.match(formatTaskList([]), /No subagent tasks yet/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('task tool dispatches batches through spawnBatch and background through spawn', async () => {
  const calls = [];
  const ctx = {
    root: process.cwd(),
    spawnBatch: async (jobs, opts) => { calls.push({ kind: 'batch', jobs, opts }); return 'batch result'; },
    spawn: async (prompt, context, agent, opts) => { calls.push({ kind: 'single', prompt, context, agent, opts }); return 'single result'; },
  };
  const batch = await runTool('task', {
    tasks: [{ prompt: 'a', agent: 'reader' }, { prompt: 'b', context: 'ctx' }],
    background: true,
  }, ctx);
  assert.equal(batch, 'batch result');
  assert.equal(calls[0].kind, 'batch');
  assert.equal(calls[0].jobs.length, 2);
  assert.equal(calls[0].opts.background, true);
  const single = await runTool('task', { prompt: 'one', agent: 'reader', background: true }, ctx);
  assert.equal(single, 'single result');
  assert.equal(calls[1].kind, 'single');
  assert.equal(calls[1].opts.background, true);
});
