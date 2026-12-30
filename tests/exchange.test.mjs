import test from 'node:test';
import assert from 'node:assert/strict';
import { Ledger, acct } from '../lib/exchange/ledger.mjs';
import { OrderBook } from '../lib/exchange/orderbook.mjs';
import { AmmPool } from '../lib/exchange/amm.mjs';
import { EscrowBook } from '../lib/exchange/escrow.mjs';
import { RiskEngine } from '../lib/exchange/risk.mjs';
import { AuditLog } from '../lib/exchange/audit.mjs';
import { Exchange } from '../lib/exchange/engine.mjs';
import { mainnetOwnerToken } from '../lib/money.mjs';
import { parseUnits, formatUnits } from '../lib/exchange/decimal.mjs';
import { verifyWithdrawalProof } from '../lib/real-tx.mjs';

test('ledger double-entry: balanced only, no protected negatives, derived balances', () => {
  const l = new Ledger();
  l.transfer('dep', acct.external('CAD'), acct.available('j', 'CAD'), 'CAD', '100');
  assert.equal(l.balanceStr(acct.available('j', 'CAD')), '100');
  assert.throws(() => l.post('bad', [
    { account: acct.available('j', 'CAD'), asset: 'CAD', delta: '-10' },
    { account: acct.fees('CAD'), asset: 'CAD', delta: '9' },
  ]), /unbalanced/);
  assert.throws(() => l.transfer('over', acct.available('j', 'CAD'), acct.fees('CAD'), 'CAD', '101'), /insufficient/);
  assert.equal(l.verify().ok, true);
  const restored = Ledger.fromJSON(JSON.parse(JSON.stringify(l.toJSON())));
  assert.equal(restored.balanceStr(acct.available('j', 'CAD')), '100');
});

test('orderbook price-time priority, partial fills, IOC/FOK, self-trade skip, cancel', () => {
  const book = new OrderBook('BTC/CAD');
  book.place({ user: 'a', side: 'sell', type: 'limit', qty: '0.10', price: '66000' });
  book.place({ user: 'b', side: 'sell', type: 'limit', qty: '0.10', price: '65000' });
  book.place({ user: 'b', side: 'sell', type: 'limit', qty: '0.10', price: '65000' });
  const buy = book.place({ user: 'j', side: 'buy', type: 'limit', qty: '0.15', price: '66000' });
  assert.equal(buy.trades.length, 2);
  assert.equal(buy.trades[0].price, '65000'); // best price first
  assert.equal(buy.order.status, 'filled');
  assert.equal(book.depth().asks[0].price, '65000');
  const fok = book.place({ user: 'j', side: 'buy', type: 'limit', qty: '5', price: '66000', tif: 'FOK' });
  assert.match(fok.rejected, /FOK/);
  const ioc = book.place({ user: 'j', side: 'buy', type: 'limit', qty: '5', price: '66000', tif: 'IOC' });
  assert.equal(ioc.order.status, 'partial-cancelled');
  // self-trade: own ask is skipped, no trade with self
  const book2 = new OrderBook('ETH/CAD');
  book2.place({ user: 'j', side: 'sell', type: 'limit', qty: '1', price: '2200' });
  const self = book2.place({ user: 'j', side: 'buy', type: 'market', quoteBudget: '2200' });
  assert.equal(self.trades.length, 0);
  const resting = book2.place({ user: 'j', side: 'buy', type: 'limit', qty: '1', price: '2000' });
  assert.equal(book2.cancel(resting.order.id, 'j').ok, true);
  assert.equal(book2.openOrders('j').length, 1); // the ask remains
});

test('AMM quote/swap exact, impact, slippage guard, liquidity shares', () => {
  const pool = new AmmPool('ETH/CAD', { feeBps: 30 });
  pool.addLiquidity('j', '5', '11000');
  assert.equal(pool.snapshot().spotPrice, '2200');
  const q = pool.quoteSwap('buy', '100');
  assert.equal(q.ok, true);
  assert.ok(Number(q.amountOut) > 0.044 && Number(q.amountOut) < 0.0455, q.amountOut);
  assert.ok(q.priceImpactPct < 2);
  const guarded = pool.swap('j', 'buy', '100', { minOut: '1' });
  assert.equal(guarded.ok, false);
  assert.match(guarded.error, /slippage/);
  const out = pool.swap('j', 'buy', '100');
  assert.equal(out.ok, true);
  assert.equal(out.amountOut, q.amountOut);
  const removed = pool.removeLiquidity('j', formatUnits(pool.shares.get('j') / 2n));
  assert.ok(Number(removed.baseOut) > 2 && Number(removed.quoteOut) > 2000);
});

test('escrow lifecycle, dispute resolve, timeout refund', () => {
  const book = new EscrowBook();
  const e = book.create({ seller: 's', buyer: 'b', asset: 'BTC', amount: '0.01', fiatAmount: '660', rail: 'card' });
  assert.throws(() => book.markPaid(e.id, 'b'), /cannot mark paid/);
  book.markFunded(e.id, 's');
  book.markPaid(e.id, 'b', { reference: 'ref-1' });
  assert.equal(book.release(e.id, 's').state, 'released');
  const e2 = book.create({ seller: 's', buyer: 'b', asset: 'ETH', amount: '1', fiatAmount: '2200', timeoutMinutes: 1 });
  book.markFunded(e2.id, 's');
  const expired = book.expireSweep(new Date(Date.now() + 3600_000).toISOString());
  assert.equal(expired[0].state, 'refunded');
  const e3 = book.create({ seller: 's', buyer: 'b', asset: 'SOL', amount: '2', fiatAmount: '170' });
  book.markFunded(e3.id, 's');
  book.dispute(e3.id, 'b', { reason: 'not received' });
  assert.equal(book.resolve(e3.id, 'seller').state, 'refunded');
});

test('risk caps, price band, kill switch; audit hash chain tamper-evident', () => {
  const risk = new RiskEngine({ maxOrderQuote: '1000', maxDailyQuote: '1500', maxPriceBandPct: 10 });
  assert.equal(risk.checkOrder({ user: 'j', notionalQuote: '1001' }).ok, false);
  assert.equal(risk.checkOrder({ user: 'j', notionalQuote: '100', price: parseUnits('130'), referencePrice: parseUnits('100') }).ok, false);
  risk.recordFill('j', '1400');
  assert.equal(risk.checkOrder({ user: 'j', notionalQuote: '200' }).ok, false);
  risk.setKillSwitch(true);
  assert.match(risk.checkOrder({ user: 'j', notionalQuote: '1' }).error, /kill switch/);
  const audit = new AuditLog();
  audit.append('deposit', { user: 'j', amount: '100', card: '4242' });
  audit.append('trade', { id: 'trd-1' });
  assert.equal(audit.entries[0].detail.card, '[redacted]');
  assert.equal(audit.verify().ok, true);
  audit.entries[0].detail.amount = '999999';
  assert.equal(audit.verify().ok, false);
});

test('engine end to end paper: deposit, match+settle+fees, AMM swap, escrow, withdraw prep', async () => {
  const ex = new Exchange({ mode: 'paper' });
  ex.deposit('j', 'CAD', '10000');
  ex.deposit('maker', 'BTC', '1');
  ex.deposit('j', 'ETH', '10');
  const ask = ex.placeOrder('maker', 'BTC/CAD', { side: 'sell', type: 'limit', qty: '0.05', price: '66000' });
  assert.equal(ask.ok, true);
  assert.equal(ex.ledger.userBalances('maker').BTC.locked, '0.05');
  const buy = ex.placeOrder('j', 'BTC/CAD', { side: 'buy', type: 'market', quoteBudget: '100' });
  assert.equal(buy.ok, true);
  assert.equal(buy.trades.length, 1);
  assert.ok(Number(buy.balances.BTC.available) > 0.0015);
  assert.ok(Number(buy.balances.CAD.available) < 9900.01 && Number(buy.balances.CAD.available) > 9899);
  assert.ok(Number(ex.ledger.balanceStr(acct.fees('CAD'))) > 0);
  assert.equal(ex.ledger.verify().ok, true);
  assert.equal(ex.audit.verify().ok, true);
  // insufficient funds refused, nothing locked
  const broke = ex.placeOrder('j', 'BTC/CAD', { side: 'buy', type: 'limit', qty: '10', price: '66000' });
  assert.equal(broke.ok, false);
  // AMM leg
  assert.equal(ex.addLiquidity('j', 'ETH/CAD', '5', '5000').ok, true);
  const swap = ex.swap('j', 'ETH/CAD', 'buy', '100');
  assert.equal(swap.ok, true);
  assert.ok(Number(swap.balances.ETH.available) > 5.04);
  // escrow leg with fee
  ex.deposit('seller', 'SOL', '10');
  const esc = ex.escrowCreate({ seller: 'seller', buyer: 'j', asset: 'SOL', amount: '1', fiatAmount: '85', rail: 'card' });
  assert.equal(esc.ok, true);
  ex.escrowPaid(esc.escrow.id, 'j');
  const released = ex.escrowRelease(esc.escrow.id, 'seller');
  assert.equal(released.balances.SOL.available, '0.995'); // 50bps fee
  // withdraw prep locks + unsigned preview, settle needs tx hash
  const prep = ex.withdrawPrep('j', 'ETH', '0.1', { address: '0xde0B295669a9FD93d5F28D9Ec85E40f4cb697BAe', chain: 'sepolia', maxFeePerGasGwei: '10' });
  assert.equal(prep.ok, true);
  assert.equal(prep.unsignedPreview.ok, true);
  assert.equal(prep.unsignedPreview.network, 'testnet');
  assert.equal(ex.withdrawSettle('j', 'ETH', '0.1', {}).ok, false);
  assert.equal(ex.withdrawSettle('j', 'ETH', '0.1', { txHash: '0xabc' }).ok, false);
  const realHash = '0x' + 'a'.repeat(64);
  assert.equal(ex.withdrawSettle('j', 'ETH', '0.1', { txHash: realHash }).ok, false, 'hash alone is not verified proof');
  const fakeProof = { verified: true, evidence: 'live', txHash: realHash, coin: 'ETH', address: '0xde0B295669a9FD93d5F28D9Ec85E40f4cb697BAe', confirmations: 2, amount: '0.1' };
  assert.equal(ex.withdrawSettle('j', 'ETH', '0.1', { txHash: realHash, landing: fakeProof }).ok, false, 'a caller-supplied proof object is refused');
  const rpcFetch = async (_url, opts) => {
    const body = JSON.parse(opts.body);
    const result = body.method === 'eth_getTransactionReceipt'
      ? { transactionHash: realHash, status: '0x1', blockNumber: '0x10' }
      : body.method === 'eth_getTransactionByHash'
        ? { hash: realHash, to: '0xde0B295669a9FD93d5F28D9Ec85E40f4cb697BAe', value: '0x' + (10n ** 17n).toString(16) }
        : null;
    return { ok: true, json: async () => ({ jsonrpc: '2.0', id: body.id, result }) };
  };
  const proof = await verifyWithdrawalProof({ coin: 'ETH', txHash: realHash, address: '0xde0B295669a9FD93d5F28D9Ec85E40f4cb697BAe', amount: '0.1', rpcUrl: 'http://127.0.0.1:8545', fetchImpl: rpcFetch });
  assert.equal(proof.verified, true, proof.error);
  assert.equal(ex.withdrawSettle('j', 'ETH', '0.1', { txHash: realHash, landing: proof }).ok, true);
  // Mainnet withdrawal requires the owner action token bound to chain/to/amount.
  ex.deposit('j', 'ETH', '1');
  const mainnetRefused = ex.withdrawPrep('j', 'ETH', '0.1', { address: '0xde0B295669a9FD93d5F28D9Ec85E40f4cb697BAe', chain: 'ethereum', maxFeePerGasGwei: '10' });
  assert.equal(mainnetRefused.ok, false);
  assert.match(mainnetRefused.error, /owner action token/);
  const token = mainnetOwnerToken({ chain: 'ethereum', to: '0xde0B295669a9FD93d5F28D9Ec85E40f4cb697BAe', amount: '0.1' });
  const mainnetOk = ex.withdrawPrep('j', 'ETH', '0.1', { address: '0xde0B295669a9FD93d5F28D9Ec85E40f4cb697BAe', chain: 'ethereum', maxFeePerGasGwei: '10', gasSource: 'https://gas.example/api', gasCheckedAt: '2026-12-19T12:00:00Z', ownerConfirmation: token });
  assert.equal(mainnetOk.ok, true, mainnetOk.error);
  assert.equal(mainnetOk.unsignedPreview.network, 'MAINNET');
  const dash = ex.dashboard('j');
  assert.equal(dash.ledger.ok, true);
  assert.equal(dash.audit.ok, true);
  // persistence round-trip: journal is truth
  const restored = Exchange.fromJSON(JSON.parse(JSON.stringify(ex.toJSON())));
  assert.equal(restored.ledger.userBalances('j').BTC.available, ex.ledger.userBalances('j').BTC.available);
});

import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { exchangeStateChecksum, EXCHANGE_STATE_VERSION } from '../lib/exchange/engine.mjs';

test('restart recovery: resting orders + pool + escrow persist, matching still works', async () => {
  const ex = new Exchange({ mode: 'paper' });
  ex.deposit('j', 'CAD', '10000');
  ex.deposit('maker', 'BTC', '1');
  ex.deposit('j', 'ETH', '10');
  ex.deposit('seller', 'SOL', '10');
  const ask = ex.placeOrder('maker', 'BTC/CAD', { side: 'sell', type: 'limit', qty: '0.05', price: '66000' });
  const bid = ex.placeOrder('j', 'BTC/CAD', { side: 'buy', type: 'limit', qty: '0.01', price: '65000' });
  assert.equal(ask.order.status, 'open');
  assert.equal(bid.order.status, 'open');
  assert.equal(ex.addLiquidity('j', 'ETH/CAD', '5', '5000').ok, true);
  assert.equal(ex.swap('j', 'ETH/CAD', 'buy', '100').ok, true);
  const esc = ex.escrowCreate({ seller: 'seller', buyer: 'j', asset: 'SOL', amount: '1', fiatAmount: '85', rail: 'card' });
  ex.escrowPaid(esc.escrow.id, 'j');
  assert.equal(ex.reconcile().ok, true);

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'exchange-state-'));
  const file = path.join(dir, 'state.json');
  await ex.saveToFile(file);
  // Atomic save leaves no tmp file behind.
  assert.deepEqual(await fs.readdir(dir), ['state.json']);

  const restored = await Exchange.loadFromFile(file);
  assert.equal(restored.recoveredFrom, `v${EXCHANGE_STATE_VERSION}`);
  // State identical: full document round-trips byte-for-byte.
  assert.equal(JSON.stringify(restored.toJSON()), JSON.stringify(ex.toJSON()));
  assert.deepEqual(restored.book('BTC/CAD').depth(), ex.book('BTC/CAD').depth());
  assert.deepEqual(restored.book('BTC/CAD').openOrders(), ex.book('BTC/CAD').openOrders());
  assert.deepEqual(restored.pool('ETH/CAD').snapshot(), ex.pool('ETH/CAD').snapshot());
  assert.deepEqual(restored.escrows.list(), ex.escrows.list());
  assert.deepEqual(restored.ledger.userBalances('j'), ex.ledger.userBalances('j'));
  assert.equal(restored.ledger.verify().ok, true);
  assert.deepEqual(Object.values(restored.ledger.verify().assetSums), ['0', '0', '0', '0']);
  assert.equal(restored.reconcile().ok, true);

  // Matching still works against the restored resting ask, and new
  // order ids do not collide with restored ones.
  const buy = restored.placeOrder('j', 'BTC/CAD', { side: 'buy', type: 'market', quoteBudget: '100' });
  assert.equal(buy.ok, true);
  assert.equal(buy.trades.length, 1);
  assert.equal(buy.trades[0].makerOrderId, ask.order.id);
  assert.ok(![ask.order.id, bid.order.id].includes(buy.order.id));
  assert.ok(buy.order.seq > bid.order.seq);
  // Cancel of a restored resting order unlocks exactly.
  const lockedBefore = restored.ledger.userBalances('j').CAD.locked;
  assert.equal(restored.cancelOrder('j', 'BTC/CAD', bid.order.id).ok, true);
  assert.ok(Number(restored.ledger.userBalances('j').CAD.locked) < Number(lockedBefore));
  // Escrow still settles after restart.
  assert.equal(restored.escrowRelease(esc.escrow.id, 'seller').ok, true);
  assert.equal(restored.ledger.verify().ok, true);
  assert.equal(restored.reconcile().ok, true);
});

test('corrupt state is an honest error, never a silent zero', async () => {
  const ex = new Exchange({ mode: 'paper' });
  ex.deposit('j', 'CAD', '1000');
  ex.deposit('j', 'ETH', '10');
  ex.addLiquidity('j', 'ETH/CAD', '5', '500');
  const doc = JSON.parse(JSON.stringify(ex.toJSON()));

  // Tampered reserve: checksum catches it.
  const tampered = JSON.parse(JSON.stringify(doc));
  tampered.pools['ETH/CAD'].reserveQuoteUnits = '1';
  assert.throws(() => Exchange.fromJSON(tampered), /checksum mismatch/);

  // Reserve edited with a recomputed checksum: journal reconciliation
  // still catches it (journal is truth).
  const forged = JSON.parse(JSON.stringify(doc));
  forged.pools['ETH/CAD'].reserveQuoteUnits = (BigInt(forged.pools['ETH/CAD'].reserveQuoteUnits) + 10n ** 18n).toString();
  forged.checksum = exchangeStateChecksum(forged);
  assert.throws(() => Exchange.fromJSON(forged), /reconciliation failed.*reserveQuote/);

  // Unsupported version and non-object documents refuse.
  assert.throws(() => Exchange.fromJSON({ ...doc, version: 99 }), /unsupported version 99/);
  assert.throws(() => Exchange.fromJSON(null), /not an object/);
  assert.throws(() => Exchange.fromJSON('junk'), /not an object/);

  // Truncated / missing files are distinct honest errors.
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'exchange-corrupt-'));
  const file = path.join(dir, 'state.json');
  await fs.writeFile(file, JSON.stringify(doc).slice(0, 40));
  await assert.rejects(() => Exchange.loadFromFile(file), /not valid JSON/);
  await assert.rejects(() => Exchange.loadFromFile(path.join(dir, 'nope.json')), /not found/);

  // Legacy v1 journal-only documents still restore balances and say so.
  const legacy = { mode: 'paper', ledger: doc.ledger, audit: doc.audit, receipts: [] };
  const restored = Exchange.fromJSON(JSON.parse(JSON.stringify(legacy)));
  assert.equal(restored.recoveredFrom, 'v1-journal-only');
  assert.equal(restored.ledger.userBalances('j').CAD.available, ex.ledger.userBalances('j').CAD.available);
  assert.equal(restored.book('BTC/CAD').openOrders().length, 0);
});

test('exchange paper enforcement: mainnet mode refused at construction', async () => {
  const { Exchange } = await import('../lib/exchange/engine.mjs');
  assert.throws(() => new Exchange({ mode: 'mainnet' }), /paper\/testnet only/);
  assert.throws(() => new Exchange({ mode: 'live' }), /paper\/testnet only/);
  assert.equal(new Exchange({}).mode, 'paper');
  assert.equal(new Exchange({ mode: 'testnet' }).mode, 'testnet');
});
