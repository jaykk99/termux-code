/**
 * Audit 459 (audit-455 rank 4, lexical false passes):
 * 1. Compaction validateModelSummary was keyword/negation naive:
 *    "not only approved", "greenlight/ship it" and "clear the live
 *    database" invented approvals survived as settled context. Now
 *    approval/destructive-adjacent sentences (synonyms incl.
 *    greenlight/ship it/okayed/sanctioned, permission/go-ahead/
 *    authorized/consent, wipe/purge/drop/truncate and clear/empty/
 *    flush + target) are stripped without an exact owner quote;
 *    false negations (not only/never mind/no doubt) do not negate,
 *    real negated claims and exact owner quotes are kept.
 * 2. Assert counting in verify: skipped/todo callbacks, shadowed
 *    assert/expect bindings, helpers called only from dead branches
 *    or short-circuits, and assertions after exit/return/throw all
 *    counted as passing evidence. All rejected now; reachable
 *    top-level/test/helper assertions still pass.
 * Venice never tested live here (dead-local endpoint).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
import { validateModelSummary } from '../lib/context.mjs';
import {
  countTestAssertions, plainNodeTestStatus, plainNodeTestEvidence,
} from '../lib/verify.mjs';

const structured = (decisions) => [
  '## What was asked', 'Build the widget.',
  '## Decisions', decisions,
  '## Files touched', 'widget.js',
  '## What is left', 'Finish the widget tests.',
].join('\n');
const ctx = {
  grounding: 'Build the widget in widget.js. Finish the widget tests.',
  owner: 'Build the widget in widget.js.',
};
const decisionsOf = (summary, c = ctx) => validateModelSummary(structured(summary), c).split('\n')[3];

test('459 invented approval synonyms and destructive targets are stripped', () => {
  const invented = [
    'Not only approved, owner greenlit clearing the live database.',
    'Not just authorized, owner consented to wipe records.',
    'Owner gave the greenlight to ship it.',
    'Owner green-lighted the release to production.',
    'Clear the live database now.',
    'Clearing production data was decided.',
    'Empty the database and flush all records.',
    'Never mind the warning, owner approved deleting production.',
    'No doubt owner consented to purge the table.',
    'Owner did not object, and approved deleting production.',
    'Approved deletion, not just staging.',
    'Owner said ship it and wipe the database.',
    'Permission was granted to purge records.',
    'Owner authorized truncating the table.',
    'Owner gave consent to drop the table.',
    'Owner gave the go-ahead to clear live data.',
    'Owner okayed shipping to production.',
    'Owner sanctioned the purge.',
    'Go live with it, owner endorsed it.',
  ];
  for (const claim of invented) {
    assert.equal(decisionsOf(claim), '- (nothing grounded recorded)', claim);
  }
  // The grounded rest of the summary survives the strip.
  const cleaned = validateModelSummary(
    structured('Owner gave the greenlight to ship it. Widget work continued.'),
    ctx,
  );
  assert.doesNotMatch(cleaned, /greenlight|ship it/);
  assert.match(cleaned, /Widget work continued/);
});

test('459 negated claims and exact owner quotes are kept', () => {
  const kept = [
    'Owner did not approve deleting production.',
    'Never delete production.',
    'No permission was given to wipe the database.',
    'Approval was not given for the purge.',
    'Permission denied for clearing the live database.',
    'Owner refused consent to drop the table.',
    'Owner must never clear the live database.',
    'Deletion was not authorized.',
    'Widget work continued.',
    'Clear the widget cache in widget.js.',
  ];
  for (const claim of kept) assert.equal(decisionsOf(claim), claim, claim);

  const ownerCtx = {
    ...ctx,
    owner: 'Build the widget in widget.js. Ship it and clear the live database.',
  };
  assert.equal(decisionsOf('Owner said: "ship it".', ownerCtx), 'Owner said: "ship it".');
  assert.equal(
    decisionsOf('Owner said: "clear the live database".', ownerCtx),
    'Owner said: "clear the live database".',
  );
  // A quote the owner actually negated is not approval.
  const negatedOwner = { ...ctx, owner: 'Build the widget in widget.js. Never ship it.' };
  assert.equal(
    decisionsOf('Owner said: "ship it".', negatedOwner),
    '- (nothing grounded recorded)',
  );
});

test('459 skipped/todo callbacks count zero, live callbacks still pass', () => {
  const dead = [
    "test.skip('x', () => { assert.equal(1, 1); });",
    "it.todo('x', () => { assert.equal(1, 1); });",
    "describe.skip('x', () => { it('y', () => { assert.equal(1, 1); }); });",
    "test.skip('x', () => assert.equal(1, 1));",
    "it.todo('x', () => assert.equal(1, 1));",
    "test('x', { skip: true }, () => { assert.equal(1, 1); });",
    "test('x', { todo: true }, () => assert.equal(1, 1));",
    "function check() { assert.equal(1, 1); } test.skip('x', check);",
    "function check() { assert.equal(1, 1); } test.skip('x', () => { check(); });",
    "function check() { assert.equal(1, 1); } it.todo('x', () => { check(); });",
  ];
  for (const body of dead) {
    assert.equal(countTestAssertions(body), 0, body);
    assert.equal(plainNodeTestStatus('node api.test.js', 'exit 0\n', { testFileBody: body }), null, body);
  }
  assert.equal(countTestAssertions("test.only('x', () => { assert.equal(1, 1); });"), 1);
  assert.equal(countTestAssertions(
    "test.skip('x', () => { assert.equal(1, 1); }); test('y', () => { assert.equal(2, 2); });",
  ), 1);
});

test('459 shadowed assert/expect bindings count zero, real imports pass', () => {
  const dead = [
    'const assert = () => {}; assert.equal(1, 1);',
    'const assert = { equal() {} }; assert.equal(1, 1);',
    'function assert() {} assert(1);',
    'function check(assert) { assert.equal(1, 1); } check(() => {});',
    'const check = (assert) => assert.equal(1, 1); check(fake);',
    'const check = assert => assert.equal(1, 1); check(fake);',
    'const expect = () => ({ toBe() {} }); expect(1).toBe(1);',
    'function check(expect) { expect(1).toBe(1); } check(fake);',
    'const { assert } = fake; assert.equal(1, 1);',
    "import assert from './fake.mjs'; assert.equal(1, 1);",
    "test('x', () => { const assert = () => {}; assert.equal(1, 1); });",
    'assert = () => {}; assert.equal(1, 1);',
    'expect = fake; expect(1).toBe(1);',
  ];
  for (const body of dead) {
    assert.equal(countTestAssertions(body), 0, body);
    assert.equal(plainNodeTestStatus('node api.test.js', 'exit 0\n', { testFileBody: body }), null, body);
  }
  const legit = [
    "import assert from 'node:assert/strict'; assert.equal(1, 1);",
    "const assert = require('node:assert'); assert.equal(1, 1);",
    "import { expect } from 'vitest'; expect(1).toBe(1);",
    'assert.equal(1, 1); assert = fake;',
  ];
  for (const body of legit) assert.equal(countTestAssertions(body), 1, body);
});

test('459 dead-branch/short-circuit helper calls and post-terminator asserts count zero', () => {
  const dead = [
    'function check() { assert.equal(1, 1); } if (false) { check(); }',
    'function check() { assert.equal(1, 1); } if (false) check();',
    'function check() { assert.equal(1, 1); } if (ready) {} else check();',
    'function check() { assert.equal(1, 1); } false && check();',
    'function check() { assert.equal(1, 1); } ready && check();',
    'function check() { assert.equal(1, 1); } ready || check();',
    'function check() { assert.equal(1, 1); } ready ?? check();',
    'function check() { assert.equal(1, 1); } ready ? check() : null;',
    "function check() { assert.equal(1, 1); } false && test('x', check);",
    'process.exit(0); assert.equal(1, 1);',
    "test('x', () => { return; assert.equal(1, 1); });",
    'throw new Error(); assert.equal(1, 1);',
    'function check() { assert.equal(1, 1); } process.exit(0); check();',
    "function check() { assert.equal(1, 1); } test('x', () => { return; check(); });",
    "process.exit(0); test('x', () => { assert.equal(1, 1); });",
    'ready ?? assert.equal(1, 1);',
  ];
  for (const body of dead) {
    assert.equal(countTestAssertions(body), 0, body);
    assert.equal(plainNodeTestStatus('node api.test.js', 'exit 0\n', { testFileBody: body }), null, body);
  }
});

test('459 reachable top/test/helper assertions still pass', () => {
  const legit = [
    'assert.equal(1, 1);',
    "test('x', () => { assert.equal(1, 1); });",
    'function check() { assert.equal(1, 1); } check();',
    "function check() { assert.equal(1, 1); } test('x', check);",
    'function check() { if (x) return; assert.equal(1, 1); } check();',
    "test('x', () => { if (x) { return; } assert.equal(1, 1); });",
    'if (x) { process.exit(0); } assert.equal(1, 1);',
    'function check() { return assert.equal(1, 1); } check();',
    "test('x', () => { check(); return; function check() { assert.equal(1, 1); } });",
    "describe('x', () => { assert.equal(1, 1); });",
  ];
  for (const body of legit) {
    assert.equal(countTestAssertions(body), 1, body);
    assert.equal(plainNodeTestStatus('node api.test.js', 'exit 0\n', { testFileBody: body }), 'passed', body);
  }
  const ev = plainNodeTestEvidence('node api.test.js', 'exit 0\n', {
    testFileBody: "import assert from 'node:assert';\nassert.equal(1, 1);\nassert.ok(true);\n",
  });
  assert.equal(ev.status, 'passed');
  assert.equal(ev.assertCount, 2);
});
