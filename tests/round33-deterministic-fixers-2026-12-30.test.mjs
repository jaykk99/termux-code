import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  SLICE_COUNT, SLICE_TARGET_NEW_LINES, buildSlicePlan, sliceStartLine,
  fixAssertImportText, extractModuleExports, buildSmokeTestContent,
  buildSyntaxRewritePrompt, fixerLine, parseTestFailure, slicesSummaryLines,
} from '../lib/slices.mjs';

const childEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'NODE_TEST_CONTEXT'));

const PROMPT = `Build a working Node ESM URL shortener service in the current directory using only Node built-ins. Only create these four files: package.json (type module, test script node --test), src/shortener.mjs, tests/shortener.test.js, README.md.
Put ALL logic in src/shortener.mjs exporting: validateUrl(url) returning {ok, error}; class Shortener with shorten(url); resolve(code); stats(code); runCli(argv, io) supporting shorten/resolve.
tests/shortener.test.js must use node:test with exactly 3 tests: validateUrl; Shortener shorten/resolve/stats; runCli output.`;

test('round33 job2: default is one larger slice, 600 new lines per slice, and up to 6 slices when asked', () => {
  assert.equal(SLICE_TARGET_NEW_LINES, 600);
  assert.equal(SLICE_COUNT, 6);
  const plan = buildSlicePlan(PROMPT);
  assert.equal(plan.slices.length, 1);
  assert.equal(plan.newLineTarget, 600);
  assert.match(plan.slices[0].prompt, /at most about 600 new source and test lines/);
  assert.match(sliceStartLine({ plan, perSliceMs: 480000, overallMs: 1800000 }), /^Slices: 1 planned .*max 600 new lines\/slice/);
  assert.equal(buildSlicePlan(PROMPT, { sliceCount: 9 }).slices.length, 6, 'slice count caps at 6');
  assert.equal(buildSlicePlan(PROMPT, { sliceCount: 4 }).slices.length, 4);
});

test('round33 job1: assert import fixer rewrites node:assert strict imports to node:assert/strict', () => {
  const src = `import { test } from 'node:test';\nimport { strictEqual, deepStrictEqual, assertStrict } from 'node:assert';\nimport { add } from '../src/add.mjs';\ntest('adds', () => { strictEqual(add(1, 2), 3); });\n`;
  const fixed = fixAssertImportText(src, { message: 'strictEqual is not a function', testName: 'adds' });
  assert.equal(fixed.changed, true);
  assert.match(fixed.content, /from 'node:assert\/strict'/);
  assert.doesNotMatch(fixed.content, /from 'node:assert';/);
  const fixedDeep = fixAssertImportText(src, { message: 'deepStrictEqual is not a function' });
  assert.match(fixedDeep.content, /from 'node:assert\/strict'/);
  const fixedAssert = fixAssertImportText(src, { message: 'assertStrict is not a function' });
  assert.match(fixedAssert.content, /from 'node:assert\/strict'/);
});

test('round33 job1: assert import fixer repairs const assertStrict = assert.strict from node:test', () => {
  const src = `import { describe, it, assert } from "node:test";\nimport { add } from "../src/add.mjs";\n\nconst assertStrict = assert.strict;\n\ndescribe("adds", () => {\n  it("works", () => {\n    assertStrict(add(1, 2), 3);\n  });\n});\n`;
  const fixed = fixAssertImportText(src, { message: 'assertStrict is not a function' });
  assert.equal(fixed.changed, true);
  assert.match(fixed.content, /^import assertStrict from 'node:assert\/strict';/);
  assert.doesNotMatch(fixed.content, /const assertStrict = assert\.strict/);
  assert.match(fixed.detail, /node:assert\/strict/);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-r33-assert-'));
  try {
    fs.mkdirSync(path.join(root, 'tests'));
    fs.writeFileSync(path.join(root, 'tests/a.test.js'), fixed.content.replace('../src/add.mjs', './add.mjs'));
    fs.writeFileSync(path.join(root, 'tests/add.mjs'), 'export const add = (a, b) => a + b;\n');
    const chk = spawnSync(process.execPath, ['--check', path.join(root, 'tests/a.test.js')], { encoding: 'utf8' });
    assert.equal(chk.status, 0, chk.stderr);
    const run = spawnSync(process.execPath, ['--test', path.join(root, 'tests/a.test.js')], { encoding: 'utf8', env: childEnv() });
    assert.equal(run.status, 0, run.stderr);
    assert.match(`${run.stdout}\n${run.stderr}`, /pass 1/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('round33 job1: missing test fixer builds one import and one smoke test per export and passes', () => {
  const source = `export function validateUrl(url) { return { ok: true }; }\nexport class Shortener { shorten(url) { return url; } }\nexport const VERSION = '1.0.0';\nexport { validateUrl as checkUrl };\n`;
  const exports = extractModuleExports(source);
  assert.deepEqual(exports.map((e) => e.name), ['validateUrl', 'Shortener', 'VERSION', 'checkUrl']);
  assert.equal(exports[0].kind, 'function');
  assert.equal(exports[1].kind, 'class');
  const content = buildSmokeTestContent({ sourceFile: 'src/app.mjs', testFile: 'tests/app.test.js', exports });
  assert.ok(content);
  assert.equal((content.match(/^import /gm) || []).length, 3, 'three import lines total');
  assert.equal((content.match(/^test\('/gm) || []).length, 4, 'one smoke test per export');
  assert.match(content, /from '\.\.\/src\/app\.mjs'/);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-r33-smoke-'));
  try {
    fs.mkdirSync(path.join(root, 'src'));
    fs.mkdirSync(path.join(root, 'tests'));
    fs.writeFileSync(path.join(root, 'src/app.mjs'), source);
    fs.writeFileSync(path.join(root, 'tests/app.test.js'), content);
    const run = spawnSync(process.execPath, ['--test', 'tests/app.test.js'], { cwd: root, encoding: 'utf8', env: childEnv() });
    assert.equal(run.status, 0, run.stderr);
    assert.match(`${run.stdout}\n${run.stderr}`, /pass 4/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
  assert.equal(buildSmokeTestContent({ sourceFile: 'src/a.mjs', testFile: 'tests/a.test.js', exports: [] }), null);
});

test('round33 job1: syntax fixer prints exact line and column and asks for one whole-file rewrite', () => {
  const out = `file:///tmp/ws/tests/site.test.js:10\n### Heading 3";\n ^\n\nSyntaxError: Invalid or unexpected token\n`;
  const failure = parseTestFailure(out, { testFile: 'tests/site.test.js', root: '/tmp/ws' });
  assert.equal(failure.kind, 'syntax');
  assert.equal(failure.line, 10);
  assert.equal(failure.column, 2);
  const prompt = buildSyntaxRewritePrompt({
    slice: { index: 1, total: 6, testFile: 'tests/site.test.js', files: ['src/site.mjs', 'tests/site.test.js'] },
    failure,
  });
  assert.match(prompt.split('\n')[0], /SYNTAX FIXER/);
  assert.match(prompt, /tests\/site\.test\.js:10:2/);
  assert.match(prompt, /Rewrite the whole file tests\/site\.test\.js only\. Do not edit any other file/);
  assert.match(prompt, /node --check tests\/site\.test\.js/);
});

test('round33 job1: one fixer line names fixer, file, before and after; summary shows fixers', () => {
  const line = fixerLine({ name: 'assert-import', file: 'tests/a.test.js', before: 'failed (1 test, 1 failed)', after: 'passed (1 test)', detail: 'node:assert -> node:assert/strict', check: 'passed' });
  assert.equal(line.includes('\n'), false);
  assert.match(line, /^\[fixer\] assert-import · tests\/a\.test\.js · before failed \(1 test, 1 failed\) · after passed \(1 test\)/);
  assert.match(line, /node:assert -> node:assert\/strict/);
  const rows = slicesSummaryLines([{
    index: 1, total: 6, title: 'core', counted: true, lines: 120,
    files: ['src/a.mjs', 'tests/a.test.js'],
    fixers: [{ name: 'assert-import' }, { name: 'missing-test' }],
    repairs: [{ step: 1 }], test: { tests: 3, pass: 3, fail: 0, ok: true },
  }]);
  assert.match(rows[1], /lines 120 \| repairs 1 \| test passed \(3 tests\) \| files src\/a\.mjs, tests\/a\.test\.js \| core \| fixers assert-import, missing-test/);
});
