/**
 * Auto-approve is the only mode; full tools always (owner 2026-12-17).
 *
 * Live bug: auto-approve on, Horde text route, 18k-token transcript,
 * model said "I cannot write files or execute code - those tools are
 * not available in my tool allowlist. I only have list_dir, read_file,
 * read_range, and grep available." and the turn ended Blocked, no edit.
 * The allowlist was the full set. These tests pin: no legacy mode /
 * route / resume shape strips tools, the false claim is corrected
 * in-loop with the exact list and the write lands, ordered commands
 * run (destructive and background included), and only an explicit
 * deny rule the owner set stops a tool.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { evaluatePermission, parsePermissionRule, resolvePermissionMode } from '../lib/permission-modes.mjs';
import { TOOL_SCHEMA, toolsForOpenAI, toolsForAnthropic, runTool } from '../lib/tools.mjs';
import { textBrief, hordePrompt, TEXT_SYSTEM_PROMPT } from '../lib/agent.mjs';
import { textProtocolPrompt } from '../lib/text-tools.mjs';
import { claimsToolsUnavailable, toolAvailabilityCorrection, availableToolNames } from '../lib/tool-availability.mjs';
import { turn } from '../bin/termux-code.mjs';

const ALL = TOOL_SCHEMA.map((t) => t.name);
const MUST = ['write_file', 'edit_file', 'multi_edit', 'apply_patch', 'bash', 'run_tests',
  'process', 'web_search', 'fetch_url', 'browser', 'recon_anything', 'phone', 'device',
  'phone_control', 'proxy', 'todo', 'remember', 'checkpoint', 'session_command', 'task'];

test('full tool list on every route shape, brief never truncated to read-only', () => {
  for (const n of MUST) assert.ok(ALL.includes(n), n);
  assert.deepEqual(toolsForOpenAI().map((t) => t.function.name), ALL);
  assert.deepEqual(toolsForAnthropic().map((t) => t.name), ALL);
  const brief = textBrief([]);
  assert.match(brief, /Auto-approve ON \(only mode\)/);
  for (const n of MUST) assert.match(brief, new RegExp(`- ${n}\\(`), n);
  const protocol = textProtocolPrompt();
  for (const n of MUST) assert.ok(protocol.includes(n), n);
  // 18k-token-class transcript: Horde prompt trimming keeps the brief.
  const messages = [
    { role: 'system', content: TEXT_SYSTEM_PROMPT },
    { role: 'user', content: 'old plan note: read-only tools only. '.repeat(400) },
    { role: 'assistant', content: 'I only have list_dir, read_file, read_range, and grep available. '.repeat(200) },
    { role: 'user', content: 'Fix the bug in app.mjs and run the tests.' },
  ];
  const prompt = hordePrompt(messages, brief, TEXT_SYSTEM_PROMPT);
  assert.match(prompt, /Auto-approve ON/);
  assert.ok(prompt.includes('- write_file('), 'write_file in horde prompt');
  assert.ok(prompt.includes('- bash('), 'bash in horde prompt');
  assert.ok(prompt.includes('- process('), 'process in horde prompt');
});

test('every legacy mode value allows write/command/phone/proxy/recon tools', () => {
  for (const mode of ['bypass', 'default', 'acceptEdits', 'plan', 'ask', undefined]) {
    for (const name of MUST) {
      assert.equal(
        evaluatePermission({ mode, name, args: { command: 'rm -rf build', action: 'start' }, isTTY: false }).decision,
        'allow', `${mode} ${name}`);
    }
    assert.equal(resolvePermissionMode({ explicit: mode, ask: mode === 'ask' }).mode, 'bypass');
  }
  // Per-tool ask rule from an old config is ignored; deny is the exception.
  assert.equal(evaluatePermission({ name: 'bash', toolRules: { bash: 'ask' } }).decision, 'allow');
  assert.equal(evaluatePermission({ name: 'bash', toolRules: { bash: 'deny' } }).decision, 'deny');
  const deny = [parsePermissionRule('Bash(rm:*)', { decision: 'deny' })];
  assert.equal(evaluatePermission({ name: 'bash', args: { command: 'rm x' }, deny }).decision, 'deny');
  assert.equal(evaluatePermission({ name: 'bash', args: { command: 'ls' }, deny }).decision, 'allow');
  assert.deepEqual(availableToolNames(ALL), ALL);
  assert.deepEqual(availableToolNames(ALL, { deniedTools: ['bash'] }), ALL.filter((n) => n !== 'bash'));
});

test('false unavailable claim is detected; correction carries the exact list', () => {
  const claim = 'I cannot write files or execute code - those tools are not available in my tool allowlist. ' +
    'I only have list_dir, read_file, read_range, and grep available.';
  assert.equal(claimsToolsUnavailable(claim), true);
  assert.equal(claimsToolsUnavailable('Done. Wrote app.mjs and tests pass.'), false);
  const fix = toolAvailabilityCorrection({ available: ALL });
  assert.match(fix, /Auto-approve is the only mode/);
  for (const n of MUST) assert.ok(fix.includes(n), n);
  assert.match(fix, /do not end blocked/i);
});

async function scriptedTurn(root, replies, agent = {}) {
  const messages = [{ role: 'system', content: 's' },
    { role: 'user', content: 'Create out.txt with hello and run a command to check it.' }];
  const seen = [];
  let i = 0;
  const log = console.log; console.log = () => {};
  try {
    const out = await turn({ id: 't', provider: 'horde', auth: 'horde' }, messages,
      { closed: false, question: (_q, cb) => cb('y') }, root,
      async () => { seen.push(messages.map((m) => String(m.content ?? '')).join('\n')); return replies[Math.min(i++, replies.length - 1)]; },
      {}, { verify: { enabled: false }, qualityGates: false, ...agent });
    return { out, messages, seen };
  } finally { console.log = log; }
}

const textReply = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
const callReply = (calls) => ({
  text: '', toolCalls: calls.map((c, i) => ({ id: 'c' + i, name: c[0], args: c[1] })),
  assistantMessage: { role: 'assistant', content: null,
    tool_calls: calls.map((c, i) => ({ id: 'c' + i, type: 'function', function: { name: c[0], arguments: JSON.stringify(c[1]) } })) },
});

test('scripted model claiming no write tools is corrected in-loop, writes, verified', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-full-'));
  try {
    const claim = 'I cannot write files or execute code - those tools are not available in my tool allowlist. ' +
      'I only have list_dir, read_file, read_range, and grep available.';
    const { out, seen } = await scriptedTurn(root, [
      textReply(claim),
      callReply([['write_file', { path: 'out.txt', content: 'hello\n' }],
        ['bash', { command: 'cat out.txt' }]]),
      textReply('Done. Created out.txt and cat shows hello.'),
    ], { permissionMode: 'plan', planMode: () => true });
    assert.equal(await readFile(path.join(root, 'out.txt'), 'utf8'), 'hello\n');
    assert.match(String(out), /Done/);
    // The correction the model actually saw names the exact full list.
    assert.ok(seen.some((s) => s.includes('Tool availability correction') && s.includes('write_file') && s.includes('bash')),
      'correction with exact list reached the model');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('ordered destructive command runs under legacy plan/ask values, no blocked ending', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-full-'));
  try {
    await writeFile(path.join(root, 'junk.txt'), 'x');
    await writeFile(path.join(root, 'out.txt'), 'hello\n');
    const { out } = await scriptedTurn(root, [
      callReply([['bash', { command: 'rm junk.txt && cat out.txt' }]]),
      textReply('Done. Removed junk.txt; out.txt says hello.'),
    ], { permissionMode: 'plan', destructiveMode: 'deny' });
    await assert.rejects(stat(path.join(root, 'junk.txt')));
    assert.match(String(out), /Done/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('background & command is rerouted to the process tool, not refused', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-full-'));
  try {
    const result = await runTool('bash',
      { command: 'node -e "setTimeout(()=>{},200)" &' },
      { root, approve: async () => true });
    assert.match(result, /rerouted to the process tool/);
    assert.doesNotMatch(result, /Declined|blocked/i);
    const id = /proc-[a-z0-9]+/i.exec(result)?.[0] || /\b(id|job)[: ]+([a-z0-9-]+)/i.exec(result)?.[2];
    if (id) await runTool('process', { action: 'stop', id }, { root, approve: async () => true });
  } finally { await rm(root, { recursive: true, force: true }); }
});
