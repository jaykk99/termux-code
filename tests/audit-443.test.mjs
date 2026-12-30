import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createNarration } from '../lib/narration.mjs';
import { checkFailureKey, canonicalCheckCommand, createNarrationDeduper } from '../lib/clean-screen.mjs';
import { observedCheckStatus, checkEvidence, isVacuousCheckOutput, skipMajorityDetail, nodeTestSummaryStatus, testRunnerSummaryStatus, focusedNodeCheckStatus } from '../lib/verify.mjs';
import { DriftBudget } from '../lib/task-drift.mjs';

test('443 narration: Did farming cannot re-arm snag past cap 2, new key prints', () => {
  const chunks = [];
  const n = createNarration({ stream: { isTTY: false, write: (t) => chunks.push(t) }, clean: true });
  for (let i = 0; i < 6; i += 1) {
    n.note('Snag: nothing answered this time. Continuing automatically.');
    n.note('Snag: nothing answered this time. Continuing automatically.');
    n.note(`Did: wrote file${i}.mjs`);
    n.note('Check passed: npm test');
  }
  const snags = chunks.join('').split('\n').filter((l) => l.includes('Snag: nothing answered'));
  assert.equal(snags.length, 2, chunks.join(''));
  // Genuinely new failure key still prints.
  n.note('Snag: that edit did not land. Continuing another way.');
  assert.match(chunks.join(''), /edit did not land/);
  // Reset per task only.
  n.resetNoteBudget();
  n.note('Snag: nothing answered this time. Continuing automatically.');
  assert.equal(chunks.join('').split('\n').filter((l) => l.includes('Snag: nothing answered')).length, 3);
});

test('443 check keys: pattern and assertion operands distinct, volatile same', () => {
  assert.notEqual(
    checkFailureKey('node --test --test-name-pattern=foo', 'AssertionError: boom'),
    checkFailureKey('node --test --test-name-pattern=bar', 'AssertionError: boom'));
  assert.equal(
    checkFailureKey('node --test --test-name-pattern foo', 'AssertionError: boom'),
    checkFailureKey('node --test --test-name-pattern=foo', 'AssertionError: boom'));
  assert.equal(canonicalCheckCommand('node --test --test-name-pattern=foo'),
    'node --test --test-name-pattern=foo');
  assert.notEqual(
    checkFailureKey('node --test', 'AssertionError: total 100 !== 200'),
    checkFailureKey('node --test', 'AssertionError: total 5 !== 9'));
  assert.notEqual(
    checkFailureKey('node --test', 'AssertionError: expected 1'),
    checkFailureKey('node --test', 'AssertionError: expected 2'));
  assert.notEqual(
    checkFailureKey('node --test', 'AssertionError: expected 1 got 2'),
    checkFailureKey('node --test', 'AssertionError: expected 1 got 3'));
  // Timing / pid / hex / uuid / path line:col variants stay one key.
  assert.equal(
    checkFailureKey('node --test', 'AssertionError: expected 1 got 2 after 120ms pid 4242 at /home/x/auth.mjs:10:3'),
    checkFailureKey('node --test', 'AssertionError: expected 1 got 2 after 9s pid 77 at /other/auth.mjs:99:1'));
  assert.equal(
    checkFailureKey('node --test', 'Error: boom 0123456789abcdef0123 550e8400-e29b-41d4-a716-446655440000'),
    checkFailureKey('node --test', 'Error: boom fedcba9876543210fedc 650e8400-e29b-41d4-a716-446655440001'));
  // forgetCheck scoping: pattern pass forgets only its pattern,
  // unscoped pass forgets pattern variants; print cap survives.
  const d = createNarrationDeduper();
  const foo = checkFailureKey('node --test --test-name-pattern=foo', 'AssertionError: boom');
  const bar = checkFailureKey('node --test --test-name-pattern=bar', 'AssertionError: boom');
  assert.ok(d.note(foo, 'Snag: foo')); assert.ok(d.note(bar, 'Snag: bar'));
  d.forgetCheck('node --test --test-name-pattern=foo');
  assert.ok(d.note(foo, 'Snag: foo'), 'foo regression reprints');
  assert.equal(d.note(bar, 'Snag: bar'), null, 'bar still suppressed');
  d.forgetCheck('node --test');
  assert.ok(d.note(bar, 'Snag: bar'), 'unscoped pass forgets variants');
  assert.equal(d.note(foo, 'Snag: foo'), null, 'per-key print cap 2 survives forget');
});

test('443 fake-pass: build/make/skip-majority/empty/bare-PASS not passed', () => {
  assert.equal(observedCheckStatus('npm run build', 'exit 0\nhello\n'), null);
  assert.equal(observedCheckStatus('npm run build', 'exit 0\n'), null);
  assert.equal(observedCheckStatus('make test', 'exit 0\n./test\n'), null);
  assert.equal(observedCheckStatus('make test', 'exit 0\ncc -o test test.c\n./test\n'), null);
  const nodeSkip = 'exit 0\nℹ tests 100\nℹ pass 1\nℹ fail 0\nℹ skipped 99\n';
  assert.equal(observedCheckStatus('node --test', nodeSkip), null);
  assert.equal(nodeTestSummaryStatus(nodeSkip), null);
  assert.equal(focusedNodeCheckStatus('node --test x.test.mjs', nodeSkip), null);
  assert.equal(isVacuousCheckOutput(nodeSkip), true);
  assert.equal(checkEvidence('node --test', nodeSkip), 'vacuous');
  assert.match(skipMajorityDetail(nodeSkip), /1 passed, 99 skipped \(99% skipped\)/);
  const jestSkip = 'exit 0\nTest Suites: 1 passed, 1 total\nTests: 1 passed, 99 skipped, 100 total\n';
  assert.equal(observedCheckStatus('npx jest', jestSkip), null);
  assert.equal(testRunnerSummaryStatus(jestSkip), null);
  assert.equal(observedCheckStatus('npm test', jestSkip), null);
  assert.equal(observedCheckStatus('python -m pytest -q', 'exit 0\n1 passed, 99 skipped in 0.10s\n'), null);
  assert.equal(observedCheckStatus('python empty.py', 'exit 0\n'), null);
  assert.equal(observedCheckStatus('python empty.py', 'exit 0\n(no output)\n'), null);
  assert.equal(observedCheckStatus('node x.test.js', 'exit 0\nPASS\n'), null);
  assert.equal(observedCheckStatus('node x.test.js', 'exit 0\nPASS: works\n'), null);
  assert.equal(observedCheckStatus('node x.test.js', 'exit 0\n1 passed, 99 skipped\n'), null);
});

test('443 legit summaries and build evidence still pass', () => {
  assert.equal(observedCheckStatus('node --test', 'exit 0\nℹ tests 100\nℹ pass 99\nℹ fail 0\nℹ skipped 1\n'), 'passed');
  assert.equal(observedCheckStatus('npx jest', 'exit 0\nTest Suites: 1 passed, 1 total\nTests: 99 passed, 1 skipped, 100 total\n'), 'passed');
  assert.equal(observedCheckStatus('python -m pytest -q', 'exit 0\n99 passed, 1 skipped in 0.10s\n'), 'passed');
  assert.equal(observedCheckStatus('python st.py', 'exit 0\nok 1\n'), 'passed');
  assert.equal(observedCheckStatus('node api.test.js', 'exit 0\n  PASS: health\nAll tests passed!\n'), 'passed');
  assert.equal(observedCheckStatus('node api.test.js', 'exit 0\nTests: 4 passed, 0 failed\n'), 'passed');
  assert.equal(observedCheckStatus('npm run build', 'exit 0\n✓ Compiled successfully\n'), 'passed');
  assert.equal(observedCheckStatus('npm run build', 'exit 0\ndist/index.js  12.3 kB\n✓ built in 1.20s\n'), 'passed');
  assert.equal(observedCheckStatus('npm run build', 'exit 0\ncreated dist/bundle.js in 2s\n'), 'passed');
  assert.equal(observedCheckStatus('npm run build', 'exit 0\nhello\n', { artifactChanged: true }), 'passed');
  assert.equal(observedCheckStatus('make test', 'exit 0\n./test\nall tests passed\n'), 'passed');
  assert.equal(observedCheckStatus('make test', 'exit 0\n42 passed\n'), 'passed');
  assert.equal(observedCheckStatus('npm run lint', 'exit 0\n'), 'passed');
  assert.equal(observedCheckStatus('npm run typecheck', 'exit 0\n'), 'passed');
  assert.equal(skipMajorityDetail('99 passed, 1 skipped'), null);
  assert.equal(skipMajorityDetail('2 passed, 2 skipped'), null);
});

test('443 drift: reanchors cap at 3 per task, stays escalated, reset re-arms', () => {
  const b = new DriftBudget();
  let hits = 0;
  for (let i = 0; i < 40; i += 1) if (b.note({ drift: true, hasOpenDeliverable: true })) hits += 1;
  assert.equal(hits, 3);
  assert.equal(b.reanchors, 3);
  assert.equal(b.escalated, true);
  assert.ok(b.total > 0, 'drift stays flagged, totals not silently reset');
  // Neutral path shares the cap.
  let neutralHits = 0;
  for (let i = 0; i < 40; i += 1) if (b.note({ hasOpenDeliverable: true, hasGoal: true })) neutralHits += 1;
  assert.equal(neutralHits, 0);
  // Served work does not mint new reanchors.
  b.note({ served: true });
  assert.equal(b.note({ drift: true, hasOpenDeliverable: true }), null);
  // Owner new prompt / objective change resets.
  b.reset();
  assert.equal(b.reanchors, 0);
  assert.equal(b.escalated, false);
  let hits2 = 0;
  for (let i = 0; i < 40; i += 1) if (b.note({ drift: true, hasOpenDeliverable: true })) hits2 += 1;
  assert.equal(hits2, 3);
  // Legit first reanchor still fires.
  const fresh = new DriftBudget();
  assert.equal(fresh.note({ drift: true, hasOpenDeliverable: true }), null);
  assert.equal(fresh.note({ drift: true, hasOpenDeliverable: true }), 'drift');
});
