import test from 'node:test'; import assert from 'node:assert/strict';
import { ccModeFromPrompt } from '../lib/cc-script.mjs';
import { runMoneyTool } from '../lib/money.mjs';
test('audit410 negation', () => {
  assert.equal(ccModeFromPrompt('no real run, just tell me fees'), 'quote');
  assert.equal(ccModeFromPrompt('never buy 200 CAD BTC with my card'), 'quote');
  assert.equal(ccModeFromPrompt("I don't want a simulation"), 'real');
  assert.equal(ccModeFromPrompt('without simulation'), 'real');
  assert.equal(ccModeFromPrompt('real run, compare providers'), 'real');
  assert.equal(ccModeFromPrompt('compare cheapest providers to buy 200 CAD BTC with my card'), 'quote');
});
test('audit410 ambiguous binding', async () => {
  assert.match(await runMoneyTool({ action: 'cc_compare', coin: 'ETH', payCad: 9999 }, { userPrompt: 'compare cheapest providers to buy 200 CAD with my card' }), /ambiguous/);
});
