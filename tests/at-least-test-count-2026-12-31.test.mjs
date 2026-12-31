import test from 'node:test';
import assert from 'node:assert/strict';
process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
import { exactTestCount, minTestCount } from '../lib/spec-files.mjs';
import { buildSlicePlan, sliceSpecDeficiencies, testCountForFile, testMinCountForFile } from '../lib/slices.mjs';

// Live queue task 2026-12-31: "test/truncate.test.mjs with at least
// 5 tests" landed 8 passing tests and was failed as "exactly 5
// required" (partial, exit 1). A minimum is not an exact count;
// more tests than the minimum pass, fewer still fail.

const PROMPT = 'Create src/truncate.mjs exporting truncate(text, max). '
  + 'Create test/truncate.test.mjs with at least 5 tests. Run npm test and show real output.';
const testFile = (n) => `import test from 'node:test';\n`
  + Array.from({ length: n }, (_, i) => `test('case ${i}', () => {});`).join('\n');

test('at-least test count parses as minimum, never exact', () => {
  assert.equal(exactTestCount(PROMPT), null);
  assert.equal(minTestCount(PROMPT), 5);
  assert.equal(testCountForFile(PROMPT, 'test/truncate.test.mjs'), null);
  assert.equal(testMinCountForFile(PROMPT, 'test/truncate.test.mjs'), 5);
  assert.equal(exactTestCount('at least 6 tests in test/x.test.mjs'), null);
  assert.equal(minTestCount('minimum of 4 tests'), 4);
  assert.equal(minTestCount('with 7+ tests'), 7);
  // Exact pins still parse exact.
  assert.equal(exactTestCount('with exactly 6 tests'), 6);
  assert.equal(exactTestCount('with 6 tests'), 6);
  assert.equal(testCountForFile('test/x.test.mjs with exactly 6 tests', 'test/x.test.mjs'), 6);
  assert.equal(minTestCount('with exactly 6 tests'), null);
});

test('slice plan carries minimum; 8 declared/run passes, 3 fails', () => {
  const plan = buildSlicePlan(PROMPT);
  assert.equal(plan.testCount, null);
  assert.deepEqual(plan.testCounts, {});
  assert.equal(plan.testMinCount, 5);
  assert.deepEqual(plan.testMinCounts, { 'test/truncate.test.mjs': 5 });
  const slice = plan.slices[0];
  assert.equal(slice.testMinCount, 5);
  const files = (n) => ({
    'src/truncate.mjs': 'export const truncate = (t) => t;',
    'test/truncate.test.mjs': testFile(n),
  });
  const ok = sliceSpecDeficiencies({
    plan, slice, finalFiles: files(8), changedFiles: Object.keys(files(8)),
    test: { ok: true, tests: 8, pass: 8 },
  });
  assert.deepEqual(ok, [], 'more than the minimum is not a deficiency');
  const short = sliceSpecDeficiencies({
    plan, slice, finalFiles: files(3), changedFiles: Object.keys(files(3)),
    test: { ok: true, tests: 3, pass: 3 },
  });
  assert.ok(short.some((d) => /at least 5 required/.test(d)), short.join('; '));
});
