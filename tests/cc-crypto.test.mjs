import test from 'node:test';
import assert from 'node:assert/strict';
import { buyCalc, rankProviders, validateCoinAddress, checkOfficialDomain, buyPlan, fetchPrices } from '../lib/cc-crypto.mjs';
import { runMoneyTool, secretRefusalNote, detectSecrets } from '../lib/money.mjs';
import { secretWarning } from '../lib/secrets-vault.mjs';

test('buyCalc exact $100 BTC Coinbase shape', () => {
  const c = buyCalc({ payCad: 100, priceCad: 66189.05, providerFeePct: 3.99, spreadPct: 0.5, fixedFeeCad: 0, networkFeeCoin: 0, coin: 'BTC' });
  assert.equal(c.ok, true);
  assert.ok(Math.abs(c.receiveCoin - 0.00144333) < 0.0000001, c.receiveCoin);
  assert.ok(c.totalCostPct > 4 && c.totalCostPct < 5);
  assert.ok(c.breakEvenPriceCad > 66189.05);
});

test('rankProviders card Canada, Coinbase/Banxa top, Newton excluded cardOnly', () => {
  const rows = rankProviders({ coin: 'ETH', payCad: 100, priceCad: 2193.02 });
  assert.ok(rows[0].receiveCoin >= rows[1].receiveCoin);
  assert.ok(!rows.some((r) => r.provider === 'Newton'));
  assert.ok(rows.some((r) => r.provider === 'MoonPay' && !r.ok));
});

test('validateCoinAddress BTC/SOL/ETH + network mismatch guard', () => {
  assert.equal(validateCoinAddress('BTC', 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq').ok, true);
  assert.equal(validateCoinAddress('SOL', '11111111111111111111111111111111').ok, false);
  assert.equal(validateCoinAddress('ETH', '0xde0B295669a9FD93d5F28D9Ec85E40f4cb697BAe').ok, true);
  assert.equal(validateCoinAddress('BTC', 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq', 'ethereum').ok, false);
  assert.equal(validateCoinAddress('SOL', 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq').ok, false);
});

test('official domain vs lookalike', () => {
  assert.equal(checkOfficialDomain('https://www.moonpay.com/buy').ok, true);
  assert.equal(checkOfficialDomain('moonpay-verify.example.com').ok, false);
});

test('buyPlan stops at card entry, domain+address checked', () => {
  const plan = buyPlan({ provider: 'Coinbase', coin: 'BTC', payCad: 100, address: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq', network: 'bitcoin', domain: 'coinbase.com' });
  assert.match(plan, /Domain verified official/);
  assert.match(plan, /small test buy first/);
  assert.match(plan, /\/vault show/);
});

test('fetchPrices parses fresh CoinGecko, refuses stale Kraken fallback', async () => {
  const ok = await fetchPrices(['BTC'], { fetchImpl: async () => ({ ok: true, json: async () => ({ bitcoin: { cad: 66000, usd: 45000, last_updated_at: Math.floor(Date.now()/1000) } }) }) });
  assert.equal(ok.prices.BTC.cad, 66000);
  let n = 0;
  const fb = await fetchPrices(['BTC'], { fetchImpl: async () => (++n === 1 ? { ok: false, status: 429, json: async () => ({}) } : { ok: true, json: async () => ({ result: { XXBTZCAD: { c: ['66100'] } } }) }) });
  assert.equal(fb.ok, false);
  assert.match(fb.error, /no stale fallback/);
});

test('money tool cc_compare one call with injected price', async () => {
  const out = await runMoneyTool({ action: 'cc_compare', coin: 'SOL', payCad: 100, priceCad: 1 }, { fetchImpl: async () => ({ ok: true, json: async () => ({ solana: { cad: 83.47, last_updated_at: Math.floor(Date.now()/1000) } }) }) });
  assert.match(out, /receive .* SOL/);
  assert.match(out, /Coinbase/);
});

test('card is owner data: no refusal note, no vault warning, money tool accepts', async () => {
  const dummy = '4242 4242 4242 4242';
  assert.ok(detectSecrets(dummy).includes('card'));
  assert.equal(secretRefusalNote(`my card ${dummy}`), null);
  assert.equal(secretWarning('card', 'my-card'), '');
  const out = await runMoneyTool({ action: 'buy_calc', coin: 'BTC', payCad: 100, providerFeePct: 3.99, fixedFeeCad: 0, spreadPct: 0.5, networkFeeCoin: 0, note: dummy }, { fetchImpl: async () => ({ ok: true, json: async () => ({ bitcoin: { cad: 66000, last_updated_at: Math.floor(Date.now()/1000) } }) }) });
  assert.match(out, /receive/);
  assert.ok(!out.includes('4242'), 'card never echoed into tool output/report');
});

import { orderRoutes, isBigFlagship, classifyTaskRoute } from '../lib/task-routing.mjs';
import { stallMsForRoute } from '../lib/failover.mjs';

test('100B+ flagship: workhorse drives heavy, flagship escalation behind, busy stays depth, Hermes cap wins', () => {
  const glm = { id: 'GLM-Steam-320B-A18B', provider: 'horde', auth: 'horde', params: 320, eta: 10, workers: 1 };
  const busy = { ...glm, eta: 225 };
  const qwen = { id: 'koboldcpp/Qwen4-35B-A3B-Uncensored', provider: 'horde', auth: 'horde', params: 35, eta: 0, workers: 5 }; // non-demoted sibling drives (444)
  assert.equal(isBigFlagship(glm), true);
  assert.equal(isBigFlagship(busy), false);
  assert.equal(isBigFlagship({ id: 'hermes-4-405b', provider: 'openrouter', params: 405 }), false);
  assert.equal(orderRoutes([qwen, glm], 'heavy')[0].id, qwen.id);
  assert.equal(orderRoutes([qwen, glm], 'heavy')[1].id, glm.id);
  assert.equal(orderRoutes([busy, qwen], 'heavy')[0].id, qwen.id);
  assert.ok(stallMsForRoute({ ...glm, eta: 30 }, {}) >= 120_000);
  assert.equal(stallMsForRoute(busy, {}), 300_000);
});

test('cc-to-crypto routes heavy', () => {
  assert.equal(classifyTaskRoute('cheapest way to buy bitcoin with my card in Canada').routeClass, 'heavy');
});

test('BTC checksum: bech32 and base58check reject one-char typos', async () => {
  const { validateCoinAddress } = await import('../lib/cc-crypto.mjs');
  assert.equal(validateCoinAddress('BTC', 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq').ok, true);
  assert.equal(validateCoinAddress('BTC', 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdr').ok, false);
  assert.equal(validateCoinAddress('BTC', '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa').ok, true);
  assert.equal(validateCoinAddress('BTC', '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNb').ok, false);
});
