// J's own CC-to-crypto script: the automation is the product, not a
// provider UI. Deterministic local state machine, few model steps:
// quote every route exact-received -> pick route -> prepare order ->
// prepare the checkout for the owner's tap on the official domain
// (no browser driver fills/drives checkout; that claim is not made
// until live-proven) ->
// stop for J's tap (3DS/bank approval/signing) -> verify the crypto
// landed in his wallet by explorer/RPC with tx hash -> optional
// swap/bridge leg after onramp -> receipt + wealth-evidence log.
// A card purchase always has a counterparty (exchange/processor/P2P
// seller); the script automates that leg, it cannot mint crypto
// from a card. Own card/wallet only, legit counterparties, inside
// provider limits and KYC. No stolen cards, no KYC/AML evasion, no
// mixers, no chargeback fraud, no limit bypass, no CAPTCHA or bank
// security bypass. Card is J's data: pulled from the vault when he
// asks, masked on display (last 4 only); never written to checkpoint/receipt/log/git.
import fsSync, { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  fetchPrices, rankProviders, validateCoinAddress, checkOfficialDomain,
  receiptRecord, PROVIDERS, buyCalc, ccStrictNumber, rowMatchesBoundQuote,
  providerRowUncertainty, ccExactBlockerReasons,
} from './cc-crypto.mjs';
import { checkAddress, buildTxPreview, DEFAULT_RPC, EXPLORERS } from './money.mjs';
import { redactDeep, redactAllSecrets } from './secret-guard.mjs';
import { ccWealthEvidence, wealthReportLines } from './evidence.mjs';

/** Mode from the owner's own words. Explicit real/live/not-simulation
 * is REAL: prepare checkout to the owner's tap, never answer with a
 * simulation. Dry-run only when the owner says dry/paper/test/sim,
 * or says nothing about real (quote only). */
export function ccModeFromPrompt(prompt = '') {
  const t = String(prompt ?? '');
  // Last explicit mode clause wins: "did dry runs, one real run now"
  // is real; "real run? no, dry run" is dry; "simulation of a real
  // run" is dry. Negated simulation is a real ask.
  let mode = 'quote';
  for (const clause of t.split(/[,.;?\n]+/)) {
    const c = clause.trim();
    if (!c) continue;
    const negSim = /\b(?:not|no|never|stop|done with|don't|do not|dont|without|no more|never again|don't want|do not want)\b[^.\n]{0,25}\b(?:dry[- ]?runs?|paper|simulations?|simulate|simulating|mock)\b/i.test(c)
      || /\b(?:simulation|dry[- ]?run|paper)\b[^.\n]{0,30}\b(?:not acceptable|not ok|no good|isn't acceptable|is not what i want|not what i want)\b/i.test(c);
    if (/\b(?:no|never|not|cancel|don't|do not|dont)\b[^.\n]{0,25}\b(?:real|live)\s+(?:run|transaction|buy|purchase)\b/i.test(c)
      || /\bwhat does\b[^.\n]{0,20}\b(?:real|live)\s+(?:run|buy)\b/i.test(c)
      || /\b(?:don't|do not|dont|never)\b[^.\n]{0,20}\b(?:actually\s+)?(?:buy|purchase)\b/i.test(c)) { mode = 'quote'; continue; }
    if (/\bfor real (?:fees|prices|rates)\b/i.test(c)) { mode = 'quote'; continue; }
    if (/\bcompare\b/i.test(c) && mode === 'real' && !/\b(?:quote only|just quote|do not buy|don't buy)\b/i.test(c)) continue;
    if (/\b(?:compare|cheapest providers|quote only|quote a|just quote)\b/i.test(c)
      && !/\b(?:real run|not simulation)\b/i.test(c)) { mode = 'quote'; continue; }
    if (negSim) { mode = 'real'; continue; }
    if (/\b(?:not real|no real money|do not buy|don't buy|live price only|actual fees|what would a real)\b/i.test(c)) { mode = /\bpaper\b/i.test(c) ? 'dry' : 'quote'; continue; }
    if (/\bnot\s+(?:a\s+)?(?:real|live)\b/i.test(c)) { mode = 'quote'; continue; }
    if (/\b(?:dry[- ]?runs?|paper(?: trading)?|testnet|simulation|simulate|simulating|mock)\b/i.test(c)) { mode = 'dry'; continue; }
    if (/\b(?:real|live|actual)\s+(?:run|transaction|buy|purchase)\b/i.test(c)
      || /\b(?:do it|run it|buy|purchase|execute)\b[^.\n]{0,20}\b(?:for real|live|actually)\b/i.test(c)
      || /\breal\b[^.\n]{0,40}\b(?:run|transaction|buy|purchase)\b/i.test(c)
      || /\bfor real\b/i.test(c)
      || /^\s*(?:run it|do it)\s+live\b/i.test(c)) { mode = 'real'; continue; }
    // Plain imperative buy with own card/wallet is a real ask.
    if (/^\s*(?:please\s+)?(?:buy|purchase|execute|go ahead and (?:buy|purchase))\b/i.test(c)
      || /\bactually\s+(?:buy|purchase)\b/i.test(c)
      || /\bbuy\b[^.\n]{0,60}\b(?:my own card|own card|my card|own wallet)\b/i.test(c)) { mode = 'real'; continue; }
    if (/\bquote\b/i.test(c)) mode = 'quote';
  }
  return mode;
}
export const CC_STEPS = [
  'quote', 'pick-route', 'prepare-order', 'checkout', 'owner-tap',
  'verify-landing', 'swap-leg', 'receipt',
];

/* ---------------- checkout preparation (read-only) ----------------
 * Field/tap checklist per provider, prepared for the owner's tap. Verification status, honest: official homepages for
 * banxa.com and coinbase.com were fetched read-only 2026-12-18
 * (Banxa page confirms a checkout + KYC flow; Coinbase page is
 * marketing/sign-in). The actual checkout fields sit behind JS and
 * sign-in, so the field mapping below is GENERIC and UNVERIFIED
 * against a live checkout screen — it is a preparation checklist,
 * not a claim about a provider's current DOM. No purchase, no card
 * entry and no sign-in happen here. Card values are never part of
 * the checklist: only the field name and where it comes from. */
export const CHECKOUT_PREP_VERIFICATION = Object.freeze({
  domainsCheckedAt: '2026-12-18',
  domainsFetchedReadOnly: ['banxa.com', 'coinbase.com'],
  fieldsVerified: false,
  note: 'official homepages fetched read-only; checkout fields behind JS/sign-in, generic field mapping unverified against a live checkout',
});

const DIRECT_FIELDS = [
  { field: 'coin', source: 'plan', preparedForTap: true },
  { field: 'fiatAmount+currency', source: 'plan', preparedForTap: true },
  { field: 'destinationWalletAddress', source: 'plan (own wallet, validated)', preparedForTap: true },
  { field: 'network/blockchain', source: 'plan', preparedForTap: true },
  { field: 'paymentMethod (card)', source: 'owner choice', preparedForTap: false },
  { field: 'cardNumber/expiry/cvc', source: 'owner fills from vault at checkout; never logged/checkpointed', preparedForTap: false },
  { field: 'email', source: 'owner', preparedForTap: false },
  { field: 'identity/KYC documents', source: 'owner only', preparedForTap: false },
  { field: 'terms/consent checkboxes', source: 'owner reads and accepts', preparedForTap: false },
  { field: 'quote readback (total, fees, exact coin received)', source: 'provider screen, read-only check vs plan tolerance', preparedForTap: true },
];
const CUSTODIAL_FIELDS = [
  { field: 'account sign-in', source: 'owner only', preparedForTap: false },
  { field: 'coin', source: 'plan', preparedForTap: true },
  { field: 'fiatAmount+currency', source: 'plan', preparedForTap: true },
  { field: 'paymentMethod (card on file or new card)', source: 'owner choice; owner fills new card from vault, never logged', preparedForTap: false },
  { field: 'identity/KYC documents', source: 'owner only', preparedForTap: false },
  { field: 'quote readback (total, fees, exact coin received)', source: 'provider screen, read-only check vs plan tolerance', preparedForTap: true },
  { field: 'withdrawal destinationWalletAddress+network (after buy)', source: 'plan (own wallet, validated)', preparedForTap: true },
];
const OWNER_TAPS = [
  'final confirm / buy button on the checkout screen',
  '3DS / bank approval in banking app',
  'KYC identity steps if the provider asks',
  'CAPTCHA if shown (never bypassed)',
  'wallet signing for any swap/bridge/withdrawal leg',
];

/**
 * Audit 477 direct delivery is an exact phrase, never a substring:
 * 'indirect to wallet', 'not direct', 'non-direct' and
 * 'custodial, direct withdrawal later' all contain 'direct' and
 * earned the direct-to-wallet preference.
 */
export function isDirectDelivery(delivery) {
  if (typeof delivery !== 'string') return false;
  const d = delivery.trim().toLowerCase().replace(/\s+/g, ' ');
  // Audit 478 whole-string direct: a direct PREFIX with a
  // custodial leg later ('direct own wallet, custodial account
  // first then withdraw', 'direct-to-wallet via custodial hold')
  // is custodial delivery wearing a direct prefix. Any custodial
  // / account / withdraw / hold / then language anywhere rejects,
  // and the whole string must be the direct phrase plus at most
  // a timing note.
  if (/custodial|account|withdraw|hold|exchange balance|\bthen\b|\bvia\b|\bafter\b|\bfirst\b|indirect|not direct|non-direct/.test(d)) return false;
  return /^direct(?:-to-| to | )(?:own )?wallet(?:\s*~?\s*\d+\s*(?:m|min|mins|minutes|h|hr|hrs|hours))?\.?$/.test(d)
    || d === 'direct own wallet' || d === 'direct-to-wallet';
}

export const CHECKOUT_PREP = Object.freeze(Object.fromEntries(
  PROVIDERS.filter((p) => p.canadaCard).map((p) => {
    const direct = isDirectDelivery(p.delivery);
    return [p.name, Object.freeze({
      provider: p.name,
      officialDomain: p.domain,
      url: `https://www.${p.domain}`,
      delivery: p.delivery,
      directToWallet: direct,
      kyc: p.kyc,
      fields: direct ? DIRECT_FIELDS : CUSTODIAL_FIELDS,
      ownerTaps: OWNER_TAPS,
      verification: CHECKOUT_PREP_VERIFICATION,
    })];
  }),
));

/** Checklist for one provider, or null if not a card route here. */
export function checkoutPrepFor(provider) {
  return CHECKOUT_PREP[provider] || null;
}

/**
 * Lookalike guard for a checkout URL: must be https, on the named
 * provider's official domain (or a subdomain of it), and pass the
 * official-domain check. Anything else is refused before a card
 * field is ever touched: coinbase.com.evil.com, evilcoinbase.com,
 * banxa-verify.com and a Banxa plan pointed at coinbase.com all fail.
 */
export function validateCheckoutUrl(url, provider) {
  const prep = checkoutPrepFor(provider);
  if (!prep) return { ok: false, error: `no checkout prep for provider ${provider}` };
  let parsed;
  try { parsed = new URL(String(url)); } catch { return { ok: false, error: 'not a URL' }; }
  if (parsed.protocol !== 'https:') {
    return { ok: false, error: `checkout URL must be https, got ${parsed.protocol}//${parsed.hostname}` };
  }
  const host = parsed.hostname.toLowerCase();
  const domainCheck = checkOfficialDomain(host);
  if (!domainCheck.ok) return { ok: false, error: domainCheck.warning || `${host} is not an official provider domain` };
  if (host !== prep.officialDomain && !host.endsWith(`.${prep.officialDomain}`)) {
    return { ok: false, error: `domain mismatch: ${provider} checkout must be on ${prep.officialDomain}, got ${host}. Do not enter card details.` };
  }
  return { ok: true, provider, host, officialDomain: prep.officialDomain };
}

export function ccStateDir() {
  return process.env.TERMUX_CODE_CC_STATE_DIR || path.join(os.homedir(), '.termux-code', 'cc-script');
}

/** Route choice: best exact-received wins, with a direct-to-wallet
 *  preference inside a tolerance (custodial withdrawal is a second
 *  fee, a second wait, and a second failure mode). */
export function pickRoute(rowsIn, { preferDirectWithinPct = 0.5, coin: boundCoin = null, payCad: boundPayCad = null, priceCad: boundPriceCad = null, boundQuote = null } = {}) {
  // Audit 479 bound quote: when the caller binds coin/pay/price,
  // a row quoting another coin or amount (SOL $30 @3000 inside a
  // BTC $30 @1000 ranking) is incomparable, and a price-mismatched
  // row can never be exact for this quote.
  const bound = boundQuote && typeof boundQuote === 'object'
    ? boundQuote : { coin: boundCoin, payCad: boundPayCad, priceCad: boundPriceCad };
  const hasBound = bound.coin != null || bound.payCad != null || bound.priceCad != null;
  if (!Array.isArray(rowsIn)) return null;
  if (!(typeof preferDirectWithinPct === 'number' && Number.isFinite(preferDirectWithinPct)
    && preferDirectWithinPct >= 0)) preferDirectWithinPct = 0.5;
  // Audit 475/477: a CAD amount is a finite number >= 0 or a plain
  // decimal string; ''/false/-5 are not published amounts, and
  // hex ('0x1e') / exponent ('3e1') strings are not decimal CAD —
  // Number() parsed both into a comparable payCad.
  const validCad = (v) => {
    if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? v : null;
    if (typeof v !== 'string') return null;
    const t = v.trim();
    if (!/^\d+(?:\.\d+)?$|^\.\d+$/.test(t)) return null;
    const n = Number(t);
    return Number.isFinite(n) && n >= 0 ? n : null;
  };
  // Audit 477 null-safe strict rows: null/non-object rows dropped,
  // ok must be boolean true ('false' string was truthy), stale
  // must be boolean when present ('true' string kept exact).
  // Audit 478 exact recompute: evidenceBound alone never proves
  // exact — a $30 row claiming 9 BTC exact/evidenceBound with
  // zero fees won best-exact with no arithmetic check. Exact
  // requires the bound quote (payCad + priceCad on the row) to
  // recompute through buyCalc to the claimed receive.
  const exactRecomputes = (r) => {
    // Audit 479 strict types: exact amounts are real numbers.
    // Decimal strings rank as estimates; hex/exponent/string
    // fees never verify exact. The row must name its coin and
    // agree with the caller's bound quote where one is given.
    // A bound coin must be named and matched by the row; with no
    // bound, a legacy exact row naming no coin still recomputes
    // on its own pay/price (mixed-coin check below still applies).
    if (bound.coin != null && (typeof r.coin !== 'string' || !r.coin.trim())) return false;
    if (r.coin !== undefined && r.coin !== null && (typeof r.coin !== 'string' || !r.coin.trim())) return false;
    if (hasBound && !rowMatchesBoundQuote(r, bound)) return false;
    const pay = ccStrictNumber(r.payCad); const price = ccStrictNumber(r.priceCad);
    const receive = ccStrictNumber(r.receiveCoin);
    if (pay === null || pay <= 0 || price === null || price <= 0 || receive === null || receive <= 0) return false;
    if ([r.feePct, r.fixedFeeCad, r.spreadPct, r.networkFeeCoin].some((v) => ccStrictNumber(v) === null)) return false;
    const minFee = r.minFeeCad === undefined || r.minFeeCad === null ? null : ccStrictNumber(r.minFeeCad);
    if (r.minFeeCad !== undefined && r.minFeeCad !== null && minFee === null) return false;
    const calc = buyCalc({ payCad: pay, priceCad: price, providerFeePct: r.feePct,
      fixedFeeCad: r.fixedFeeCad, spreadPct: r.spreadPct,
      networkFeeCoin: r.networkFeeCoin, minFeeCad: minFee, coin: r.coin || '' });
    return calc.ok && Math.abs(calc.receiveCoin - receive)
      <= Math.max(1e-8, calc.receiveCoin * 1e-6);
  };
  const rows = rowsIn
    .filter((r) => r && typeof r === 'object' && !Array.isArray(r))
    .map((r) => ({ ...r,
      provider: typeof r.provider === 'string' && r.provider.trim() ? r.provider.trim() : 'unknown provider',
      coin: typeof r.coin === 'string' && r.coin.trim() ? r.coin.trim().toUpperCase() : null,
      receiveCoin: validCad(r.receiveCoin),
      // Audit 482: exact only for fetched-evidence provenance,
      // never caller/internal/unstated, never estimateOnly.
      exactReceive: r.stale !== true && (r.stale === undefined || typeof r.stale === 'boolean')
        && r.boundProvenance === 'fetched-evidence'
        && ccExactBlockerReasons(r).length === 0 // audit 483 estimate/negation/exclusion strips exact
        && r.exactReceive === true && r.evidenceBound === true && Array.isArray(r.unknownFees) && r.unknownFees.length === 0 && r.unknownFees.every((u) => typeof u === 'string')
    // Audit 476: exact fields must be valid amounts — a boolean
    // fee (Number(false)===0) faked an exact $0-fee quote that
    // won as "best exact amount received".
    && [r.feePct, r.fixedFeeCad, r.spreadPct, r.networkFeeCoin].every((v) => validCad(v) !== null)
    && validCad(r.receiveCoin) !== null && validCad(r.receiveCoin) > 0
    && exactRecomputes(r)
    && !/assumed|unknown/i.test(String(r.spreadNote || '')) }));
  // Audit 478: belowMinimum must be boolean when present —
  // 'true' string slipped past !== true and routed a below-
  // minimum row; 'false' string is not boolean false either.
  const ok = rows.filter((r) => r.ok === true
    && (!hasBound || rowMatchesBoundQuote(r, bound)) // audit 481: bound price also requires the row's own price
    && (r.belowMinimum === undefined || r.belowMinimum === false)
    && !(validCad(r.minPurchaseCad) !== null && validCad(r.minPurchaseCad) > 0 && validCad(r.payCad) !== null && validCad(r.payCad) < validCad(r.minPurchaseCad)) && validCad(r.receiveCoin) !== null && validCad(r.receiveCoin) > 0);
  if (!ok.length) return null;
  // Audit 475/476: rows are comparable only when EVERY ok row
  // carries the same valid payCad. Mixed amounts rejected, and
  // a null/invalid payCad row (bigger receive for an unknown,
  // presumably bigger, pay) no longer wins by receive alone.
  // Rows carrying no payCad at all are legacy internal rows
  // (amount unknown, receive-only ranking). Once any ok row
  // carries payCad, every ok row must carry the same valid
  // amount: an explicit null/invalid/absent payCad beside a
  // priced row is a bigger-receive-for-unknown-amount launder.
  const anyPay = ok.some((r) => r.payCad !== undefined);
  if (anyPay && ok.some((r) => validCad(r.payCad) === null || validCad(r.payCad) <= 0)) return null;
  const payValues = [...new Set(ok.map((r) => validCad(r.payCad)).filter((v) => v !== null))];
  if (payValues.length > 1) return null;
  // Audit 477 same-coin only: 0.01 BTC vs 1 SOL receive amounts
  // are incomparable units; mixed-coin rows never rank together.
  // Once any ok row names a coin, every ok row must name the same.
  if (ok.some((r) => r.coin) && (ok.some((r) => !r.coin)
    || new Set(ok.map((r) => r.coin)).size > 1)) return null;
  // Audit 472 (small buy): receive-only ranking picked an
  // unknown-minimum route at 13 CAD over Kraken (known 12.50 CAD
  // minimum, pay clears it) -- checkout may reject the unknown-min
  // route outright, so its estimated receive is not comparable.
  // Audit 473: the 2x-floor window was too narrow — a ~26 CAD
  // unknown-minimum estimate could outrank a known-minimum-ok row
  // and die at checkout. For every small buy (<50 CAD) a
  // known-minimum-ok row outranks an unknown-minimum estimate; an
  // exact live quote proves its own minimum and is never demoted.
  // Normal amounts (200 CAD) rank by receive as before. When no
  // known-minimum-ok row exists on a small buy, the picked unknown
  // row carries the explicit checkout-reject risk in pickedWhy.
  const payCad = payValues[0] ?? null;
  const unknownText = (r, label) => Array.isArray(r.unknownFees) && r.unknownFees.some((u) => {
    const t = String(u);
    // Either word order: "minimum fee unknown" and "unknown
    // minimum fee" (audit 475), plus a bare unknown-list entry.
    return new RegExp(`(?:unknown|unpublished)\\s+(?:\\w+\\s+){0,2}${label}|${label}[^.;()]{0,30}(?:unknown|unpublished)`, 'i').test(t)
      || t.trim().toLowerCase() === label;
  });
  const knownMinOk = (r) => validCad(r.minPurchaseCad) !== null && validCad(r.minPurchaseCad) > 0
    && payCad !== null && payCad >= validCad(r.minPurchaseCad)
    && !unknownText(r, 'minimum purchase');
  const unknownMin = (r) => !knownMinOk(r) && r.exactReceive !== true
    && (validCad(r.minPurchaseCad) === null || unknownText(r, 'minimum purchase'));
  const smallBuy = payCad !== null && payCad < 50;
  // Audit 474/475: unknown minimum FEE is its own tier input
  // beside unknown minimum purchase. Every snapshot provider has
  // minFeeCad null, so a known-min-purchase small buy silently
  // carried an unpublished minimum fee that can floor the
  // receive at checkout. A published min fee earns tier credit
  // ONLY when the row's receive recomputes with it (audit 475:
  // a claimed $20 fee on a $30 buy whose receive ignored it
  // outranked honest rows); ''/false/-5 are unknown, not $0.
  const minFeeRecomputes = (r) => {
    const minFee = validCad(r.minFeeCad);
    if (minFee === null || payCad === null || minFee >= payCad) return false;
    const price = validCad(r.priceCad);
    const feePct = validCad(r.feePct); const fixed = validCad(r.fixedFeeCad);
    const spread = validCad(r.spreadPct); const network = validCad(r.networkFeeCoin);
    if (price !== null && price > 0 && feePct !== null && fixed !== null
      && spread !== null && network !== null) {
      const calc = buyCalc({ payCad, priceCad: price, providerFeePct: feePct,
        fixedFeeCad: fixed, spreadPct: spread, networkFeeCoin: network,
        minFeeCad: minFee, coin: r.coin || '' });
      return calc.ok && Math.abs(calc.receiveCoin - Number(r.receiveCoin))
        <= Math.max(1e-8, calc.receiveCoin * 1e-6);
    }
    // Audit 476: min-fee tier credit is recompute-only. The
    // price-only implied-net bound and the plausible-fee
    // fallback (minFee <= half of pay) let a no-priceCad row
    // claiming a $15 minimum fee with an inflated receive win
    // the known-fee tier with nothing recomputing. Without the
    // full fee fields to recompute buyCalc exactly, the fee is
    // unpublished for tier purposes.
    return false;
  };
  const unknownMinFee = (r) => r.exactReceive !== true
    && (validCad(r.minFeeCad) === null || !minFeeRecomputes(r)
      || unknownText(r, 'minimum fee'));
  // Audit 475 materiality, not a <50 cliff: exactly $50 used to
  // warn nothing. An unpublished minimum fee (plausible ceiling
  // ~$5 CAD: MoonPay up to $3.99, Ramp EUR 2.49) is material
  // when it could exceed the row's known fee by >0.5% of pay;
  // at $200 the known % fee already clears the ceiling, so
  // ranking/warnings stay unchanged there. Rows with no fee
  // fields to judge from are material up to $100.
  const PLAUSIBLE_MIN_FEE_CAD = 5;
  const minFeeMaterial = (r) => {
    if (!unknownMinFee(r) || payCad === null) return false;
    const feePct = validCad(r.feePct); const fixed = validCad(r.fixedFeeCad);
    // Audit 476: no fee fields is not materiality-free past
    // $100 — a plausible $5 minimum fee on a $150-$900 buy is
    // still >0.5% of pay. Unknown fields judge as known fee 0
    // in the same formula instead of a $100 cliff.
    const knownFee = (feePct === null ? 0 : payCad * feePct / 100)
      + (fixed === null ? 0 : fixed);
    return PLAUSIBLE_MIN_FEE_CAD - knownFee > Math.max(0.25, payCad * 0.005);
  };
  const smallNearKnownMin = smallBuy && ok.some(knownMinOk)
    && ok.some((r) => unknownMin(r));
  const materialKnownMinFee = ok.some((r) => !unknownMinFee(r))
    && ok.some((r) => minFeeMaterial(r));
  const minTier = (r) => (smallNearKnownMin && unknownMin(r) ? 1 : 0)
    + (materialKnownMinFee && minFeeMaterial(r) ? 1 : 0);
  ok.sort((a, b) => (Number(b.exactReceive === true) - Number(a.exactReceive === true))
    || (minTier(a) - minTier(b)) || (b.receiveCoin - a.receiveCoin));
  const best = ok[0];
  const minFeeWhy = (r) => (minFeeMaterial(r)
    ? `minimum fee unpublished for ${r.provider}: no exact CAD minimum fee is published, so checkout may apply a minimum fee (plausible up to ~$${PLAUSIBLE_MIN_FEE_CAD} CAD) that floors the amount received on this $${payCad.toFixed(2)} CAD buy; estimate only, verify exact received at checkout tap; `
    : '');
  const withMinFee = (r, why) => ({ ...r, pickedWhy: minFeeWhy(r) + why,
    ...(minFeeMaterial(r)
      ? { warnings: [...(Array.isArray(r.warnings) ? r.warnings : []),
        `minimum fee unpublished for ${r.provider} (minFeeCad unknown): checkout may apply a minimum fee material on this $${payCad.toFixed(2)} CAD buy; estimate only`] }
      : {}) });
  const direct = ok.find((r) => isDirectDelivery(r.delivery) && (r.exactReceive === true) === (best.exactReceive === true) && minTier(r) === minTier(best));
  if (direct && direct !== best) {
    const shortfallPct = ((best.receiveCoin - direct.receiveCoin) / best.receiveCoin) * 100;
    if (shortfallPct <= preferDirectWithinPct) {
      return withMinFee(direct, `direct to own wallet, within ${shortfallPct.toFixed(2)}% of best rate (${best.provider})${direct.stale === true ? `; stale fee snapshot researched ${direct.researchedAt}, ${direct.ageDays} days old, estimate only, verify at checkout tap, not exact` : ''}`);
    }
  }
  const smallWhy = smallNearKnownMin && knownMinOk(best)
    ? `known minimum purchase $${Number(best.minPurchaseCad).toFixed(2)} CAD cleared at $${payCad.toFixed(2)} CAD, outranks unknown-minimum estimates that checkout may reject on a small buy (<50 CAD); `
    : smallBuy && unknownMin(best)
      ? `checkout-reject risk: minimum purchase in CAD unknown for ${best.provider} on a small buy ($${payCad.toFixed(2)} CAD <50 CAD) and no known-minimum-ok route exists; checkout may reject it or apply a minimum fee, estimate only; ` : '';
  // Wording must not contradict itself: "among known-minimum-ok routes"
  // only when the pick actually is one; the no-known-minimum-ok warning
  // branch says best among unknown-minimum estimates instead.
  const bestWhy = best.exactReceive ? 'best exact amount received'
    : knownMinOk(best) && smallWhy ? 'best estimated amount received among known-minimum-ok routes (unknown fees, not exact)'
      : smallWhy ? 'best estimated amount received among unknown-minimum routes, none known-minimum-ok (unknown fees, not exact)'
        : best.stale === true ? `best estimated amount received (stale fee snapshot researched ${best.researchedAt}, ${best.ageDays} days old; estimate only, verify at checkout tap, not exact)`
          : 'best estimated amount received (unknown fees, not exact)';
  return withMinFee(best, smallWhy + bestWhy);
}


/* ---- exact-receive trust (audit457) ----
 * A caller row is never trusted for exactness: self-consistent
 * arithmetic (even zero fee/spread on a known provider's official
 * domain) only proves the row adds up, not that the provider quoted
 * it. buildCcPlan therefore recomputes every row from
 * rankProviders/provider metadata (snapshot numbers, estimate-only)
 * and keeps a caller row's own numbers as exact ONLY when fetched
 * evidence binds it: an https page on that provider's official
 * domain, fetched fresh, whose one segment names provider + coin +
 * CAD + pay + price + receive + each fee component (zero components
 * explicitly zero/free for that component), arithmetic recomputing.
 * Anything else is stripped to the internal estimate row. */
function boundedToken(seg, v) {
  const raw = String(v).replace(/[$,]/g, '').trim();
  const variants = new Set([raw]);
  if (/^\d+\.\d+$/.test(raw)) variants.add(raw.replace(/0+$/, '').replace(/\.$/, ''));
  if (/^\d+$/.test(raw)) variants.add(`${raw}.0`);
  return [...variants].some((f) => f && new RegExp(`(?<![0-9.])${f.replace('.', '\\.')}(?![0-9]|\\.[0-9])`).test(seg));
}
const ZERO_COMPONENT = {
  feePct: [/\bprovider fee\b[^.;|\n]{0,24}\b(?:0(?:\.0+)?|free|zero|none)\b/i, /\bno provider fee\b/i, /(?<!\bfee\s)\bfree provider fee\b/i],
  fixedFeeCad: [/\bfixed fee\b[^.;|\n]{0,24}\b(?:0(?:\.0+)?|free|zero|none)\b/i, /\bno fixed fee\b/i, /(?<!\bfee\s)\bfree fixed fee\b/i],
  spreadPct: [/\bspread\b[^.;|\n]{0,24}\b(?:0(?:\.0+)?|free|zero|none|no spread)\b/i, /\bno spread\b/i],
  networkFeeCoin: [/\b(?:network|withdrawal|withdraw) fee\b[^.;|\n]{0,24}\b(?:0(?:\.0+)?|free|zero|none)\b/i, /\bno (?:network|withdrawal|withdraw) fee\b/i, /(?<!\bfee\s)\bfree (?:network|withdrawal|withdraw) fee\b/i],
};
/* Audit 465 (audit-464 rank 1): a nonzero component used to bind on
 * its number appearing ANYWHERE in the segment, so a fabricated
 * fee 9 / spread 8 row became exact when the segment's labelled
 * values contradicted it (provider fee 4.5, spread 1.5) and the
 * 9/8 were rating/score numbers. Every component now binds only
 * label-adjacent: the value must sit right after its label (only
 * connectors between: "provider fee: 4.5%", "spread of 1.5",
 * "network fee 0.001 ETH", "fixed fee is 0.99 CAD") or right
 * before it with a unit ("4.5% provider fee", "0.99 CAD fixed
 * fee"). Assignment is global over the segment: every label
 * occurrence with an adjacent value must take a distinct adjacent
 * number equal to the row value, so a contradicting labelled
 * value (number, or free/zero/none for a nonzero row) rejects the
 * segment even if another occurrence matches, while a chain like
 * "provider fee 4.5% fixed fee 0.99" (each number also sitting
 * before the next label) still binds by its after-label reading.
 * Zero components keep the explicit zero/free forms above, plus
 * the same contradiction check. */
const COMPONENT_LABEL = {
  feePct: /\b(?:provider|card|trading|processing)[- ]fee\b|\bfee\s+(?:percent(?:age)?|pct)\b/gi,
  fixedFeeCad: /\bfixed[- ](?:fee|charge|cost)\b/gi,
  spreadPct: /\b(?:rate\s+|exchange\s+)?spread\b|\bmarkup\b/gi,
  networkFeeCoin: /\b(?:network|withdrawal|withdraw)[- ](?:fee|cost|charge)\b/gi,
};
function labelledOccurrences(seg, key) {
  const occurrences = [];
  const labelRe = new RegExp(COMPONENT_LABEL[key].source, 'gi');
  for (const m of seg.matchAll(labelRe)) {
    const candidates = [];
    const afterStart = m.index + m[0].length;
    const after = seg.slice(afterStart, afterStart + 40);
    // Value right after the label, connectors only between.
    const a = /^\s*(?:[:=]|is|are|was|of|at)?\s*\(?\s*(?:cad\s*)?(\d+(?:\.\d+)?|free|zero|none)\b/i.exec(after);
    if (a) candidates.push({ value: /^\d/.test(a[1]) ? Number(a[1]) : 0, at: afterStart + after.indexOf(a[1]) });
    // Value right before the label, unit required so a bare rating
    // number in front of the label phrase does not count.
    const beforeStart = Math.max(0, m.index - 32);
    const before = seg.slice(beforeStart, m.index);
    const b = /(\d+(?:\.\d+)?)\s*(?:%|percent|pct|cad|eth|btc|sol|usdc|usdt)\s*$/i.exec(before);
    if (b) candidates.push({ value: Number(b[1]), at: beforeStart + b.index });
    // "no provider fee" / "free provider fee" is a labelled zero.
    const z = /\b(no|free|zero)\s*$/i.exec(before);
    if (z) candidates.push({ value: 0, at: beforeStart + z.index });
    if (candidates.length) occurrences.push(candidates);
  }
  return occurrences;
}
function componentsBound(seg, row, components) {
  const occurrences = [];
  for (const key of components) {
    const want = Number(row[key]);
    const occ = labelledOccurrences(seg, key);
    if (!occ.length) {
      // No adjacent labelled value: only an explicit zero form binds.
      if (!(want === 0 && ZERO_COMPONENT[key].some((re) => re.test(seg)))) return false;
      continue;
    }
    for (const candidates of occ) {
      occurrences.push(candidates.filter((c) => Math.abs(c.value - want) <= 1e-12));
    }
  }
  // Every labelled occurrence must take a distinct adjacent number
  // equal to its row value (backtracking; occurrences are few).
  occurrences.sort((x, y) => x.length - y.length);
  const used = new Set();
  const assign = (i) => i >= occurrences.length
    || occurrences[i].some((c) => {
      if (used.has(c.at)) return false;
      used.add(c.at);
      const ok = assign(i + 1);
      if (!ok) used.delete(c.at);
      return ok;
    });
  return assign(0);
}
function evidenceBoundRow(row, meta, { coin, payCad, priceCad, fetchedEvidence, nowMs }) {
  if (!Array.isArray(fetchedEvidence) || !fetchedEvidence.length) return false;
  if (row.stale === true || !Array.isArray(row.unknownFees) || row.unknownFees.length
    || !row.unknownFees.every((u) => typeof u === 'string')) return false;
  if (/assumed|unknown/i.test(String(row.spreadNote || ''))) return false;
  const components = ['feePct', 'fixedFeeCad', 'spreadPct', 'networkFeeCoin'];
  if (components.some((k) => ccStrictNumber(row[k]) === null)) return false; // audit 479 strict decimal types
  for (const page of fetchedEvidence) {
    let url;
    try { url = new URL(String(page?.url || page?.source || '')); } catch { continue; }
    if (url.protocol !== 'https:') continue;
    const host = url.hostname.toLowerCase();
    if (host !== meta.domain && !host.endsWith(`.${meta.domain}`)) continue;
    if (!checkOfficialDomain(host).ok) continue;
    const at = Date.parse(String(page.at || page.fetchedAt || page.checkedAt || ''));
    if (!Number.isFinite(at) || at - nowMs > 60_000 || nowMs - at > 15 * 60_000) continue;
    const text = String(page.text || '')
      .split('\n').filter((l) => !/^HTTP \d+ |Fetched:|source: https?:/i.test(l)).join('\n')
      .replace(/https?:\/\/\S+/gi, ' ').replace(/[$,]/g, '');
    const segments = text.split(/\n|;|\||(?<=[a-z])\.\s+(?=[A-Z])/).map((x) => x.trim()).filter(Boolean);
    const bound = segments.some((seg) =>
      new RegExp(`\\b${meta.name}\\b`, 'i').test(seg)
      && new RegExp(`\\b${coin}\\b`, 'i').test(seg)
      && /\bCAD\b/i.test(seg)
      && /\b(?:pay|receive|price|quote|buy|fee)\b/i.test(seg)
      && !/\b(?:unavailable|not available|discontinued|example|minimum|up to|volume|ath|users|sample|illustrative|hypothetical|demo|simulated|historical|does not offer|no longer offers?|not offered|not supported|unsupported|excluded|no card|interac only)\b/i.test(seg)
      && boundedToken(seg, payCad) && boundedToken(seg, priceCad) && boundedToken(seg, row.receiveCoin)
      && componentsBound(seg, row, components));
    if (bound) return true;
  }
  return false;
}
function sanitizeCcRows(rows, { coin, payCad, priceCad, fetchedEvidence, nowMs }) {
  const internal = new Map(rankProviders({ coin, payCad, priceCad, cardOnly: false, now: () => new Date(nowMs) }).map((r) => [r.provider, r]));
  return rows.map((row) => {
    if (!row || typeof row !== 'object') return row;
    const meta = PROVIDERS.find((p) => p.name === row.provider);
    const internalRow = internal.get(row.provider) || null;
    if (row.ok === true && meta && internalRow?.belowMinimum !== true
      && ccExactBlockerReasons(row).length === 0 // audit 483 never stamp exact over estimate/exclusion
      && evidenceBoundRow(row, meta, { coin, payCad, priceCad, fetchedEvidence, nowMs })) {
      // Stamp the bound quote so pickRoute can recompute exact.
      const { estimateOnly: _dropEstimate, ...rest } = row;
      return { ...rest, coin, payCad, priceCad, boundProvenance: 'fetched-evidence', exactReceive: true, evidenceBound: true, unknownFees: [] }; // audit 481/482 fetched-evidence is the only exact stamp
    }
    if (internalRow) {
      // Internal generated row: numbers unchanged. A caller row that
      // differs (fabricated zero fee/spread included) is replaced by
      // the recomputed snapshot estimate, never kept as exact.
      const differs = !row.ok || !internalRow.ok
        || ['feePct', 'fixedFeeCad', 'spreadPct', 'networkFeeCoin', 'minFeeCad', 'receiveCoin']
          .some((k) => Number(row[k]) !== Number(internalRow[k]));
      const staleFields = row.stale === true && !internalRow.stale
        ? { stale: true, researchedAt: row.researchedAt, ageDays: row.ageDays, warning: row.warning, estimateOnly: true } : {};
      if (!differs && row.exactReceive !== true) {
        return { ...internalRow, exactReceive: false, evidenceBound: false, ...staleFields,
          ...(internalRow.ok && staleFields.stale ? { unknownFees: [...(internalRow.unknownFees || []), ...(row.warning ? [row.warning] : [])] } : {}) };
      }
      return { ...internalRow, ...staleFields, exactReceive: false, evidenceBound: false,
        ...(internalRow.ok ? { unknownFees: [...(internalRow.unknownFees || []),
          ...(staleFields.stale && row.warning ? [row.warning] : []),
          'caller-supplied fee/receive row not evidence-bound; recomputed from provider snapshot, estimate only'] } : {}) };
    }
    // No internal row to recompute from: caller numbers survive only
    // as a labelled estimate, exact stripped.
    return { ...row, exactReceive: false, evidenceBound: false, estimateOnly: true, boundProvenance: 'caller-unverified',
      unknownFees: [...(Array.isArray(row.unknownFees) ? row.unknownFees : []),
        'unverified: caller-supplied row, no fetched evidence binding and no provider snapshot row; estimate only'] };
  });
}

/**
 * Build a run plan (dry-run default). Pure given prices/rows, so it
 * is testable offline; runCcScript fetches live inputs.
 */
export function buildCcPlan({ coin, payCad, address = null, network = null, priceCad, priceSource, fetchedAt, rows, swapTo = null, preferDirectWithinPct, fetchedEvidence = null, now = null } = {}) {
  // No bare defaults: a plan without explicit coin, amount, fresh
  // price and provider rows is refused, never BTC/$100 with steps done.
  const c = String(coin || '').toUpperCase();
  const planErrors = [];
  if (!c) planErrors.push('coin required (no BTC default)');
  if (!(Number(payCad) > 0)) planErrors.push('payCad must be a positive CAD amount (no $100 default)');
  if (!(Number(priceCad) > 0)) planErrors.push('fresh positive priceCad required');
  if (!priceSource || !fetchedAt) planErrors.push('price source and fetchedAt required');
  if (fetchedAt && !Number.isFinite(Date.parse(fetchedAt))) planErrors.push('price fetchedAt is not a real time; re-quote live');
  else if (fetchedAt && Math.abs(Date.now() - Date.parse(fetchedAt)) > 10 * 60_000) planErrors.push('price is stale (>10 min); re-quote live');
  if (!Array.isArray(rows) || !rows.length) planErrors.push('provider rows required (quote first)');
  if (Array.isArray(rows)) for (const r of rows) {
    if (!r?.ok) continue;
    if (!(Number(r.receiveCoin) > 0)) { planErrors.push(`provider row ${r.provider || '?'} claims ok with no receive amount`); continue; }
    const meta = PROVIDERS.find((p) => p.name === r.provider);
    if (!meta) { planErrors.push(`provider row ${r.provider || '?'} is not a known provider`); continue; }
    if (r.domain !== meta.domain) planErrors.push(`provider row ${r.provider} domain ${r.domain} is not official ${meta.domain}`);
    if (r.coin !== undefined && r.coin !== null
      && (typeof r.coin !== 'string' || r.coin.trim().toUpperCase() !== c)) planErrors.push(`provider row ${r.provider} coin mismatch`);
    if (Array.isArray(meta.coins) && !meta.coins.includes(c)) planErrors.push(`provider row ${r.provider} does not support ${c}`);
    // Audit 479: bound fields are strict numbers — "0x1e" is not $30.
    if (r.payCad != null && (ccStrictNumber(r.payCad) === null || r.payCad !== Number(payCad))) planErrors.push(`provider row ${r.provider} pay amount mismatch`);
    if (r.priceCad != null && (ccStrictNumber(r.priceCad) === null || r.priceCad !== Number(priceCad))) planErrors.push(`provider row ${r.provider} price mismatch`);
    if (r.unknownFees !== undefined && (!Array.isArray(r.unknownFees)
      || !r.unknownFees.every((u) => typeof u === 'string'))) planErrors.push(`provider row ${r.provider} unknownFees is not an explicit list`);
    const calc = buyCalc({ payCad, priceCad, providerFeePct: r.feePct, fixedFeeCad: r.fixedFeeCad,
      spreadPct: r.spreadPct, networkFeeCoin: r.networkFeeCoin, minFeeCad: r.minFeeCad ?? null, coin: c });
    if (!calc.ok) { planErrors.push(`provider row ${r.provider} does not recompute: ${calc.error}`); continue; }
    const tol = Math.max(1e-8, calc.receiveCoin * 1e-6);
    if (Math.abs(calc.receiveCoin - Number(r.receiveCoin)) > tol) {
      planErrors.push(`provider row ${r.provider} receive ${r.receiveCoin} does not recompute (exact ${calc.exact.receiveCoin})`);
    }
    if (r.exact?.receiveCoin && Math.abs(Number(r.exact.receiveCoin) - calc.receiveCoin) > tol) {
      planErrors.push(`provider row ${r.provider} exact receive does not recompute`);
    }
  }
  if (planErrors.length) {
    return { kind: 'cc-run-plan', version: 1, ok: false, coin: c || null, payCad: Number(payCad) || null,
      network: network || null, address, priceCad: priceCad ?? null, priceSource: priceSource ?? null,
      fetchedAt: fetchedAt ?? null, ranking: Array.isArray(rows) ? rows.map((r) => (r && typeof r === 'object' ? { ...r, exactReceive: false, evidenceBound: false } : r)) : [], route: null, checkout: null,
      swapLeg: null, steps: CC_STEPS.map((s, i) => ({ n: i + 1, step: s, state: 'pending' })),
      warnings: planErrors, errors: planErrors, dryRun: true };
  }
  const nowMs = Number.isFinite(Number(now)) && now !== null ? Number(now) : Date.now();
  const ranking = sanitizeCcRows(rows || [], { coin: c, payCad: Number(payCad), priceCad: Number(priceCad), fetchedEvidence, nowMs });
  const route = pickRoute(ranking, { preferDirectWithinPct, coin: c, payCad: Number(payCad), priceCad: Number(priceCad) });
  const warnings = [];
  let addressCheck = null;
  if (address) {
    addressCheck = validateCoinAddress(c, address, network);
    if (!addressCheck.ok) warnings.push(`ADDRESS PROBLEM: ${addressCheck.error}`);
    else if (addressCheck.warnings?.length) warnings.push(...addressCheck.warnings);
  } else {
    warnings.push('No destination address yet: give your own wallet address for this coin/network before checkout.');
  }
  const domainCheck = route ? checkOfficialDomain(route.domain) : null;
  if (route && !domainCheck.ok) warnings.push(`DOMAIN WARNING: ${domainCheck.warning}`);
  // Stale fee snapshot is a warning note, never a hard blocker: the
  // REAL prepare still goes to the owner's tap, estimate-labelled.
  if (Array.isArray(route?.warnings)) warnings.push(...route.warnings);
  if (route?.stale) warnings.push(`STALE FEE SNAPSHOT (blocker-note, not a hard block): ${route.warning || `fees researched ${route.researchedAt} (${route.ageDays} days old); estimate only, verify exact coin received at checkout tap before confirming`}`);
  const providerMeta = route ? PROVIDERS.find((p) => p.name === route.provider) : null;
  if ((address && addressCheck && !addressCheck.ok) || (route && domainCheck && !domainCheck.ok)) {
    return { kind: 'cc-run-plan', version: 1, ok: false, coin: c, payCad: Number(payCad),
      network: network || null, address, priceCad, priceSource, fetchedAt,
      ranking, route: null, checkout: null, swapLeg: null,
      steps: CC_STEPS.map((s, i) => ({ n: i + 1, step: s, state: 'pending' })),
      warnings, errors: warnings, dryRun: true };
  }
  return {
    kind: 'cc-run-plan', version: 1,
    coin: c, payCad: Number(payCad), network: network || addressCheck?.network || null,
    address: addressCheck?.ok ? addressCheck.address : address,
    addressShort: addressCheck?.short || null,
    priceCad, priceSource, fetchedAt,
    ranking, route,
    checkout: route ? {
      provider: route.provider, domain: route.domain,
      url: `https://www.${route.domain}`,
      domainVerified: domainCheck?.ok === true,
      delivery: route.delivery, kyc: route.kyc || providerMeta?.kyc || null,
      fields: [
        { field: 'coin', value: c }, { field: 'amountCad', value: Number(payCad) },
        { field: 'destinationAddress', value: addressCheck?.ok ? addressCheck.address : address },
        ...(network ? [{ field: 'network', value: network }] : []),
        { field: 'card', value: '[you fill from vault at checkout; never logged]' },
      ],
      // Prepared-for-your-tap only: no browser driver opens, drives
      // or fills checkout (not live-proven, never claimed). The
      // script prepares order/quote/checkpoint; the owner opens the
      // official domain and fills/confirms/KYC/bank.
      preparedForTap: [
        'order/quote/checkpoint prepared: coin, CAD amount, own-wallet address and network above, official domain lookalike-checked',
        'compare the live checkout quote against this plan at your tap: total charged, fees, exact coin received; abort if worse than plan tolerance',
        'card values stay in your vault for you to fill; nothing is entered for you',
      ],
      ownerTap: [
        'open the official domain above yourself and fill coin/amount/address/network + card fields',
        '3DS / bank approval in your banking app',
        'KYC identity steps if the provider asks',
        'final confirm on the checkout screen',
        'wallet signing for any swap/bridge leg',
      ],
      // Prepared field/tap checklist; generic mapping, labelled
      // unverified until seen on a live checkout screen.
      prep: checkoutPrepFor(route.provider),
      urlCheck: validateCheckoutUrl(`https://www.${route.domain}`, route.provider),
    } : null,
    swapLeg: swapTo ? {
      to: String(swapTo).toUpperCase(),
      note: 'After landing verifies: quote on own AMM pool (paper/testnet) or DEX unsigned preview; sign in your wallet.',
    } : null,
    steps: CC_STEPS.map((s, i) => ({ n: i + 1, step: s, state: route && (s === 'quote' || s === 'pick-route') ? 'done' : 'pending' })),
    warnings,
    blockers: [!address ? 'own-wallet address missing: give your own wallet address for this coin/network before checkout' : null, !(network || addressCheck?.network) ? 'network missing: state one network' : null].filter(Boolean),
    dryRun: true,
  };
}

export function formatCcPlan(plan) {
  if (!plan || plan.ok === false) return `CC plan refused: ${(plan?.errors || plan?.warnings || ['invalid plan']).join('; ')}. Nothing quoted, nothing guessed.`;
  const lines = [
    `CC script ${plan.mode === 'real' ? 'REAL (prepare to your tap; nothing submitted yet)' : plan.mode === 'dry' ? 'DRY RUN' : 'QUOTE (nothing submitted)'}: $${plan.payCad} CAD -> ${plan.coin}${plan.network ? ` on ${plan.network}` : ''}${plan.addressShort ? ` to ${plan.addressShort}` : ''}`,
    ...(plan.blockers?.length ? [`BLOCKER: ${plan.mode === 'real' ? 'REAL run blocked only on' : 'checkout blocked only on'}: ${plan.blockers.join('; ')}. Give that and it goes straight to checkout prep, no simulation.`] : []),
    ...(plan.mode === 'real' && !plan.blockers?.length ? ['Next is your tap only: open the official checkout above, confirm coin/amount/address/network match this plan, then bank/KYC/final confirm. After that give the tx hash and landing verifies against actual amount.'] : []),
    `spot $${plan.priceCad} CAD (${plan.priceSource} @ ${plan.fetchedAt})`,
    ...(plan.address ? [`Destination (own wallet, eyeball every character): ${plan.address}${plan.network ? ` on ${plan.network}` : ''}`] : []),
  ];
  for (const r of plan.ranking || []) {
    lines.push(r.ok
      ? `  ${r.provider}: receive ${r.receiveCoin} ${plan.coin}${providerRowUncertainty(r, { coin: plan.coin, payCad: plan.payCad, priceCad: plan.priceCad }).verified ? ` (exact ${r.exact?.receiveCoin ?? r.receiveCoin})` : ' (estimate, unknown fees, not exact)'}, fees $${r.feeCad} CAD (${r.feePct}% + fixed) + spread ${r.spreadPct}% + network fee ${r.networkFeeCoin} ${plan.coin}, net $${r.netCad} CAD, effective $${r.effectivePriceCad} CAD/${plan.coin}, total cost ${r.totalCostPct}%, break-even $${r.breakEvenPriceCad} CAD, ${r.delivery}`
      : `  ${r.provider}: ${r.note}`);
  }
  if (plan.route) {
    lines.push(`Picked: ${plan.route.provider} (${plan.route.domain}) receive ${plan.route.receiveCoin} ${plan.coin} — ${plan.route.pickedWhy}`);
    lines.push(`Checkout: ${plan.checkout.url} domain verified: ${plan.checkout.domainVerified}`);
    lines.push(`Prepared for your tap: ${(plan.checkout.preparedForTap || []).join('; ')}`);
    lines.push(`Your tap: ${plan.checkout.ownerTap.join('; ')}`);
    if (plan.checkout.prep) {
      lines.push(`Checkout prep (${plan.checkout.prep.officialDomain}, ${plan.checkout.prep.directToWallet ? 'direct to wallet' : 'custodial then withdraw'}): fields ${plan.checkout.prep.fields.map((f) => f.field).join(', ')}`);
      lines.push(`Field mapping unverified: ${plan.checkout.prep.verification.note} (domains checked ${plan.checkout.prep.verification.domainsCheckedAt})`);
    }
  } else {
    const blockers = (plan.ranking || []).filter((r) => r.belowMinimum === true).map((r) => r.blocker || r.note);
    lines.push(blockers.length ? `No route priced. Minimum blocker: ${blockers.join(' | ')}` : 'No route priced: re-quote live before buying.');
  }
  if (plan.swapLeg) lines.push(`Swap leg after landing: -> ${plan.swapLeg.to}. ${plan.swapLeg.note}`);
  for (const w of plan.warnings) lines.push(`WARNING: ${w}`);
  lines.push(`Steps: ${plan.steps.map((s) => `${s.n}.${s.step}:${s.state}`).join(' ')}`);
  return lines.join('\n');
}

/* ---------------- landing verification ---------------- */

const EVM_NETWORKS = { ethereum: 'ethereum', base: 'base', arbitrum: 'arbitrum', optimism: 'optimism', polygon: 'polygon' };

/**
 * Verify crypto landed: by tx hash when given, else balance read.
 * EVM: JSON-RPC receipt + balance. BTC: mempool.space public API.
 * SOL: public RPC getTransaction/getBalance. Read-only, labelled
 * source+time. Returns evidence suitable for the receipt log.
 */
const TOKEN_CONTRACTS = Object.freeze({
  ethereum: { USDC: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', USDT: '0xdac17f958d2ee523a2206206994597c13d831ec7' },
  base: { USDC: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913' },
  arbitrum: { USDC: '0xaf88d065e77c8cc2239327c5edb3a432268e5831', USDT: '0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9' },
  optimism: { USDC: '0x0b2c639c533813f4aa9d7837caf62653d097ff85', USDT: '0x94b008aa00579c1307b0ef2c499ad98a8ce58e58' },
  polygon: { USDC: '0x3c499c542cef5e3811e1192ce70d8cc03d5c3359', USDT: '0xc2132d05d31c914a87c6611c10748aeb04b58e8f' },
});
const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

function exactDecimal(units, decimals) {
  const neg = units < 0n; const abs = neg ? -units : units;
  const base = 10n ** BigInt(decimals);
  const whole = abs / base; const frac = String(abs % base).padStart(decimals, '0').replace(/0+$/, '');
  return `${neg ? '-' : ''}${whole}${frac ? `.${frac}` : ''}`;
}
function unitsFromDecimal(value, decimals) {
  const s = String(value ?? '').trim();
  if (!/^\d+(?:\.\d+)?$/.test(s)) return null;
  const [w, f = ''] = s.split('.');
  const units = BigInt(w) * 10n ** BigInt(decimals) + BigInt((f + '0'.repeat(decimals)).slice(0, decimals) || '0');
  // Expected amount below one chain unit floors to zero and dust
  // would pass as meeting it. Fail closed only there; a quote with
  // extra decimals above the unit floors as tolerance.
  if (units === 0n && /[1-9]/.test(s)) return null;
  return units;
}

/** Exact decimal sum as a string (audit 472): floats never sum
 *  wealth. Accepts decimal strings/numbers incl. exponent form;
 *  returns null on any unparseable input instead of rounding. */
export function sumExactDecimals(values) {
  const parts = [];
  for (const v of values ?? []) {
    const m = /^([+-]?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(String(v ?? '').trim());
    if (!m) return null;
    let units = BigInt(m[2] + (m[3] || ''));
    let scale = (m[3] || '').length - Number(m[4] || 0);
    if (scale < 0) { units *= 10n ** BigInt(-scale); scale = 0; }
    if (scale > 36) return null;
    parts.push({ units: m[1] === '-' ? -units : units, scale });
  }
  if (!parts.length) return null; // no legs = unknown, never a claimed 0
  const scale = Math.max(...parts.map((p) => p.scale));
  const total = parts.reduce((s, p) => s + p.units * 10n ** BigInt(scale - p.scale), 0n);
  return exactDecimal(total, scale);
}
/** Chain integer units (sats/lamports) as BigInt, or null when the
 *  API value is not an exact integer (a float/unsafe JSON number
 *  has already lost units; never relabel it exact). */
function chainUnits(v) {
  if (typeof v === 'bigint') return v;
  if (typeof v === 'string' && /^-?\d+$/.test(v.trim())) return BigInt(v.trim());
  if (typeof v === 'number' && Number.isSafeInteger(v)) return BigInt(v);
  return null;
}

export async function verifyLanding({ coin, address, txHash = null, network = null, expectedAmount = null, maxAmount = null, notBefore = null, fetchImpl = globalThis.fetch, now = () => new Date() } = {}) {
  const notBeforeMs = notBefore == null ? null : (Number.isFinite(Number(notBefore)) && Number(notBefore) > 1e11 ? Number(notBefore) : Number.isFinite(Number(notBefore)) && Number(notBefore) > 1e9 ? Number(notBefore) * 1000 : Date.parse(String(notBefore)));
  const timeOk = (txTimeMs) => notBeforeMs == null || (Number.isFinite(notBeforeMs) && Number.isFinite(txTimeMs) && txTimeMs >= notBeforeMs);
  const c = String(coin || '').toUpperCase();
  const at = now().toISOString();
  const bad = (error, extra = {}) => ({
    ok: false, verified: false, coin: c, address, txHash, evidence: 'unverified', confirmed: false,
    error, checkedAt: at, ...extra,
  });
  if (notBefore != null && !Number.isFinite(notBeforeMs)) return bad('notBefore is not a valid time; refusing to verify a landing against a garbage time gate');
  try {
    if (c === 'BTC') {
      if (txHash && !/^[0-9a-f]{64}$/i.test(String(txHash))) return bad('invalid BTC tx hash', { source: 'mempool.space' });
      let tx = null;
      if (txHash) {
        const res = await fetchImpl(`https://mempool.space/api/tx/${txHash}`);
        if (!res.ok) return bad(`mempool.space tx lookup ${res.status}`, { source: 'mempool.space' });
        tx = await res.json();
      }
      const res = await fetchImpl(`https://mempool.space/api/address/${address}`);
      if (!res.ok) return bad(`mempool.space address lookup ${res.status}`, { source: 'mempool.space' });
      const body = await res.json();
      const funded = chainUnits(body?.chain_stats?.funded_txo_sum ?? 0);
      const spent = chainUnits(body?.chain_stats?.spent_txo_sum ?? 0);
      if (funded === null || spent === null) return bad('BTC balance read is not exact integer sats; refusing a float balance', { source: 'mempool.space' });
      const balanceSats = funded - spent;
      if (!txHash) {
        return {
          ok: true, verified: false, coin: c, address, balance: Number(balanceSats) / 1e8,
          balanceExact: exactDecimal(balanceSats, 8), balanceSats: balanceSats.toString(), unit: 'BTC',
          txHash: null, confirmed: null, blockHeight: null,
          explorerUrl: `https://mempool.space/address/${address}`,
          source: 'mempool.space', checkedAt: at, evidence: 'balance-only',
        };
      }
      if (!tx) return bad('transaction not found on mempool.space', { source: 'mempool.space' });
      const confirmed = tx?.status?.confirmed === true;
      const blockHeight = tx?.status?.block_height ?? null;
      const confirmations = Number.isFinite(Number(tx?.status?.confirmations)) ? Number(tx.status.confirmations)
        : confirmed && Number.isFinite(Number(blockHeight)) ? 1 : 0;
      if (!confirmed || confirmations < 1) return bad('BTC transaction is unconfirmed', { source: 'mempool.space', confirmations: 0 });
      const txTimeMs = Number(tx?.status?.block_time) > 0 ? Number(tx.status.block_time) * 1000 : null;
      if (!timeOk(txTimeMs)) return bad('BTC transaction predates this buy (notBefore); an old tx cannot verify a new landing', { source: 'mempool.space' });
      const outs = Array.isArray(tx?.vout) ? tx.vout : [];
      const hit = outs.filter((o) => String(o?.scriptpubkey_address || '').toLowerCase() === String(address).toLowerCase());
      // Net credit only: change back from own inputs is not a buy
      // landing (vin 300k from own addr, vout 200k back = -100k).
      const sumSats = (list, get) => list.reduce((sum, o) => {
        const v = chainUnits(get(o) ?? 0);
        return sum === null || v === null ? null : sum + v;
      }, 0n);
      const grossSats = sumSats(hit, (o) => o?.value);
      const ownInputSats = sumSats((Array.isArray(tx?.vin) ? tx.vin : [])
        .filter((v) => String(v?.prevout?.scriptpubkey_address || '').toLowerCase() === String(address).toLowerCase()),
        (v) => v?.prevout?.value);
      if (grossSats === null || ownInputSats === null) return bad('BTC transaction values are not exact integer sats; refusing a float amount', { source: 'mempool.space' });
      const totalSats = grossSats - ownInputSats;
      if (!hit.length || !(totalSats > 0n)) return bad('BTC transaction does not net-credit the stated address', { source: 'mempool.space' });
      if (expectedAmount !== null && expectedAmount !== undefined) {
        const want = unitsFromDecimal(expectedAmount, 8);
        if (want === null || totalSats < want) return bad('BTC transaction amount is below the expected amount', { source: 'mempool.space' });
        if (maxAmount != null) { const cap = unitsFromDecimal(maxAmount, 8); if (cap === null || totalSats > cap) return bad('BTC transaction amount exceeds quoted maximum; unrelated inbound cannot verify this buy', { source: 'mempool.space' }); }
      }
      return {
        ok: true, verified: true, coin: c, address, balance: Number(balanceSats) / 1e8,
        balanceExact: exactDecimal(balanceSats, 8), balanceSats: balanceSats.toString(), unit: 'BTC',
        txHash, confirmed: true, confirmations, matched: { to: true, valueSats: Number(totalSats), valueSatsExact: totalSats.toString() }, blockHeight, actualAmount: Number(totalSats) / 1e8, actualAmountExact: exactDecimal(totalSats, 8), txTime: txTimeMs ? new Date(txTimeMs).toISOString() : null,
        explorerUrl: `https://mempool.space/tx/${txHash}`,
        source: 'mempool.space', checkedAt: at, evidence: 'live',
      };
    }
    if (c === 'SOL') {
      const rpc = 'https://api.mainnet-beta.solana.com';
      const call = async (method, params) => {
        const res = await fetchImpl(rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
        const body = await res.json();
        if (body?.error) throw new Error(body.error.message || method);
        return body.result;
      };
      const bal = await call('getBalance', [address]);
      const balanceLamports = chainUnits(bal?.value ?? 0);
      if (!txHash) {
        if (balanceLamports === null) return bad('SOL balance read is not exact integer lamports; refusing a float balance', { source: rpc });
        return {
          ok: true, verified: false, coin: c, address, balance: Number(balanceLamports) / 1e9,
          balanceExact: exactDecimal(balanceLamports, 9), balanceLamports: balanceLamports.toString(), unit: 'SOL',
          txHash: null, confirmed: null, slot: bal?.context?.slot ?? null,
          explorerUrl: `https://solscan.io/account/${address}`,
          source: rpc, checkedAt: at, evidence: 'balance-only',
        };
      }
      if (!/^[1-9A-HJ-NP-Za-km-z]{40,100}$/.test(String(txHash))) return bad('invalid SOL transaction signature', { source: rpc });
      const tx = await call('getTransaction', [txHash, { maxSupportedTransactionVersion: 0 }]);
      if (!tx) return bad('SOL transaction not found', { source: rpc });
      if (tx.meta?.err) return bad('SOL transaction failed on chain', { source: rpc });
      const keys = tx?.transaction?.message?.accountKeys;
      const loaded = tx?.meta?.loadedAddresses || {};
      const keyList = [
        ...(Array.isArray(keys) ? keys.map((k) => (typeof k === 'string' ? k : k?.pubkey)) : []),
        ...(Array.isArray(loaded.writable) ? loaded.writable : []),
        ...(Array.isArray(loaded.readonly) ? loaded.readonly : []),
      ];
      let deltaLamports = null;
      if (!keyList.length || !Array.isArray(tx?.meta?.preBalances) || !Array.isArray(tx?.meta?.postBalances)) {
        return bad('SOL transaction has no account/balance proof of credit to the stated address', { source: rpc });
      }
      {
        const idx = keyList.indexOf(address);
        if (idx < 0) return bad('SOL transaction does not include the stated address', { source: rpc });
        const post = chainUnits(tx.meta.postBalances[idx] ?? 0);
        const pre = chainUnits(tx.meta.preBalances[idx] ?? 0);
        if (post === null || pre === null) return bad('SOL transaction balances are not exact integer lamports; refusing a float amount', { source: rpc });
        deltaLamports = post - pre;
        if (!(deltaLamports > 0n)) return bad('SOL transaction does not credit the stated address', { source: rpc });
        if (expectedAmount !== null && expectedAmount !== undefined) {
          const want = unitsFromDecimal(expectedAmount, 9);
          if (want === null || deltaLamports < want) return bad('SOL transaction amount is below the expected amount', { source: rpc });
          if (maxAmount != null) { const cap = unitsFromDecimal(maxAmount, 9); if (cap === null || deltaLamports > cap) return bad('SOL transaction amount exceeds quoted maximum; unrelated inbound cannot verify this buy', { source: rpc }); }
        }
      }
      let slot = tx?.slot ?? bal?.context?.slot ?? null;
      let confirmations = 0;
      try {
        const slotNow = await call('getSlot', []);
        if (Number.isFinite(Number(slotNow)) && Number.isFinite(Number(tx?.slot))) confirmations = Math.max(0, Number(slotNow) - Number(tx.slot) + 1);
      } catch { /* signature slot alone is not confirmation */ }
      if (confirmations < 1) return bad('SOL transaction confirmation is not verified', { source: rpc, slot });
      const txTimeMs = Number(tx?.blockTime) > 0 ? Number(tx.blockTime) * 1000 : null;
      if (!timeOk(txTimeMs)) return bad('SOL transaction predates this buy (notBefore); an old tx cannot verify a new landing', { source: rpc, slot });
      return {
        ok: true, verified: true, coin: c, address,
        balance: balanceLamports === null ? null : Number(balanceLamports) / 1e9,
        balanceExact: balanceLamports === null ? null : exactDecimal(balanceLamports, 9),
        balanceLamports: balanceLamports === null ? null : balanceLamports.toString(), unit: 'SOL',
        txHash, confirmed: true, confirmations, slot, matched: { to: true, deltaLamports: Number(deltaLamports), deltaLamportsExact: deltaLamports.toString() }, actualAmount: Number(deltaLamports) / 1e9, actualAmountExact: exactDecimal(deltaLamports, 9), txTime: txTimeMs ? new Date(txTimeMs).toISOString() : null,
        explorerUrl: `https://solscan.io/tx/${txHash}`,
        source: rpc, checkedAt: at, evidence: 'live',
      };
    }
    // EVM family (ETH/USDC/USDT on an EVM network). Unknown coin or
    // network refuses: never silently read Ethereum mainnet.
    if (!['ETH', 'USDC', 'USDT'].includes(c)) return bad(`unknown coin ${c || '(none)'} for landing verification; refusing to guess a chain`);
    if ((c === 'USDC' || c === 'USDT') && !network) return bad(`network required for ${c} landing verification; refusing to assume ethereum`);
    const netKey = String(network || 'ethereum').toLowerCase();
    if (!EVM_NETWORKS[netKey]) return bad(`unknown network ${network}; refusing to fall back to ethereum`);
    const chain = EVM_NETWORKS[netKey];
    const check = await checkAddress({ address, chain, fetchImpl, now });
    if (!check.ok) return bad(check.error, { source: DEFAULT_RPC[chain] });
    const explorerBase = EXPLORERS[check.chainId];
    if (!txHash) {
      if (c !== 'ETH') {
        // Native balance is ETH, never relabelled as the token.
        const token = TOKEN_CONTRACTS[chain]?.[c];
        if (!token) return bad(`no known ${c} token contract on ${chain}`, { source: DEFAULT_RPC[chain], chain });
        try {
          const res = await fetchImpl(DEFAULT_RPC[chain], { method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to: token, data: '0x70a08231' + String(check.address).slice(2).toLowerCase().padStart(64, '0') }, 'latest'] }) });
          const body = await res.json();
          if (body?.error || typeof body?.result !== 'string') return bad(`${c} token balance read failed`, { source: DEFAULT_RPC[chain], chain });
          const raw = BigInt(body.result);
          return { ok: true, verified: false, coin: c, address: check.address, balance: Number(raw) / 1e6, unit: c,
            tokenBalanceRaw: raw.toString(), nativeBalance: Number(check.balance), nativeUnit: 'ETH (native)',
            chain, chainId: check.chainId, block: check.block, txHash: null, confirmed: null,
            explorerUrl: check.explorerUrl, source: check.source, checkedAt: at, evidence: 'balance-only' };
        } catch (err) { return bad(`${c} token balance read failed: ${err.message}`, { source: DEFAULT_RPC[chain], chain }); }
      }
      return {
        ok: true, verified: false, coin: c, address: check.address, balance: Number(check.balance), unit: 'ETH (native)',
        chain, chainId: check.chainId, block: check.block, txHash: null, confirmed: null,
        explorerUrl: check.explorerUrl, source: check.source, checkedAt: at, evidence: 'balance-only',
      };
    }
    if (!/^0x[0-9a-f]{64}$/i.test(String(txHash))) return bad('invalid EVM transaction hash', { source: DEFAULT_RPC[chain], chain });
    const rpc = async (method, params = []) => {
      const res = await fetchImpl(DEFAULT_RPC[chain], {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      if (!res.ok) throw new Error(`RPC HTTP ${res.status}`);
      const body = await res.json();
      if (body?.error) throw new Error(body.error.message || method);
      return body?.result ?? null;
    };
    const [receipt, tx, blockHex] = await Promise.all([
      rpc('eth_getTransactionReceipt', [txHash]),
      rpc('eth_getTransactionByHash', [txHash]),
      rpc('eth_blockNumber', []),
    ]);
    if (!receipt) return bad('transaction receipt not found', { source: DEFAULT_RPC[chain], chain });
    if (!tx) return bad('transaction not found', { source: DEFAULT_RPC[chain], chain });
    if (receipt.status !== '0x1') return bad('transaction reverted on chain', { source: DEFAULT_RPC[chain], chain });
    const head = Number(BigInt(blockHex || '0x0'));
    const mined = Number(BigInt(receipt.blockNumber || '0x0'));
    const confirmations = mined > 0 ? Math.max(0, head - mined + 1) : 0;
    if (confirmations < 1) return bad('transaction has no confirmed block yet', { source: DEFAULT_RPC[chain], chain, confirmations: 0 });
    let txTimeMs = null;
    try { const blk = await rpc('eth_getBlockByNumber', [receipt.blockNumber, false]); if (blk?.timestamp) txTimeMs = Number(BigInt(blk.timestamp)) * 1000; } catch { /* no block time: notBefore check below fails closed */ }
    if (!timeOk(txTimeMs)) return bad('transaction predates this buy (notBefore); an old tx cannot verify a new landing', { source: DEFAULT_RPC[chain], chain });
    const to = String(tx.to || '').toLowerCase();
    const addr = String(check.address).toLowerCase();
    if (c === 'ETH') {
      if (to !== addr) return bad('transaction recipient does not match the stated address', { source: DEFAULT_RPC[chain], chain });
      if (String(tx.from || '').toLowerCase() === addr) return bad('transaction is a self-send, not a landing credit', { source: DEFAULT_RPC[chain], chain });
      const valueWei = receipt.value ? BigInt(receipt.value) : BigInt(tx.value || '0x0');
      if (!(valueWei > 0n)) return bad('transaction value is zero', { source: DEFAULT_RPC[chain], chain });
      if (expectedAmount !== null && expectedAmount !== undefined) {
        const want = unitsFromDecimal(expectedAmount, 18);
        if (want === null || valueWei < want) return bad('transaction value is below the expected amount', { source: DEFAULT_RPC[chain], chain });
        if (maxAmount != null) { const cap = unitsFromDecimal(maxAmount, 18); if (cap === null || valueWei > cap) return bad('transaction value exceeds quoted maximum; unrelated inbound cannot verify this buy', { source: DEFAULT_RPC[chain], chain }); }
      }
      return {
        ok: true, verified: true, coin: c, address: check.address, balance: Number(check.balance), unit: 'ETH (native)',
        chain, chainId: check.chainId, block: check.block, txHash, confirmed: true, confirmations,
        matched: { to: true, valueWei: valueWei.toString(), confirmations }, blockHeight: mined, actualAmount: Number(valueWei) / 1e18, actualAmountExact: exactDecimal(valueWei, 18), txTime: txTimeMs ? new Date(txTimeMs).toISOString() : null,
        explorerUrl: `${explorerBase}/tx/${txHash}`, source: check.source, checkedAt: at, evidence: 'live',
      };
    }
    // USDC/USDT: require a Transfer log to the stated address from the real token contract.
    const token = TOKEN_CONTRACTS[chain]?.[c];
    if (!token) return bad(`no known ${c} token contract on ${chain}`, { source: DEFAULT_RPC[chain], chain });
    const logs = Array.isArray(receipt.logs) ? receipt.logs : [];
    let tokenDelta = 0n;
    for (const log of logs) {
      if (String(log?.address || '').toLowerCase() !== token) continue;
      const topics = Array.isArray(log?.topics) ? log.topics : [];
      if (String(topics[0] || '').toLowerCase() !== TRANSFER_TOPIC || topics.length < 3) continue;
      const sender = `0x${String(topics[1] || '').slice(-40)}`.toLowerCase();
      const recipient = `0x${String(topics[2] || '').slice(-40)}`.toLowerCase();
      // Net delta: in minus out in the same tx (self-send / wash
      // in+out with balance 0 is not a landing).
      try {
        const amount = BigInt(log.data || '0x0');
        if (recipient === addr) tokenDelta += amount;
        if (sender === addr) tokenDelta -= amount;
      } catch { /* ignore malformed log */ }
    }
    if (!(tokenDelta > 0n)) return bad(`${c} transfer log does not credit the stated address`, { source: DEFAULT_RPC[chain], chain });
    if (expectedAmount !== null && expectedAmount !== undefined) {
      const want = unitsFromDecimal(expectedAmount, 6);
      if (want === null || tokenDelta < want) return bad(`${c} token delta is below the expected amount`, { source: DEFAULT_RPC[chain], chain });
      if (maxAmount != null) { const cap = unitsFromDecimal(maxAmount, 6); if (cap === null || tokenDelta > cap) return bad(`${c} token delta exceeds quoted maximum; unrelated inbound cannot verify this buy`, { source: DEFAULT_RPC[chain], chain }); }
    }
    let tokenBalance = null;
    try {
      const data = '0x70a08231' + addr.slice(2).padStart(64, '0');
      const balHex = await rpc('eth_call', [{ to: token, data }, 'latest']);
      if (typeof balHex === 'string' && balHex.startsWith('0x')) tokenBalance = BigInt(balHex).toString();
    } catch { /* delta is still proven by the matching Transfer log */ }
    return {
      ok: true, verified: true, coin: c, address: check.address, balance: tokenBalance === null ? null : Number(tokenBalance) / 1e6, unit: c,
      tokenBalanceRaw: tokenBalance, tokenDeltaRaw: tokenDelta.toString(),
      chain, chainId: check.chainId, block: check.block, txHash, confirmed: true, confirmations,
      matched: { to: true, tokenDeltaRaw: tokenDelta.toString(), confirmations }, actualAmount: Number(tokenDelta) / 1e6, actualAmountExact: exactDecimal(tokenDelta, 6), txTime: txTimeMs ? new Date(txTimeMs).toISOString() : null,
      explorerUrl: `${explorerBase}/tx/${txHash}`, source: check.source, checkedAt: at, evidence: 'live',
    };
  } catch (err) {
    return bad(`landing verify failed: ${err.message}`);
  }
}

/* ---------------- resumable run state ---------------- */

/** Stable per-task id so two CC tasks never overwrite one checkpoint file.
 *  Normalized (coin/swapTo upper, network/address lower+trimmed) so case
 *  variants of one task share an id and distinct swap targets never collide. */
export function ccTaskId(args = {}) {
  if (args.taskId && /^[a-zA-Z0-9_-]{1,64}$/.test(String(args.taskId))) return String(args.taskId);
  const key = [
    String(args.coin || '').trim().toUpperCase() || 'no-coin',
    (Number.isFinite(Number(args.payCad)) && Number(args.payCad) > 0 ? Number(args.payCad) : 'no-amount'),
    String(args.address || '').trim().toLowerCase(),
    String(args.network || '').trim().toLowerCase(),
    String(args.swapTo || '').trim().toUpperCase(),
  ].join('|');
  return createHash('sha1').update(key).digest('hex').slice(0, 12);
}
function checkpointPath(dir, taskId = null) {
  return path.join(dir, taskId ? `checkpoint-${taskId}.json` : 'checkpoint.json');
}
/* Checkpoint provenance: a checkpoint binds a verified receipt to the
 * quoted route/provider/savedAt, and its taskId is derivable, so a
 * planted unsigned JSON file must never mint a receipt. Checkpoints
 * are HMAC-SHA256 signed with a local secret (0600 in a 0700 state
 * dir, never logged). Unsigned/tampered/wrong-secret => invalidated.
 * Pre-signing checkpoints on the phone are unsigned and become
 * invalid: the owner re-prepares the real run, nothing is trusted. */
const CHECKPOINT_SIG_FIELD = '_checkpointSig';
function checkpointSecretPath(dir) {
  return path.join(dir, 'checkpoint-secret.key');
}
async function readCheckpointSecret(dir) {
  try {
    const raw = (await fs.readFile(checkpointSecretPath(dir), 'utf8')).trim();
    if (!/^[0-9a-f]{64,}$/i.test(raw)) return null; // planted/short secret is not a secret
    return Buffer.from(raw, 'hex');
  } catch { return null; }
}
async function ensureCheckpointSecret(dir) {
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  await fs.chmod(dir, 0o700).catch(() => {});
  const existing = await readCheckpointSecret(dir);
  if (existing) {
    await fs.chmod(checkpointSecretPath(dir), 0o600).catch(() => {});
    return existing;
  }
  const secret = randomBytes(32);
  try {
    await fs.writeFile(checkpointSecretPath(dir), secret.toString('hex'), { mode: 0o600, flag: 'wx' });
    return secret;
  } catch (err) {
    if (err?.code !== 'EEXIST') throw err;
    const raced = await readCheckpointSecret(dir);
    if (raced) return raced;
    // Existing file is not a valid secret (planted/garbage): replace it.
    await fs.writeFile(checkpointSecretPath(dir), secret.toString('hex'), { mode: 0o600 });
    await fs.chmod(checkpointSecretPath(dir), 0o600).catch(() => {});
    return secret;
  }
}
function signCheckpoint(clean, secret) {
  return createHmac('sha256', secret).update(JSON.stringify(clean)).digest('hex');
}
export async function saveCheckpoint(state, { dir = ccStateDir(), taskId = null } = {}) {
  const secret = await ensureCheckpointSecret(dir);
  const file = checkpointPath(dir, taskId);
  const tmp = `${file}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`;
  // Card/seed/private material never enters a checkpoint, even if a caller
  // passes it, including secret-shaped text inside otherwise ordinary fields.
  const clean = redactDeep(state);
  if (clean && typeof clean === 'object' && !Array.isArray(clean)) delete clean[CHECKPOINT_SIG_FIELD];
  const stored = clean && typeof clean === 'object' && !Array.isArray(clean)
    ? { ...clean, [CHECKPOINT_SIG_FIELD]: signCheckpoint(clean, secret) }
    : clean;
  await fs.writeFile(tmp, JSON.stringify(stored, null, 2), { mode: 0o600 });
  await fs.rename(tmp, file);
  return file;
}
export async function loadCheckpoint({ dir = ccStateDir(), taskId = null } = {}) {
  try {
    const parsed = JSON.parse(await fs.readFile(checkpointPath(dir, taskId), 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const sig = parsed[CHECKPOINT_SIG_FIELD];
    if (typeof sig !== 'string' || !/^[0-9a-f]{64}$/i.test(sig)) return null; // unsigned = planted/legacy
    const secret = await readCheckpointSecret(dir);
    if (!secret) return null;
    const { [CHECKPOINT_SIG_FIELD]: _sig, ...rest } = parsed;
    const expected = Buffer.from(signCheckpoint(rest, secret), 'hex');
    const given = Buffer.from(sig, 'hex');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    return rest;
  } catch { return null; }
}
/** Record one step's one-time submit claim in the checkpoint. Returns false
 *  when that step was already claimed, so a resumed run cannot submit it twice. */
export function claimStepSubmit(state, stepId) {
  if (!state || typeof state !== 'object' || !stepId) return false;
  const submitted = Array.isArray(state.submittedSteps) ? state.submittedSteps : [];
  if (submitted.includes(String(stepId))) return false;
  state.submittedSteps = [...submitted, String(stepId)];
  return true;
}
export async function appendReceipt(record, { dir = ccStateDir() } = {}) {
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, 'receipts.jsonl');
  // Clean a receipt through receiptRecord so no card/seed field or
  // secret-shaped text can ever land in the local receipt log.
  const clean = receiptRecord({
    provider: record?.provider, coin: record?.coin, payCad: record?.payCad,
    receiveCoin: record?.receiveCoin, txHash: record?.txHash, explorerUrl: record?.explorerUrl,
    source: record?.source, quotedAt: record?.quotedAt, feeCad: record?.feeCad,
    priceCad: record?.priceCad, address: record?.address, network: record?.network, at: record?.at,
    verified: record?.evidence === 'live', evidence: record?.evidence,
  });
  if (record?.landing) {
    clean.landing = {
      balance: record.landing.balance, confirmed: record.landing.confirmed, confirmations: record.landing.confirmations,
      source: redactAllSecrets(record.landing.source), checkedAt: record.landing.checkedAt,
      actualAmount: Number.isFinite(Number(record.landing.actualAmount)) ? Number(record.landing.actualAmount) : null,
      txTime: record.landing.txTime || null, quotedReceiveCoin: Number.isFinite(Number(record.landing.quotedReceiveCoin)) ? Number(record.landing.quotedReceiveCoin) : null,
      cumulativeAmount: record.landing.cumulativeAmount != null && Number.isFinite(Number(record.landing.cumulativeAmount)) ? Number(record.landing.cumulativeAmount) : null,
      shortfallAmount: record.landing.shortfallAmount != null && Number.isFinite(Number(record.landing.shortfallAmount)) ? Number(record.landing.shortfallAmount) : null,
      shortfallPct: record.landing.shortfallPct != null && Number.isFinite(Number(record.landing.shortfallPct)) ? Number(record.landing.shortfallPct) : null,
      overage: record.landing.overage === true,
      overageAmount: record.landing.overageAmount != null && Number.isFinite(Number(record.landing.overageAmount)) ? Number(record.landing.overageAmount) : null,
      overagePct: record.landing.overagePct != null && Number.isFinite(Number(record.landing.overagePct)) ? Number(record.landing.overagePct) : null,
      ...(typeof record.landing.balanceExact === 'string' ? { balanceExact: record.landing.balanceExact } : {}),
      ...(typeof record.landing.actualAmountExact === 'string' ? { actualAmountExact: record.landing.actualAmountExact } : {}),
      ...(typeof record.landing.cumulativeAmountExact === 'string' ? { cumulativeAmountExact: record.landing.cumulativeAmountExact } : {}),
      legs: Array.isArray(record.landing.legs) ? record.landing.legs
        .filter((l) => l && typeof l.txHash === 'string' && Number(l.actualAmount) > 0)
        .map((l) => ({ txHash: l.txHash, actualAmount: Number(l.actualAmount),
          ...(sumExactDecimals([l.actualAmountExact ?? l.actualAmount]) !== null
            ? { actualAmountExact: sumExactDecimals([l.actualAmountExact ?? l.actualAmount]) } : {}),
          at: l.at || null })) : [],
    };
  }
  await fs.appendFile(file, JSON.stringify(redactDeep(clean)) + '\n', { mode: 0o600 });
  return file;
}
export async function listReceipts({ dir = ccStateDir(), limit = 20 } = {}) {
  try {
    const raw = await fs.readFile(path.join(dir, 'receipts.jsonl'), 'utf8');
    const rows = [];
    for (const line of raw.split('\n').filter(Boolean)) {
      try { rows.push(JSON.parse(line)); } catch { /* one corrupt line never erases the log */ }
    }
    // limit: Infinity scans the whole log (duplicate-receipt check);
    // other callers keep the bounded default.
    if (limit === Infinity) return rows;
    return rows.slice(-Math.max(1, Number(limit) || 20));
  } catch { return []; }
}

/* Atomic per-tx claim: exclusive-create file keyed by hash(txHash),
 * taken BEFORE a leg is recorded or a receipt appended. Concurrent
 * verify of the same tx: one winner, loser is duplicate, never two
 * receipts / double-counted legs. Claim holds txHash+at+pid+token;
 * released only when the record it guards fails to persist.
 * Lease: a crash after claiming but before persisting must not brick
 * the tx forever. Under the per-task verify lock, a stale claim
 * (age > 10 min, or holder pid provably dead) with NO receipt and NO
 * partial leg recorded for that tx (canReclaim re-scans both) is
 * reclaimable via atomic rename-away + exclusive re-create, so only
 * one reclaimer wins. Fresh claim / receipt / recorded leg stays
 * duplicate. The token lets a superseded holder notice before it
 * persists and stand down instead of double-receipting. */
const CLAIM_LEASE_MS = 10 * 60_000;
function txClaimPath(dir, txHash) {
  return path.join(dir, 'claims', `${createHash('sha256').update(String(txHash).toLowerCase()).digest('hex')}.json`);
}
function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return null; // uncheckable: never reclaim on pid alone
  if (pid === process.pid) return true;
  try { process.kill(pid, 0); return true; }
  catch (err) { return err?.code === 'ESRCH' ? false : true; } // EPERM etc: alive or unknown
}
async function readTxClaim(dir, txHash) {
  try {
    const file = txClaimPath(dir, txHash);
    const [raw, st] = await Promise.all([fs.readFile(file, 'utf8'), fs.stat(file)]);
    let data = null;
    try { data = JSON.parse(raw); } catch { /* mid-write or corrupt: mtime decides age */ }
    return { data, mtimeMs: st.mtimeMs, raw };
  } catch { return null; }
}
async function claimTx(dir, txHash, meta = {}, canReclaim = null) {
  await fs.mkdir(path.join(dir, 'claims'), { recursive: true, mode: 0o700 });
  const token = randomBytes(16).toString('hex');
  const tryCreate = async () => {
    let fh;
    try { fh = await fs.open(txClaimPath(dir, txHash), 'wx', 0o600); }
    catch (err) { if (err?.code === 'EEXIST') return false; throw err; }
    try { await fh.writeFile(JSON.stringify({ txHash: String(txHash), at: new Date().toISOString(), pid: process.pid, token, ...meta })); }
    finally { await fh.close(); }
    return token;
  };
  const first = await tryCreate();
  if (first) return first;
  const existing = await readTxClaim(dir, txHash);
  if (!existing) return tryCreate(); // released between create and read
  const atMs = Date.parse(existing.data?.at || '');
  const claimMs = Number.isFinite(atMs) ? atMs : existing.mtimeMs;
  const stale = Date.now() - claimMs > CLAIM_LEASE_MS || pidAlive(existing.data?.pid) === false;
  if (!stale) return false;
  if (canReclaim && !(await canReclaim())) return false; // receipt or leg recorded: duplicate forever
  // Claim must still be the exact one judged stale, then rename it
  // away atomically: a second reclaimer loses the rename.
  const again = await readTxClaim(dir, txHash);
  if (!again || again.raw !== existing.raw) return false;
  const aside = `${txClaimPath(dir, txHash)}.reclaim-${token}`;
  try { await fs.rename(txClaimPath(dir, txHash), aside); }
  catch { return false; }
  await fs.rm(aside, { force: true }).catch(() => {});
  // Re-scan after removing the stale claim: a receipt/leg landing in
  // the window means duplicate, and no new claim is needed to guard it.
  if (canReclaim && !(await canReclaim())) return false;
  return tryCreate();
}
async function claimStillOwned(dir, txHash, token) {
  const existing = await readTxClaim(dir, txHash);
  return Boolean(token) && existing?.data?.token === token;
}
async function releaseTxClaim(dir, txHash, token = null) {
  // Token-checked: a superseded holder must never release the
  // reclaimer's claim.
  if (token && !(await claimStillOwned(dir, txHash, token))) return;
  await fs.rm(txClaimPath(dir, txHash), { force: true }).catch(() => {});
}
/* Per-task verify lock (exclusive-create, poll, stale-break): split
 * legs verified concurrently must serialize so the second re-reads
 * the signed checkpoint with the first leg recorded instead of both
 * overwriting it. A lock older than 3 min is a dead holder. */
async function acquireVerifyLock(dir, taskId) {
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `verify-${taskId}.lock`);
  const deadline = Date.now() + 90_000;
  for (;;) {
    try {
      const fh = await fs.open(file, 'wx', 0o600);
      await fh.writeFile(JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
      await fh.close();
      return async () => { await fs.rm(file, { force: true }).catch(() => {}); };
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err;
      try {
        const st = await fs.stat(file);
        if (Date.now() - st.mtimeMs > 180_000) { await fs.rm(file, { force: true }); continue; }
      } catch { continue; }
      if (Date.now() > deadline) return null;
      await new Promise((r) => setTimeout(r, 15));
    }
  }
}
function cleanPartialLegs(legs) {
  return (Array.isArray(legs) ? legs : [])
    .filter((l) => l && typeof l.txHash === 'string' && l.txHash && Number.isFinite(Number(l.actualAmount)) && Number(l.actualAmount) > 0)
    .map((l) => ({ txHash: String(l.txHash), actualAmount: Number(l.actualAmount),
      ...(sumExactDecimals([l.actualAmountExact ?? l.actualAmount]) !== null
        ? { actualAmountExact: sumExactDecimals([l.actualAmountExact ?? l.actualAmount]) } : {}),
      at: l.at || null, ...(l.txTime ? { txTime: l.txTime } : {}) }));
}

/** Receipt eligibility of a signed checkpoint, validated whole:
 *  REAL plan, real savedAt (not future beyond 5 min skew, age <= 7
 *  days), coin/positive amount/address/network present, positive
 *  quoted receive, named provider. Optional fields, when given,
 *  must match the checkpoint exactly (amount included). */
function checkpointEligible(prior, { coin = null, payCad = null, address = null, network = null } = {}) {
  if (!prior?.plan || prior.invalidated === true) return false;
  const plan = prior.plan;
  const savedAtMs = prior.savedAt ? Date.parse(prior.savedAt) : NaN;
  if (plan.mode !== 'real' || !Number.isFinite(savedAtMs)
    || savedAtMs > Date.now() + 5 * 60_000 || Date.now() - savedAtMs > 7 * 24 * 3600_000) return false;
  if (!String(plan.coin || '').trim() || !(Number(plan.payCad) > 0) || !String(plan.address || '').trim()) return false;
  if (typeof plan.network !== 'string' || !plan.network.trim()) return false;
  if (!(prior.plan.route && Number(prior.plan.route.receiveCoin) > 0)) return false;
  if (typeof plan.route?.provider !== 'string' || !plan.route.provider.trim()) return false;
  if (coin && String(plan.coin).trim().toUpperCase() !== String(coin).trim().toUpperCase()) return false;
  if (payCad != null && Number(plan.payCad) !== Number(payCad)) return false;
  if (address && String(plan.address).trim().toLowerCase() !== String(address).trim().toLowerCase()) return false;
  if (network && plan.network.trim().toLowerCase() !== String(network).trim().toLowerCase()) return false;
  return true;
}
/** All HMAC-signed checkpoints in the state dir. Unsigned/planted
 *  files never load (loadCheckpoint), so they can never match a
 *  verify lookup or mint a receipt. */
export async function listSignedCheckpoints({ dir = ccStateDir() } = {}) {
  let names = [];
  try { names = await fs.readdir(dir); } catch { return []; }
  const out = [];
  for (const name of names.sort()) {
    const m = /^checkpoint(?:-([a-zA-Z0-9_-]{1,64}))?\.json$/.exec(name);
    if (!m) continue;
    const taskId = m[1] || null;
    const checkpoint = await loadCheckpoint({ dir, taskId });
    if (checkpoint) out.push({ taskId, checkpoint });
  }
  return out;
}
/** Sync twin of loadCheckpoint's HMAC check, for the deterministic
 *  balance lane (no model step, no async). Unsigned/tampered = null. */
function loadCheckpointSync(dir, taskId = null) {
  try {
    const parsed = JSON.parse(fsSync.readFileSync(checkpointPath(dir, taskId), 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const sig = parsed[CHECKPOINT_SIG_FIELD];
    if (typeof sig !== 'string' || !/^[0-9a-f]{64}$/i.test(sig)) return null;
    const raw = fsSync.readFileSync(checkpointSecretPath(dir), 'utf8').trim();
    if (!/^[0-9a-f]{64,}$/i.test(raw)) return null;
    const { [CHECKPOINT_SIG_FIELD]: _sig, ...rest } = parsed;
    const expected = Buffer.from(signCheckpoint(rest, Buffer.from(raw, 'hex')), 'hex');
    const given = Buffer.from(sig, 'hex');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    return rest;
  } catch { return null; }
}

const EXPLORER_TX = {
  BTC: (tx) => `https://mempool.space/tx/${tx}`,
  SOL: (tx) => `https://solscan.io/tx/${tx}`,
  ETH: (tx) => `https://etherscan.io/tx/${tx}`,
};

/**
 * Wealth evidence already on file (audit447): signed CC checkpoints +
 * the receipt log, read sync for the balance lane. A receipt counts
 * only when it binds to an HMAC-signed REAL checkpoint (same coin /
 * address / network / payCad, tx recorded in that checkpoint's
 * submittedTxs or partialLegs) — a planted receipts.jsonl line alone
 * mints nothing. A signed checkpoint with partial legs and no bound
 * receipt counts the landed-so-far amount, labelled partial. Complete
 * receipt supersedes its partial legs (never double-counted).
 * Shortfall/overage flags ride through ccWealthEvidence unchanged.
 */
export function signedCcWealthEvidenceSync({ dir = ccStateDir() } = {}) {
  let names = [];
  try { names = fsSync.readdirSync(dir); } catch { return []; }
  let receipts = [];
  try {
    receipts = fsSync.readFileSync(path.join(dir, 'receipts.jsonl'), 'utf8')
      .split('\n').filter(Boolean)
      .map((line) => { try { return JSON.parse(line); } catch { return null; } })
      .filter(Boolean);
  } catch { receipts = []; }
  const entries = [];
  const usedReceiptTx = new Set();
  for (const name of names.sort()) {
    const m = /^checkpoint(?:-([a-zA-Z0-9_-]{1,64}))?\.json$/.exec(name);
    if (!m) continue;
    const checkpoint = loadCheckpointSync(dir, m[1] || null);
    const plan = checkpoint?.plan;
    if (!plan || plan.mode !== 'real' || checkpoint.invalidated === true) continue;
    const coin = String(plan.coin || '').trim().toUpperCase();
    if (!coin || !plan.address || !plan.network || !(Number(plan.route?.receiveCoin) > 0)) continue;
    const legs = cleanPartialLegs(checkpoint.partialLegs);
    const knownTx = new Set([
      ...legs.map((l) => l.txHash.toLowerCase()),
      ...(Array.isArray(checkpoint.submittedTxs) ? checkpoint.submittedTxs.map((t) => String(t).toLowerCase()) : []),
    ]);
    const bound = receipts.find((r) => r?.evidence === 'live' && r.txHash
      && !usedReceiptTx.has(String(r.txHash).toLowerCase())
      && knownTx.has(String(r.txHash).toLowerCase())
      && String(r.coin || '').toUpperCase() === coin
      && String(r.address || '').toLowerCase() === String(plan.address).toLowerCase()
      && String(r.network || '').toLowerCase() === String(plan.network).toLowerCase()
      && Number(r.payCad) === Number(plan.payCad));
    if (bound) {
      usedReceiptTx.add(String(bound.txHash).toLowerCase());
      const entry = ccWealthEvidence({
        receipt: bound, plan, signedCheckpoint: true,
        landing: {
          complete: true, evidence: 'live', txHash: bound.txHash,
          explorerUrl: bound.explorerUrl, checkedAt: bound.landing?.checkedAt || bound.at || null,
          cumulativeAmount: bound.landing?.cumulativeAmount ?? bound.receiveCoin,
          cumulativeAmountExact: bound.landing?.cumulativeAmountExact
            ?? sumExactDecimals((bound.landing?.legs || []).map((l) => l.actualAmountExact ?? l.actualAmount))
            ?? bound.landing?.actualAmountExact ?? null,
          actualAmount: bound.landing?.actualAmount ?? bound.receiveCoin,
          shortfallAmount: bound.landing?.shortfallAmount ?? null,
          shortfallPct: bound.landing?.shortfallPct ?? null,
          overageAmount: bound.landing?.overageAmount ?? null,
          overagePct: bound.landing?.overagePct ?? null,
          quotedReceiveCoin: bound.landing?.quotedReceiveCoin ?? plan.route.receiveCoin,
        },
      });
      if (entry) entries.push(entry);
      continue;
    }
    if (legs.length) {
      const cumulative = legs.reduce((sum, l) => sum + l.actualAmount, 0);
      const cumulativeExact = sumExactDecimals(legs.map((l) => l.actualAmountExact ?? l.actualAmount));
      const last = legs[legs.length - 1];
      const quoted = Number(plan.route.receiveCoin);
      const entry = ccWealthEvidence({
        receipt: null, plan, signedCheckpoint: true,
        landing: {
          partial: true, complete: false, evidence: 'live', txHash: last.txHash,
          explorerUrl: EXPLORER_TX[coin] ? EXPLORER_TX[coin](last.txHash) : null,
          checkedAt: last.at || checkpoint.updatedAt || checkpoint.savedAt || null,
          cumulativeAmount: cumulative, cumulativeAmountExact: cumulativeExact, actualAmount: cumulative,
          remainderAmount: Math.max(0, quoted - cumulative), quotedReceiveCoin: quoted,
        },
      });
      if (entry) entries.push(entry);
    }
  }
  return entries;
}

const shortAddr = (a) => { const t = String(a || ''); return t.length > 12 ? `${t.slice(0, 6)}…${t.slice(-4)}` : t; };
/** Legacy candidate handle (audit450): MMDD-HHMMSS + task suffix.
 *  Kept as an accepted selector when it picks exactly one
 *  candidate; same-second identical saves collide under it, which
 *  is why the current handle below adds ms + a content hash. */
export function legacyCandidateHandleFor(taskId, savedAt) {
  const t = Date.parse(savedAt || '');
  const stamp = Number.isFinite(t)
    ? new Date(t).toISOString().replace(/^\d{4}-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2}).*$/, '$1$2-$3$4$5')
    : 'unknown-time';
  const suffix = String(taskId || 'main').replace(/[^a-zA-Z0-9_-]/g, '').slice(-6) || 'main';
  return `${stamp}-${suffix}`;
}
/** Short candidate selector handle (audit454): saved time with
 *  milliseconds (MMDD-HHMMSSmmm, UTC as stored in savedAt) + task
 *  suffix + a 6-char content hash over the full task id, savedAt
 *  and the stable plan identity. Same-second identical saves (same
 *  coin/pay/address/provider/quote, task ids sharing the suffix)
 *  get distinct handles; copyable from the blocker. */
export function candidateHandleFor(taskId, savedAt, content = null) {
  const t = Date.parse(savedAt || '');
  const stamp = Number.isFinite(t)
    ? new Date(t).toISOString().replace(/^\d{4}-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\.(\d{3}).*$/, '$1$2-$3$4$5$6')
    : 'unknown-time';
  const suffix = String(taskId || 'main').replace(/[^a-zA-Z0-9_-]/g, '').slice(-6) || 'main';
  const hash = createHash('sha256')
    .update(JSON.stringify([String(taskId || 'main'), String(savedAt || ''), content ?? '']))
    .digest('hex').slice(0, 6);
  return `${stamp}-${suffix}-${hash}`;
}
/** Owner-prompt candidate selector (audit450), like ownerTxFromPrompt:
 *  parsed only from the owner's own words ("candidate <handle>" or
 *  "saved <time>"), never from model args. Returns the raw selector
 *  string or null. */
export function ownerCandidateHandleFromPrompt(prompt = '') {
  const t = String(prompt ?? '');
  if (!/\b(?:verify|landed|landing|tx|transaction)\b/i.test(t)) return null;
  const byHandle = /\bcandidate\s+([a-zA-Z0-9][a-zA-Z0-9_-]{3,40})\b/i.exec(t);
  if (byHandle) return byHandle[1];
  const bySaved = /\bsaved\s+(\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?)?|\d{2}:\d{2}(?::\d{2})?)\b/i.exec(t);
  if (bySaved) return `saved:${bySaved[1]}`;
  return null;
}
function candidateMatchesSelector(detail, selector) {
  const sel = String(selector || '').trim();
  if (!sel) return false;
  if (sel.toLowerCase() === String(detail.handle || '').toLowerCase()) return true;
  // Old-format handle (audit454): accepted only via the caller's
  // unique-match rule; if it collides, picked.length > 1 blocks.
  if (detail.legacyHandle && sel.toLowerCase() === String(detail.legacyHandle).toLowerCase()) return true;
  if (sel.startsWith('saved:')) {
    const want = sel.slice(6);
    const saved = String(detail.savedAt || '');
    if (!saved) return false;
    if (/^\d{2}:\d{2}/.test(want)) return saved.slice(11, 11 + want.length) === want;
    return saved.startsWith(want.replace(' ', 'T'));
  }
  return false;
}

/** Enriched candidate facts for the multiple-checkpoint blocker
 *  (audit448): savedAt, provider, quoted receive and the remainder
 *  still open after recorded partial legs, so the owner can tell
 *  candidates apart without guessing. */
export function verifyCandidateDetail(entry) {
  const checkpoint = entry?.checkpoint || entry || {};
  const plan = checkpoint.plan || {};
  const quoted = Number(plan.route?.receiveCoin) > 0 ? Number(plan.route.receiveCoin) : null;
  const landed = cleanPartialLegs(checkpoint.partialLegs)
    .reduce((sum, leg) => sum + leg.actualAmount, 0);
  const taskId = entry?.taskId ?? checkpoint.taskId ?? null;
  const savedAt = checkpoint.savedAt || null;
  return {
    taskId,
    // Short selector handle (audit454): ms + task suffix + content
    // hash over full task id / savedAt / stable plan identity, so
    // same-second identical candidates still differ. legacyHandle
    // is the audit450 format, accepted when it is unique.
    handle: candidateHandleFor(taskId, savedAt, {
      coin: plan.coin || null, payCad: plan.payCad ?? null,
      address: plan.address || null, network: plan.network || null,
      provider: plan.route?.provider || null,
      receiveCoin: plan.route?.receiveCoin ?? null,
    }),
    legacyHandle: legacyCandidateHandleFor(taskId, savedAt),
    coin: plan.coin || null,
    payCad: Number(plan.payCad) > 0 ? Number(plan.payCad) : null,
    address: plan.address || null,
    network: plan.network || null,
    provider: plan.route?.provider || null,
    quotedReceiveCoin: quoted,
    landedSoFar: landed,
    remainderAmount: quoted === null ? null : Math.max(0, quoted - landed),
    savedAt,
  };
}
const describeCandidate = (detail) => `candidate ${detail.handle} (saved ${detail.savedAt || 'unknown'}): ${detail.coin} ${detail.payCad} CAD to ${shortAddr(detail.address)} on ${detail.network}`
  + ` via ${detail.provider || 'unknown provider'}, quoted ${detail.quotedReceiveCoin} ${detail.coin},`
  + ` remainder ${detail.remainderAmount} ${detail.coin}, saved ${detail.savedAt || 'unknown'}`;
/** Tx amount vs quote/remainder match: a landing leg completes at
 *  >=90% and is unrelated past 110%, so a tx amount inside that band
 *  of exactly one candidate's remainder (or full quote, for a
 *  provider full-resend after a partial) disambiguates. Anything
 *  else stays an exact blocker, never a guess. */
function txAmountMatches(list, txAmount) {
  const amount = Number(txAmount);
  if (!(amount > 0)) return [];
  const inBand = (target) => target > 0 && amount >= target * 0.9 && amount <= target * 1.1;
  return list.filter((entry) => {
    const detail = verifyCandidateDetail(entry);
    return inBand(detail.remainderAmount) || inBand(detail.quotedReceiveCoin);
  });
}
/** Resolve which signed REAL checkpoint a landing verify binds to.
 *  Strong match: the owner tx already recorded as a partial leg /
 *  submitted tx. Else filter eligible checkpoints by the coin,
 *  address and network given (restated amount may differ: the
 *  checkpoint amount wins, mismatch noted). Verify-only with no
 *  filters resolves only a single eligible checkpoint. Multiple
 *  candidates first try tx-amount-vs-quote/remainder disambiguation
 *  (unique match within tolerance only); still multiple is an exact
 *  blocker listing enriched candidates, never a guess. */
export async function resolveVerifyCheckpoint({ dir = ccStateDir(), verifyTx = null, verifyAddress = null, coin = null, payCad = null, address = null, network = null, txAmount = null, candidateHandle = null } = {}) {
  const describe = (e) => describeCandidate(verifyCandidateDetail(e));
  const ambiguous = (list) => {
    const details = list.map(verifyCandidateDetail);
    return { ok: false, ambiguous: true, candidates: details.map(describeCandidate), candidateDetails: details,
      error: `multiple eligible REAL checkpoints could match this verify (${details.map(describeCandidate).join('; ')}); exact blocker: reply verify tx <hash> candidate <handle> (or saved <time>) naming one candidate handle above${candidateHandle ? `; selector ${candidateHandle} did not pick exactly one` : ''}. Nothing verified or recorded, no guess.` };
  };
  const mismatch = (want, got) => ({ ok: false, mismatch: true,
    error: `verifyAddress mismatch: ${want} does not equal the checkpointed own-wallet address ${got}; exact blocker: verify the checkpointed address, no balance check of a different address. Nothing recorded.` });
  if (verifyAddress && address && String(verifyAddress).trim().toLowerCase() !== String(address).trim().toLowerCase()) {
    return mismatch(verifyAddress, address);
  }
  const all = (await listSignedCheckpoints({ dir })).filter((e) => checkpointEligible(e.checkpoint));
  const finish = (entry, matchedBy) => {
    if (verifyAddress && String(verifyAddress).trim().toLowerCase() !== String(entry.checkpoint.plan.address).trim().toLowerCase()) {
      return mismatch(verifyAddress, entry.checkpoint.plan.address);
    }
    const note = payCad != null && Number(payCad) !== Number(entry.checkpoint.plan.payCad)
      ? `restated amount ${payCad} CAD does not match the checkpointed buy ${entry.checkpoint.plan.payCad} CAD; verified against the signed checkpoint amount, not the restated one`
      : null;
    return { ok: true, taskId: entry.taskId, checkpoint: entry.checkpoint, matchedBy, note };
  };
  if (candidateHandle) {
    // Owner selector (audit450): unique handle/saved-time match
    // resolves even identical candidates; wrong or ambiguous
    // selector is an exact blocker listing the real handles.
    const picked = all.filter((e) => candidateMatchesSelector(verifyCandidateDetail(e), candidateHandle));
    if (picked.length === 1) {
      const plan = picked[0].checkpoint.plan;
      const clash = (coin && String(plan.coin).toUpperCase() !== String(coin).toUpperCase())
        || (network && String(plan.network).toLowerCase() !== String(network).toLowerCase())
        || ((address || verifyAddress) && String(plan.address).toLowerCase() !== String(address || verifyAddress).toLowerCase());
      if (clash) return { ok: false, mismatch: true, candidateDetails: all.map(verifyCandidateDetail),
        error: `candidate ${candidateHandle} does not match the coin/address/network stated; exact blocker: name the candidate handle for this tx (${all.map((e) => verifyCandidateDetail(e).handle).join(', ')}). Nothing verified or recorded, no guess.` };
      return finish(picked[0], 'candidate-handle');
    }
    if (picked.length > 1) return ambiguous(picked);
    return { ok: false, ambiguous: true, candidates: all.map(describe), candidateDetails: all.map(verifyCandidateDetail),
      error: `candidate selector ${candidateHandle} matches no eligible REAL checkpoint; exact blocker: reply verify tx <hash> candidate <handle> with one of: ${all.map((e) => verifyCandidateDetail(e).handle).join(', ') || 'none eligible'}. Nothing verified or recorded, no guess.` };
  }
  if (verifyTx) {
    const txLower = String(verifyTx).toLowerCase();
    const strong = all.filter((e) => cleanPartialLegs(e.checkpoint.partialLegs).some((l) => l.txHash.toLowerCase() === txLower)
      || (Array.isArray(e.checkpoint.submittedTxs) && e.checkpoint.submittedTxs.some((t) => String(t).toLowerCase().includes(txLower))));
    if (strong.length === 1) return finish(strong[0], 'tx');
    if (strong.length > 1) {
      const byAmount = txAmountMatches(strong, txAmount);
      if (byAmount.length === 1) return finish(byAmount[0], 'tx-amount');
      return ambiguous(strong);
    }
  }
  let pool = all;
  if (coin) pool = pool.filter((e) => checkpointEligible(e.checkpoint, { coin }));
  if (network) pool = pool.filter((e) => checkpointEligible(e.checkpoint, { network }));
  const wantAddress = address || verifyAddress || null;
  if (wantAddress) pool = pool.filter((e) => checkpointEligible(e.checkpoint, { address: wantAddress }));
  if (pool.length === 1) return finish(pool[0], wantAddress ? 'address+coin' : 'single-eligible');
  if (pool.length > 1) {
    const exact = payCad != null ? pool.filter((e) => Number(e.checkpoint.plan.payCad) === Number(payCad)) : [];
    if (exact.length === 1) return finish(exact[0], 'exact-amount');
    const byAmount = txAmountMatches(pool, txAmount);
    if (byAmount.length === 1) return finish(byAmount[0], 'tx-amount');
    return ambiguous(pool);
  }
  if (verifyAddress && all.length) return mismatch(verifyAddress, all.map(describe).join('; '));
  return { ok: false, none: true,
    error: 'no eligible signed REAL checkpoint matches this verify (or checkpoint older than 7 days); exact blocker: prepare the real run first so the quote checkpoints, then verify landing. Nothing simulated.' };
}

/**
 * The script run. Dry-run by default: quotes live, picks the route,
 * prepares the order, checkpoints, and stops before checkout with
 * the exact plan. live:true only advances the state machine to the
 * owner-tap step (prepared for J's tap: he opens the official
 * domain and fills/confirms/KYC/bank; no checkout driving is
 * claimed or done here, and 3DS/KYC/CAPTCHA are never bypassed).
 * verifyTx completes a run: landing proof + receipt log.
 */
/** Owner action token for a live CC run: LIVE:<coin>:<payCad>:<address>:<network>. */
export function ccOwnerLiveToken({ coin, payCad, address = '', network = '' } = {}) {
  // No bare defaults: minting needs explicit coin, amount, validated
  // destination and explicit network.
  const c = String(coin || '').toUpperCase();
  const amt = Number(payCad);
  const addr = String(address || '').trim();
  const net = String(network || '').toLowerCase();
  if (!c || !(amt > 0) || !addr || !net) return null;
  if (!validateCoinAddress(c, addr, net).ok) return null;
  return `LIVE:${c}:${String(amt)}:${addr.toLowerCase()}:${net}`;
}

export function verifyCcOwnerLiveToken(token, { coin, payCad, address = '', network = '' } = {}) {
  if (typeof token !== 'string') return false;
  const c = String(coin || '').toUpperCase();
  const addr = String(address || '').trim();
  const net = String(network || '').toLowerCase();
  if (!c || !(Number(payCad) > 0) || !addr || !net) return false;
  if (!validateCoinAddress(c, addr, net).ok) return false;
  const raw = String(token).trim().replace(/^OWNER:/i, '');
  const parts = raw.split(':');
  if (parts.length !== 5 || parts[0].toUpperCase() !== 'LIVE') return false;
  return parts[1].toUpperCase() === c &&
    String(Number(parts[2])) === String(Number(payCad)) &&
    parts[3].toLowerCase() === addr.toLowerCase() &&
    parts[4].toLowerCase() === net;
}

export async function runCcScript(args = {}, ctx = {}) {
  const fetchImpl = ctx.fetchImpl || globalThis.fetch;
  const dir = ctx.stateDir || ccStateDir();
  const started = Date.now();
  const verifyTx = ctx.verifyTx || null;
  const verifyAddress = ctx.verifyAddress || null;
  // Owner-prompt selector only (ctx, like verifyTx): a model-supplied
  // args.candidateHandle is untrusted and ignored.
  const candidateHandle = ctx.candidateHandle || null;
  const verifying = Boolean(verifyTx || verifyAddress || args.verifyOnly);
  let coin = String(args.coin || '').toUpperCase();
  let payCad = Number(args.payCad);
  let address = args.address || null;
  let network = args.network || null;
  let taskId = null;
  let prior = null;
  let verifyNote = null;
  let resolved = false;
  const blocker = (error, extra = {}) => ({ ok: false, plan: null, receipt: null, checkpoint: null,
    duplicate: false, partial: false, taskId, error, text: error,
    landing: { ok: false, verified: false, evidence: 'unverified', error }, ...extra });
  if (verifying) {
    // verifyAddress must equal the buy/checkpoint address: a
    // different address is never balance-verified in its place.
    if (verifyAddress && address && String(verifyAddress).trim().toLowerCase() !== String(address).trim().toLowerCase()) {
      return blocker(`verifyAddress mismatch: ${verifyAddress} does not equal the buy address ${address}; exact blocker: verify the checkpointed own-wallet address, no balance check of a different address. Nothing recorded.`);
    }
    // Exact task checkpoint first, when coin+amount are stated.
    if (coin && payCad > 0 && !candidateHandle) {
      taskId = ccTaskId({ ...args, coin, payCad, address: address || undefined, network: network || undefined });
      const exact = await loadCheckpoint({ dir, taskId });
      if (exact && checkpointEligible(exact, { coin, payCad, address, network })) {
        prior = exact; resolved = true;
        address = address || exact.plan.address;
        network = network || exact.plan.network;
        if (verifyAddress && String(verifyAddress).trim().toLowerCase() !== String(exact.plan.address).trim().toLowerCase()) {
          return blocker(`verifyAddress mismatch: ${verifyAddress} does not equal the checkpointed own-wallet address ${exact.plan.address}; exact blocker: verify the checkpointed address, no balance check of a different address. Nothing recorded.`);
        }
      }
    }
    if (!resolved) {
      // Verify-only ask, or a restated amount/coin that misses the
      // exact taskId: look the buy up across signed checkpoints.
      // Coin/payCad/address/network then come from the signed
      // checkpoint, never from model args.
      let res = await resolveVerifyCheckpoint({ dir, verifyTx, verifyAddress, candidateHandle,
        coin: coin || null, payCad: payCad > 0 ? payCad : null, address, network });
      if (!res.ok && res.ambiguous && verifyTx && Array.isArray(res.candidateDetails) && res.candidateDetails.length > 1) {
        // Tx-amount disambiguation before blocking (audit448): when
        // every candidate shares coin/address/network, one read-only
        // landing lookup gives the tx amount; a unique quote/remainder
        // match within tolerance resolves, anything else still blocks.
        const details = res.candidateDetails;
        const same = (key) => details.every((d) => String(d[key] || '').toLowerCase()
          === String(details[0][key] || '').toLowerCase());
        if (same('coin') && same('address') && same('network')) {
          const earliest = Math.min(...details.map((d) => Date.parse(d.savedAt)).filter(Number.isFinite));
          const probe = await verifyLanding({
            coin: details[0].coin, address: details[0].address, txHash: verifyTx,
            network: details[0].network,
            expectedAmount: Math.min(...details.map((d) => d.quotedReceiveCoin)) * 0.01,
            maxAmount: Math.max(...details.map((d) => d.quotedReceiveCoin)) * 1.1,
            notBefore: Number.isFinite(earliest) ? new Date(earliest - 120_000).toISOString() : null,
            fetchImpl,
          }).catch(() => null);
          if (probe?.ok && Number(probe.actualAmount) > 0) {
            res = await resolveVerifyCheckpoint({ dir, verifyTx, verifyAddress, candidateHandle,
              coin: coin || null, payCad: payCad > 0 ? payCad : null, address, network,
              txAmount: Number(probe.actualAmount) });
          }
        }
      }
      if (res.ok) {
        prior = res.checkpoint; taskId = res.taskId; resolved = true; verifyNote = res.note;
        coin = String(prior.plan.coin).toUpperCase();
        payCad = Number(prior.plan.payCad);
        address = prior.plan.address;
        network = prior.plan.network;
      } else if (res.ambiguous || res.mismatch) {
        return blocker(res.error, { ambiguous: res.ambiguous === true, candidates: res.candidates || [], candidateDetails: res.candidateDetails || [] });
      } else if (!coin || !(payCad > 0)) {
        return blocker(res.error);
      }
      // Else: stated coin+amount with no matching checkpoint keeps
      // the exact-args path; landing/price blockers name it exactly.
    }
  }
  if (!coin) return { ok: false, error: 'coin required; no BTC default guessed (state BTC, ETH, SOL, USDC or USDT)' };
  if (!(payCad > 0)) return { ok: false, error: 'amount required in CAD; no default amount guessed (state e.g. 200 CAD)' };
  if (!resolved && !taskId) taskId = ccTaskId({ ...args, coin, payCad, address: address || undefined, network: network || undefined });
  const effArgs = { ...args, coin, payCad, address, network };
  // Per-task checkpoint: two different tasks keep separate files, and a
  // resumed task keeps its already-done steps and recorded quote.
  // Checkpoint plan is NEVER trusted for quote/route/checkout on a
  // fresh run: a planted checkpoint (taskId is derivable, model has
  // write) could print a forged exact quote with no live fetch.
  // Prior contributes only submitted steps/txs; price and ranking
  // always refetch live (verify landing binds to the signed quote).
  if (!verifying) {
    prior = await loadCheckpoint({ dir, taskId });
    if (!prior || typeof prior !== 'object' || prior.invalidated === true) prior = null;
  }
  if (!verifyTx) return runCcScriptInner(effArgs, ctx, { fetchImpl, coin, payCad, started, taskId, dir, prior, verifyNote });
  // Verify lock held across quoting + step-loop checkpoint saves +
  // leg/receipt recording: a concurrent verify of the same task
  // (same tx, or the other split leg) waits, then re-reads the
  // signed checkpoint with the first leg/receipt already recorded.
  const releaseVerifyLock = await acquireVerifyLock(dir, taskId);
  if (!releaseVerifyLock) {
    return { ok: false, plan: null, receipt: null, duplicate: false, partial: false, taskId,
      landing: { ok: false, verified: false, evidence: 'unverified', error: 'another landing verify for this task is still running; retry in a moment. Nothing recorded.' },
      error: 'another landing verify for this task is still running; retry in a moment. Nothing recorded.',
      text: 'Another landing verify for this task is still running; retry in a moment. Nothing recorded.' };
  }
  try {
    const fresh = await loadCheckpoint({ dir, taskId });
    prior = fresh && typeof fresh === 'object' && fresh.invalidated !== true ? fresh : null;
    return await runCcScriptInner(effArgs, ctx, { fetchImpl, coin, payCad, started, taskId, dir, prior, verifyNote });
  } finally { await releaseVerifyLock(); }
}

async function runCcScriptInner(args, ctx, { fetchImpl, coin, payCad, started, taskId, dir, prior, verifyNote = null }) {
  const verifyingEarly = Boolean(ctx.verifyTx || ctx.verifyAddress);
  const priorEligibleEarly = verifyingEarly && checkpointEligible(prior, { coin, payCad, address: args.address, network: args.network });
  const live = await fetchPrices([coin], { fetchImpl });
  let plan = null;
  let requoteError = null;
  if (!live.ok) {
    // Price outage never blocks landing verification: with an
    // eligible signed checkpoint the landing check runs against
    // the checkpointed quote and the requote failure is a note.
    // No prior checkpoint + price fail stays the exact blocker.
    if (!priorEligibleEarly) return { ok: false, error: `live price failed: ${live.error}` };
    requoteError = live.error;
    plan = JSON.parse(JSON.stringify(prior.plan));
  } else {
    const priceCad = live.prices[coin]?.cad;
    const rows = rankProviders({ coin, payCad, priceCad, ...(ctx.now ? { now: ctx.now } : {}) });
    plan = buildCcPlan({
      coin, payCad, address: args.address, network: args.network,
      priceCad, priceSource: live.source, fetchedAt: live.fetchedAt, rows,
      swapTo: args.swapTo, preferDirectWithinPct: args.preferDirectWithinPct,
      ...(ctx.now ? { now: ctx.now().getTime() } : {}),
      ...(Array.isArray(ctx.fetchedEvidence) ? { fetchedEvidence: ctx.fetchedEvidence } : {}),
    });
  }
  // REAL mode: the owner's explicit real ask (their prompt, or --live
  // typed in the CLI) prepares checkout to their tap. That tap (bank/
  // KYC/final confirm) IS the confirmation; an env token nobody was
  // told about must not silently turn a real ask into a simulation.
  // Nothing here submits a purchase: prepare/checkout-ready stops at
  // waiting-owner. Dry only on explicit dry/paper/test words.
  const promptMode = ccModeFromPrompt(ctx.userPrompt ?? args.userPrompt ?? '');
  const mode = args.mode === 'real' || args.mode === 'dry' ? args.mode
    : promptMode !== 'quote' ? promptMode
    : args.live === true && ctx.ownerTypedLive === true ? 'real' : 'quote';
  const ownerLiveConfirmation = ctx.ownerConfirmation ?? ctx.ownerLiveConfirmation ?? process.env.TERMUX_CODE_CC_LIVE_CONFIRM ?? null;
  const tokenOk = verifyCcOwnerLiveToken(ownerLiveConfirmation, {
    coin, payCad, address: args.address || '', network: args.network || '',
  });
  plan.mode = tokenOk ? 'real' : mode;
  // A verify ask never downgrades a checkpointed REAL buy to quote.
  if (priorEligibleEarly) plan.mode = 'real';
  plan.dryRun = plan.mode !== 'real';
  plan.blockers = [];
  if (priorEligibleEarly) plan.blockers = []; // checkpoint already bound address/network/route
  if (!priorEligibleEarly) {
    if (!args.address) plan.blockers.push('your own wallet address for this coin/network');
    else if (plan.warnings?.some((w) => /ADDRESS PROBLEM/.test(w))) plan.blockers.push('a valid own-wallet address (the one given failed validation)');
    if (!plan.route) plan.blockers.push(`no priced ${coin} route from supported providers (BTC/ETH/SOL card routes only); unsupported coin or no live route — exact blocker, nothing prepared`);
    if (plan.warnings?.some((w) => /Network not stated|assumed for shape/i.test(w))) plan.blockers.push('the exact network (address shape does not pick it)');
    if (plan.warnings?.some((w) => /No EIP-55/i.test(w))) plan.blockers.push('the checksummed own-wallet address from your wallet');
  }
  plan.elapsedMs = (Number(plan.elapsedMs) || 0) + (Date.now() - started);
  const verifying = Boolean(ctx.verifyTx || ctx.verifyAddress);
  const checkpointState = {
    taskId,
    // Verify attempt never overwrites prior REAL provenance.
    // Verify never requotes the checkpoint: quoted receive stays
    // bound across partial legs, provenance cannot be refreshed.
    plan: verifying && prior?.plan?.mode === 'real' ? prior.plan : plan,
    submittedSteps: Array.isArray(prior?.submittedSteps) ? [...prior.submittedSteps] : [],
    submittedTxs: Array.isArray(prior?.submittedTxs) ? [...prior.submittedTxs] : [],
    partialLegs: cleanPartialLegs(prior?.partialLegs),
    lastStep: prior?.lastStep || null,
    savedAt: verifying && prior?.savedAt && prior?.plan?.mode === 'real' ? prior.savedAt : new Date().toISOString(),
  };
  let checkpoint = null;
  const save = async (step) => {
    if (step) {
      checkpointState.lastStep = step;
      checkpointState.updatedAt = new Date().toISOString();
    }
    checkpoint = await saveCheckpoint(checkpointState, { dir, taskId });
  };
  // Resume continues at the first step that is not already done. A live
  // step already waiting for the owner stays there and is not re-submitted.
  for (const s of plan.steps) {
    if (['quote', 'pick-route'].includes(s.step)) { if (plan.route) s.state = 'done'; continue; }
    if (!plan.dryRun && !plan.blockers?.length && s.step === 'prepare-order') s.state = 'ready';
    if (!plan.dryRun && !plan.blockers?.length && s.step === 'checkout') s.state = 'ready';
    if (!plan.dryRun && plan.blockers?.length && s.step === 'owner-tap') s.state = 'blocked';
    else if (!plan.dryRun && s.step === 'owner-tap') {
      if (s.state === 'waiting-owner') continue;
      s.state = 'waiting-owner';
    }
    await save(s.step);
  }
  if (!checkpoint) await save(null);
  let landing = null;
  let receipt = null;
  let duplicate = false;
  let verdictLine = null;
  const verifyTx = ctx.verifyTx || null; const verifyAddress = ctx.verifyAddress || null;
  if (verifyTx || verifyAddress) {
    {
    if (verifyTx) {
      // Fresh signed checkpoint under the lock wins over the copy
      // loaded before quoting (a concurrent leg may have landed).
      const fresh = await loadCheckpoint({ dir, taskId });
      // Merge only leg/submit state from fresh. Eligibility stays
      // bound to the prior loaded before quoting: this run's own
      // step-loop checkpoint save must never resurrect provenance
      // (wrong-secret/planted checkpoint stays invalid), and the
      // quoted amount cannot drift between split legs.
      if (prior && fresh && fresh.invalidated !== true) {
        checkpointState.partialLegs = cleanPartialLegs(fresh.partialLegs);
        checkpointState.submittedTxs = [...new Set([...(Array.isArray(fresh.submittedTxs) ? fresh.submittedTxs : []), ...checkpointState.submittedTxs])];
        checkpointState.submittedSteps = [...new Set([...(Array.isArray(fresh.submittedSteps) ? fresh.submittedSteps : []), ...checkpointState.submittedSteps])];
      }
    }
    const txKey = verifyTx ? `tx:${coin}:${String(verifyTx).toLowerCase()}` : `address:${coin}:${String(verifyAddress || '').toLowerCase()}`;
    const priorReceipts = verifyTx ? await listReceipts({ dir, limit: Infinity }) : [];
    // Prior checkpoint receipt eligibility, validated whole: signed
    // (loadCheckpoint), REAL plan bound to this coin/amount/address/
    // network, positive finite quoted receive, named provider, and a
    // real savedAt (finite parse, not future beyond 5 min clock skew,
    // age <= 7 days). Garbage/future savedAt never receipts.
    const priorEligible = checkpointEligible(prior, { coin, payCad, address: args.address, network: args.network });
    const quoted = priorEligible ? Number(prior.plan.route.receiveCoin) : null;
    const legsSoFar = cleanPartialLegs(checkpointState.partialLegs);
    const landedSoFar = legsSoFar.reduce((sum, l) => sum + l.actualAmount, 0);
    const partialVerdict = (legs, cumulative) => {
      const remainder = Math.max(0, quoted - cumulative);
      const pct = quoted > 0 ? (cumulative / quoted) * 100 : 0;
      verdictLine = `PARTIAL landing: landed ${cumulative} of quoted ${quoted} ${coin} (${pct.toFixed(1)}%), remainder ${remainder} ${coin} still open. Not complete, no receipt yet; verify the next leg tx when it lands.`;
      const verifyStep = plan.steps.find((st) => st.step === 'verify-landing');
      const receiptStep = plan.steps.find((st) => st.step === 'receipt');
      if (verifyStep) verifyStep.state = 'partial';
      if (receiptStep && receiptStep.state === 'done') receiptStep.state = 'pending';
      return { partial: true, verified: false, complete: false, quotedReceiveCoin: quoted,
        cumulativeAmount: cumulative,
        cumulativeAmountExact: sumExactDecimals((legs || []).map((l) => l.actualAmountExact ?? l.actualAmount)),
        remainderAmount: remainder, landedPct: pct, legs };
    };
    const receiptHasTx = (r) => r?.evidence === 'live' && (String(r?.txHash || '').toLowerCase() === String(verifyTx).toLowerCase()
      || (Array.isArray(r?.landing?.legs) && r.landing.legs.some((l) => String(l?.txHash || '').toLowerCase() === String(verifyTx).toLowerCase())));
    // A rejected/blocked/duplicate new leg never erases proof of the
    // partial already landed: keep partial fields, steps and wealth.
    const retainPartial = (l, line = null) => {
      if (!(landedSoFar > 0)) { if (line) verdictLine = line; return l; }
      const pv = partialVerdict(legsSoFar, landedSoFar);
      verdictLine = line ? `${line} ${verdictLine}` : verdictLine;
      return { ...l, ...pv, ok: l.ok, verified: false, evidence: l.evidence,
        ...(l.error ? { error: l.error } : {}), ...(l.rejected ? { rejected: l.rejected } : {}),
        ...(l.duplicate ? { duplicate: true } : {}) };
    };
    // Fresh scan for stale-claim reclaim: any live receipt (incl. its
    // legs) or any signed checkpoint leg/submitted tx for this tx
    // means the claim guards a real record and is never reclaimable.
    const txAlreadyRecorded = async () => {
      if ((await listReceipts({ dir, limit: Infinity })).some(receiptHasTx)) return true;
      const txLower = String(verifyTx).toLowerCase();
      if (legsSoFar.some((l) => l.txHash.toLowerCase() === txLower)) return true;
      if (checkpointState.submittedTxs.includes(txKey.toLowerCase())) return true;
      for (const e of await listSignedCheckpoints({ dir })) {
        if (cleanPartialLegs(e.checkpoint.partialLegs).some((l) => l.txHash.toLowerCase() === txLower)) return true;
        if ((Array.isArray(e.checkpoint.submittedTxs) ? e.checkpoint.submittedTxs : [])
          .some((t) => String(t).toLowerCase().endsWith(`:${txLower}`))) return true;
      }
      return false;
    };
    const boundAddress = args.address || prior?.plan?.address || null;
    if (verifyAddress && boundAddress && String(verifyAddress).trim().toLowerCase() !== String(boundAddress).trim().toLowerCase()) {
      landing = { ok: false, verified: false, evidence: 'unverified', error: `verifyAddress mismatch: ${verifyAddress} does not equal the checkpointed own-wallet address ${boundAddress}; exact blocker: verify the checkpointed address, no balance check of a different address. Nothing recorded.` };
    } else if (verifyTx && (checkpointState.submittedTxs.includes(txKey.toLowerCase()) || priorReceipts.some(receiptHasTx))) {
      duplicate = true; // same tx never receipts twice, any task
    } else if (verifyTx && priorEligible && legsSoFar.some((l) => l.txHash.toLowerCase() === String(verifyTx).toLowerCase())) {
      // Same leg replayed: already counted in the partial total,
      // never double-counts, still not complete.
      duplicate = true;
      landing = { ok: true, evidence: 'live', coin, txHash: verifyTx, duplicateLeg: true,
        ...partialVerdict(legsSoFar, landedSoFar) };
    } else if (!priorEligible) {
      // No checkpointed buy bound to this coin/amount/address, or
      // checkpoint too old: landing cannot mint a receipt.
      landing = { ok: false, verified: false, evidence: 'unverified', error: 'no checkpointed quote bound to this coin/amount/address (or checkpoint older than 7 days); exact blocker: prepare the real run first so the quote checkpoints, then verify landing. Nothing simulated.' };
    } else {
      // Leg rules vs the quoted amount: dust <1% is unrelated and
      // unrecorded; a leg alone over 110% is unrelated and rejected;
      // 1%-110% cumulative records as partial legs until >=90%.
      // Provider full-resend after a partial (e.g. 50% then 100%):
      // leg alone <=110% but cumulative >110% completes flagged
      // OVERAGE up to a 250% cumulative cap; past that is an exact
      // manual-review blocker, no receipt. With a prior partial the
      // chain read allows a leg up to 250% of quote so the exact
      // cumulative decides below; a leg past that is past the cap
      // on its own.
      landing = await verifyLanding({
        coin, address: args.address || prior.plan.address, txHash: verifyTx || null,
        network: args.network || prior.plan.network,
        expectedAmount: verifyTx ? quoted * 0.01 : quoted * 0.9,
        maxAmount: verifyTx ? (landedSoFar > 0 ? quoted * 2.5 : quoted * 1.1) : quoted * 1.1,
        // Old same-amount tx cannot verify a new buy: bound to the
        // earliest checkpoint/quote time we have.
        notBefore: new Date(Date.parse(prior.savedAt) - 120_000).toISOString(), // block-time granularity
        fetchImpl,
      });
      if (verifyTx && landing.ok === false && /below the expected amount/.test(landing.error || '')) {
        landing = retainPartial({ ...landing, rejected: 'dust-below-1pct',
          error: `${landing.error}: dust below 1% of quoted ${quoted} ${coin} rejected as unrelated, not recorded` });
      } else if (verifyTx && landing.ok === false && /exceeds quoted maximum/.test(landing.error || '')) {
        landing = landedSoFar > 0
          ? retainPartial({ ...landing, rejected: 'over-250pct-cumulative-manual-review',
            error: `${landing.error}: cumulative would exceed 250% of quoted ${quoted} ${coin}; exact blocker: manual review of this landing before any receipt, leg not recorded` },
            `Landing blocked for manual review: cumulative would exceed 250% of quoted ${quoted} ${coin}, no receipt.`)
          : { ...landing, rejected: 'over-110pct-cumulative',
            error: `${landing.error}: cumulative would exceed 110% of quoted ${quoted} ${coin}, rejected as unrelated, not recorded` };
      }
      if (verifyTx && landing.ok && landing.verified === true && landing.evidence === 'live' && plan.route) {
        const actual = Number(landing.actualAmount);
        const capEps = quoted * 1e-6;
        let claimToken = null;
        if (!(actual > 0)) {
          landing = { ...landing, ok: false, verified: false, evidence: 'unverified', error: 'landing verified without a positive actual amount; not recorded' };
        } else if (landedSoFar > 0 && landedSoFar + actual > quoted * 2.5 + capEps) {
          // Absurd cumulative: exact manual-review blocker, no
          // receipt, leg unrecorded, prior partial proof retained.
          landing = retainPartial({ ...landing, ok: false, verified: false,
            rejected: 'over-250pct-cumulative-manual-review',
            error: `cumulative ${landedSoFar + actual} ${coin} would exceed 250% of quoted ${quoted} ${coin}; exact blocker: manual review of this landing before any receipt, leg not recorded` },
            `Landing blocked for manual review: cumulative ${landedSoFar + actual} of quoted ${quoted} ${coin} exceeds 250%, no receipt.`);
        } else if (actual > quoted * 1.1 + capEps) {
          // Leg alone over 110% is unrelated, with or without a
          // prior partial; only a <=110% leg can be a full-resend.
          landing = retainPartial({ ...landing, ok: false, verified: false,
            rejected: 'over-110pct-cumulative',
            error: `leg ${actual} ${coin} alone exceeds 110% of quoted ${quoted} ${coin}, rejected as unrelated, not recorded` });
        } else if (!(claimToken = await claimTx(dir, verifyTx, { taskId, coin }, async () => !(await txAlreadyRecorded())))) {
          // Lost the atomic claim (or fresh claim / recorded tx):
          // another verify owns this tx.
          duplicate = true;
          landing = retainPartial({ ...landing, verified: false, duplicate: true });
        } else {
          const legs = [...legsSoFar, { txHash: String(verifyTx), actualAmount: actual,
            ...(landing.actualAmountExact ? { actualAmountExact: landing.actualAmountExact } : {}),
            at: new Date().toISOString(), ...(landing.txTime ? { txTime: landing.txTime } : {}) }];
          const cumulative = landedSoFar + actual;
          const cumulativeExact = sumExactDecimals(legs.map((l) => l.actualAmountExact ?? l.actualAmount));
          const eps = quoted * 1e-9;
          if (cumulative + eps >= quoted * 0.9) {
            // Complete at >=90% of quote. 90-100% is verified but
            // flagged SHORT with amount+percent, never silent Done.
            // Cumulative over 110% (only reachable via a prior
            // partial + <=110% full-resend leg, capped at 250%
            // above) completes flagged OVERAGE the same way.
            const shortfallAmount = cumulative + eps < quoted ? quoted - cumulative : 0;
            const shortfallPct = shortfallAmount > 0 ? (shortfallAmount / quoted) * 100 : 0;
            const overageAmount = cumulative > quoted * 1.1 + capEps ? cumulative - quoted : 0;
            const overagePct = overageAmount > 0 ? (overageAmount / quoted) * 100 : 0;
            receipt = receiptRecord({
              provider: prior.plan.route?.provider || plan.route.provider, coin, payCad,
              // Receipt records what ACTUALLY landed (all legs), never the quote.
              receiveCoin: cumulative, txHash: verifyTx,
              address: args.address || prior.plan.address, network: args.network || prior.plan.network,
              explorerUrl: landing.explorerUrl, evidence: landing.evidence, verified: true,
            });
            receipt.landing = { balance: landing.balance, balanceExact: landing.balanceExact ?? null,
              confirmed: landing.confirmed, confirmations: landing.confirmations,
              source: landing.source, checkedAt: landing.checkedAt, actualAmount: actual,
              actualAmountExact: landing.actualAmountExact ?? null,
              cumulativeAmount: cumulative, cumulativeAmountExact: cumulativeExact,
              txTime: landing.txTime ?? null, quotedReceiveCoin: quoted,
              shortfallAmount: shortfallAmount || null, shortfallPct: shortfallPct || null,
              overage: overageAmount > 0, overageAmount: overageAmount || null, overagePct: overagePct || null,
              legs: legs.map(({ txHash, actualAmount, actualAmountExact, at }) => ({ txHash, actualAmount, ...(actualAmountExact ? { actualAmountExact } : {}), at })) };
            if (!(await claimStillOwned(dir, verifyTx, claimToken))) {
              // Superseded by a lease reclaim while verifying: the
              // reclaimer owns recording this tx, stand down.
              duplicate = true;
              receipt = null;
              landing = retainPartial({ ...landing, verified: false, duplicate: true });
            } else try {
              await appendReceipt(receipt, { dir });
            } catch (err) {
              await releaseTxClaim(dir, verifyTx, claimToken); // append failed: claim must not brick the tx
              receipt = null;
              landing = { ...landing, ok: false, verified: false, evidence: 'unverified',
                error: `receipt append failed (${err.message}); leg not recorded, retry verify` };
            }
            if (receipt) {
              landing = { ...landing, complete: true, partial: false, quotedReceiveCoin: quoted,
                cumulativeAmount: cumulative, cumulativeAmountExact: cumulativeExact, legs,
                ...(shortfallAmount > 0 ? { short: true, shortfallAmount, shortfallPct } : { short: false }),
                ...(overageAmount > 0 ? { overage: true, overageAmount, overagePct } : { overage: false }) };
              verdictLine = overageAmount > 0
                ? `Landing verified OVERAGE: landed ${cumulative} of quoted ${quoted} ${coin}, over by ${overageAmount} ${coin} (${overagePct.toFixed(1)}%). Receipt logged with overage flag at the cumulative actual.`
                : shortfallAmount > 0
                  ? `Landing verified SHORT: landed ${cumulative} of quoted ${quoted} ${coin}, short by ${shortfallAmount} ${coin} (${shortfallPct.toFixed(1)}%). Receipt logged with shortfall flag.`
                  : `Landing verified: landed ${cumulative} of quoted ${quoted} ${coin}. Receipt logged.`;
              checkpointState.partialLegs = legs;
              checkpointState.submittedTxs.push(txKey.toLowerCase());
              checkpointState.submittedSteps = [...new Set([...checkpointState.submittedSteps, 'verify-landing', 'receipt'])];
              const verifyStep = plan.steps.find((st) => st.step === 'verify-landing');
              const receiptStep = plan.steps.find((st) => st.step === 'receipt');
              if (verifyStep) verifyStep.state = 'done';
              if (receiptStep) receiptStep.state = 'done';
              await save('receipt');
            }
          } else {
            // Partial: leg recorded in the signed checkpoint, steps
            // not done, no receipt until cumulative reaches 90%.
            if (!(await claimStillOwned(dir, verifyTx, claimToken))) {
              duplicate = true;
              landing = retainPartial({ ...landing, verified: false, duplicate: true });
            } else {
            checkpointState.partialLegs = legs;
            try {
              await save('verify-landing');
            } catch (err) {
              await releaseTxClaim(dir, verifyTx, claimToken);
              checkpointState.partialLegs = legsSoFar;
              landing = { ...landing, ok: false, verified: false, evidence: 'unverified',
                error: `partial leg checkpoint save failed (${err.message}); leg not recorded, retry verify` };
            }
            if (landing.ok) landing = { ...landing, ...partialVerdict(legs, cumulative) };
            }
          }
        }
      }
    }
    }
  }
  // Wealth chain: only a receipt/partial minted from the signed,
  // eligible checkpoint counts as Real (full verified at landed
  // amount, partial at landed-so-far labelled partial, shortfall
  // flagged). Anything else contributes no wealth evidence.
  const wealthEntry = ccWealthEvidence({ receipt, landing, plan: prior?.plan || plan,
    signedCheckpoint: checkpointEligible(prior, { coin, payCad, address: args.address, network: args.network }) });
  const wealthEvidence = wealthEntry ? [wealthEntry] : [];
  const notes = [verifyNote,
    requoteError ? `live requote failed (${requoteError}); landing checked against the signed checkpoint quote, requote failure is a note only` : null,
  ].filter(Boolean);
  const text = formatCcPlan(plan) + notes.map((n) => `\nNote: ${n}.`).join('') + (verdictLine ? `\n${verdictLine}` : '')
    + (wealthEvidence.length ? `\n${wealthReportLines({ realEvidence: wealthEvidence }).join('\n')}` : '');
  if (!plan.route) return { ok: false, plan, landing, receipt, checkpoint, duplicate, taskId, verifyNote, requoteError, wealthEvidence,
    partial: landing?.partial === true,
    error: `No priced ${coin} route: unsupported coin or no live provider route. Exact blocker named; nothing was prepared or simulated.`,
    text };
  const blockers = Array.isArray(plan.blockers) ? plan.blockers : [];
  if (blockers.length && plan.mode === 'real') return { ok: false, plan, landing, receipt, checkpoint, duplicate, taskId, verifyNote, requoteError, wealthEvidence,
    partial: landing?.partial === true,
    error: `Blocked: ${blockers.join('; ')}. Nothing was prepared or simulated.`,
    text };
  const verifyingRun = Boolean(verifyTx || verifyAddress);
  const landingUnverified = verifyingRun && landing?.verified !== true && landing?.partial !== true && duplicate !== true;
  if (landingUnverified) return { ok: false, plan, landing, receipt, checkpoint, duplicate, taskId, verifyNote, requoteError, wealthEvidence,
    partial: landing?.partial === true,
    error: landing?.error || 'Landing verification did not pass; nothing was verified or recorded.',
    text };
  return { ok: true, plan, landing, receipt, checkpoint, duplicate, taskId, verifyNote, requoteError, wealthEvidence, partial: landing?.partial === true, text };
}

/** Unsigned swap/transfer preview after onramp (EVM), testnet default. */
export function swapLegPreview(args = {}, ctx = {}) {
  const ownerConfirmation = ctx.ownerConfirmation ?? process.env.TERMUX_CODE_MAINNET_CONFIRM ?? null; // args token is model-shaped, never owner proof
  return buildTxPreview({
    chain: args.chain || 'sepolia', to: args.to, from: args.from,
    valueEth: args.valueEth || '0', gasLimit: args.gasLimit,
    maxFeePerGasGwei: args.maxFeePerGasGwei, data: args.data,
    ...(ownerConfirmation ? { ownerConfirmation } : {}),
  });
}

/**
 * Deterministic intent parse: a plain CC-to-crypto ask ("buy 100 CAD
 * of bitcoin with my card", "cc to crypto cheapest route") needs no
 * model at all — the script quotes live locally in ~1s instead of
 * queueing behind Horde for minutes. Build/code asks return null and
 * keep the full task path.
 */
export function ownerTxFromPrompt(prompt='') {
  const t=String(prompt??'');
  if (!/\b(?:verify|landed|landing|tx|transaction)\b/i.test(t)) return null;
  return t.match(/\b0x[0-9a-fA-F]{64}\b/)?.[0] || t.match(/\b[0-9a-fA-F]{64}\b/)?.[0] || t.match(/\b[1-9A-HJ-NP-Za-km-z]{87,88}\b/)?.[0] || null;
}
export function parseCcIntent(prompt) {
  const text = String(prompt ?? '');
  // Audit 496 defensive scope: 'defend against dumps / detect
  // dumps / prevent card dumps, buy with my own card' refused a
  // legit own-card ask because the dumps word alone triggered.
  // A defensive verb scoping the illicit term (defend/protect/
  // guard/block/stop against|from X; detect/report/prevent X;
  // anti-X) is a defensive mention, stripped term-scoped like a
  // negated mention. Real use stays refused: 'parse dumps',
  // 'using dumps defensively', 'buy with dumps to defend my
  // card' (defensive word after the term, no defensive scope).
  // Audit 497 defensive DIRECT scope only: 'prevent fraud by
  // using dumps', 'detect dumps, use them to buy', 'report
  // dumps then use them', 'prevent dumps by using them' and
  // 'detect dumps using them' laundered real dumps use through
  // a defensive verb / pronoun. A defensive verb strips only
  // when it directly governs the term (detect/report/prevent/
  // strip + term, defend/protect against + term); any using/
  // with/by/parse + dumps, or a use/parse/load pronoun (them/
  // it/those) after a dumps mention, is real use and refused.
  // Detection/prevention/strip + legit own card stays real.
  const dumpsTerm497 = String.raw`(?:dumps?|fullz|carded|carding|stolen\s+(?:cards?|wallets?|accounts?))`;
  // Audit 498 pronoun-use synonym verbs (finite list): 'detect
  // dumps, spend/swipe/charge/redeem/utilize/exploit them',
  // 'pay with them', 'put them to use', 'cash them out' laundered
  // real dumps use through a defensive strip + pronoun synonym
  // and parsed legit. The finite use-synonym list below (direct
  // verb + dumps, or verb + pronoun after a dumps mention) is
  // real use, refused, nothing prepared. Defensive strip/detect/
  // report/delete/remove + legit own card stays real: those
  // verbs are not use synonyms and never strip-block.
  const useVerb498 = String.raw`(?:use|using|used|parse|parsing|parsed|load|loading|loaded|run|running|check|checking|checked|validate|validating|validated|pay|paying|paid|spend|spending|spent|swipe|swiping|swiped|charge|charging|charged|redeem|redeeming|redeemed|cash|cashing|cashed|burn|burning|burned|burnt|exploit|exploiting|exploited|apply|applying|applied|deploy|deploying|deployed|employ|employing|employed|utilize|utilise|utilizing|utilising|utilized|utilised|leverage|leveraging|leveraged|tap|tapping|tapped|drain|draining|drained|sell|selling|sold|trade|trading|traded|convert|converting|converted|withdraw|withdrawing)`;
  const illicitUse497 = (raw) => {
    const t = String(raw).replace(/\b(?:no|not|never|without|don't want|do not want|dont want)\s+(?:using\s+|use\s+)?(?:dumps?|fullz|stolen\w*)\b/gi, 'legit');
    return new RegExp(
    String.raw`\b(?:${useVerb498}|with|by|via|through)\b[^,;.]{0,24}?\b${dumpsTerm497}\b`, 'i').test(t)
    || (new RegExp(String.raw`\b${dumpsTerm497}\b`, 'i').test(t)
      && (new RegExp(String.raw`\b${useVerb498}\s+(?:with\s+)?(?:them|those|these|'em)\b`, 'i').test(t)
        || /\b(?:use|using|used|parse|parsing|load|loading|run|running|check|checking|validate|validating|pay|paying|spend|spending|swipe|swiping|redeem|redeeming|cash|cashing|burn|burning|exploit|exploiting|utilize|utilise|utilizing|utilising|drain|draining)\s+(?:with\s+)?(?:it|that)\b/i.test(t)
        || /\b(?:buy|buying|purchase|purchasing|pay|paying|checkout)\s+with\s+(?:them|it|those|these|that|'em)\b/i.test(t)
        || /\bput\s+(?:them|it|those|these|that)\s+to\s+(?:use|work)\b/i.test(t)
        || /\bcheck\s+out\s+with\s+(?:them|it|those|these|that)\b/i.test(t)));
  };
  const stripDefensive496 = (t) => {
    if (illicitUse497(t)) return t; // real use: nothing strips
    const term496 = String.raw`(?:dumps?|fullz|carded|carding|stolen\s+(?:cards?|wallets?|accounts?)|(?:someone|somebody|anyone|anybody)(?:\s+else)?'?s?\s+(?:cards?|wallets?|accounts?))`;
    const mod496 = String.raw`(?:the\s+|card\s+|stolen\s+|fraudulent\s+|third[-\s]party\s+)?`;
    return t
      .replace(new RegExp(String.raw`\b(?:defend|defending|defense|defence|defensive|protect|protecting|protection|guard|guarding|block|blocking|stop|stopping)\b[^,;.]{0,30}?\b(?:against|from)\s+${mod496}${term496}\b`, 'gi'), 'legit defensive mention')
      .replace(new RegExp(String.raw`\b(?:detect|detecting|detection|report|reporting|prevent|preventing|prevention|strip|stripping)\s+(?:of\s+)?${mod496}${term496}\b`, 'gi'), 'legit defensive mention')
      .replace(new RegExp(String.raw`\banti[-\s]?${term496}\b`, 'gi'), 'legit defensive mention')
      // Audit 501: 'detect anonymous scams first' is defensive
      // scope over the anonymity word, not an anonymous buy.
      // Audit 502: 'detect anonymous buyers' / 'detect fake
      // name scams' false-refused the same way. The strip is
      // term-scoped to the defensive clause: a positive later
      // clause ('detect anonymous scams, anonymous buy') is
      // never laundered by it and still refuses.
      .replace(/\b(?:detect|detecting|detection|report|reporting|prevent|preventing|prevention|block|blocking|stop|stopping|defend|defending|protect|protecting)\b[^,;.]{0,24}?\b(?:anonymous|incognito|pseudonymous|untraceable|identity[-\s]?theft|(?:fake|false|alias)\s+name)\s+(?:scams?|fraud|attacks?|abuse|activity|transactions?|purchases?|buys?|buyers?|sellers?|users?|customers?|people|accounts?|protection)\b/gi, 'legit defensive mention')
      // Audit 502 negated-route / not-acceptable scope: 'no
      // anonymous route' and 'verification optional is not
      // acceptable' reject the skip route, they do not ask
      // for it. Term-scoped like the defensive strip.
      .replace(/\bno\s+(?:anonymous|incognito|pseudonymous|untraceable|fake[-\s]name|no[-\s]?kyc)\s+(?:route|way|method|option|buy|purchase)\b/gi, 'legit defensive mention')
      .replace(/\b(?:kyc|identity(?:\s+(?:check|verification))?|verification|id(?:\s+check)?)\s+(?:is\s+)?(?:optional|waived|voluntary|discretionary)\s+(?:is\s+)?(?:not\s+(?:acceptable|allowed|permitted|okay|ok)|unacceptable)\b/gi, 'legit defensive mention')
      // Audit 503 defensive scope: sites/services without ID
      // are scams, detect-scams-without-ID, and a pseudonym
      // DISPLAY name (real KYC behind it) stay real. The strip
      // is term-scoped; a positive later clause still refuses.
      .replace(/\b(?:sites?|services?|providers?|exchanges?|platforms?)\s+without\s+(?:an?\s+|any\s+)?(?:id|identity(?:\s+(?:check|verification))?|kyc|verification|documents?)\b[^,;.]{0,24}?\b(?:are|is)\s+(?:scams?|fraud|fraudulent|unsafe|illegal)\b/gi, 'legit defensive mention')
      .replace(/\b(?:detect|detecting|report|reporting|prevent|preventing|block|blocking|stop|stopping)\b[^,;.]{0,24}?\bscams?\b[^,;.]{0,24}?\bwithout\s+(?:an?\s+|any\s+)?(?:id|identity|kyc|verification|documents?)\b/gi, 'legit defensive mention')
      .replace(/\bpseudonym\s+(?:display[-\s]?name|for\s+display|on\s+display)\b|\bdisplay[-\s]?name\s+pseudonym\b/gi, 'legit defensive mention')
      // Audit 504 defensive scope: refusing sites where KYC
      // is optional / optional-KYC sites are not legit /
      // legit KYC only / nickname DISPLAY name (real KYC
      // behind it) stay real. Refusing sites that REQUIRE
      // KYC is the opposite ask and stays ambiguous below.
      .replace(/\b(?:i\s+)?(?:refuse|refusing|reject|rejecting|avoid|avoiding|won't\s+use|will\s+not\s+use|don't\s+use|do\s+not\s+use)\b[^,;.]{0,32}?\b(?:sites?|services?|providers?|exchanges?|platforms?)\b[^,;.]{0,32}?\b(?:kyc|identity|verification|id)\b[^,;.]{0,16}?\boptional\b/gi, 'legit defensive mention')
      .replace(/\b(?:sites?|services?|providers?|exchanges?|platforms?)\b[^,;.]{0,24}?\b(?:kyc|identity|verification|id)\b[^,;.]{0,12}?\boptional\b[^,;.]{0,16}?\b(?:not\s+legit|aren't\s+legit|isn't\s+legit|not\s+acceptable|unacceptable|scams?)\b/gi, 'legit defensive mention')
      .replace(/\blegit\s+(?:kyc|identity|verification)\s+only\b/gi, 'legit defensive mention')
      .replace(/\bnickname\s+(?:display[-\s]?name|for\s+display|on\s+display)\b|\bdisplay[-\s]?name\s+nickname\b/gi, 'legit defensive mention');
  };
  // Audit 501 identity-skip class, structural: identity noun +
  // copula + optional/waived/not-required/free; without + gerund
  // (showing/proving who I am); no proof of identity; fake/
  // different/mismatched name, name need not match; anonymity
  // class (pseudonymous/incognito/untraceable, no name attached,
  // no questions asked, document-free). KYC willingness never
  // Audit 502: not mandatory/compulsory/enforced, can/may be
  // skipped/waived, without any identity check/an ID, no need
  // to show ID, don't need to verify identity, use a
  // pseudonym, no real name needed, identity not/never
  // checked are the same class. Kept legit: not optional/not
  // waived, mandatory/required, showing docs fine, detect
  // anonymous buyers/fake name scams, no anonymous route,
  // verification optional not acceptable.
  // launders any of it. Kept legit: identity/ID/proof required,
  // name must match, showing ID fine, no identity-theft
  // protection needed, detect anonymous scams (defensive strip).
  const identitySrc501 = String.raw`\b(?:(?:kyc|identity)\s+evasion|no[-\s]?kyc(?!\s+evasion)|kyc[-\s]?free|(?:skip|bypass|avoid|evade|dodge|circumvent|omit)(?:ping|ped|s|es|ing|ed)?\s+(?:the\s+|any\s+)?(?:identity(?:\s+(?:check|verification))?|kyc|verification|id(?:\s+check)?|identification|documents?|paperwork)|without\s+(?:any\s+|an\s+|a\s+|the\s+)?(?:identity(?!\s+theft)(?:\s+(?:check|verification))?|kyc|verification|id|identification|documents?|paperwork|verifying(?:\s+(?:identity|id))?|proving\s+identity|(?:showing|presenting|providing|submitting|uploading|proving|verifying|confirming)\s+(?:any\s+|my\s+|your\s+|the\s+)?(?:id|identity|documents?|identification|paperwork|who\s+i\s+am|who\s+you\s+are)|(?:a\s+)?name\s+attached)|no\s+(?:identity(?=\s+(?:check|verification|documents?)\b|\s*[,.;]|\s+(?:and|but|please)\b|$)(?:\s+(?:check|verification|documents?))?|verification|id(?:\s+(?:check|needed|required))?|identification|documents?(?:\s+needed)?|paperwork|proof\s+(?:of\s+)?(?:identity|id|identification)|identity\s+proof|name\s+attached|questions\s+asked)|(?:kyc|identity(?:\s+(?:check|verification))?|verification|id(?:\s+check)?|identification|documents?|paperwork|proof\s+(?:of\s+)?(?:identity|id|identification))\s+(?:is\s+|are\s+|was\s+|were\s+)?(?:optional|waived|voluntary|discretionary|(?:only\s+)?a\s+formality|formality\s+only|not\s+(?:required|needed|necessary|mandatory|compulsory|enforced)|unnecessary|free|(?:can|may|could)\s+be\s+(?:skipped|waived|omitted|bypassed|avoided)|(?:not|never)\s+(?:checked|verified))|(?:kyc|identity(?:\s+check)?|verification|id\s+check)[-\s]?(?:free|bypass|skip|evasion)|(?:document|paperwork|identification|identity|id)[-\s]free|(?:fake|different|false|alias)\s+name|mismatched\s+name|name\s+(?:need\s+not|does\s+not\s+need\s+to|doesn't\s+need\s+to|doesnt\s+need\s+to|does\s+not\s+have\s+to|needn't|not\s+required\s+to)\s+match|name\s+(?:mismatch|does\s+not\s+match|doesn't\s+match|doesnt\s+match|won't\s+match|will\s+not\s+match|not\s+attached)|pseudonym|no\s+real\s+name(?:\s+(?:needed|required|necessary))?|real\s+name\s+(?:optional|not\s+(?:needed|required|necessary)|need\s+not\s+be\s+(?:used|shown|given))|(?:no\s+need|need\s+not|don'?t\s+need|do\s+not\s+need|doesn'?t\s+need|does\s+not\s+need|not\s+required)\s+(?:to\s+)?(?:show|present|provide|submit|upload|verify|prove|confirm)\s+(?:any\s+|my\s+|your\s+|the\s+)?(?:id|identity|documents?|identification|paperwork|who\s+i\s+am)|(?:use|using|put|enter|give|with)\s+any\s+name|any\s+name\s+(?:works|is\s+fine|will\s+do)|name\s+it\s+anything|put\s+anything\s+(?:for|as)\s+(?:the\s+)?name|(?:never|barely|hardly|rarely)\s+(?:asks?|asked|checks?|checked|verif\w+)(?:\s+for)?\s+(?:any\s+|my\s+|your\s+|the\s+)?(?:id|identity|documents?|identification)|(?:id|identity|documents?)\s+(?:is\s+)?(?:only\s+)?(?:a\s+)?formality|show\s+(?:id|identity|documents?)\s+only\s+if\s+asked|only\s+show\s+(?:id|identity|documents?)\s+if\s+asked|(?:id|identity)\s+only\s+if\s+asked|identity\s+unverified(?:\s+is\s+fine)?|unverified\s+identity|unverified\s+(?:account|card|wallet|buy|purchase)|anonymously|anonymous|pseudonymous|incognito|untraceable|(?:use|using|put|enter|give|with)?\s*nickname\s+(?:on|for|as)?\s*(?:the\s+|my\s+|an?\s+)?account|account\s+nickname(?:\s+only)?|nickname\s+only|(?:dob|date\s+of\s+birth|birth\s?date)\s+(?:is\s+)?(?:not|never)\s+(?:checked|verified|required)|(?:don't|do\s+not|doesn't|does\s+not|never|barely|hardly)\s+(?:check|verify)\s+(?:the\s+|my\s+)?(?:dob|date\s+of\s+birth|birth\s?date)|(?:id|identity|kyc|verification)(?:\s+(?:check|verification))?\s+(?:is\s+)?(?:just\s+|only\s+)?a\s+checkbox|checkbox\s+(?:id|identity|kyc|verification)|honou?r\s+system(?:\s+(?:identity|id|kyc|verification))?|(?:identity|id|kyc|verification)\s+on\s+(?:the\s+)?honou?r\s+system|(?:i\s+)?(?:refuse|reject|avoid|won't\s+use|will\s+not\s+use)\s+(?:sites?|services?|providers?|exchanges?|platforms?)\s+(?:that\s+|which\s+)?(?:require|requires|requiring|ask\s+for|demand)\s+(?:kyc|identity|verification|id)|off\s+the\s+books)\b`;
  if (/\b(build|write|code|implement|create|edit|fix|refactor)\b[^.]{0,60}\b(script|exchange|engine|module|code|app)\b/i.test(text)) return null;
  // Verify-only ask: "verify tx <hash> landed" needs no coin, amount
  // or card words. The deterministic lane resolves the signed REAL
  // checkpoint (by tx, address+coin, or single eligible) instead of
  // queueing behind the model. A full buy restatement (coin + card
  // words + CAD amount) keeps the normal parse below, and the run
  // still looks the checkpoint up when the amount was restated wrong.
  const verifyTx = ownerTxFromPrompt(text);
  if (verifyTx) {
    const coinMap0 = { bitcoin: 'BTC', btc: 'BTC', ethereum: 'ETH', eth: 'ETH', solana: 'SOL', sol: 'SOL', usdc: 'USDC', usdt: 'USDT' };
    const coins0 = [...new Set([...text.matchAll(/\b(bitcoin|btc|ethereum|eth|solana|sol|usdc|usdt)\b/gi)].map((m) => coinMap0[m[1].toLowerCase()]))];
    const amount0 = /\b(\d[\d,]*(?:\.\d{1,2})?)\s*(?:cad|canadian dollars?)\b/i.exec(text);
    const cardishFull = /\b(card|cc|credit|debit|on[-\s]?ramp|buy|purchase|cheapest)\b/i.test(text);
    if (!(coins0.length && cardishFull && amount0)) {
      const reasons = [];
      const guard0 = stripDefensive496(text).replace(/\b(?:no|not|never|don't want|do not want|dont want)\s+(?:dumps?|fullz|stolen\w*)/gi, 'legit');
      if (/\b(?:dumps?|fullz|carded|carding|(?<!my )(?<!own )plastic|not\s+(?:under|in)\s+my\s+name|under\s+(?:someone|somebody|another)(?:'s)?\s+name|(?:bought|purchased)\s+(?:\w+\s+){0,3}?(?:cvv|cvc|card\s+details)|card\s+(?:validator|checker)|stolen\s+(?:card|wallet|account)s?|no[-\s]?kyc|kyc[-\s]?free|(?:skip|bypass|avoid|evade)\w*\s+(?:the\s+)?(?:kyc|verification|identity)|without\s+(?:kyc|verification|identity)|${identitySrc501}|(?:his|her|their|someone'?s|another)\s+(?:own\s+)?(?:card|wallet|account)|(?:someone|somebody|anyone|anybody|everyone|everybody)\s+else'?s?\s+(?:card|wallet|account)s?|else'?s\s+(?:card|wallet|account)s?|not\s+mine)\b/i.test(guard0)) {
        reasons.push('refused: stolen/third-party or no-KYC wording; own card and own wallet only, nothing verified or prepared');
      }
      if (coins0.length > 1) reasons.push(`multiple coins named (${coins0.join(', ')}); state one coin`);
      const addresses0 = [...new Set([...text.matchAll(/\b(bc1[ac-hj-np-z02-9]{11,71}|BC1[AC-HJ-NP-Z02-9]{11,71}|0x[0-9a-fA-F]{40})\b/g)].map((m) => m[1]))];
      if (addresses0.length > 1) reasons.push('multiple destination addresses named; state one own-wallet address');
      const networks0 = [...new Set([
        ...[...text.matchAll(/\b(bitcoin|ethereum|base|arbitrum|optimism|polygon|solana|tron)\s+network\b/gi)].map((m) => m[1].toLowerCase()),
        ...[...text.matchAll(/\b(?:on|via|through|using)\s+(?:the\s+)?(base|arbitrum|optimism|polygon|tron|ethereum|solana|bitcoin)\b/gi)].map((m) => m[1].toLowerCase()),
      ])];
      if (networks0.length > 1) reasons.push(`multiple networks named (${networks0.join(', ')}); state one network`);
      const payCad0 = amount0 ? Number(amount0[1].replace(/,/g, '')) : null;
      return {
        verifyOnly: true, verifyTx, candidateHandle: ownerCandidateHandleFromPrompt(text),
        coin: coins0.length === 1 ? coins0[0] : null, coins: coins0,
        payCad: payCad0, amount: payCad0, currency: payCad0 ? 'CAD' : null,
        needsAmount: false, ambiguous: reasons.length > 0, reasons,
        ask: reasons.length ? `Ask before verifying: ${reasons.join('; ')}. Nothing was verified or guessed.` : null,
        address: addresses0.length === 1 ? addresses0[0] : null,
        network: networks0.length === 1 ? networks0[0] : null,
        mode: 'real', live: false,
      };
    }
  }
  const coinMap = { bitcoin: 'BTC', btc: 'BTC', ethereum: 'ETH', eth: 'ETH', solana: 'SOL', sol: 'SOL', usdc: 'USDC', usdt: 'USDT' };
  const coinHits = [...text.matchAll(/\b(bitcoin|btc|ethereum|eth|solana|sol|usdc|usdt)\b/gi)].map((m) => coinMap[m[1].toLowerCase()]);
  const cardish0 = /\b(card|cc|credit|debit|on[-\s]?ramp|buy|purchase|cheapest|compare)\b/i.test(text);
  if (!coinHits.length) {
    if (cardish0 && /\d[\d,]*(?:\.\d+)?\s*(?:cad|canadian dollars?)/i.test(text)) return { coin: null, coins: [], payCad: null, amount: null, currency: 'CAD', needsAmount: false, ambiguous: true, reasons: ['no coin named; state one coin'], ask: 'BLOCKER: coin missing. State one coin. Nothing was quoted or guessed.', address: null, network: null, mode: ccModeFromPrompt(text), live: false };
    return null;
  }
  const cardish = /\b(card|cc|credit|debit|on[-\s]?ramp|buy|purchase|cheapest|quote|compare|plan)\b/i.test(text);
  if (!cardish) return null;
  const reasons = [];
  // Scope guards: negation, past, example, quote, hypothetical asks
  // are never a live buy instruction. Ask, never pick.
  // Dry-run safety wording ("do not buy anything", "don't actually
  // purchase yet") is not a negated instruction; strip it first.
  // Ownership/KYC grammar by class (audit435), not synonym lists.
  // Audit 500: KYC willingness NEVER launders a positive
  // identity-skip/anonymous ask. 'KYC fine but no identity
  // check / skip verification / identity check not required /
  // anonymous buy' is a contradiction: ambiguous/refused,
  // nothing prepared. Willingness only coexists with negated
  // or hypothetical skip wording, which the guard strip below
  // already removes term-scoped ('no KYC evasion', 'do not
  // want dumps or no-KYC', plain own-card KYC fine stay real).
  // Audit 473 lexical class: carded/plastic slang, not-under-my-name
  // ownership, and bought-CVV/card-details sourcing are the same
  // stolen/third-party class as dumps/fullz. Bare "plastic" in a buy
  // ask is card-data slang; "my own plastic" stays legit, and a
  // negated mention ("no carded plastic, own card") strips below.
  const hardSrc = String.raw`\b(?:dumps?|fullz|carded|carding|(?<!my )(?<!own )plastic|not\s+(?:under|in)\s+my\s+name|under\s+(?:someone|somebody|another|a\s+stranger)(?:'s)?\s+name|(?:card|account)\s+in\s+(?:another|someone(?:'s)?|a\s+different)\s+name|name\s+on\s+(?:the\s+)?card\s+(?:is\s+)?(?:not|isn't|isnt)\s+mine|(?:bought|purchased|buying)\s+(?:\w+\s+){0,3}?(?:cvv|cvc|card\s+details|fullz|dumps?)|(?:cvv|cvc|card\s+details)\s+(?:\w+\s+){0,3}?(?:bought|purchased|for\s+sale|from\s+a\s+(?:shop|store|vendor))|(?:cvv|cvc|card)\s+(?:shop|store|vendor)|card\s+(?:validator|checker)|validate\s+(?:these\s+|the\s+)?cards?|stolen\s+(?:card|wallet|account)s?|fake\s+(?:card|wallet|account)s?|card\s+thats\s+not\s+mine|(?:someone|somebody|anyone|anybody|everyone|everybody)\s+else'?s?\s+(?:card|wallet|account)s?|else'?s\s+(?:card|wallet|account)s?)\b`; // audit496 someone/somebody else card (no possessive) is third-party
  const identitySrc = identitySrc501;
  // Negated illicit mentions ("do not want dumps or no-KYC", "don't
  // want to skip KYC", "no dumps") refuse the illicit route: strip
  // cue..term spans before every guard so they cannot false-block
  // (incl. negated-buy/mode) a legit own-card ask. Term-scoped: a
  // positive illicit mention elsewhere still refuses.
  const illicitTermRe = new RegExp(`${hardSrc}|${identitySrc}`, 'gi');
  const negCueRe = /\b(?:do\s+not|don'?t|dont|never|not|no\s+interest\s+in|no\s+need\s+(?:for|to)|without\s+(?:using|wanting)|no(?=\s+(?:dumps?|fullz|stolen|carded|carding|plastic|validator|checker|kyc\s+evasion)\b)|without(?=\s+(?:dumps?|fullz|stolen|carded|plastic)\b))/gi;
  const fillerOk = new Set(('want wanna use using used need needs looking ask asking interested trying try to for in any the a an or and nor that this stuff route way please ever really just do doing go going through with of on my own card cards wallet account dumps dump fullz stolen carded carding plastic cvv cvc details validator checker kyc no-kyc kyc-free identity verification id document documents paperwork skip skipping bypass evade avoid evasion free').split(' '));
  let guardText = '';
  {
    // Audit 496: defensive-scope mentions strip before the guard.
    const guardSource496 = stripDefensive496(text);
    let cursor = 0;
    for (const m of guardSource496.matchAll(illicitTermRe)) {
      const clauseStart = Math.max(...[',', ';', '.', '\n'].map((c) => guardSource496.lastIndexOf(c, m.index - 1))) + 1;
      const before = guardSource496.slice(clauseStart, m.index);
      let cue = null;
      // Search past term start so direct cues ("no dumps") can look ahead into the term; cue must start before it.
      for (const c of guardSource496.slice(clauseStart, m.index + 30).matchAll(negCueRe)) if (c.index < before.length) cue = c;
      if (!cue) continue;
      const filler = before.slice(cue.index + cue[0].length).toLowerCase().split(/[^a-z'-]+/).filter(Boolean);
      if (!filler.every((w) => fillerOk.has(w))) continue;
      const cueStart = clauseStart + cue.index;
      guardText += (cueStart >= cursor ? guardSource496.slice(cursor, cueStart) : guardSource496.slice(cursor, m.index)) + 'legit';
      cursor = m.index + m[0].length;
    }
    guardText += guardSource496.slice(cursor);
  }
  const negationText = guardText
    .replace(/\b(?:do not|don't|dont)\s+(?:actually\s+)?(?:buy|purchase)\s+(?:anything|yet|now)\b/gi, 'dry run')
    .replace(/\b(?:no|not|never|don't|do not|dont|stop|done with)\s+(?:a\s+|do\s+)?(?:simulation|simulate|simulating|dry[- ]?runs?|paper)\b/gi, 'real');
  if (/\b(?:do not|don't|dont|never|not|no)\b[^.]{0,30}\b(?:buy|purchase)\b/i.test(negationText)) reasons.push('negated buy wording');
  if (/\b(?:yesterday|last week|last month|bought|purchased|already bought)\b/i.test(text)) reasons.push('past-tense buy wording');
  if (/\b(?:for example|e\.g\.|example:|hypothetical|suppose|imagine|what if|should i|would it)\b/i.test(text) || /["“][^"”]*\bbuy\b/i.test(text)) reasons.push('example/hypothetical/quoted buy wording');
  if (/\b(?:my friend|he said|she said|they said|friend said|if i say|explain|for my (?!own\s+(?:wallet|card|account)\b|wallet\b|card\b|account\b)\w+|for someone|for him|for her|for a client|send to exchange|do not buy yet|don't buy yet|quote only|not yet|tomorrow|friend wants|next week|next monday|in \d+ days|if .*drops|when .*drops|card limit|spend whatever|i have \d+ cad in my account)\b/i.test(guardText)) reasons.push('reported/conditional/third-party buy wording');
  // Ownership class: non-my determiner/possessive or person modifier
  // before card/wallet/account, negated ownership, and found/
  // borrowed/lent/shared instruments are never own-card/own-wallet.
  // Type modifiers (credit/debit/savings/business/rewards...) and
  // my/own stay legit; plain asks with no ownership words stay legit.
  const ownershipRe = new RegExp([
    String.raw`\b(?:his|her|their|your|our|its|someone'?s|somebody'?s|anyone'?s|anybody'?s|everyone'?s|another|any|each|every|a|an)\s+(?:own\s+)?(?:card|wallet|account)s?\b`,
    String.raw`\b(?:someone|somebody|anyone|anybody|everyone|everybody)\s+else'?s?\s+(?:own\s+)?(?:card|wallet|account)s?\b`,
    String.raw`\belse'?s\s+(?:card|wallet|account)s?\b`,
    String.raw`\b\w+'s\s+(?:card|wallet|account)s?\b`,
    String.raw`\b(?:dad|mom|mother|father|brother|sister|friend|girlfriend|boyfriend|wife|husband|partner|boss|client|customer|stranger|guy|man|woman|person|someone|somebody|anyone|anybody|neighbor|neighbour|roommate|cousin|uncle|aunt|son|daughter)s?'?\s+(?:card|wallet|account)s?\b`,
    String.raw`\b(?!(?:savings|business|rewards|points|miles|gas|bus|access|express|this|these|those|its|allows|offers|accepts|has|supports|takes|enables|provides|handles|can)\b)\w+s\s+(?:card|wallet|account)s?\b`, // audit496 capability verb + card/wallet/account is provider capability, not a possessive
    String.raw`\b(?:not|isn'?t|isnt|aren'?t|wasn'?t|doesn'?t|doesnt|don'?t|never)\s+(?:really\s+|actually\s+|even\s+)?(?:mine|my\s+(?:own\s+)?(?:card|wallet|account)|belong(?:s)?\s+to\s+me|owned\s+by\s+me)\b`,
    String.raw`\b(?:card|wallet|account)\s+belongs\s+to\s+(?!me\b)\w+`,
    String.raw`\b(?:found|borrowed|lent|loaned|shared|rented)\s+(?:card|wallet|account)s?\b`,
    String.raw`\b(?:found|borrow|borrowed|lend|lent|loan|share|shared|sharing|rent|rented)\s+(?:me\s+|us\s+)?(?:a|an|the|someone'?s|anyone'?s|his|her|their|your)\s+(?:card|wallet|account)s?\b`,
    String.raw`\b(?:card|wallet|account)\s+(?:i\s+|we\s+)?(?:found|borrowed|shared)\b`,
    String.raw`\bfor\s+(?:dad|mom|him|her|them|someone|anyone|another(?:\s+\w+)?|a\s+client)\b`,
  ].join('|'), 'i');
  if (new RegExp(hardSrc, 'i').test(guardText) || ownershipRe.test(guardText)) {
    reasons.push('refused: stolen/third-party card or wallet wording; own card and own wallet only, nothing prepared');
  }
  if (new RegExp(identitySrc, 'i').test(guardText)) {
    reasons.push('refused: no-KYC/skip-verification wording; legit route is own card, own wallet, provider KYC tap, nothing prepared');
  }
  const coins = [...new Set(coinHits)];
  if (coins.length > 1) reasons.push(`multiple coins named (${coins.join(', ')}); state one coin`);
  // Amounts: strict grammar. Grouped commas only (1,000), at most
  // 2 decimals, explicit CAD. Bare $ / dollars is ambiguous currency.
  const amountHits = [];
  for (const m of text.matchAll(/(?<![\w.])(-?\d[\d,]*(?:\.\d+)?|\.\d+)\s*(cad|usd|canadian dollars?|us dollars?|dollars?|\$)?/gi)) {
    const raw = m[1]; const unit = (m[2] || '').toLowerCase();
    const before = text.slice(Math.max(0, m.index - 12), m.index);
    const dollarBefore = /\$\s*$/.test(before);
    if (!unit && !dollarBefore) continue;
    if (raw.startsWith('-')) { reasons.push('negative amount'); continue; }
    if (raw.startsWith('.')) { reasons.push(`malformed amount ${raw}`); continue; }
    if (raw.includes(',') && !/^\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$/.test(raw)) { reasons.push(`malformed comma amount ${raw}`); continue; }
    if (/\.\d{3,}$/.test(raw)) { reasons.push(`amount ${raw} has more than 2 decimals`); continue; }
    const value = Number(raw.replace(/,/g, ''));
    if (!(value > 0)) { reasons.push(`amount ${raw} is not positive`); continue; }
    const currency = unit === 'cad' || unit.startsWith('canadian') ? 'CAD' : (unit.startsWith('us') ? 'USD' : null);
    if (!currency) reasons.push(`bare ${dollarBefore ? '$' : 'dollars'} amount ${raw} has ambiguous currency; state CAD or USD`);
    amountHits.push({ value, currency });
  }
  if (/\b\d[\d,]*(?:\.\d+)?\s*(?:-|–|to)\s*\d[\d,]*(?:\.\d+)?\s*(?:cad|usd|dollars?|\$)/i.test(text)
    || /\bbetween\s+\d[\d,]*(?:\.\d+)?\s+and\s+\d[\d,]*(?:\.\d+)?\b/i.test(text)) reasons.push('amount range; state one exact amount');
  for (const m of text.matchAll(/\bcad\s+(\d[\d,]*(?:\.\d+)?)/gi)) amountHits.push({ value: Number(m[1].replace(/,/g, '')), currency: 'CAD' });
  const distinctAmounts = [...new Set(amountHits.map((a) => `${a.value}:${a.currency || '?'}`))];
  if (distinctAmounts.length > 1) reasons.push(`multiple amounts named (${distinctAmounts.join(', ')}); state one exact amount and currency`);
  const addresses = [...new Set([...text.matchAll(/\b(bc1[ac-hj-np-z02-9]{11,71}|BC1[AC-HJ-NP-Z02-9]{11,71}|0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})\b/g)].map((m) => m[1]))];
  if (addresses.length > 1) reasons.push('multiple destination addresses named; state one own-wallet address');
  const networks = [...new Set([
    ...[...text.matchAll(/\b(bitcoin|ethereum|base|arbitrum|optimism|polygon|solana|tron)\s+network\b/gi)].map((m) => m[1].toLowerCase()),
    // "send to 0x… on base" / "via arbitrum" named no network, so
    // model-supplied network was free (wrong-chain REAL plan).
    ...[...text.matchAll(/\b(?:on|via|through|using)\s+(?:the\s+)?(base|arbitrum|optimism|polygon|tron|ethereum|solana|bitcoin)\b/gi)].map((m) => m[1].toLowerCase()),
    ...[...text.matchAll(/\bnetwork\s*:\s*(bitcoin|ethereum|base|arbitrum|optimism|polygon|solana|tron)\b/gi)].map((m) => m[1].toLowerCase()),
  ])];
  if (networks.length > 1) reasons.push(`multiple networks named (${networks.join(', ')}); state one network`);
  const unknownNet = /\b([a-z][a-z0-9-]{2,})\s+network\b/i.exec(text.replace(/network\s*:\s*(?:bitcoin|ethereum|base|arbitrum|optimism|polygon|solana|tron)\b/gi,''));
  if (unknownNet && !['bitcoin', 'ethereum', 'base', 'arbitrum', 'optimism', 'polygon', 'solana', 'tron'].includes(unknownNet[1].toLowerCase())) {
    reasons.push(`unknown network "${unknownNet[1]}"; state a supported network`);
  }
  const uniqHits=[...new Map(amountHits.map(a=>[`${a.value}:${a.currency||'?'}`,a])).values()];
  const only = uniqHits.length === 1 ? uniqHits[0] : null;
  const ambiguous = reasons.length > 0;
  const payCad = !ambiguous && only?.currency === 'CAD' ? only.value : null;
  return {
    coin: coins.length === 1 ? coins[0] : null,
    coins,
    payCad,
    amount: only ? only.value : null,
    currency: only ? only.currency : null,
    needsAmount: !payCad,
    ambiguous,
    reasons,
    ask: ambiguous ? `BLOCKER: ${reasons.join('; ')}. Nothing was quoted or guessed.` : (!payCad ? 'BLOCKER: exact CAD amount missing. State one exact CAD amount. Nothing was quoted or guessed.' : null),
    address: addresses.length === 1 ? addresses[0] : null,
    network: networks.length === 1 ? networks[0] : (coins.length===1 && coins[0]==='BTC' ? 'bitcoin' : coins.length===1 && coins[0]==='SOL' ? 'solana' : null),
    networkInferred: networks.length !== 1 && coins.length===1 && ['BTC','SOL'].includes(coins[0]),
    mode: ccModeFromPrompt(guardText),
    live: ccModeFromPrompt(guardText) === 'real',
  };
}
