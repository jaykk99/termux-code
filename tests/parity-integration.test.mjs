/**
 * End-to-end wiring for the Claude-Code-parity batch: hooks in settings.json
 * around real turn() tool execution, the Stop veto, hook stdin schema, the
 * timeout guarantee, and named-subagent tool allowlist enforcement.
 *
 * The model is scripted; no network and no real provider is used.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { turn } from '../bin/termux-code.mjs';

const tmp = () => mkdtemp(path.join(os.tmpdir(), 'tc-parity-'));
const MODEL = { id: 'mock', provider: 'mock', auth: 'none' };
const RL = { closed: false, question: (_q, cb) => cb('y') };

async function writeSettings(root, hooks) {
  await mkdir(path.join(root, '.termux-code'), { recursive: true });
  await writeFile(path.join(root, '.termux-code', 'settings.json'), JSON.stringify({ hooks }, null, 2));
}

function toolReply(id, name, args) {
  return {
    text: '',
    toolCalls: [{ id, name, args }],
    assistantMessage: {
      role: 'assistant',
      content: null,
      tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
    },
  };
}

function textReply(text) {
  return { text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } };
}

async function runTurn(root, replies, agent = {}) {
  const messages = [
    { role: 'system', content: 's' },
    { role: 'user', content: 'do the job' },
  ];
  let i = 0;
  const log = console.log;
  console.log = () => {};
  let answer;
  try {
    answer = await turn(MODEL, messages, RL, root, async () => replies[i++] ?? textReply('done'), {}, {
      verify: { enabled: false },
      ...agent,
    });
  } finally {
    console.log = log;
  }
  return { answer, messages };
}

const toolContents = (messages) => messages.filter((m) => m.role === 'tool').map((m) => String(m.content));

test('settings.json PreToolUse block reaches the model; PostToolUse output is appended', async () => {
  const root = await tmp();
  try {
    await writeSettings(root, {
      PreToolUse: [{ matcher: 'bash', command: 'echo "no shell here" >&2; exit 2' }],
      PostToolUse: [{ matcher: 'read_file', command: 'echo post-saw' }],
    });
    let ran = 0;
    const { answer, messages } = await runTurnWithLog(root, [
      toolReply('c1', 'bash', { command: 'echo hi' }),
      toolReply('c2', 'read_file', { path: 'notes.txt' }),
      textReply('all done'),
    ], {
      sessionId: 'sess-1',
      toolRunner: async (name) => { ran += 1; return `${name} ok`; },
    });
    assert.equal(answer, 'all done');
    assert.equal(ran, 1, 'the blocked bash call must not run; the read must');
    const contents = toolContents(messages);
    assert.ok(contents.some((c) => /Blocked by a project hook: no shell here/.test(c)));
    assert.ok(contents.some((c) => /read_file ok[\s\S]*post-saw/.test(c)));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

async function runTurnWithLog(root, replies, agent = {}) {
  return runTurn(root, replies, agent);
}

test('hook stdin is exactly the documented JSON schema', async () => {
  const root = await tmp();
  try {
    await writeFile(path.join(root, 'payload.js'), "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>require('fs').writeFileSync('payload.json',d));");
    await writeSettings(root, {
      PreToolUse: [{ matcher: '*', command: 'node payload.js' }],
    });
    await runTurnWithLog(root, [
      toolReply('c1', 'bash', { command: 'echo hi' }),
      textReply('done'),
    ], {
      sessionId: 'sess-42',
      toolRunner: async () => 'ran',
    });
    const payload = JSON.parse(await readFile(path.join(root, 'payload.json'), 'utf8'));
    assert.deepEqual(Object.keys(payload).sort(), [
      'cwd', 'hook_event_name', 'session_id', 'tool_input', 'tool_name', 'tool_response',
    ]);
    assert.equal(payload.hook_event_name, 'PreToolUse');
    assert.equal(payload.session_id, 'sess-42');
    assert.equal(payload.cwd, root);
    assert.equal(payload.tool_name, 'bash');
    assert.deepEqual(payload.tool_input, { command: 'echo hi' });
    assert.equal(payload.tool_response, null);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a hanging hook is cut off by its timeout and never holds the turn', async () => {
  const root = await tmp();
  try {
    await writeSettings(root, {
      PreToolUse: [{ matcher: 'bash', command: 'sleep 10', timeoutMs: 200 }],
    });
    let ran = 0;
    const started = Date.now();
    const { answer } = await runTurnWithLog(root, [
      toolReply('c1', 'bash', { command: 'echo hi' }),
      textReply('still finished'),
    ], {
      toolRunner: async () => { ran += 1; return 'ran'; },
    });
    const elapsed = Date.now() - started;
    assert.equal(answer, 'still finished');
    assert.equal(ran, 1, 'a timed-out PreToolUse hook is a warning, not a block');
    assert.ok(elapsed < 5000, `turn took ${elapsed}ms; the 200ms hook timeout must cap it`);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('Stop exit 2 hands the reason back and continues; two vetoes is the cap', async () => {
  const root = await tmp();
  try {
    await writeSettings(root, {
      Stop: [{ matcher: '*', command: 'echo "finish the report first" >&2; exit 2' }],
    });
    const { answer, messages } = await runTurnWithLog(root, [
      textReply('first answer'),
      textReply('second answer'),
      textReply('third answer'),
    ]);
    assert.equal(answer, 'third answer');
    const reasons = messages.filter((m) => m.role === 'user' && /\[Stop hook\] finish the report first/.test(String(m.content)));
    assert.equal(reasons.length, 2, 'the veto applies twice, then the turn is allowed to end');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('subagent allowlist refuses an outside tool with a clear error, then allows a listed one', async () => {
  const root = await tmp();
  try {
    let ran = 0;
    const { answer, messages } = await runTurnWithLog(root, [
      toolReply('c1', 'bash', { command: 'echo nope' }),
      toolReply('c2', 'read_file', { path: 'notes.txt' }),
      textReply('report'),
    ], {
      allowedTools: ['read_file'],
      agentName: 'reviewer',
      toolRunner: async () => { ran += 1; return 'read ok'; },
    });
    assert.equal(answer, 'report');
    assert.equal(ran, 1, 'only the allowlisted read_file may run');
    const contents = toolContents(messages);
    assert.ok(contents.some((c) => /Tool "bash" is not available to subagent "reviewer"/.test(c)));
    assert.ok(contents.some((c) => /Its allowlist is: read_file/.test(c)));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('task is refused for a subagent even if its allowlist names it', async () => {
  const root = await tmp();
  try {
    let ran = 0;
    const { messages } = await runTurnWithLog(root, [
      toolReply('c1', 'task', { prompt: 'nest' }),
      textReply('report'),
    ], {
      allowedTools: ['task', 'read_file'],
      agentName: 'nested',
      toolRunner: async () => { ran += 1; return 'should not run'; },
    });
    assert.equal(ran, 0);
    assert.ok(toolContents(messages).some((c) => /subagents cannot start other subagents/.test(c)));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
