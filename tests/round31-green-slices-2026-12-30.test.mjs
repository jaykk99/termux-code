import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  SLICE_BUDGET_DEFAULT_MS, OVERALL_WALL_DEFAULT_MS, resolveSliceBudgets,
  buildSlicePlan, extractPromptFiles, sliceStartLine, workspaceLineCounts,
  workspaceSnapshots, addedLinesBetween,
  parseTestOutput, slicesSummaryLines, testResultLabel,
} from '../lib/slices.mjs';
import { parseArgs } from '../lib/cli-args.mjs';
import { taskSummaryLines } from '../lib/task-summary.mjs';

const PROMPT = `Build a working Node ESM URL shortener service in the current directory using only Node built-ins. Only create these four files: package.json (type module, test script node --test), src/shortener.mjs, tests/shortener.test.js, README.md.
Put ALL logic in src/shortener.mjs exporting: validateUrl(url) returning {ok, error}; class Shortener with shorten(url); resolve(code); stats(code); runCli(argv, io) supporting shorten/resolve.
tests/shortener.test.js must use node:test with exactly 3 tests: validateUrl; Shortener shorten/resolve/stats; runCli output.`;

test('round31 job1: plan time splits a multi-file prompt into 3 green slices', () => {
  const plan = buildSlicePlan(PROMPT);
  assert.ok(plan);
  assert.equal(plan.slices.length, 6);
  assert.equal(plan.newLineTarget, 150);
  assert.equal(plan.sourceFile, 'src/shortener.mjs');
  assert.equal(plan.testFile, 'tests/shortener.test.js');
  assert.equal(plan.testCommand, 'node --test tests/shortener.test.js');
  assert.deepEqual(plan.files, ['package.json', 'src/shortener.mjs', 'tests/shortener.test.js', 'README.md']);
  assert.equal(plan.exports.length, 5);
  assert.deepEqual(plan.slices.map((s) => s.exports.length), [1, 1, 1, 1, 1, 0]);
  assert.match(plan.slices[0].prompt, /Round 33 slice 1 of 6/);
  assert.match(plan.slices[0].prompt, /at most about 150 new source and test lines/);
  assert.match(plan.slices[0].prompt, /End it only when code is written and a real test passes/);
  assert.match(plan.slices[0].prompt, /Do not write the README or later exports yet/);
  assert(matchSlice(plan.slices[1], /Extend src\/shortener\.mjs/));
  assert.match(plan.slices[5].prompt, /Write README\.md/);
  assert.match(plan.slices[5].prompt, /make every test pass/);
});

function matchSlice(slice, re) { return re.test(slice.prompt); }

test('round31 job1: a prompt without a source and test file is not sliced', () => {
  assert.equal(buildSlicePlan('Write note.txt with hello, then check it exists.'), null);
  assert.equal(buildSlicePlan('Create README.md only.'), null);
  assert.equal(extractPromptFiles('Only create package.json and src/a.mjs').includes('src/a.mjs'), true);
});

test('round31 job2: slice and overall budgets are 480s and 1800s, settable by CLI or env, and printed at start', () => {
  assert.equal(resolveSliceBudgets({ args: {}, env: {} }).perSliceMs, SLICE_BUDGET_DEFAULT_MS);
  assert.equal(resolveSliceBudgets({ args: {}, env: {} }).overallMs, OVERALL_WALL_DEFAULT_MS);
  assert.equal(SLICE_BUDGET_DEFAULT_MS, 480_000);
  assert.equal(OVERALL_WALL_DEFAULT_MS, 1_800_000);
  const cli = resolveSliceBudgets({ args: { sliceBudget: 300, overallWall: 1200 }, env: { TERMUX_CODE_SLICE_BUDGET_MS: '600000', TERMUX_CODE_OVERALL_WALL_MS: '2400000' } });
  assert.deepEqual(cli, { perSliceMs: 300_000, overallMs: 1_200_000 });
  const env = resolveSliceBudgets({ args: {}, env: { TERMUX_CODE_SLICE_BUDGET_MS: '240000', TERMUX_CODE_OVERALL_WALL_MS: '900000' } });
  assert.deepEqual(env, { perSliceMs: 240_000, overallMs: 900_000 });
  const plan = buildSlicePlan(PROMPT);
  const line = sliceStartLine({ plan, ...env });
  assert.match(line, /^Slices: 6 planned/);
  assert.match(line, /per-slice budget 4m/);
  assert.match(line, /overall wall 15m/);
  assert.match(line, /max 150 new lines\/slice/);
  const parsed = parseArgs(['--slice-budget', '300', '--overall-wall', '1200']);
  assert.equal(parsed.sliceBudget, 300);
  assert.equal(parsed.overallWall, 1200);
  assert.equal(parseArgs(['--slice-budget', '1']).error, '--slice-budget needs whole seconds from 5 to 3600, got "1"');
});

test('round31 job2: Slices summary has slice, outcome, lines and test result; failed slices are not counted', () => {
  const results = [
    { index: 1, total: 3, title: 'core', counted: true, lines: 80, test: { tests: 2, pass: 2, fail: 0, ok: true } },
    { index: 2, total: 3, title: 'extend', counted: false, reason: 'budget — state saved', lines: 40, test: { tests: 3, pass: 2, fail: 1, ok: false } },
    { index: 3, total: 3, title: 'finish', counted: true, lines: 120, test: { tests: 4, pass: 4, fail: 0, ok: true } },
  ];
  const lines = slicesSummaryLines(results);
  assert.match(lines[0], /^Slices: 3 planned · 2 counted · 200 counted lines/);
  assert.match(lines[1], /slice 1\/3 \| counted \(done\/verified\) \| lines 80 \| repairs 0 \| test passed \(2 tests\) \| files none \| core/);
  assert.match(lines[2], /slice 2\/3 \| not counted \(budget — state saved\) \| lines 0 \| repairs 0 \| test failed \(3 tests, 1 failed\) \| files none \| extend/);
  assert.match(lines[3], /slice 3\/3 \| counted \(done\/verified\) \| lines 120 \| repairs 0 \| test passed \(4 tests\) \| files none \| finish/);
  assert.equal(testResultLabel({ timedOut: true }), 'timed out');
  assert.equal(testResultLabel(null), 'not run');
  const summary = taskSummaryLines({
    summaryFiles: [{ path: 'src/a.mjs', action: 'created', detail: '10 lines' }],
    summaryChecks: [{ command: 'node --test tests/a.test.js', status: 'passed' }],
    verification: 'passed', stopReason: 'verified_answer', sliceResults: results,
  }).join('\n');
  assert.match(summary, /Slices: 3 planned · 2 counted · 200 counted lines/);
  assert.match(summary, /slice 2\/3 \| not counted/);
});

test('round31 job3: real test output must pass at least one test and exit 0; workspace line counts match wc -l', () => {
  const pass = parseTestOutput('ℹ tests 3\nℹ pass 3\nℹ fail 0\n', 0);
  assert.equal(pass.ok, true);
  assert.equal(pass.pass, 3);
  const zero = parseTestOutput('ℹ tests 0\nℹ pass 0\nℹ fail 0\n', 0);
  assert.equal(zero.ok, false, 'zero tests is not a real passing test');
  const failed = parseTestOutput('ℹ tests 3\nℹ pass 2\nℹ fail 1\n', 1);
  assert.equal(failed.ok, false);
  assert.equal(parseTestOutput('# tests 1\n# pass 1\n# fail 0\n', 0).ok, true);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-slices-lines-'));
  try {
    fs.mkdirSync(path.join(root, 'src'));
    fs.writeFileSync(path.join(root, 'src/a.mjs'), 'a\nb\n');
    fs.writeFileSync(path.join(root, 'package.json'), '{\n  "type": "module"\n}\n');
    const counts = workspaceLineCounts(root);
    assert.equal(counts.byFile['src/a.mjs'], 2);
    assert.equal(counts.byFile['package.json'], 3);
    assert.equal(counts.total, 5);
    const before = workspaceSnapshots(root);
    fs.writeFileSync(path.join(root, 'src/a.mjs'), 'a\nc\n');
    const after = workspaceSnapshots(root);
    assert.equal(addedLinesBetween(before, after), 1, 'one replaced line counts as one added line');
    fs.writeFileSync(path.join(root, 'src/b.mjs'), 'x\ny\n');
    assert.equal(addedLinesBetween(after, workspaceSnapshots(root)), 2, 'new file lines are added lines');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
