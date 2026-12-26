import test from 'node:test';
import assert from 'node:assert/strict';
process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
import { buildCcPlan, formatCcPlan, pickRoute } from '../lib/cc-script.mjs';
import { rankProviders, buyCalc, formatProviderRanking } from '../lib/cc-crypto.mjs';
import { compareQuotes } from '../lib/money.mjs';

// audit457 (audit-455 rank2): CC exact-row trust. A known provider
// row with self-consistent zero fee/spread used to become "best
// exact" on caller say-so. Now buildCcPlan recomputes rows from
// rankProviders/provider metadata (estimate-only snapshot) and a
// caller row is exact only when fetched evidence binds it
// (official domain segment: provider+coin+CAD+pay+price+receive+
// each fee component, zero components explicitly zero/free, fresh).
// compareQuotes flags any individual zero fee unverified unless
// the binding fetched segment explicitly says that fee is
// zero/free. Internal rank rows: numbers unchanged, estimate tie.

const ETH_ADDR = '0xde0B295669a9FD93d5F28D9Ec85E40f4cb697BAe';
const planArgs = (rows, extra = {}) => ({
  coin: 'ETH', payCad: 100, address: ETH_ADDR, network: 'ethereum',
  priceCad: 1000, priceSource: 'test-source', fetchedAt: new Date().toISOString(),
  rows, ...extra,
});
function fabricatedZero(provider = 'Coinbase', domain = 'coinbase.com') {
  const calc = buyCalc({ payCad: 100, priceCad: 1000, providerFeePct: 0, fixedFeeCad: 0, spreadPct: 0, networkFeeCoin: 0, coin: 'ETH' });
  assert.equal(calc.ok, true);
  return { provider, domain, delivery: 'custodial then withdraw', kyc: 'full', coin: 'ETH', payCad: 100, priceCad: 1000, ...calc, exactReceive: true, unknownFees: [] };
}

test('audit457 fabricated zero row downgraded, recomputed, not best exact', () => {
  const internal = rankProviders({ coin: 'ETH', payCad: 100, priceCad: 1000 });
  const fab = fabricatedZero();
  assert.equal(fab.receiveCoin, 0.1);
  const plan = buildCcPlan(planArgs([fab, ...internal.filter((r) => r.provider !== 'Coinbase')]));
  assert.notEqual(plan.ok, false, JSON.stringify(plan.errors));
  const coinbase = plan.ranking.find((r) => r.provider === 'Coinbase');
  const internalCoinbase = internal.find((r) => r.provider === 'Coinbase');
  assert.equal(coinbase.receiveCoin, internalCoinbase.receiveCoin, 'recomputed from provider snapshot, fabricated 0.1 gone');
  assert.equal(coinbase.exactReceive, false);
  assert.notEqual(coinbase.evidenceBound, true);
  assert.ok(coinbase.unknownFees.some((u) => /not evidence-bound/.test(u)));
  assert.equal(plan.route.exactReceive, false);
  assert.doesNotMatch(plan.route.pickedWhy, /best exact/);
  assert.match(plan.route.pickedWhy, /estimated/);
  assert.doesNotMatch(formatCcPlan(plan), /\(exact /);
  // pickRoute alone also refuses caller exact without evidence
  // (audit477: same-coin rows only, Kraken names ETH).
  const picked = pickRoute([{ ...fab }, { provider: 'Kraken', ok: true, coin: 'ETH', payCad: 100, receiveCoin: 0.09, exactReceive: false, delivery: 'custodial then withdraw' }]);
  assert.equal(picked.exactReceive, false);
  assert.doesNotMatch(picked.pickedWhy, /best exact/);
  // Unpublished-spread provider fabricated exact -> internal unpriced row.
  const moon = buildCcPlan(planArgs([fabricatedZero('MoonPay', 'moonpay.com'), ...internal]));
  assert.equal(moon.ranking.find((r) => r.provider === 'MoonPay').ok, false);
  assert.notEqual(moon.route.provider, 'MoonPay');
});

test('audit457 internal rank rows unchanged numbers, estimate tie unchanged', () => {
  const internal = rankProviders({ coin: 'ETH', payCad: 100, priceCad: 1000 });
  const plan = buildCcPlan(planArgs(internal));
  for (const row of internal.filter((r) => r.ok)) {
    const kept = plan.ranking.find((r) => r.provider === row.provider);
    assert.equal(kept.receiveCoin, row.receiveCoin);
    assert.equal(kept.feePct, row.feePct);
    assert.equal(kept.spreadPct, row.spreadPct);
    assert.equal(kept.exactReceive, false);
  }
  assert.equal(plan.route.provider, pickRoute(internal).provider);
  const text = formatProviderRanking(internal, { coin: 'ETH', payCad: 100, priceCad: 1000, source: 'test', fetchedAt: new Date().toISOString() });
  assert.doesNotMatch(text, /Comparison: best .*verified exact/);
});

test('audit457 evidence-bound exact allowed; stale/wrong-domain evidence not', () => {
  const fab = fabricatedZero();
  const now = new Date();
  const seg = `Coinbase quote pay 100 CAD receive ${fab.receiveCoin} ETH price 1000 provider fee 0 fixed fee 0 spread 0 network fee 0`;
  const bound = buildCcPlan(planArgs([fab], {
    fetchedAt: now.toISOString(),
    fetchedEvidence: [{ url: 'https://coinbase.com/quote', at: now.toISOString(), text: seg }],
  }));
  assert.equal(bound.route.provider, 'Coinbase');
  assert.equal(bound.route.exactReceive, true);
  assert.equal(bound.route.evidenceBound, true);
  assert.equal(bound.route.receiveCoin, 0.1);
  assert.match(bound.route.pickedWhy, /best exact/);
  assert.match(formatCcPlan(bound), /\(exact 0\.1/);

  for (const evidence of [
    [{ url: 'https://coinbase.com.evil.example/quote', at: now.toISOString(), text: seg }],
    [{ url: 'https://kraken.com/quote', at: now.toISOString(), text: seg }],
    [{ url: 'https://coinbase.com/quote', at: new Date(now.getTime() - 60 * 60_000).toISOString(), text: seg }],
    [{ url: 'https://coinbase.com/quote', at: now.toISOString(), text: 'Coinbase quote pay 100 CAD receive 0.1 ETH price 1000 fees apply' }],
    [{ url: 'https://coinbase.com/quote', at: now.toISOString(), text: `Coinbase quote pay 100 CAD receive 0.1 ETH price 1000 provider fee 0 fixed fee 0 spread 0\nnetwork fee 0` }],
  ]) {
    const plan = buildCcPlan(planArgs([fab], { fetchedAt: now.toISOString(), fetchedEvidence: evidence }));
    assert.equal(plan.route.exactReceive, false, JSON.stringify(evidence));
    assert.notEqual(plan.route.receiveCoin, 0.1);
  }
});

test('audit457 compareQuotes single zero flagged, explicit free allowed', () => {
  const now = Date.now();
  const q = { provider: 'Coinbase', pay: 200, currency: 'CAD', providerFee: 0, networkFee: 2, pricePerCoin: 1000, receive: 0.198, coin: 'ETH', source: 'https://coinbase.com/fees', quotedAt: new Date(now).toISOString() };
  const noEvidence = compareQuotes([q], { now })[0];
  assert.ok(noEvidence.flags.some((f) => /zero provider fee claimed/.test(f)), JSON.stringify(noEvidence.flags));

  const networkZero = compareQuotes([{ ...q, providerFee: 2, networkFee: 0 }], { now })[0];
  assert.ok(networkZero.flags.some((f) => /zero network fee claimed/.test(f)), JSON.stringify(networkZero.flags));

  const explicit = compareQuotes([q], { now, fetchedEvidence: [{
    url: q.source, at: new Date(now).toISOString(),
    text: 'Coinbase pay 200 CAD receive 0.198 ETH price 1000 provider fee free network fee 2',
  }] })[0];
  assert.deepEqual(explicit.flags, [], JSON.stringify(explicit.flags));

  // "free" for the other fee / elsewhere does not verify this zero.
  const wrongFee = compareQuotes([q], { now, fetchedEvidence: [{
    url: q.source, at: new Date(now).toISOString(),
    text: 'Coinbase pay 200 CAD receive 0.198 ETH price 1000 network fee free provider fee 2',
  }] })[0];
  assert.ok(wrongFee.flags.some((f) => /zero provider fee claimed/.test(f)), JSON.stringify(wrongFee.flags));

  const bothExplicit = compareQuotes([{ ...q, networkFee: 0, receive: 0.2 }], { now, fetchedEvidence: [{
    url: q.source, at: new Date(now).toISOString(),
    text: 'Coinbase pay 200 CAD receive 0.2 ETH price 1000 provider fee 0 network fee free',
  }] })[0];
  assert.deepEqual(bothExplicit.flags, [], JSON.stringify(bothExplicit.flags));
});
