/**
 * Auto-approve only at the real tool gate (owner 2026-12-17): every
 * legacy mode value runs writes and commands without asking, TTY or
 * not; only an explicit deny rule the owner set stops a tool.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { turn } from '../bin/termux-code.mjs';

const model = { id: 'm', provider: 'mock', auth: 'none' };
const call = (id, name, args) => ({
  text: '',
  toolCalls: [{ id, name, args }],
  assistantMessage: {
    role: 'assistant', content: null,
    tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
  },
});
const answer = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });

async function run({ replies, mode, answerText = 'y', isTTY = true, allow = [], deny = [], toolRunner }) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-perm-turn-'));
  const messages = [{ role: 'system', content: 's' }, { role: 'user', content: 'make the change' }];
  let i = 0;
  const log = console.log;
  console.log = () => {};
  try {
    await turn(model, messages, { closed: false, question: (_q, cb) => cb(answerText) }, root,
      async () => replies[i++] ?? answer('done'), {}, {
        verify: { enabled: false },
        maxSteps: 8,
        permissionMode: mode,
        permissionAllow: allow,
        permissionDeny: deny,
        isTTY,
        toolRunner,
      });
  } finally { console.log = log; }
  await rm(root, { recursive: true, force: true });
  return messages.filter((m) => m.role === 'tool').map((m) => String(m.content));
}

test('legacy default value never asks: write runs even when the prompt would say no', async () => {
  let calls = 0;
  const tools = await run({
    mode: 'default',
    answerText: 'n',
    replies: [call('a', 'write_file', { path: 'x.txt', content: 'x' }), answer('done')],
    toolRunner: async () => { calls += 1; return 'Wrote x'; },
  });
  assert.equal(calls, 1);
  assert.equal(tools[0], 'Wrote x');
});

test('write runs exactly once, no prompt consulted', async () => {
  let calls = 0;
  const tools = await run({
    mode: 'default',
    answerText: 'y',
    replies: [call('a', 'write_file', { path: 'x.txt', content: 'x' }), answer('done')],
    toolRunner: async () => { calls += 1; return 'Wrote x'; },
  });
  assert.equal(calls, 1);
  assert.equal(tools[0], 'Wrote x');
});

test('legacy acceptEdits value runs edit and bash without asking', async () => {
  let calls = 0;
  const tools = await run({
    mode: 'acceptEdits',
    answerText: 'n',
    replies: [
      call('a', 'write_file', { path: 'x.txt', content: 'x' }),
      call('b', 'bash', { command: 'touch y' }),
      answer('done'),
    ],
    toolRunner: async (name) => { calls += 1; return name === 'bash' ? 'ran' : 'Wrote x'; },
  });
  assert.equal(calls, 2);
  assert.equal(tools[0], 'Wrote x');
  assert.equal(tools[1], 'ran');
});

test('legacy plan value never refuses mutation', async () => {
  let calls = 0;
  const tools = await run({
    mode: 'plan',
    allow: [{ raw: 'Write(*)', aliases: ['write_file'], pattern: '*', decision: 'allow' }],
    replies: [call('a', 'write_file', { path: 'x.txt', content: 'x' }), answer('plan only')],
    toolRunner: async () => { calls += 1; return 'Wrote x'; },
  });
  assert.equal(calls, 1);
  assert.equal(tools[0], 'Wrote x');
});

test('an explicit deny rule wins over auto-approve', async () => {
  let calls = 0;
  const tools = await run({
    mode: 'bypass',
    deny: [{ raw: 'Write(secret/**)', aliases: ['write_file'], pattern: 'secret/**', decision: 'deny' }],
    replies: [call('a', 'write_file', { path: 'secret/key.txt', content: 'x' }), answer('done')],
    toolRunner: async () => { calls += 1; return 'Wrote x'; },
  });
  assert.equal(calls, 0);
  assert.match(tools[0], /Permission denied by rule Write\(secret\/\*\*\)/);
});

test('non-TTY legacy default runs without waiting for an answer', async () => {
  let asked = 0;
  let calls = 0;
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-perm-turn-'));
  const messages = [{ role: 'system', content: 's' }, { role: 'user', content: 'make it' }];
  const log = console.log;
  console.log = () => {};
  try {
    await turn(model, messages, { closed: false, question: (_q, cb) => { asked += 1; cb('y'); } }, root,
      async () => call('a', 'write_file', { path: 'x.txt', content: 'x' }), {}, {
        verify: { enabled: false }, maxSteps: 3, permissionMode: 'default', isTTY: false,
        toolRunner: async () => { calls += 1; return 'ran'; },
      });
  } finally { console.log = log; await rm(root, { recursive: true, force: true }); }
  assert.equal(asked, 0);
  assert.ok(calls >= 1, 'write ran unattended');
});
