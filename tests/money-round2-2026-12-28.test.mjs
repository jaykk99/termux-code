/**
 * Money audit round 2 regression tests (audit/money-round2-2026-12-28.md).
 * No real funds move; no network is used.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Exchange, isValidWithdrawTxHash } from '../lib/exchange/engine.mjs';
import { calculatePayouts, checkPayoutsContent, payoutPolicyRefusal } from '../lib/payout-policy.mjs';
import { checkFinishDeliverables } from '../lib/finish-checks.mjs';
import { classifyRealTxResult, confirmRealTxResult, verifyEvmReceipt, verifyWithdrawalProof } from '../lib/real-tx.mjs';
import { buildTxPreview, runMoneyTool } from '../lib/money.mjs';
import { runBusinessMoneyLane } from '../lib/business-money-lane.mjs';

const BTC_ADDR = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
const SOL_ADDR = 'So11111111111111111111111111111111111111112';
const ETH_ADDR = '0xde0B295669a9FD93d5F28D9Ec85E40f4cb697BAe';

const jsonResult = (result) => ({ ok: true, json: async () => ({ jsonrpc: '2.0', id: 1, result }) });
const btcExplorerFetch = (txid, address, sats) => async () => ({
  ok: true, json: async () => ({
    txid, status: { confirmed: true, block_height: 800000, confirmations: 2 },
    vout: [{ scriptpubkey_address: address, value: sats }],
  }),
});
const solRpcFetch = (sig, address, lamports) => async (_url, opts) => {
  const body = JSON.parse(opts.body);
  if (body.method === 'getSignatureStatuses') return jsonResult({ value: [{ slot: 123, confirmations: 2, confirmationStatus: 'confirmed', err: null }] });
  if (body.method === 'getTransaction') return jsonResult({
    meta: { err: null, preBalances: [1_000_000_000, 0], postBalances: [1_000_000_000 - lamports, lamports] },
    transaction: { signatures: [sig], message: { accountKeys: [{ pubkey: 'Payer1111111111111111111111111111111111111111' }, { pubkey: address }] } },
  });
  return jsonResult(null);
};
const evmRpcFetch = (hash, address, wei) => async (_url, opts) => {
  const body = JSON.parse(opts.body);
  if (body.method === 'eth_getTransactionReceipt') return jsonResult({ transactionHash: hash, status: '0x1', blockNumber: '0x10' });
  if (body.method === 'eth_getTransactionByHash') return jsonResult({ hash, to: address, value: '0x' + wei.toString(16) });
  return jsonResult(null);
};

test('round2 1: BTC, SOL and EVM withdrawals settle with their real hash formats and refuse wrong formats', async () => {
  const btcHash = 'a'.repeat(64);
  const solHash = '5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW';
  const evmHash = '0x' + 'b'.repeat(64);
  assert.equal(isValidWithdrawTxHash('BTC', btcHash), true);
  assert.equal(isValidWithdrawTxHash('BTC', '0x' + btcHash), false, 'BTC txid has no 0x');
  assert.equal(isValidWithdrawTxHash('BTC', 'a'.repeat(63)), false);
  assert.equal(isValidWithdrawTxHash('SOL', solHash), true);
  assert.equal(isValidWithdrawTxHash('SOL', '0'.repeat(64)), false, '0 is not base58');
  assert.equal(isValidWithdrawTxHash('SOL', 'z'.repeat(63)), false, 'SOL signature needs 64-88 chars');
  assert.equal(isValidWithdrawTxHash('ETH', evmHash), true);
  assert.equal(isValidWithdrawTxHash('ETH', 'b'.repeat(64)), false, 'EVM hash needs 0x');

  const ex = new Exchange({ mode: 'paper' });
  const cases = [
    ['BTC', BTC_ADDR, btcHash, 'a'.repeat(64) + 'extra', btcExplorerFetch(btcHash, BTC_ADDR, 50_000_000)],
    ['SOL', SOL_ADDR, solHash, '0x' + 'c'.repeat(64), solRpcFetch(solHash, SOL_ADDR, 500_000_000)],
    ['ETH', ETH_ADDR, evmHash, 'b'.repeat(64), evmRpcFetch(evmHash, ETH_ADDR, 500_000_000_000_000_000n)],
  ];
  for (const [coin, address, hash, badHash, fetchImpl] of cases) {
    ex.deposit('j', coin, '1');
    const prep = ex.withdrawPrep('j', coin, '0.5', { address, chain: 'sepolia', maxFeePerGasGwei: '10' });
    assert.equal(prep.ok, true, `${coin}: ${prep.error}`);
    const fake = { verified: true, evidence: 'live', txHash: hash, coin, address, confirmations: 2, amount: '0.5' };
    const refused = ex.withdrawSettle('j', coin, '0.5', { txHash: hash, landing: fake });
    assert.equal(refused.ok, false, `${coin}: plain proof object must be refused`);
    assert.match(refused.error, /chain-verified|real chain read/);
    assert.equal(ex.ledger.userBalances('j')[coin].locked, '0.5');
    const proof = await verifyWithdrawalProof({
      coin, txHash: hash, address, amount: '0.5', rpcUrl: 'http://127.0.0.1:8545', explorerUrl: 'http://explorer.local', fetchImpl,
    });
    assert.equal(proof.verified, true, `${coin}: ${proof.error}`);
    const bad = ex.withdrawSettle('j', coin, '0.5', { txHash: badHash, landing: proof });
    assert.equal(bad.ok, false, `${coin} wrong hash format must fail`);
    assert.match(bad.error, /real broadcast hash/);
    assert.equal(ex.ledger.userBalances('j')[coin].locked, '0.5');
    const ok = ex.withdrawSettle('j', coin, '0.5', { txHash: hash, landing: proof });
    assert.equal(ok.ok, true, `${coin}: ${ok.error}`);
    assert.equal(ex.ledger.userBalances('j')[coin].locked, '0');
  }
});

test('round2 2: withdrawal settlement binds verified proof to coin, locked destination and amount', async () => {
  const ex = new Exchange({ mode: 'paper' });
  ex.deposit('j', 'BTC', '1');
  const prep = ex.withdrawPrep('j', 'BTC', '0.5', { address: BTC_ADDR });
  assert.equal(prep.ok, true, prep.error);
  assert.ok(prep.withdrawalId, 'prep returns the persisted withdrawal id');
  const hash = 'd'.repeat(64);
  const fake = { verified: true, evidence: 'live', txHash: hash, coin: 'BTC', address: BTC_ADDR, confirmations: 2, amount: '0.5' };
  const refused = ex.withdrawSettle('j', 'BTC', '0.5', { txHash: hash, landing: fake });
  assert.equal(refused.ok, false, 'forged proof must fail');
  assert.match(refused.error, /chain-verified|real chain read/);
  assert.equal(ex.ledger.userBalances('j').BTC.locked, '0.5');

  const wrongAddress = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
  const wrongAddressProof = await verifyWithdrawalProof({ coin: 'BTC', txHash: hash, address: wrongAddress, amount: '0.5', explorerUrl: 'http://explorer.local', fetchImpl: btcExplorerFetch(hash, wrongAddress, 50_000_000) });
  assert.equal(wrongAddressProof.verified, true, wrongAddressProof.error);
  const wrongAddressRes = ex.withdrawSettle('j', 'BTC', '0.5', { txHash: hash, landing: wrongAddressProof });
  assert.equal(wrongAddressRes.ok, false);
  assert.match(wrongAddressRes.error, /does not match the locked destination/);
  assert.equal(ex.ledger.userBalances('j').BTC.locked, '0.5');

  const wrongAmountProof = await verifyWithdrawalProof({ coin: 'BTC', txHash: hash, address: BTC_ADDR, amount: '0.4', explorerUrl: 'http://explorer.local', fetchImpl: btcExplorerFetch(hash, BTC_ADDR, 40_000_000) });
  assert.equal(wrongAmountProof.verified, true, wrongAmountProof.error);
  const wrongAmountRes = ex.withdrawSettle('j', 'BTC', '0.5', { txHash: hash, landing: wrongAmountProof });
  assert.equal(wrongAmountRes.ok, false);
  assert.match(wrongAmountRes.error, /does not match the requested withdrawal amount/);
  assert.equal(ex.ledger.userBalances('j').BTC.locked, '0.5');

  const copied = { ...wrongAddressProof };
  const copiedRes = ex.withdrawSettle('j', 'BTC', '0.5', { txHash: hash, landing: copied });
  assert.equal(copiedRes.ok, false, 'copying verified fields must not forge a proof');
  assert.match(copiedRes.error, /chain-verified|real chain read/);

  const goodProof = await verifyWithdrawalProof({ coin: 'BTC', txHash: hash, address: BTC_ADDR, amount: '0.5', explorerUrl: 'http://explorer.local', fetchImpl: btcExplorerFetch(hash, BTC_ADDR, 50_000_000) });
  assert.equal(goodProof.verified, true, goodProof.error);
  const ok = ex.withdrawSettle('j', 'BTC', '0.5', { txHash: hash, landing: goodProof });
  assert.equal(ok.ok, true, ok.error);
  assert.equal(ex.ledger.userBalances('j').BTC.locked, '0');
  // The destination and chain persist across a restart.
  const restored = Exchange.fromJSON(JSON.parse(JSON.stringify(ex.toJSON())));
  assert.equal(restored.withdrawals.get(prep.withdrawalId).address, BTC_ADDR);
  assert.equal(restored.withdrawals.get(prep.withdrawalId).status, 'settled');
});

test('round2 2b: unsettled withdrawal asks for on-chain proof in plain language', () => {
  const ex = new Exchange({ mode: 'paper' });
  ex.deposit('j', 'BTC', '1');
  const prep = ex.withdrawPrep('j', 'BTC', '0.5', { address: BTC_ADDR });
  assert.equal(prep.ok, true, prep.error);
  const res = ex.withdrawSettle('j', 'BTC', '0.5', { txHash: 'd'.repeat(64) });
  assert.equal(res.ok, false);
  assert.match(res.error, /needs verified on-chain proof of the recipient, amount and confirmations/);
  assert.doesNotMatch(res.error, /verifyLanding|token delta/i);
  assert.equal(ex.ledger.userBalances('j').BTC.locked, '0.5', 'no balance moves without proof');
});

test('round2 3: finish gate refuses payout files for policies with fee plus tax at or over 100%', async () => {
  const policyPrompt = (fee, tax) => [
    `Plans: basic fee ${fee} bps holdback 0 bps; pro fee 190 bps holdback 300 bps.`,
    `Tax: US ${tax} bps.`,
    '- C001 | gross: 10.00 | country: US | plan: basic',
    '- C002 | gross: 20.00 | country: US | plan: basic',
  ].join('\n');
  for (const [label, fee, tax] of [['over 100%', 8000, 3000], ['exactly 100%', 7000, 3000]]) {
    const prompt = policyPrompt(fee, tax);
    const policy = {
      plans: { basic: { fee: BigInt(fee), hb: 0n } }, taxes: { US: BigInt(tax) },
      rows: [{ id: 'C001', gross: '10.00', country: 'US', plan: 'basic' }],
    };
    assert.throws(() => calculatePayouts(policy), label === 'exactly 100%' ? /exactly 100%/ : /over 100%/);
    assert.match(payoutPolicyRefusal(prompt), /Payout policy refused/);
    assert.equal(checkPayoutsContent(prompt, JSON.stringify({ payouts: { C001: '1.00', C002: '2.00' }, total_payout: '3.00' })).ok, false);
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-round2-payout-'));
    try {
      fs.writeFileSync(path.join(root, 'payouts.json'), JSON.stringify({ payouts: { C001: '1.00', C002: '2.00' }, total_payout: '3.00' }));
      const done = await checkFinishDeliverables(root, prompt, { changed: ['payouts.json'] });
      assert.equal(done.ok, false, `${label}: finish gate must refuse`);
      assert.ok(done.issues.some((i) => i.code === 'payout-policy-refused'), JSON.stringify(done.issues));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});

test('round2 3b: payout refusal states rates in plain percentages, not bps jargon', () => {
  const prompt = (fee, tax) => [
    'Create payouts.json for this policy.',
    `Plans: basic fee ${fee} bps holdback 0 bps.`,
    `Tax: US ${tax} bps.`,
    '- C001 | gross: 100.00 | country: US | plan: basic',
    '- C002 | gross: 200.00 | country: US | plan: basic',
  ].join('\n');
  const exact = payoutPolicyRefusal(prompt(7000, 3000));
  assert.match(exact, /fee 70\.00% \+ tax 30\.00% = 100\.00% \(7000 \+ 3000 = 10000 out of 10000\), exactly 100%/);
  assert.doesNotMatch(exact, /\bbps\b/i);
  const over = payoutPolicyRefusal(prompt(8000, 3000));
  assert.match(over, /fee 80\.00% \+ tax 30\.00% = 110\.00% \(8000 \+ 3000 = 11000 out of 10000\), over 100%/);
  assert.doesNotMatch(over, /\bbps\b/i);
});

test('round2 4: resting order notional reserves the daily cap and cancel releases it', () => {
  const ex = new Exchange({ mode: 'paper', makerBps: 0, takerBps: 0, risk: { maxOrderQuote: '1000', maxDailyQuote: '150', maxPriceBandPct: 100 } });
  ex.deposit('maker', 'BTC', '2');
  ex.deposit('buyer', 'CAD', '1000');
  const first = ex.placeOrder('maker', 'BTC/CAD', { side: 'sell', type: 'limit', qty: '1', price: '100' });
  assert.equal(first.ok, true, first.error);
  assert.equal(ex.risk.dailyUsed('maker'), 100_000000000000000000n, 'open order reserves 100');
  const second = ex.placeOrder('maker', 'BTC/CAD', { side: 'sell', type: 'limit', qty: '1', price: '100' });
  assert.equal(second.ok, false, 'two resting orders of 100 must not both pass a 150 cap');
  assert.match(second.error, /daily cap: used 100 \+ 100 over 150/);

  const cancelled = ex.cancelOrder('maker', 'BTC/CAD', first.order.id);
  assert.equal(cancelled.ok, true, cancelled.error);
  assert.equal(ex.risk.dailyUsed('maker'), 0n, 'cancel releases the open reserve');
  const third = ex.placeOrder('maker', 'BTC/CAD', { side: 'sell', type: 'limit', qty: '1', price: '100' });
  assert.equal(third.ok, true, third.error);

  const buy = ex.placeOrder('buyer', 'BTC/CAD', { side: 'buy', type: 'limit', qty: '1', price: '100' });
  assert.equal(buy.ok, true, buy.error);
  assert.equal(buy.trades.length, 1);
  assert.equal(ex.risk.dailyUsed('maker'), 100_000000000000000000n, 'fill replaces its reserve, never double-counts');
  assert.equal(ex.risk.dailyUsed('buyer'), 100_000000000000000000n, 'buyer fill counts once');
  const fourth = ex.placeOrder('maker', 'BTC/CAD', { side: 'sell', type: 'limit', qty: '1', price: '100' });
  assert.equal(fourth.ok, false, 'daily cap still holds after the fill');
  assert.match(fourth.error, /daily cap: used 100 \+ 100 over 150/);
  assert.equal(ex.reconcile().ok, true, ex.reconcile().errors.join('; '));

  // Open reserve and its cap usage survive a state round-trip.
  const fifth = ex.placeOrder('maker', 'BTC/CAD', { side: 'sell', type: 'limit', qty: '1', price: '40' });
  assert.equal(fifth.ok, true, fifth.error);
  assert.equal(ex.risk.dailyUsed('maker'), 140_000000000000000000n);
  const restored = Exchange.fromJSON(JSON.parse(JSON.stringify(ex.toJSON())));
  assert.equal(restored.risk.dailyUsed('maker'), 140_000000000000000000n, 'open reserve persists');
  const overRestored = restored.placeOrder('maker', 'BTC/CAD', { side: 'sell', type: 'limit', qty: '1', price: '20' });
  assert.equal(overRestored.ok, false, 'restored reserve still counts toward the cap');
  assert.equal(restored.cancelOrder('maker', 'BTC/CAD', fifth.order.id).ok, true);
  assert.equal(restored.risk.dailyUsed('maker'), 100_000000000000000000n, 'restored order cancel releases its reserve');
});

test('round2 5: EVM real-tx confirmation needs a real hash and a receipt read from chain', async () => {
  const hash = '0x' + 'e'.repeat(64);
  const prose = classifyRealTxResult({ command: 'cast send --rpc-url http://127.0.0.1:8545', result: `Transaction confirmed\n${hash}`, ok: true });
  assert.equal(prose.state, 'sent', 'prose plus a well-formed hash is not confirmation');
  const malformed = classifyRealTxResult({ command: 'cast send --rpc-url http://127.0.0.1:8545', result: 'Transaction confirmed\n0xdeadbeef', ok: true });
  assert.equal(malformed.state, 'failed', 'a malformed hash is not a real tx hash');

  const calls = [];
  const receiptFetch = async (url, opts) => {
    const body = JSON.parse(opts.body);
    calls.push({ url, body });
    return { ok: true, json: async () => ({ jsonrpc: '2.0', id: body.id, result: { transactionHash: hash, status: '0x1', blockNumber: '0x10' } }) };
  };
  const confirmed = await confirmRealTxResult({
    command: 'cast send --rpc-url http://127.0.0.1:8545',
    result: `Transaction confirmed\n${hash}`, ok: true, fetchImpl: receiptFetch,
  });
  assert.equal(calls.length, 1, 'confirmation reads the receipt from chain');
  assert.equal(calls[0].url, 'http://127.0.0.1:8545');
  assert.equal(calls[0].body.method, 'eth_getTransactionReceipt');
  assert.deepEqual(calls[0].body.params, [hash]);
  assert.equal(confirmed.state, 'confirmed');

  // No receipt, reverted receipt, wrong hash, or no RPC all keep the state sent.
  const cases = [
    ['missing receipt', async () => ({ ok: true, json: async () => ({ result: null }) })],
    ['reverted receipt', async () => ({ ok: true, json: async () => ({ result: { transactionHash: hash, status: '0x0', blockNumber: '0x10' } }) })],
    ['wrong hash receipt', async () => ({ ok: true, json: async () => ({ result: { transactionHash: '0x' + 'f'.repeat(64), status: '0x1', blockNumber: '0x10' } }) })],
  ];
  for (const [label, fetchImpl] of cases) {
    const out = await confirmRealTxResult({ command: 'cast send --rpc-url http://127.0.0.1:8545', result: `Transaction confirmed\n${hash}`, ok: true, fetchImpl });
    assert.equal(out.state, 'sent', `${label} must not confirm`);
  }
  const noRpc = await confirmRealTxResult({ command: 'cast send', result: `Transaction confirmed\n${hash}`, ok: true, fetchImpl: receiptFetch });
  assert.equal(noRpc.state, 'sent', 'no RPC means text alone cannot confirm');
  const badHash = await verifyEvmReceipt({ rpcUrl: 'http://127.0.0.1:8545', txHash: '0x1234', fetchImpl: receiptFetch });
  assert.equal(badHash.confirmed, false);
  assert.match(badHash.error, /0x plus 64 hex/);
});

test('round2 6: preview_tx refuses seed/privateKey secrets plainly and never echoes the value', async () => {
  const seed = Array(12).fill('abandon').join(' ');
  const privateKey = '0x' + '1'.repeat(64);
  for (const extra of [{ seed }, { privateKey }, { mnemonic: seed }, { seedPhrase: seed }]) {
    const viaTool = await runMoneyTool({ action: 'preview_tx', chain: 'sepolia', to: ETH_ADDR, valueEth: '0.1', ...extra });
    assert.match(viaTool, /secrets must never be passed to preview_tx/i);
    assert.ok(!viaTool.includes(seed), 'seed value never echoed');
    assert.ok(!viaTool.includes(privateKey), 'private key value never echoed');
    assert.ok(!viaTool.includes('abandon'));
    const direct = buildTxPreview({ chain: 'sepolia', to: ETH_ADDR, valueEth: '0.1', ...extra });
    assert.equal(direct.ok, false);
    assert.match(direct.error, /secrets must never be passed to preview_tx/i);
    assert.ok(!JSON.stringify(direct).includes(seed));
    assert.ok(!JSON.stringify(direct).includes(privateKey));
  }
  const normal = await runMoneyTool({ action: 'preview_tx', to: ETH_ADDR, valueEth: '0.1', maxFeePerGasGwei: '20' });
  assert.match(normal, /Unsigned tx preview/);
});

test('round2 7: "Show my net worth" uses the same no-evidence lane as wealth', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-round2-worth-'));
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-round2-worth-state-'));
  try {
    const wealth = runBusinessMoneyLane(root, 'Show my wealth', { stateDir });
    const worth = runBusinessMoneyLane(root, 'Show my net worth', { stateDir });
    for (const [label, out] of [['wealth', wealth], ['net worth', worth]]) {
      assert.ok(out, `${label} must use the deterministic lane`);
      assert.deepEqual(out.files, []);
      assert.equal(out.verified, false);
      assert.equal(out.exactCents, false);
      assert.match(out.answer, /Not done yet: I have no evidence on file/);
    }
    assert.deepEqual(fs.readdirSync(root), [], 'no file written for a conversational net-worth ask');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});
