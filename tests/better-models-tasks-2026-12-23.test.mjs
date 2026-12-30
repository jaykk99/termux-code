import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isUncensoredModel, UNCENSORED_MARK } from '../lib/uncensored.mjs';
import { detectBigBuild } from '../lib/big-build.mjs';
import { workspacePreflight, discoverTestCommand } from '../lib/workspace-preflight.mjs';
import { parseRenameIntent, runRenameLane } from '../lib/rename-lane.mjs';
import { workflowDiagram, workflowSteps } from '../lib/workflow-diagram.mjs';
import { CORE_TASK_TOOLS, taskToolScope } from '../lib/tools.mjs';

test('obliterated marker admits the probed build class', () => {
  assert.ok(UNCENSORED_MARK.test('Qwen4-35B-A3B-OBLITERATED'));
  assert.equal(isUncensoredModel({ provider: 'horde', id: 'koboldcpp/Qwen4-35B-A3B-OBLITERATED' }), true);
  // Removed 2026-12-25: Qwen3-Coder-Next refused a real owner prompt.
  assert.equal(isUncensoredModel({ provider: 'horde', id: 'koboldcpp/Qwen3-Coder-Next' }), false);
  assert.equal(isUncensoredModel({ provider: 'horde', id: 'koboldcpp/RPBizkit-Gemma4-v2-26B-A4B' }), true);
});

test('refused sibling build stays out despite the name', () => {
  assert.equal(isUncensoredModel({ provider: 'horde', id: 'koboldcpp/Qwen4-35B-A3B' }), false); // refused re-probe
  assert.equal(isUncensoredModel({ provider: 'horde', id: 'Qwen/Qwen4-35B-A3B' }), true);
});

test('small build with tests is not forced into the 1000-line lane', () => {
  const small = detectBigBuild('Build a small CLI expense tracker split into 3 modules with storage, commands and tests, then run the tests');
  assert.equal(small.needed, false);
  const big = detectBigBuild('Build a CLI expense tracker app with storage, commands, reports and tests');
  assert.equal(big.needed, true);
  const explicit = detectBigBuild('Build a small app, at least 1000 lines with tests');
  assert.equal(explicit.needed, true);
});

test('workspace preflight reads files and runs tests locally', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-pre-'));
  fs.writeFileSync(path.join(root, 'slugify.mjs'), 'export const slugify = (s) => s.toLowerCase();\n');
  fs.mkdirSync(path.join(root, 'test'));
  fs.writeFileSync(path.join(root, 'test', 'slugify.test.mjs'),
    "import test from 'node:test';\nimport assert from 'node:assert';\nimport { slugify } from '../slugify.mjs';\ntest('slug', () => assert.equal(slugify('A B'), 'a-b'));\n");
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ type: 'module', scripts: { test: 'node --test' } }));
  assert.equal(discoverTestCommand(root, ['package.json']), 'npm test');
  const pre = workspacePreflight(root, { prompt: 'Fix slugify.mjs, tests failing' });
  assert.ok(pre);
  assert.match(pre.note, /slugify\.mjs/);
  assert.match(pre.note, /already run locally/);
  assert.match(pre.note, /exit 1/);
  assert.match(pre.note, /FIRST reply/);
});

test('preflight returns null for empty or huge workspaces', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-pre2-'));
  assert.match(workspacePreflight(root, {}).note, /was empty; already scaffolded/);
  for (let i = 0; i < 45; i++) fs.writeFileSync(path.join(root, `f${i}.mjs`), 'export {};\n');
  assert.equal(workspacePreflight(root, {}), null);
});

test('rename lane renames everywhere, verifies tests, reverts on failure', () => {
  assert.deepEqual(parseRenameIntent('Rename the function calcTotal to calculateOrderTotal everywhere'), { from: 'calcTotal', to: 'calculateOrderTotal' });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-ren-'));
  fs.writeFileSync(path.join(root, 'pricing.mjs'), 'export const calcTotal = (a, b) => a + b;\n');
  fs.writeFileSync(path.join(root, 'app.mjs'), "import { calcTotal } from './pricing.mjs';\nexport const x = calcTotal(1, 2);\n");
  fs.mkdirSync(path.join(root, 'test'));
  fs.writeFileSync(path.join(root, 'test', 'p.test.mjs'), "import test from 'node:test';\nimport assert from 'node:assert';\nimport { calculateOrderTotal } from '../pricing.mjs';\ntest('t', () => assert.equal(calculateOrderTotal(1,2), 3));\n");
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ type: 'module', scripts: { test: 'node --test' } }));
  const out = runRenameLane(root, 'Rename calcTotal to calculateOrderTotal everywhere, run tests');
  assert.ok(out);
  assert.equal(out.replacements, 3);
  assert.match(out.answer, /^Done:/m);
  assert.match(out.answer, /^Not done yet: nothing\./m);
  assert.match(out.answer, /^Next:/m);
  assert.doesNotMatch(fs.readFileSync(path.join(root, 'app.mjs'), 'utf8'), /calcTotal(?!e)/);
});

test('workflow diagram is sized to the task, work words only', () => {
  const fix = workflowDiagram('Fix the failing tests in slugify.mjs');
  assert.match(fix, /Workflow:/);
  assert.match(fix, /Make the fix/);
  assert.doesNotMatch(fix, /provider|route|queue|model/i);
  const build = workflowSteps('Build src/a.mjs src/b.mjs src/cli.mjs with tests');
  assert.ok(build.some((s) => s.includes('src/cli.mjs')));
  assert.equal(workflowDiagram('hello there'), null);
  const simple = workflowSteps('Create greeting.txt in this folder with the single line: hello from termux-code. Then read it back.');
  assert.ok(simple.some((s) => /Write greeting\.txt/.test(s)), simple.join('\n'));
  assert.ok(simple.some((s) => /Read greeting\.txt/.test(s)), simple.join('\n'));
  assert.equal(simple.some((s) => /Scaffold locally|Write the code \+ tests/i.test(s)), false, 'a single text file is not a code build');
});

test('core tool subset is tight, exact names only', () => {
  assert.ok(CORE_TASK_TOOLS.size <= 16);
  const scope = taskToolScope('fix the bug in src/app.mjs and run tests');
  assert.ok(scope('edit_file') && scope('run_tests'));
  assert.equal(scope('browser'), false);
  assert.equal(scope('money'), false);
  assert.equal(scope('phone_control'), false);
});
