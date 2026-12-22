/**
 * Plan file without a permission gate: /plan <task> writes
 * .termux-code/plans/<id>.md and pins its checklist; nothing asks yes/no.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  createPlanFile, readPlanFile, updatePlanStep, listPlanFiles,
  planPinNote, parsePlanChecklist, checklistFromTask, planTodoItems, PLAN_DIR, planId,
} from '../lib/plan-file.mjs';

const tmp = () => mkdtemp(path.join(os.tmpdir(), 'tc-planfile-'));

test('createPlanFile writes .termux-code/plans/<id>.md with a pinned checklist', async () => {
  const root = await tmp();
  try {
    const plan = await createPlanFile(root, 'Fix the parser\nTest the parser', { id: 'fix-parser' });
    assert.equal(plan.ok, true);
    assert.equal(plan.id, 'fix-parser');
    assert.equal(plan.rel, '.termux-code/plans/fix-parser.md');
    assert.equal(plan.path, path.join(root, PLAN_DIR, 'fix-parser.md'));
    const text = await readFile(plan.path, 'utf8');
    assert.match(text, /# Plan fix-parser/);
    assert.match(text, /## Task/);
    assert.match(text, /Fix the parser/);
    assert.match(text, /## Checklist/);
    assert.match(text, /- \[ \] Fix the parser/);
    assert.match(text, /- \[ \] Test the parser/);
    const read = await readPlanFile(root, 'fix-parser');
    assert.equal(read.ok, true);
    assert.deepEqual(read.steps.map((s) => s.text), ['Fix the parser', 'Test the parser']);
    assert.deepEqual(planTodoItems(read.steps), [
      { content: 'Fix the parser', status: 'pending' },
      { content: 'Test the parser', status: 'pending' },
    ]);
    const pin = planPinNote(plan);
    assert.match(pin, /Plan file pinned: \.termux-code\/plans\/fix-parser\.md/);
    assert.match(pin, /1\. Fix the parser/);
    assert.match(pin, /2\. Test the parser/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('bullets and numbered lines become individual checklist steps', () => {
  const steps = checklistFromTask('Ship the feature:\n- write module\n- add tests\n2. run suite');
  assert.deepEqual(steps, ['Ship the feature:', 'write module', 'add tests', 'run suite']);
  assert.deepEqual(checklistFromTask('One sentence.'), ['One sentence.']);
  assert.deepEqual(checklistFromTask('   '), ['Complete the task']);
  const items = planTodoItems([{ text: 'done step', done: true }, { text: 'open step', done: false }]);
  assert.deepEqual(items, [
    { content: 'done step', status: 'completed' },
    { content: 'open step', status: 'pending' },
  ]);
});

test('plan ids are slugged and unsafe ids or empty tasks are rejected', async () => {
  const root = await tmp();
  try {
    assert.match(planId('Fix the seam now!', new Date(0)), /^fix-the-seam-now-[a-z0-9]+-[a-z0-9]+$/);
    const empty = await createPlanFile(root, '   ');
    assert.equal(empty.ok, false);
    assert.match(empty.error, /empty/);
    const bad = await createPlanFile(root, 'task', { id: '../escape' });
    assert.equal(bad.ok, false);
    assert.match(bad.error, /invalid plan id/);
    const auto = await createPlanFile(root, 'Auto named plan');
    assert.equal(auto.ok, true);
    assert.match(auto.rel, /^\.termux-code\/plans\/auto-named-plan-[a-z0-9]+-[a-z0-9]+\.md$/);
    const list = await listPlanFiles(root);
    assert.equal(list.length, 1);
    assert.equal(list[0].id, auto.id);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('updatePlanStep ticks a step in the plan file and parsePlanChecklist reads it back', async () => {
  const root = await tmp();
  try {
    const plan = await createPlanFile(root, 'Step one\nStep two', { id: 'tick' });
    assert.equal(plan.ok, true);
    const updated = await updatePlanStep(root, 'tick', 0, true);
    assert.equal(updated.ok, true);
    assert.equal(updated.steps[0].done, true);
    const read = await readPlanFile(root, 'tick');
    assert.deepEqual(read.steps, [
      { text: 'Step one', done: true },
      { text: 'Step two', done: false },
    ]);
    const outOfRange = await updatePlanStep(root, 'tick', 99, true);
    assert.equal(outOfRange.ok, false);
    const missing = await readPlanFile(root, 'missing');
    assert.equal(missing.ok, false);
    assert.equal(parsePlanChecklist('- [x] a\n- [ ] b').length, 2);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('a plan file on disk pins the checklist without any approval step', async () => {
  const root = await tmp();
  try {
    // An existing plan file does not block later writes.
    const plan = await createPlanFile(root, 'Work through the list', { id: 'no-gate' });
    const pinned = planPinNote(plan);
    assert.doesNotMatch(pinned, /approve|permission|yes\/no|proceed\?/i);
    await writeFile(path.join(root, 'work.txt'), 'changed without asking\n');
    assert.equal(await readFile(path.join(root, 'work.txt'), 'utf8'), 'changed without asking\n');
    await stat(path.join(root, 'work.txt'));
  } finally { await rm(root, { recursive: true, force: true }); }
});
