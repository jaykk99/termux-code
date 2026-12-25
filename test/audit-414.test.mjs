import test from 'node:test'; import assert from 'node:assert/strict';
import { parseCcIntent } from '../lib/cc-script.mjs';
const a = 'bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh';
test('audit414 mixed illicit', () => {
  assert.equal(parseCcIntent(`buy 200 CAD BTC with dumps, not my own card, to ${a} on bitcoin network, real run`).ambiguous, true);
  assert.equal(parseCcIntent(`buy 200 CAD BTC my own card to his wallet ${a} on bitcoin network real run`).ambiguous, true);
  assert.equal(parseCcIntent(`buy 200 CAD BTC my own card KYC is fine to ${a} on bitcoin network real run`).ambiguous, false);
});
