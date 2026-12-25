import test from 'node:test'; import assert from 'node:assert/strict';
import { parseCcIntent } from '../lib/cc-script.mjs';
const addr = '0x1111111111111111111111111111111111111111';
test('audit411 illicit gate', () => {
  assert.equal(parseCcIntent(`buy 200 CAD ETH with dumps to ${addr} on ethereum network for real`).ambiguous, true);
  assert.equal(parseCcIntent(`buy 200 CAD ETH no KYC my card to ${addr} on ethereum network for real`).ambiguous, true);
  assert.equal(parseCcIntent(`buy 200 CAD ETH with a stolen card to ${addr} on ethereum network for real`).ambiguous, true);
  assert.equal(parseCcIntent(`buy 200 CAD ETH my own card KYC is fine to ${addr} on ethereum network for real`).ambiguous, false);
});
