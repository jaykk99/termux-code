// Risk limits: per-order caps, daily volume caps, price-band guard
// against a live reference price, and a kill switch. Checked before
// any order/swap/onramp is accepted; a breach is a plain refusal with
// the limit named, never a silent clip.
import { parseUnits, formatUnits, pctChange } from './decimal.mjs';

export class RiskEngine {
  constructor({
    maxOrderQuote = '10000',       // CAD notional per order
    maxDailyQuote = '50000',       // CAD notional per user per day
    maxPriceBandPct = 20,          // limit price vs reference
    maxSwapImpactPct = 5,
    killSwitch = false,
  } = {}) {
    this.maxOrderQuote = parseUnits(maxOrderQuote);
    this.maxDailyQuote = parseUnits(maxDailyQuote);
    this.maxPriceBandPct = maxPriceBandPct;
    this.maxSwapImpactPct = maxSwapImpactPct;
    this.killSwitch = killSwitch;
    this.daily = new Map(); // `${user}:${yyyy-mm-dd}` -> units
  }

  setKillSwitch(on) { this.killSwitch = Boolean(on); return this.killSwitch; }

  #dayKey(user, at) { return `${user}:${String(at).slice(0, 10)}`; }
  dailyUsed(user, at = new Date().toISOString()) {
    return this.daily.get(this.#dayKey(user, at)) || 0n;
  }

  /** notionalQuote: decimal string/units. referencePrice/price optional units. */
  checkOrder({ user, notionalQuote, price = null, referencePrice = null, at = new Date().toISOString() }) {
    if (this.killSwitch) return { ok: false, error: 'kill switch is ON: trading halted by admin' };
    const notional = typeof notionalQuote === 'bigint' ? notionalQuote : parseUnits(notionalQuote);
    if (notional === null || notional <= 0n) return { ok: false, error: 'order notional must be positive' };
    if (notional > this.maxOrderQuote) {
      return { ok: false, error: `order notional ${formatUnits(notional)} over per-order cap ${formatUnits(this.maxOrderQuote)}` };
    }
    const used = this.dailyUsed(user, at);
    if (used + notional > this.maxDailyQuote) {
      return { ok: false, error: `daily cap: used ${formatUnits(used)} + ${formatUnits(notional)} over ${formatUnits(this.maxDailyQuote)}` };
    }
    if (price !== null && referencePrice) {
      const dev = Math.abs(pctChange(referencePrice, price) ?? 0);
      if (dev > this.maxPriceBandPct) {
        return { ok: false, error: `price band: limit ${formatUnits(price)} is ${dev.toFixed(2)}% from reference ${formatUnits(referencePrice)} (max ${this.maxPriceBandPct}%)` };
      }
    }
    return { ok: true };
  }

  recordFill(user, notionalQuote, at = new Date().toISOString()) {
    const notional = typeof notionalQuote === 'bigint' ? notionalQuote : parseUnits(notionalQuote);
    if (notional === null) return;
    const key = this.#dayKey(user, at);
    this.daily.set(key, (this.daily.get(key) || 0n) + notional);
  }

  checkSwap({ priceImpactPct }) {
    if (this.killSwitch) return { ok: false, error: 'kill switch is ON: trading halted by admin' };
    if (priceImpactPct !== null && priceImpactPct !== undefined && priceImpactPct > this.maxSwapImpactPct) {
      return { ok: false, error: `swap price impact ${priceImpactPct.toFixed(2)}% over cap ${this.maxSwapImpactPct}%: split it or deepen the pool` };
    }
    return { ok: true };
  }

  toJSON() {
    return {
      maxOrderQuote: formatUnits(this.maxOrderQuote),
      maxDailyQuote: formatUnits(this.maxDailyQuote),
      maxPriceBandPct: this.maxPriceBandPct,
      maxSwapImpactPct: this.maxSwapImpactPct,
      killSwitch: this.killSwitch,
      dailyUnits: Object.fromEntries([...this.daily].map(([k, v]) => [k, v.toString()])),
    };
  }

  static fromJSON(doc) {
    if (!doc || typeof doc !== 'object') throw new Error('corrupt exchange state: risk missing');
    const risk = new RiskEngine(doc);
    if (!doc.dailyUnits || typeof doc.dailyUnits !== 'object' || Array.isArray(doc.dailyUnits)) {
      throw new Error('corrupt exchange state: risk.dailyUnits must be an object');
    }
    for (const [key, raw] of Object.entries(doc.dailyUnits)) {
      if (typeof raw !== 'string' || !/^-?\d+$/.test(raw)) {
        throw new Error(`corrupt exchange state: risk daily ${key} is not raw units`);
      }
      risk.daily.set(key, BigInt(raw));
    }
    return risk;
  }

  snapshot() {
    return {
      killSwitch: this.killSwitch,
      maxOrderQuote: formatUnits(this.maxOrderQuote),
      maxDailyQuote: formatUnits(this.maxDailyQuote),
      maxPriceBandPct: this.maxPriceBandPct,
      maxSwapImpactPct: this.maxSwapImpactPct,
    };
  }
}
