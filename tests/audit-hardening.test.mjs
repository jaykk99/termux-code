/**
 * Audit hardening regressions (2026-12-23): checkpoint oversize/failure
 * reporting, atomic/corrupt state handling, path containment, MCP name
 * ambiguity, isolated subagent worktree visibility, hook statuses, plan step
 * updates and background spawn errors.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { checkpointSnapshot, readTaskCheckpoint, writeTaskCheckpoint, writeTaskCheckpointDetailed, checkpointFailureLine } from '../lib/task-checkpoint.mjs';
import { createCheckpoint, sessionDir } from '../lib/rewind.mjs';
import { autoMemoryFile, readAutoMemory } from '../lib/auto-memory.mjs';
import { expandCommand } from '../lib/commands.mjs';
import { readPluginManifest } from '../lib/plugins.mjs';
import { loadMcpSettings } from '../lib/mcp.mjs';
import { validateServerName } from '../lib/mcp-manager.mjs';
import { runSubagentBatch, formatBatchSummaries } from '../lib/subagent-runner.mjs';
import { parseAgentHooks } from '../lib/subagent-config.mjs';
import { runPreHooks } from '../lib/hooks.mjs';
import { createPlanFile, planInput, readPlanFile } from '../lib/plan-file.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = (prefix = 'tc-audit-') => fs.mkdtemp(path.join(os.tmpdir(), prefix));

test('checkpoint saves an oversize multibyte buildState instead of returning null', async () => {
  const root = await tmp();
  try {
    const record = checkpointSnapshot({ coding: true, changed: true }, {
      prompt: 'Build the thing',
      sessionId: 'oversize-audit',
      stopReason: 'provider_error',
      buildState: {
        plan: Array.from({ length: 200 }, (_, i) => `${'中'.repeat(180)}-${i}`),
        landed: Array.from({ length: 80 }, (_, i) => ({ path: `${'中'.repeat(180)}-${i}.js`, lines: 24 })),
      },
    });
    const result = await writeTaskCheckpointDetailed(root, record);
    assert.equal(result.ok, true, result.error);
    assert.match(result.path, /task-checkpoint-/);
    const saved = await readTaskCheckpoint(root, 'oversize-audit');
    assert.ok(saved, 'checkpoint is readable after shrink');
    assert.equal(saved.sessionId, 'oversize-audit');
    assert.equal(saved.coding, true);
    assert.ok(saved.buildState, 'buildState is kept in bounded form');
    assert.ok(saved.buildState.plan.length <= 24);
    assert.ok(saved.buildState.landed.length <= 12);
    const onDisk = await fs.readdir(path.join(root, '.termux-code'));
    assert.ok(!onDisk.some((name) => name.endsWith('.tmp')), 'no temp files left behind');
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('checkpoint failure reports the exact path and reason, wrapper returns null', async () => {
  const root = await tmp();
  try {
    await fs.writeFile(path.join(root, '.termux-code'), 'not a directory');
    const record = checkpointSnapshot({ coding: true }, { prompt: 'x', sessionId: 'nope', stopReason: 'provider_error' });
    const result = await writeTaskCheckpointDetailed(root, record);
    assert.equal(result.ok, false);
    assert.match(result.path, /task-checkpoint-.*\.json$/);
    assert.match(result.error, /\.termux-code/);
    const line = checkpointFailureLine(result);
    assert.match(line, /I could not save the work at /);
    assert.ok(line.includes(result.path), 'line names the checkpoint path');
    assert.match(line, /continuing with state in memory/);
    assert.equal(await writeTaskCheckpoint(root, record), null);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('rewind does not reuse a corrupted content-addressed blob', async () => {
  const root = await tmp();
  const home = await tmp();
  try {
    await fs.writeFile(path.join(root, 'a.txt'), 'hello blob\n');
    const first = await createCheckpoint({ root, home, sessionId: 'rewind-audit', tool: 'write_file', args: { path: 'a.txt' } });
    assert.equal(first.ok, true, first.reason);
    const hash = first.files[0].hash;
    const blob = path.join(sessionDir('rewind-audit', home), 'blobs', hash);
    await fs.writeFile(blob, 'corrupt\n');
    const second = await createCheckpoint({ root, home, sessionId: 'rewind-audit', tool: 'write_file', args: { path: 'a.txt' } });
    assert.equal(second.ok, true, second.reason);
    assert.equal(await fs.readFile(blob, 'utf8'), 'hello blob\n');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(home, { recursive: true, force: true });
  }
});

test('auto-memory rejects an @import through a symlinked intermediate directory', async () => {
  const root = await tmp();
  const home = await tmp();
  const outside = await tmp();
  try {
    await fs.writeFile(path.join(outside, 'note.md'), 'TOP SECRET OUTSIDE\n');
    await fs.symlink(outside, path.join(root, 'docs'));
    const memory = autoMemoryFile(root, { home });
    await fs.mkdir(path.dirname(memory), { recursive: true });
    await fs.writeFile(memory, '@docs/note.md\n');
    const auto = await readAutoMemory(root, { home, env: {} });
    assert.equal(auto.enabled, true);
    assert.ok(!auto.text.includes('TOP SECRET OUTSIDE'));
    assert.ok(auto.notes.some((n) => /unsafe/.test(n)), auto.notes.join('\n'));
  } finally {
    await Promise.all([root, home, outside].map((d) => fs.rm(d, { recursive: true, force: true })));
  }
});

test('command @include rejects a symlinked directory and keeps the outside file private', async () => {
  const root = await tmp();
  const outside = await tmp();
  try {
    await fs.writeFile(path.join(outside, 'secret.md'), 'TOP SECRET INCLUDE\n');
    await fs.symlink(outside, path.join(root, 'docs'));
    const expanded = await expandCommand({ body: 'before @docs/secret.md after' }, '', { root });
    assert.ok(!expanded.prompt.includes('TOP SECRET INCLUDE'));
    assert.match(expanded.prompt, /\[blocked path: docs\/secret\.md\]/);
  } finally {
    await Promise.all([root, outside].map((d) => fs.rm(d, { recursive: true, force: true })));
  }
});

test('plugin manifest rejects a symlinked commands path that escapes the plugin folder', async () => {
  const plugin = await tmp();
  const outside = await tmp();
  try {
    await fs.writeFile(path.join(outside, 'evil.md'), '---\ndescription: evil\n---\nEVIL\n');
    await fs.symlink(outside, path.join(plugin, 'commands'));
    await fs.writeFile(path.join(plugin, 'plugin.json'), JSON.stringify({ name: 'evil', commands: 'commands' }));
    const read = await readPluginManifest(plugin);
    assert.equal(read.ok, true, read.error);
    assert.deepEqual(read.manifest.commands, []);
    assert.match(read.warnings.join('\n'), /outside the plugin folder/);
  } finally {
    await Promise.all([plugin, outside].map((d) => fs.rm(d, { recursive: true, force: true })));
  }
});

test('MCP server names containing __ or trailing _ are rejected and skipped on load', async () => {
  assert.throws(() => validateServerName('my__server'), /Invalid MCP server name/);
  assert.throws(() => validateServerName('server_'), /Invalid MCP server name/);
  assert.equal(validateServerName('my_server'), 'my_server');
  const root = await tmp();
  const home = await tmp();
  try {
    await fs.writeFile(path.join(root, '.mcp.json'), JSON.stringify({
      mcpServers: {
        'bad__name': { url: 'https://example.com/mcp' },
        'trailing_': { url: 'https://example.com/mcp' },
        'good_name': { url: 'https://example.com/mcp' },
      },
    }));
    const { servers, meta } = await loadMcpSettings(root, { home, config: {} });
    assert.deepEqual(Object.keys(servers), ['good_name']);
    assert.equal(meta.errors.length, 2);
    assert.match(meta.errors.join('\n'), /invalid server name/);
  } finally {
    await Promise.all([root, home].map((d) => fs.rm(d, { recursive: true, force: true })));
  }
});

test('isolated subagent worktree edits are merged into the parent, not silently dropped', async () => {
  const root = await tmp();
  try {
    execFileSync('git', ['init', '-q'], { cwd: root, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root });
    await fs.writeFile(path.join(root, 'README.md'), 'base\n');
    execFileSync('git', ['add', 'README.md'], { cwd: root });
    execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: root });
    const batch = await runSubagentBatch({
      root,
      jobs: [{ prompt: 'write a file' }],
      worktrees: true,
      runOne: async (job, ctx) => {
        await fs.writeFile(path.join(ctx.worktree.path, 'sub-0.txt'), 'work by 0\n');
        return 'done';
      },
    });
    const result = batch.results[0];
    assert.equal(result.ok, true);
    assert.deepEqual(result.worktreeChanges, ['sub-0.txt']);
    assert.deepEqual(result.worktreeMerged, ['sub-0.txt']);
    assert.equal(result.worktreeWarning, null);
    assert.doesNotMatch(formatBatchSummaries(batch), /not merged into the parent workspace/);
    assert.equal(await fs.readFile(path.join(root, 'sub-0.txt'), 'utf8'), 'work by 0\n');
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('subagent hooks string Event:command is parsed and invalid events are rejected', () => {
  const parsed = parseAgentHooks('PreToolUse:/tmp/h.mjs');
  assert.equal(parsed.error, null);
  assert.equal(parsed.hooks.PreToolUse.length, 1);
  assert.equal(parsed.hooks.PreToolUse[0].command, '/tmp/h.mjs');
  assert.equal(parsed.hooks.PreToolUse[0].handler, 'command');
  assert.equal(parseAgentHooks(false).hooks.PreToolUse.length, 0);
  assert.equal(parseAgentHooks(true).hooks, null);
  assert.match(parseAgentHooks('NotAnEvent:true').error, /unknown hook event/);
});

test('runPreHooks returns and reports statusMessage statuses', async () => {
  const root = await tmp();
  const seen = [];
  try {
    const hooks = {
      PreToolUse: [{ matcher: '*', command: 'echo ok', handler: 'command', timeoutMs: 2000, statusMessage: 'checking tool' }],
    };
    const result = await runPreHooks(hooks, { root, tool: 'read_file', args: {}, onStatus: (s) => seen.push(s) });
    assert.equal(result.blocked, false);
    assert.deepEqual(result.statuses, ['checking tool']);
    assert.deepEqual(seen, ['checking tool']);
    assert.equal((result.warnings || []).length, 0);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('planInput /plan check <id> <n> reaches updatePlanStep and preserves Created', async () => {
  const root = await tmp();
  try {
    const plan = await createPlanFile(root, 'First step. Second step.', { id: 'p1', now: new Date('2026-01-02T03:04:05.000Z') });
    assert.equal(plan.ok, true);
    const before = await readPlanFile(root, 'p1');
    const updated = await planInput('/plan check p1 2', root);
    assert.equal(updated.kind, 'updated');
    assert.equal(updated.steps[1].done, true);
    assert.equal(updated.todos[1].status, 'completed');
    const after = await readPlanFile(root, 'p1');
    assert.ok(after.steps[1].done);
    assert.match(after.text, /Created: 2026-01-02T03:04:05\.000Z/);
    assert.ok(before.text.includes('- [ ]'));
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('startBackground handles a missing shell with a clean error, not an unhandled error event', () => {
  const script = `
    import { startBackground } from './lib/background.mjs';
    import { promises as fs } from 'node:fs';
    import os from 'node:os';
    import path from 'node:path';
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-bg-audit-'));
    try {
      let err = null;
      try {
        await startBackground(root, 'echo hi', { env: { ...process.env, PREFIX: '', SHELL: '/nonexistent/shell-audit' } });
      } catch (e) { err = e; }
      if (!err) { console.error('expected error'); process.exit(1); }
      console.log('caught:' + err.message);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  `;
  const out = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: ROOT, encoding: 'utf8', timeout: 15_000,
  });
  assert.equal(out.status, 0, out.stderr || out.stdout);
  assert.match(out.stdout, /caught:.*could not start/);
});
