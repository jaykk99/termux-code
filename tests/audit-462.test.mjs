import test from 'node:test';
import assert from 'node:assert/strict';
process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
import { buyCalc, rankProviders, formatProviderRanking, PROVIDERS, PROVIDER_MINIMUMS_RESEARCHED_AT } from '../lib/cc-crypto.mjs';
import { buildCcPlan, formatCcPlan, pickRoute } from '../lib/cc-script.mjs';

// audit462 (audit-460 rank2): fee minimums. Snapshot had no minimum
// purchase/fee, so rankProviders priced any pay>0 and a small buy
// overstated a route checkout would reject. Official pages read
// 2026-12-25: Kraken card minimum 12.50 CAD, Banxa Canada CAD card
// minimum 20 CAD, Newton minimum deposit 10 CAD; Coinbase/MoonPay/
// Transak/Ramp/Shakepay publish no exact CAD minimum purchase/fee
// (foreign/up-to amounts are never relabelled CAD). Below a known
// minimum the row is excluded with the exact blocker, unknown
// minimums flag unknownFees estimate-only, a known minFee floors
// the fee at max(pct+fixed, minFee), 200 CAD ranking unchanged.

const ETH_ADDR = '0xde0B295669a9FD93d5F28D9Ec85E40f4cb697BAe';
const rowsAt = (payCad, extra = {}) => rankProviders({ coin: 'ETH', payCad, priceCad: 1000, ...extra });
const byName = (rows, name) => rows.find((r) => r.provider === name);

test('462 researched minimums encoded only as exact CAD, rest unknown not zero', () => {
  assert.equal(PROVIDER_MINIMUMS_RESEARCHED_AT, '2026-12-25');
  const meta = Object.fromEntries(PROVIDERS.map((p) => [p.name, p]));
  assert.equal(meta.Kraken.minPurchaseCad, 12.5);
  assert.equal(meta.Banxa.minPurchaseCad, 20);
  assert.equal(meta.Newton.minDepositCad, 10);
  assert.equal(meta.Newton.minPurchaseCad, null, 'deposit floor is not a trade minimum');
  for (const name of ['Coinbase', 'MoonPay', 'Transak', 'Ramp', 'Shakepay']) {
    assert.equal(meta[name].minPurchaseCad, null, `${name} CAD minimum purchase unknown`);
  }
  for (const p of PROVIDERS) {
    assert.equal(p.minFeeCad, null, `${p.name}: no exact CAD minimum fee published, unknown not 0`);
    assert.match(p.minimumNote, /2026-12-25/);
  }
});

test('462 below known minimum excluded with exact blocker, not routed', () => {
  const rows = rowsAt(10);
  const banxa = byName(rows, 'Banxa');
  assert.equal(banxa.ok, false);
  assert.equal(banxa.belowMinimum, true);
  assert.equal(banxa.receiveCoin, undefined, 'no receive amount claimed below minimum');
  assert.match(banxa.blocker, /below Banxa minimum purchase \$20\.00 CAD: pay \$10\.00 CAD is \$10\.00 CAD short; increase to at least \$20\.00 CAD/);
  const kraken = byName(rows, 'Kraken');
  assert.equal(kraken.ok, false);
  assert.match(kraken.blocker, /below Kraken minimum purchase \$12\.50 CAD: pay \$10\.00 CAD is \$2\.50 CAD short/);
  // Excluded rows sort behind every priced row and never route.
  const pricedIdx = rows.map((r, i) => (r.ok ? i : -1));
  assert.ok(Math.min(rows.indexOf(banxa), rows.indexOf(kraken)) > Math.max(...pricedIdx));
  assert.notEqual(pickRoute(rows).provider, 'Banxa');
  assert.notEqual(pickRoute(rows).provider, 'Kraken');
  // Defense in depth: a caller row claiming ok below minimum never routes.
  assert.equal(pickRoute([{ provider: 'Banxa', ok: true, belowMinimum: true, receiveCoin: 99, delivery: 'direct own wallet' },
    { provider: 'Coinbase', ok: true, receiveCoin: 0.01, delivery: 'custodial then withdraw' }]).provider, 'Coinbase');
  const text = formatProviderRanking(rows, { coin: 'ETH', payCad: 10, priceCad: 1000, source: 'test', fetchedAt: new Date().toISOString() });
  assert.match(text, /Minimum blocker: .*Banxa minimum purchase \$20\.00 CAD/);
  assert.match(text, /Kraken minimum purchase \$12\.50 CAD/);
  // At the minimum exactly the row prices again.
  assert.equal(byName(rowsAt(20), 'Banxa').ok, true);
  assert.equal(byName(rowsAt(12.5), 'Kraken').ok, true);
  // Newton deposit floor applies on the non-card benchmark row.
  const newton = byName(rowsAt(5, { cardOnly: false }), 'Newton');
  assert.equal(newton.ok, false);
  assert.match(newton.blocker, /below Newton minimum deposit \$10\.00 CAD/);
});

test('462 small buy plan: fabricated below-minimum row replaced, route is priced', () => {
  const fabCalc = buyCalc({ payCad: 10, priceCad: 1000, providerFeePct: 0, fixedFeeCad: 0, spreadPct: 0, networkFeeCoin: 0, coin: 'ETH' });
  const fab = { provider: 'Banxa', domain: 'banxa.com', delivery: 'direct own wallet ~10m', kyc: 'varies by amount', coin: 'ETH', payCad: 10, priceCad: 1000, ...fabCalc, exactReceive: true, unknownFees: [] };
  const plan = buildCcPlan({ coin: 'ETH', payCad: 10, address: ETH_ADDR, network: 'ethereum', priceCad: 1000, priceSource: 'test-source', fetchedAt: new Date().toISOString(), rows: [fab, ...rowsAt(10).filter((r) => r.provider !== 'Banxa')] });
  assert.notEqual(plan.ok, false, JSON.stringify(plan.errors));
  assert.equal(byName(plan.ranking, 'Banxa').ok, false);
  assert.equal(byName(plan.ranking, 'Banxa').belowMinimum, true);
  assert.notEqual(plan.route.provider, 'Banxa');
  assert.match(formatCcPlan(plan), /Banxa: below Banxa minimum purchase \$20\.00 CAD/);
  // Even a fetched-evidence segment cannot resurrect a known
  // below-minimum route: the published minimum wins.
  const now = new Date();
  const bound = buildCcPlan({ coin: 'ETH', payCad: 10, address: ETH_ADDR, network: 'ethereum', priceCad: 1000, priceSource: 'test-source', fetchedAt: now.toISOString(), rows: [fab, ...rowsAt(10).filter((r) => r.provider !== 'Banxa')],
    fetchedEvidence: [{ url: 'https://banxa.com/quote', at: now.toISOString(), text: `Banxa quote pay 10 CAD receive ${fab.receiveCoin} ETH price 1000 provider fee 0 fixed fee 0 spread 0 network fee 0` }] });
  assert.equal(byName(bound.ranking, 'Banxa').ok, false);
  assert.notEqual(bound.route.provider, 'Banxa');
});

test('462 min fee math: fee = max(pct+fixed, known minFee)', () => {
  const floored = buyCalc({ payCad: 10, priceCad: 1000, providerFeePct: 4.5, fixedFeeCad: 0, spreadPct: 0, networkFeeCoin: 0, minFeeCad: 3.99, coin: 'ETH' });
  assert.equal(floored.ok, true);
  assert.equal(floored.feeCad, 3.99, 'pct fee 0.45 floored to known minimum 3.99');
  assert.equal(floored.minFeeApplied, true);
  assert.equal(floored.netCad, 6.01);
  assert.equal(floored.receiveCoin, 0.00601);
  assert.match(floored.exact.formula, /max\(pay\*feePct\/100 \+ fixed, minFeeCad if known\)/);
  const above = buyCalc({ payCad: 200, priceCad: 1000, providerFeePct: 4.5, fixedFeeCad: 0, spreadPct: 0, networkFeeCoin: 0, minFeeCad: 3.99, coin: 'ETH' });
  assert.equal(above.feeCad, 9);
  assert.equal(above.minFeeApplied, false);
  const noFloor = buyCalc({ payCad: 10, priceCad: 1000, providerFeePct: 4.5, fixedFeeCad: 0, spreadPct: 0, networkFeeCoin: 0, coin: 'ETH' });
  assert.equal(noFloor.feeCad, 0.45);
  assert.equal(noFloor.minFeeCad, null, 'omitted floor is unknown, not a claimed 0');
  assert.equal(buyCalc({ payCad: 10, priceCad: 1000, providerFeePct: 1, fixedFeeCad: 0, spreadPct: 0, networkFeeCoin: 0, minFeeCad: -1 }).ok, false);
  assert.equal(buyCalc({ payCad: 3, priceCad: 1000, providerFeePct: 1, fixedFeeCad: 0, spreadPct: 0, networkFeeCoin: 0, minFeeCad: 3.99 }).ok, false, 'minimum fee eating the payment refuses');
});

test('462 unknown minimum estimate-flagged, known minimum not flagged as unknown purchase', () => {
  const rows = rowsAt(200);
  const coinbase = byName(rows, 'Coinbase');
  assert.ok(coinbase.unknownFees.some((u) => /minimum purchase and minimum fee in CAD unknown .*estimate only/.test(u)), JSON.stringify(coinbase.unknownFees));
  assert.equal(coinbase.exactReceive, false);
  const transak = byName(rows, 'Transak');
  assert.ok(transak.unknownFees.some((u) => /minimum purchase and minimum fee in CAD unknown/.test(u)));
  const banxa = byName(rows, 'Banxa');
  assert.ok(banxa.unknownFees.some((u) => /^minimum fee in CAD unknown/.test(u)), JSON.stringify(banxa.unknownFees));
  assert.ok(!banxa.unknownFees.some((u) => /minimum purchase.*unknown/.test(u)), 'known 20 CAD purchase minimum is not unknown');
  assert.equal(banxa.minPurchaseCad, 20);
  // Unpriced rows carry their researched minimum note, no CAD number invented.
  const moonpay = byName(rows, 'MoonPay');
  assert.equal(moonpay.ok, false);
  assert.match(moonpay.note, /minimum buy \$20 or equivalent/);
  assert.equal(moonpay.minPurchaseCad, null);
  assert.match(byName(rows, 'Ramp').note, /up to EUR 2\.49/);
});

test('462 normal 200 CAD ranking unchanged', () => {
  const rows = rowsAt(200);
  assert.deepEqual(rows.filter((r) => r.ok).map((r) => [r.provider, r.receiveCoin]), [
    ['Coinbase', 0.19106467],
    ['Kraken', 0.19051],
    ['Banxa', 0.1893913],
    ['Transak', 0.18387159],
  ]);
  assert.equal(pickRoute(rows).provider, 'Coinbase');
});
