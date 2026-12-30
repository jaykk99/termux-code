import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseTestFailure, buildRepairPrompt, repairLine,
  slicesSummaryLines, addedLinesForFiles, changedFilesBetween,
} from '../lib/slices.mjs';

const SYNTAX_OUT = `file:///tmp/ws/tests/site.test.js:10
### Heading 3";
^

SyntaxError: Invalid or unexpected token
    at compileSourceTextModule (node:internal/modules/esm/utils:319:16)
✖ /tmp/ws/tests/site.test.js (45.274372ms)
ℹ tests 1
ℹ pass 0
ℹ fail 1
`;

const ASSERTION_OUT = `test at ../../../tmp/ws/tests/a.test.js:12:3
✖ adds numbers (0.8ms)
  AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
  actual: 3
  expected: 4
      at TestContext.<anonymous> (file:///tmp/ws/tests/a.test.js:14:5)
`;

const CUSTOM_OUT = `file:///tmp/ws/tests/shortener.test.js:5
Error: [undefined] expected "invalid url ok false" but got true
    at assert (file:///tmp/ws/tests/shortener.test.js:5:18)
    at file:///tmp/ws/tests/shortener.test.js:21:3
✖ /tmp/ws/tests/shortener.test.js (36.6ms)
ℹ tests 1
ℹ pass 0
ℹ fail 1
`;

const RUNTIME_OUT = `✖ failing tests:

test at ../../../tmp/ws/tests/shortener.test.js:9:3
✖ accepts valid http URLs (0.84ms)
  TypeError [Error]: assert is not a function
      at TestContext.<anonymous> (file:///tmp/ws/tests/shortener.test.js:11:5)
`;

test('round32 job1: syntax error parses file and line so repair fixes the test file first', () => {
  const f = parseTestFailure(SYNTAX_OUT, { testFile: 'tests/site.test.js', root: '/tmp/ws' });
  assert.equal(f.kind, 'syntax');
  assert.equal(f.file, 'tests/site.test.js');
  assert.equal(f.line, 10);
  assert.match(f.message, /Invalid or unexpected token/);
  const prompt = buildRepairPrompt({
    slice: { index: 1, total: 3, title: 'core', testCommand: 'node --test tests/site.test.js', files: ['src/site.mjs', 'tests/site.test.js'] },
    failure: f, attempt: 1, maxAttempts: 3,
  });
  assert.equal(f.line, 10);
  assert.equal(f.column, 1);
  assert.match(prompt.split('\n')[0], /^REPAIR STEP 1 of 3 — TOP INSTRUCTION: Fix the syntax error in tests\/site\.test\.js:10:1 first, before any new code\./);
  assert.match(prompt, /Fix tests\/site\.test\.js first, before any new code/);
  assert.doesNotMatch(prompt, /Original task \(all requirements still apply\)/);
});

test('round32 job1: assertion parses file, line, expected and actual', () => {
  const f = parseTestFailure(ASSERTION_OUT, { testFile: 'tests/a.test.js', root: '/tmp/ws' });
  assert.equal(f.kind, 'assertion');
  assert.equal(f.file, 'tests/a.test.js');
  assert.equal(f.line, 12);
  assert.equal(f.testName, 'adds numbers');
  assert.equal(f.expected, '4');
  assert.equal(f.actual, '3');
  const prompt = buildRepairPrompt({ slice: { index: 1, total: 3, testCommand: 'node --test tests/a.test.js' }, failure: f });
  assert.match(prompt.split('\n')[0], /Fix the failing assertion in tests\/a\.test\.js:12:3 first: expected 4, actual 3/);
  assert.match(prompt, /Expected: 4/);
  assert.match(prompt, /Actual: 3/);
});

test('round32 job1: custom expected/but got message and runtime error parse cleanly', () => {
  const custom = parseTestFailure(CUSTOM_OUT, { testFile: 'tests/shortener.test.js', root: '/tmp/ws' });
  assert.equal(custom.kind, 'assertion');
  assert.equal(custom.file, 'tests/shortener.test.js');
  assert.equal(custom.expected, '"invalid url ok false"');
  assert.equal(custom.actual, 'true');
  const runtime = parseTestFailure(RUNTIME_OUT, { testFile: 'tests/shortener.test.js', root: '/tmp/ws' });
  assert.equal(runtime.kind, 'runtime');
  assert.equal(runtime.file, 'tests/shortener.test.js');
  assert.equal(runtime.line, 9);
  assert.match(runtime.message, /assert is not a function/);
});

test('round32 job1: repair line has step, file, error kind and result in one line', () => {
  const line = repairLine({
    sliceIndex: 2, sliceTotal: 3, attempt: 1, maxAttempts: 3,
    failure: { file: 'tests/a.test.js', line: 14, kind: 'assertion', expected: '4', actual: '3' },
    result: 'passed (1 test)',
  });
  assert.equal(line.includes('\n'), false);
  assert.match(line, /^\[repair\] slice 2\/3 step 1\/3 · tests\/a\.test\.js:14 · assertion · result: passed \(1 test\)/);
  assert.match(line, /expected 4, actual 3/);
});

test('round32 job2/3: empty slices, files and repair counts show in the Slices summary', () => {
  const before = { 'package.json': '{}\n', 'src/a.mjs': 'a\n', 'tests/a.test.js': 'old\n' };
  const after = { 'package.json': '{}\n', 'src/a.mjs': 'a\nb\n', 'tests/a.test.js': 'old\nnew\n' };
  assert.equal(addedLinesForFiles(before, after, ['src/a.mjs', 'tests/a.test.js']), 2);
  assert.deepEqual(changedFilesBetween(before, after), ['src/a.mjs', 'tests/a.test.js']);
  assert.equal(addedLinesForFiles(before, { ...before, 'README.md': 'x\n' }, ['src/a.mjs', 'tests/a.test.js']), 0);
  const results = [
    {
      index: 1, total: 3, title: 'core', counted: true, lines: 120,
      files: ['package.json', 'src/a.mjs', 'tests/a.test.js'],
      repairs: [{ step: 1, file: 'tests/a.test.js', line: 14, kind: 'assertion', result: 'passed' }],
      test: { tests: 3, pass: 3, fail: 0, ok: true },
    },
    {
      index: 2, total: 3, title: 'extend', counted: false,
      reason: 'empty slice — no new source or test line written (verified_answer; test passed)',
      files: ['src/a.mjs', 'tests/a.test.js'], repairs: [],
      test: { tests: 3, pass: 3, fail: 0, ok: true },
    },
    {
      index: 3, total: 3, title: 'finish', counted: false, reason: 'provider_error',
      files: ['README.md', 'src/a.mjs', 'tests/a.test.js'],
      repairs: [
        { step: 1, file: 'tests/a.test.js', line: 2, kind: 'syntax', result: 'failed' },
        { step: 2, file: 'tests/a.test.js', line: 2, kind: 'syntax', result: 'failed' },
      ],
      test: { tests: 1, pass: 0, fail: 1, ok: false },
    },
  ];
  const lines = slicesSummaryLines(results);
  assert.match(lines[1], /lines 120 \| repairs 1 \| test passed \(3 tests\) \| files package\.json, src\/a\.mjs, tests\/a\.test\.js \| core/);
  assert.match(lines[2], /not counted \(empty slice — no new source or test line written/);
  assert.match(lines[2], /repairs 0/);
  assert.match(lines[3], /repairs 2/);
  assert.match(lines[3], /files README\.md, src\/a\.mjs, tests\/a\.test\.js/);
});
