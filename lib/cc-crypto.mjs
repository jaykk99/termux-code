// CC-to-crypto deterministic fast path: live prices, exact buy math,
// coin address validation, official-domain check, buy plan, receipts.
// No model guessing: every number here is fetched live (source+time)
// or computed exactly from fetched inputs. Owner's own card/wallet,
// legit providers only. Card details live in the vault (masked on
// display; this module never writes a card number or seed into a
// plan, receipt, report or file).
import { validateAddress, parseDecimal, formatDecimal, redactSecrets } from './money.mjs';
import { decodePercentIdentity } from './models.mjs';
import { redactDeep } from './secret-guard.mjs';
import { createHash } from 'node:crypto';

const UNIT = 10n ** 18n;
const div = (a, b) => (b === 0n ? null : (a * UNIT) / b);

export const COINS = Object.freeze({
  BTC: { id: 'bitcoin', kraken: 'XXBTZCAD', networks: ['bitcoin'] },
  ETH: { id: 'ethereum', kraken: 'XETHZCAD', networks: ['ethereum', 'base', 'arbitrum', 'optimism', 'polygon'] },
  SOL: { id: 'solana', kraken: 'SOLCAD', networks: ['solana'] },
  // USDC on Solana and USDT on Tron are deliberately not listed: verifyLanding
  // has no SPL/TRC20 proof path, so validation and plans must reject them up
  // front instead of accepting an address that can never be verified (audit 483).
  USDC: { id: 'usd-coin', kraken: null, networks: ['ethereum', 'base', 'polygon', 'arbitrum'] },
  USDT: { id: 'tether', kraken: null, networks: ['ethereum', 'solana', 'polygon'] },
});

// Official domains only. Anything else claiming to be these is a scam
// until proven otherwise. Checked 2026-12-18.
export const OFFICIAL_DOMAINS = Object.freeze({
  moonpay: ['moonpay.com'], transak: ['transak.com'], ramp: ['ramp.network'],
  coinbase: ['coinbase.com'], kraken: ['kraken.com'], newton: ['newton.co'],
  shakepay: ['shakepay.com'], bitbuy: ['bitbuy.ca'], banxa: ['banxa.com'],
  paybis: ['paybis.com'], binance: ['binance.com'],
});

export function checkOfficialDomain(input) {
  let host = '';
  try { host = new URL(String(input).includes('://') ? input : `https://${input}`).hostname.toLowerCase(); } catch { return { ok: false, error: 'not a URL/host' }; }
  for (const [name, domains] of Object.entries(OFFICIAL_DOMAINS)) {
    if (domains.some((d) => host === d || host.endsWith(`.${d}`))) return { ok: true, provider: name, host };
  }
  const lookalike = Object.keys(OFFICIAL_DOMAINS).find((n) => host.includes(n));
  return { ok: false, host, warning: lookalike ? `LOOKALIKE: ${host} contains "${lookalike}" but is not the official domain. Do not enter card details.` : `${host} is not a known official provider domain. Verify from the provider's own site/app before entering card details.` };
}

const B58 = /^[1-9A-HJ-NP-Za-km-z]+$/;
const B58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
/** Decode base58 to bytes; null when malformed. */
function base58Decode(s) {
  if (!B58.test(s)) return null;
  let n = 0n;
  for (const ch of s) n = n * 58n + BigInt(B58_ALPHABET.indexOf(ch));
  const bytes = [];
  while (n > 0n) { bytes.unshift(Number(n & 0xffn)); n >>= 8n; }
  for (const ch of s) { if (ch === '1') bytes.unshift(0); else break; }
  return Buffer.from(bytes);
}

/** BIP-173/350 bech32(m) checksum verify for bc1 addresses. */
export function verifyBech32Checksum(address) {
  const a = String(address || '');
  if (a !== a.toLowerCase() && a !== a.toUpperCase()) return false;
  const lower = a.toLowerCase();
  const pos = lower.lastIndexOf('1');
  if (pos < 1 || pos + 7 > lower.length) return false;
  const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
  const hrp = lower.slice(0, pos);
  const data = [];
  for (const ch of lower.slice(pos + 1)) { const v = CHARSET.indexOf(ch); if (v < 0) return false; data.push(v); }
  const polymod = (values) => {
    const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
    let chk = 1;
    for (const v of values) {
      const top = chk >> 25;
      chk = ((chk & 0x1ffffff) << 5) ^ v;
      for (let i = 0; i < 5; i++) if ((top >> i) & 1) chk ^= GEN[i];
    }
    return chk;
  };
  const expand = [...hrp].map((c) => c.charCodeAt(0) >> 5).concat([0], [...hrp].map((c) => c.charCodeAt(0) & 31));
  const pm = polymod(expand.concat(data));
  return pm === 1 || pm === 0x2bc830a3; // bech32 or bech32m (taproot)
}
/** Base58Check double-SHA256 verify for legacy/P2SH BTC addresses. */
export function verifyBase58Check(address) {
  const bytes = base58Decode(String(address || ''));
  if (!bytes || bytes.length !== 25) return false;
  const payload = bytes.subarray(0, 21);
  const check = createHash('sha256').update(createHash('sha256').update(payload).digest()).digest();
  return bytes.subarray(21).equals(check.subarray(0, 4));
}
/** Validate a coin delivery address + network; warnings never hide a bad shape. */
export function validateCoinAddress(coin, address, network = null) {
  const c = String(coin || '').toUpperCase();
  const a = String(address || '').trim();
  if (!COINS[c]) return { ok: false, error: `unknown coin ${coin}` };
  if (!a) return { ok: false, error: 'empty address' };
  if (/\s/.test(a)) return { ok: false, error: 'address contains whitespace' };
  if (/^0x0{40}$/i.test(a)) return { ok: false, error: 'zero address is a burn address, not an own wallet; copy your receive address from your wallet' };
  if (a === '11111111111111111111111111111111') return { ok: false, error: 'Solana system program address is not an own wallet; copy your receive address from your wallet' };
  const net = network ? String(network).toLowerCase() : null;
  if (net && !COINS[c].networks.includes(net)) {
    return { ok: false, error: `network mismatch: ${c} does not deliver on ${network} here (supported: ${COINS[c].networks.join(', ')}). Wrong-network sends can be unrecoverable.` };
  }
  // Stablecoins live on many networks with two address shapes: shape
  // alone never picks the network, and shape/network must agree.
  if (c === 'USDC' || c === 'USDT') {
    if (!net) return { ok: false, error: `network required for ${c}: state the exact network (${COINS[c].networks.join(', ')}); address shape alone does not pick it. Wrong-network sends can be unrecoverable.`, needsNetwork: true };
    const evmNet = ['ethereum', 'base', 'arbitrum', 'optimism', 'polygon'].includes(net);
    if (evmNet && !/^0x/i.test(a)) return { ok: false, error: `address shape mismatch: ${c} on ${net} needs a 0x EVM address, got a non-EVM shape.` };
    if (net === 'solana' && /^0x/i.test(a)) return { ok: false, error: `address shape mismatch: ${c} on solana needs a base58 Solana address, got a 0x EVM address.` };
    if (net === 'tron' && !/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(a)) return { ok: false, error: `address shape mismatch: ${c} on tron needs a T... Tron address.` };
    if (net === 'tron') {
      const bytes = base58Decode(a);
      if (!bytes || bytes.length !== 25 || bytes[0] !== 0x41 || !verifyBase58Check(a)) return { ok: false, error: 'Tron address checksum/shape fails: copy it again from the wallet; do not send.' };
      return { ok: true, coin: c, address: a, short: `${a.slice(0, 6)}…${a.slice(-4)}`, network: 'tron', checksum: 'base58check verified' };
    }
  }
  if (c === 'ETH' && net === 'solana') return { ok: false, error: 'network mismatch: ETH does not deliver on solana here.' };
  if (c === 'ETH' || ((c === 'USDC' || c === 'USDT') && /^0x/i.test(a))) {
    const v = validateAddress(a);
    if (!v.ok) return { ok: false, error: v.error };
    const warnings = [];
    if (/none/.test(v.checksum)) warnings.push('No EIP-55 mixed-case checksum: supply the checksummed address and eyeball first/last characters.');
    return { ok: true, coin: c, address: v.address, short: v.short, checksum: v.checksum, network: net || 'ethereum', networkAssumed: !net, warnings: net ? warnings : [...warnings, 'Network not stated: ethereum assumed for shape check only; state the exact network before sending.'] };
  }
  if (c === 'BTC') {
    const bech = /^(bc1)[ac-hj-np-z02-9]{11,71}$/i.test(a);
    if (bech && /[a-z]/.test(a) && /[A-Z]/.test(a)) {
      return { ok: false, error: 'BTC bech32 address mixes upper and lower case; use the exact lowercase/uppercase form from the wallet (checksum fails when mixed).' };
    }
    if (bech) {
      if (!verifyBech32Checksum(a)) return { ok: false, error: 'BTC bech32 checksum fails: address is mistyped or corrupted. Copy it again from the wallet; do not send.' };
      return { ok: true, coin: c, address: a, short: `${a.slice(0, 6)}…${a.slice(-4)}`, network: 'bitcoin', kind: 'bech32', checksum: 'bech32 verified' };
    }
    if (/^[13][1-9A-HJ-NP-Za-km-z]{25,39}$/.test(a)) {
      if (!verifyBase58Check(a)) return { ok: false, error: 'BTC base58check checksum fails: address is mistyped or corrupted. Copy it again from the wallet; do not send.' };
      return { ok: true, coin: c, address: a, short: `${a.slice(0, 6)}…${a.slice(-4)}`, network: 'bitcoin', kind: 'legacy/p2sh', checksum: 'base58check verified' };
    }
    return { ok: false, error: 'not a valid BTC address shape (bc1…, 1…, or 3…)' };
  }
  if (c === 'SOL' || ((c === 'USDC' || c === 'USDT') && B58.test(a))) {
    if (!B58.test(a)) return { ok: false, error: 'not a valid Solana address shape (base58, 32-44 chars)' };
    const decoded = base58Decode(a);
    if (!decoded || decoded.length !== 32) return { ok: false, error: `not a valid Solana address: base58 must decode to a 32-byte public key (got ${decoded ? decoded.length : 'invalid'} bytes).` };
    return { ok: true, coin: c, address: a, short: `${a.slice(0, 6)}…${a.slice(-4)}`, network: 'solana', networkAssumed: c === 'SOL' && !net };
  }
  return { ok: false, error: `address shape not recognized for ${c}` };
}

/** Live prices CAD+USD, CoinGecko primary, Kraken CAD fallback. */
export async function fetchPrices(coins = ['BTC', 'ETH', 'SOL'], { fetchImpl = globalThis.fetch, now = () => new Date() } = {}) {
  const list = coins.map((c) => String(c).toUpperCase()).filter((c) => COINS[c]);
  const ids = list.map((c) => COINS[c].id).join(',');
  const fetchedAt = now().toISOString();
  try {
    const res = await fetchImpl(`https://api.coingecko.com/api/v3/simple/price?ids=${ids}&vs_currencies=cad,usd&include_last_updated_at=true`);
    if (!res.ok) throw new Error(`coingecko ${res.status}`);
    const body = await res.json();
    const prices = {};
    for (const c of list) {
      const row = body[COINS[c].id];
      const cad = Number(row?.cad);
      if (!Number.isFinite(cad) || cad <= 0) throw new Error(`coingecko missing/invalid ${c} CAD price`);
      if (!row.last_updated_at) throw new Error(`coingecko ${c} price has no provider timestamp; freshness unverified`);
      const updatedMs = row.last_updated_at * 1000;
      if (!Number.isFinite(updatedMs) || Math.abs(now().getTime() - updatedMs) > 120_000) {
        throw new Error(`coingecko ${c} price stale (updated ${new Date(updatedMs).toISOString()}, TTL 120s)`);
      }
      prices[c] = { cad, usd: Number.isFinite(Number(row.usd)) && Number(row.usd) > 0 ? Number(row.usd) : null, updatedAt: new Date(updatedMs).toISOString(), fetchedAt, source: 'api.coingecko.com', timeBasis: 'provider last_updated_at' };
    }
    return { ok: true, prices, source: 'api.coingecko.com', fetchedAt };
  } catch (err) {
    // No Kraken fallback: its ticker last-trade time is unknown
    // here, so relabelling fetch time as price time would fake
    // freshness. Refuse and re-quote.
    return { ok: false, error: `price fetch failed: ${err.message}; no stale fallback price used` };
  }
}

/**
 * Exact buy math. pay CAD in; providerFeePct + fixedFee CAD come off
 * the top, floored at a known minFeeCad when one is stated
 * (fee = max(pay*feePct/100 + fixed, minFee)); spreadPct worsens the
 * rate; networkFeeCoin comes off the coin received. All inputs
 * explicit, nothing guessed. minFeeCad is optional only because most
 * providers publish no exact CAD minimum fee (see PROVIDERS notes):
 * omitting it means "no known CAD floor applied", never "floor is 0"
 * as a provider fact — rankProviders flags that in unknownFees.
 */
export function buyCalc({ payCad, priceCad, providerFeePct, fixedFeeCad, spreadPct, networkFeeCoin, minFeeCad = null, coin = '' } = {}) {
  // Unknown fees are unknown, never zero: an omitted fee field
  // refuses instead of manufacturing an exact receive amount.
  const missingFees = [['providerFeePct', providerFeePct], ['fixedFeeCad', fixedFeeCad], ['spreadPct', spreadPct], ['networkFeeCoin', networkFeeCoin]]
    .filter(([, v]) => v === undefined || v === null || v === '').map(([k]) => k);
  if (missingFees.length) return { ok: false, unknownFees: missingFees, error: `unknown fees (${missingFees.join(', ')}): state each fee explicitly (0 only when the provider really charges 0); no zero-fee default assumed` };
  const pay = parseDecimal(payCad);
  const price = parseDecimal(priceCad);
  const feePct = parseDecimal(providerFeePct);
  const fixed = parseDecimal(fixedFeeCad);
  const spreadPctUnits = parseDecimal(spreadPct);
  const netFee = parseDecimal(networkFeeCoin);
  const minFee = minFeeCad === null || minFeeCad === undefined ? null : parseDecimal(minFeeCad);
  if (pay === null || pay <= 0n || price === null || price <= 0n) return { ok: false, error: 'payCad and priceCad must be positive numbers' };
  if (feePct === null || feePct < 0n || fixed === null || fixed < 0n || spreadPctUnits === null || spreadPctUnits < 0n || netFee === null || netFee < 0n
    || (minFeeCad !== null && minFeeCad !== undefined && (minFee === null || minFee < 0n))) {
    return { ok: false, error: 'fee, spread, network fee and minimum fee inputs must be non-negative numbers' };
  }
  // Exact BigInt decimal math at 1e18 scale. Fee pct is off the top of pay,
  // floored at a known minimum fee; spread worsens spot:
  // effective = price * (1 + spreadPct/100).
  const pctFixedFeeUnits = (pay * feePct) / (100n * UNIT) + fixed;
  const minFeeApplied = minFee !== null && minFee > pctFixedFeeUnits;
  const feeUnits = minFeeApplied ? minFee : pctFixedFeeUnits;
  const netUnits = pay - feeUnits;
  if (netUnits <= 0n) return { ok: false, error: 'fees eat the whole payment' };
  const effectivePriceUnits = price + (price * spreadPctUnits) / (100n * UNIT);
  if (effectivePriceUnits <= 0n) return { ok: false, error: 'effective price is not positive' };
  const grossCoinUnits = div(netUnits, effectivePriceUnits);
  const receiveCoinUnits = grossCoinUnits - netFee;
  if (receiveCoinUnits <= 0n) return { ok: false, error: 'network fee eats the whole coin amount; buy more or pick a cheaper network' };
  const costCadUnits = pay - (receiveCoinUnits * price) / UNIT;
  const totalCostPctUnits = div(costCadUnits * 100n, pay);
  const breakEvenUnits = div(pay, receiveCoinUnits);
  const dec = (u, f = 8) => formatDecimal(u, f);
  const num = (u, f = 8) => Number(dec(u, f));
  return {
    ok: true, coin: String(coin).toUpperCase(), payCad: num(pay, 2), feeCad: num(feeUnits, 2),
    netCad: num(netUnits, 2), priceCad: Number(priceCad), effectivePriceCad: num(effectivePriceUnits, 2),
    grossCoin: num(grossCoinUnits), networkFeeCoin: Number(networkFeeCoin || 0), receiveCoin: num(receiveCoinUnits),
    totalCostPct: num(totalCostPctUnits, 2), breakEvenPriceCad: num(breakEvenUnits, 2),
    feePct: Number(providerFeePct || 0), fixedFeeCad: Number(fixedFeeCad || 0), spreadPct: Number(spreadPct || 0),
    minFeeCad: minFee === null ? null : num(minFee, 2), minFeeApplied,
    exact: {
      payCad: dec(pay, 18), feeCad: dec(feeUnits, 18), netCad: dec(netUnits, 18),
      minFeeCad: minFee === null ? null : dec(minFee, 18), minFeeApplied,
      priceCad: dec(price, 18), effectivePriceCad: dec(effectivePriceUnits, 18),
      grossCoin: dec(grossCoinUnits, 18), networkFeeCoin: dec(netFee, 18),
      receiveCoin: dec(receiveCoinUnits, 18), totalCostPct: dec(totalCostPctUnits, 18),
      breakEvenPriceCad: dec(breakEvenUnits, 18),
      formula: 'fee = max(pay*feePct/100 + fixed, minFeeCad if known); net = pay - fee; effective = spot*(1+spreadPct/100); gross = net/effective; receive = gross - networkFeeCoin',
    },
  };
}

export function formatBuyCalc(c, sourceLine = '') {
  if (!c.ok) return `Buy calc failed: ${c.error}`;
  return [
    `Pay $${c.payCad} CAD → receive ${c.receiveCoin} ${c.coin || 'coin'}`,
    `fees $${c.feeCad} CAD · net $${c.netCad} · spot $${c.priceCad} · effective $${c.effectivePriceCad} · network fee ${c.networkFeeCoin} ${c.coin}`,
    `total cost ${c.totalCostPct}% · break-even ${c.coin} price $${c.breakEvenPriceCad} CAD` + (c.exact ? ` · computed receive ${c.exact.receiveCoin} ${c.coin || 'coin'} (exact math on stated fees)` : ''),
    c.exact?.formula ? `math: ${c.exact.formula}` : '',
    sourceLine,
  ].filter(Boolean).join('\n');
}

/** Step-by-step buy plan, stops at card entry/signing (owner does those). */
export function buyPlan({ provider, coin, payCad, address, network, calc = null, domain = null } = {}) {
  const c = String(coin || '').toUpperCase();
  const lines = [`Buy plan: $${payCad} CAD of ${c} via ${provider}, to your own wallet.`];
  if (domain) {
    const d = checkOfficialDomain(domain);
    const provKey = String(provider || '').toLowerCase().replace(/[^a-z]/g, '');
    if (d.ok && provKey && d.provider !== provKey && OFFICIAL_DOMAINS[provKey]) {
      lines.push(`DOMAIN WARNING: provider named ${provider} but domain ${d.host} is official for ${d.provider}, not ${provider}. Mismatch — do not enter card details until resolved.`);
    } else {
      lines.push(d.ok ? `Domain verified official: ${d.host} (${d.provider}).` : `DOMAIN WARNING: ${d.warning}`);
    }
  }
  if (address) {
    const v = validateCoinAddress(c, address, network);
    lines.push(v.ok ? `Destination ${v.short} validated for ${c}${network ? ` on ${network}` : ''}. Eyeball first/last characters in your wallet.` : `ADDRESS PROBLEM: ${v.error}`);
  }
  if (calc?.ok) lines.push(formatBuyCalc(calc));
  lines.push(
    `1. Open the provider's official site/app yourself (type the domain, no DM/airdrop links).`,
    `2. Choose buy ${c}, amount $${payCad} CAD, pay by your own card. Complete KYC if asked, inside provider limits.`,
    `3. Delivery: your own wallet address above${network ? `, network ${network}` : ''}. Wrong network can lose funds.`,
    `4. Check the quote screen against the calc: total charged, fees, exact ${c} received. If received is worse than calc by more than the spread you accepted, stop and re-quote.`,
    `5. New provider/destination: small test buy first, confirm it lands (explorer link), then the rest.`,
    `6. Card entry is yours on the provider checkout (vault: /vault show <card name> if you stored it). Signing, if any, is in your wallet.`,
    `7. Save the receipt: provider, tx hash, amount, fees, time. Real wealth counts only with explorer/tx proof.`,
  );
  return lines.join('\n');
}

/**
 * Receipt record for the local log. Never keeps a card number or seed:
 * sensitive keys are dropped and secret-shaped text is redacted before
 * the record exists. Evidence is 'live' only with a tx hash/explorer
 * link; otherwise 'unverified'. Source + quote time travel with it.
 */
export function receiptRecord({ provider, coin, payCad, receiveCoin, txHash = null, explorerUrl = null, source = null, quotedAt = null, feeCad = null, priceCad = null, address = null, at = new Date().toISOString(), verified = false, evidence = null, ...rest } = {}) {
  const rec = {
    at, kind: 'cc-buy-receipt', provider: provider ? String(provider) : null,
    coin: String(coin || '').toUpperCase(), payCad: Number(payCad), receiveCoin: Number(receiveCoin),
    txHash: txHash || null, explorerUrl: explorerUrl || null,
    source: source || null, quotedAt: quotedAt || null,
    feeCad: feeCad == null ? null : Number(feeCad), priceCad: priceCad == null ? null : Number(priceCad),
    address: address || null,
    // A hash or link alone is not proof: live requires an on-chain verified match.
    evidence: verified === true && evidence === 'live' && txHash ? 'live' : 'unverified',
  };
  for (const [k, v] of Object.entries(rest)) {
    if (/card|cvv|pan|seed|mnemonic|private.?key|secret/i.test(k)) continue;
    if (v !== undefined) rec[k] = v;
  }
  // Redact anything secret-shaped that slipped into a free-text field.
  return redactDeep(rec);
}

// Provider snapshot researched live 2026-12-18 (sources in
// ~/workspace/tc10c/cc-crypto-top-2026-12-18/providers.md on the dev
// box; fees move, re-quote live before buying, compare by coin
// received not headline fee). Card routes Canada, own card/wallet.
//
// Minimums researched on official provider pages, read 2026-12-25
// (audit462). Only numbers actually read are encoded, and only an
// exact CAD amount becomes minPurchaseCad/minFeeCad — a foreign or
// "up to" amount is never converted or relabelled CAD, it stays an
// unknown-CAD-minimum estimate flag. No provider below publishes an
// exact CAD minimum fee on the page read, so every minFeeCad is null
// (unknown, not zero); buyCalc applies max(pct+fixed, minFee) the
// moment a known CAD floor exists.
// - Coinbase: minimum purchase varies by crypto/payment method, no
//   CAD amount stated. https://help.coinbase.com/coinbase/trading-and-funding/buying-selling-or-converting-crypto/how-do-i-buy-digital-currency
// - Kraken: card purchases minimum 12.50 CAD (also 10 USD).
//   https://support.kraken.com/ch/articles/360060101312-faq-s-about-buying-instantly
// - Banxa: Canada CAD Visa/Mastercard minimum 20 (Apple Pay 20,
//   Google Pay 30, Interac 20); limits may vary by partner.
//   https://support.banxa.com/en/support/solutions/articles/44002625875-transaction-limits-for-individuals
// - MoonPay: minimum buy $20 or equivalent in another fiat (CAD
//   equivalent not stated); direct minimum fee up to $3.99 below an
//   unstated threshold, raised 0.25-10% for non-USD (exact CAD floor
//   not stated). https://support.moonpay.com/en/articles/389117-payment-methods-settlement-times-and-limits
//   https://www.moonpay.com/legal/pricing_disclosure
// - Transak: certain payment methods are subject to a minimum fee,
//   amount not stated on the pages read.
//   https://transak.com/glossary/minimum-fee
//   https://support.transak.com/en/articles/7846060-payment-methods-fees-and-limits
// - Ramp: card minimum fee up to EUR 2.49 (local equivalent for
//   other-currency cards; exact CAD floor not stated), no minimum
//   purchase amount on the page read.
//   https://rampnetwork.com/pricing-policy
// - Newton: start with as little as $10 CAD, the minimum deposit
//   amount (deposit floor, not a stated trade minimum; no card).
//   https://www.newton.co/coins/bitcoin
// - Shakepay: no minimum purchase amount found on official help
//   pages searched 2026-12-25 (commission-free, spread in price).
//   https://help.shakepay.com/en/articles/10273956-us-dollars
export const PROVIDERS = Object.freeze([
  { name: 'Coinbase', domain: 'coinbase.com', canadaCard: true, feePct: 3.99, fixedCad: 0, spreadPct: 0.5, spreadNote: 'unpublished, ~0.5% assumed', delivery: 'custodial then withdraw', coins: ['BTC', 'ETH', 'SOL'], kyc: 'full', minPurchaseCad: null, minFeeCad: null, minimumNote: 'minimum purchase varies by crypto/payment method, no CAD amount published on official page read 2026-12-25' },
  { name: 'Kraken', domain: 'kraken.com', canadaCard: true, feePct: 3.75, fixedCad: 0.25, spreadPct: 0, spreadNote: 'Pro trade 0.80% taker extra', delivery: 'custodial then withdraw', coins: ['BTC', 'ETH', 'SOL'], kyc: 'full', withdrawFee: { BTC: 0.000015, ETH: 0.00014, SOL: 0.005 }, minPurchaseCad: 12.5, minFeeCad: null, minimumNote: 'card minimum purchase 12.50 CAD published; no exact CAD minimum fee published on official page read 2026-12-25' },
  { name: 'Banxa', domain: 'banxa.com', canadaCard: true, feePct: 1.99, fixedCad: 0, spreadPct: 3, spreadNote: 'typical 2-4% + partner 0-1%', delivery: 'direct own wallet ~10m', coins: ['BTC', 'ETH', 'SOL'], kyc: 'varies by amount', minPurchaseCad: 20, minFeeCad: null, minimumNote: 'Canada CAD Visa/Mastercard minimum purchase 20 CAD published (may vary by partner); no exact CAD minimum fee published on official page read 2026-12-25' },
  { name: 'MoonPay', domain: 'moonpay.com', canadaCard: true, feePct: 4.5, fixedCad: 0, spreadPct: null, spreadNote: 'unpublished, observed ~11% all-in CA', delivery: 'direct own wallet', coins: ['BTC', 'ETH', 'SOL'], kyc: 'varies', minPurchaseCad: null, minFeeCad: null, minimumNote: 'minimum buy $20 or equivalent in another fiat and direct minimum fee up to $3.99 below an unstated threshold (raised for non-USD); exact CAD minimums not published on official pages read 2026-12-25' },
  { name: 'Transak', domain: 'transak.com', canadaCard: true, feePct: 4.99, fixedCad: 1, spreadPct: 2.8, spreadNote: 'observed CA ~7.8% all-in', delivery: 'direct own wallet', coins: ['BTC', 'ETH', 'SOL'], kyc: 'varies', minPurchaseCad: null, minFeeCad: null, minimumNote: 'certain payment methods subject to a minimum fee, amount and CAD minimum purchase not stated on official pages read 2026-12-25' },
  { name: 'Ramp', domain: 'ramp.network', canadaCard: true, feePct: 5.45, fixedCad: 0, spreadPct: null, spreadNote: 'unpublished, ~6.9% all-in observed; no FINTRAC entry found', delivery: 'direct own wallet', coins: ['BTC', 'ETH', 'SOL'], kyc: 'varies', minPurchaseCad: null, minFeeCad: null, minimumNote: 'card minimum fee up to EUR 2.49 (local equivalent for other currencies), exact CAD minimum fee/purchase not published on official page read 2026-12-25' },
  { name: 'Newton', domain: 'newton.co', canadaCard: false, feePct: 0, fixedCad: 0, spreadPct: 1.15, spreadNote: 'NO card, free Interac/EFT, cheapest benchmark', delivery: 'custodial then withdraw', coins: ['BTC', 'ETH', 'SOL'], kyc: 'full', minPurchaseCad: null, minDepositCad: 10, minFeeCad: null, minimumNote: 'minimum deposit 10 CAD published (not a stated trade minimum, no card); exact CAD minimum purchase/fee not published on official page read 2026-12-25' },
  { name: 'Shakepay', domain: 'shakepay.com', canadaCard: false, feePct: 0, fixedCad: 0, spreadPct: 1, spreadNote: 'NO card, free Interac, no SOL', delivery: 'custodial, free withdrawal', coins: ['BTC', 'ETH'], kyc: 'full', minPurchaseCad: null, minFeeCad: null, minimumNote: 'no minimum purchase amount found on official help pages searched 2026-12-25' },
]);
export const PROVIDER_MINIMUMS_RESEARCHED_AT = '2026-12-25';
export const PROVIDERS_RESEARCHED_AT = '2026-12-18';
/** Fee snapshot stale threshold in days (audit 473). */
export const PROVIDER_FEE_STALE_DAYS = 7;

/** Declared spread range(s) in a provider note, centred (audit450):
 *  "typical 2-4% + partner 0-1%" centres at 3 + 0.5 = 3.5% with
 *  half-width uncertainty 1 + 0.5 = 1.5. Numbers come only from the
 *  declared ranges in the existing researched note — no invented fee.
 *  Null when the note declares no range (single assumed spread is
 *  modelled as-is, unchanged). */
export function declaredSpreadRange(note) {
  const ranges = [...String(note || '').matchAll(/(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)%/g)];
  if (!ranges.length) return null;
  let midpointPct = 0; let halfWidthPct = 0;
  for (const m of ranges) {
    midpointPct += (Number(m[1]) + Number(m[2])) / 2;
    halfWidthPct += (Number(m[2]) - Number(m[1])) / 2;
  }
  return { midpointPct, halfWidthPct };
}

/** Rank card providers for payCad of coin at live priceCad, exact math. */
export function rankProviders({ coin, payCad, priceCad, cardOnly = true, now = () => new Date() } = {}) {
  const c = String(coin || '').toUpperCase();
  if (!(Number(payCad) > 0) || !(Number(priceCad) > 0)) return [];
  // Fee snapshot 7+ days old degrades to an estimate-labelled
  // ranking, never to zero routes: a stale snapshot must not hard-block
  // a REAL prepare. Rows stay priced from the snapshot numbers (never
  // silently refreshed), carry stale/researchedAt/ageDays, and warn
  // estimate-only, verify exact received at the checkout tap.
  // exactReceive is never claimed from a snapshot (fresh or stale).
  const ageDays = Math.floor((now().getTime() - Date.parse(`${PROVIDERS_RESEARCHED_AT}T00:00:00Z`)) / 86_400_000);
  // Audit 473: 30d was too lax — the 2026-12-18 snapshot read fresh
  // at 8 days while fees move. Stale at 7 days, estimate-labelled.
  const stale = ageDays >= PROVIDER_FEE_STALE_DAYS;
  const staleWarning = stale
    ? `provider fees researched ${PROVIDERS_RESEARCHED_AT} are stale (${ageDays} days old, >=${PROVIDER_FEE_STALE_DAYS}); estimate only, verify exact coin received at checkout tap before confirming`
    : null;
  const rows = [];
  const pay = Number(payCad);
  const cad = (v) => `$${Number(v).toFixed(2)} CAD`;
  for (const p of PROVIDERS) {
    if (!p.coins.includes(c)) continue;
    if (cardOnly && !p.canadaCard) continue;
    const minimumFields = { minPurchaseCad: p.minPurchaseCad ?? null, ...(p.minDepositCad != null ? { minDepositCad: p.minDepositCad } : {}), minFeeCad: p.minFeeCad ?? null, minimumNote: p.minimumNote, minimumsResearchedAt: PROVIDER_MINIMUMS_RESEARCHED_AT };
    // Known CAD minimum: below it the checkout rejects, so the row is
    // excluded from routing (ok:false, no receive amount claimed)
    // with the exact blocker, never priced as if it would go through.
    const knownMin = p.minPurchaseCad ?? p.minDepositCad ?? null;
    if (knownMin !== null && pay < knownMin) {
      const kind = p.minPurchaseCad != null ? 'minimum purchase' : 'minimum deposit';
      const shortfall = knownMin - pay;
      const blocker = `below ${p.name} ${kind} ${cad(knownMin)}: pay ${cad(pay)} is ${shortfall < 0.01 ? 'less than $0.01 CAD' : cad(shortfall)} short; increase to at least ${cad(knownMin)} or pick another provider; not routed (${p.minimumNote})`;
      rows.push({ provider: p.name, domain: p.domain, delivery: p.delivery, kyc: p.kyc, spreadNote: p.spreadNote, ok: false, belowMinimum: true, shortfallCad: Math.round(shortfall * 100) / 100, blocker, note: blocker, ...minimumFields,
        ...(stale ? { stale: true, researchedAt: PROVIDERS_RESEARCHED_AT, ageDays, warning: staleWarning } : {}) });
      continue;
    }
    if (p.spreadPct == null) {
      rows.push({ provider: p.name, domain: p.domain, ok: false, ...minimumFields,
        note: `spread unpublished (${p.spreadNote}); minimums: ${p.minimumNote}; get live quote, compare coin received${stale ? `; ${staleWarning}` : ''}`,
        ...(stale ? { stale: true, researchedAt: PROVIDERS_RESEARCHED_AT, ageDays, warning: staleWarning } : {}) });
      continue;
    }
    const extraFeePct = p.name === 'Kraken' ? 0.8 : 0;
    const withdrawKnown = p.withdrawFee && Number.isFinite(p.withdrawFee[c]);
    // Range-declared spreads rank at the range midpoint, not an
    // off-centre modelled value that biases route pick (Banxa was
    // modelled 3% against a declared 2-4% + 0-1% = midpoint 3.5%).
    const declaredRange = declaredSpreadRange(p.spreadNote);
    const effectiveSpreadPct = declaredRange ? declaredRange.midpointPct : p.spreadPct;
    const calc = buyCalc({ payCad, priceCad, providerFeePct: p.feePct + extraFeePct, fixedFeeCad: p.fixedCad, spreadPct: effectiveSpreadPct, networkFeeCoin: withdrawKnown ? p.withdrawFee[c] : 0, minFeeCad: p.minFeeCad ?? null, coin: c });
    const unknownFees = withdrawKnown ? [] : ['network/withdraw fee unknown (receive is before that fee, not exact)'];
    if (declaredRange) unknownFees.push(`spread centred at declared range midpoint ${declaredRange.midpointPct}% (${p.spreadNote}), not a live quote`);
    else if (/assumed|typical|observed/i.test(p.spreadNote || '')) unknownFees.push(`spread is an assumption (${p.spreadNote}), not a live quote`);
    // Unknown CAD minimum = estimate only: the row stays priced (a
    // REAL prepare is not hard-blocked on an unpublished number) but
    // a small buy may be rejected or floored at checkout.
    const unknownMinimums = [
      ...(p.minPurchaseCad == null ? ['minimum purchase'] : []),
      ...(p.minFeeCad == null ? ['minimum fee'] : []),
    ];
    if (unknownMinimums.length) unknownFees.push(`${unknownMinimums.join(' and ')} in CAD unknown (${p.minimumNote}); checkout may reject a small buy or apply a minimum fee, estimate only`);
    unknownFees.push(`fees are a ${PROVIDERS_RESEARCHED_AT} snapshot, not a live provider quote`);
    if (stale) unknownFees.push(staleWarning);
    rows.push({ provider: p.name, domain: p.domain, delivery: p.delivery, kyc: p.kyc, spreadNote: p.spreadNote, ...calc, boundProvenance: 'internal-snapshot', ...minimumFields, ...(declaredRange ? { spreadRangeMidpointPct: declaredRange.midpointPct, spreadRangeHalfWidthPct: declaredRange.halfWidthPct } : {}), unknownFees, exactReceive: false, feesResearchedAt: PROVIDERS_RESEARCHED_AT,
      ...(stale ? { stale: true, researchedAt: PROVIDERS_RESEARCHED_AT, ageDays, warning: staleWarning, estimateOnly: true } : {}) });
  }
  rows.sort((a, b) => (b.receiveCoin || 0) - (a.receiveCoin || 0));
  return rows;
}

/**
 * Uncertainty band (pct points of receive) for one ranked row, derived
 * only from what the row itself declares — never an invented fee:
 * a spread range in the note ("typical 2-4% + partner 0-1%") contributes
 * each range's half-width; an assumed spread ("~0.5% assumed") contributes
 * the full assumed value (it could plausibly be ~0 or ~double). Unknown
 * withdraw fee / stale snapshot / snapshot-not-live-quote make the row
 * unverified (estimate-only) without a quantified band: an unknown fee
 * is never assigned a made-up size. A row is verified only when it claims
 * exactReceive with no unknown fees and no stale flag.
 */

/**
 * Audit 479 strict decimal types + bound-quote agreement.
 * A SOL row (price 3000, $30 in, 0.01 out) inside a BTC ranking
 * (bound $30 @ 1000) verified exact because recompute preferred
 * the row's own pay/price and never checked coin. unknownFees
 * as a string ("network fee unknown") read as [] and verified;
 * hex/string fees ("0x0", "0") parsed through Number() into a
 * verified exact quote. Verified exact now requires: bound and
 * row coin/pay/price AGREE wherever both are present, every
 * amount a real finite number (no string/hex/exponent/boolean),
 * and unknownFees an explicit empty array of strings.
 */
export const ccStrictNumber = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
export function rowMatchesBoundQuote(row, boundQuote = {}) {
  const bound = boundQuote && typeof boundQuote === 'object' ? boundQuote : {};
  const agreeNum = (rowVal, boundVal) => {
    if (boundVal === undefined || boundVal === null) return true;
    const b = ccStrictNumber(boundVal);
    if (b === null || b <= 0) return false;
    // Audit 481: a row naming NO pay/price does not inherit the
    // bound amount (audit 480 coin, same class) — a payless or
    // priceless exact row verified and printed exact in a bound
    // ranking on amounts it never stated. Bound pay/price present
    // means the row must state its own, exactly. Internal rows
    // always state both (buyCalc stamps payCad+priceCad and
    // rankProviders/sanitize stamp boundProvenance), so only
    // external rows that never quoted the amount are excluded.
    if (rowVal === undefined || rowVal === null) return false;
    const r = ccStrictNumber(rowVal);
    return r !== null && Math.abs(r - b) <= Math.max(1e-9, b * 1e-9);
  };
  let coinAgree = true;
  if (bound.coin !== undefined && bound.coin !== null && bound.coin !== '') {
    if (typeof bound.coin !== 'string' || !bound.coin.trim()) coinAgree = false;
    else {
      // Audit 480: a row naming NO coin does not inherit the bound
      // coin — a coinless exact row inside a BTC ranking verified
      // and printed "(exact ...)" with its unit unproven. Bound
      // coin present means the row must name the same coin.
      coinAgree = typeof row?.coin === 'string' && row.coin.trim() !== ''
        && row.coin.trim().toUpperCase() === bound.coin.trim().toUpperCase();
    }
  }
  const exact = row?.exact && typeof row.exact === 'object' ? row.exact : null;
  // Internal exact-decimal sub-objects carry decimal STRINGS
  // (full precision); accept plain decimal form there, never
  // hex/exponent. Row/bound amounts themselves stay strict.
  const decimalOf = (v) => (ccStrictNumber(v) !== null ? v
    : typeof v === 'string' && /^\d+(?:\.\d+)?$/.test(v.trim()) ? Number(v) : null);
  const agreeDecimal = (rowVal, boundVal) => {
    if (rowVal === undefined || rowVal === null) return true;
    const r = decimalOf(rowVal);
    const b = decimalOf(boundVal);
    return r !== null && b !== null && Math.abs(r - b) <= Math.max(1e-9, b * 1e-9);
  };
  const exactAgree = !exact || (
    (exact.coin === undefined || (typeof exact.coin === 'string'
      && exact.coin.trim().toUpperCase() === String(bound.coin || row?.coin || '').trim().toUpperCase()))
    && agreeDecimal(exact.payCad, bound.payCad ?? row?.payCad)
    && agreeDecimal(exact.priceCad, bound.priceCad ?? row?.priceCad)
    && (exact.receiveCoin === undefined
      || (decimalOf(exact.receiveCoin) !== null && ccStrictNumber(row?.receiveCoin) !== null
        && Math.abs(decimalOf(exact.receiveCoin) - row.receiveCoin)
          <= Math.max(1e-8, row.receiveCoin * 1e-6))));
  return coinAgree && agreeNum(row?.payCad, bound.payCad)
    && agreeNum(row?.priceCad, bound.priceCad) && exactAgree;
}

/**
 * Audit 483 exact blockers beyond provenance: a fetched-evidence
 * row still verified exact when it also said isEstimate/estimated/
 * quoteType:'estimate', when its provenance/availability text was
 * negated or excluded ('not fetched', 'unavailable', 'no longer
 * offers … in Canada', 'not available in Canada'), or when an
 * availability/exclusion flag said so. Exact is stripped for any
 * estimate spelling (present and not boolean false, 482 rule),
 * any estimate-like quote type, and any negation/exclusion claim
 * in the row's note/status/availability/provenance fields.
 * Shared by providerRowUncertainty, pickRoute and sanitizeCcRows
 * so no surface re-derives a weaker gate.
 */
export function ccExactBlockerReasons(row) {
  if (!row || typeof row !== 'object') return ['row is not an object'];
  const reasons = [];
  // Audit 484: the 483 scan was top-level, note-fields-only and a
  // short lexicon — {meta:{isEstimate:true}}, {label:'not
  // available in Canada'}, approx/indicative/nonBinding/banned/
  // restricted/ineligible synonyms and entity-encoded text all
  // verified exact and won best. Recursive bounded scan of every
  // nested object/array and every string field, keys and values
  // normalized (entity+percent decode, NFKC, format-strip), with
  // estimate/exclusion synonym lexicons. Overflow past the bound
  // is itself a blocker: unscanned is unproven, never exact.
  const norm = (v) => decodePercentIdentity(String(v))
    .normalize('NFKC').replace(/\p{Cf}|[\ufe00-\ufe0f]/gu, '');
  // Audit 485 lexicon normalization: separators/dots are not
  // meaning — 'U.S.-only', 'reference_only', 'rate-not-locked'
  // and entity/fullwidth spellings read the same as spaced text.
  const normText = (v) => norm(v).toLowerCase()
    .replace(/\bu\.s\.a?\.?/g, 'us')
    .replace(/[-_/]+/g, ' ').replace(/\s+/g, ' ');
  const keyOf = (k) => norm(k).toLowerCase().replace(/[^a-z0-9]/g, '');
  // Audit 486 lexicon, recursive scan unchanged: variable/dynamic/
  // stale/example/slippage/plus-fees/may-change claims verified
  // exact and won best, including nested and beside an exact claim.
  // Audit 492 lexicon, recursive scan unchanged: wire/cash-only,
  // US-citizens, miner/withdrawal fees-charges deducted, retain,
  // rounded-down, spread/congestion/stock/fill-capped claims
  // verified exact and won best, nested and beside exact.
  // Audit 493 lexicon, recursive scan unchanged: bank/e-transfer/
  // prepaid/gift/PayPal/Apple/Google-only, USD-only, CAD/Canada
  // declined, no-Canada-service, lower/haircut/markdown,
  // conversion..tax fees deducted/withheld, partial settlement,
  // quote slip/valid-at-checkout, US-bank/Canadian-card/foreign
  // claims verified exact and won best, nested and beside exact.
  // Careful domicile/KYC: where the company sits and a KYC step
  // alone never strip exact.
  const ESTIMATE_KEY = /(?:banktransfer|etransfer|prepaid(?:card)?|giftcard|paypal|applepay|googlepay)(?:payments?)?only|only(?:banktransfer|etransfer|prepaid|giftcard|paypal|applepay|googlepay)|usdonly|onlyusd|cadnotaccepted|canadiandollarsnotaccepted|canadadeclined|canadiancardsdeclined|noserviceincanada|nocanadaservice|(?:amount|receive)(?:may)?(?:be)?lower|lower(?:amount|receive)|haircut(?:may|applies|extra)|markdown(?:may|applies|extra)|(?:conversion|network|gas|processing|service|convenience|exchange|trading|spread|markup|fx|tax)(?:fee|fees|charge|charges)?(?:deducted|withheld)|withholding(?:may|applies|extra)|taxeswithheld|partialsettlement|(?:quote|price)(?:may)?slip|quotevalidatcheckout|validonlyatcheckout|usbank(?:account)?(?:only|required)|canadian(?:visa|mastercard|amex)(?:declined|notaccepted)|visacanadanotaccepted|foreign(?:cards?|bank)(?:only|required)|(?:wire|cash)(?:transfers?|payments?)?only|only(?:wire|cash)|uscitizens|usnationals|citizensonly|nationalsonly|(?:miner|withdrawal)(?:fee|fees|charge|charges)(?:deducted|retained|rounded)|retain(?:ed|s)?(?:fee|fees|charge|charges|spread|rounding)|roundeddown|amountrounded|rounding(?:may|applies|extra)|spread(?:may|can|could)?apply|(?:congestion|stock|liquidity|inventory)(?:may|can|could)?(?:affect|vary|change|apply)|subjectto(?:stock|congestion|liquidity)|whilestocklasts|fill(?:may|can|could)?(?:be)?capped|cappedfill|fillcapped|(?:network|conversion)(?:fee|fees|charge|charges)(?:may|extra|additional|notincluded|separately|apply|applies|ontop)|credited(?:amount)?(?:may|can|could|will)?differ|(?:ach|sepa|interac)(?:transfers?|payments?)?only|only(?:ach|sepa|interac)|rate(?:may|can|could)?refresh|refresh(?:ed)?atcheckout|final(?:amount)?dependsonchain|chaindependent|deductions?withheld|holdback|reserve(?:withheld|deducted|mayapply)|partialfill|fillpartial|dust(?:may)?rounded|roundeddust|subjecttoinventory|subjecttosupplies|whilesupplieslast|(?:miner|withdrawal|processing|service|convenience|gas)(?:fee|fees|charge|charges)(?:may|extra|additional|notincluded|separately|apply|applies|ontop)|notfirm|reference(?:rate|price|quote)|midmarket|outsidecanada|noncanadian|exclud(?:ing|es|ed)?(?:spread|markup|fees|charges|conversion|network|fx)|subjectto(?:spread|markup|fees|change|marketmovement)|plus(?:spread|markup|conversion|network|fx)|(?:spread|markup|conversion|network|fx)(?:extra|additional|ontop|notincluded|payableseparately)|before(?:spread|markup|conversion|network|fx|fees|charges)|payableseparately|separatelypayable|notincluded|uncovered|notcovered|settlement(?:may|will|can|could)?differ|marketmovement|notexact|inexact|estimate|approx|indicative|ballpark|projected|projection|forecast|simulat|hypothetical|illustrative|provisional|preliminary|prelim|tentative|nonbinding|notguaranteed|noguarantee|subjecttochange|mayvary|maychange|variable|dynamic|stale|example|slippage|plusfees|feesplus|additionalfees|feesextra|feesontop|chargesontop|beforefees|prefee|plustax|taxesapply|roughguess|roughly|snapshotonly|floating|floatrate|referenceonly|cached|sample|unlocked|notlocked|checkoutfinal|finalatcheckout|finallater|waitlist|comingsoon|^gross$|^grossamount$|^grossreceive$|^grossquote$|^grosstotal$/;
  const EXCLUSION_KEY = /exclu|discontinu|banned|prohibit|restricted|ineligible|geoblock|geofenc|regionblock|regionlock|suspended|delisted|withdrawn|notserved|notsupported|unsupported|unavailable|blockedregion|regionblocked|usonly|usaonly|unitedstatesonly|nocanada|notcanada|canadaexcluded|waitlist|comingsoon/;
  const ESTIMATE_TEXT = /\b(?:estimat\w*|approx\w*|indicative|ballpark|projected|projection|forecast\w*|simulat\w*|hypothetical|illustrative|provisional|preliminary|non ?binding|not guaranteed|guaranteed final[^a-z0-9]{0,3}false|final[^a-z0-9]{0,3}false|not final|subject to change|(?:amount|rate|price|quote|receive\w*) (?:may|can|could|will) (?:change|vary)|may (?:change|vary)|variable(?: amount| rate| price| quote)?|plus fees|fees (?:extra|additional|not included|apply)|additional fees|dynamic(?: rate| pricing| amount| quote)?|stale(?: quote| rate| price)?|example(?: only| quote)?|for example|slippage|for illustration|rough(?:ly| estimate| figure| number)?|snapshot|assumed|floating|floats?|rate (?:is )?not locked|not locked|unlocked|final (?:amount|rate|price|quote)? ?(?:at|on) checkout|(?:amount|rate|price|quote) (?:confirmed|finali[sz]ed|set) at checkout|checkout will (?:confirm|finali[sz]e|set)|sample|cached|reference only|for reference|waitlist|coming soon|(?:fees|charges|tax(?:es)?) on top|on top of (?:fees|charges)|before (?:fees|charges|tax(?:es)?)|pre fee|gross (?:amount|receive|quote|total)|tentative|prelim(?:inary)?|(?:rate|price|amount|quote) (?:may |can |could |will )?(?:move|moves|moving|shift|shifts)|final (?:amount|rate|price|quote)? ?(?:later|determined later|confirmed later|set later)|(?:amount|rate|price|quote) (?:determined|confirmed|finali[sz]ed|set) later|no guarantee|without (?:a )?guarantee|guarantee[^a-z0-9]{0,3}false|locked rate[^a-z0-9]{0,3}false|tax(?:es)? (?:apply|extra|additional|not included|on top)|plus tax(?:es)?|excluding tax(?:es)?|additional tax(?:es)?|(?:excluding|excludes|exclusive of|not including|without) (?:the )?(?:spread|markup|fees|charges)|subject to (?:spread|markup|market|fees)|plus (?:spread|markup)|(?:spread|markup) (?:extra|additional|on top|not included|apply|applies)|additional (?:spread|markup)|not net(?: of fees)?|fees not deducted|not deducted|net[^.;]{0,20}false|final settlement (?:later|determined|confirmed|set)|settlement (?:amount )?(?:later|determined later|confirmed later)|(?:amount|receive\w*) (?:determined|confirmed|finali[sz]ed|set) at settlement|(?:quote|rate|market|price) (?:has )?expired|expir(?:es|ing) (?:at|with) (?:the )?market|market (?:rate )?(?:expires|expiry)|before (?:the )?(?:spread|markup|conversion|network(?: fee)?|fx|foreign exchange)|(?:excluding|excludes|exclusive of|not including|without) (?:the )?(?:conversion|network(?: fee)?|fx|foreign exchange)|plus (?:conversion|network(?: fee)?|fx|foreign exchange)|(?:conversion|network(?: fee)?|fx|spread|markup|fees|charges) (?:payable )?separately|payable separately|separately payable|(?:final )?settlement (?:amount )?(?:may|can|could|will) differ|amount (?:may|can|could|will) differ at settlement|market movement|subject to market|not exact|amount is not exact|(?:conversion|network(?: fee)?|fx) (?:extra|additional|on top|not included|apply|applies)|additional (?:conversion|network|fx)|(?:miner|withdrawal|processing|service|convenience|gas) (?:fee|fees|charge|charges) (?:may apply|extra|additional|not included|on top|payable separately|separately|apply|applies)|no credit cards?|(?:credit )?cards? declined|debit(?: cards?)? only|bank wire only|wire transfer only|amount may be less|receive less|less than (?:shown|the quoted|quoted)|(?:amount|receive amount|received amount) varies|availability may vary|subject to (?:availability|liquidity)|liquidity may (?:affect|vary|change)|(?:quote|rate|price) expires|expires (?:at checkout|soon)|not firm|reference (?:rate|price|quote)|mid market rate|outside canada only|customers outside canada|non canadian (?:customers|residents)(?: only)?|credited(?: amount)? (?:may|can|could|will) differ|credited amount differs|(?:network|conversion) (?:fee|fees|charge|charges) (?:may apply|extra|additional|not included|on top|payable separately|separately|apply|applies)|(?:ach|sepa|interac)(?: transfers?| payments?)? only|only (?:ach|sepa|interac)|rate (?:may|can|could|will) refresh|rate refresh(?:es)? at checkout|refresh(?:ed)? at checkout|final (?:amount )?(?:depends|dependent) on (?:the )?chain|depends on (?:the )?chain|deductions? withheld|withheld deductions?|holdback (?:may apply|withheld|deducted|extra)|reserve (?:withheld|deducted|may apply)|(?:amount|receive\w*) (?:may|can|could|will) be reduced|reduced (?:amount|receive\w*)|partial fill|fill (?:may be|is) partial|execution (?:may be|is) partial|minimum dust|dust (?:may be )?rounded|rounding dust|subject to (?:inventory|supplies)|while supplies last|inventory may (?:affect|vary|change)|wire only|cash only|only (?:wire|cash)|cash payments? only|us citizens(?: only)?|citizens of (?:the )?us(?: only)?|us nationals(?: only)?|nationals of (?:the )?us(?: only)?|(?:miner|withdrawal) (?:fee|fees|charge|charges) (?:deducted|retained|extra|additional|not included|on top|apply|applies)|(?<!net after )(?:fees|charges) (?:are |will be )?deducted|deducted (?:fees|charges)|we retain|retain(?:ed|s)? (?:a |the )?(?:fee|fees|charge|charges|spread|rounding|amount)|rounding retained|rounded down|amount (?:is )?rounded|rounding (?:may apply|applies|extra)|spread (?:may|can|could) apply|(?:congestion|stock) may (?:affect|vary|change)|subject to (?:stock|congestion)|while stock lasts|stock may (?:affect|vary|change)|fill (?:may be |is )?capped|capped fill|fill capped|bank transfer only|e transfer only|prepaid(?: card)? only|gift card only|paypal only|apple pay only|google pay only|only (?:paypal|bank transfer|e transfer|prepaid|gift card|apple pay|google pay)|usd only|only usd|cad not accepted|canadian dollars not accepted|canada declined|canadian cards declined|no service in canada|no canada service|amount may be lower|receive amount lower|lower receive amount|haircut (?:may apply|applies)|a haircut applies|markdown (?:may apply|applies)|(?:conversion|network|gas|processing|service|convenience|exchange|trading|spread|markup|fx|tax) (?:fee|fees|charge|charges) deducted|(?:spread|markup|tax) deducted|withholding (?:may apply|applies)|taxes withheld|partial settlement|(?:quote|price) may slip|quote valid at checkout|valid only at checkout|us bank only|us bank account required|canadian (?:visa|mastercard|amex) (?:declined|not accepted)|visa canada not accepted|foreign cards? only|foreign card required|foreign bank only)\b/i;
  const EXCLUSION_TEXT = /\b(?:unavailable|not available|no longer (?:offers?|available|supports?|serves?)|does not offer|doesn't offer|not offered|not supported|unsupported|excluded|exclusion|discontinued|withdrawn from|banned|prohibited|restricted|ineligible|not eligible|geo ?(?:blocked|restricted|fenced)|region ?(?:blocked|locked|restricted)|suspended|delisted|not served|not (?:fetched|evidence)|unfetched|no fetched evidence|us only|usa only|united states only|americans? only|no canadian\w*|not for canadian\w*|canadians? (?:cannot|can't|can not|are not|not eligible)|canadian residents (?:cannot|can't|can not|are not)|us residents only|only us residents|residents of (?:the )?us(?: only)?|worldwide except canad\w*|global(?:ly)? except canad\w*|everywhere except canad\w*|all jurisdictions except canad\w*|except canad(?:a|ian\w*)|canadian territories|territories excluded|canada (?:coming soon|waitlist)|coming soon to canada|waitlist for canada|canada[^.;]{0,30}(?:unavailable|excluded|unsupported|not available|no longer|banned|restricted|ineligible|coming soon|waitlist)|(?:unavailable|excluded|unsupported|not available|banned|restricted|ineligible|coming soon|waitlist)[^.;]{0,30}canada|except ca\b|serv(?:ing|es|ed)? (?:in )?(?:the )?(?:us|usa|united states|eu|europe)(?: and |, | \+ )(?:us|usa|united states|eu|europe)\b|serv(?:ing|es|ed)? (?:in )?(?:the )?(?:us|usa|united states|eu|europe) only|markets?\s*:\s*(?:us|usa|united states|eu|europe)\b|markets? (?:us|usa|united states|eu|europe)(?: and |, )(?:us|usa|united states|eu|europe)\b|north america except (?:ca|canada|canadian\w*)|serv(?:ing|es|ed)? north america except (?:ca|canada)|excluding (?:canada|canadians?|ca\b)|excludes (?:canada|canadians?)|not (?:for|available to) (?:canada|canadians?)|(?:us|usa|united states) customers only|customers (?:in|from) (?:the )?(?:us|usa|united states)(?: and (?:the )?(?:uk|eu|europe))? only|only (?:us|usa|united states)(?: and (?:uk|eu))? customers|available (?:in )?(?:the )?(?:us|usa|united states)(?: and |, | \+ )(?:uk|eu|europe|united kingdom)\b|available (?:in )?(?:the )?(?:us|usa|united states|uk|eu|europe) only|regions?\s*:\s*(?:us|usa|united states|uk|eu|europe)\b|(?:us|uk|eu) (?:and (?:us|uk|eu) )?regions only|(?:for )?(?:us|usa|united states) residents(?: only)?|residents of (?:the )?(?:us|usa|united states)|not serving canad\w*|does not serve canad\w*|doesn't serve canad\w*|not (?:serving|available in|offered in) canada|serving canada\s*:\s*no|canada\s*:\s*(?:no|unavailable|excluded)|(?:canadian |credit |debit )?cards? not accepted|card payments not accepted|no (?:canadian |credit |debit )?cards? accepted)\b/i;
  // Audit 494 STRUCTURAL CC: unknown is unproven. Any false
  // field strips exact unless it negates a bad/estimate flag
  // or is a KYC/step/only requirement; any unknown true flag
  // strips exact unless positive/capability/amount/accepted/
  // included/locked/guaranteed/final; any place-like value
  // without Canada strips exact whatever its key (domicile/
  // KYC careful); note grammar is generic (only/declined/
  // deducted/may-apply/plus/extra/subject-to/Canada-negative/
  // foreign/US restriction/amount-may-move), with honest
  // Canada/CAD/credit-card/accepted/included/net-after/KYC
  // exceptions. No new synonym treadmill.
  const HONEST_FALSE_KEY = /^(?:not|no|non|un|in|dis)(?:exact|final|guaranteed|locked|covered|available|eligible|complete|correct|valid|confirmed|verified|proven|tested|known|seen|hidden|restricted|banned|excluded|blocked|limited|capped|partial|estimated|simulated|synthetic|cached|stale|floating|variable|dynamic|deducted|withheld|charged|taxed|fee|fees|charge|charges|cost|costs|tax|taxes|spread|markup|conversion|network|fx|extra|additional|separate|surprise|unexpected|holdback|deduction|deductions|withholding|haircut|markdown|shortfall|lower|less|reduced|declined|rejected|refused|denied|prohibited|forbidden|barred|outlawed|blacklisted|vetoed|suspended|frozen|held|flagged|suspicious|fraud|scam|risk|danger|problem|issue|failure|failed|warning|error|errors|fallback|substituted|redirected|downgraded|rerouted|swapped|replaced|mismatch|conflict|delayed|pending|waiting|queued|expired|outdated|deprecated|discontinued|degraded|throttled|congested|overloaded|full|busy|slow|flaky|unstable|impaired|exhausted|sleeping|disconnected|offline|down|dead|bad|broken|invalid|incorrect|incomplete|unconfirmed|unverified|unproven|untested|unknown|missing|absent|hidden|extra|additional|separate|surprise|unexpected)$|^(?:estimate|estimated|isestimate|estimateonly|approx|approximate|indicative|provisional|tentative|simulated|synthetic|cached|stale|floating|variable|dynamic|reference|sample|example|snapshot|rough|projected|forecast|hypothetical|illustrative|ballpark|preliminary|prelim|nonbinding|unlocked|excluded|banned|restricted|ineligible|unavailable|blocked|partial|capped|limited|degraded|delayed|pending|waiting|queued|expired|outdated|deprecated|discontinued|prohibited|forbidden|denied|rejected|refused|suspended|frozen|held|flagged|suspicious|fraud|scam|risk|danger|problem|issue|failure|failed|warning|error|errors|fallback|substituted|redirected|downgraded|rerouted|swapped|replaced|mismatch|conflict|unknown|missing|absent|hidden|extra|additional|separate|surprise|unexpected|holdback|uncovered|notexact|notfinal|notguaranteed|notlocked|quantized|distilled|truncated|generated|kyc|kycrequired|verification|identity|signup|registration|document|proof|age)$|(?:required|only|applied)$|^(?:requires|needs)(?:kyc|verification|identity|id|account|wallet|address|signup|registration|document|proof|age)|^(?:extra|additional|hidden|separate|unknown|unexpected|surprise)(?:fee|fees|charge|charges|cost|costs|tax|taxes|spread|markup|conversion|network|fx|deduction|deductions|withholding|holdback)$|^(?:fee|fees|charge|charges|cost|costs|tax|taxes|spread|markup|conversion|network|fx)(?:extra|additional|hidden|separate|unknown|unexpected|surprise)$/;
  const HONEST_TRUE_KEY = /^(?:ok|exactreceive|evidencebound|exact|allin|inclusive|covered|net|settlement|feesincluded|locked|guaranteed|final|firm|binding|available|live|online|verified|proven|direct|canada|canadian|eligible|accepted|supported|serving|creditcard|creditcards|card|cards|kyc|idverified|accountverified|walletverified|addressverified|fullyloaded|takehome|payout|credited|delivered|received|youreceive|youget|earnings|revenue|income|profit|gain|refund|rebate|cashback|reward|bonus|settled|credit|delivery|wallet|coin|receive|remitted|disbursed|paidout|withdrawal|redeem|liquidate|amount|total|subtotal|value|netamount|proceeds|remittance|disbursement|transfer|walletcredit|quoted|clear|spendable|usable|balance|account|deposit|withdrawable|redeemable|cashout|exit|liquidation|everycost|grandtotal|bottomline|netnet|trueamount|realamount|effectiveamount|actualamount|confirmedamount|promisedamount|free|instant|fast|secure|trusted|popular|featured|recommended|premium|new|public|private|local|remote|cloud|native|portable|lightweight|complete|completed|finished|done|successful|valid|correct|present|visible|loaded|running|working|operational|functional|stable|reliable|robust|solid|strong|quick|speedy|good|great|excellent|awesome|quantized|distilled|truncated|generated|streaming|tools|vision|images|audio|reasoning|thinking|json|chat|textmode|uncensored|flagship|preferred|pinned|healthy|enabled|active|ready|open|canadaonly|canadianonly|cadonly|creditcardonly|creditcardsonly|exactonly|directonly|ownwalletonly|btconly|bitcoinonly|kycrequired|idrequired|verificationrequired|accountrequired|walletrequired|addressrequired|signuprequired|registrationrequired|identityrequired|agerequired|documentrequired|proofrequired|cardrequired|creditcardrequired|requireskyc|requiresverification|requiresidentity|requiresid|requiresaccount|requireswallet|requiresaddress|requiressignup|requiresregistration)$/;
  // Audit 495 CC positive-suffix laundering: zorpAccepted/
  // zorpIncluded/zorpDeducted/zorpLocked/Guaranteed/Final wore
  // the honest suffix on an unknown noun and verified exact.
  // Positive suffix is honest only bare or on a known cost/
  // payment noun stem (feesIncluded, feeDeducted, cardAccepted);
  // audit 498 scopes *Capable to a known stem; hasBeen* is past.
  const CC_POS_SUFFIX495 = /(accepted|included|covered|locked|guaranteed|final|firm|binding|confirmed|verified|available|eligible|supported|serving|ready|live|online|healthy|enabled|active|open|complete|completed|finished|done|successful|valid|correct|present|visible|loaded|running|working|operational|quantized|distilled|truncated|generated|exact|amount|total|value|receive|received|credited|delivered|settled|payout|proceeds|balance|account|deposit|withdrawal|redeem|liquidate|transfer|remittance|disbursement|credit|wallet|coin|delivery|earnings|revenue|income|profit|gain|refund|rebate|cashback|reward|bonus|capable|capability|capabilities|costs|cost|deducted|quote|rate|price|net|settlement|fees|charges|tax|taxes|spread|markup|conversion|network|fx|allin|inclusive)$/;
  // Audit 496 honest-stem prefix laundering (CC): zorpFeeAccepted
  // / wobbleTaxIncluded wore a known noun behind an unknown
  // prefix. Stem honest only as an exact known-noun compound
  // (fee, tax, card, rate, total, network+fee, credit+card);
  // cardLocked/rateGuaranteed/totalFinal stay exact. Capability
  // verbs allows/offers/accepts/has likewise: remainder exact
  // known compound (acceptsCards, hasCard), never allowsZorp.
  const CC_NOUN496 = new Set(('fee fees tax taxes charge charges cost costs spread markup conversion network fx card cards credit debit bank canada canadian cad usd amount total value quote rate price settlement delivery wallet wallets account accounts identity age id kyc withholding deduction deductions miner withdrawal processing service convenience exchange trading gas foreign fixed holdback reserve rounding premium discount rebate cashback reward bonus refund payout proceeds balance subtotal grand net gross final exact quoted confirmed promised actual real true effective available eligible pay receive received break even coin coins crypto bitcoin btc payment payments method methods option options tool tools streaming vision image images audio reasoning thinking json chat text function functions native mode context token tokens tier rating latency version index size limit quota max min count score percent pct date time ms duration eta queued workers jobs params quality health success error prompt completion input output ratio rank level calling stream local planning retry model provider backend api worker').split(' '));
  // Audit 497 nonsense compounds (CC): identityCardLocked /
  // walletFeeAccepted / feeModelVerified / walletModelVerified
  // segmented into known nouns and verified exact. A compound
  // is known only when every modifier scopes its head
  // (network+fee, credit+card, canadian+cards); single known
  // nouns (cardLocked, rateGuaranteed, totalFinal) stay exact.
  const CC_COMPOUND_MODIFIER497 = {
    fee: 'network service processing conversion miner withdrawal convenience exchange trading gas foreign fixed total grand net gross min max',
    fees: 'network service processing conversion miner withdrawal convenience exchange trading gas foreign fixed total grand net gross',
    charge: 'network service processing conversion miner withdrawal convenience exchange trading gas foreign fixed total',
    charges: 'network service processing conversion miner withdrawal convenience exchange trading gas foreign fixed total',
    cost: 'network service processing conversion total grand net gross fixed',
    costs: 'network service processing conversion total grand net gross fixed',
    tax: 'withholding service total', taxes: 'withholding service total',
    card: 'credit debit foreign canadian canada gift prepaid bank payment',
    cards: 'credit debit foreign canadian canada gift prepaid bank payment',
    rate: 'exchange conversion fx network total final exact quoted fixed settlement effective actual real true',
    price: 'exchange conversion fx total final exact quoted fixed settlement break even effective actual real true',
    quote: 'exchange conversion fx total final exact fixed settlement',
    amount: 'total grand net gross exact final receive settlement payout effective actual real true',
    total: 'grand net gross exact final settlement',
    value: 'total grand net gross exact final settlement',
    account: 'bank wallet payment', accounts: 'bank wallet payment',
    address: 'wallet delivery account',
    method: 'payment card credit debit bank delivery wallet',
    methods: 'payment card credit debit bank delivery wallet',
    option: 'payment card credit debit bank delivery wallet',
    options: 'payment card credit debit bank delivery wallet',
    payment: 'card credit debit bank delivery wallet',
    payments: 'card credit debit bank delivery wallet',
    tokens: 'prompt completion total max input output context',
    token: 'prompt completion total max input output context',
    window: 'context', calling: 'function tool',
    protocol: 'text chat native json', mode: 'text chat native json',
    check: 'identity age kyc id', verification: 'identity age kyc id',
    tools: 'native function text', tool: 'native function text',
    coin: 'network fee receive settlement gross net total',
    coins: 'network fee receive settlement gross net total',
    pct: 'fee total cost spread markup conversion network fx tax',
    percent: 'fee total cost spread markup conversion network fx tax',
    even: 'break',
  };
  const isExactCcCompound496 = (stem) => {
    if (!stem || stem.length > 48) return false;
    if (CC_NOUN496.has(stem)) return true;
    const walkSeg = (at, prev) => {
      if (at === stem.length) return prev !== null;
      for (let end = Math.min(stem.length, at + 16); end > at; end -= 1) {
        const seg = stem.slice(at, end);
        if (!CC_NOUN496.has(seg)) continue;
        if (prev !== null
          && !(CC_COMPOUND_MODIFIER497[seg] || '').split(' ').includes(prev)) continue;
        if (walkSeg(end, seg)) return true;
      }
      return false;
    };
    return walkSeg(0, null);
  };
  const isHonestTrueKey = (nk) => {
    if (HONEST_TRUE_KEY.test(nk)) return true;
    // Known honest compounds with the positive word first
    // (lockedRate, netOfFees, finalSettlement, afterFees,
    // allCosts, netReceive, exactAmount, firmQuote, grossToNet).
    if (/^(?:lockedrate|ratelocked|netoffees|feesdeducted|netafterfees|finalsettlement|settlementfinal|afterfees|afterall|allcosts|allcharges|totalcosts|totalcharges|costsincluded|chargesincluded|costsdeducted|chargesdeducted|totaldeducted|postcosts|postcharges|postfees|netreceive|netreceived|settledamount|settledreceive|exactamount|exactquote|exactrate|firmquote|firmrate|firmprice|bindingquote|bindingrate|bindingprice|grosstonet|everycost|everycosts|grandtotal|bottomline|netnet|takehome|feesincluded|feeincluded|taxesincluded|taxincluded|chargesincluded|allincluded|includedfees|spreadincluded|markupincluded|conversionincluded|fxincluded|networkincluded|netsettlement|settlementnet|allin|allinclusive|inclusive|covered|guaranteedfinal|finalguaranteed)$/.test(nk)) return true;
    if (/^hasbeen/.test(nk)) return false;
    // Audit 497 capability-verb scope (CC): supports/can/
    // enables/provides/handles join allows/offers/accepts/has;
    // remainder (after inner verb: canAcceptCards) must be a
    // known compound (supportsCards). supportsDumps/canZorp/
    // enablesDumps strips exact, never verified.
    const capRemainder496 = /^(?:supports|can|enables|provides|handles|allows|offers|accepts|has)(.+)$/.exec(nk);
    if (capRemainder496) {
      if (isExactCcCompound496(capRemainder496[1])) return true;
      const inner497 = /^(?:use|accept|take|handle|process|support|provide|enable|offer|allow)(.+)$/.exec(capRemainder496[1]);
      return Boolean(inner497 && isExactCcCompound496(inner497[1]));
    }
    if (/^(?:not|no|non|un|in|dis|dead|grid|block|jam|stuck|freeze|frozen|shut|close|bar|ban|deny|reject|refuse|forbid|prohibit|exclude|drop|kill|crash|fail|error|break|broken|damage|corrupt|invalid)/.test(nk)) return false;
    const m = CC_POS_SUFFIX495.exec(nk);
    if (!m) return false;
    const stem = nk.slice(0, nk.length - m[1].length);
    if (!stem) return true;
    // Audit 498: *Capable/*Capability/*Capabilities was unbounded
    // in CC too (zorpCapable/dumpsCapable/paraphrasedCapability
    // verified exact). Honest only bare or on an exact known
    // compound stem (cardCapable, cardsCapable, creditCardCapable).
    return isExactCcCompound496(stem);
  };
  const PLACE_VALUES = new Set(['us', 'usa', 'united states', 'uk', 'united kingdom',
    'eu', 'europe', 'fr', 'france', 'de', 'germany', 'it', 'italy', 'es', 'spain',
    'pt', 'portugal', 'nl', 'netherlands', 'be', 'belgium', 'ch', 'switzerland',
    'at', 'austria', 'ie', 'ireland', 'dk', 'denmark', 'se', 'sweden', 'no',
    'norway', 'fi', 'finland', 'pl', 'poland', 'cz', 'czech', 'hu', 'hungary',
    'gr', 'greece', 'tr', 'turkey', 'ru', 'russia', 'ua', 'ukraine', 'au',
    'australia', 'nz', 'new zealand', 'jp', 'japan', 'cn', 'china', 'in', 'india',
    'br', 'brazil', 'mx', 'mexico', 'ar', 'argentina', 'cl', 'chile', 'co',
    'colombia', 'pe', 'peru', 'za', 'south africa', 'ng', 'nigeria', 'ke', 'kenya',
    'eg', 'egypt', 'ae', 'uae', 'sa', 'saudi arabia', 'il', 'israel', 'kr',
    'south korea', 'sg', 'singapore', 'hk', 'hong kong', 'tw', 'taiwan', 'th',
    'thailand', 'vn', 'vietnam', 'id', 'indonesia', 'my', 'malaysia', 'ph',
    'philippines', 'pk', 'pakistan', 'bd', 'bangladesh', 'lk', 'sri lanka', 'np',
    'nepal', 'global', 'worldwide', 'all', 'north america', 'south america',
    'asia', 'africa', 'oceania', 'antarctica', 'canada', 'ca', 'canadian',
    'canadians', 'en ca', 'fr ca', 'en us', 'fr fr', 'de de', 'es es']);
  const isPlaceValue = (x) => PLACE_VALUES.has(x) || /^[a-z]{2}$/.test(x);
  const isCanadaPlace = (x) => /^(?:canada|ca|canadian|canadians|global|worldwide|all|north america|en ca|fr ca|[a-z]{2} ca)$/.test(x);
  const DOMICILE_KEY = /^(?:domicile|domiciled|based|licensed|licenced|regulated|billing|residence|residential|home|origin|incorporated|headquartered|headquarters|registered|chartered|organized|established|founded|formed|taxdomicile|legaldomicile|corporatedomicile|companydomicile|entitydomicile|issuerdomicile)/;
  const genericClaimText = (t) => {
    const clauses = t.split(/[,;.]/).map((x) => x.trim()).filter(Boolean);
    return clauses.some((c) => {
      // Audit 495 note laundering: 'all-in except zorp', 'net
      // after zorp', 'zorp included/accepted/locked' and 'US/
      // foreign bank accepted' verified exact. All-in with an
      // exception is not all-in; net-after / included / accepted
      // / locked is honest only for a known cost/payment noun;
      // a US/foreign bank/account acceptance states whose bank
      // it must be (foreign CARDS accepted stays honest, 494).
      if (/\ball[ -]?in\b[^,;.]{0,24}\b(?:except|excluding|without|but not|other than)\b/.test(c)
        && !/\bexcept (?:fraud|scams?)\b/.test(c)) return true;
      const netAfter495 = /\bnet (?:after|of) ([a-z]+)\b/.exec(c);
      if (netAfter495 && !/^(?:fees?|charges?|tax(?:es)?|spread|markup|conversion|network|fx|deductions?|withholding|costs?|all)$/.test(netAfter495[1])) return true;
      if (/\b(?:us|usa|american|foreign|international|offshore|non canadian) (?:bank|account)s? (?:accepted|welcome|also available)\b/.test(c)) return true;
      const nounPos495 = /^([a-z]+) (?:included|accepted|locked|guaranteed|final|covered)$/.exec(c);
      if (nounPos495 && !/^(?:fees?|charges?|tax(?:es)?|spread|markup|conversion|network|fx|deductions?|withholding|costs?|cards?|credit|debit|canada|canadian|cad|usd|bank|paypal|interac|visa|mastercard|amex|kyc|identity|all|everything|rate|quote|price|amount|settlement|delivery|wallet|account)$/.test(nounPos495[1])) return true;
      const honestAccepted = /\b(?:accepted|included|welcome|also available|available also)\b/.test(c)
        && !/\b(?:only|required|declined|not accepted|rejected|refused|denied|excluded|banned|restricted|ineligible|unavailable|unsupported|blocked|prohibited|forbidden|barred)\b/.test(c);
      if (honestAccepted && !/\b(?:deducted|withheld|partial|haircut|markdown|shortfall|lower|less|reduced|may apply|applies|plus|extra|additional|on top|not included|excluding|subject to)\b/.test(c)) return false;
      if (/\bonly\b/.test(c)
        && !/\bnot only\b/.test(c)
        && !/\bonly (?:if|when|after|before|once)\b/.test(c)
        && !/\b(?:canada|canadian|canadians|cad|credit cards?|exact|direct|own wallet|btc|bitcoin)\b[^,;.]{0,24}\bonly\b/.test(c)
        && !/\bonly\b[^,;.]{0,24}\b(?:canada|canadian|canadians|cad|credit cards?|exact|direct|own wallet|btc|bitcoin)\b/.test(c)
        && !/^\$?\d[\d,.]* only$/.test(c)
        && !/\bonly \$?\d/.test(c)) return true;
      if (/\bcanad(?:a|ian|ians)\b/.test(c)
        && /\b(?:not|no|never|excluded|banned|restricted|ineligible|unavailable|unsupported|declined|rejected|refused|denied|blocked|prohibited|forbidden|barred|outlawed|blacklisted|vetoed|waitlist|coming soon|cannot|can t|can not)\b/.test(c)
        && !/\b(?:not excluded|not banned|not restricted|not ineligible|not unavailable|not unsupported|not declined|no restrictions|without restrictions|not blocked|not prohibited|not forbidden|not barred)\b/.test(c)) return true;
      if (/\b(?:foreign|international|offshore|non canadian|outside canada)\b/.test(c)
        && /\b(?:cards?|bank|account|customers?|residents?|only|required)\b/.test(c)
        && !honestAccepted) return true;
      if (/\b(?:us|usa|american|united states)\b/.test(c)
        && /\b(?:bank|cards?|account|customers?|residents?|citizens?|nationals?|only|required|address|passport)\b/.test(c)
        && !/\bcanad(?:a|ian|ians)\b/.test(c) && !honestAccepted) return true;
      if (/\b(?:amount|receive|received|quote|price|rate|credited|payout|settlement|delivery)\b[^,;.]{0,30}\b(?:may|can|could|will|might)\b[^,;.]{0,20}\b(?:change|vary|move|shift|drop|fall|decline|decrease|shrink|slip|slide|differ|fluctuate|refresh|expire|lower|less|reduced|adjusted|recalculated|repriced)\b/.test(c)) return true;
      if (/\b(?:may|can|could|will|might) be (?:lower|less|reduced|short|adjusted|recalculated|repriced)\b/.test(c)) return true;
      if (/\b(?:lower|less|reduced|shortfall|haircut|markdown|deduction|deductions|withholding|partial)\b/.test(c) && /\b(?:you get|you receive|get|receive|received|amount|payout|credited|settlement|delivery)\b/.test(c) || /\b(?:lower|less|reduced|shortfall|haircut|markdown|deduction|deductions|withholding|partial)\b/.test(c)
        && /\b(?:may|applies|apply|possible|extra|additional|amount|receive|received|settlement|fill|payout|delivery|credit|refund|than|quoted|shown|expected)\b/.test(c)
        && !/\b(?:lower fees|less fees|reduced fees|no partial|full fill|withholding included|tax withholding included)\b/.test(c)) return true;
      if (/^(?:a |an |the )?(?:shortfall|haircut|markdown|deduction|partial settlement|partial fill|partial payout|partial delivery|partial credit|partial refund)$/.test(c)) return true;
      if (/\b(?:you get|you receive|get|receive|received) less\b/.test(c)) return true;
      if (/\b(?:deducted|withheld|retained|taken|removed|subtracted) from\b/.test(c)
        && !/\bnet after\b/.test(c)) return true;
      if (/\bbefore [a-z]+\b/.test(c)
        && !/\bbefore (?:checkout|settlement|payment|purchase|confirmation|verification|kyc|buying|sending|delivery|receipt|funding|approval)\b/.test(c)
        && (c.split(/\s+/).length <= 3 || /\b(?:amount|receive|received|quote|price|rate|credited|payout|settlement|delivery|fees?|charges?|tax|spread|markup|conversion|network|fx|deduction|withholding|haircut|markdown|shortfall)\b/.test(c))) return true;
      if (/\b[a-z]+ (?:may apply|applies)\b/.test(c)
        && !/\b(?:kyc|verification|identity|terms|conditions) (?:may apply|applies)\b/.test(c)) return true;
      if (/\b\w+ (?:deducted|withheld|retained)\b/.test(c)
        && !/\bnet after\b/.test(c)
        && !/\b(?:included|already deducted included|deducted included)\b/.test(c)) return true;
      if (/\bplus [a-z]+\b/.test(c)
        && !/\bplus (?:canada|cad|credit|exact|direct|own)\b/.test(c)) return true;
      if (/\b(?:extra|additional) [a-z]+\b/.test(c)
        && !/\b(?:extra|additional) (?:security|protection|verification|kyc|identity)\b/.test(c)) return true;
      if (/\b[a-z]+ (?:extra|additional|on top|not included|separately)\b/.test(c)
        && !/\b(?:security|protection|verification|kyc|identity) (?:extra|additional)\b/.test(c)) return true;
      if (/\bexcluding [a-z]+\b/.test(c)
        && !/\bexcluding (?:fraud|scams?)\b/.test(c)) return true;
      if (/\bbefore [a-z]+\b/.test(c)
        && /\b(?:spread|markup|conversion|network|fx|fees?|charges?|tax(?:es)?|deduction|withholding|haircut|markdown|shortfall)\b/.test(c)) return true;
      if (/\b(?:valid|final|confirmed|determined|set|priced|quoted)\b[^,;.]{0,20}\b(?:at|on) (?:checkout|settlement)\b/.test(c)) return true;
      if (/\b(?:valid|final|confirmed|determined|set) (?:only )?(?:at|on) checkout\b/.test(c)) return true;
      if (/\b[a-z]+ (?:declined|not accepted|rejected|refused|denied)\b/.test(c)
        && !/\b(?:fraud|scam|chargeback) (?:declined|rejected|refused|denied)\b/.test(c)) return true;
      if (/\b(?:declined|not accepted|rejected|refused|denied|blocked|banned|prohibited|forbidden|barred)\b/.test(c)
        && /\b(?:cards?|bank|canad(?:a|ian|ians)|cad|credit|debit|visa|mastercard|amex|foreign|us|american)\b/.test(c)) return true;
      if (/\bsubject to [a-z]+\b/.test(c)
        && !/\bsubject to (?:kyc|verification|identity|terms|conditions|law|regulation)\b/.test(c)) return true;
      if (/\b(?:paypal|bank transfer|wire|cash|prepaid|gift cards?|apple pay|google pay|ach|sepa|interac|debit(?: cards?)?|zelle|venmo|cash app)\b[^,;.]{0,20}\b(?:required|only|must use|use only)\b/.test(c)) return true;
      if (/\b(?:required|only|must use|use only)\b[^,;.]{0,20}\b(?:paypal|bank transfer|wire|cash|prepaid|gift cards?|apple pay|google pay|ach|sepa|interac|debit(?: cards?)?|zelle|venmo|cash app)\b/.test(c)) return true;
      if (/\b(?:usd|eur|gbp|jpy|aud|chf|cny|inr|brl|mxn|krw|sek|nok|dkk|pln|zar|try|aed|sgd|hkd|nzd|dollars?|euros?|pounds?|yen|francs?|kroner|rupees?|pesos?) only\b/.test(c)
        && !/\bcanadian dollars? only\b/.test(c)) return true;
      if (/\bonly (?:usd|eur|gbp|jpy|aud|chf|cny|inr|brl|mxn|krw|sek|nok|dkk|pln|zar|try|aed|sgd|hkd|nzd|dollars?|euros?|pounds?|yen|francs?|kroner|rupees?|pesos?)\b/.test(c)) return true;
      if (/\b(?:bank account|foreign account|offshore account|us bank|american bank|foreign bank|international bank|non canadian bank)\b[^,;.]{0,20}\brequired\b/.test(c)) return true;
      return false;
    });
  };
  const isClaimText = (v) => {
    const t = normText(v);
    return ESTIMATE_TEXT.test(t) || EXCLUSION_TEXT.test(t) || genericClaimText(t);
  };
  const MAX_DEPTH = 8;
  const MAX_NODES = 512;
  let nodes = 0;
  const seen = new Set();
  const scan = (obj, depth, path) => {
    if (depth > MAX_DEPTH || ++nodes > MAX_NODES) {
      reasons.push('row nesting exceeds the exact-blocker scan bound; exact receive unproven');
      return;
    }
    if (Array.isArray(obj)) {
      for (const entry of obj) {
        if (typeof entry === 'string') {
          if (isClaimText(entry)) {
            reasons.push(`estimate/excluded claim (${path}: ${entry}); exact receive unproven`);
          }
        } else if (entry && typeof entry === 'object') scan(entry, depth + 1, path);
      }
      return;
    }
    if (!obj || typeof obj !== 'object' || seen.has(obj)) return;
    seen.add(obj);
    for (const [k, v] of Object.entries(obj)) {
      if (v === undefined) continue;
      const nk = keyOf(k);
      const at = path ? `${path}.${k}` : k;
      // Audit 494 generic false/true/place/currency/key-claim.
      const falseValue = v === false
        || (typeof v === 'string' && /^(?:false|no|off|not guaranteed|not final)$/i.test(normText(v).trim())
          && !['provider', 'domain', 'coin', 'boundprovenance', 'note', 'spreadnote', 'label', 'description', 'delivery'].includes(nk));
      if (falseValue && !HONEST_FALSE_KEY.test(nk)) {
        reasons.push(`final amount not guaranteed (${at}); exact receive unproven`);
      }
      const trueValue = v === true
        || (typeof v === 'string' && /^(?:true|yes|on)$/i.test(normText(v).trim())
          && !['provider', 'domain', 'coin', 'boundprovenance', 'note', 'spreadnote', 'label', 'description', 'delivery', 'kyc'].includes(nk));
      if (trueValue && !isHonestTrueKey(nk)) {
        reasons.push(`unproven flag claim (${at}); exact receive unproven`);
      }
      // Audit 495: unknown noun in non-boolean dress (zorp:1,
      // zorp:['x']) verified exact; same unproven claim as
      // zorp:true. Known numeric/list/text fields stay honest.
      // Audit 496: numeric suffix honest only bare or on an exact
      // known compound stem (feePct, totalCostPct, networkFeeCoin
      // stay; zorpFee:1 / cachedRate:1 strip exact).
      const ccNumeric496 = /(amount|fee|fees|price|rate|pct|percent|cost|costs|total|value|coin|cad|count|score|rating|tier|latency|ms|time|date|charges|tax|spread|markup|conversion|network|fx|quote|settlement|balance|account|wallet|credit|debit|card|cards|bank|payment|payments|method|methods|options|pay|receive|received|break|even|version|index|size|limit|quota|max|min)$/.exec(nk);
      const ccHonestNumeric496 = ccNumeric496
        && (!nk.slice(0, nk.length - ccNumeric496[1].length)
          || isExactCcCompound496(nk.slice(0, nk.length - ccNumeric496[1].length)));
      if (!isHonestTrueKey(nk)
        && !ccHonestNumeric496
        && !/(?:id|name|provider|domain|note|label|description|delivery|kyc|currency|regions|region|countries|country|markets|market|jurisdictions|jurisdiction|territories|territory|locales|locale|areas|area|zones|zone|coverage|citizens|residents|nationals|residency|offeredin|validin|soldin|distributedin|availablein|servingin|in|spreadnote|boundprovenance|fiat|language|timezone)$/.test(nk)
        && ((typeof v === 'number' && v !== 0)
          || (Array.isArray(v) && v.length > 0))) {
        reasons.push(`unproven flag claim (${at}); exact receive unproven`);
      }
      if (v !== false && v !== null && v !== '' && !isHonestTrueKey(nk)
        && /(?:only|estimate|approx|indicative|provisional|tentative|simulated|synthetic|cached|stale|floating|variable|dynamic|unlocked|reference|sample|example|snapshot|rough|projected|forecast|hypothetical|illustrative|ballpark|preliminary|nonbinding|notfinal|notexact|notguaranteed|excluded|banned|restricted|ineligible|unavailable|blocked|prohibited|forbidden|denied|rejected|refused|partial|deducted|withheld|haircut|markdown|shortfall|lower|declined|notaccepted)/.test(nk)
        && !/(?:accepted|included|covered|locked|guaranteed|final|firm|binding|confirmed|verified|available|eligible|supported|serving)$/.test(nk)) {
        reasons.push(`estimate/excluded claim (${at}); exact receive unproven`);
      }
      if ((nk === 'currency' || nk === 'fiat' || nk === 'denomination'
        || nk.endsWith('currency'))
        && (typeof v === 'string' || Array.isArray(v))) {
        const curs = (Array.isArray(v) ? v : [v])
          .filter((x) => typeof x === 'string').map((x) => normText(x).trim());
        if (curs.length && curs.some((x) => /^(?:usd|eur|gbp|jpy|aud|chf|cny|inr|brl|mxn|krw|sek|nok|dkk|pln|zar|try|aed|sgd|hkd|nzd|dollars?|euros?|pounds?|yen|francs?|kroner|rupees?|pesos?)$/.test(x))
          && !curs.some((x) => /^(?:cad|canadian dollars?|canada)$/.test(x))) {
          reasons.push(`non-CAD currency (${at}: ${curs.join(', ')}); exact receive unproven`);
        }
      }
      if ((Array.isArray(v) || typeof v === 'string')
        && !DOMICILE_KEY.test(nk)
        && !['provider', 'domain', 'coin', 'boundprovenance', 'note', 'spreadnote',
          'label', 'description', 'delivery', 'kyc', 'currency', 'fiat',
          'language', 'timezone', 'unknownfees'].includes(nk)) {
        const places = (Array.isArray(v) ? v : [v])
          .filter((x) => typeof x === 'string').map((x) => normText(x).trim())
          .flatMap((x) => x.split(/\s*(?:,|;|\band\b|\+)\s*/).filter(Boolean))
          .map((x) => x.replace(/\s+only$/, ''));
        const placeKey = /(?:regions?|countries|country|markets?|jurisdictions?|territories|territory|locales?|areas?|zones?|in)$/.test(nk);
        if (places.length && places.every((x) => isPlaceValue(x)
          && (Array.isArray(v) || placeKey || PLACE_VALUES.has(x)))
          && !places.some(isCanadaPlace)) {
          reasons.push(`served regions exclude Canada (${at}: ${places.join(', ')}); exact receive unproven`);
        }
      }
      if (ESTIMATE_KEY.test(nk) && v !== false) {
        reasons.push(`row is an estimate (${at}); exact receive unproven`);
      } else if (['quotetype', 'quote', 'pricetype', 'ratetype', 'kind', 'type', 'mode', 'basis'].includes(nk)
        && typeof v === 'string' && /estimat|approx|indicative|snapshot|simulat|assumed|projected|provisional|floating|reference|sample|cached|rough|waitlist|coming/i.test(norm(v))) {
        reasons.push(`quote type is ${v}; exact receive unproven`);
      } else if (nk.includes('fetched') && (v === false || v === 0
        || (typeof v === 'string' && /^(?:false|no|0|unavailable|not\b)/i.test(norm(v).trim())))) {
        reasons.push(`fetched evidence negated (${at}); exact receive unproven`);
      } else if ((nk.startsWith('available') || nk.includes('availability')
        || nk.includes('canadaavailable') || nk.includes('availableincanada')
        || nk.includes('offerscanada') || nk.includes('eligible')
        || nk === 'canadacard' || nk.includes('servescanada'))
        && (v === false || v === 0
          || (typeof v === 'string' && /unavailable|not available|excluded|unsupported|no longer|ineligible|^(?:false|no|0)$/i.test(norm(v).trim())))) {
        reasons.push(`availability excluded (${at}); exact receive unproven`);
      } else if ((nk.endsWith('locked') || nk.startsWith('locked'))
        && (v === false || v === 0
          || (typeof v === 'string' && /^(?:false|no|0|unlocked|not locked)$/i.test(normText(v).trim())))) {
        // Audit 485: rateLocked:false / locked:false is a floating
        // quote, never exact, however exact the rest claims to be.
        // Audit 487: lockedRate:false is the same claim.
        reasons.push(`rate not locked (${at}); exact receive unproven`);
      } else if (/(?:guarantee|guaranteed|final|feesincluded|feeincluded|taxesincluded|taxincluded|chargesincluded|allincluded|includedfees|netoffees|feesdeducted|netafterfees|spreadincluded|markupincluded|finalsettlement|settlementfinal|(?<!not)allin|(?<!not)allinclusive|(?<!not)inclusive|(?<!un)(?<!not)covered|afterfees|conversionincluded|fxincluded|networkincluded|netsettlement|settlementnet|^net$|^settlement$|costsafter|chargesafter|totalafter|allcosts|allcharges|totalcosts|totalcharges|costsincluded|chargesincluded|costsdeducted|chargesdeducted|totaldeducted|afterall|postcosts|postcharges|postfees?|netreceive|netreceived|settledamount|settledreceive|exactamount|exactquote|exactrate|firmquote|firmrate|firmprice|bindingquote|bindingrate|bindingprice|grosstonet|everycosts?|grandtotal|bottomline|netnet|takehome|payout|credited|delivered|received|youreceive|youget|fullyloaded|true(?:amount|cost|receive|rate)|real(?:amount|cost|receive|rate)|effective(?:amount|cost|receive|rate)|actual(?:amount|cost|receive|rate)|confirmed(?:amount|cost|receive|rate)|promised(?:amount|cost|receive|rate)|(?:payout|credit|delivery|settlement)exact|exact(?:payout|credit|delivery|settlement)|settlement(?:amount|receive)|netamount|proceeds|remittance|disbursement|transfer|walletcredit|quoted|clear|spendable|usable|balance|account|deposit|withdrawable|redeemable|cashout|exit|liquidation)/.test(nk)
        && (v === false || v === 0
          || (typeof v === 'string' && /^(?:false|no|0|not guaranteed|not final)$/i.test(normText(v).trim())))) {
        // Audit 493: earnings/revenue/income/profit/gain/refund/
        // rebate/cashback/reward/bonus/settled/credit/delivery/
        // wallet/coin/receive/remitted/disbursed/paidOut/
        // withdrawal/redeem/liquidate/amount/total/subtotal/value
        // (and Amount/Exact forms) false beside an exact claim
        // verified exact.
        // Audit 492: netAmount/proceeds/remittance/disbursement/
        // transfer/walletCredit/quoted/clear/spendable/usable/
        // balance/account/deposit/withdrawable/redeemable/
        // cashOut/exit/liquidation (and Amount/Exact forms)
        // false beside an exact claim verified exact.
        // Audit 491: everyCost/grandTotal/bottomLine/netNet/
        // takeHome/payout/credited/delivered/received/youReceive/
        // youGet/fullyLoaded/true/real/effective/actual/confirmed/
        // promised amount and payout/credit/delivery/settlement
        // exact false beside an exact claim verified exact.
        // Audit 486: guaranteedFinal:false / final:false beside an
        // exact claim verified exact; a not-final quote never is.
        // Audit 488: netOfFees:false / feesDeducted:false /
        // spreadIncluded:false / finalSettlement:false likewise;
        // netOfFees:true / feesDeducted:true (net after fees,
        // deducted) stays exact, it states the honest amount.
        reasons.push(`final amount not guaranteed (${at}); exact receive unproven`);
      } else if (/(?:earnings|revenue|income|profit|gain|refund|rebate|cashback|reward|bonus|settled|credit|delivery|wallet|coin|receive|remitted|disbursed|paidout|withdrawal|redeem|liquidate|amount|total|subtotal|value)/.test(nk)
        && (v === false
          || (typeof v === 'string' && /^(?:false|no|not guaranteed|not final)$/i.test(normText(v).trim())))) {
        // Audit 493 nouns are amounts too: earnings/total/coin
        // at 0 (networkFeeCoin:0, totalCostPct:0) is an honest
        // zero, never a negation; only false strips exact.
        reasons.push(`final amount not guaranteed (${at}); exact receive unproven`);
      } else if (nk === 'exact' && v === false) {
        reasons.push(`row states not exact (${at}); exact receive unproven`);
      } else if ((nk === 'canada' || nk === 'canadian' || nk.includes('canadaeligible')
        || nk.includes('eligibleincanada'))
        && (v === false || v === 0
          || (typeof v === 'string' && /^(?:false|no|0|unavailable|excluded|waitlist|coming soon)$/i.test(normText(v).trim())))) {
        reasons.push(`Canada excluded (${at}); exact receive unproven`);
      } else if ((['regions', 'countries', 'markets', 'availablecountries',
        'servedcountries', 'supportedcountries', 'availableregions',
        'servedregions', 'supportedregions', 'availablemarkets',
        // Audit 486: jurisdictions/territories lists without
        // Canada exclude Canada the same way regions do.
        'jurisdictions', 'territories', 'availablejurisdictions',
        'servedjurisdictions', 'supportedjurisdictions',
        'availableterritories', 'servedterritories',
        'supportedterritories',
        // Audit 487: serving/servedMarkets lists without Canada
        // exclude Canada the same way markets/regions do.
        'serving', 'serves', 'served', 'servedmarkets',
        'servingmarkets', 'servingregions', 'servingcountries',
        'marketlist', 'countriesServed'.toLowerCase(),
        'regionsserved', 'marketssuported',
        // Audit 489: supported/coverage/availability/serviceArea
        // lists without Canada exclude Canada the same way.
        'supportedregion', 'coverage', 'coverageregions',
        'coveragearea', 'coverageareas', 'availability',
        'availablein', 'servicearea', 'serviceareas', 'supported',
        'regionssupported', 'countriessupported', 'marketcoverage',
        'supportedcountry', 'availablecountry', 'servedcountry',
        'supportregions', 'supportcountries',
        // Audit 490: operating/sales region/locale/market/
        // jurisdiction/territory/country and singular market/
        // jurisdiction/territory/country/region/locale without
        // Canada exclude Canada the same way.
        'operatingregion', 'operatingregions', 'salesregion',
        'salesregions', 'locales', 'operatinglocales',
        'saleslocales', 'operatingmarket', 'operatingmarkets',
        'salesmarket', 'salesmarkets', 'operatingjurisdiction',
        'salesjurisdiction', 'operatingterritory',
        'salesterritory', 'operatingcountry', 'salescountry',
        'market', 'jurisdiction', 'territory', 'country',
        'region', 'locale'].includes(nk)
        || /(?:jurisdictions|territories|markets|regions|countries|coverage|serviceareas?|locales)$/.test(nk)
        // Audit 491: availability/valid/offered/sold/distributed
        // region/country/market/in lists without Canada exclude
        // Canada. Careful weaker places (domiciled/based/licensed/
        // regulated/billing/residence/home/origin/incorporated/
        // headquartered in the US) state where the company sits,
        // not where it sells, and never strip exact alone.
        || /^(?:availability|valid|offered|sold|distributed)(?:regions?|countries|country|markets?|jurisdictions?|territories|territory|locales?|areas?|in)$/.test(nk)
        || /^(?:serving|serves|served|supported|coverage|availability)(?:markets|regions|countries|jurisdictions|territories|areas?)?$/.test(nk)
        // Audit 492: eligible/service/market/permitted/allowed/
        // coverage/reach/customer/buyer/purchaser/residency/
        // resident(s)/citizens/nationals region/country/market/
        // in (or bare place value) without Canada exclude Canada.
        // Careful domicile/domiciled (below) stays weaker: where
        // the company sits is not where it sells.
        || /^(?:eligible|service|market|permitted|allowed|coverage|reach|customer|buyer|purchaser|residency|resident|residents|citizens|nationals)(?:regions?|countries|country|markets?|jurisdictions?|territories|territory|locales?|areas?|in)?$/.test(nk)
        // Audit 493: jurisdiction/territory/country/locale/nation/
        // state/province/location/geography/zone/area/district/
        // citizenship/nationality/passport/taxResidency/card/
        // issuer/cardIssuer/bank/payment/destination/
        // paymentDestination/recipient/payee/payer/holder/owner/
        // user/member/client/consumer/shopper/trader/investor
        // region/in (or bare place value) without Canada exclude
        // Canada. Ambiguous below: bare names (owner Alice, bank
        // TD Bank, payment card) never strip exact alone.
        || /^(?:jurisdiction|territory|country|locale|nation|state|province|location|geography|zone|area|district|citizenship|nationality|passport|taxresidency|card|issuer|cardissuer|bank|payment|destination|paymentdestination|recipient|payee|payer|holder|owner|user|member|client|consumer|shopper|trader|investor)(?:regions?|countries|country|markets?|jurisdictions?|territories|territory|locales?|areas?|in)?$/.test(nk))
        && !/^(?:domiciled|domicile|based|licensed|licenced|regulated|billing|residence|residential|home|origin|incorporated|headquartered|headquarters)/.test(nk)
        && (Array.isArray(v) || typeof v === 'string')) {
        // Audit 485: a served-region list without Canada excludes
        // Canada, combining with an exact claim or not.
        // Audit 489: ambiguous coverage/availability/supported/
        // serviceArea only counts when every entry is place-like,
        // so availability:'now' / coverage:'full' stays honest.
        const places = (Array.isArray(v) ? v : [v])
          .filter((x) => typeof x === 'string').map((x) => normText(x).trim())
          .flatMap((x) => x.split(/\s*(?:,|;|\band\b|\+)\s*/).filter(Boolean))
          .map((x) => x.replace(/\s+only$/, ''));
        const ambiguous = /^(?:coverage|availability|supported|serviceareas?|availablein|marketcoverage|market|jurisdiction|territory|country|region|locale|locales|operating|sales|valid|offered|sold|distributed|eligible|service|permitted|allowed|reach|customer|buyer|purchaser|residency|resident|residents|citizens|nationals|jurisdiction|territory|country|locale|nation|state|province|location|geography|zone|area|district|citizenship|nationality|passport|taxresidency|card|issuer|cardissuer|bank|payment|destination|paymentdestination|recipient|payee|payer|holder|owner|user|member|client|consumer|shopper|trader|investor)/.test(nk);
        const placeLike = (x) => /^(?:[a-z]{2}|[a-z]{2} [a-z]{2}|us|usa|united states|uk|united kingdom|eu|europe|canada|global|worldwide|all|north america|australia|germany|france|india|brazil|mexico|japan|china)$/.test(x);
        if (places.length && (!ambiguous || places.every(placeLike))
          && !places.some((x) => /^(?:canada|ca|global|worldwide|all|north america|[a-z]{2} ca)$/.test(x))) {
          reasons.push(`served regions exclude Canada (${at}: ${places.join(', ')}); exact receive unproven`);
        }
      } else if ((nk === 'country' || nk === 'region' || nk === 'residency'
        || nk === 'jurisdiction' || nk === 'territory')
        && typeof v === 'string' && /^(?:us|usa|united states)(?: residents?)?(?: only)?$/.test(normText(v).trim())) {
        reasons.push(`US-only region (${at}: ${v}); exact receive unproven`);
      } else if (EXCLUSION_KEY.test(nk)
        && v !== false && v !== null && v !== '') {
        reasons.push(`row is excluded (${at}); exact receive unproven`);
      }
      if (typeof v === 'string') {
        // Every string field, not only notes: label/delivery/kyc
        // carrying the claim strips exact the same way. Identity
        // fields (provider/domain/coin) are names, not claims.
        if (!['provider', 'domain', 'coin', 'boundprovenance'].includes(nk)) {
          if (isClaimText(v)) {
            reasons.push(`estimate/excluded claim (${at}: ${v}); exact receive unproven`);
          }
        }
      } else if (v && typeof v === 'object') {
        scan(v, depth + 1, at);
      }
    }
  };
  scan(row, 0, '');
  return [...new Set(reasons)];
}

export function providerRowUncertainty(row, boundQuote = {}) {
  const reasons = [];
  let pct = 0;
  const note = String(row?.spreadNote || '');
  const declaredRange = declaredSpreadRange(note);
  if (declaredRange) {
    pct += declaredRange.halfWidthPct;
    reasons.push(`assumed spread range centred at midpoint ${declaredRange.midpointPct}% (${note})`);
  } else if (/assumed/i.test(note) && Number.isFinite(Number(row?.spreadPct))) {
    pct += Math.abs(Number(row.spreadPct));
    reasons.push(`assumed spread (${note})`);
  } else if (/observed/i.test(note)) {
    reasons.push(`spread observed, not a live quote (${note})`);
  }
  const unknownFeesValid = Array.isArray(row?.unknownFees)
    && row.unknownFees.every((u) => typeof u === 'string');
  const unknown = unknownFeesValid ? row.unknownFees : [];
  if (!unknownFeesValid && row?.unknownFees !== undefined) {
    reasons.push('unknownFees is not an explicit list; fee certainty unproven');
  }
  if (unknown.some((u) => /network\/withdraw fee unknown/i.test(String(u)))) reasons.push('network/withdraw fee unknown');
  if (unknown.some((u) => /minimum (purchase|fee).*unknown/i.test(String(u)))) reasons.push('minimum purchase/fee in CAD unknown');
  if (unknown.some((u) => /snapshot, not a live/i.test(String(u)))) reasons.push('fees are a researched snapshot, not a live provider quote');
  if (row?.stale) reasons.push(`stale fee snapshot researched ${row.researchedAt || PROVIDERS_RESEARCHED_AT}${row.ageDays != null ? ` (${row.ageDays} days old)` : ''}`);
  // Audit 478: verified exact recomputes through buyCalc from
  // the bound quote (row pay/price, else the ranking's). A
  // $30 -> 9 BTC evidenceBound claim with zero fees is an
  // estimate, never a verified best.
  // Audit 480: row naming no coin never inherits the bound coin;
  // naming a different coin (SOL in a BTC ranking) mismatches too.
  const boundAgree = rowMatchesBoundQuote(row, boundQuote);
  if (!boundAgree) reasons.push('row coin/pay/price does not match the bound quote');
  // Audit 481: recompute from the row's OWN stated pay/price,
  // never the bound quote's — inheriting bound amounts verified
  // a row that quoted neither.
  const pay = ccStrictNumber(row?.payCad);
  const price = ccStrictNumber(row?.priceCad);
  const receive = ccStrictNumber(row?.receiveCoin);
  const feesValid = [row?.feePct, row?.fixedFeeCad, row?.spreadPct, row?.networkFeeCoin]
    .every((v) => ccStrictNumber(v) !== null)
    && (row?.minFeeCad === undefined || row?.minFeeCad === null || ccStrictNumber(row.minFeeCad) !== null);
  let recomputes = false;
  if (row?.exactReceive === true && boundAgree && feesValid
    && pay !== null && pay > 0 && price !== null && price > 0 && receive !== null && receive > 0) {
    const calc = buyCalc({ payCad: pay, priceCad: price, providerFeePct: row.feePct,
      fixedFeeCad: row.fixedFeeCad, spreadPct: row.spreadPct,
      networkFeeCoin: row.networkFeeCoin,
      minFeeCad: row.minFeeCad === undefined || row.minFeeCad === null ? null : row.minFeeCad,
      coin: boundQuote.coin || row.coin || '' });
    recomputes = calc.ok && Math.abs(calc.receiveCoin - receive)
      <= Math.max(1e-8, calc.receiveCoin * 1e-6);
  }
  // Audit 482 provenance gate: caller-unverified / internal-
  // snapshot / unstated provenance and any estimateOnly claim
  // verified exact and won 'best' on recompute alone. Only a
  // fetched-evidence bound row (stamped by sanitizeCcRows after
  // fetched-page binding, never a caller/internal label) that is
  // not estimate-only can verify exact.
  if (row?.boundProvenance !== 'fetched-evidence') {
    reasons.push('bound provenance is not fetched evidence; exact receive unproven');
  }
  // Audit 483: estimate spellings / negation / exclusion strip
  // exact even beside a fetched-evidence stamp.
  const blockers = ccExactBlockerReasons(row);
  reasons.push(...blockers);
  const verified = row?.ok === true && row?.exactReceive === true && row?.evidenceBound === true
    && row?.boundProvenance === 'fetched-evidence'
    && blockers.length === 0
    && recomputes && boundAgree && unknownFeesValid && unknown.length === 0
    && (row?.belowMinimum === undefined || row?.belowMinimum === false)
    && row?.stale !== true && (row?.stale === undefined || typeof row?.stale === 'boolean')
    && pct === 0 && reasons.length === 0;
  return { pct, reasons, verified };
}

export function formatProviderRanking(rows, { coin, payCad, priceCad, source, fetchedAt } = {}) {
  const staleRow = (rows || []).find((r) => r.stale);
  const lines = [`$${payCad} CAD → ${coin} by card in Canada (spot $${priceCad} CAD, ${source} @ ${fetchedAt}; provider fees researched ${PROVIDERS_RESEARCHED_AT}, re-quote live, compare coin received):`,
    ...(staleRow ? [`STALE FEE SNAPSHOT: fees researched ${staleRow.researchedAt} (${staleRow.ageDays} days old) — ranking is estimate only, not exact; verify exact coin received at checkout tap before confirming. Routes are still priced so a REAL prepare is not hard-blocked.`] : [])];
  for (const r of rows) {
    lines.push(r.ok
      ? `${r.provider} (${r.domain}): receive ${r.receiveCoin} ${coin}${providerRowUncertainty(r, { coin, payCad, priceCad }).verified ? ` (exact ${r.exact?.receiveCoin ?? r.receiveCoin})` : ' (before unknown fees, not exact)'}, fees $${r.feeCad} (${r.feePct}% + fixed) + spread ${r.spreadPct}% + network ${r.networkFeeCoin}, total cost ${r.totalCostPct}%, break-even $${r.breakEvenPriceCad}, ${r.delivery}, KYC ${r.kyc}. ${r.spreadNote}${Array.isArray(r.unknownFees) && r.unknownFees.length ? ` UNKNOWN: ${r.unknownFees.join('; ')}` : ''}`
      : `${r.provider} (${r.domain}): ${r.note}`);
  }
  const belowMinimum = rows.filter((r) => r.belowMinimum === true);
  if (belowMinimum.length) {
    lines.push(`Minimum blocker: ${belowMinimum.map((r) => r.blocker || r.note).join(' | ')}`);
  }
  // Audit 479: a bound-mismatched row (SOL in a BTC ranking) is
  // not comparable and never the comparison top/second/worst.
  const priced = rows.filter((r) => r.ok === true
    && (r.belowMinimum === undefined || r.belowMinimum === false)
    && rowMatchesBoundQuote(r, { coin, payCad, priceCad })
    && ccStrictNumber(r.receiveCoin) !== null && r.receiveCoin > 0);
  if (priced.length > 1) {
    // Money honesty (audit447): "best" is a verified claim. Snapshot
    // rows carry assumed spreads / unknown withdraw fees, so a margin
    // inside the declared uncertainty is a tie, and even a clear margin
    // over unverified rows is only the highest ESTIMATE. Ranking order
    // and numbers are unchanged; only the verdict wording is qualified.
    const [top, second] = priced;
    const worst = priced[priced.length - 1];
    const marginPct = second.receiveCoin > 0
      ? ((top.receiveCoin - second.receiveCoin) / second.receiveCoin) * 100 : 0;
    const uTop = providerRowUncertainty(top, { coin, payCad, priceCad });
    const uSecond = providerRowUncertainty(second, { coin, payCad, priceCad });
    const uncertaintyPct = uTop.pct + uSecond.pct;
    const reasons = [...new Set([...uTop.reasons, ...uSecond.reasons])];
    const researchedAt = top.feesResearchedAt || top.researchedAt
      || (reasons.some((r) => /snapshot/.test(r)) ? PROVIDERS_RESEARCHED_AT : null);
    const estimateTag = `estimate only${researchedAt ? `; provider fees researched ${researchedAt}` : ''}${top.stale ? `, stale${top.ageDays != null ? ` (${top.ageDays} days old)` : ''}` : ''}`;
    const tail = `worst priced ${worst.provider} receives ${worst.receiveCoin} ${coin} (difference ${(top.receiveCoin - worst.receiveCoin).toFixed(8)} ${coin}). Unpublished-spread providers are unranked until quoted live.`;
    if (uTop.verified && uSecond.verified && marginPct > uncertaintyPct) {
      lines.push(`Comparison: best ${top.provider} receives ${top.receiveCoin} ${coin} (verified exact receive, margin ${marginPct.toFixed(2)}% over ${second.provider}); ${tail}`);
    } else if (uncertaintyPct > 0 && marginPct <= uncertaintyPct) {
      lines.push(`Comparison: estimate-only tie within uncertainty — no best can be claimed (${estimateTag}): ${top.provider} receives an estimated ${top.receiveCoin} ${coin} vs ${second.provider} ${second.receiveCoin} ${coin}, margin ${marginPct.toFixed(2)}% is inside the ±${uncertaintyPct.toFixed(2)}% uncertainty from ${reasons.join('; ')}. Get live quotes from both and compare exact coin received; ${tail}`);
    } else {
      lines.push(`Comparison: highest estimated receive is ${top.provider} at ${top.receiveCoin} ${coin} (${estimateTag}, not a verified best; margin ${marginPct.toFixed(2)}% over ${second.provider}${reasons.length ? `, uncertainty: ${reasons.join('; ')}` : ''}); ${tail}`);
    }
  }
  lines.push('Interac benchmark: compare a live Newton/Shakepay quote for this exact amount before buying; no stale benchmark figure is shown. Canadian credit cards often blocked/cash-advance coded; debit preferred, check issuer.');
  return lines.join('\n');
}
