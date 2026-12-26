import test from 'node:test';
import assert from 'node:assert/strict';
process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
import { rankProviders } from '../lib/cc-crypto.mjs';
import { pickRoute, verifyLanding, sumExactDecimals } from '../lib/cc-script.mjs';
import { wealthReportLines } from '../lib/evidence.mjs';
import { RouteHealth } from '../lib/first-attempt.mjs';
import { demoteSlowInferway, preflightRoutes } from '../lib/queue-race.mjs';
import { completeWithFailover, FailureTracker } from '../lib/failover.mjs';

// audit472 (audit-470 rank4+5+balance): small-buy unknown minimum,
// one-sample slow front, float balances/wealth sums.

const inferway = { id: 'qwen/qwen4-35b-a3b-uncensored', provider: 'inferway', auth: 'none', free: true, label: 'Qwen4 35B A3B Uncensored (Inferway guest)' };
const alias = { id: 'inferway/qwen3.8-27b-uncensored', provider: 'inferway', auth: 'none', free: true, label: 'Qwen3.8 27B Uncensored (Inferway guest, Qwen4 backend)' };
const eta0 = { id: 'idle0-heretic-35B', provider: 'horde', auth: 'horde', free: true, label: 'idle uncensored', eta: 0, queued: 0, workers: 4, params: 35 };
const eta2 = { ...eta0, id: 'idle2-heretic-35B', eta: 2 };
const ROUTE = `inferway/${inferway.id}`;
const healthWith = (samples, now = Date.now()) => {
  const h = new RouteHealth({}, { now: () => now });
  samples.forEach((ms, i) => h.record(ROUTE, { taskKind: 'balanced', ok: true, latencyMs: ms, at: now - (samples.length - i) * 1000 }));
  return h;
};

test('472 small buy: known-minimum-ok outranks unknown-minimum estimate, 200 unchanged', () => {
  const rows13 = rankProviders({ coin: 'ETH', payCad: 13, priceCad: 1000 });
  assert.equal(rows13.find((r) => r.ok).provider, 'Coinbase', 'receive-only estimate still ranks Coinbase first');
  assert.equal(rows13.find((r) => r.provider === 'Coinbase').minPurchaseCad, null);
  const picked = pickRoute(rows13);
  assert.equal(picked.provider, 'Kraken', 'known 12.50 CAD minimum cleared at 13 CAD');
  assert.match(picked.pickedWhy, /known minimum purchase \$12\.50 CAD cleared at \$13\.00 CAD, outranks unknown-minimum/);
  // Below every known minimum: no known-ok row, unknown still routes (not hard-blocked).
  assert.equal(pickRoute(rankProviders({ coin: 'ETH', payCad: 10, priceCad: 1000 })).provider, 'Coinbase');
  // Normal amount unchanged.
  const rows200 = rankProviders({ coin: 'ETH', payCad: 200, priceCad: 1000 });
  assert.equal(pickRoute(rows200).provider, 'Coinbase');
  assert.doesNotMatch(pickRoute(rows200).pickedWhy, /known minimum/);
  // Exact live quote proves its own minimum: never demoted for unknown snapshot minimum.
  const exact = { provider: 'Coinbase', ok: true, payCad: 13, priceCad: 643.5, minPurchaseCad: null, receiveCoin: 0.02, delivery: 'custodial then withdraw',
    exactReceive: true, evidenceBound: true, boundProvenance: 'fetched-evidence', unknownFees: [], feePct: 1, fixedFeeCad: 0, spreadPct: 0, networkFeeCoin: 0 };
  const kraken = { provider: 'Kraken', ok: true, payCad: 13, minPurchaseCad: 12.5, receiveCoin: 0.019, delivery: 'custodial then withdraw' };
  assert.equal(pickRoute([kraken, exact]).provider, 'Coinbase');
});

test('472 one slow sample provisionally demotes behind eta0 Horde only, fast/TTL restores', async () => {
  const now = Date.now();
  const one = healthWith([17_000], now);
  assert.equal(one.providerSlowDemoted('inferway', now), false, 'one sample is not the two-sample demotion');
  assert.equal(one.providerSlowProvisional('inferway', now), true);
  assert.deepEqual(demoteSlowInferway([inferway, alias, eta0], one).map((m) => m.id),
    [eta0.id, inferway.id, alias.id], 'eta0 idle Horde leads after one 17s sample');
  assert.deepEqual(demoteSlowInferway([inferway, alias, eta2], one).map((m) => m.id),
    [inferway.id, alias.id, eta2.id], 'eta>0 idle still needs two slow samples');
  assert.equal(preflightRoutes([inferway, eta0], { health: one, taskKind: 'balanced' }).eligible[0].id, eta0.id);
  // Sequential walk pays idle eta0 Horde first, not the slow front.
  const tried = [];
  const out = await completeWithFailover([inferway, alias, eta0], [{ role: 'user', content: 'hi' }],
    async (m) => { tried.push(m.id); return { text: 'ok', toolCalls: [], assistantMessage: { role: 'assistant', content: 'ok' } }; },
    new FailureTracker(), { routeHealth: one, taskKind: 'balanced', maxRetryDelayMs: 0 });
  assert.equal(out.model.id, eta0.id);
  assert.deepEqual(tried, [eta0.id]);
  // Two slow samples keep the wider demotion behind eta<=30 idle.
  const two = healthWith([17_000, 16_000], now);
  assert.deepEqual(demoteSlowInferway([inferway, eta2], two).map((m) => m.id), [eta2.id, inferway.id]);
  // Fresh fast success restores at once; TTL expiry restores.
  const restored = healthWith([17_000, 3_000], now);
  assert.equal(restored.providerSlowProvisional('inferway', now), false);
  assert.deepEqual(demoteSlowInferway([inferway, eta0], restored).map((m) => m.id), [inferway.id, eta0.id]);
  const stale = healthWith([17_000], now - 31 * 60_000);
  assert.equal(stale.providerSlowProvisional('inferway', now), false, 'provisional expires with the demotion TTL');
});

test('472 BTC/SOL exact strings from sats/lamports, wealth sums exact', async () => {
  const BTC_ADDR = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
  const btcFetch = async (url) => ({ ok: true, json: async () => (url.includes('/tx/')
    ? { status: { confirmed: true, block_height: 900000, block_time: 1766700000 }, vout: [{ scriptpubkey_address: BTC_ADDR, value: 123456789 }] }
    : { chain_stats: { funded_txo_sum: 223456789, spent_txo_sum: 100000000 } }) });
  const btc = await verifyLanding({ coin: 'BTC', address: BTC_ADDR, txHash: 'a'.repeat(64), fetchImpl: btcFetch });
  assert.equal(btc.balanceExact, '1.23456789');
  assert.equal(btc.balanceSats, '123456789');
  assert.equal(btc.actualAmountExact, '1.23456789');
  assert.equal(btc.matched.valueSatsExact, '123456789');
  const btcBal = await verifyLanding({ coin: 'BTC', address: BTC_ADDR, fetchImpl: btcFetch });
  assert.equal(btcBal.balanceExact, '1.23456789');
  // Non-integer sats are refused, never float-labelled exact.
  const badBtc = await verifyLanding({ coin: 'BTC', address: BTC_ADDR,
    fetchImpl: async () => ({ ok: true, json: async () => ({ chain_stats: { funded_txo_sum: 1.5, spent_txo_sum: 0 } }) }) });
  assert.equal(badBtc.ok, false);

  const SOL_ADDR = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM';
  const solFetch = async (url, opts) => {
    const { method } = JSON.parse(opts.body);
    const result = method === 'getBalance' ? { value: '123456789123456789', context: { slot: 5 } }
      : method === 'getSlot' ? 10
      : { slot: 8, blockTime: 1766700000, meta: { err: null, preBalances: ['1000000001'], postBalances: ['123456789123456789'] },
          transaction: { message: { accountKeys: [SOL_ADDR] } } };
    return { ok: true, json: async () => ({ result }) };
  };
  const sol = await verifyLanding({ coin: 'SOL', address: SOL_ADDR, txHash: '5'.repeat(40), fetchImpl: solFetch });
  assert.equal(sol.balanceExact, '123456789.123456789');
  assert.equal(sol.balanceLamports, '123456789123456789');
  assert.equal(sol.actualAmountExact, '123456788.123456788');
  assert.equal(sol.matched.deltaLamportsExact, '123456788123456788');

  assert.equal(sumExactDecimals(['0.1', '0.2']), '0.3');
  assert.equal(sumExactDecimals(['1.23456789', '0.00000001', '2']), '3.2345679');
  assert.equal(sumExactDecimals(['nope']), null);
  const entry = (amount, tx) => ({ kind: 'tx', amount, asset: 'BTC', network: 'bitcoin', address: BTC_ADDR,
    txHash: tx, evidenceUrl: `https://mempool.space/tx/${tx}`, checkedAt: new Date().toISOString(), harnessVerified: true });
  const lines = wealthReportLines({ realEvidence: [entry('0.1', 'a'.repeat(64)), entry('0.2', 'b'.repeat(64)),
    { kind: 'payout', amount: '0.1', asset: 'CAD', evidenceUrl: 'https://mempool.space/x', checkedAt: new Date().toISOString(), harnessVerified: true },
    { kind: 'payout', amount: '0.2', asset: 'CAD', evidenceUrl: 'https://mempool.space/y', checkedAt: new Date().toISOString(), harnessVerified: true }] }).join('\n');
  assert.match(lines, /Real: CAD 0\.30/);
  assert.match(lines, /Real crypto total \(exact decimal sum, never float\): 0\.3 BTC/);
  assert.doesNotMatch(lines, /0\.30000000000000004/);
});
