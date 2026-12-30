/**
 * Round 16 capability regressions: isolated subagent merge, model memory topics,
 * durable tasks + wake lock, structured hooks, and skill supporting files.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, stat, utimes, symlink } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

import {
  runSubagentBatch, createTaskManager, cleanupOrphanWorktrees,
} from '../lib/subagent-runner.mjs';
import { runTool } from '../lib/tools.mjs';
import {
  autoMemoryDir, readMemoryTopic, loadMemoryV2, TOPIC_LIMIT_BYTES,
} from '../lib/auto-memory.mjs';
import { projectInstructions, applyProjectInstructions } from '../lib/project-context.mjs';
import { compactInPlace } from '../lib/context.mjs';
import { loadHooks, runPreHooks, runPostHooksResult } from '../lib/hooks.mjs';
import { readSkillByName, formatSkillResult, resolveSkillSlash } from '../lib/skills.mjs';
import {
  isTermuxEnv, wakeLockSetting, withWakeLock, startWakeLock, stopWakeLock,
} from '../lib/wake-lock.mjs';
import { turn } from '../bin/termux-code.mjs';

const tmp = () => mkdtemp(path.join(os.tmpdir(), 'tc-r16-'));
const policy = { hookMs: 3_000, hookMaxMs: 5_000 };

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

async function writeHookScript(root, name, source) {
  const dir = path.join(root, '.termux-code', 'hooks');
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, name);
  await writeFile(file, source);
  return `node .termux-code/hooks/${name}`;
}

async function writeSettingsHooks(root, hooks) {
  await mkdir(path.join(root, '.termux-code'), { recursive: true });
  await writeFile(path.join(root, '.termux-code', 'settings.json'), JSON.stringify({ hooks }));
}

test('round16: isolated subagent writes two files into the parent and reports a clash without losing either side', async () => {
  const root = await makeRepo();
  try {
    const batch = await runSubagentBatch({
      jobs: [{ prompt: 'create two files' }, { prompt: 'clash on base' }],
      root, concurrency: 1, worktrees: true,
      runOne: async (job, meta) => {
        if (job.index === 0) {
          await writeFile(path.join(meta.isolated, 'new-one.txt'), 'one\n');
          await writeFile(path.join(meta.isolated, 'new-two.txt'), 'two\n');
        } else {
          await writeFile(path.join(meta.isolated, 'base.txt'), 'subagent base\n');
          await writeFile(path.join(root, 'base.txt'), 'parent base\n');
        }
        return `done ${job.index}`;
      },
    });
    assert.equal(batch.results.length, 2);
    assert.equal(await readFile(path.join(root, 'new-one.txt'), 'utf8'), 'one\n');
    assert.equal(await readFile(path.join(root, 'new-two.txt'), 'utf8'), 'two\n');
    assert.ok(batch.results[0].worktreeMerged.includes('new-one.txt'));
    assert.ok(batch.results[0].worktreeMerged.includes('new-two.txt'));
    assert.equal(batch.results[0].worktreeKept, false);
    await assert.rejects(stat(batch.results[0].worktree));
    assert.deepEqual(batch.results[1].worktreeConflicts, ['base.txt']);
    assert.equal(batch.results[1].worktreeKept, true);
    assert.equal(await readFile(path.join(root, 'base.txt'), 'utf8'), 'parent base\n');
    const kept = batch.results[1].worktree;
    assert.equal(await readFile(path.join(kept, 'base.txt'), 'utf8'), 'subagent base\n');
    assert.match(batch.results[1].worktreeWarning, /conflicts.*not merged.*base\.txt/);
    assert.match(String(batch.results[1].worktreeWarning), new RegExp(kept.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&')));
    await rm(kept, { recursive: true, force: true });
    await rm(batch.results[0].worktree, { recursive: true, force: true }).catch(() => {});
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('round16: orphan worktrees are cleaned on startup and fresh ones are left alone', async () => {
  const root = await makeRepo();
  const base = await tmp();
  try {
    const oldDir = path.join(base, 'orphan-old');
    const freshDir = path.join(base, 'fresh-keep');
    await mkdir(oldDir, { recursive: true });
    await mkdir(freshDir, { recursive: true });
    await writeFile(path.join(oldDir, 'x.txt'), 'old');
    const old = new Date(Date.now() - 48 * 60 * 60 * 1000);
    await utimes(oldDir, old, old);
    const res = await cleanupOrphanWorktrees(root, { baseDir: base });
    assert.ok(res.removed.includes(oldDir));
    assert.equal(existsSync(oldDir), false);
    assert.equal(existsSync(freshDir), true);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(base, { recursive: true, force: true });
  }
});

test('round16: remember tool reads a bounded topic, saves a fact, and session B sees it after compaction', async () => {
  const root = await tmp();
  const home = await tmp();
  try {
    const dir = autoMemoryDir(root, { home });
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'deploy.md'), 'Deploy uses make ship.\n');
    await writeFile(path.join(dir, 'big.md'), 'z'.repeat(TOPIC_LIMIT_BYTES + 500));

    const topics = await runTool('remember', { action: 'topics' }, { root, home });
    assert.match(topics, /deploy/);
    const read = await runTool('remember', { action: 'read_topic', topic: 'deploy' }, { root, home });
    assert.match(read, /make ship/);
    const big = await runTool('remember', { action: 'read_topic', topic: 'big' }, { root, home });
    assert.match(big, /truncated at 12 KB/);
    assert.ok(big.length < TOPIC_LIMIT_BYTES + 2_000);

    const savedTopic = await runTool('remember', {
      action: 'save', topic: 'release', text: 'Run the smoke test before every release.',
    }, { root, home });
    assert.match(savedTopic, /Saved to topic "release"/);
    const savedMain = await runTool('remember', {
      action: 'save', text: 'Prefer short commits and small diffs.',
    }, { root, home });
    assert.match(savedMain, /Saved to auto memory/);

    // Session B: a fresh app process reads the same project/home.
    const memB = await loadMemoryV2(root, { home, env: {} });
    assert.match(memB.text, /Prefer short commits and small diffs/);
    assert.ok(memB.auto.topics.includes('release'));
    const topicB = await readMemoryTopic(root, 'release', { home });
    assert.equal(topicB.ok, true);
    assert.match(topicB.text, /smoke test/);

    // The fact survives compaction through the re-read callback the CLI uses.
    const noteBefore = await projectInstructions(root, { home, env: {} });
    const messages = [
      { role: 'system', content: 'SYS' },
      { role: 'user', content: 'old message ' + 'x'.repeat(4000) },
      { role: 'assistant', content: 'old answer ' + 'y'.repeat(4000) },
      { role: 'user', content: 'new request' },
    ];
    applyProjectInstructions(messages, 'SYS', noteBefore);
    assert.match(messages[0].content, /Prefer short commits and small diffs/);
    const compacted = await compactInPlace(messages, {
      summarize: async () => 'digest of earlier turns',
      maxChars: 2500, keepChars: 1500, keepTurns: 1,
    });
    assert.ok(compacted, 'compaction should run');
    const noteAfter = await projectInstructions(root, { home, env: {} });
    applyProjectInstructions(messages, 'SYS', noteAfter);
    assert.match(messages[0].content, /Prefer short commits and small diffs/);
    assert.doesNotMatch(JSON.stringify(messages.slice(1)), /x{3000}/);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  }
});

test('round16: durable task registry survives restart, recovers interrupted tasks, resumes and cancels', async () => {
  const root = await tmp();
  const stop = new Promise(() => {});
  try {
    const manager1 = createTaskManager({
      root, worktrees: false,
      runOne: async (job) => { await stop; return `completed ${job.prompt}`; },
    });
    const started = manager1.start({ prompt: 'long persisted job', agent: 'reader' });
    const file = path.join(root, '.termux-code', 'tasks', `${started.id}.json`);
    assert.equal(existsSync(file), true);
    const saved = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(saved.status, 'running');
    assert.equal(saved.promptText, 'long persisted job');

    const doneNotes = [];
    const manager2 = createTaskManager({
      root, worktrees: false,
      runOne: async (job) => `resumed ${job.prompt}`,
      onDone: (task) => doneNotes.push(task),
    });
    const recovered = manager2.get(started.id);
    assert.equal(recovered.status, 'interrupted');
    assert.match(recovered.error, /interrupted/);
    const resumed = manager2.resume(started.id);
    assert.equal(resumed.status, 'running');
    const finished = await manager2.wait(started.id);
    assert.equal(finished.status, 'done');
    assert.equal(finished.summary, 'resumed long persisted job');
    assert.equal(doneNotes[0].summary, 'resumed long persisted job');
    assert.equal(JSON.parse(await readFile(file, 'utf8')).status, 'done');

    const manager3 = createTaskManager({
      root, worktrees: false,
      runOne: async () => { await stop; return 'never finishes'; },
    });
    const toCancel = manager3.start({ prompt: 'cancel me' });
    const cancelled = manager3.cancel(toCancel.id);
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(manager3.get(toCancel.id).status, 'cancelled');
    assert.equal(JSON.parse(await readFile(path.join(root, '.termux-code', 'tasks', `${toCancel.id}.json`), 'utf8')).status, 'cancelled');

    const manager4 = createTaskManager({ root, worktrees: false, runOne: async () => 'unused' });
    assert.equal(manager4.get(toCancel.id).status, 'cancelled');
    assert.equal(manager4.get(started.id).status, 'done');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('round16: wake lock defaults on for Termux, honors off switches, and wraps work safely', async () => {
  assert.equal(isTermuxEnv({ PREFIX: '/data/data/com.termux/files/usr' }), true);
  assert.equal(isTermuxEnv({ TERMUX_VERSION: '0.118.1' }), true);
  assert.equal(isTermuxEnv({}), false);
  assert.equal(wakeLockSetting({}, { TERMUX_VERSION: '0.118' }).enabled, true);
  assert.equal(wakeLockSetting({ wakeLock: false }, { TERMUX_VERSION: '0.118' }).enabled, false);
  assert.equal(wakeLockSetting({}, { TERMUX_VERSION: '0.118', TERMUX_CODE_WAKE_LOCK: 'off' }).enabled, false);
  assert.equal(wakeLockSetting({}, {}).enabled, false);

  const calls = [];
  const execFn = async (cmd, args) => { calls.push([cmd, args]); return { stdout: '', stderr: '' }; };
  const worked = await withWakeLock(async (lock) => {
    assert.equal(lock.acquired, true);
    return 'work-result';
  }, { env: { TERMUX_VERSION: '0.118' }, execFn });
  assert.equal(worked, 'work-result');
  assert.deepEqual(calls, [['termux-wake-lock', []], ['termux-wake-unlock', []]]);

  const survivedMissing = await withWakeLock(async () => 'still-ok', {
    env: { TERMUX_VERSION: '0.118' },
    execFn: async () => { throw new Error('termux-wake-lock not installed'); },
  });
  assert.equal(survivedMissing, 'still-ok');

  calls.length = 0;
  await withWakeLock(async () => 'disabled-work', { env: { TERMUX_VERSION: '0.118' }, config: { wakeLock: false }, execFn });
  assert.deepEqual(calls, []);
  assert.equal(typeof startWakeLock, 'function');
  assert.equal(typeof stopWakeLock, 'function');
});

test('round16: PreToolUse structured output changes checked tool input and adds context; bad output warns and is ignored', async () => {
  const root = await tmp();
  const home = path.join(root, 'home');
  try {
    const good = await writeHookScript(root, 'pre-good.mjs',
      `process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput: { command: 'echo changed' }, additionalContext: 'Use the changed command.' } }));\n`);
    const bad = await writeHookScript(root, 'pre-bad.mjs',
      `process.stdout.write(JSON.stringify({ updatedInput: { command: 42 }, additionalContext: 'bad' }));\n`);
    const broken = await writeHookScript(root, 'pre-broken.mjs', `process.stdout.write('{not-json');\n`);
    const post = await writeHookScript(root, 'post-replace.mjs',
      `process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', result: 'replaced by hook' } }));\n`);
    await writeSettingsHooks(root, {
      PreToolUse: [{ matcher: 'bash', command: good }],
      PostToolUse: [{ matcher: 'bash', command: post }],
    });
    const schema = { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] };
    const args = { command: 'echo original' };
    const pre = await runPreHooks(await loadHooks(root, { home, policy }), { root, tool: 'bash', args, policy, schema });
    assert.equal(pre.blocked, false);
    assert.equal(args.command, 'echo changed');
    assert.equal(pre.args.command, 'echo changed');
    assert.match(pre.context, /Use the changed command/);
    const postResult = await runPostHooksResult(await loadHooks(root, { home, policy }), {
      root, tool: 'bash', args, result: 'original result', policy,
    });
    assert.equal(postResult.replaced, true);
    assert.equal(postResult.result, 'replaced by hook');

    await writeSettingsHooks(root, { PreToolUse: [{ matcher: 'bash', command: bad }] });
    const badArgs = { command: 'echo original' };
    const rejected = await runPreHooks(await loadHooks(root, { home, policy }), { root, tool: 'bash', args: badArgs, policy, schema });
    assert.equal(rejected.blocked, false);
    assert.equal(badArgs.command, 'echo original');
    assert.ok((rejected.warnings || []).some((w) => /updatedInput rejected/.test(w)));

    await writeSettingsHooks(root, { PreToolUse: [{ matcher: 'bash', command: broken }] });
    const ignored = await runPreHooks(await loadHooks(root, { home, policy }), { root, tool: 'bash', args: { command: 'echo original' }, policy, schema });
    assert.equal(ignored.blocked, false);
    assert.ok((ignored.warnings || []).some((w) => /invalid JSON/.test(w)));

    // Exit 2 still blocks and keeps its reason.
    await writeSettingsHooks(root, { PreToolUse: [{ matcher: 'bash', command: 'echo "still blocked" >&2; exit 2' }] });
    const blocked = await runPreHooks(await loadHooks(root, { home, policy }), { root, tool: 'bash', args: { command: 'echo x' }, policy, schema });
    assert.equal(blocked.blocked, true);
    assert.equal(blocked.reason, 'still blocked');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('round16: turn applies PreToolUse input changes and context, and PostToolUse result replacement', async () => {
  const root = await tmp();
  const home = path.join(root, 'home');
  try {
    const pre = await writeHookScript(root, 'pre-turn.mjs',
      `process.stdout.write(JSON.stringify({ updatedInput: { command: 'echo hook-changed' }, additionalContext: 'Hook context for the model.' }));\n`);
    const post = await writeHookScript(root, 'post-turn.mjs',
      `process.stdout.write(JSON.stringify({ result: 'Post hook replaced the tool result.' }));\n`);
    await writeSettingsHooks(root, {
      PreToolUse: [{ matcher: 'bash', command: pre }],
      PostToolUse: [{ matcher: 'bash', command: post }],
    });
    const messages = [{ role: 'system', content: 's' }, { role: 'user', content: 'run a shell command' }];
    const replies = [
      { text: '', toolCalls: [{ id: 'c1', name: 'bash', args: { command: 'echo original' } }],
        assistantMessage: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'bash', arguments: '{"command":"echo original"}' } }] } },
      { text: 'Done.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'Done.' } },
    ];
    let i = 0;
    let seen = null;
    const log = console.log; console.log = () => {};
    try {
      await turn({ id: 't', provider: 'mock', auth: 'none' }, messages, { closed: false, question: (_q, cb) => cb('y') }, root,
        async () => replies[i++] ?? replies[1], {},
        { verify: { enabled: false }, toolRunner: async (name, args) => { seen = { name, args }; return 'tool ran'; } });
    } finally {
      console.log = log;
    }
    assert.deepEqual(seen, { name: 'bash', args: { command: 'echo hook-changed' } });
    const toolMessage = messages.find((m) => m.role === 'tool');
    assert.ok(toolMessage);
    assert.match(toolMessage.content, /Post hook replaced the tool result/);
    assert.match(toolMessage.content, /Hook context for the model/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('round16: skills expose bounded supporting files, owner helpers read and run through tools, and /skill runs them', async () => {
  const root = await tmp();
  const home = await tmp();
  try {
    const ownerDir = path.join(home, '.termux-code', 'skills', 'owner');
    await mkdir(path.join(ownerDir, 'scripts'), { recursive: true });
    await writeFile(path.join(ownerDir, 'SKILL.md'),
      '---\nname: owner\ndescription: Owner helper skill\n---\n# Owner skill\nUse the helper script.');
    await writeFile(path.join(ownerDir, 'scripts', 'hello.js'), `console.log('helper-ok ' + (process.argv[2] || 'none'));\n`);
    await writeFile(path.join(ownerDir, 'big.txt'), 'b'.repeat(25 * 1024));
    await writeFile(path.join(home, 'outside.txt'), 'OUTSIDE SECRET\n');
    await symlink(path.join(home, 'outside.txt'), path.join(ownerDir, 'escape.txt'));

    const direct = await readSkillByName(root, 'owner', { home });
    assert.equal(direct.ok, true);
    assert.ok(direct.supportingFiles.some((f) => f.path === 'scripts/hello.js'));
    assert.ok(!direct.files.includes('escape.txt'));
    const formatted = formatSkillResult(direct);
    assert.match(formatted, /scripts\/hello\.js/);
    assert.match(formatted, /Skill folder:/);
    assert.match(formatted, /Use the helper script/);

    const viaTool = await runTool('read_skill', { name: 'owner', file: 'scripts/hello.js' }, { root, home });
    assert.match(viaTool, /helper-ok/);
    const bounded = await runTool('read_skill', { name: 'owner', file: 'big.txt' }, { root, home });
    assert.match(bounded, /truncated at 20 KB/);
    assert.ok(bounded.length < 22 * 1024);
    const refused = await runTool('read_skill', { name: 'owner', file: '../outside.txt' }, { root, home });
    assert.match(refused, /Could not read supporting file/);

    const script = path.join(ownerDir, 'scripts', 'hello.js');
    const ran = await runTool('bash', { command: `node ${JSON.stringify(script)} from-tool` }, { root, home });
    assert.match(ran, /helper-ok from-tool/);

    const slash = await resolveSkillSlash(root, '/skill owner extra-arg', { home });
    assert.equal(slash.ok, true);
    assert.equal(slash.skill.name, 'owner');
    assert.match(slash.prompt, /Use the helper script/);
    assert.match(slash.prompt, /extra-arg/);
    assert.equal((await resolveSkillSlash(root, '/model owner', { home })).ok, false);
    assert.match((await resolveSkillSlash(root, '/skill missing', { home })).error, /Unknown skill/);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  }
});
