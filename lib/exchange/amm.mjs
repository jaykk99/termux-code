// AMM swap pricing: constant-product pool (x*y=k) with a fee in bps,
// exact BigInt math, price impact and slippage guard, liquidity
// add/remove with share accounting. This is the swap leg after an
// onramp and the paper/testnet swap proof; mainnet swaps are unsigned
// previews for the owner's wallet, never signed here.
import { parseUnits, formatUnits, mulUnits, divUnits, bpsOf } from './decimal.mjs';
import { parsePair } from './orderbook.mjs';

export class AmmPool {
  constructor(pair, { feeBps = 30 } = {}) {
    const p = parsePair(pair);
    if (!p) throw new Error(`bad pair ${pair}`);
    Object.assign(this, p);
    this.feeBps = feeBps;
    this.reserveBase = 0n;
    this.reserveQuote = 0n;
    this.totalShares = 0n;
    this.shares = new Map(); // provider -> units
    this.swaps = [];
  }

  spotPrice() { // quote per base
    if (this.reserveBase === 0n) return null;
    return divUnits(this.reserveQuote, this.reserveBase);
  }
  snapshot() {
    const spot = this.spotPrice();
    return {
      pair: this.pair, feeBps: this.feeBps,
      reserveBase: formatUnits(this.reserveBase), reserveQuote: formatUnits(this.reserveQuote),
      spotPrice: spot !== null ? formatUnits(spot) : null,
      totalShares: formatUnits(this.totalShares), swaps: this.swaps.length,
    };
  }

  /** Add liquidity. First deposit sets the price; later deposits must
   *  roughly match the ratio (the smaller side prices the shares). */
  addLiquidity(provider, baseAmount, quoteAmount) {
    const base = parseUnits(baseAmount), quote = parseUnits(quoteAmount);
    if (!(base > 0n) || !(quote > 0n)) throw new Error('liquidity amounts must be positive');
    let minted;
    if (this.totalShares === 0n) {
      // geometric mean, integer sqrt on units^2 / UNIT
      minted = isqrt((base * quote) / (10n ** 18n));
    } else {
      const byBase = divUnits(mulUnits(base, this.totalShares), this.reserveBase);
      const byQuote = divUnits(mulUnits(quote, this.totalShares), this.reserveQuote);
      minted = byBase < byQuote ? byBase : byQuote;
    }
    if (minted <= 0n) throw new Error('liquidity too small to mint shares');
    this.reserveBase += base;
    this.reserveQuote += quote;
    this.totalShares += minted;
    this.shares.set(provider, (this.shares.get(provider) || 0n) + minted);
    return { provider, sharesMinted: formatUnits(minted), pool: this.snapshot() };
  }

  removeLiquidity(provider, shareAmount) {
    const shares = parseUnits(shareAmount);
    const owned = this.shares.get(provider) || 0n;
    if (!(shares > 0n) || shares > owned) throw new Error('not enough pool shares');
    const baseOut = divUnits(mulUnits(shares, this.reserveBase), this.totalShares);
    const quoteOut = divUnits(mulUnits(shares, this.reserveQuote), this.totalShares);
    this.reserveBase -= baseOut;
    this.reserveQuote -= quoteOut;
    this.totalShares -= shares;
    this.shares.set(provider, owned - shares);
    return { provider, baseOut: formatUnits(baseOut), quoteOut: formatUnits(quoteOut), pool: this.snapshot() };
  }

  /**
   * Quote a swap without executing. side 'buy' = spend quote, get
   * base; 'sell' = spend base, get quote. Returns exact out, fee,
   * effective price, price impact %.
   */
  quoteSwap(side, amountIn) {
    const amt = parseUnits(amountIn);
    if (!(amt > 0n)) return { ok: false, error: 'amountIn must be positive' };
    if (this.reserveBase === 0n || this.reserveQuote === 0n) return { ok: false, error: 'pool has no liquidity' };
    const fee = bpsOf(amt, this.feeBps);
    const net = amt - fee;
    let out, reserveIn, reserveOut;
    if (side === 'buy') { reserveIn = this.reserveQuote; reserveOut = this.reserveBase; }
    else if (side === 'sell') { reserveIn = this.reserveBase; reserveOut = this.reserveQuote; }
    else return { ok: false, error: 'side must be buy or sell' };
    // out = reserveOut * net / (reserveIn + net)
    out = (reserveOut * net) / (reserveIn + net);
    if (out <= 0n || out >= reserveOut) return { ok: false, error: 'swap too large for pool depth' };
    const spot = this.spotPrice();
    const effective = side === 'buy' ? divUnits(amt, out) : divUnits(out, amt);
    const impactPct = spot && effective
      ? Number(((effective > spot ? effective - spot : spot - effective) * 1000000n) / spot) / 10000
      : null;
    return {
      ok: true, pair: this.pair, side,
      amountIn: formatUnits(amt), fee: formatUnits(fee), amountOut: formatUnits(out),
      amountOutUnits: out, feeUnits: fee,
      spotPrice: spot !== null ? formatUnits(spot) : null,
      effectivePrice: effective !== null ? formatUnits(effective) : null,
      priceImpactPct: impactPct,
      inAsset: side === 'buy' ? this.quote : this.base,
      outAsset: side === 'buy' ? this.base : this.quote,
    };
  }

  /** Execute a swap against the pool with a slippage floor. */
  swap(user, side, amountIn, { minOut = null, at = new Date().toISOString() } = {}) {
    const q = this.quoteSwap(side, amountIn);
    if (!q.ok) return q;
    if (minOut !== null) {
      const floor = parseUnits(minOut);
      if (floor !== null && q.amountOutUnits < floor) {
        return { ok: false, error: `slippage guard: out ${q.amountOut} below minOut ${minOut}`, quote: stripUnits(q) };
      }
    }
    const amt = parseUnits(amountIn);
    if (side === 'buy') { this.reserveQuote += amt; this.reserveBase -= q.amountOutUnits; }
    else { this.reserveBase += amt; this.reserveQuote -= q.amountOutUnits; }
    const record = { user, side, amountIn: q.amountIn, amountOut: q.amountOut, fee: q.fee, at, pair: this.pair };
    this.swaps.push(record);
    return { ok: true, ...stripUnits(q), user, at, pool: this.snapshot() };
  }

  /** Full persistence snapshot, raw units as strings (exact). */
  toJSON() {
    return {
      pair: this.pair, feeBps: this.feeBps,
      reserveBaseUnits: this.reserveBase.toString(),
      reserveQuoteUnits: this.reserveQuote.toString(),
      totalSharesUnits: this.totalShares.toString(),
      shares: Object.fromEntries([...this.shares].map(([p, s]) => [p, s.toString()])),
      swaps: this.swaps,
    };
  }

  static fromJSON(doc) {
    const bad = (why) => { throw new Error(`corrupt exchange state: pool ${doc?.pair || '?'} ${why}`); };
    if (!doc || typeof doc !== 'object' || !parsePair(doc.pair)) bad('missing/bad pair');
    const units = (v, field) => {
      if (typeof v !== 'string' || !/^-?\d+$/.test(v)) bad(`field ${field} is not raw units`);
      return BigInt(v);
    };
    const pool = new AmmPool(doc.pair, { feeBps: doc.feeBps ?? 30 });
    pool.reserveBase = units(doc.reserveBaseUnits, 'reserveBaseUnits');
    pool.reserveQuote = units(doc.reserveQuoteUnits, 'reserveQuoteUnits');
    pool.totalShares = units(doc.totalSharesUnits, 'totalSharesUnits');
    if (pool.reserveBase < 0n || pool.reserveQuote < 0n || pool.totalShares < 0n) bad('negative reserve/shares');
    if (!doc.shares || typeof doc.shares !== 'object' || Array.isArray(doc.shares)) bad('shares must be an object');
    let shareSum = 0n;
    for (const [provider, raw] of Object.entries(doc.shares)) {
      const s = units(raw, `shares.${provider}`);
      if (s < 0n) bad(`negative shares for ${provider}`);
      pool.shares.set(provider, s);
      shareSum += s;
    }
    if (shareSum !== pool.totalShares) {
      bad(`shares sum ${formatUnits(shareSum)} != totalShares ${formatUnits(pool.totalShares)}`);
    }
    if (!Array.isArray(doc.swaps)) bad('swaps must be an array');
    pool.swaps = doc.swaps;
    return pool;
  }
}

function stripUnits(q) {
  const { amountOutUnits, feeUnits, ...rest } = q;
  return rest;
}
export function isqrt(n) {
  if (n < 0n) throw new Error('sqrt of negative');
  if (n < 2n) return n;
  let x = n, y = (x + 1n) / 2n;
  while (y < x) { x = y; y = (x + n / x) / 2n; }
  return x;
}
