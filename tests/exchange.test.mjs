import test from 'node:test';
import assert from 'node:assert/strict';
import { Ledger, acct } from '../lib/exchange/ledger.mjs';
import { OrderBook } from '../lib/exchange/orderbook.mjs';
import { AmmPool } from '../lib/exchange/amm.mjs';
import { EscrowBook } from '../lib/exchange/escrow.mjs';
import { RiskEngine } from '../lib/exchange/risk.mjs';
import { AuditLog } from '../lib/exchange/audit.mjs';
import { Exchange } from '../lib/exchange/engine.mjs';
import { parseUnits, formatUnits } from '../lib/exchange/decimal.mjs';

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

test('engine end to end paper: deposit, match+settle+fees, AMM swap, escrow, withdraw prep', () => {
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
  assert.equal(ex.withdrawSettle('j', 'ETH', '0.1', { txHash: '0xabc' }).ok, true);
  const dash = ex.dashboard('j');
  assert.equal(dash.ledger.ok, true);
  assert.equal(dash.audit.ok, true);
  // persistence round-trip: journal is truth
  const restored = Exchange.fromJSON(JSON.parse(JSON.stringify(ex.toJSON())));
  assert.equal(restored.ledger.userBalances('j').BTC.available, ex.ledger.userBalances('j').BTC.available);
});
