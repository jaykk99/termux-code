import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildCcPlan, pickRoute, runCcScript, verifyLanding, saveCheckpoint, loadCheckpoint } from '../lib/cc-script.mjs';
import { rankProviders } from '../lib/cc-crypto.mjs';
import { runMoneyTool } from '../lib/money.mjs';

const BTC_ADDR = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
const ETH_ADDR = '0xde0B295669a9FD93d5F28D9Ec85E40f4cb697BAe';

test('pickRoute: best received, direct-wallet preference inside tolerance', () => {
  const rows = rankProviders({ coin: 'BTC', payCad: 100, priceCad: 66000 });
  const picked = pickRoute(rows);
  assert.ok(picked.receiveCoin > 0.0014);
  assert.ok(picked.pickedWhy.length > 0);
  const direct = pickRoute([
    { provider: 'Custodial', ok: true, receiveCoin: 1.0, delivery: 'custodial then withdraw', domain: 'coinbase.com' },
    { provider: 'Direct', ok: true, receiveCoin: 0.997, delivery: 'direct own wallet', domain: 'banxa.com' },
  ]);
  assert.equal(direct.provider, 'Direct');
  const tooFar = pickRoute([
    { provider: 'Custodial', ok: true, receiveCoin: 1.0, delivery: 'custodial', domain: 'coinbase.com' },
    { provider: 'Direct', ok: true, receiveCoin: 0.98, delivery: 'direct own wallet', domain: 'banxa.com' },
  ]);
  assert.equal(tooFar.provider, 'Custodial');
});

test('buildCcPlan: checkout fields, owner taps, warnings, no card anywhere', () => {
  const rows = rankProviders({ coin: 'ETH', payCad: 100, priceCad: 2200 });
  const plan = buildCcPlan({ coin: 'ETH', payCad: 100, address: ETH_ADDR, network: 'ethereum', priceCad: 2200, priceSource: 'test', fetchedAt: 'now', rows, swapTo: 'SOL' });
  assert.equal(plan.checkout.domainVerified, true);
  assert.ok(plan.checkout.ownerTap.some((s) => /3DS/.test(s)));
  assert.ok(plan.checkout.automatable.some((s) => /official domain/.test(s)));
  assert.equal(plan.swapLeg.to, 'SOL');
  assert.ok(!JSON.stringify(plan).includes('4242'));
  const bad = buildCcPlan({ coin: 'BTC', payCad: 100, address: ETH_ADDR, priceCad: 66000, rows: rankProviders({ coin: 'BTC', payCad: 100, priceCad: 66000 }) });
  assert.ok(bad.warnings.some((w) => /ADDRESS PROBLEM/.test(w)));
});

test('runCcScript dry-run with injected price + checkpoint strips card fields', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cc-script-'));
  const out = await runCcScript(
    { coin: 'BTC', payCad: 100, address: BTC_ADDR, priceCad: 66000 },
    { stateDir: dir },
  );
  assert.equal(out.ok, true);
  assert.equal(out.plan.dryRun, true);
  assert.match(out.text, /DRY RUN/);
  assert.match(out.text, /Picked:/);
  const cp = await loadCheckpoint({ dir });
  assert.equal(cp.plan.coin, 'BTC');
  await saveCheckpoint({ plan: { coin: 'BTC' }, cardNumber: '4242424242424242', nested: { cvv: '123' } }, { dir });
  const raw = await fs.readFile(path.join(dir, 'checkpoint.json'), 'utf8');
  assert.ok(!raw.includes('4242') && !raw.includes('123'));
  const live = await runCcScript({ coin: 'SOL', payCad: 100, address: '11111111111111111111111111111111', priceCad: 85, live: true, checkpoint: false });
  assert.equal(live.plan.steps.find((s) => s.step === 'owner-tap').state, 'waiting-owner');
});

test('verifyLanding BTC/ETH/SOL with injected fetch, evidence labelled', async () => {
  const btcFetch = async (url) => ({
    ok: true,
    json: async () => (url.includes('/tx/')
      ? { status: { confirmed: true, block_height: 900000 } }
      : { chain_stats: { funded_txo_sum: 200000, spent_txo_sum: 50000 } }),
  });
  const btc = await verifyLanding({ coin: 'BTC', address: BTC_ADDR, txHash: 'abc', fetchImpl: btcFetch });
  assert.equal(btc.ok, true);
  assert.equal(btc.balance, 0.0015);
  assert.equal(btc.confirmed, true);
  assert.equal(btc.evidence, 'live');
  const rpcFetch = async (url, opts) => {
    const { method } = JSON.parse(opts.body);
    const result = {
      eth_chainId: '0x1', eth_getBalance: '0xde0b6b3a7640000',
      eth_getTransactionCount: '0x2', eth_gasPrice: '0x3b9aca00',
      eth_blockNumber: '0x100', eth_getTransactionReceipt: { status: '0x1' },
    }[method];
    return { ok: true, json: async () => ({ result }) };
  };
  const eth = await verifyLanding({ coin: 'ETH', address: ETH_ADDR, txHash: '0xabc', fetchImpl: rpcFetch });
  assert.equal(eth.ok, true);
  assert.equal(eth.balance, 1);
  assert.equal(eth.confirmed, true);
  const solFetch = async (url, opts) => {
    const { method } = JSON.parse(opts.body);
    return { ok: true, json: async () => ({ result: method === 'getBalance' ? { value: 2_000_000_000, context: { slot: 5 } } : { slot: 5, meta: { err: null } } }) };
  };
  const sol = await verifyLanding({ coin: 'SOL', address: '11111111111111111111111111111111', txHash: 'sig', fetchImpl: solFetch });
  assert.equal(sol.balance, 2);
  assert.equal(sol.confirmed, true);
});

test('money tool cc_run + exchange_demo one call each', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cc-tool-'));
  const out = await runMoneyTool(
    { action: 'cc_run', coin: 'BTC', payCad: 100, address: BTC_ADDR, priceCad: 66000 },
    { stateDir: dir },
  );
  assert.match(out, /DRY RUN/);
  assert.match(out, /receive 0\.0014/);
  const demo = await runMoneyTool({ action: 'exchange_demo', payCad: 100, priceCad: 66000 }, {
    fetchImpl: async () => ({ ok: true, json: async () => ({ bitcoin: { cad: 66000 }, ethereum: { cad: 2200 }, solana: { cad: 85 } }) }),
  });
  const parsed = JSON.parse(demo);
  assert.equal(parsed.mode, 'paper');
  assert.equal(parsed.buy.trades.length, 1);
  assert.ok(Number(parsed.swap.amountOut) > 0.04);
  assert.equal(parsed.dashboard.ledger.ok, true);
});

import { parseCcIntent } from '../lib/cc-script.mjs';
test('parseCcIntent: plain buy ask fast-lanes, build ask does not', () => {
  const intent = parseCcIntent('cheapest way to buy 100 CAD of bitcoin with my card to bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq');
  assert.equal(intent.coin, 'BTC');
  assert.equal(intent.payCad, 100);
  assert.equal(intent.address, 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq');
  assert.equal(parseCcIntent('build my own exchange script with an order book'), null);
  assert.equal(parseCcIntent('what is the weather'), null);
});
