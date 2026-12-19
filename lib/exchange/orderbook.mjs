// Order book + matching engine: price-time priority, limit and
// market orders, partial fills, cancel, depth/spread snapshots,
// maker/taker fees in bps, self-trade prevention. Pure matching:
// balances live in the ledger, the engine facade locks funds before
// an order rests and settles fills after. Prices/quantities are
// BigInt 1e18 units; pair "BTC/CAD" = base BTC quoted in CAD.
import { parseUnits, formatUnits, mulUnits, divUnits, bpsOf, minUnits } from './decimal.mjs';

let orderSeq = 0;
let tradeSeq = 0;

export function parsePair(pair) {
  const m = /^([A-Z0-9]{2,10})\/([A-Z0-9]{2,10})$/.exec(String(pair || '').toUpperCase());
  return m ? { pair: `${m[1]}/${m[2]}`, base: m[1], quote: m[2] } : null;
}

export class OrderBook {
  constructor(pair) {
    const p = parsePair(pair);
    if (!p) throw new Error(`bad pair ${pair} (want BASE/QUOTE, e.g. BTC/CAD)`);
    Object.assign(this, p);
    this.bids = []; // resting buys, best first
    this.asks = []; // resting sells, best first
    this.orders = new Map(); // id -> order (all states)
    this.trades = [];
    this.lastPrice = null; // units
  }

  #sortBook(side) {
    const book = side === 'buy' ? this.bids : this.asks;
    book.sort((a, b) => {
      if (a.price !== b.price) return side === 'buy' ? (a.price > b.price ? -1 : 1) : (a.price < b.price ? -1 : 1);
      return a.seq - b.seq; // time priority
    });
  }

  bestBid() { return this.bids[0]?.price ?? null; }
  bestAsk() { return this.asks[0]?.price ?? null; }
  spread() {
    const b = this.bestBid(), a = this.bestAsk();
    return b !== null && a !== null ? a - b : null;
  }
  mid() {
    const b = this.bestBid(), a = this.bestAsk();
    return b !== null && a !== null ? (a + b) / 2n : (this.lastPrice ?? null);
  }

  depth(levels = 10) {
    const agg = (book) => {
      const rows = [];
      for (const o of book) {
        const remaining = o.qty - o.filled;
        const last = rows[rows.length - 1];
        if (last && last.priceUnits === o.price) last.qtyUnits += remaining;
        else rows.push({ priceUnits: o.price, qtyUnits: remaining });
        if (rows.length >= levels && rows[rows.length - 1].priceUnits !== o.price) break;
      }
      return rows.slice(0, levels).map((r) => ({ price: formatUnits(r.priceUnits), qty: formatUnits(r.qtyUnits) }));
    };
    return {
      pair: this.pair,
      bids: agg(this.bids), asks: agg(this.asks),
      bestBid: this.bestBid() !== null ? formatUnits(this.bestBid()) : null,
      bestAsk: this.bestAsk() !== null ? formatUnits(this.bestAsk()) : null,
      spread: this.spread() !== null ? formatUnits(this.spread()) : null,
      lastPrice: this.lastPrice !== null ? formatUnits(this.lastPrice) : null,
    };
  }

  /**
   * Place an order and match immediately against the opposite side.
   * {user, side:'buy'|'sell', type:'limit'|'market', qty, price?,
   *  quoteBudget? (market buy by quote spend), tif:'GTC'|'IOC'|'FOK'}
   * Returns {order, trades}. FOK that cannot fully fill is rejected
   * before any trade. Self-trades are skipped (own resting order is
   * passed over, never matched).
   */
  place(input, { at = new Date().toISOString() } = {}) {
    const side = String(input.side || '').toLowerCase();
    const type = String(input.type || 'limit').toLowerCase();
    if (!['buy', 'sell'].includes(side)) throw new Error('side must be buy or sell');
    if (!['limit', 'market'].includes(type)) throw new Error('type must be limit or market');
    if (!input.user) throw new Error('order needs a user');
    let qty = input.qty != null ? parseUnits(input.qty) : null;
    const price = type === 'limit' ? parseUnits(input.price) : null;
    if (type === 'limit' && (price === null || price <= 0n)) throw new Error('limit order needs a positive price');
    const quoteBudget = input.quoteBudget != null ? parseUnits(input.quoteBudget) : null;
    if (qty === null && !(side === 'buy' && type === 'market' && quoteBudget > 0n)) {
      throw new Error('order needs qty (or quoteBudget for a market buy)');
    }
    if (qty !== null && qty <= 0n) throw new Error('qty must be positive');
    const tif = String(input.tif || 'GTC').toUpperCase();
    if (!['GTC', 'IOC', 'FOK'].includes(tif)) throw new Error('tif must be GTC, IOC or FOK');

    const opposite = side === 'buy' ? this.asks : this.bids;
    const crosses = (resting) => type === 'market'
      || (side === 'buy' ? price >= resting.price : price <= resting.price);

    if (tif === 'FOK') {
      let available = 0n;
      for (const o of opposite) {
        if (!crosses(o)) break;
        if (o.user === input.user) continue;
        available += o.qty - o.filled;
      }
      if (qty === null || available < qty) {
        return { order: null, trades: [], rejected: `FOK cannot fully fill: ${formatUnits(available)} available, ${qty ? formatUnits(qty) : '?'} wanted` };
      }
    }

    const order = {
      id: `ord-${++orderSeq}`, seq: orderSeq, pair: this.pair, user: String(input.user),
      side, type, tif, price, qty: qty ?? 0n, filled: 0n, quoteSpent: 0n,
      status: 'open', at, clientId: input.clientId || null,
    };
    this.orders.set(order.id, order);
    const trades = [];
    let budgetLeft = quoteBudget;

    for (let i = 0; i < opposite.length;) {
      const resting = opposite[i];
      if (!crosses(resting)) break;
      if (resting.user === order.user) { i += 1; continue; } // self-trade prevention
      const restingLeft = resting.qty - resting.filled;
      let fillQty;
      if (qty === null) { // market buy by budget
        const affordable = divUnits(budgetLeft, resting.price);
        if (affordable === null || affordable <= 0n) break;
        fillQty = minUnits(restingLeft, affordable);
      } else {
        fillQty = minUnits(restingLeft, qty - order.filled);
      }
      if (fillQty <= 0n) break;
      const quoteAmount = mulUnits(fillQty, resting.price);
      const trade = {
        id: `trd-${++tradeSeq}`, pair: this.pair, at,
        price: resting.price, qty: fillQty, quoteAmount,
        makerOrderId: resting.id, takerOrderId: order.id,
        makerUser: resting.user, takerUser: order.user,
        takerSide: side,
      };
      trades.push(trade);
      this.trades.push(trade);
      this.lastPrice = resting.price;
      resting.filled += fillQty;
      order.filled += fillQty;
      order.quoteSpent += quoteAmount;
      if (budgetLeft !== null) budgetLeft -= quoteAmount;
      if (resting.filled >= resting.qty) {
        resting.status = 'filled';
        opposite.splice(i, 1);
      } else {
        resting.status = 'partial';
        i += 1;
      }
      if (qty !== null && order.filled >= qty) break;
      if (qty === null && budgetLeft <= 0n) break;
    }

    if (qty === null) order.qty = order.filled; // budget market buy: qty is what filled
    if (qty !== null && order.filled >= qty) order.status = 'filled';
    else if (type === 'market' || tif === 'IOC') order.status = order.filled > 0n ? 'partial-cancelled' : 'cancelled';
    else {
      order.status = order.filled > 0n ? 'partial' : 'open';
      (side === 'buy' ? this.bids : this.asks).push(order), this.#sortBook(side);
    }
    return { order: serializeOrder(order), trades: trades.map(serializeTrade) };
  }

  cancel(orderId, user) {
    const order = this.orders.get(orderId);
    if (!order) return { ok: false, error: 'no such order' };
    if (user && order.user !== user) return { ok: false, error: 'not your order' };
    if (!['open', 'partial'].includes(order.status)) return { ok: false, error: `order is ${order.status}` };
    const book = order.side === 'buy' ? this.bids : this.asks;
    const idx = book.indexOf(order);
    if (idx >= 0) book.splice(idx, 1);
    order.status = 'cancelled';
    return { ok: true, order: serializeOrder(order), unfilledQty: formatUnits(order.qty - order.filled) };
  }

  openOrders(user = null) {
    return [...this.orders.values()]
      .filter((o) => ['open', 'partial'].includes(o.status) && (!user || o.user === user))
      .map(serializeOrder);
  }

  /** Full persistence snapshot: raw 1e18 units as strings (exact,
   *  no 8-decimal display truncation), resting + historical orders,
   *  trades, last price and sequence counters. */
  toJSON() {
    const rawOrder = (o) => ({
      id: o.id, seq: o.seq, pair: o.pair, user: o.user, side: o.side,
      type: o.type, tif: o.tif,
      priceUnits: o.price === null ? null : o.price.toString(),
      qtyUnits: o.qty.toString(), filledUnits: o.filled.toString(),
      quoteSpentUnits: o.quoteSpent.toString(),
      status: o.status, at: o.at, clientId: o.clientId || null,
    });
    return {
      pair: this.pair,
      orders: [...this.orders.values()].sort((a, b) => a.seq - b.seq).map(rawOrder),
      trades: this.trades.map((t) => ({
        id: t.id, pair: t.pair, at: t.at,
        priceUnits: t.price.toString(), qtyUnits: t.qty.toString(),
        quoteAmountUnits: t.quoteAmount.toString(),
        makerOrderId: t.makerOrderId, takerOrderId: t.takerOrderId,
        makerUser: t.makerUser, takerUser: t.takerUser, takerSide: t.takerSide,
      })),
      lastPriceUnits: this.lastPrice === null ? null : this.lastPrice.toString(),
      // Per-book maxima (all orders/trades are retained, so these are
      // exact); restore bumps the module counters past them so new
      // ids never collide with restored ones after a restart.
      orderSeq: Math.max(0, ...[...this.orders.values()].map((o) => o.seq)),
      tradeSeq: Math.max(0, ...this.trades.map((t) => Number(String(t.id).replace(/^trd-/, '')) || 0)),
    };
  }

  static fromJSON(doc) {
    const bad = (why) => { throw new Error(`corrupt exchange state: orderbook ${doc?.pair || '?'} ${why}`); };
    if (!doc || typeof doc !== 'object' || !parsePair(doc.pair)) bad('missing/bad pair');
    if (!Array.isArray(doc.orders) || !Array.isArray(doc.trades)) bad('orders/trades must be arrays');
    const units = (v, field) => {
      if (typeof v !== 'string' || !/^-?\d+$/.test(v)) bad(`field ${field} is not raw units`);
      return BigInt(v);
    };
    const book = new OrderBook(doc.pair);
    for (const raw of doc.orders) {
      if (!raw?.id || !raw.user || !['buy', 'sell'].includes(raw.side)) bad(`bad order ${raw?.id || '?'}`);
      if (book.orders.has(raw.id)) bad(`duplicate order id ${raw.id}`);
      const order = {
        id: String(raw.id), seq: Number(raw.seq), pair: book.pair, user: String(raw.user),
        side: raw.side, type: raw.type || 'limit', tif: raw.tif || 'GTC',
        price: raw.priceUnits === null ? null : units(raw.priceUnits, 'priceUnits'),
        qty: units(raw.qtyUnits, 'qtyUnits'), filled: units(raw.filledUnits, 'filledUnits'),
        quoteSpent: units(raw.quoteSpentUnits, 'quoteSpentUnits'),
        status: String(raw.status || ''), at: raw.at || null, clientId: raw.clientId || null,
      };
      if (!Number.isInteger(order.seq) || order.seq <= 0) bad(`order ${order.id} bad seq`);
      if (order.qty < 0n || order.filled < 0n || order.filled > order.qty) bad(`order ${order.id} filled>qty`);
      if (['open', 'partial'].includes(order.status)) {
        if (order.price === null || order.price <= 0n) bad(`resting order ${order.id} has no price`);
        if (order.qty - order.filled <= 0n) bad(`resting order ${order.id} has no remaining qty`);
        (order.side === 'buy' ? book.bids : book.asks).push(order);
      }
      book.orders.set(order.id, order);
      if (order.seq > orderSeq) orderSeq = order.seq;
    }
    book.#sortBook('buy'); book.#sortBook('sell');
    for (const raw of doc.trades) {
      const trade = {
        id: String(raw.id), pair: book.pair, at: raw.at || null,
        price: units(raw.priceUnits, 'trade.priceUnits'),
        qty: units(raw.qtyUnits, 'trade.qtyUnits'),
        quoteAmount: units(raw.quoteAmountUnits, 'trade.quoteAmountUnits'),
        makerOrderId: raw.makerOrderId, takerOrderId: raw.takerOrderId,
        makerUser: raw.makerUser, takerUser: raw.takerUser, takerSide: raw.takerSide,
      };
      book.trades.push(trade);
      const n = Number(String(raw.id).replace(/^trd-/, ''));
      if (Number.isInteger(n) && n > tradeSeq) tradeSeq = n;
    }
    book.lastPrice = doc.lastPriceUnits === null || doc.lastPriceUnits === undefined
      ? null : units(doc.lastPriceUnits, 'lastPriceUnits');
    if (Number.isInteger(doc.orderSeq) && doc.orderSeq > orderSeq) orderSeq = doc.orderSeq;
    if (Number.isInteger(doc.tradeSeq) && doc.tradeSeq > tradeSeq) tradeSeq = doc.tradeSeq;
    return book;
  }

  /** VWAP of the last n trades, or null. */
  vwap(n = 20) {
    const rows = this.trades.slice(-n);
    if (!rows.length) return null;
    let quote = 0n, qty = 0n;
    for (const t of rows) { quote += t.quoteAmount; qty += t.qty; }
    const v = divUnits(quote, qty);
    return v === null ? null : formatUnits(v);
  }
}

export function serializeOrder(o) {
  if (!o) return null;
  return {
    id: o.id, seq: o.seq, pair: o.pair, user: o.user, side: o.side, type: o.type, tif: o.tif,
    price: o.price !== null && o.price !== undefined ? formatUnits(o.price) : null,
    qty: formatUnits(o.qty), filled: formatUnits(o.filled),
    remaining: formatUnits(o.qty - o.filled),
    quoteSpent: formatUnits(o.quoteSpent), status: o.status, at: o.at,
    clientId: o.clientId || null,
  };
}
export function serializeTrade(t) {
  return {
    id: t.id, pair: t.pair, at: t.at, price: formatUnits(t.price),
    qty: formatUnits(t.qty), quoteAmount: formatUnits(t.quoteAmount),
    makerOrderId: t.makerOrderId, takerOrderId: t.takerOrderId,
    makerUser: t.makerUser, takerUser: t.takerUser, takerSide: t.takerSide,
  };
}

/** Fee for a fill: maker/taker bps on the quote amount. */
export function tradeFees(trade, { makerBps = 10, takerBps = 20 } = {}) {
  const quote = typeof trade.quoteAmount === 'bigint' ? trade.quoteAmount : parseUnits(trade.quoteAmount);
  return {
    makerFee: formatUnits(bpsOf(quote, makerBps)),
    takerFee: formatUnits(bpsOf(quote, takerBps)),
    makerFeeUnits: bpsOf(quote, makerBps),
    takerFeeUnits: bpsOf(quote, takerBps),
  };
}
