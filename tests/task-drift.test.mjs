import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { taskAnchor, withTaskAnchor, driftStep, driftNote } from '../lib/task-drift.mjs';
import { modelTier, isWeakRung } from '../lib/task-routing.mjs';
import { turn } from '../bin/termux-code.mjs';

const PROMPT = 'Create math.mjs exporting add(a,b) and math.test.mjs with node:test. Run node --test.';

test('anchor pins verbatim ask, deliverables and check into the system block every step', () => {
  const anchor = taskAnchor(PROMPT, { checkCommand: 'node --test' });
  assert.deepEqual(anchor.deliverables, ['math.mjs', 'math.test.mjs']);
  const once = withTaskAnchor('SYS', anchor, { doneFiles: ['math.mjs'] });
  assert.match(once, /Original ask, verbatim: Create math\.mjs/);
  assert.match(once, /math\.mjs \(written\), math\.test\.mjs \(still open\)/);
  assert.match(once, /Check that proves it: node --test/);
  const twice = withTaskAnchor(once, anchor, { doneFiles: ['math.mjs', 'math.test.mjs'] });
  assert.equal(twice.match(/Task anchor/g).length, 1, 'block is rewritten, not stacked');
  assert.match(twice, /math\.test\.mjs \(written\)/);
});

test('driftStep flags unrelated writes and late research, never exploration', () => {
  const anchor = taskAnchor(PROMPT);
  const write = (p) => ({ name: 'write_file', args: { path: p } });
  assert.equal(driftStep({ calls: [write('notes.txt')], anchor }).drift, true);
  assert.equal(driftStep({ calls: [write('math.mjs')], anchor }).drift, false);
  assert.equal(driftStep({ calls: [write('package.json')], anchor }).drift, false);
  assert.equal(driftStep({ calls: [{ name: 'read_file', args: { path: 'whatever.js' } }], anchor }).drift, false);
  assert.equal(driftStep({ calls: [{ name: 'web_search', args: {} }], anchor, researchSteps: 1 }).drift, false);
  assert.equal(driftStep({ calls: [{ name: 'web_search', args: {} }], anchor, researchSteps: 9 }).drift, true);
  assert.equal(driftStep({ calls: [{ name: 'fetch_url', args: {} }], anchor, changedFiles: ['math.mjs'] }).drift, true);
  assert.equal(driftStep({ calls: [write('notes.txt')], anchor, changedFiles: ['math.mjs', 'math.test.mjs'] }).drift, false);
  // Live 2026-12-17 fs_utils shape: re-reading the invented side file
  // and a plan anchored on it are drift continuing, not exploration.
  assert.equal(driftStep({ calls: [{ name: 'read_file', args: { path: 'fs_utils.mjs' } }], anchor, changedFiles: ['fs_utils.mjs'] }).drift, true);
  assert.equal(driftStep({ calls: [{ name: 'todo_write', args: { todos: [{ content: 'Create complete fs_utils.mjs' }] } }], anchor }).drift, true);
  // A todo mentioning the deliverable is neutral, not progress:
  // mention-as-served let drift/serve-token/drift loop to budget.
  const todoStep = driftStep({ calls: [{ name: 'todo_write', args: { todos: [{ content: 'Write math.mjs' }] } }], anchor });
  assert.equal(todoStep.served, false);
  assert.equal(todoStep.drift, false);
  assert.equal(driftStep({ calls: [{ name: 'list_dir', args: { path: '.' } }], anchor }).served, false);
  // gemma-4-31B heretic is weak for heavy work despite its size label.
  assert.equal(modelTier({ id: 'koboldcpp/gemma-4-31B-it-heretic', label: 'gemma' }), 1);
  assert.equal(isWeakRung({ id: 'koboldcpp/gemma-4-31B-it-heretic', provider: 'horde' }), true);
  assert.match(driftNote({ anchor, missing: ['math.test.mjs'], sideWork: [{ what: 'notes.txt' }] }),
    /Back to your task:.*Next unfinished deliverable: math\.test\.mjs/);
});

test('a drifting model is re-anchored and finishes the original deliverables', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-drift-'));
  const metrics = {};
  const model = { id: 'x', provider: 'kilo', auth: 'none', label: 'x uncensored' };
  const tool = (name, args) => ({ text: '', toolCalls: [{ name, args }], assistantMessage: { role: 'assistant', content: '' } });
  const prose = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
  const replies = [
    tool('write_file', { path: 'random-notes.txt', content: 'side quest\n' }),
    tool('write_file', { path: 'other-idea.txt', content: 'more side quest\n' }),
    tool('write_file', { path: 'math.mjs', content: 'export const add = (a, b) => a + b;\n' }),
    tool('write_file', { path: 'math.test.mjs', content: "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { add } from './math.mjs';\ntest('add', () => assert.equal(add(2, 3), 5));\n" }),
    tool('bash', { command: 'node --test' }),
    prose('Done.'),
    prose('Done.'),
  ];
  const seenSystems = [];
  const lines = [];
  const realLog = console.log;
  console.log = (...a) => lines.push(a.join(' '));
  try {
    const messages = [{ role: 'system', content: 'sys' }, { role: 'user', content: PROMPT }];
    const out = await turn(model, messages, null, root,
      async () => { seenSystems.push(messages[0].content); return replies.shift() ?? prose('Done.'); },
      {}, { maxSteps: 10, autoContinue: false, metrics, qualityGates: true,
        verify: { enabled: true, command: 'node --test', approved: true } });
    assert.ok(out, lines.join('\n'));
    assert.equal(metrics.stopReason, 'verified_answer', lines.join('\n'));
    assert.equal(metrics.drift.reanchors, 1);
    assert.deepEqual(metrics.drift.sideWork.map((s) => s.what), ['random-notes.txt', 'other-idea.txt']);
    assert.deepEqual(metrics.reportSideWork.map((s) => s.what), ['random-notes.txt', 'other-idea.txt'],
      'side work recorded for the full report');
    assert.ok(lines.some((l) => /Back to your task|Drift capped/.test(l)), lines.join('\n'));
    assert.ok(seenSystems.every((s) => s.includes('Original ask, verbatim: Create math.mjs')),
      'anchor pinned in context every step');
    assert.match(metrics.taskGoal, /Create math\.mjs/);
  } finally {
    console.log = realLog;
    await rm(root, { recursive: true, force: true });
  }
});
