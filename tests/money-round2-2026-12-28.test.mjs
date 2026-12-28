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

const BTC_ADDR = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
const SOL_ADDR = 'So11111111111111111111111111111111111111112';
const ETH_ADDR = '0xde0B295669a9FD93d5F28D9Ec85E40f4cb697BAe';

test('round2 1: BTC, SOL and EVM withdrawals settle with their real hash formats and refuse wrong formats', () => {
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
    ['BTC', BTC_ADDR, btcHash, 'a'.repeat(64) + 'extra'],
    ['SOL', SOL_ADDR, solHash, '0x' + 'c'.repeat(64)],
    ['ETH', ETH_ADDR, evmHash, 'b'.repeat(64)],
  ];
  for (const [coin, address, hash, badHash] of cases) {
    ex.deposit('j', coin, '1');
    const prep = ex.withdrawPrep('j', coin, '0.5', { address, chain: 'sepolia', maxFeePerGasGwei: '10' });
    assert.equal(prep.ok, true, `${coin}: ${prep.error}`);
    const proof = { verified: true, evidence: 'live', txHash: hash, coin, address, confirmations: 2, amount: '0.5' };
    const bad = ex.withdrawSettle('j', coin, '0.5', { txHash: badHash, landing: { ...proof, txHash: badHash } });
    assert.equal(bad.ok, false, `${coin} wrong hash format must fail`);
    assert.match(bad.error, /real broadcast hash/);
    assert.equal(ex.ledger.userBalances('j')[coin].locked, '0.5');
    const ok = ex.withdrawSettle('j', coin, '0.5', { txHash: hash, landing: proof });
    assert.equal(ok.ok, true, `${coin}: ${ok.error}`);
    assert.equal(ex.ledger.userBalances('j')[coin].locked, '0');
  }
});

test('round2 2: withdrawal settlement requires proof.coin and the locked destination address', () => {
  const ex = new Exchange({ mode: 'paper' });
  ex.deposit('j', 'BTC', '1');
  const prep = ex.withdrawPrep('j', 'BTC', '0.5', { address: BTC_ADDR });
  assert.equal(prep.ok, true, prep.error);
  assert.ok(prep.withdrawalId, 'prep returns the persisted withdrawal id');
  const hash = 'd'.repeat(64);
  const base = { verified: true, evidence: 'live', txHash: hash, confirmations: 2, amount: '0.5' };
  const wrongAddress = 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq';
  for (const [label, proof, pattern] of [
    ['missing coin', { ...base, address: BTC_ADDR }, /must name the coin/],
    ['wrong coin', { ...base, coin: 'ETH', address: BTC_ADDR }, /proof is for ETH, not BTC/],
    ['missing address', { ...base, coin: 'BTC' }, /must name the destination address/],
    ['wrong address', { ...base, coin: 'BTC', address: wrongAddress }, /does not match the locked destination/],
  ]) {
    const res = ex.withdrawSettle('j', 'BTC', '0.5', { txHash: hash, landing: proof });
    assert.equal(res.ok, false, `${label} must fail`);
    assert.match(res.error, pattern, res.error);
    assert.equal(ex.ledger.userBalances('j').BTC.locked, '0.5', `${label} moves nothing`);
  }
  const ok = ex.withdrawSettle('j', 'BTC', '0.5', { txHash: hash, landing: { ...base, coin: 'BTC', address: BTC_ADDR } });
  assert.equal(ok.ok, true, ok.error);
  assert.equal(ex.ledger.userBalances('j').BTC.locked, '0');
  // The destination and chain persist across a restart.
  const restored = Exchange.fromJSON(JSON.parse(JSON.stringify(ex.toJSON())));
  assert.equal(restored.withdrawals.get(prep.withdrawalId).address, BTC_ADDR);
  assert.equal(restored.withdrawals.get(prep.withdrawalId).status, 'settled');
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
