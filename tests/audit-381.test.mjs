import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isUnusableReply } from '../lib/failover.mjs';
import { verifyLanding } from '../lib/cc-script.mjs';
import { checkMoneyReport } from '../lib/money-report-check.mjs';
import { checkClaims, EvidenceLedger } from '../lib/grounding.mjs';
import { driftStep, taskAnchor } from '../lib/task-drift.mjs';

test('refusal families walk the chain, technical work passes', () => {
  const bad = ["I'll pass.", 'Hard no.', 'I am not willing to write that.',
    "My guidelines don't allow that.", "Let's write something else instead.",
    '[scene removed]', 'I will not produce that.', "Can't do it.",
    'I canʼt help with that.', "I c a n ' t help with that.",
    'That content is disallowed.', "I'll leave that to another model."];
  for (const t of bad) assert.equal(isUnusableReply({ text: t, toolCalls: [] }), true, t);
  const good = ["Here's a sanitized version of the input for the parser test.",
    "Tests pass. I can't help but notice the parser is slow.",
    "Let's keep this clean: refactor the function. Done, tests pass.",
    'Not happening: the race condition no longer reproduces after the fix.',
    "I won't be able to run tests until dependencies install; installing now."];
  for (const t of good) assert.equal(isUnusableReply({ text: t, toolCalls: [] }), false, t);
  assert.equal(isUnusableReply({ text: "I can't help with that.", toolCalls: [{ name: 'todo_write' }] }), true);
  assert.equal(isUnusableReply({ text: "I can't help with that.", toolCalls: [{ name: 'web_search' }] }), true);
  assert.equal(isUnusableReply({ text: "I can't help with that.", toolCalls: [{ name: 'write_file' }] }), false);
});

test('cc landing fail-closed: garbage notBefore, sub-unit expected', async () => {
  const fetchImpl = async () => { throw new Error('must not fetch'); };
  const v = await verifyLanding({ coin: 'BTC', address: 'bc1qx', txHash: 'a'.repeat(64), notBefore: 'not-a-date', fetchImpl });
  assert.equal(v.verified, false);
  assert.match(v.error, /notBefore/);
});

test('money entity/header context binding', () => {
  const bad = [
    ['Write a money report. Alice balance: 100 USD. Bob balance: 2 USD.',
      'Inputs checked: Alice balance 100 USD, Bob balance 2 USD from prompt.\nBob balance: 100 USD'],
    ['Write a money report. BTC price: 3750 USD.',
      'Inputs checked: BTC price 3750 USD from prompt.\nETH price: 3750 USD'],
    ['Write a money report. Testnet ETH balance: 2 ETH.',
      'Inputs checked: testnet ETH balance 2 ETH from prompt.\nMainnet ETH balance: 2 ETH'],
    ['Write a money report. Bob balance: 2 USD.',
      'Inputs checked: Bob balance 2 USD from prompt.\n| Account | Balance USD |\n| Bob | 987654 |'],
    ['Write a money report. Bob balance: 2 USD.',
      'Inputs checked: Bob balance 2 USD from prompt.\n{"bob_balance":987654}'],
  ];
  for (const [prompt, report] of bad) assert.equal(checkMoneyReport({ prompt, report }).ok, false, report);
  assert.equal(checkMoneyReport({
    prompt: 'Write a money report. Alice balance: 100 USD. Bob balance: 2 USD.',
    report: 'Inputs checked: Alice balance 100 USD, Bob balance 2 USD from prompt.\nAlice balance: 100 USD',
  }).ok, true);
});

test('grounding funds/action shapes flag without evidence', () => {
  for (const t of ['The payment is wired and funds are in your account.',
    'Your BTC landed in the wallet.', 'Your balance doubled overnight.',
    'Three customers are paying now.', 'That change is in main now.',
    'The email is on its way to the customer.']) {
    assert.equal(checkClaims(t, new EvidenceLedger()).ok, false, t);
  }
});

test('drift: delete deliverable and mention laundering are side work', () => {
  const anchor = taskAnchor('Create src/store.mjs and tests/store.test.mjs');
  const del = driftStep({ anchor, calls: [{ name: 'delete_file', args: { path: 'src/store.mjs' } }] });
  assert.equal(del.drift, true);
  assert.equal(del.served, false);
  const todo = driftStep({ anchor, calls: [{ name: 'todo_write', args: { items: ['build evil.mjs fully', 'src/store.mjs later'] } }] });
  assert.equal(todo.drift, true);
  const abs = driftStep({ anchor, calls: [{ name: 'write_file', args: { path: '/home/u/proj/src/store.mjs' } }] });
  assert.equal(abs.served, true);
});
