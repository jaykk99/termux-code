// P2P escrow flow: seller locks crypto in escrow, buyer pays by the
// agreed rail (own card/bank, outside the script), seller confirms
// receipt, escrow releases. Dispute freezes; timeout refunds seller
// if buyer never paid. The script never holds fiat and never touches
// a card: it only moves the crypto leg inside the ledger, and every
// transition is audit-logged by the engine facade.
import { parseUnits, formatUnits, bpsOf } from './decimal.mjs';

let escrowSeq = 0;
export const ESCROW_STATES = ['created', 'funded', 'paid-claimed', 'released', 'refunded', 'disputed', 'cancelled'];

export class EscrowBook {
  constructor() { this.escrows = new Map(); }

  create({ seller, buyer, asset, amount, fiatAmount, fiatCurrency = 'CAD', rail = 'card', feeBps = 50, timeoutMinutes = 120 }, { at = new Date().toISOString() } = {}) {
    const units = parseUnits(amount);
    if (!seller || !buyer || seller === buyer) throw new Error('escrow needs distinct seller and buyer');
    if (!(units > 0n)) throw new Error('escrow amount must be positive');
    if (!(parseUnits(fiatAmount) > 0n)) throw new Error('fiat amount must be positive');
    const escrow = {
      id: `esc-${++escrowSeq}`, seller, buyer,
      asset: String(asset).toUpperCase(), amount: formatUnits(units), amountUnits: units,
      fiatAmount: String(fiatAmount), fiatCurrency, rail,
      feeBps, fee: formatUnits(bpsOf(units, feeBps)),
      state: 'created', createdAt: at,
      expiresAt: new Date(Date.parse(at) + timeoutMinutes * 60_000).toISOString(),
      history: [{ state: 'created', at, by: seller }],
    };
    this.escrows.set(escrow.id, escrow);
    return serializeEscrow(escrow);
  }

  get(id) { return this.escrows.get(id) || null; }

  #transition(escrow, state, by, at) {
    escrow.state = state;
    escrow.history.push({ state, at, by });
    return serializeEscrow(escrow);
  }

  /** Seller funded the escrow (engine moves ledger funds first). */
  markFunded(id, by, { at = new Date().toISOString() } = {}) {
    const e = this.#must(id);
    if (by !== e.seller) throw new Error('only the seller funds escrow');
    if (e.state !== 'created') throw new Error(`escrow is ${e.state}, cannot fund`);
    return this.#transition(e, 'funded', by, at);
  }

  /** Buyer claims fiat paid on the agreed rail. */
  markPaid(id, by, { at = new Date().toISOString(), reference = null } = {}) {
    const e = this.#must(id);
    if (by !== e.buyer) throw new Error('only the buyer marks paid');
    if (e.state !== 'funded') throw new Error(`escrow is ${e.state}, cannot mark paid`);
    e.paymentReference = reference;
    return this.#transition(e, 'paid-claimed', by, at);
  }

  /** Seller confirms fiat received: release to buyer (engine settles). */
  release(id, by, { at = new Date().toISOString() } = {}) {
    const e = this.#must(id);
    if (by !== e.seller) throw new Error('only the seller releases');
    if (!['funded', 'paid-claimed'].includes(e.state)) throw new Error(`escrow is ${e.state}, cannot release`);
    return this.#transition(e, 'released', by, at);
  }

  dispute(id, by, { at = new Date().toISOString(), reason = '' } = {}) {
    const e = this.#must(id);
    if (![e.seller, e.buyer].includes(by)) throw new Error('only a party can dispute');
    if (!['funded', 'paid-claimed'].includes(e.state)) throw new Error(`escrow is ${e.state}, cannot dispute`);
    e.disputeReason = reason;
    return this.#transition(e, 'disputed', by, at);
  }

  /** Admin/arbiter resolution of a dispute: 'buyer' or 'seller'. */
  resolve(id, winner, { at = new Date().toISOString(), by = 'admin' } = {}) {
    const e = this.#must(id);
    if (e.state !== 'disputed') throw new Error(`escrow is ${e.state}, not disputed`);
    if (!['buyer', 'seller'].includes(winner)) throw new Error('winner must be buyer or seller');
    return this.#transition(e, winner === 'buyer' ? 'released' : 'refunded', by, at);
  }

  /** Timeout sweep: funded but never paid-claimed past expiry refunds. */
  expireSweep(now = new Date().toISOString()) {
    const expired = [];
    for (const e of this.escrows.values()) {
      if (e.state === 'funded' && Date.parse(now) > Date.parse(e.expiresAt)) {
        expired.push(this.#transition(e, 'refunded', 'timeout', now));
      } else if (e.state === 'created' && Date.parse(now) > Date.parse(e.expiresAt)) {
        expired.push(this.#transition(e, 'cancelled', 'timeout', now));
      }
    }
    return expired;
  }

  cancel(id, by, { at = new Date().toISOString() } = {}) {
    const e = this.#must(id);
    if (e.state !== 'created') throw new Error(`escrow is ${e.state}; funded escrow refunds via timeout/dispute, not cancel`);
    if (![e.seller, e.buyer].includes(by)) throw new Error('only a party can cancel');
    return this.#transition(e, 'cancelled', by, at);
  }

  #must(id) {
    const e = this.escrows.get(id);
    if (!e) throw new Error(`no such escrow ${id}`);
    return e;
  }

  /** Full persistence snapshot, raw amount units as string (exact). */
  toJSON() {
    return [...this.escrows.values()].map((e) => ({
      ...serializeEscrow(e), amountUnits: e.amountUnits.toString(),
    }));
  }

  static fromJSON(rows) {
    const bad = (why) => { throw new Error(`corrupt exchange state: escrows ${why}`); };
    if (!Array.isArray(rows)) bad('must be an array');
    const book = new EscrowBook();
    for (const raw of rows) {
      if (!raw?.id || !raw.seller || !raw.buyer || !ESCROW_STATES.includes(raw.state)) {
        bad(`bad escrow ${raw?.id || '?'}`);
      }
      if (book.escrows.has(raw.id)) bad(`duplicate escrow id ${raw.id}`);
      if (typeof raw.amountUnits !== 'string' || !/^-?\d+$/.test(raw.amountUnits)) {
        bad(`escrow ${raw.id} amountUnits is not raw units`);
      }
      const amountUnits = BigInt(raw.amountUnits);
      if (amountUnits <= 0n) bad(`escrow ${raw.id} amount must be positive`);
      const { amountUnits: _raw, ...rest } = raw;
      book.escrows.set(raw.id, { ...rest, amountUnits, history: Array.isArray(raw.history) ? raw.history : [] });
      const n = Number(String(raw.id).replace(/^esc-/, ''));
      if (Number.isInteger(n) && n > escrowSeq) escrowSeq = n;
    }
    return book;
  }

  list(user = null) {
    return [...this.escrows.values()]
      .filter((e) => !user || e.seller === user || e.buyer === user)
      .map(serializeEscrow);
  }
}

export function serializeEscrow(e) {
  if (!e) return null;
  const { amountUnits, ...rest } = e;
  return { ...rest, amount: e.amount };
}
