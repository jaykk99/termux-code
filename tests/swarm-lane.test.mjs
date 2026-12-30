import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildManifest, classifyKind } from '../lib/swarm/manifest.mjs';
import { runSwarmLane } from '../lib/swarm-lane.mjs';

test('manifest parses massive build outside archetypes', () => {
  const m = buildManifest('Build a complete spreadsheet formula engine in Node ESM with tests, at least 1500 lines total. Files: src/lexer.mjs (tokenizer), src/parser.mjs (AST), src/evaluator.mjs (evaluate), src/sheet.mjs (cells), src/functions.mjs (library), src/cli.mjs (terminal), README.md.');
  assert.ok(m);
  assert.equal(m.domain, 'spreadsheet formula engine');
  assert.equal(m.target, 1500);
  assert.ok(m.modules.some((x) => x.kind === 'sheet'));
  assert.ok(m.modules.some((x) => x.kind === 'app'));
  assert.ok(m.waves.length >= 3);
});

test('manifest gates small and fix tasks out', () => {
  assert.equal(buildManifest('fix the parser bug'), null);
  assert.equal(buildManifest('Build a small todo CLI with tests'), null);
  assert.equal(buildManifest('what is a scheduler?'), null);
});

test('kind classification covers systems and world shapes', () => {
  assert.equal(classifyKind('cron', 'expression parser'), 'cron');
  assert.equal(classifyKind('broker', 'pub/sub routing'), 'broker');
  assert.equal(classifyKind('collision', 'circle response'), 'collision');
  assert.equal(classifyKind('objects', 'blobs and trees'), 'objects');
  assert.equal(classifyKind('weather', 'station readings'), 'generic');
});

test('swarm lane builds spreadsheet engine, clean screen, resume skips', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-'));
  const prompt = 'Build a complete spreadsheet formula engine in Node ESM with tests, at least 1500 lines total. Files: src/lexer.mjs (formula tokenizer with cell refs), src/parser.mjs (AST with precedence), src/evaluator.mjs (evaluate formulas), src/sheet.mjs (cells and recalculation), src/functions.mjs (built-in library), src/cli.mjs (terminal), test/sheet.test.mjs, README.md. No external dependencies. Run the tests.';
  const out = await runSwarmLane(root, prompt);
  assert.ok(out, 'swarm lane should fire');
  assert.ok(out.passCount >= 20, `pass ${out.passCount}`);
  assert.ok(out.totalLines >= 1200, `lines ${out.totalLines}`);
  assert.match(out.answer, /Workflow:/);
  assert.match(out.answer, /parallel waves/);
  assert.match(out.answer, /Done:/);
  assert.doesNotMatch(out.answer, /waiting on model|provider|Horde|tool_call/i);
  assert.ok(fs.existsSync(path.join(root, '.termux-code', 'swarm-checkpoint.json')));
  assert.ok(fs.existsSync(path.join(root, '.termux-code', 'swarm-attempts.jsonl')));
  const again = await runSwarmLane(root, prompt);
  assert.ok(again);
  assert.equal(again.written.length, 0, 'resume rewrites nothing');
  assert.match(again.answer, /resumed \d+ file\(s\) already written/);
});

test('swarm lane refuses to overwrite a different implementation', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-clash-'));
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src', 'sheet.mjs'), 'export const mine = 1;\n');
  const out = await runSwarmLane(root, 'Build a complete spreadsheet formula engine with tests, at least 1500 lines. Files: src/lexer.mjs, src/parser.mjs, src/evaluator.mjs, src/sheet.mjs, src/functions.mjs, src/cli.mjs.');
  assert.equal(out, null);
  assert.equal(fs.readFileSync(path.join(root, 'src', 'sheet.mjs'), 'utf8'), 'export const mine = 1;\n');
});
