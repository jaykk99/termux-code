// Double-entry balances ledger. Every movement is a journal entry
// whose lines sum to zero per asset: money is never created or
// destroyed inside the exchange, it only moves between accounts
// (user available/locked, escrow, pool, fees, external). Balances are
// derived from the journal, never stored separately, so they cannot
// drift from history. Amounts are BigInt 1e18 units (decimal.mjs).
import { parseUnits, formatUnits } from './decimal.mjs';

export const acct = {
  available: (user, asset) => `user:${user}:${asset}:available`,
  locked: (user, asset) => `user:${user}:${asset}:locked`,
  escrow: (id, asset) => `escrow:${id}:${asset}`,
  pool: (pair, asset) => `pool:${pair}:${asset}`,
  fees: (asset) => `exchange:fees:${asset}`,
  external: (asset) => `external:${asset}`,
  onramp: (asset) => `onramp:${asset}`,
};

export class Ledger {
  constructor(journal = []) {
    this.journal = journal; // [{seq, at, memo, lines:[{account, asset, deltaUnits(string)}]}]
    this.balances = new Map(); // account -> BigInt units
    for (const entry of journal) {
      for (const line of entry.lines) this.#apply(line.account, BigInt(line.deltaUnits));
    }
  }

  #apply(account, delta) {
    this.balances.set(account, (this.balances.get(account) || 0n) + delta);
  }

  balance(account) { return this.balances.get(account) || 0n; }
  balanceStr(account, maxFrac = 8) { return formatUnits(this.balance(account), maxFrac); }

  userBalances(user) {
    const out = {};
    for (const [account, units] of this.balances) {
      const m = new RegExp(`^user:${user}:([A-Z0-9]+):(available|locked)$`).exec(account);
      if (!m) continue;
      out[m[1]] = out[m[1]] || { available: '0', locked: '0' };
      out[m[1]][m[2]] = formatUnits(units);
    }
    return out;
  }

  /**
   * Post a balanced journal entry. lines: [{account, asset, delta}]
   * delta is a decimal string/number (positive credits the account).
   * Refuses: unbalanced per asset, zero lines, and any user/escrow/
   * pool account going negative (external/onramp/fees may, they are
   * the outside world / house). Returns the entry.
   */
  post(memo, lines, { at = new Date().toISOString(), allowNegative = [] } = {}) {
    if (!Array.isArray(lines) || lines.length < 2) throw new Error('ledger entry needs at least 2 lines');
    const parsed = lines.map((l) => {
      const delta = typeof l.deltaUnits === 'bigint' ? l.deltaUnits : parseUnits(l.delta);
      if (delta === null || delta === 0n) throw new Error(`bad ledger delta for ${l.account}`);
      if (!l.account || !l.asset) throw new Error('ledger line needs account and asset');
      return { account: String(l.account), asset: String(l.asset).toUpperCase(), deltaUnits: delta };
    });
    const perAsset = new Map();
    for (const l of parsed) perAsset.set(l.asset, (perAsset.get(l.asset) || 0n) + l.deltaUnits);
    for (const [asset, sum] of perAsset) {
      if (sum !== 0n) throw new Error(`unbalanced ledger entry for ${asset}: sums to ${formatUnits(sum)}, must be 0`);
    }
    // Simulate before committing: no protected account below zero.
    const next = new Map(this.balances);
    for (const l of parsed) next.set(l.account, (next.get(l.account) || 0n) + l.deltaUnits);
    for (const l of parsed) {
      const protectedAcct = /^(user|escrow|pool):/.test(l.account) && !allowNegative.includes(l.account);
      if (protectedAcct && next.get(l.account) < 0n) {
        throw new Error(`insufficient balance in ${l.account}: has ${formatUnits(this.balance(l.account))} ${l.asset}`);
      }
    }
    const entry = {
      seq: this.journal.length + 1, at, memo: String(memo || ''),
      lines: parsed.map((l) => ({ account: l.account, asset: l.asset, deltaUnits: l.deltaUnits.toString() })),
    };
    this.journal.push(entry);
    this.balances = next;
    return entry;
  }

  /** Convenience two-line transfer between accounts, same asset. */
  transfer(memo, fromAccount, toAccount, asset, amount, opts = {}) {
    const units = typeof amount === 'bigint' ? amount : parseUnits(amount);
    if (units === null || units <= 0n) throw new Error('transfer amount must be positive');
    return this.post(memo, [
      { account: fromAccount, asset, deltaUnits: -units },
      { account: toAccount, asset, deltaUnits: units },
    ], opts);
  }

  /** Whole-journal invariant check: per-asset sums zero, no protected negatives. */
  verify() {
    const sums = new Map();
    for (const entry of this.journal) {
      const perAsset = new Map();
      for (const line of entry.lines) {
        const d = BigInt(line.deltaUnits);
        perAsset.set(line.asset, (perAsset.get(line.asset) || 0n) + d);
        sums.set(line.asset, (sums.get(line.asset) || 0n) + d);
      }
      for (const [asset, sum] of perAsset) {
        if (sum !== 0n) return { ok: false, error: `entry ${entry.seq} unbalanced for ${asset}` };
      }
    }
    for (const [account, units] of this.balances) {
      if (/^(user|escrow|pool):/.test(account) && units < 0n) {
        return { ok: false, error: `negative protected balance ${account}` };
      }
    }
    return { ok: true, entries: this.journal.length, assetSums: Object.fromEntries([...sums].map(([a, s]) => [a, formatUnits(s)])) };
  }

  toJSON() { return this.journal; }

  /** Restore from the journal. Corrupt entries throw: a silently
   *  zeroed ledger would fabricate balances, which is worse than
   *  refusing to start. */
  static fromJSON(journal) {
    if (!Array.isArray(journal)) throw new Error('corrupt exchange state: ledger journal must be an array');
    journal.forEach((entry, i) => {
      if (!entry || entry.seq !== i + 1 || !Array.isArray(entry.lines) || entry.lines.length < 2) {
        throw new Error(`corrupt exchange state: ledger entry ${i + 1} malformed (seq/lines)`);
      }
      for (const line of entry.lines) {
        if (!line?.account || !line?.asset || typeof line.deltaUnits !== 'string' || !/^-?\d+$/.test(line.deltaUnits)) {
          throw new Error(`corrupt exchange state: ledger entry ${entry.seq} line malformed`);
        }
      }
    });
    const ledger = new Ledger(journal);
    const check = ledger.verify();
    if (!check.ok) throw new Error(`corrupt exchange state: ledger journal does not verify: ${check.error}`);
    return ledger;
  }
}
