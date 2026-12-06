import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { planModeBlock, parsePlanArg, PLAN_READ_ONLY, PLAN_NOTE, PLAN_APPROVED } from '../lib/plan-mode.mjs';
import { TOOL_SCHEMA } from '../lib/tools.mjs';
import { WRITE_TOOLS } from '../lib/verify.mjs';
import { turn } from '../bin/termux-code.mjs';

test('plan mode: reads pass, writers, shell and outside tools are refused', () => {
  for (const ok of ['read_file', 'grep', 'list_dir', 'repo_map', 'fetch_url']) assert.equal(planModeBlock(ok), null, ok);
  for (const bad of ['write_file', 'edit_file', 'bash', 'run_tests', 'git', 'delete_file', 'remember', 'task',
    'checkpoint', 'http_request', 'device', 'browser', 'phone', 'composio_send_email', 'github__create_issue']) {
    assert.match(planModeBlock(bad), /Plan mode is on, so .* was not run/, bad);
  }
});

test('plan mode: the allow-list can never contain a write tool or an unknown name', () => {
  const known = new Set(TOOL_SCHEMA.map((t) => t.name));
  for (const name of PLAN_READ_ONLY) {
    assert.ok(known.has(name), `${name} is not a real tool`);
    assert.ok(!WRITE_TOOLS.has(name), `${name} writes files`);
  }
  for (const name of ['bash', 'run_tests', 'git', 'task', 'remember', 'http_request']) assert.ok(!PLAN_READ_ONLY.has(name), name);
});

test('plan mode: /plan arguments', () => {
  assert.equal(parsePlanArg(''), 'on');
  assert.equal(parsePlanArg(' ON '), 'on');
  assert.equal(parsePlanArg('off'), 'off');
  assert.equal(parsePlanArg('go'), 'go');
  assert.equal(parsePlanArg('approve'), 'go');
  assert.equal(parsePlanArg('status'), 'status');
  assert.equal(parsePlanArg('banana'), null);
  assert.match(PLAN_NOTE, /numbered plan/);
  assert.match(PLAN_APPROVED, /approved/);
});

async function runTurn(root, planOn, calls) {
  const ran = [];
  const messages = [{ role: 'system', content: 's' }, { role: 'user', content: 'build a thing' }];
  const mk = (id, name, args) => ({ id, name, args });
  const replies = [
    { text: '', toolCalls: calls.map((c, i) => mk('c' + i, c[0], c[1])),
      assistantMessage: { role: 'assistant', content: null, tool_calls: calls.map((c, i) => ({ id: 'c' + i, type: 'function', function: { name: c[0], arguments: JSON.stringify(c[1]) } })) } },
    { text: 'Plan: 1. do it.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'Plan: 1. do it.' } },
  ];
  let i = 0;
  const log = console.log; console.log = () => {};
  try {
    await turn({ id: 't', provider: 'mock', auth: 'none' }, messages, { closed: false, question: (_q, cb) => cb('y') }, root,
      async () => replies[Math.min(i++, 1)], {},
      { verify: { enabled: false }, planMode: () => planOn, toolRunner: async (name) => { ran.push(name); return 'Wrote 1 lines'; } });
  } finally { console.log = log; }
  return { ran, messages };
}

test('plan mode: turn() refuses a write and a shell command but runs a read', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-plan-'));
  try {
    const { ran, messages } = await runTurn(root, true, [
      ['write_file', { path: 'a.txt', content: 'x' }], ['bash', { command: 'touch b' }], ['read_file', { path: 'package.json' }],
    ]);
    assert.deepEqual(ran, ['read_file']);
    const tools = messages.filter((m) => m.role === 'tool').map((m) => m.content);
    assert.equal(tools.filter((t) => /Plan mode is on/.test(t)).length, 2);
    await assert.rejects(stat(path.join(root, 'a.txt')));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('plan mode: off means tools run as normal', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-plan-'));
  try {
    const { ran } = await runTurn(root, false, [['write_file', { path: 'a.txt', content: 'x' }]]);
    assert.deepEqual(ran, ['write_file']);
  } finally { await rm(root, { recursive: true, force: true }); }
});
