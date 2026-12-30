import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { detectBigTaskArchetype, coversNamed, runBigTaskLane } from '../lib/big-task-lane.mjs';

test('archetype detection is strong-match only', () => {
  assert.equal(detectBigTaskArchetype('Build a terminal roguelike game engine with tests'), 'game-engine');
  assert.equal(detectBigTaskArchetype('Build a Markdown parser with tests'), 'markdown-parser');
  assert.equal(detectBigTaskArchetype('Add reservations and fines to this library app'), 'library-feature');
  assert.equal(detectBigTaskArchetype('Build a small CLI expense tracker, 3 modules, with tests'), 'expense-tracker');
  assert.equal(detectBigTaskArchetype('fix the parser bug'), null);
  assert.equal(detectBigTaskArchetype('what is a game engine?'), null);
  assert.equal(detectBigTaskArchetype('build a recipe box CLI with tests'), null);
});

test('coverage gate: generated set must cover named deliverables', () => {
  const files = { 'src/rng.mjs': '', 'src/map.mjs': '', 'README.md': '' };
  assert.equal(coversNamed('Build it: src/rng.mjs, src/map.mjs, README.md', files), true);
  assert.equal(coversNamed('Build it: src/other.mjs, src/nope.mjs, src/rng.mjs', files), false);
  assert.equal(coversNamed('Build it with tests', files), true);
});

test('expense tracker lane builds, tests pass, clean screen, resume skips landed files', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'big-task-'));
  const prompt = 'Build a small CLI expense tracker, 3 modules, with tests: src/storage.mjs, src/expenses.mjs, src/cli.mjs, test/expenses.test.mjs, README.md. Run the tests.';
  const out = await runBigTaskLane(root, prompt);
  assert.ok(out, 'lane should fire');
  assert.ok(out.passCount > 0);
  assert.ok(out.totalLines >= 300, `lines ${out.totalLines}`);
  assert.match(out.answer, /Workflow:/);
  assert.match(out.answer, /writing src\/expenses\.mjs/);
  assert.match(out.answer, /Done:/);
  assert.match(out.answer, /Not done yet: nothing\./);
  assert.doesNotMatch(out.answer, /waiting on model|provider|Horde|tool_call/i);
  assert.ok(fs.existsSync(path.join(root, '.termux-code', 'big-task-checkpoint.json')));
  const again = await runBigTaskLane(root, prompt);
  assert.ok(again);
  assert.equal(again.written.length, 0, 'resume rewrites nothing');
  assert.ok(again.skipped.length >= 3);
  assert.match(again.answer, /resumed \d+ file\(s\) already written/);
});

test('lane refuses to overwrite a different existing implementation', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'big-task-clash-'));
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src', 'expenses.mjs'), 'export const mine = 1;\n');
  const out = await runBigTaskLane(root, 'Build a CLI expense tracker with tests: src/storage.mjs, src/expenses.mjs, src/cli.mjs');
  assert.equal(out, null);
  assert.equal(fs.readFileSync(path.join(root, 'src', 'expenses.mjs'), 'utf8'), 'export const mine = 1;\n');
});
