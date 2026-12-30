// Own-exchange engine facade: order book + matching, double-entry
// ledger, AMM pools, P2P escrow, risk limits, hash-chained audit,
// live price feed, deposit credit / withdraw unsigned prep, card
// onramp leg via the CC script. Paper/testnet first, own wallet
// only: this is J's own exchange software for his own funds and
// paper trading, not a public custodial exchange, and it never
// signs or broadcasts. Mainnet moves are unsigned previews his
// wallet signs.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { Ledger, acct } from './ledger.mjs';
import { OrderBook, parsePair, serializeTrade, tradeFees } from './orderbook.mjs';
import { AmmPool } from './amm.mjs';
import { EscrowBook, serializeEscrow } from './escrow.mjs';
import { RiskEngine } from './risk.mjs';
import { AuditLog } from './audit.mjs';
import { parseUnits, formatUnits, mulUnits, divUnits, bpsOf } from './decimal.mjs';
import { fetchPrices, validateCoinAddress } from '../cc-crypto.mjs';
import { buildTxPreview, checkAddress, verifyMainnetOwnerToken } from '../money.mjs';
import { isChainVerifiedLandingProof } from '../real-tx.mjs';

export const EXCHANGE_STATE_VERSION = 2;
let withdrawSeq = 0;

/** Real broadcast hash shape per asset. BTC is a 64-hex txid with no
 *  0x; SOL is a base58 signature (64-88 chars); EVM assets are 0x plus
 *  64 hex. Anything else is refused before any proof check. */
export function isValidWithdrawTxHash(asset, txHash) {
  const a = String(asset || '').toUpperCase();
  const h = String(txHash || '');
  if (a === 'BTC') return /^[0-9a-f]{64}$/i.test(h);
  if (a === 'SOL') return /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(h);
  if (['ETH', 'USDC', 'USDT', 'CAD'].includes(a)) return /^0x[0-9a-f]{64}$/i.test(h);
  return false;
}

/** Checksum over the state document minus the checksum field itself.
 *  Key order is the document's own (JSON round-trip preserves it). */
export function exchangeStateChecksum(doc) {
  const { checksum: _ignored, ...rest } = doc || {};
  return createHash('sha256').update(JSON.stringify(rest)).digest('hex');
}

function sameWithdrawAddress(asset, expected, actual) {
  const a = String(asset || '').toUpperCase();
  const x = String(expected || '').trim();
  const y = String(actual || '').trim();
  if (!x || !y) return false;
  // Base58 is case-sensitive; EVM and bech32 destinations compare by form.
  return a === 'SOL' ? x === y : x.toLowerCase() === y.toLowerCase();
}

export class Exchange {
  constructor({ makerBps = 10, takerBps = 20, risk = {}, mode = 'paper', ownerConfirmation = null } = {}) {
    if (!['paper', 'testnet'].includes(mode)) {
      throw new Error(`exchange mode "${mode}" refused: paper/testnet only, mainnet custody is not a mode`);
    }
    this.mode = mode;
    this.ownerConfirmation = ownerConfirmation;
    this.makerBps = makerBps;
    this.takerBps = takerBps;
    this.ledger = new Ledger();
    this.books = new Map();
    this.pools = new Map();
    this.escrows = new EscrowBook();
    this.risk = new RiskEngine(risk);
    this.audit = new AuditLog();
    this.receipts = [];
    this.withdrawals = new Map(); // id -> prepared withdrawal lock
    this.referencePrices = new Map(); // pair -> units, live feed
  }

  book(pair) {
    const p = parsePair(pair);
    if (!p) throw new Error(`bad pair ${pair}`);
    if (!this.books.has(p.pair)) this.books.set(p.pair, new OrderBook(p.pair));
    return this.books.get(p.pair);
  }
  pool(pair) {
    const p = parsePair(pair);
    if (!p) throw new Error(`bad pair ${pair}`);
    if (!this.pools.has(p.pair)) this.pools.set(p.pair, new AmmPool(p.pair));
    return this.pools.get(p.pair);
  }

  /* ---------- funding: deposit credit / withdraw prep ---------- */

  /** Credit a deposit. Paper mode credits immediately and labels it
   *  paper; testnet mode requires landing evidence (txHash) first. */
  deposit(user, asset, amount, { txHash = null, evidence = null } = {}) {
    const a = String(asset).toUpperCase();
    if (this.mode === 'testnet' && !txHash) {
      return { ok: false, error: 'testnet deposit needs a tx hash landing proof before credit' };
    }
    const entry = this.ledger.transfer(`deposit ${user} ${amount} ${a}${this.mode === 'paper' ? ' (paper)' : ''}`,
      acct.external(a), acct.available(user, a), a, amount);
    this.audit.append('deposit', { user, asset: a, amount: String(amount), mode: this.mode, txHash, evidence, ledgerSeq: entry.seq });
    return { ok: true, balances: this.ledger.userBalances(user), mode: this.mode, paper: this.mode === 'paper' };
  }

  /** Withdrawal = unsigned preview + ledger lock. Signing/broadcast
   *  is J's wallet. EVM gets a real unsigned tx; BTC/SOL get exact
   *  send instructions (no PSBT/serialization faked here). */
  withdrawPrep(user, asset, amount, { address, network = null, chain = 'sepolia', maxFeePerGasGwei = '0', ownerConfirmation = null, gasSource = null, gasCheckedAt = null } = {}) {
    const a = String(asset).toUpperCase();
    const v = validateCoinAddress(a === 'CAD' ? 'ETH' : a, address, network);
    if (a !== 'CAD' && !v.ok) return { ok: false, error: v.error };
    const units = parseUnits(amount);
    if (!(units > 0n)) return { ok: false, error: 'amount must be positive' };
    if (String(chain).toLowerCase() === 'ethereum') {
      const token = ownerConfirmation ?? this.ownerConfirmation ?? process.env.TERMUX_CODE_MAINNET_CONFIRM ?? null;
      if (!verifyMainnetOwnerToken(token, { chain: 'ethereum', to: address, amount: String(amount) })) {
        return { ok: false, error: 'ethereum is MAINNET (real money): withdrawPrep refused without an owner action token naming the exact chain, destination and amount (set TERMUX_CODE_MAINNET_CONFIRM or pass ownerConfirmation from the owner).' };
      }
    }
    if (this.ledger.balance(acct.available(user, a)) < units) {
      return { ok: false, error: `insufficient ${a}: has ${this.ledger.balanceStr(acct.available(user, a))}` };
    }
    this.ledger.transfer(`withdraw lock ${user} ${amount} ${a}`,
      acct.available(user, a), acct.locked(user, a), a, units);
    let preview = null;
    if (['ETH', 'USDC', 'USDT'].includes(a) && address?.startsWith('0x')) {
      const token = ownerConfirmation ?? this.ownerConfirmation ?? process.env.TERMUX_CODE_MAINNET_CONFIRM ?? null;
      preview = buildTxPreview({
        chain, to: address, valueEth: a === 'ETH' ? String(amount) : '0',
        maxFeePerGasGwei, gasSource, gasCheckedAt,
        ...(chain === 'ethereum' && a === 'ETH' && token ? { ownerConfirmation: token } : {}),
      });
      if (chain === 'ethereum' && a !== 'ETH') {
        preview = { ok: false, error: `Token withdrawal preview on mainnet needs calldata and token-contract checks; send ${amount} ${a} from the owner wallet after confirming the exact token contract and address.` };
      }
      if (preview && !preview.ok) {
        this.ledger.transfer(`withdraw lock rollback ${user} ${amount} ${a}`,
          acct.locked(user, a), acct.available(user, a), a, units);
        return { ok: false, error: preview.error };
      }
    }
    const destination = String(v.address || address || '').trim();
    const withdrawal = {
      id: `wd-${++withdrawSeq}`, user: String(user), asset: a, amount: String(amount),
      units: units.toString(), address: destination, network: network || null,
      chain: String(chain || 'sepolia'), at: new Date().toISOString(), status: 'locked',
    };
    this.withdrawals.set(withdrawal.id, withdrawal);
    this.audit.append('withdraw-prep', { id: withdrawal.id, user, asset: a, amount: String(amount), address: destination, addressShort: v.short || null, chain });
    return {
      ok: true, withdrawalId: withdrawal.id, locked: String(amount), asset: a, address,
      unsignedPreview: preview,
      instructions: preview?.ok
        ? 'Review the unsigned preview, sign and broadcast in your own wallet, then confirm with the tx hash to settle the lock.'
        : `Send exactly ${amount} ${a} to ${address}${network ? ` on ${network}` : ''} from your wallet tooling, then confirm with the tx hash to settle the lock.`,
    };
  }

  /** Settle a locked withdrawal only with a proof produced by a real chain
   *  read (verifyWithdrawalProof / verifyEvmWithdrawalProof / verifyBtcTx /
   *  verifySolTx). A caller-supplied plain object is never accepted, even
   *  with verified:true: the proof must be branded by the chain verifier
   *  and bound to this coin, destination, amount and tx hash. */
  withdrawSettle(user, asset, amount, { txHash, landing = null, settlement = null } = {}) {
    const a = String(asset).toUpperCase();
    if (!isValidWithdrawTxHash(a, txHash)) {
      const shape = a === 'BTC' ? '64-character hex BTC txid (no 0x)' : a === 'SOL' ? 'base58 SOL signature (64-88 chars)' : '0x + 64 hex EVM tx hash';
      return { ok: false, error: `settling a ${a} withdrawal needs a real broadcast hash: ${shape}; a fake or malformed hash is refused` };
    }
    const proof = landing ?? settlement;
    if (!proof) {
      return { ok: false, error: 'settling a withdrawal needs verified on-chain proof of the recipient, amount and confirmations; check the chain landing first, then settle. Nothing was settled.' };
    }
    const sameHash = a === 'SOL'
      ? String(proof.txHash || '') === String(txHash)
      : String(proof.txHash || '').toLowerCase() === String(txHash).toLowerCase();
    if (!isChainVerifiedLandingProof(proof) || !sameHash || !(Number(proof.confirmations) >= 1)) {
      return { ok: false, error: 'settling a withdrawal needs verified on-chain proof of the recipient, amount and confirmations from a real chain read (verifyWithdrawalProof); a supplied proof object is not enough. Check the chain landing first, then settle. Nothing was settled.' };
    }
    const proofCoin = String(proof.coin || '').trim().toUpperCase();
    if (!proofCoin) return { ok: false, error: 'settlement proof must name the coin; nothing settled' };
    if (proofCoin !== a) return { ok: false, error: `settlement proof is for ${proofCoin}, not ${a}; nothing settled` };
    const proofAddress = String(proof.address || '').trim();
    if (!proofAddress) return { ok: false, error: 'settlement proof must name the destination address; nothing settled' };
    const amountUnits = parseUnits(amount);
    if (!(amountUnits > 0n)) return { ok: false, error: 'settlement amount must be positive' };
    const proofAmount = proof.amount ?? proof.actualAmount;
    const proofUnits = proofAmount === undefined || proofAmount === null ? null : parseUnits(proofAmount);
    if (!(proofUnits > 0n)) {
      return { ok: false, error: 'settlement proof must name the verified landing amount; nothing settled' };
    }
    if (proofUnits !== amountUnits) {
      return { ok: false, error: `settlement proof amount ${proofAmount} ${a} does not match the requested withdrawal amount ${amount} ${a}; nothing settled` };
    }
    const pending = [...this.withdrawals.values()].find((w) =>
      w.status === 'locked' && w.user === String(user) && w.asset === a && BigInt(w.units) === amountUnits);
    if (!pending) {
      return { ok: false, error: 'withdrawal settle refused: insufficient balance or no prepared withdrawal lock matches this user, coin and amount' };
    }
    if (!sameWithdrawAddress(a, pending.address, proofAddress)) {
      return { ok: false, error: `settlement proof recipient ${proofAddress} does not match the locked destination ${pending.address}; nothing settled` };
    }
    try {
      this.ledger.transfer(`withdraw settled ${user} ${amount} ${a} tx ${txHash}`,
        acct.locked(user, a), acct.external(a), a, amountUnits);
    } catch (err) {
      return { ok: false, error: `withdrawal settle refused: ${err.message}` };
    }
    pending.status = 'settled';
    pending.txHash = txHash;
    pending.settledAt = new Date().toISOString();
    const receipt = { kind: 'withdraw', user, asset: a, amount: String(amount), txHash, destination: pending.address, at: pending.settledAt, evidence: 'live', confirmations: proof.confirmations, verified: true };
    this.receipts.push(receipt);
    this.audit.append('withdraw-settled', receipt);
    return { ok: true, receipt, balances: this.ledger.userBalances(user) };
  }

  /* ---------- order book trading ---------- */

  /** Fee headroom kept inside the buyer's quote lock (no separate fee
   *  lock): buyer pays quote total including both fees, seller is paid
   *  the full ask, and the fee account gets maker+taker fees. */
  #feeReserve(quoteUnits) {
    if (!(quoteUnits > 0n)) return 0n;
    const bps = BigInt(Math.max(0, Number(this.makerBps) || 0) + Math.max(0, Number(this.takerBps) || 0));
    if (bps <= 0n) return 0n;
    return (quoteUnits * bps + 9999n) / 10000n + 1n;
  }

  #snapshotFor(book) {
    return {
      ledgerLen: this.ledger.journal.length,
      balances: new Map(this.ledger.balances),
      book: book.toJSON(),
      auditLen: this.audit.entries.length,
      risk: this.risk.toJSON(),
    };
  }

  #restoreSnapshot(book, snap) {
    this.ledger.journal.length = snap.ledgerLen;
    this.ledger.balances = new Map(snap.balances);
    this.audit.entries = this.audit.entries.slice(0, snap.auditLen);
    this.risk = RiskEngine.fromJSON(snap.risk);
    this.books.set(book.pair, OrderBook.fromJSON(snap.book));
  }

  #snapshotEscrowState() {
    return {
      ledgerLen: this.ledger.journal.length,
      balances: new Map(this.ledger.balances),
      escrows: this.escrows.toJSON(),
    };
  }

  #restoreEscrowState(snap) {
    this.ledger.journal.length = snap.ledgerLen;
    this.ledger.balances = new Map(snap.balances);
    this.escrows = EscrowBook.fromJSON(snap.escrows);
  }

  #lockForOrder(user, book, side, qtyUnits, priceUnits) {
    if (side === 'sell') {
      this.ledger.transfer(`order lock sell ${qtyUnits} ${book.base}`,
        acct.available(user, book.base), acct.locked(user, book.base), book.base, qtyUnits);
      return { asset: book.base, units: qtyUnits };
    }
    const quoteUnits = mulUnits(qtyUnits, priceUnits);
    const lockUnits = quoteUnits + this.#feeReserve(quoteUnits);
    this.ledger.transfer(`order lock buy ${formatUnits(lockUnits)} ${book.quote}`,
      acct.available(user, book.quote), acct.locked(user, book.quote), book.quote, lockUnits);
    return { asset: book.quote, units: lockUnits };
  }

  #unlock(user, asset, units, memo) {
    if (units <= 0n) return;
    const locked = this.ledger.balance(acct.locked(user, asset));
    const amt = units < locked ? units : locked;
    if (amt > 0n) this.ledger.transfer(memo, acct.locked(user, asset), acct.available(user, asset), asset, amt);
  }

  /**
   * Place an order with funds locked and fills settled in the ledger
   * in the same call. Limit orders lock at limit price; market buys
   * lock the quote budget; market sells lock base qty. Unfilled
   * remainder stays locked while resting, unlocks on cancel/IOC.
   * Fees: maker/taker bps on quote, taken from the quote side.
   */
  placeOrder(user, pair, input) {
    const book = this.book(pair);
    const side = String(input.side || '').toLowerCase();
    const type = String(input.type || 'limit').toLowerCase();
    const qtyUnits = input.qty != null ? parseUnits(input.qty) : null;
    const priceUnits = type === 'limit' ? parseUnits(input.price) : null;
    const budgetUnits = input.quoteBudget != null ? parseUnits(input.quoteBudget) : null;
    const reference = this.referencePrices.get(book.pair) || book.mid();
    const notional = side === 'buy'
      ? (budgetUnits ?? (qtyUnits && priceUnits ? mulUnits(qtyUnits, priceUnits) : null))
      : (qtyUnits && (priceUnits || reference) ? mulUnits(qtyUnits, priceUnits || reference) : null);
    if (notional === null) return { ok: false, error: 'cannot size order notional (qty/price/budget missing)' };
    const risk = this.risk.checkOrder({ user, notionalQuote: notional, price: priceUnits, referencePrice: reference });
    if (!risk.ok) return { ok: false, error: risk.error };

    const snap = this.#snapshotFor(book);
    let lock;
    try {
      if (side === 'sell') {
        if (!(qtyUnits > 0n)) return { ok: false, error: 'sell needs qty' };
        lock = this.#lockForOrder(user, book, side, qtyUnits, null);
      } else if (type === 'market' && budgetUnits) {
        const lockUnits = budgetUnits + this.#feeReserve(budgetUnits);
        this.ledger.transfer(`order lock market buy budget ${formatUnits(lockUnits)} ${book.quote}`,
          acct.available(user, book.quote), acct.locked(user, book.quote), book.quote, lockUnits);
        lock = { asset: book.quote, units: lockUnits };
      } else {
        if (!(qtyUnits > 0n) || !(priceUnits > 0n)) return { ok: false, error: 'limit buy needs qty and price' };
        lock = this.#lockForOrder(user, book, side, qtyUnits, priceUnits);
      }
    } catch (err) {
      this.#restoreSnapshot(book, snap);
      return { ok: false, error: err.message };
    }

    let result;
    try {
      result = book.place({ ...input, user, side, type });
    } catch (err) {
      this.#restoreSnapshot(book, snap);
      return { ok: false, error: err.message };
    }
    if (result.rejected) {
      this.#restoreSnapshot(book, snap);
      return { ok: false, error: result.rejected };
    }

    // Settle each fill as ONE balanced journal entry: base seller->buyer,
    // buyer's locked quote pays the full ask plus both fees, seller gets
    // the full ask, fee account gets maker+taker fees. Any failure rolls
    // the whole order back (ledger, book, risk, audit), never a half fill.
    const settled = [];
    let buyerFeesPaidByUser = 0n;
    try {
      for (const t of result.trades) {
        const qty = parseUnits(t.qty);
        const quote = parseUnits(t.quoteAmount);
        const fees = tradeFees(t, { makerBps: this.makerBps, takerBps: this.takerBps });
        const buyer = t.takerSide === 'buy' ? t.takerUser : t.makerUser;
        const seller = t.takerSide === 'buy' ? t.makerUser : t.takerUser;
        const buyerFee = t.takerSide === 'buy' ? fees.takerFeeUnits : fees.makerFeeUnits;
        const sellerFee = t.takerSide === 'buy' ? fees.makerFeeUnits : fees.takerFeeUnits;
        const totalFees = buyerFee + sellerFee;
        const lines = [
          { account: acct.locked(seller, book.base), asset: book.base, deltaUnits: -qty },
          { account: acct.available(buyer, book.base), asset: book.base, deltaUnits: qty },
          { account: acct.locked(buyer, book.quote), asset: book.quote, deltaUnits: -(quote + totalFees) },
          { account: acct.available(seller, book.quote), asset: book.quote, deltaUnits: quote },
        ];
        if (totalFees > 0n) lines.push({ account: acct.fees(book.quote), asset: book.quote, deltaUnits: totalFees });
        this.ledger.post(`trade ${t.id} base+quote+fees`, lines);
        if (buyer === user) buyerFeesPaidByUser += totalFees;
        this.risk.recordFill(t.makerUser, quote);
        this.risk.releaseOrder(t.makerOrderId, quote);
        if (t.makerUser !== t.takerUser) this.risk.recordFill(t.takerUser, quote);
        settled.push({ ...t, makerFee: fees.makerFee, takerFee: fees.takerFee });
      }

      // Resting limit remainder reserves its open notional against the
      // daily cap until it fills or is cancelled.
      const order = result.order;
      if (order && ['open', 'partial'].includes(order.status)) {
        const rawOrder = book.orders.get(order.id);
        if (rawOrder && rawOrder.price !== null) {
          const remaining = rawOrder.qty - rawOrder.filled;
          this.risk.reserveOrder(rawOrder.id, user, mulUnits(remaining, rawOrder.price));
        }
      }

      // Price improvement / unfilled market remainder unlocks now;
      // resting limit remainder stays locked.
      if (order && !['open', 'partial'].includes(order.status)) {
        const spent = side === 'buy'
          ? parseUnits(order.quoteSpent) + buyerFeesPaidByUser
          : parseUnits(order.filled);
        this.#unlock(user, lock.asset, lock.units - spent, 'order remainder unlock');
      }
    } catch (err) {
      this.#restoreSnapshot(book, snap);
      return { ok: false, error: err.message };
    }

    for (const t of settled) {
      this.audit.append('trade', { id: t.id, pair: t.pair, price: t.price, qty: t.qty, maker: t.makerUser, taker: t.takerUser });
    }
    const order = result.order;
    this.audit.append('order', { id: order?.id, user, pair: book.pair, side, type, status: order?.status, filled: order?.filled });
    return { ok: true, order, trades: settled, balances: this.ledger.userBalances(user), depth: book.depth() };
  }

  cancelOrder(user, pair, orderId) {
    const book = this.book(pair);
    const before = book.openOrders(user).find((o) => o.id === orderId);
    if (!before) return { ok: false, error: 'no open order with that id for this user' };
    const res = book.cancel(orderId, user);
    if (!res.ok) return res;
    this.risk.releaseOrder(orderId);
    if (before.side === 'sell') this.#unlock(user, book.base, parseUnits(res.unfilledQty), 'cancel unlock');
    else {
      const remainingQuote = mulUnits(parseUnits(res.unfilledQty), parseUnits(before.price));
      this.#unlock(user, book.quote, remainingQuote + this.#feeReserve(remainingQuote), 'cancel unlock');
    }
    this.audit.append('order-cancel', { id: orderId, user, pair: book.pair });
    return { ok: true, order: res.order, balances: this.ledger.userBalances(user) };
  }

  /* ---------- AMM ---------- */

  addLiquidity(user, pair, baseAmount, quoteAmount) {
    const pool = this.pool(pair);
    // Pre-check both legs before moving anything: a pool-side throw
    // after the ledger transfers would drift journal vs reserves.
    const baseUnits = parseUnits(baseAmount), quoteUnits = parseUnits(quoteAmount);
    if (!(baseUnits > 0n) || !(quoteUnits > 0n)) return { ok: false, error: 'liquidity amounts must be positive' };
    if (this.ledger.balance(acct.available(user, pool.base)) < baseUnits) {
      return { ok: false, error: `insufficient ${pool.base}: has ${this.ledger.balanceStr(acct.available(user, pool.base))}` };
    }
    if (this.ledger.balance(acct.available(user, pool.quote)) < quoteUnits) {
      return { ok: false, error: `insufficient ${pool.quote}: has ${this.ledger.balanceStr(acct.available(user, pool.quote))}` };
    }
    let out;
    try { out = pool.addLiquidity(user, baseAmount, quoteAmount); }
    catch (err) { return { ok: false, error: err.message }; }
    this.ledger.transfer(`pool add base ${pair}`, acct.available(user, pool.base), acct.pool(pair, pool.base), pool.base, baseUnits);
    this.ledger.transfer(`pool add quote ${pair}`, acct.available(user, pool.quote), acct.pool(pair, pool.quote), pool.quote, quoteUnits);
    this.audit.append('pool-add', { user, pair, baseAmount: String(baseAmount), quoteAmount: String(quoteAmount) });
    return { ok: true, ...out, balances: this.ledger.userBalances(user) };
  }

  swap(user, pair, side, amountIn, { minOut = null } = {}) {
    const pool = this.pool(pair);
    const quote = pool.quoteSwap(side, amountIn);
    if (!quote.ok) return quote;
    const risk = this.risk.checkSwap({ priceImpactPct: quote.priceImpactPct });
    if (!risk.ok) return { ok: false, error: risk.error, quote: { ...quote, amountOutUnits: undefined, feeUnits: undefined } };
    const inAsset = quote.inAsset, outAsset = quote.outAsset;
    try {
      this.ledger.transfer(`swap in ${pair}`, acct.available(user, inAsset), acct.pool(pair, inAsset), inAsset, amountIn);
    } catch (err) { return { ok: false, error: err.message }; }
    const out = pool.swap(user, side, amountIn, { minOut });
    if (!out.ok) {
      this.ledger.transfer('swap rollback', acct.pool(pair, inAsset), acct.available(user, inAsset), inAsset, amountIn);
      return out;
    }
    // Exact units, not out.amountOut: that is an 8-decimal display
    // string and would drift the journal from pool reserves.
    this.ledger.transfer(`swap out ${pair}`, acct.pool(pair, outAsset), acct.available(user, outAsset), outAsset, quote.amountOutUnits);
    this.audit.append('swap', { user, pair, side, amountIn: String(amountIn), amountOut: out.amountOut, fee: out.fee });
    return { ...out, balances: this.ledger.userBalances(user) };
  }

  /* ---------- P2P escrow ---------- */

  escrowCreate(input) {
    const snap = this.#snapshotEscrowState();
    try {
      const e = this.escrows.create(input);
      this.ledger.transfer(`escrow fund ${e.id}`, acct.available(e.seller, e.asset), acct.escrow(e.id, e.asset), e.asset, e.amount);
      const funded = this.escrows.markFunded(e.id, e.seller);
      this.audit.append('escrow-funded', { id: e.id, seller: e.seller, buyer: e.buyer, asset: e.asset, amount: e.amount, fiat: `${e.fiatAmount} ${e.fiatCurrency}`, rail: e.rail });
      return { ok: true, escrow: funded };
    } catch (err) { this.#restoreEscrowState(snap); return { ok: false, error: err.message }; }
  }
  escrowPaid(id, buyer, reference = null) {
    try {
      const e = this.escrows.markPaid(id, buyer, { reference });
      this.audit.append('escrow-paid-claimed', { id, buyer });
      return { ok: true, escrow: e };
    } catch (err) { return { ok: false, error: err.message }; }
  }
  escrowRelease(id, seller) {
    const snap = this.#snapshotEscrowState();
    try {
      const e = this.escrows.release(id, seller);
      this.#settleEscrow(e, e.buyer);
      return { ok: true, escrow: e, balances: this.ledger.userBalances(e.buyer) };
    } catch (err) { this.#restoreEscrowState(snap); return { ok: false, error: err.message }; }
  }
  escrowDispute(id, by, reason = '') {
    try {
      const e = this.escrows.dispute(id, by, { reason });
      this.audit.append('escrow-disputed', { id, by, reason });
      return { ok: true, escrow: e };
    } catch (err) { return { ok: false, error: err.message }; }
  }
  escrowResolve(id, winner) {
    const snap = this.#snapshotEscrowState();
    try {
      const e = this.escrows.resolve(id, winner);
      this.#settleEscrow(e, winner === 'buyer' ? e.buyer : e.seller);
      return { ok: true, escrow: e };
    } catch (err) { this.#restoreEscrowState(snap); return { ok: false, error: err.message }; }
  }
  escrowExpireSweep(now) {
    const snap = this.#snapshotEscrowState();
    try {
      const expired = this.escrows.expireSweep(now);
      for (const e of expired) {
        if (e.state === 'refunded') this.#settleEscrow(e, e.seller, { fee: false });
      }
      return { ok: true, expired };
    } catch (err) { this.#restoreEscrowState(snap); return { ok: false, error: err.message }; }
  }
  #settleEscrow(e, toUser, { fee = true } = {}) {
    const amount = parseUnits(e.amount);
    const feeUnits = fee && toUser === e.buyer ? bpsOf(amount, e.feeBps) : 0n;
    const lines = [
      { account: acct.escrow(e.id, e.asset), asset: e.asset, deltaUnits: -amount },
      { account: acct.available(toUser, e.asset), asset: e.asset, deltaUnits: amount - feeUnits },
    ];
    if (feeUnits > 0n) lines.push({ account: acct.fees(e.asset), asset: e.asset, deltaUnits: feeUnits });
    this.ledger.post(`escrow settle ${e.id} -> ${toUser}`, lines);
    const receipt = { kind: 'escrow', id: e.id, to: toUser, asset: e.asset, amount: formatUnits(amount - feeUnits), fee: formatUnits(feeUnits), at: new Date().toISOString(), evidence: this.mode === 'paper' ? 'paper' : 'ledger' };
    this.receipts.push(receipt);
    this.audit.append('escrow-settled', receipt);
  }

  /* ---------- price feed / dashboard / persistence ---------- */

  /** Live reference prices from CoinGecko/Kraken via cc-crypto. */
  async refreshPrices(coins = ['BTC', 'ETH', 'SOL'], { fetchImpl = globalThis.fetch } = {}) {
    const live = await fetchPrices(coins, { fetchImpl });
    if (!live.ok) return live;
    for (const [coin, row] of Object.entries(live.prices)) {
      this.referencePrices.set(`${coin}/CAD`, parseUnits(String(row.cad)));
    }
    this.audit.append('price-feed', { source: live.source, coins: Object.keys(live.prices) });
    return { ok: true, prices: live.prices, source: live.source, fetchedAt: live.fetchedAt };
  }

  async walletCheck(address, chain = 'ethereum', { fetchImpl = globalThis.fetch } = {}) {
    return checkAddress({ address, chain, fetchImpl });
  }

  dashboard(user = null) {
    const books = {};
    for (const [pair, book] of this.books) books[pair] = { ...book.depth(), vwap: book.vwap(), openOrders: book.openOrders(user).length };
    const pools = {};
    for (const [pair, pool] of this.pools) pools[pair] = pool.snapshot();
    return {
      mode: this.mode, makerBps: this.makerBps, takerBps: this.takerBps,
      risk: this.risk.snapshot(),
      referencePrices: Object.fromEntries([...this.referencePrices].map(([p, u]) => [p, formatUnits(u)])),
      books, pools,
      escrows: this.escrows.list(user),
      balances: user ? this.ledger.userBalances(user) : null,
      ledger: this.ledger.verify(),
      audit: this.audit.verify(),
      receipts: this.receipts.slice(-10),
    };
  }

  /**
   * Reconcile live state against the ledger journal, which is the
   * truth for balances: pool reserves must equal the pool accounts,
   * funded escrows must equal their escrow accounts, and resting
   * orders must be covered by locked balances (extra locked is a
   * withdraw lock, allowed). Any mismatch is reported, never
   * silently zeroed or clipped.
   */
  reconcile() {
    const errors = [];
    const ledgerCheck = this.ledger.verify();
    if (!ledgerCheck.ok) errors.push(`ledger: ${ledgerCheck.error}`);
    const auditCheck = this.audit.verify();
    if (!auditCheck.ok) errors.push(`audit: ${auditCheck.error} at seq ${auditCheck.atSeq}`);
    for (const [pair, pool] of this.pools) {
      const baseBal = this.ledger.balance(acct.pool(pair, pool.base));
      const quoteBal = this.ledger.balance(acct.pool(pair, pool.quote));
      if (baseBal !== pool.reserveBase) {
        errors.push(`pool ${pair} reserveBase ${formatUnits(pool.reserveBase)} != journal pool balance ${formatUnits(baseBal)} ${pool.base}`);
      }
      if (quoteBal !== pool.reserveQuote) {
        errors.push(`pool ${pair} reserveQuote ${formatUnits(pool.reserveQuote)} != journal pool balance ${formatUnits(quoteBal)} ${pool.quote}`);
      }
    }
    for (const e of this.escrows.escrows.values()) {
      const bal = this.ledger.balance(acct.escrow(e.id, e.asset));
      const expected = ['funded', 'paid-claimed', 'disputed'].includes(e.state)
        ? e.amountUnits : 0n;
      if (bal !== expected) {
        errors.push(`escrow ${e.id} (${e.state}) journal balance ${formatUnits(bal)} != expected ${formatUnits(expected)} ${e.asset}`);
      }
    }
    const restingLocks = new Map(); // locked account -> units needed
    for (const book of this.books.values()) {
      for (const o of book.orders.values()) {
        if (!['open', 'partial'].includes(o.status)) continue;
        const remaining = o.qty - o.filled;
        const [asset, units] = o.side === 'sell'
          ? [book.base, remaining]
          : [book.quote, mulUnits(remaining, o.price)];
        const account = acct.locked(o.user, asset);
        restingLocks.set(account, (restingLocks.get(account) || 0n) + units);
      }
    }
    for (const [account, needed] of restingLocks) {
      const locked = this.ledger.balance(account);
      if (locked < needed) {
        errors.push(`resting orders need ${formatUnits(needed)} locked in ${account}, journal has ${formatUnits(locked)}`);
      }
    }
    // Every booked trade must have both legs settled. Old code posted the
    // base transfer first and the quote+fees second, so a throw could leave
    // a trade with only a base leg; report that instead of saying ok.
    const tradePosts = new Map();
    for (const entry of this.ledger.journal) {
      const m = /^trade\s+(\S+)\s+(.+)$/i.exec(String(entry.memo || ''));
      if (!m) continue;
      const id = m[1];
      const tag = m[2];
      const rec = tradePosts.get(id) || { hasBase: false, hasQuote: false, assets: new Set() };
      if (/\bbase\b/i.test(tag)) rec.hasBase = true;
      if (/\bquote\b|\bfees?\b/i.test(tag)) rec.hasQuote = true;
      for (const line of entry.lines) rec.assets.add(String(line.asset).toUpperCase());
      tradePosts.set(id, rec);
    }
    const seenTrades = new Set();
    for (const book of this.books.values()) {
      for (const t of book.trades) {
        seenTrades.add(t.id);
        const rec = tradePosts.get(t.id);
        const complete = rec && ((rec.hasBase && rec.hasQuote) ||
          (rec.assets.has(book.base) && rec.assets.has(book.quote)));
        if (!complete) {
          errors.push(`trade ${t.id} (${book.pair}) has an incomplete ledger settlement${rec ? `: ${rec.hasBase ? 'base' : 'no base'} leg, ${rec.hasQuote ? 'quote' : 'no quote'} leg` : ' (missing journal entry)'}`);
        }
      }
    }
    for (const [id, rec] of tradePosts) {
      const complete = (rec.hasBase && rec.hasQuote) || rec.assets.size >= 2;
      if (!seenTrades.has(id) && !complete) {
        errors.push(`trade ${id} has an incomplete ledger settlement (${rec.hasBase ? 'base' : 'no base'} leg, ${rec.hasQuote ? 'quote' : 'no quote'} leg)`);
      }
    }
    return { ok: errors.length === 0, errors };
  }

  /** Versioned full-state document: journal + audit (truth for
   *  balances) plus resting books, pool reserves/shares, escrows,
   *  risk and reference prices, checksummed. Raw units throughout,
   *  so a restart restores state exactly, not to 8 decimals. */
  toJSON() {
    const doc = {
      kind: 'own-exchange-state', version: EXCHANGE_STATE_VERSION,
      mode: this.mode, makerBps: this.makerBps, takerBps: this.takerBps,
      ledger: this.ledger.toJSON(), audit: this.audit.toJSON(), receipts: this.receipts,
      withdrawals: [...this.withdrawals.values()],
      books: Object.fromEntries([...this.books].map(([p, b]) => [p, b.toJSON()])),
      pools: Object.fromEntries([...this.pools].map(([p, pool]) => [p, pool.toJSON()])),
      escrows: this.escrows.toJSON(),
      risk: this.risk.toJSON(),
      referencePricesUnits: Object.fromEntries(
        [...this.referencePrices].map(([p, u]) => [p, u.toString()])),
    };
    doc.checksum = exchangeStateChecksum(doc);
    return doc;
  }

  /**
   * Restore. v2 documents are checksum-verified and reconciled
   * against the journal; corruption throws an honest error naming
   * the mismatch instead of starting from a silent zero. Legacy v1
   * documents (journal + audit only, books were depth snapshots)
   * restore balances with empty books/pools and say so via
   * `recoveredFrom: 'v1-journal-only'`.
   */
  static fromJSON(doc) {
    if (!doc || typeof doc !== 'object') throw new Error('corrupt exchange state: document is not an object');
    if (doc.version === undefined) {
      const ex = new Exchange({ mode: doc.mode || 'paper', makerBps: doc.makerBps, takerBps: doc.takerBps });
      ex.ledger = Ledger.fromJSON(doc.ledger ?? []);
      ex.audit = AuditLog.fromJSON(doc.audit ?? []);
      ex.receipts = Array.isArray(doc.receipts) ? doc.receipts : [];
      ex.recoveredFrom = 'v1-journal-only';
      return ex;
    }
    if (doc.version !== EXCHANGE_STATE_VERSION) {
      throw new Error(`corrupt exchange state: unsupported version ${doc.version} (want ${EXCHANGE_STATE_VERSION})`);
    }
    if (typeof doc.checksum !== 'string' || doc.checksum !== exchangeStateChecksum(doc)) {
      throw new Error('corrupt exchange state: checksum mismatch (file truncated or edited); refusing to start from it');
    }
    const ex = new Exchange({ mode: doc.mode || 'paper', makerBps: doc.makerBps, takerBps: doc.takerBps });
    ex.ledger = Ledger.fromJSON(doc.ledger);
    ex.audit = AuditLog.fromJSON(doc.audit);
    if (!Array.isArray(doc.receipts)) throw new Error('corrupt exchange state: receipts must be an array');
    ex.receipts = doc.receipts;
    if (!doc.books || typeof doc.books !== 'object' || Array.isArray(doc.books)) {
      throw new Error('corrupt exchange state: books must be an object');
    }
    for (const [pair, bookDoc] of Object.entries(doc.books)) ex.books.set(pair, OrderBook.fromJSON(bookDoc));
    if (!doc.pools || typeof doc.pools !== 'object' || Array.isArray(doc.pools)) {
      throw new Error('corrupt exchange state: pools must be an object');
    }
    for (const [pair, poolDoc] of Object.entries(doc.pools)) ex.pools.set(pair, AmmPool.fromJSON(poolDoc));
    ex.escrows = EscrowBook.fromJSON(doc.escrows);
    if (doc.withdrawals !== undefined) {
      if (!Array.isArray(doc.withdrawals)) throw new Error('corrupt exchange state: withdrawals must be an array');
      for (const w of doc.withdrawals) {
        if (!w || typeof w !== 'object' || !w.id || !w.user || !w.asset) {
          throw new Error('corrupt exchange state: bad withdrawal record');
        }
        ex.withdrawals.set(String(w.id), { ...w });
        const n = Number(String(w.id).replace(/^wd-/, ''));
        if (Number.isInteger(n) && n > withdrawSeq) withdrawSeq = n;
      }
    }
    ex.risk = RiskEngine.fromJSON(doc.risk);
    if (!doc.referencePricesUnits || typeof doc.referencePricesUnits !== 'object') {
      throw new Error('corrupt exchange state: referencePricesUnits must be an object');
    }
    for (const [pair, raw] of Object.entries(doc.referencePricesUnits)) {
      if (typeof raw !== 'string' || !/^-?\d+$/.test(raw)) {
        throw new Error(`corrupt exchange state: reference price ${pair} is not raw units`);
      }
      ex.referencePrices.set(pair, BigInt(raw));
    }
    const rec = ex.reconcile();
    if (!rec.ok) {
      throw new Error(`corrupt exchange state: journal reconciliation failed: ${rec.errors.join('; ')}`);
    }
    ex.recoveredFrom = `v${EXCHANGE_STATE_VERSION}`;
    return ex;
  }

  /** Atomic save: tmp file in the same directory, fsync, rename,
   *  fsync directory (best effort). A crash mid-save leaves either
   *  the old state or the new one, never a torn file. */
  async saveToFile(file) {
    const dir = path.dirname(file);
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
    const handle = await fs.open(tmp, 'w', 0o600);
    try {
      await handle.writeFile(JSON.stringify(this.toJSON()));
      await handle.sync();
    } finally { await handle.close(); }
    await fs.rename(tmp, file);
    try {
      const dirHandle = await fs.open(dir, 'r');
      try { await dirHandle.sync(); } finally { await dirHandle.close(); }
    } catch { /* directory fsync unsupported on some filesystems */ }
    return file;
  }

  /** Load + verify. Missing file and corrupt file are distinct,
   *  honest errors; neither silently becomes a fresh exchange. */
  static async loadFromFile(file) {
    let raw;
    try { raw = await fs.readFile(file, 'utf8'); }
    catch (err) {
      if (err.code === 'ENOENT') throw new Error(`exchange state file not found: ${file}`);
      throw err;
    }
    let doc;
    try { doc = JSON.parse(raw); }
    catch (err) { throw new Error(`corrupt exchange state: ${file} is not valid JSON (${err.message})`); }
    return Exchange.fromJSON(doc);
  }
}
