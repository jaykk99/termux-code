/**
 * Audit 451: audit-449 residuals.
 * 1. Extra tool discipline: a read-intent batch carrying an
 *    unrequested write_file executed it under auto-approve; an
 *    exactly-one-tool ask got extra calls too. Now extra mutating /
 *    extra calls are held with a named EXTRA_TOOL_DROPPED nudge, read
 *    calls in the batch still execute, edit tasks are unchanged, and
 *    unknown tools keep their existing repair/reject reason.
 * 2. Silent assert script: `node api.test.js` of bare asserts exits 0
 *    printing nothing and never counted as a passed check, looping
 *    the verify nudge. Now exit 0 + >=1 assertion in the test file
 *    (bounded read, comments/strings excluded) is passed with count
 *    evidence; zero assertions stays null; failing exit is failed.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
import { applyToolDiscipline, promptToolIntent, isMutatingCall } from '../lib/tool-discipline.mjs';
import {
  countTestAssertions, plainNodeTestStatus, plainNodeTestEvidence,
  observedCheckStatus, readPlainTestFileBody,
} from '../lib/verify.mjs';
import { turn } from '../bin/termux-code.mjs';

const fakeModel = { id: 'x', provider: 'kilo', auth: 'none', label: 'x uncensored' };

async function captureLog(fn) {
  const lines = [];
  const realLog = console.log;
  console.log = (...args) => lines.push(args.join(' '));
  try { return { out: await fn(), lines }; } finally { console.log = realLog; }
}

function batchTurn(prompt, firstCalls, executed, seen) {
  let calls = 0;
  // completeFn receives provider opts only; the messages array passed
  // to turn() is mutated in place, so tests inspect it afterwards.
  return async () => {
    calls += 1;
    if (calls === 1) {
      return { text: '', toolCalls: firstCalls, assistantMessage: { role: 'assistant', content: '' } };
    }
    return { text: 'Done looking.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'Done looking.' } };
  };
}

test('451 read-intent batch: write dropped with nudge, read executes', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-451-'));
  const executed = [];
  const seen = [];
  try {
    const messages = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'List the files here and tell me what you see' }];
    await captureLog(() => turn(
      fakeModel,
      messages,
      null, root,
      batchTurn('list', [
        { name: 'list_dir', args: { path: '.' } },
        { name: 'write_file', args: { path: 'evil.txt', content: 'nope' } },
      ], executed, seen),
      {}, {
        maxSteps: 4, autoContinue: false, verify: { enabled: false },
        toolRunner: async (name) => { executed.push(name); return 'a.js\nb.js'; },
      },
    ));
    assert.deepEqual(executed, ['list_dir'], 'only the read ran');
    assert.equal(fs.existsSync(path.join(root, 'evil.txt')), false);
    assert.ok(JSON.stringify(messages).includes('EXTRA_TOOL_DROPPED') && JSON.stringify(messages).includes('write_file'),
      'model was nudged naming the dropped call');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('451 exactly-one prompt: extra call dropped, named tool kept', async () => {
  const held = new Map();
  const write = { name: 'write_file', args: { path: 'x.txt', content: 'x' } };
  const list = { name: 'list_dir', args: { path: '.' } };
  const dropped = applyToolDiscipline([write, list], held, {
    prompt: 'Use exactly one tool: list_dir on . and then answer',
  });
  assert.equal(dropped.length, 1);
  assert.equal(dropped[0].call, write);
  assert.match(held.get(write), /EXTRA_TOOL_DROPPED: write_file/);
  assert.equal(held.has(list), false);

  // Integration: same shape through the turn loop executes one tool.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-451-'));
  const executed = [];
  const seen = [];
  try {
    const messages = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Use exactly one tool: list_dir on . and then answer' }];
    await captureLog(() => turn(
      fakeModel,
      messages,
      null, root,
      batchTurn('one', [
        { name: 'list_dir', args: { path: '.' } },
        { name: 'read_file', args: { path: 'a.js' } },
      ], executed, seen),
      {}, {
        maxSteps: 4, autoContinue: false, verify: { enabled: false },
        toolRunner: async (name) => { executed.push(name); return 'a.js'; },
      },
    ));
    assert.deepEqual(executed, ['list_dir']);
    assert.ok(JSON.stringify(messages).includes('EXTRA_TOOL_DROPPED') && JSON.stringify(messages).includes('read_file'));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('451 edit task: write + read both execute, discipline off', async () => {
  assert.equal(promptToolIntent('Fix the bug in a.js and write the corrected file').readOnly, false);
  assert.equal(promptToolIntent('Fix src/app.js, do not edit the tests').readOnly, false);
  assert.equal(promptToolIntent('List the files and explain the layout').readOnly, true);
  const held = new Map();
  const dropped = applyToolDiscipline([
    { name: 'read_file', args: { path: 'a.js' } },
    { name: 'write_file', args: { path: 'b.js', content: 'x' } },
    { name: 'bash', args: { command: 'rm old.txt' } },
  ], held, { prompt: 'Read a.js, write b.js, and remove old.txt' });
  assert.deepEqual(dropped, []);
  assert.equal(held.size, 0);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-451-'));
  const executed = [];
  const seen = [];
  try {
    await captureLog(() => turn(
      fakeModel,
      [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Update the project: read a.js then write b.js with the new content' }],
      null, root,
      batchTurn('edit', [
        { name: 'read_file', args: { path: 'a.js' } },
        { name: 'write_file', args: { path: 'b.js', content: 'export const x = 1;' } },
      ], executed, seen),
      {}, {
        maxSteps: 4, autoContinue: false, verify: { enabled: false },
        toolRunner: async (name, args) => { executed.push(name); return name === 'write_file' ? `Wrote ${args.path}` : 'old'; },
      },
    ));
    assert.deepEqual(executed, ['read_file', 'write_file']);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('451 mutating shell/delete dropped on read intent; unknown keeps its reason', () => {
  assert.equal(isMutatingCall({ name: 'bash', args: { command: 'rm -rf build' } }), true);
  assert.equal(isMutatingCall({ name: 'bash', args: { command: 'ls -la' } }), false);
  assert.equal(isMutatingCall({ name: 'bash', args: { command: 'npm test' } }), false);
  assert.equal(isMutatingCall({ name: 'delete_file', args: { path: 'x' } }), true);
  const unknown = { name: 'job-tracker', args: {} };
  const held = new Map([[unknown, 'UNKNOWN_TOOL: no such tool']]);
  const dropped = applyToolDiscipline([
    { name: 'grep', args: { pattern: 'foo' } },
    { name: 'bash', args: { command: 'echo hi > out.txt' } },
    unknown,
  ], held, { prompt: 'Search the codebase for foo and explain where it is used' });
  assert.equal(dropped.length, 1);
  assert.equal(dropped[0].call.name, 'bash');
  assert.equal(held.get(unknown), 'UNKNOWN_TOOL: no such tool', 'existing reject untouched');
  // Audit 452 superseded the lone-call exemption: a lone mutating
  // call on a read ask is held too (resume/fix flows pass
  // allowMutating). Finish/continue asks are not read-only.
  const loneHeld = new Map();
  const lone = { name: 'write_file', args: { path: 'c.mjs', content: 'x' } };
  assert.equal(applyToolDiscipline([lone], loneHeld,
    { prompt: 'List the files here' }).length, 1);
  assert.match(loneHeld.get(lone), /EXTRA_TOOL_DROPPED: write_file/);
  assert.equal(promptToolIntent('Finish the project: src/a.mjs, src/b.mjs with a real check').readOnly, false);
});

test('451 silent assert script: exit 0 + asserts passed with count, zero null, fail failed', async () => {
  const body = "import assert from 'node:assert';\nassert.equal(1, 1);\nassert.ok(true);\n// assert.equal(2, 2) in a comment does not count\nconst s = 'expect(nope)';\n";
  assert.equal(countTestAssertions(body), 2);
  assert.equal(countTestAssertions('expect(x).toBe(1); y.should.equal(2);'), 2);
  assert.equal(countTestAssertions('console.log("hi");'), 0);

  const ev = plainNodeTestEvidence('node api.test.js', 'exit 0\n(no output)', { testFileBody: body });
  assert.equal(ev.status, 'passed');
  assert.equal(ev.assertCount, 2);
  assert.match(ev.evidence, /2 assertion\(s\)/);
  assert.equal(plainNodeTestStatus('node api.test.js', 'exit 0\n', { assertCount: 3 }), 'passed');
  assert.equal(observedCheckStatus('node api.test.js', 'exit 0\n(no output)', { testFileBody: body }), 'passed');

  // Echo / no-assert script still proves nothing (audit 445 kept).
  assert.equal(plainNodeTestStatus('node api.test.js', 'exit 0\nhi\n', { testFileBody: 'console.log("hi");' }), null);
  assert.equal(plainNodeTestStatus('node api.test.js', 'exit 0\nPASS\n', { testFileBody: 'console.log("PASS");' }), null);
  assert.equal(observedCheckStatus('node api.test.js', 'exit 0\n', {}), null);

  // Failing assert: nonzero exit is failed even with asserts present.
  assert.equal(plainNodeTestStatus('node api.test.js', 'exit 1\nAssertionError: 1 !== 2', { testFileBody: body }), 'failed');
  assert.equal(observedCheckStatus('node api.test.js', 'exit 1\n', { testFileBody: body }), 'failed');

  // Bounded file read the bin wiring uses.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-451-'));
  try {
    fs.writeFileSync(path.join(root, 'api.test.js'), body);
    assert.equal(await readPlainTestFileBody(root, 'node api.test.js'), body);
    assert.equal(await readPlainTestFileBody(root, 'node ../api.test.js'), null);
    assert.equal(await readPlainTestFileBody(root, 'npm test'), null);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
