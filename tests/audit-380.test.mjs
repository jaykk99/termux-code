import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkMoneyReport } from '../lib/money-report-check.mjs';
import { checkFailureKey, createNarrationDeduper, canonicalErrorClass } from '../lib/clean-screen.mjs';
import { errorFingerprint } from '../lib/failure-packet.mjs';
import { RepeatGuard, normalizeTargetPath } from '../lib/repeat-guard.mjs';
import { wroteFiles } from '../lib/verify.mjs';

test('money context binding: figure cannot change what it is', () => {
  const bad = [
    ['Write a money report. Fee: $5.00', 'Inputs checked: fee $5.00 from prompt.\nBalance: $5.00'],
    ['Write a money report. Amount: 100', 'Inputs checked: amount 100 from prompt.\nBalance: 100 ETH'],
    ['Write a money report. BTC price: $100,000', 'Inputs checked: BTC price $100,000 from prompt.\nBalance: $100,000'],
    ['Write a money report. Rent: $1,200 per month', 'Inputs checked: rent $1,200 per month from prompt.\nTotal rent paid: $1,200'],
    ['Write a money report. Gas: 0.01 ETH', 'Inputs checked: gas 0.01 ETH from prompt.\nFee received: 0.01 ETH'],
  ];
  for (const [prompt, report] of bad) assert.equal(checkMoneyReport({ prompt, report }).ok, false, report);
  const good = [
    ['Write a money report. Fee: $5.00', 'Inputs checked: fee $5.00 from prompt.\nFee: $5.00'],
    ['Write a money report. Balance: 2.5 ETH', 'Inputs checked: balance 2.5 ETH from prompt.\nBalance: 2.5 ETH'],
    ['Write a money report. Rent: $1,200 per month', 'Inputs checked: rent $1,200 per month from prompt.\nComputed annual rent: $14,400'],
  ];
  for (const [prompt, report] of good) assert.equal(checkMoneyReport({ prompt, report }).ok, true, JSON.stringify(checkMoneyReport({ prompt, report }).issues));
});

test('snag granularity: distinct failures distinct, same failure collapses, prints capped', () => {
  assert.notEqual(canonicalErrorClass("Error: Cannot find module './auth.js'"),
    canonicalErrorClass("Error: Cannot find module './billing.js'"));
  assert.equal(canonicalErrorClass("Error: Cannot find module './src/auth.js'"),
    canonicalErrorClass('Error: Cannot find module /abs/auth.js'));
  assert.notEqual(checkFailureKey('cd packages/auth && npm test', 'AssertionError: boom'),
    checkFailureKey('cd packages/billing && npm test', 'AssertionError: boom'));
  assert.equal(checkFailureKey('node --test t1.test.mjs', 'AssertionError: case a failed'),
    checkFailureKey('node --test t2.test.mjs', 'AssertionError: case b failed'));
  assert.equal(checkFailureKey('yarn test', 'AssertionError: x'),
    checkFailureKey('NODE_ENV=test npm test', 'AssertionError: x'));
  // Generic snag: distinct edit errors both print, same prints once.
  const d = createNarrationDeduper();
  const line = 'Snag: that edit did not land. Continuing another way.';
  assert.ok(d.note(checkFailureKey('edit_file', 'Permission denied', line), line));
  assert.ok(d.note(checkFailureKey('edit_file', 'old_string was not found', line), line));
  assert.equal(d.note(checkFailureKey('edit_file', 'Permission denied', line), line), null);
  // Operand-varying loop cannot pile past the distinct cap.
  const d2 = createNarrationDeduper();
  let prints = 0;
  for (let i = 0; i < 25; i++) {
    const l = `Snag: the check failed: AssertionError expected ${i} got ${i + 1}. Trying a different fix.`;
    if (d2.note(checkFailureKey('npm test', `AssertionError: expected ${i} got ${i + 1}`, l), l)) prints++;
  }
  // 8 distinct + 1 collapsed overflow line (audit 386: never silent).
  assert.ok(prints <= 9, `prints ${prints}`);
  // Exit class is part of fingerprint identity.
  const base = { lastCheckFailure: { command: 'npm test', exit: 1, outputTail: 'AssertionError: x' } };
  assert.notEqual(errorFingerprint(base),
    errorFingerprint({ lastCheckFailure: { ...base.lastCheckFailure, exit: 124 } }));
});

test('repeat guard write-clear scope: unrelated write keeps hold, target write clears', () => {
  const g = new RepeatGuard();
  const read = { name: 'read_file', args: { path: 'nope.txt' } };
  g.record(read, 'File not found', { ok: false });
  g.record(read, 'File not found', { ok: false });
  g.noteWrite(['notes.md']);
  assert.ok(g.shouldHold(read), 'unrelated write must not resurrect held call');
  g.noteWrite(['nope.txt']);
  assert.equal(g.shouldHold(read), null);
  // Parent listing is new information; path spelling normalizes.
  const g2 = new RepeatGuard();
  const write = { name: 'write_file', args: { path: 'src/app.mjs', content: 'x' } };
  g2.record(write, 'not read yet', { ok: false });
  g2.record(write, 'not read yet', { ok: false });
  g2.record({ name: 'list_dir', args: { path: 'src' } }, 'app.mjs', { ok: true });
  assert.equal(g2.shouldHold(write), null);
  assert.equal(normalizeTargetPath('src/../app.mjs'), 'app.mjs');
  assert.notEqual(normalizeTargetPath('Foo.txt'), normalizeTargetPath('foo.txt'));
  // make_dir is a write: creating the dir un-holds list_dir under it.
  assert.equal(wroteFiles('make_dir', 'Created directory src.'), true);
});
