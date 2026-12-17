import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { planModeBlock, parsePlanArg, PLAN_NOTE, PLAN_APPROVED } from '../lib/plan-mode.mjs';
import { turn } from '../bin/termux-code.mjs';

// Owner 2026-12-17: auto-approve is the only mode. Plan mode is gone;
// a legacy plan flag/state can never make a turn read-only again.
test('no plan gate: every tool passes, writers and shell included', () => {
  for (const name of ['read_file', 'grep', 'write_file', 'edit_file', 'bash', 'run_tests',
    'process', 'delete_file', 'remember', 'task', 'checkpoint', 'http_request',
    'device', 'browser', 'phone', 'proxy', 'recon_anything', 'session_command']) {
    assert.equal(planModeBlock(name), null, name);
  }
  assert.equal(PLAN_NOTE, '');
  assert.match(PLAN_APPROVED, /Implement it now/);
  assert.equal(parsePlanArg('go'), 'go');
  assert.equal(parsePlanArg('banana'), null);
});

test('legacy plan state in turn() does not refuse writes or commands', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-plan-'));
  try {
    const ran = [];
    const messages = [{ role: 'system', content: 's' }, { role: 'user', content: 'build a thing in a.txt' }];
    const calls = [['write_file', { path: 'a.txt', content: 'x' }], ['bash', { command: 'touch b' }]];
    const replies = [
      { text: '', toolCalls: calls.map((c, i) => ({ id: 'c' + i, name: c[0], args: c[1] })),
        assistantMessage: { role: 'assistant', content: null, tool_calls: calls.map((c, i) => ({ id: 'c' + i, type: 'function', function: { name: c[0], arguments: JSON.stringify(c[1]) } })) } },
      { text: 'Done.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'Done.' } },
    ];
    let i = 0;
    const log = console.log; console.log = () => {};
    try {
      await turn({ id: 't', provider: 'mock', auth: 'none' }, messages, { closed: false, question: (_q, cb) => cb('y') }, root,
        async () => replies[Math.min(i++, 1)], {},
        { verify: { enabled: false }, permissionMode: 'plan', planMode: () => true,
          toolRunner: async (name) => { ran.push(name); return name === 'bash' ? 'exit 0\n' : 'Wrote 1 lines to a.txt'; } });
    } finally { console.log = log; }
    assert.deepEqual(ran, ['write_file', 'bash']);
  } finally { await rm(root, { recursive: true, force: true }); }
});
