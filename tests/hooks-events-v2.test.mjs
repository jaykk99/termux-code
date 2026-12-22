/**
 * Hooks v2: all events, `if` filter, statusMessage, async, HTTP handlers,
 * prompt handlers and warn-once malformed hooks. Includes a scripted turn
 * proving Stop prompt hooks can send the model back to work until the hook
 * passes, bounded by a turn limit.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import {
  ALL_HOOK_EVENTS, evaluateHookIf, eventPayload, warnOnce, resetHookWarnings,
} from '../lib/hooks-events.mjs';
import { runHttpHook } from '../lib/hooks-http.mjs';
import {
  loadHooks, loadHooksReport, runEventHooks, runStopHooks, flushAsyncHooks, summarizeHooks,
} from '../lib/hooks.mjs';
import { turn } from '../bin/termux-code.mjs';

const tmp = () => mkdtemp(path.join(os.tmpdir(), 'tc-hookev2-'));
const policy = { hookMs: 3_000, hookMaxMs: 8_000 };

async function writeSettings(root, hooks) {
  await mkdir(path.join(root, '.termux-code'), { recursive: true });
  await writeFile(path.join(root, '.termux-code', 'settings.json'), JSON.stringify({ hooks }, null, 2));
}

async function withServer(handler) {
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    let json = null;
    try { json = body ? JSON.parse(body) : null; } catch { /* raw */ }
    const [status, payload, type = 'application/json'] = await handler({ req, body, json });
    res.writeHead(status, { 'Content-Type': type });
    res.end(typeof payload === 'string' ? payload : JSON.stringify(payload));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return { url: `http://127.0.0.1:${port}/hook`, close: () => new Promise((r) => server.close(r)) };
}

test('all Claude Code hook events are recognized', () => {
  for (const name of [
    'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'Stop', 'StopFailure',
    'SessionStart', 'SessionEnd', 'UserPromptSubmit', 'PreCompact', 'PostCompact',
    'SubagentStart', 'SubagentStop', 'Notification', 'ConfigChange', 'InstructionsLoaded',
  ]) assert.ok(ALL_HOOK_EVENTS.includes(name), `missing ${name}`);
  assert.equal(ALL_HOOK_EVENTS.length, 15);
});

test('settings load hooks for every new event and summarize them', async () => {
  const root = await tmp();
  try {
    const all = Object.fromEntries(ALL_HOOK_EVENTS.map((e) => [e, [{ matcher: '*', command: 'true', timeout: 1 }]]));
    await writeSettings(root, all);
    const { hooks, meta } = await loadHooksReport(root, { home: path.join(root, 'h'), policy });
    for (const e of ALL_HOOK_EVENTS) assert.equal(hooks[e].length, 1, e);
    assert.equal(meta.errors.length, 0);
    assert.equal(summarizeHooks(hooks).length, 15);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('the if filter evaluates tools, args, regex and boolean logic; malformed is an error not a throw', () => {
  const ctx = {
    tool: 'bash', args: { command: 'rm -rf build' }, result: 'exit 0',
    payload: { tool_name: 'bash', tool_input: { command: 'rm -rf build' }, cwd: '/w' }, event: 'PreToolUse',
  };
  assert.deepEqual(evaluateHookIf('', ctx), { ok: true, match: true });
  assert.equal(evaluateHookIf('tool == "bash"', ctx).match, true);
  assert.equal(evaluateHookIf('tool == "read_file"', ctx).match, false);
  assert.equal(evaluateHookIf('tool == "bash" && args.command =~ "rm\\\\s+-rf"', ctx).match, true);
  assert.equal(evaluateHookIf('args.command !~ "^ls"', ctx).match, true);
  assert.equal(evaluateHookIf('args.command contains "build"', ctx).match, true);
  assert.equal(evaluateHookIf('payload.cwd startsWith "/w"', ctx).match, true);
  assert.equal(evaluateHookIf('result endsWith "0"', ctx).match, true);
  assert.equal(evaluateHookIf('tool == "bash" && (args.command == "nope" || tool != "read_file")', ctx).match, true);
  assert.equal(evaluateHookIf('!(tool == "bash")', ctx).match, false);
  const bad = evaluateHookIf('tool == ', ctx);
  assert.equal(bad.ok, false);
  assert.equal(bad.match, false);
  assert.ok(bad.error);
  assert.equal(evaluateHookIf('tool =~ "["', ctx).ok, false);
});

test('if filter skips non-matching hooks and malformed filters warn once without crashing', async () => {
  const root = await tmp();
  try {
    resetHookWarnings();
    const hooks = {
      PreToolUse: [
        { matcher: '*', command: 'exit 2', handler: 'command', timeoutMs: 1000, if: 'args.command =~ "danger"' },
        { matcher: '*', command: 'exit 2', handler: 'command', timeoutMs: 1000, if: 'tool == (' },
      ],
    };
    const warnings = [];
    const first = await runEventHooks(hooks, 'PreToolUse', { root, tool: 'bash', args: { command: 'echo safe' }, promptRunner: null, onWarning: (m) => warnings.push(m) });
    assert.equal(first.blocked, false, 'matching false and malformed must not block');
    assert.equal(first.warnings.length, 1);
    assert.match(first.warnings[0], /malformed if filter/);
    const second = await runEventHooks(hooks, 'PreToolUse', { root, tool: 'bash', args: { command: 'echo safe' }, onWarning: (m) => warnings.push(m) });
    assert.equal(second.warnings.length, 0, 'the same malformed hook warns only once');
    assert.equal(warnings.length, 1);
    const blocked = await runEventHooks(hooks, 'PreToolUse', { root, tool: 'bash', args: { command: 'danger zone' } });
    assert.equal(blocked.blocked, true);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('warnOnce is deduplicated', () => {
  resetHookWarnings();
  assert.equal(warnOnce('k1', 'm'), true);
  assert.equal(warnOnce('k1', 'm'), false);
  assert.equal(warnOnce('k2', 'm'), true);
  resetHookWarnings();
  assert.equal(warnOnce('k1', 'm'), true);
});

test('statusMessage is reported and async hooks do not block the event', async () => {
  const root = await tmp();
  try {
    let release;
    const gate = new Promise((r) => { release = r; });
    const statuses = [];
    const asyncSeen = [];
    const hooks = {
      UserPromptSubmit: [
        { matcher: '*', command: 'echo context-ok', handler: 'command', timeoutMs: 2000, statusMessage: 'checking prompt' },
        { matcher: '*', prompt: 'slow', handler: 'prompt', timeoutMs: 2000, async: true },
      ],
    };
    const started = Date.now();
    const res = await runEventHooks(hooks, 'UserPromptSubmit', {
      root, payload: eventPayload({ event: 'UserPromptSubmit', text: 'hi' }),
      promptRunner: async () => { await gate; return 'OK'; },
      onStatus: (s) => statuses.push(s),
      onAsync: (a) => asyncSeen.push(a.result),
    });
    assert.ok(Date.now() - started < 1000, 'async hook must not wait for the prompt runner');
    assert.deepEqual(statuses, ['checking prompt']);
    assert.match(res.context, /context-ok/);
    release();
    const waited = await flushAsyncHooks();
    assert.ok(waited >= 1);
    assert.equal(asyncSeen.length, 1);
    assert.equal(asyncSeen[0].stdout, 'OK');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('HTTP hooks post the payload and map 2xx, block JSON, HTTP errors and bad URLs', async () => {
  const root = await tmp();
  const seen = [];
  const server = await withServer(async ({ req, json }) => {
    seen.push({ method: req.method, json, header: req.headers['x-test'] });
    if (json?.tool_input?.command === 'block') return [200, { block: true, reason: 'http says no' }];
    if (json?.tool_input?.command === 'crash') return [500, 'server down', 'text/plain'];
    return [200, { stdout: 'http allowed' }];
  });
  try {
    const hooks = {
      PreToolUse: [
        { matcher: '*', type: 'http', url: server.url, headers: { 'X-Test': 'yes' }, timeoutMs: 2000 },
      ],
    };
    const ok = await runEventHooks(hooks, 'PreToolUse', { root, tool: 'bash', args: { command: 'ok' } });
    assert.equal(ok.blocked, false);
    assert.equal(ok.results.length, 1);
    assert.equal(ok.results[0].result.code, 0);
    assert.equal(seen[0].method, 'POST');
    assert.equal(seen[0].header, 'yes');
    assert.equal(seen[0].json.hook_event_name, 'PreToolUse');
    assert.equal(seen[0].json.tool_name, 'bash');
    const blocked = await runEventHooks(hooks, 'PreToolUse', { root, tool: 'bash', args: { command: 'block' } });
    assert.equal(blocked.blocked, true);
    assert.equal(blocked.reason, 'http says no');
    const crash = await runEventHooks(hooks, 'PreToolUse', { root, tool: 'bash', args: { command: 'crash' } });
    assert.equal(crash.blocked, false);
    assert.equal(crash.results[0].result.code, 1);
    assert.match(crash.notes[0], /exited 1/);

    const bad = await runHttpHook({ type: 'http', url: 'ftp://example.test/x' }, {});
    assert.equal(bad.code, 1);
    assert.equal(bad.malformed, true);
    const badHooks = { PreToolUse: [{ matcher: '*', type: 'http', url: 'not a url', timeoutMs: 1000 }] };
    const warnings = [];
    const r1 = await runEventHooks(badHooks, 'PreToolUse', { root, tool: 'bash', args: {}, onWarning: (m) => warnings.push(m) });
    const r2 = await runEventHooks(badHooks, 'PreToolUse', { root, tool: 'bash', args: {}, onWarning: (m) => warnings.push(m) });
    assert.equal(r1.blocked, false);
    assert.equal(r2.blocked, false);
    assert.equal(warnings.length, 1, 'malformed HTTP hook warns once');
    assert.match(warnings[0], /malformed http hook URL/);
  } finally {
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('prompt hooks run on the real-pool runner, substitute payload fields and map block JSON', async () => {
  const root = await tmp();
  try {
    const prompts = [];
    const runner = async (prompt, payload) => {
      prompts.push({ prompt, payload });
      if (/bash/.test(prompt)) return JSON.stringify({ block: true, reason: 'prompt hook veto' });
      return 'OK';
    };
    const hooks = {
      PreToolUse: [
        { matcher: 'bash', type: 'prompt', prompt: 'Check tool {{tool_name}} with {{tool_input.command}}' },
        { matcher: 'read_file', type: 'prompt', prompt: 'Allow {{tool_name}}?', if: 'tool == "read_file"' },
      ],
      SessionStart: [
        { matcher: '*', type: 'prompt', prompt: 'Say hello' },
      ],
    };
    const blocked = await runEventHooks(hooks, 'PreToolUse', { root, tool: 'bash', args: { command: 'echo hi' }, promptRunner: runner });
    assert.equal(blocked.blocked, true);
    assert.equal(blocked.reason, 'prompt hook veto');
    assert.match(prompts[0].prompt, /Check tool bash with echo hi/);
    assert.equal(prompts[0].payload.tool_name, 'bash');
    const allowed = await runEventHooks(hooks, 'PreToolUse', { root, tool: 'read_file', args: { path: 'a' }, promptRunner: runner });
    assert.equal(allowed.blocked, false);
    const start = await runEventHooks(hooks, 'SessionStart', { root, payload: eventPayload({ event: 'SessionStart' }), promptRunner: runner });
    assert.equal(start.context, 'OK');
    const noRunner = await runEventHooks({ PreToolUse: hooks.PreToolUse }, 'PreToolUse', { root, tool: 'read_file', args: {} });
    assert.equal(noRunner.blocked, false);
    assert.match(noRunner.notes[0], /prompt hook skipped/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('new event hooks fire with event payloads and return context', async () => {
  const root = await tmp();
  try {
    await writeSettings(root, {
      SessionStart: [{ matcher: '*', command: 'echo session-start-context' }],
      UserPromptSubmit: [{ matcher: '*', command: 'echo prompt-context' }],
      PreCompact: [{ matcher: '*', command: 'true' }],
      PostCompact: [{ matcher: '*', command: 'true' }],
      InstructionsLoaded: [{ matcher: '*', command: 'true' }],
      SessionEnd: [{ matcher: '*', command: 'true' }],
    });
    const hooks = await loadHooks(root, { home: path.join(root, 'h'), policy });
    const start = await runEventHooks(hooks, 'SessionStart', { root, payload: eventPayload({ event: 'SessionStart' }) });
    assert.match(start.context, /session-start-context/);
    const prompt = await runEventHooks(hooks, 'UserPromptSubmit', { root, payload: eventPayload({ event: 'UserPromptSubmit', text: 'hi' }) });
    assert.match(prompt.context, /prompt-context/);
    for (const e of ['PreCompact', 'PostCompact', 'InstructionsLoaded', 'SessionEnd']) {
      const r = await runEventHooks(hooks, e, { root, payload: eventPayload({ event: e }) });
      assert.equal(r.results.length, 1, e);
      assert.equal(r.blocked, false, e);
    }
    // Stop hooks can be prompt handlers too.
    const stop = await runStopHooks({ Stop: [{ matcher: '*', type: 'prompt', prompt: 'is it done?' }] }, {
      root, sessionId: 's', promptRunner: async () => JSON.stringify({ block: true, reason: 'check failed' }),
    });
    assert.equal(stop.blocked, true);
    assert.equal(stop.reason, 'check failed');
  } finally { await rm(root, { recursive: true, force: true }); }
});

function textReply(text) {
  return { text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } };
}

test('turn Stop prompt hook sends the model back until the hook passes, bounded by turn limit', async () => {
  const root = await tmp();
  try {
    await writeSettings(root, {
      Stop: [{ matcher: '*', type: 'prompt', prompt: 'Did the check pass? reply JSON' }],
    });
    const hooks = await loadHooks(root, { home: path.join(root, 'h'), policy });
    const messages = [
      { role: 'system', content: 's' },
      { role: 'user', content: 'fix it' },
    ];
    const replies = [textReply('first try'), textReply('second try'), textReply('third try')];
    let calls = 0;
    const prompts = [];
    const log = console.log;
    console.log = () => {};
    let answer;
    try {
      answer = await turn({ id: 'mock', provider: 'mock', auth: 'none' }, messages, { closed: false }, root,
        async () => replies[calls++], {}, {
          verify: { enabled: false },
          hooks,
          stopHookMaxBlocks: 3,
          promptRunner: async (prompt) => {
            prompts.push(prompt);
            return prompts.length < 3 ? JSON.stringify({ block: true, reason: `check still failing #${prompts.length}` }) : 'OK';
          },
        });
    } finally { console.log = log; }
    assert.equal(answer, 'third try');
    assert.equal(prompts.length, 3, 'two blocks then a pass');
    const nudges = messages.filter((m) => m.role === 'user' && /\[Stop hook\] check still failing/.test(String(m.content)));
    assert.equal(nudges.length, 2);
  } finally { await rm(root, { recursive: true, force: true }); }
});
