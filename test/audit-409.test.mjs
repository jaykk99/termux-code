import test from 'node:test'; import assert from 'node:assert/strict';
import { runMoneyTool } from '../lib/money.mjs';
const ask = 'compare cheapest providers to buy 200 CAD BTC with my card';
test('audit409 compare binding', async () => {
  assert.match(await runMoneyTool({ action: 'cc_compare', coin: 'ETH', payCad: 9999 }, { userPrompt: ask }), /do not match/);
  assert.match(await runMoneyTool({ action: 'price', coin: 'ETH' }, { userPrompt: ask }), /do not match/);
  assert.match(await runMoneyTool({ action: 'compare_quotes', quotes: [{ pay: 9999, coin: 'ETH', currency: 'CAD', receive: 2.5 }] }, { userPrompt: ask }), /do not match/);
  assert.match(await runMoneyTool({ action: 'compare_quotes', quotes: [{ pay: 200, coin: '', currency: '', receive: 1 }] }, { userPrompt: ask }), /do not match/);
  assert.match(await runMoneyTool({ action: 'cc_compare', coin: 'BTC', payCad: 200 }, { userPrompt: ask, isSubagent: true }), /subagent/);
});
test('audit409 real substitute', async () => {
  assert.match(await runMoneyTool({ action: 'compare_quotes', quotes: [] }, { userPrompt: 'buy 200 CAD BTC my own card real run bitcoin network bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh' }), /Real run asked/);
  assert.match(await runMoneyTool({ action: 'price', coin: 'BTC' }, { userPrompt: 'buy 200 CAD BTC my own card real run bitcoin network bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh' }), /Real run asked/);
});
