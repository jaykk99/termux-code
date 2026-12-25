import test from 'node:test'; import assert from 'node:assert/strict';
import { ownerTxFromPrompt } from '../lib/cc-script.mjs';
test('audit418 owner tx', () => {
  const h = 'b'.repeat(64);
  assert.equal(ownerTxFromPrompt(`verify landed tx ${h}`), h);
  assert.equal(ownerTxFromPrompt(`buy BTC ${h}`), null);
});
