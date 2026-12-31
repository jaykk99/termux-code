import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildCcPlan, pickRoute, runCcScript, verifyLanding, saveCheckpoint, loadCheckpoint, ccOwnerLiveToken, claimStepSubmit, ccTaskId } from '../lib/cc-script.mjs';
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
  const plan = buildCcPlan({ coin: 'ETH', payCad: 100, address: ETH_ADDR, network: 'ethereum', priceCad: 2200, priceSource: 'test', fetchedAt: new Date().toISOString(), rows, swapTo: 'SOL' });
  assert.equal(plan.checkout.domainVerified, true);
  assert.ok(plan.checkout.ownerTap.some((s) => /3DS/.test(s)));
  assert.ok(plan.checkout.preparedForTap.some((s) => /official domain/.test(s)));
  assert.equal(plan.swapLeg.to, 'SOL');
  assert.ok(!JSON.stringify(plan).includes('4242'));
  const bad = buildCcPlan({ coin: 'BTC', payCad: 100, address: ETH_ADDR, network: 'bitcoin', priceCad: 66000, priceSource: 'test', fetchedAt: new Date().toISOString(), rows: rankProviders({ coin: 'BTC', payCad: 100, priceCad: 66000 }) });
  assert.ok([...(bad.warnings||[]), ...(bad.errors||[])].some((w) => /ADDRESS PROBLEM|address/i.test(w)));
});

const priceFetch = async () => { const ts = Math.floor(Date.now()/1000); return { ok: true, json: async () => ({ bitcoin: { cad: 66000, last_updated_at: ts }, ethereum: { cad: 2200, last_updated_at: ts }, solana: { cad: 85, last_updated_at: ts } }) }; };

test('runCcScript dry-run with injected price + checkpoint strips card fields', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cc-script-'));
  const out = await runCcScript(
    { coin: 'BTC', payCad: 100, address: BTC_ADDR },
    { stateDir: dir, fetchImpl: priceFetch },
  );
  assert.equal(out.ok, true);
  assert.equal(out.plan.dryRun, true);
  assert.match(out.text, /QUOTE \(nothing submitted\)/);
  assert.match(out.text, /Picked:/);
  const cp = await loadCheckpoint({ dir, taskId: out.taskId });
  assert.equal(cp.plan.coin, 'BTC');
  await saveCheckpoint({ plan: { coin: 'BTC' }, cardNumber: '4242424242424242', nested: { cvv: '123' } }, { dir, taskId: out.taskId });
  const raw = await fs.readFile(path.join(dir, `checkpoint-${out.taskId}.json`), 'utf8');
  assert.ok(!raw.includes('4242424242424242'));
  const storedCp = JSON.parse(raw);
  assert.equal(storedCp.cardNumber, '[redacted]', 'card field redacted, signature hex is not card data');
  assert.equal(storedCp.nested?.cvv, '[redacted]');
  // Model-provided price and prompt wording cannot unlock live.
  const liveNoToken = await runCcScript(
    { coin: 'SOL', payCad: 100, address: '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM', priceCad: 99999, live: true, checkpoint: false },
    { fetchImpl: priceFetch },
  );
  assert.equal(liveNoToken.plan.dryRun, true, 'args.live and priceCad do not bypass owner confirmation');
  assert.equal(liveNoToken.plan.priceCad, 85, 'model priceCad is ignored');
  assert.notEqual(liveNoToken.plan.steps.find((s) => s.step === 'owner-tap').state, 'waiting-owner');
  const token = ccOwnerLiveToken({ coin: 'SOL', payCad: 100, address: '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM', network: 'solana' });
  const live = await runCcScript(
    { coin: 'SOL', payCad: 100, address: '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM', network: 'solana', live: true, checkpoint: false },
    { fetchImpl: priceFetch, ownerConfirmation: token },
  );
  assert.equal(live.plan.dryRun, false);
  assert.equal(live.plan.steps.find((s) => s.step === 'owner-tap').state, 'waiting-owner');
});

test('two CC tasks keep isolated checkpoints and a resumed task requotes live', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cc-script-iso-'));
  try {
    const a = await runCcScript({ coin: 'BTC', payCad: 100, address: BTC_ADDR, taskId: 'task-a' }, { stateDir: dir, fetchImpl: priceFetch });
    const b = await runCcScript({ coin: 'ETH', payCad: 200, address: ETH_ADDR, taskId: 'task-b' }, { stateDir: dir, fetchImpl: priceFetch });
    assert.equal(a.taskId, 'task-a');
    assert.equal(b.taskId, 'task-b');
    const rawA = await fs.readFile(path.join(dir, 'checkpoint-task-a.json'), 'utf8');
    const rawB = await fs.readFile(path.join(dir, 'checkpoint-task-b.json'), 'utf8');
    assert.match(rawA, /"coin": "BTC"/);
    assert.match(rawB, /"coin": "ETH"/);
    assert.match(rawA, /"taskId": "task-a"/);
    assert.match(rawB, /"taskId": "task-b"/);
    // Resume requotes live: checkpoint plan is never trusted for
    // quote/route (planted checkpoint could forge exact receive).
    const resumed = await runCcScript(
      { coin: 'BTC', payCad: 100, address: BTC_ADDR, taskId: 'task-a' },
      { stateDir: dir, fetchImpl: priceFetch },
    );
    assert.equal(resumed.ok, true);
    assert.equal(resumed.plan.priceCad, a.plan.priceCad);
    assert.equal(resumed.plan.route.provider, a.plan.route.provider);
    const cpB = await loadCheckpoint({ dir, taskId: 'task-b' });
    assert.equal(cpB.plan.coin, 'ETH');
    assert.equal(cpB.plan.payCad, 200, 'task-b checkpoint was not overwritten by task-a');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('a resumed CC task never appends the same landing receipt twice', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cc-script-dup-'));
  const BTC_TX = 'b'.repeat(64);
  const combinedFetch = async (url) => {
    if (String(url).includes('mempool.space')) {
      if (String(url).includes('/tx/')) {
        return { ok: true, json: async () => ({ status: { confirmed: true, block_height: 900000, block_time: Math.floor(Date.now()/1000) }, vout: [{ scriptpubkey_address: BTC_ADDR, value: 145000 }] }) };
      }
      return { ok: true, json: async () => ({ chain_stats: { funded_txo_sum: 195000, spent_txo_sum: 50000 } }) };
    }
    return priceFetch(url);
  };
  try {
    const args = { coin: 'BTC', payCad: 100, address: BTC_ADDR, taskId: 'dup-task' };
    await runCcScript(args, { stateDir: dir, fetchImpl: combinedFetch, userPrompt: 'real run not simulation' }); // prepare REAL: checkpoint binds landing
    const first = await runCcScript(args, { stateDir: dir, fetchImpl: combinedFetch, verifyTx: BTC_TX, userPrompt: 'real run not simulation' });
    assert.equal(first.ok, true);
    assert.equal(first.duplicate, false);
    assert.equal(first.landing.verified, true);
    assert.ok(first.receipt);
    const receiptLines = async () => (await fs.readFile(path.join(dir, 'receipts.jsonl'), 'utf8')).trim().split('\n').filter(Boolean).length;
    assert.equal(await receiptLines(), 1);
    const second = await runCcScript(args, { stateDir: dir, fetchImpl: combinedFetch, verifyTx: BTC_TX });
    assert.equal(second.ok, true);
    assert.equal(second.duplicate, true, 'the tx receipt is not submitted twice');
    assert.equal(second.receipt, null);
    assert.equal(await receiptLines(), 1, 'receipts.jsonl still has one entry');
    const state = { submittedSteps: ['receipt'] };
    assert.equal(claimStepSubmit(state, 'receipt'), false);
    assert.equal(claimStepSubmit({ submittedSteps: [] }, 'receipt'), true);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('verifyLanding only marks live with a verified on-chain match', async () => {
  const BTC_TX = 'a'.repeat(64);
  const btcFetchFor = ({ confirmed = true, to = BTC_ADDR, value = 200000 } = {}) => async (url) => ({
    ok: true,
    json: async () => (url.includes('/tx/')
      ? { status: { confirmed, block_height: 900000 }, vout: [{ scriptpubkey_address: to, value }] }
      : { chain_stats: { funded_txo_sum: 200000, spent_txo_sum: 50000 } }),
  });
  const btc = await verifyLanding({ coin: 'BTC', address: BTC_ADDR, txHash: BTC_TX, expectedAmount: '0.0015', fetchImpl: btcFetchFor() });
  assert.equal(btc.ok, true);
  assert.equal(btc.balance, 0.0015);
  assert.equal(btc.confirmed, true);
  assert.equal(btc.evidence, 'live');
  assert.equal(btc.verified, true);
  assert.equal(btc.confirmations, 1);
  assert.equal((await verifyLanding({ coin: 'BTC', address: BTC_ADDR, txHash: 'abc', fetchImpl: btcFetchFor() })).evidence, 'unverified');
  assert.equal((await verifyLanding({ coin: 'BTC', address: BTC_ADDR, txHash: BTC_TX, fetchImpl: btcFetchFor({ to: BTC_ADDR.replace(/qar/, 'qax') }) })).verified, false);
  assert.equal((await verifyLanding({ coin: 'BTC', address: BTC_ADDR, txHash: BTC_TX, fetchImpl: btcFetchFor({ confirmed: false }) })).verified, false);
  assert.equal((await verifyLanding({ coin: 'BTC', address: BTC_ADDR, txHash: BTC_TX, expectedAmount: '0.003', fetchImpl: btcFetchFor() })).verified, false);

  const ethRpc = ({ to = ETH_ADDR, value = '0x2386f26fc10000', block = '0xfe', status = '0x1', logs = [] } = {}) => async (url, opts) => {
    const { method } = JSON.parse(opts.body);
    const result = {
      eth_chainId: '0x1', eth_getBalance: '0xde0b6b3a7640000',
      eth_getTransactionCount: '0x2', eth_gasPrice: '0x3b9aca00',
      eth_blockNumber: '0x100', eth_getTransactionReceipt: { status, blockNumber: block, logs },
      eth_getTransactionByHash: { to, value },
    }[method];
    return { ok: true, json: async () => ({ result }) };
  };
  const ETH_TX = '0x' + 'b'.repeat(64);
  const eth = await verifyLanding({ coin: 'ETH', address: ETH_ADDR, txHash: ETH_TX, expectedAmount: '0.01', fetchImpl: ethRpc() });
  assert.equal(eth.ok, true);
  assert.equal(eth.balance, 1);
  assert.equal(eth.confirmed, true);
  assert.equal(eth.evidence, 'live');
  assert.equal(eth.confirmations, 3);
  assert.equal((await verifyLanding({ coin: 'ETH', address: ETH_ADDR, txHash: ETH_TX, fetchImpl: ethRpc({ to: '0x' + '1'.repeat(40) }) })).verified, false);
  assert.equal((await verifyLanding({ coin: 'ETH', address: ETH_ADDR, txHash: ETH_TX, fetchImpl: ethRpc({ block: '0x101' }) })).verified, false, 'unconfirmed receipt is unverified');
  assert.equal((await verifyLanding({ coin: 'ETH', address: ETH_ADDR, txHash: ETH_TX, expectedAmount: '0.02', fetchImpl: ethRpc() })).verified, false, 'wrong amount is unverified');
  assert.equal((await verifyLanding({ coin: 'ETH', address: ETH_ADDR, txHash: '0xabc', fetchImpl: ethRpc() })).verified, false, 'fake hash is unverified');

  const USDC = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48';
  const usdcLog = {
    address: USDC, topics: ['0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef',
      '0x' + '0'.repeat(24) + '1'.repeat(40), '0x' + '0'.repeat(24) + ETH_ADDR.slice(2).toLowerCase()],
    data: '0x' + (1000000n).toString(16).padStart(64, '0'),
  };
  const usdcRpc = (logs = [usdcLog]) => async (url, opts) => {
    const { method } = JSON.parse(opts.body);
    const result = {
      eth_chainId: '0x1', eth_getBalance: '0xde0b6b3a7640000', eth_getTransactionCount: '0x2', eth_gasPrice: '0x3b9aca00',
      eth_blockNumber: '0x100', eth_getTransactionReceipt: { status: '0x1', blockNumber: '0xfe', logs },
      eth_getTransactionByHash: { to: USDC, value: '0x0' },
      eth_call: '0x' + (2500000n).toString(16),
    }[method];
    return { ok: true, json: async () => ({ result }) };
  };
  const usdc = await verifyLanding({ coin: 'USDC', address: ETH_ADDR, network: 'ethereum', txHash: ETH_TX, expectedAmount: '1', fetchImpl: usdcRpc() });
  assert.equal(usdc.verified, true);
  assert.equal(usdc.tokenDeltaRaw, '1000000');
  assert.equal(usdc.tokenBalanceRaw, '2500000');
  assert.equal((await verifyLanding({ coin: 'USDC', address: ETH_ADDR, network: 'ethereum', txHash: ETH_TX, fetchImpl: usdcRpc([]) })).verified, false);
  assert.equal((await verifyLanding({ coin: 'USDC', address: ETH_ADDR, network: 'ethereum', txHash: ETH_TX, expectedAmount: '2', fetchImpl: usdcRpc() })).verified, false);

  const SOL_ADDR = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM';
  const solFetch = async (url, opts) => {
    const { method } = JSON.parse(opts.body);
    const result = method === 'getBalance' ? { value: 2_000_000_000, context: { slot: 5 } }
      : method === 'getSlot' ? 10
      : { slot: 8, meta: { err: null, preBalances: [1, 100], postBalances: [1, 2_000_000_100] }, transaction: { message: { accountKeys: ['other', SOL_ADDR] } } };
    return { ok: true, json: async () => ({ result }) };
  };
  const sol = await verifyLanding({ coin: 'SOL', address: SOL_ADDR, txHash: '5'.repeat(40), expectedAmount: '2', fetchImpl: solFetch });
  assert.equal(sol.balance, 2);
  assert.equal(sol.confirmed, true);
  assert.equal(sol.verified, true);
  assert.equal(sol.confirmations, 3);
});

test('money tool cc_run + exchange_demo one call each', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cc-tool-'));
  const out = await runMoneyTool(
    { action: 'cc_run', coin: 'BTC', payCad: 100, address: BTC_ADDR, priceCad: 66000 },
    { stateDir: dir, fetchImpl: priceFetch },
  );
  assert.match(out, /QUOTE \(nothing submitted\)/);
  assert.match(out, /receive 0\.0014/);
  const demo = await runMoneyTool({ action: 'exchange_demo', payCad: 100, priceCad: 66000 }, {
    fetchImpl: priceFetch,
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
  assert.equal(parseCcIntent('buy 100 CAD of bitcoin with my card, run it live').live, true, 'owner real ask prepares to tap, never simulation');
});

import { CHECKOUT_PREP, checkoutPrepFor, validateCheckoutUrl } from '../lib/cc-script.mjs';
test('checkout prep: field/tap checklist per provider, unverified label, no card values', () => {
  const banxa = checkoutPrepFor('Banxa');
  assert.equal(banxa.officialDomain, 'banxa.com');
  assert.equal(banxa.directToWallet, true);
  assert.ok(banxa.fields.some((f) => f.field === 'destinationWalletAddress' && f.preparedForTap));
  assert.ok(banxa.fields.some((f) => /cardNumber/.test(f.field) && /never logged/.test(f.source)));
  assert.ok(banxa.fields.some((f) => /KYC/.test(f.field) && !f.preparedForTap));
  assert.ok(banxa.ownerTaps.some((t) => /3DS/.test(t)));
  assert.ok(banxa.ownerTaps.some((t) => /final confirm/.test(t)));
  // Honest verification label: domains fetched, fields not verified live.
  assert.equal(banxa.verification.fieldsVerified, false);
  assert.match(banxa.verification.note, /unverified/);
  assert.ok(banxa.verification.domainsFetchedReadOnly.includes('banxa.com'));

  const coinbase = checkoutPrepFor('Coinbase');
  assert.equal(coinbase.officialDomain, 'coinbase.com');
  assert.equal(coinbase.directToWallet, false);
  assert.ok(coinbase.fields.some((f) => /account sign-in/.test(f.field) && !f.preparedForTap));
  assert.ok(coinbase.fields.some((f) => /withdrawal destinationWalletAddress/.test(f.field)));

  // Every card provider has prep; no-card benchmarks do not.
  assert.ok(Object.keys(CHECKOUT_PREP).length >= 6);
  assert.equal(checkoutPrepFor('Newton'), null);
  assert.equal(checkoutPrepFor('Nope'), null);
  // Checklist carries field names only, never card-shaped values.
  assert.ok(!/\d{13,19}/.test(JSON.stringify(CHECKOUT_PREP)));

  // Plan carries the checklist + a passing URL check for its route.
  const rows = rankProviders({ coin: 'BTC', payCad: 100, priceCad: 66000 });
  const plan = buildCcPlan({ coin: 'BTC', payCad: 100, address: BTC_ADDR, priceCad: 66000, priceSource: 'test', fetchedAt: new Date().toISOString(), rows });
  assert.equal(plan.checkout.prep.provider, plan.route.provider);
  assert.equal(plan.checkout.urlCheck.ok, true);
});

test('checkout lookalike guard: official + subdomain pass, lookalikes and mismatches refuse', () => {
  assert.equal(validateCheckoutUrl('https://www.banxa.com/checkout', 'Banxa').ok, true);
  assert.equal(validateCheckoutUrl('https://checkout.banxa.com/', 'Banxa').ok, true);
  assert.equal(validateCheckoutUrl('https://www.coinbase.com/', 'Coinbase').ok, true);
  for (const [url, provider] of [
    ['https://coinbase.com.evil.com/', 'Coinbase'],
    ['https://evilcoinbase.com/', 'Coinbase'],
    ['https://banxa-verify.com/', 'Banxa'],
    ['https://www.banxa.com@evil.com/', 'Banxa'],
    ['http://www.banxa.com/', 'Banxa'],
    ['https://www.coinbase.com/', 'Banxa'], // right domain, wrong provider
    ['https://www.banxa.com/', 'Coinbase'],
    ['not a url', 'Banxa'],
    ['https://www.banxa.com/', 'Newton'],
  ]) {
    const check = validateCheckoutUrl(url, provider);
    assert.equal(check.ok, false, `${url} for ${provider} must refuse`);
    assert.ok(check.error.length > 0);
  }
  assert.match(validateCheckoutUrl('https://banxa-verify.com/', 'Banxa').error, /LOOKALIKE/);
  assert.match(validateCheckoutUrl('https://www.coinbase.com/', 'Banxa').error, /domain mismatch/);
});

test('parseCcIntent: no silent amount or currency defaults', async () => {
  const noAmt = parseCcIntent('buy bitcoin with my card cheapest route');
  assert.equal(noAmt.payCad, null);
  assert.equal(noAmt.needsAmount, true);
  const usd = parseCcIntent('buy 200 USD of bitcoin with my card');
  assert.equal(usd.payCad, null);
  assert.equal(usd.currency, 'USD');
  const { runCcScript } = await import('../lib/cc-script.mjs');
  const out = await runCcScript({ coin: 'BTC', payCad: null });
  assert.equal(out.ok, false);
  assert.match(out.error, /no default amount guessed/);
});
