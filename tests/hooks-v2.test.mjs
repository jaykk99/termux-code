/**
 * Hooks v2: settings.json, Claude-style events, exact stdin schema, matching,
 * blocking, warnings, timeouts and legacy compatibility.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  buildHookPayload,
  loadHooks,
  loadHooksReport,
  matchTool,
  runHook,
  runPreHooks,
  runPostHooks,
  runPostHooksResult,
  runStopHooks,
  summarizeHooks,
} from '../lib/hooks.mjs';

const tmp = () => mkdtemp(path.join(os.tmpdir(), 'tc-hooks2-'));
const policy = { hookMs: 2_000, hookMaxMs: 5_000 };

async function writeSettings(dir, obj, { user = false } = {}) {
  await mkdir(path.join(dir, '.termux-code'), { recursive: true });
  await writeFile(path.join(dir, '.termux-code', user ? 'settings.json' : 'settings.json'), typeof obj === 'string' ? obj : JSON.stringify(obj));
}

test('buildHookPayload has exactly the documented keys', () => {
  const p = buildHookPayload({ event: 'PreToolUse', sessionId: 's1', cwd: '/w', tool: 'bash', args: { command: 'ls' } });
  assert.deepEqual(Object.keys(p).sort(), [
    'cwd', 'hook_event_name', 'session_id', 'tool_input', 'tool_name', 'tool_response',
  ]);
  assert.equal(p.hook_event_name, 'PreToolUse');
  assert.equal(p.session_id, 's1');
  assert.equal(p.cwd, '/w');
  assert.equal(p.tool_name, 'bash');
  assert.deepEqual(p.tool_input, { command: 'ls' });
  assert.equal(p.tool_response, null);
});

test('the hook receives that JSON on stdin, verbatim', async () => {
  const root = await tmp();
  try {
    await writeSettings(root, {
      hooks: {
        PreToolUse: [{ matcher: 'bash', command: 'cat > hook-stdin.json' }],
      },
    });
    const hooks = await loadHooks(root, { home: path.join(root, 'home'), policy });
    const r = await runPreHooks(hooks, { root, tool: 'bash', args: { command: 'rm -rf x' }, sessionId: 'sess-9', policy });
    assert.equal(r.blocked, false);
    const seen = JSON.parse(await readFile(path.join(root, 'hook-stdin.json'), 'utf8'));
    assert.deepEqual(seen, {
      hook_event_name: 'PreToolUse',
      session_id: 'sess-9',
      cwd: root,
      tool_name: 'bash',
      tool_input: { command: 'rm -rf x' },
      tool_response: null,
    });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('exit 0 allows, exit 2 blocks with stderr, other exits warn', async () => {
  const root = await tmp();
  try {
    await writeSettings(root, {
      hooks: {
        PreToolUse: [
          { matcher: 'bash', command: 'echo "not this one" >&2; exit 2' },
          { matcher: 'write_file', command: 'exit 1' },
          { matcher: 'edit_file', command: 'exit 0' },
        ],
      },
    });
    const hooks = await loadHooks(root, { home: path.join(root, 'h'), policy });
    const blocked = await runPreHooks(hooks, { root, tool: 'bash', args: {}, policy });
    assert.equal(blocked.blocked, true);
    assert.equal(blocked.reason, 'not this one');
    assert.equal(blocked.notes.length, 0);
    const warned = await runPreHooks(hooks, { root, tool: 'write_file', args: {}, policy });
    assert.equal(warned.blocked, false);
    assert.match(warned.notes[0], /exited 1/);
    const allowed = await runPreHooks(hooks, { root, tool: 'edit_file', args: {}, policy });
    assert.deepEqual(allowed, { blocked: false, reason: '', notes: [] });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('matchers support glob, anchored regex, and never match on a bad pattern', () => {
  assert.equal(matchTool('*', 'anything'), true);
  assert.equal(matchTool('write_*', 'write_file'), true);
  assert.equal(matchTool('write_*', 'read_file'), false);
  assert.equal(matchTool('read_?ile', 'read_file'), true);
  assert.equal(matchTool('^(bash|edit_file)$', 'edit_file'), true);
  assert.equal(matchTool('^(bash|edit_file)$', 'bashful'), false);
  assert.equal(matchTool('(', 'bash'), false);
  assert.equal(matchTool('', 'bash'), true);
});

test('a hanging hook is killed at its timeout and leaves no process behind', async () => {
  const root = await tmp();
  try {
    await writeSettings(root, {
      hooks: {
        PreToolUse: [{ matcher: 'bash', command: 'echo $$ > hook-pid; sleep 10', timeoutMs: 400 }],
      },
    });
    const hooks = await loadHooks(root, { home: path.join(root, 'h'), policy });
    const started = Date.now();
    const r = await runPreHooks(hooks, { root, tool: 'bash', args: {}, policy });
    const elapsed = Date.now() - started;
    assert.equal(r.blocked, false);
    assert.match(r.notes[0], /timed out after 400ms/);
    assert.ok(elapsed < 2500, `hook took ${elapsed}ms`);
    const pid = Number((await readFile(path.join(root, 'hook-pid'), 'utf8')).trim());
    assert.ok(pid > 0);
    let alive = true;
    for (let i = 0; i < 25 && alive; i++) {
      await new Promise((res) => setTimeout(res, 20));
      try { process.kill(pid, 0); } catch { alive = false; }
    }
    assert.equal(alive, false, 'hook process survived the timeout');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('a hook timeout is capped by hookMaxMs and accepts seconds', async () => {
  const root = await tmp();
  try {
    await writeSettings(root, {
      hooks: { PostToolUse: [{ matcher: '*', command: 'true', timeout: 9999 }] },
    });
    const hooks = await loadHooks(root, { home: path.join(root, 'h'), policy });
    assert.equal(hooks.PostToolUse[0].timeoutMs, policy.hookMaxMs);
    await writeSettings(root, {
      hooks: { PostToolUse: [{ matcher: '*', command: 'true', timeout: 2 }] },
    });
    const again = await loadHooks(root, { home: path.join(root, 'h'), policy });
    assert.equal(again.PostToolUse[0].timeoutMs, 2_000);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('PostToolUse exit 2 replaces the result with stderr; other exits append notes', async () => {
  const root = await tmp();
  try {
    await writeSettings(root, {
      hooks: {
        PostToolUse: [
          { matcher: 'write_file', command: 'echo formatted' },
          { matcher: 'edit_file', command: 'echo "rejected formatting" >&2; exit 2' },
          { matcher: 'bash', command: 'echo boom >&2; exit 7' },
        ],
      },
    });
    const hooks = await loadHooks(root, { home: path.join(root, 'h'), policy });
    const post = await runPostHooks(hooks, { root, tool: 'write_file', args: {}, result: 'ok', policy });
    assert.match(post, /formatted/);
    const blockedPost = await runPostHooks(hooks, { root, tool: 'edit_file', args: {}, result: 'ok', policy });
    assert.match(blockedPost, /rejected formatting/);
    const replaced = await runPostHooksResult(hooks, { root, tool: 'edit_file', args: {}, result: 'original body', policy });
    assert.equal(replaced.replaced, true);
    assert.equal(replaced.result, 'rejected formatting');
    const warned = await runPostHooks(hooks, { root, tool: 'bash', args: {}, result: 'ok', policy });
    assert.match(warned, /exited 7/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('Stop hooks: exit 2 vetoes the stop, other exits only warn', async () => {
  const root = await tmp();
  try {
    await writeSettings(root, {
      hooks: {
        Stop: [
          { matcher: '*', command: 'echo "run the tests first" >&2; exit 2' },
        ],
      },
    });
    const hooks = await loadHooks(root, { home: path.join(root, 'h'), policy });
    const blocked = await runStopHooks(hooks, { root, sessionId: 's', policy, lastMessage: 'done' });
    assert.equal(blocked.blocked, true);
    assert.equal(blocked.reason, 'run the tests first');

    await writeSettings(root, {
      hooks: { Stop: [{ matcher: '*', command: 'echo note >&2; exit 3' }] },
    });
    const soft = await runStopHooks(await loadHooks(root, { home: path.join(root, 'h'), policy }), { root, policy });
    assert.equal(soft.blocked, false);
    assert.match(soft.notes[0], /exited 3/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('project settings win per event, user settings fill the rest', async () => {
  const root = await tmp();
  const home = await tmp();
  try {
    await writeSettings(home, {
      hooks: {
        PreToolUse: [{ matcher: '*', command: 'echo user-pre >&2; exit 2' }],
        PostToolUse: [{ matcher: '*', command: 'echo user-post' }],
      },
    }, { user: true });
    await writeSettings(root, {
      hooks: { PreToolUse: [{ matcher: '*', command: 'echo project-pre >&2; exit 2' }] },
    });
    const { hooks, meta } = await loadHooksReport(root, { home, policy });
    assert.equal(meta.counts.PreToolUse, 1);
    assert.equal(hooks.PreToolUse[0].scope, 'project');
    const pre = await runPreHooks(hooks, { root, tool: 'bash', args: {}, policy });
    assert.equal(pre.reason, 'project-pre');
    // User's PostToolUse survives because the project did not define it.
    assert.equal(hooks.PostToolUse.length, 1);
    assert.equal(hooks.PostToolUse[0].scope, 'user');
    const post = await runPostHooks(hooks, { root, tool: 'bash', args: {}, result: '', policy });
    assert.match(post, /user-post/);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  }
});

test('legacy hooks.json still loads when no settings hooks exist', async () => {
  const root = await tmp();
  try {
    await mkdir(path.join(root, '.termux-code'), { recursive: true });
    await writeFile(path.join(root, '.termux-code', 'hooks.json'), JSON.stringify({
      PreToolUse: [{ matcher: 'bash', command: 'exit 2' }],
    }));
    const { hooks, meta } = await loadHooksReport(root, { home: path.join(root, 'h'), policy });
    assert.equal(meta.legacy.endsWith('hooks.json'), true);
    assert.equal(hooks.PreToolUse.length, 1);
    assert.equal((await runPreHooks(hooks, { root, tool: 'bash', args: {}, policy })).blocked, true);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('a missing hook command is a warning, never a throw, and malformed settings are reported', async () => {
  const root = await tmp();
  try {
    await writeSettings(root, {
      hooks: { PreToolUse: [{ matcher: '*', command: 'definitely-not-a-real-command-25f3', timeoutMs: 500 }] },
    });
    const hooks = await loadHooks(root, { home: path.join(root, 'h'), policy });
    const r = await runPreHooks(hooks, { root, tool: 'bash', args: {}, policy });
    assert.equal(r.blocked, false);
    assert.match(r.notes[0], /exited 127/);

    await writeSettings(root, '{broken');
    const report = await loadHooksReport(root, { home: path.join(root, 'h'), policy });
    assert.equal(report.meta.errors.length, 1);
    assert.deepEqual(report.hooks, {
      PreToolUse: [], PostToolUse: [], PostToolUseFailure: [], Stop: [], StopFailure: [],
      SessionStart: [], SessionEnd: [], UserPromptSubmit: [], PreCompact: [], PostCompact: [],
      SubagentStart: [], SubagentStop: [], Notification: [], ConfigChange: [], InstructionsLoaded: [],
    });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('summarizeHooks names event, matcher and scope', async () => {
  const root = await tmp();
  try {
    await writeSettings(root, {
      hooks: { Stop: [{ command: 'true', timeout: 5 }] },
    });
    const lines = summarizeHooks(await loadHooks(root, { home: path.join(root, 'h'), policy }));
    assert.equal(lines.length, 1);
    assert.match(lines[0], /^Stop: \* → true \(project, 5s\)$/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
