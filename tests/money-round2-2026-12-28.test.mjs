/**
 * Money audit round 2 regression tests (audit/money-round2-2026-12-28.md).
 * No real funds move; no network is used.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Exchange, isValidWithdrawTxHash } from '../lib/exchange/engine.mjs';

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
