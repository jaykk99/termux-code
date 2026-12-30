import test from 'node:test';
import assert from 'node:assert/strict';
import { localMoneyAnswer } from '../lib/local-money.mjs';

test('local money questions use exact decimal amounts and round once to cents', () => {
  assert.equal(localMoneyAnswer('What is $0.10 + $0.20?'), '$0.30');
  assert.equal(localMoneyAnswer('Calculate $1.00 - $1.005'), '$-0.01');
  assert.equal(localMoneyAnswer('7% of $1,234.50'), '$86.42');
  assert.equal(localMoneyAnswer('0.499999999999999999% of $1'), '$0.00');
  assert.equal(localMoneyAnswer('$9007199254740993 + $0.01'), '$9007199254740993.01');
});
test('larger requests and ambiguous numbers fall through', () => {
  for (const prompt of ['7% of $100 and save a report', '$10 + €1', '$1,23 + $2', 'what is my balance?']) {
    assert.equal(localMoneyAnswer(prompt), null);
  }
});
