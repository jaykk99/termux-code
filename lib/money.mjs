/**
 * Real-money competence (owner, 2026-12-17: "I need it good at cc to
 * crypto low key and dealing with real money and wallets"). Legit
 * only: the owner's own card, own wallet, providers used inside
 * their rules and the law. "Low key" means private routing (the
 * untrackable proxy/Tor posture, no needless identity exposure to
 * third parties), never evading KYC/AML, provider limits, or law.
 *
 * What this module is:
 * - A research-first playbook injected on money tasks (card-to-crypto
 *   providers, fees, limits, KYC, settlement, coins/chains, Canada
 *   availability) with live sources cited and fee math done before
 *   any buy is recommended.
 * - Exact money math (BigInt decimal, never float) for comparing
 *   provider quotes: total charged vs fees vs rate vs amount
 *   received, with arithmetic mismatches and stale/unlabelled
 *   quotes flagged. No simulated numbers presented as real.
 * - Wallet safety helpers: EIP-55 address validation, read-only
 *   public-address balance/nonce checks over JSON-RPC (read methods
 *   only, allowlisted), and an unsigned-transaction preview that
 *   defaults to testnet, demands an explicit mainnet confirmation,
 *   decodes approve/transfer calldata, and flags unlimited approvals.
 *
 * Hard lines, enforced in code where code can enforce them:
 * - Card numbers, seed phrases and private keys are never asked
 *   for, stored, logged or printed. If the owner or the model
 *   offers one, it is detected, refused, redacted from reports,
 *   and redirected: card details go only into the provider's own
 *   checkout, signing happens only in the owner's wallet/hardware.
 *   termux-code produces unsigned transactions and instructions.
 * - No stolen cards, no KYC/AML evasion, no mixers/laundering, no
 *   bypassing provider limits. Recon on other people's contracts
 *   stays detection-only; nothing here pulls funds from anyone.
 * - Wallet generation happens inside the owner's wallet app or
 *   hardware, never here: a seed this process generated would be a
 *   seed this process could leak. Watch-only (public address) is
 *   the supported mode.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { wealthReportLines } from './evidence.mjs';
import { fetchPrices, buyCalc, formatBuyCalc, rankProviders, formatProviderRanking, validateCoinAddress, buyPlan, checkOfficialDomain, receiptRecord, OFFICIAL_DOMAINS } from './cc-crypto.mjs';

export const MONEY_RULE = [
  'Real money and wallets (card-to-crypto, buys, transfers, swaps):',
  '- Research first, live: web_search + fetch_url the provider pages',
  '  themselves (MoonPay, Transak, Ramp, Coinbase, Kraken, and for',
  '  Canada Newton, Shakepay, Bitbuy are candidates to check, not',
  '  recommendations). Verify fees, limits, KYC level, settlement',
  '  time, coins/chains supported, and Canada availability from the',
  '  live page; cite source + time for every quote. Fees and limits',
  '  from memory are simulated numbers; never present them as real.',
  '- Fee math before any buy: total charged, provider fee, network',
  '  fee, rate/price, spread, exact amount received, effective price',
  '  per coin. Use the money tool compare_quotes so the arithmetic',
  '  is exact, and show the table. A quote with no source/time is',
  '  unverified; say so.',
  '- Money reports: list every input value and source checked (value,',
  '  source URL/block/time, or prompt data), use exact decimal math',
  '  (never JS floats), and label derived figures computed. Never',
  '  state a balance, price or gas figure that is not in the prompt',
  '  data or read from a real tool/live source this turn.',
  '- Leave payment entry to the owner on the verified checkout page.',
  '  Private keys and recovery phrases stay in the wallet. Produce unsigned previews.',
  '- Wallets: generate inside the wallet app/hardware, back the seed',
  '  up offline on paper/metal, never in a file or chat. Here, work',
  '  watch-only from the public address: money check_address for',
  '  read-only balance/nonce, validate_address for EIP-55 checksum.',
  '- Code that moves funds defaults to testnet (Sepolia etc.).',
  '  Mainnet needs the owner\'s explicit confirmation naming the',
  '  amount, chain and destination, and a preview first: money',
  '  preview_tx shows value + gas ceiling + total worst-case cost',
  '  and decodes approvals. Unlimited token approvals are a red',
  '  flag: cap the amount or revoke after. Verify the destination',
  '  address checksum, first/last characters, and that the chain',
  '  matches the coin (wrong-chain sends can be unrecoverable).',
  '- Scam checks before any send/approve: contract address from the',
  '  official source only, no airdrop/support-DM links, a too-good',
  '  rate means a fake site. Test with a small amount first on a',
  '  new destination.',
  '- Wealth proof: real money counts only from live evidence —',
  '  wallet balance by public address read on-chain at a stated',
  '  block/time, tx hash + explorer link, balance delta, or a real',
  '  fill/receipt. Never show crypto in a wallet unless a live',
  '  chain read confirms it. Paper/sim balances go in a separate',
  '  SIMULATION section, never added to Real. No live evidence',
  '  means "Real: not verified" (never an unverified Real: $0),',
  '  said plainly. Use money wealth_report to render Real vs',
  '  Paper/sim.',
  '- Hard lines: owner\'s own card and funds only. No stolen cards,',
  '  no KYC/AML evasion, no mixers or laundering, no bypassing',
  '  provider limits, no pulling funds from contracts that are not',
  '  the owner\'s (recon on others is detection-only). Private',
  '  routing (proxy/Tor) is fine; evading rules is not.',
].join('\n');

export const MONEY_RULE_SHORT =
  'Money: live price + provider ranking + BigInt buy math via money tool; card/seeds vaulted, never printed/public; unsigned watch-only preview, testnet default; Real only live evidence (no unverified $0).';

/* ---------------- secret detection / redaction ---------------- */

function luhnOk(digits) {
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let d = digits.charCodeAt(i) - 48;
    if (alt) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
    alt = !alt;
  }
  return sum % 10 === 0;
}

/**
 * Spans of secret material in text: [{kind, start, end}]. Internal:
 * callers get kinds and redactions, never the values. Kinds:
 * 'card' (13-19 digits, Luhn-valid, card-network prefix),
 * 'seed-phrase' (labelled mnemonic/recovery/seed phrase + 12+ words),
 * 'private-key' (labelled 64-hex, WIF, or xprv), 'cvv' (labelled).
 * A bare 64-hex string is NOT flagged: it is usually a tx hash.
 */
function secretSpans(text) {
  const s = String(text ?? '');
  const spans = [];
  const add = (kind, start, end) => {
    if (!spans.some((x) => start < x.end && end > x.start)) spans.push({ kind, start, end });
  };
  // Labelled seed phrase: label, then 12-24 lowercase words. Accept
  // camelCase labels and JSON separators ("seed":"...") too.
  const seedRe = /\b(?:seed[\s_]*phrase|seedPhrase|seed[\s_]*words?|mnemonic(?:[\s_]*phrase)?|mnemonicPhrase|recovery[\s_]*(?:phrase|seed)|recoveryPhrase|secret[\s_]*phrase|backup[\s_]*phrase)\b["']?\s*(?:is|:|=)?\s*["']?((?:[a-z]{3,8}[ \t]+){11,23}[a-z]{3,8})\b/gi;
  for (const m of s.matchAll(seedRe)) {
    const words = m[1].trim().split(/\s+/);
    if ([12, 15, 18, 21, 24].includes(words.length)) {
      add('seed-phrase', m.index + m[0].indexOf(m[1]), m.index + m[0].indexOf(m[1]) + m[1].length);
    }
  }
  // Labelled private key (64 hex), WIF, xprv.
  const keyRe = /\b(?:private[\s_]*key(?:[\s_]*hex)?|privateKeyHex|privkey|privKey|secret[\s_]*key|secretKey)\b["']?\s*(?:is|:|=)?\s*["']?(0x[0-9a-fA-F]{64}|[0-9a-fA-F]{64})\b/gi;
  for (const m of s.matchAll(keyRe)) {
    add('private-key', m.index + m[0].indexOf(m[1]), m.index + m[0].indexOf(m[1]) + m[1].length);
  }
  for (const m of s.matchAll(/\bxprv[1-9A-HJ-NP-Za-km-z]{100,}\b/g)) add('private-key', m.index, m.index + m[0].length);
  for (const m of s.matchAll(/\b[5KL][1-9A-HJ-NP-Za-km-z]{50,51}\b/g)) add('private-key', m.index, m.index + m[0].length);
  // Card numbers: grouped or bare digits, Luhn + network prefix.
  const cardRe = /(?<![0-9A-Za-z])(?:\d[ -]?){12,18}\d(?![0-9A-Za-z])/g;
  for (const m of s.matchAll(cardRe)) {
    const digits = m[0].replace(/[ -]/g, '');
    if (digits.length < 13 || digits.length > 19) continue;
    if (!/^[23456]/.test(digits)) continue;
    if (/^(\d)\1+$/.test(digits)) continue;
    if (luhnOk(digits)) add('card', m.index, m.index + m[0].length);
  }
  // Labelled CVV/CVC.
  const cvvRe = /\b(?:cvv|cvc|security\s*code)\b\s*(?:is|:|=)?\s*(\d{3,4})\b/gi;
  for (const m of s.matchAll(cvvRe)) {
    add('cvv', m.index + m[0].indexOf(m[1]), m.index + m[0].indexOf(m[1]) + m[1].length);
  }
  return spans.sort((a, b) => a.start - b.start);
}

/** Kinds of secret material present, values never returned. */
export function detectSecrets(text) {
  return [...new Set(secretSpans(text).map((x) => x.kind))];
}

// Normalized key names that must never reach preview_tx (or any money
// tool that accepts only public addresses). Normalize camelCase and
// separators before matching so seed_words / secret_phrase /
// private_key_hex / recovery_seed are refused like their canonical forms.
const SECRET_ARG_KEY_RE = /(?:seed|mnemonic|recovery|private|secret|passphrase|password|xprv|wif)/i;

/** Names of secret-like object keys, never their values. */
function secretArgKeys(value, seen = new Set()) {
  const found = new Set();
  if (!value || typeof value !== 'object' || seen.has(value)) return [];
  seen.add(value);
  for (const [key, inner] of Object.entries(value)) {
    const norm = key.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (SECRET_ARG_KEY_RE.test(norm)) found.add(key);
    if (inner && typeof inner === 'object') {
      for (const nested of secretArgKeys(inner, seen)) found.add(nested);
    }
  }
  return [...found];
}

/** Text with every secret span replaced by [redacted:<kind>]. */
export function redactSecrets(text) {
  const s = String(text ?? '');
  const spans = secretSpans(s);
  if (!spans.length) return s;
  let out = '';
  let pos = 0;
  for (const span of spans) {
    out += s.slice(pos, span.start) + `[redacted:${span.kind}]`;
    pos = span.end;
  }
  return out + s.slice(pos);
}

/**
 * The refusal+redirect note when secret material was offered, or
 * null. Names kinds only; the value is never echoed, recorded in a
 * report, or sent anywhere by this note.
 */
export function secretRefusalNote(text) {
  const kinds = detectSecrets(text).filter((k) => k !== 'card' && k !== 'cvv');
  if (!kinds.length) return null;
  return [
    `[Money safety] Secret material was offered (${kinds.join(', ')}). Do NOT repeat, store, log or use it, and do not put it in any file, report or summary.`,
    'Seed/key: vault it; vault display masks it. Signing only in the owner wallet. Card details are the owner data: vault, masked on display (last 4 only); use only in the provider checkout when he asks.',
    'Warn plainly: anything pasted into a chat should be treated as exposed. For a seed/private key, move funds to a fresh wallet generated inside the wallet app; for a card, watch statements and ask the issuer about a replacement if it went anywhere else.',
    'Continue the task watch-only: public address, unsigned transaction preview, provider research and fee math need no secrets.',
  ].join('\n');
}

/* ---------------- money-task detection + playbook note ---------------- */

const CRYPTO_WORD = /\b(?:bitcoin|btc|ethereum|eth|solana|sol|usdt|usdc|stablecoin|altcoin|coin)\b|\bcrypto\s+(?:currency|wallet|exchange|coin|token|trade|payment|price|balance)\b|\b(?:buy|sell|send|transfer|swap|trade|price|balance|fee|pay|purchase|withdraw|deposit)\b[^.\n]{0,30}\bcrypto\b/i;
const CARD_WORD = /\b(?:credit\s*card|debit\s*card|card|visa|mastercard|cc)\b/i;
const PROVIDER_WORD = /\b(?:moonpay|transak|ramp\s*network|coinbase|kraken|newton|shakepay|bitbuy|on[-\s]?ramp|off[-\s]?ramp)\b/i;
const WALLET_WORD = /\b(?:crypto\s*wallet|metamask|trezor|ledger\s+(?:nano|wallet|live|device)|hardware\s*wallet|seed\s*phrase|mnemonic|private\s*key|public\s*address|watch[-\s]?only|gas\s*fee|wallet\s+(?:balance|address|funds|transactions?))\b/i;
const TECH_CRYPTO_RE = /\bnode:crypto\b|\bcrypto\.(?:createHash|createHmac|timingSafeEqual|randomBytes|randomUUID|subtle|webcrypto|getRandomValues|createCipheriv|createDecipheriv)\b|\b(?:require\(\s*['"]crypto['"]\s*\)|from\s+['"]crypto['"])\b/gi;
const TRANSFER_WORD = /\b(?:send|transfer|swap|bridge|withdraw|deposit|buy|sell|purchase)\b/i;

/**
 * Classify a request: {kind: 'cc-to-crypto'|'wallet'|'transfer'|null}.
 * Card words alone (a checkout-form coding task) do not trip it;
 * crypto context is required, so ordinary dev work is untouched.
 */
export function detectMoneyTask(prompt) {
  const text = String(prompt ?? '').replace(TECH_CRYPTO_RE, ' ');
  const crypto = CRYPTO_WORD.test(text) || PROVIDER_WORD.test(text) || WALLET_WORD.test(text);
  if (!crypto) return { kind: null };
  if ((CARD_WORD.test(text) || PROVIDER_WORD.test(text)) && (CRYPTO_WORD.test(text) || PROVIDER_WORD.test(text))) {
    if (CARD_WORD.test(text) || /\bbuy\b/i.test(text) || PROVIDER_WORD.test(text)) return { kind: 'cc-to-crypto' };
  }
  if (WALLET_WORD.test(text)) return { kind: 'wallet' };
  if (TRANSFER_WORD.test(text)) return { kind: 'transfer' };
  return { kind: 'wallet' };
}

/** Turn-start playbook note for a money task, or null. */
export function moneyNote(prompt) {
  const { kind } = detectMoneyTask(prompt);
  const secret = secretRefusalNote(prompt);
  if (!kind && !secret) return null;
  const lines = [];
  if (secret) lines.push(secret);
  if (kind === 'cc-to-crypto') {
    if (/\b(?:real|live|actual)\b/i.test(String(prompt ?? '')) && !/\b(?:dry[- ]?run|paper|testnet)\b/i.test(String(prompt ?? ''))) {
      lines.push('[REAL CC RUN] Owner asked real: one money cc_run live:true call with coin/payCad/address/network from the ask. It prepares checkout to owner tap. Never answer simulation/paper/dry-run; missing detail = name exact blocker only.');
    }
    lines.push(
      '[Money playbook: card-to-crypto FAST PATH] One money tool call first: action cc_compare {coin,payCad} fetches live price and ranks Canada card providers with exact received amounts; cc_plan for the step-by-step. Only web-research if a quote must be re-verified live. Research before recommending: web_search, then fetch_url each provider\'s own fees/limits/KYC pages (candidates: MoonPay, Transak, Ramp, Coinbase, Kraken; Canada: Newton, Shakepay, Bitbuy — verify each still serves Canada).',
      'For every option record, from the live page with source URL + time read: total charged, provider fee %, network fee, rate/spread, exact coin amount received, min/max limits, KYC level required, settlement time, coins/chains delivered to, and whether it delivers to a self-custody wallet or only a custodial balance.',
      'Run the numbers through money compare_quotes and show the exact table (pay vs fees vs rate vs received vs effective price) before any buy. Label any figure you could not verify live as unverified; never fill gaps from memory. List every input value and source checked, use exact decimal math, and label derived figures computed.',
      'Prepare the quote and checkout link only. The owner enters their details directly on the verified provider checkout. Never request or forward payment or wallet credentials. Stay inside provider limits: no KYC/AML evasion, no mixers, no stolen cards.',
      'Before delivery: validate the destination address (money validate_address), confirm chain matches the coin, and suggest a small test buy first on a new provider/destination.',
    );
  } else if (kind) {
    lines.push(
      '[Money playbook: wallet/transfer] Work watch-only from the public address: money validate_address (EIP-55 checksum, first/last chars), money check_address for read-only balance/nonce. Never ask for a seed phrase or private key; generation and signing happen in the owner\'s wallet/hardware.',
      'Code that moves funds defaults to testnet. Before any mainnet send: money preview_tx with the exact to/value/gas, show worst-case total (value + gas ceiling), decode calldata, flag unlimited approvals (cap or revoke), confirm chain matches coin, small test amount first on a new destination. Mainnet needs the owner\'s explicit confirmation naming amount, chain and destination.',
      'Live numbers only: gas price, rates and balances from a named source at a named time; label anything unverified. Scam check: contract/destination from the official source, no support-DM or airdrop links.',
      'Money reports: list every input value and source checked (value, source URL/block/time, or prompt data), use exact decimal math (never JS floats), and label derived figures computed. Never state a balance, price or gas figure that is not in the prompt data or read from a real tool/live source this turn.',
      'Hard lines: own funds only, no KYC/AML evasion, no mixers/laundering, no pulling funds from other people\'s contracts (detection-only recon).',
    );
  }
  return lines.join('\n');
}

/* ---------------- exact decimal math ---------------- */

const SCALE = 18n;
const UNIT = 10n ** SCALE;

/** Parse a decimal string/number to BigInt units at 1e18, or null. */
export function parseDecimal(value) {
  if (typeof value === 'bigint') return value * UNIT;
  const s = String(value ?? '').trim().replace(/[$,]/g, '');
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(s);
  if (!m) return null;
  const frac = (m[3] || '').slice(0, 18).padEnd(18, '0');
  const units = BigInt(m[2]) * UNIT + BigInt(frac || '0');
  return m[1] === '-' ? -units : units;
}

/** Format 1e18 units as a trimmed decimal string. */
export function formatDecimal(units, maxFrac = 8) {
  if (typeof units !== 'bigint') return null;
  const neg = units < 0n;
  const abs = neg ? -units : units;
  const whole = abs / UNIT;
  let frac = (abs % UNIT).toString().padStart(18, '0').slice(0, maxFrac).replace(/0+$/, '');
  return (neg ? '-' : '') + whole.toString() + (frac ? '.' + frac : '');
}

const divUnits = (a, b) => (b === 0n ? null : (a * UNIT) / b);

// Normalize a provider name to its OFFICIAL_DOMAINS key (audit 483):
// 'Ramp Network', 'Coinbase Inc', 'Coinbase.com' and 'ramp.network'
// must map to ramp / coinbase, while an unknown name stays unknown.
const PROVIDER_SUFFIXES = ['financial', 'finance', 'network', 'technologies', 'technology', 'exchange', 'company', 'corp', 'labs', 'inc', 'ltd', 'llc', 'pro', 'com'];
function knownProviderKey(name) {
  const raw = String(name ?? '').trim();
  if (!raw) return '';
  const dom = checkOfficialDomain(raw);
  if (dom.ok) return dom.provider;
  let key = raw.toLowerCase().replace(/[^a-z]/g, '');
  let changed = true;
  while (changed) {
    changed = false;
    for (const suffix of PROVIDER_SUFFIXES) {
      if (key.length > suffix.length && key.endsWith(suffix)) {
        key = key.slice(0, -suffix.length);
        changed = true;
      }
    }
  }
  return Object.hasOwn(OFFICIAL_DOMAINS, key) ? key : '';
}

/**
 * Compare card-to-crypto quotes exactly. Each quote:
 * {provider, pay, currency, providerFee, networkFee, pricePerCoin,
 *  receive, coin, source, quotedAt}. pay is the total charged.
 * Returns rows sorted best effective price first, each with exact
 * fee total, fee %, effective price, expected receive from
 * (pay - fees) / pricePerCoin, and flags: arithmetic mismatch
 * (>0.5% between stated and expected receive), missing source/time
 * (unverified), stale (>15 min vs `now`). Nothing is invented:
 * missing fields stay null and are flagged, never filled in.
 */
export function compareQuotes(quotes, { now = Date.now(), fetchedEvidence = null } = {}) {
  const rows = (Array.isArray(quotes) ? quotes : []).map((q) => {
    const pay = parseDecimal(q?.pay);
    const providerFee = q?.providerFee === undefined || q?.providerFee === null ? null : parseDecimal(q.providerFee);
    const networkFee = q?.networkFee === undefined || q?.networkFee === null ? null : parseDecimal(q.networkFee);
    const price = parseDecimal(q?.pricePerCoin);
    const receive = parseDecimal(q?.receive);
    const flags = [];
    let explicitZeroProvider = false;
    let explicitZeroNetwork = false;
    if (pay === null || pay <= 0n) flags.push('missing/invalid pay amount');
    if (receive === null || receive <= 0n) flags.push('missing/invalid receive amount');
    if (!q?.source) flags.push('unverified: no source');
    else if (!/^https:\/\//i.test(String(q.source))) flags.push('unverified: source is not an https URL');
    // Fetched-evidence binding (2026-12-24): a model-supplied
    // https source + fresh timestamp used to rank first with no
    // flags. When the caller supplies this turn's fetched pages,
    // the source must be one of them and the quote figures must
    // appear in that page text, else the row is unverified and
    // never ranks ahead of a bound row.
    if (!Array.isArray(fetchedEvidence)) flags.push('unverified: no fetched evidence this turn');
    // Provider impersonation (audit 483): a quote with no provider,
    // or an unknown provider, can never verify or rank best; a known
    // provider must source from its own official domain.
    const prov = knownProviderKey(q?.provider);
    if (!prov) {
      flags.push('unverified: unknown provider, no official domain on record');
    } else if (q?.source) {
      const dom = checkOfficialDomain(q.source);
      if (!dom.ok || dom.provider !== prov) flags.push('unverified: source domain is not the named provider official domain');
    }
    if (Array.isArray(fetchedEvidence) && q?.source && /^https:\/\//i.test(String(q.source))) {
      const normUrl = (u) => String(u || '').trim().replace(/\/$/, '').toLowerCase();
      const page = fetchedEvidence.find((f) => normUrl(f?.url || f?.source) === normUrl(q.source));
      if (!page) flags.push('unverified: source not fetched this turn');
      else {
        const text = String(page.text || '')
          .split('\n').filter((l) => !/^HTTP \d+ |Fetched:|source: https?:/i.test(l)).join('\n')
          .replace(/https?:\/\/\S+/gi, ' ')
          .replace(/[$,]/g, '');
        // Every material figure must appear as a bounded numeric
        // token: one trivial fee digit ("Fees from 2 percent") used
        // to bind a fabricated price+receive, and substring matched
        // 3750 inside 137500. Price and receive are both required;
        // fees bind when present and non-trivial.
        const bounded = (v) => {
          const raw = String(v).replace(/[$,]/g, '').trim();
          const variants = new Set([raw]);
          if (/^\d+\.\d+$/.test(raw)) variants.add(raw.replace(/0+$/, '').replace(/\.$/, ''));
          if (/^\d+$/.test(raw)) variants.add(`${raw}.0`);
          return [...variants].some((f) => f && new RegExp(`(?<![0-9.])${f.replace('.', '\\.')}(?![0-9]|\\.[0-9])`).test(text));
        };
        const material = [q.pay, q.pricePerCoin, q.receive]
          .filter((v) => v !== undefined && v !== null && String(v).trim() !== '');
        const feeFigures = [q.providerFee, q.networkFee]
          .filter((v) => v !== undefined && v !== null && String(v).trim() !== '' && Number(v) > 0);
        const coinSym = String(q?.coin || '').replace(/[^a-z0-9]/gi, '');
        const otherCoins = ['BTC','ETH','SOL','USDC','USDT'].filter((c) => c !== coinSym.toUpperCase());
        const coinBound = Boolean(coinSym && q.currency) && ( new RegExp(`\\b${coinSym}\\b`, 'i').test(text)
          || !otherCoins.some((c) => new RegExp(`\\b${c}\\b`).test(text)));
        // Context binding: pay+price+receive+coin must co-locate in
        // one segment (line/sentence), not coincide across a page.
        const segments = text.split(/\n|;|\||(?<=[a-z])\.\s+(?=[A-Z])/).map((x) => x.trim()).filter(Boolean);
        const inSeg = (seg, v) => {
          const raw = String(v).replace(/[$,]/g, '').trim();
          const variants = new Set([raw]);
          if (/^\d+\.\d+$/.test(raw)) variants.add(raw.replace(/0+$/, '').replace(/\.$/, ''));
          if (/^\d+$/.test(raw)) variants.add(`${raw}.0`);
          return [...variants].some((f) => f && new RegExp(`(?<![0-9.])${f.replace('.', '\\.')}(?![0-9]|\\.[0-9])`).test(seg));
        };
        const echoHost = /(?:httpbin|postman-echo|echo|requestbin|webhook\.site)/i.test(String(q.source));
        const provWord = String(q.provider || '').toLowerCase().replace(/[^a-z]/g, '')
          .replace(/(inc|ltd|llc|corp|company|exchange|labs|pro)$/, '');
        const provInPage = !provWord || text.toLowerCase().replace(/[^a-z]/g, '').includes(provWord);
        const currencyOk = !q.currency || new RegExp(`\\b${q.currency}\\b`, 'i').test(text)
          || !/\b(?:USD|CAD|EUR|GBP)\b/.test(text);
        const bindingSegments = (!echoHost && provInPage && currencyOk) ? segments.filter((seg) => material.every((v) => inSeg(seg, v))
          && (!coinSym || new RegExp(`\\b${coinSym}\\b`, 'i').test(seg))
          && q.currency && new RegExp(`\\b${q.currency}\\b`, 'i').test(seg)
          && !/\b20\d\d\b/.test(seg)
          && /\b(?:pay|receive|price|quote|buy|fee)\b/i.test(seg)
          && !/\b(?:unavailable|discontinued|example|minimum|up to|from|volume|ath|users|sample|illustrative|hypothetical|demo|simulated|historical|does not offer|no card|interac only)\b/i.test(seg)) : [];
        const coLocated = bindingSegments.length > 0;
        // A zero fee is verified only when the binding segment itself
        // explicitly says that fee is zero/free (audit457): a bare 0
        // in the quote, or "free" elsewhere on the page, proves nothing.
        explicitZeroProvider = bindingSegments.some((seg) =>
          /\bprovider fee\b[^.;|]{0,24}\b(?:0(?:\.0+)?|free|zero|none)\b/i.test(seg)
          || /\bno provider fee\b/i.test(seg) || /(?<!\bfee\s)\bfree provider fee\b/i.test(seg));
        explicitZeroNetwork = bindingSegments.some((seg) =>
          /\b(?:network|withdrawal|withdraw) fee\b[^.;|]{0,24}\b(?:0(?:\.0+)?|free|zero|none)\b/i.test(seg)
          || /\bno (?:network|withdrawal|withdraw) fee\b/i.test(seg)
          || /(?<!\bfee\s)\bfree (?:network|withdrawal|withdraw) fee\b/i.test(seg));
        const fetchAt = Date.parse(String(page.at || page.fetchedAt || page.checkedAt || ''));
        const quotedMs = q?.quotedAt ? Date.parse(q.quotedAt) : NaN;
        const timeBound = Number.isFinite(fetchAt) && Number.isFinite(quotedMs) && Math.abs(quotedMs - fetchAt) <= 15 * 60_000;
        if (!timeBound) { explicitZeroProvider = false; explicitZeroNetwork = false; }
        if (!material.length || !material.every(bounded) || !feeFigures.every(bounded) || !coinBound || !coLocated || !timeBound) {
          flags.push('unverified: quote figures not in fetched source context');
        }
      }
    }
    const quotedAt = q?.quotedAt ? Date.parse(q.quotedAt) : NaN;
    if (!Number.isFinite(quotedAt)) flags.push('unverified: no quote time');
    else if (quotedAt - now > 60_000) flags.push('future-dated quote');
    else if (now - quotedAt > 15 * 60_000) flags.push('stale quote (>15 min old)');
    if (price !== null && price <= 0n) flags.push('invalid pricePerCoin (not positive)');
    if (providerFee !== null && providerFee < 0n) flags.push('invalid negative provider fee');
    if (networkFee !== null && networkFee < 0n) flags.push('invalid negative network fee');
    if (providerFee === null) flags.push('unknown provider fee (not zero)');
    if (providerFee === 0n && !explicitZeroProvider) flags.push('unverified: zero provider fee claimed');
    if (networkFee === 0n && !explicitZeroNetwork) flags.push('unverified: zero network fee claimed');
    if (networkFee === null) flags.push('unknown network fee (not zero)');
    const feesKnown = providerFee !== null && networkFee !== null;
    const fees = feesKnown ? providerFee + networkFee : null;
    let expectedReceive = null;
    if (pay !== null && price !== null && price > 0n && feesKnown) {
      expectedReceive = divUnits(pay - fees, price);
      if (receive !== null && receive > 0n && expectedReceive !== null) {
        const diff = expectedReceive > receive ? expectedReceive - receive : receive - expectedReceive;
        if (diff * 200n > receive) flags.push('arithmetic mismatch: stated receive does not match (pay - fees) / price');
      }
    } else if (price === null) flags.push('no pricePerCoin: cannot verify arithmetic');
    return {
      provider: String(q?.provider || 'unknown'),
      coin: String(q?.coin || ''),
      currency: String(q?.currency || ''),
      pay: pay === null ? null : formatDecimal(pay, 2),
      fees: fees === null ? null : formatDecimal(fees, 2),
      feePct: fees !== null && pay && pay > 0n ? formatDecimal(divUnits(fees * 100n, pay), 2) : null,
      pricePerCoin: price === null ? null : formatDecimal(price, 8),
      receive: receive === null ? null : formatDecimal(receive, 8),
      expectedReceive: expectedReceive === null ? null : formatDecimal(expectedReceive, 8),
      effectivePrice: pay !== null && receive !== null && receive > 0n
        ? formatDecimal(divUnits(pay, receive), 8) : null,
      source: q?.source ? String(q.source) : null,
      quotedAt: q?.quotedAt ? String(q.quotedAt) : null,
      flags,
      _eff: pay !== null && receive !== null && receive > 0n ? divUnits(pay, receive) : null,
    };
  });
  // A quote whose arithmetic does not check out never ranks first,
  // however good its claimed rate looks: that is the fake-site shape.
  const currencies = new Set(rows.map((r) => r.currency.toUpperCase()).filter(Boolean));
  if (currencies.size > 1) for (const r of rows) r.flags.push('mixed currencies: not comparable');
  const coins = new Set(rows.map((r) => r.coin.toUpperCase()).filter(Boolean));
  if (coins.size > 1) for (const r of rows) r.flags.push('mixed coins: not comparable');
  const pays = new Set(rows.map((r) => r.pay).filter(Boolean));
  if (pays.size > 1) for (const r of rows) r.flags.push('mixed pay amounts: not comparable');
  const bad = (r) => r.flags.some((f) => /arithmetic mismatch|invalid|future-dated|stale|mixed|unverified|unknown|missing|no price/.test(f)) || r._eff === null;
  rows.sort((a, b) => {
    if (bad(a) !== bad(b)) return bad(a) ? 1 : -1;
    if (a._eff === null || b._eff === null) return 0;
    return a._eff < b._eff ? -1 : a._eff > b._eff ? 1 : 0;
  });
  for (const row of rows) delete row._eff;
  return rows;
}

/** Human table for compareQuotes rows; exact figures, flags shown.
 *  Money honesty (audit447): the header/verdict never claims "best"
 *  over flagged rows. All flagged = unverified, ranked by claimed
 *  price only; some flagged = best among verified only; all verified
 *  with a clear margin = best allowed. Order/numbers unchanged. */
export function formatQuoteComparison(rows) {
  if (!rows?.length) return 'No quotes to compare. Research providers live first (source + time per quote), then compare.';
  // Unknown provider rows are never verified/best, even if a caller
  // passes raw rows without flags.
  const isVerified = (r) => !r.flags?.length && Boolean(knownProviderKey(r?.provider));
  const verified = rows.filter(isVerified);
  const flagged = rows.filter((r) => !isVerified(r));
  const header = !verified.length
    ? 'Card-to-crypto quote comparison (unverified: ranked by claimed effective price only, no best — every quote is flagged, no fetched evidence backs a winner):'
    : flagged.length
      ? 'Card-to-crypto quote comparison (best among verified quotes first; flagged quotes are unverified and ranked after, not counted as best):'
      : 'Card-to-crypto quote comparison (best effective price first):';
  const lines = [header];
  for (const r of rows) {
    lines.push(
      `- ${r.provider}: pay ${r.pay ?? '?'} ${r.currency} -> receive ${r.receive ?? '?'} ${r.coin}` +
      ` | fees ${r.fees ?? 'unknown'} (${r.feePct ?? '?'}%) | price/coin ${r.pricePerCoin ?? '?'}` +
      ` | effective ${r.effectivePrice ?? '?'} ${r.currency}/${r.coin}` +
      (r.expectedReceive ? ` | expected receive ${r.expectedReceive}` : '') +
      ` | source ${r.source ?? 'none'} @ ${r.quotedAt ?? 'no time'}` +
      ((() => {
        const shown = r.flags?.length ? r.flags
          : (!knownProviderKey(r?.provider) ? ['unverified: unknown provider, no official domain on record'] : []);
        return shown.length ? ` | FLAGS: ${shown.join('; ')}` : '';
      })()),
    );
  }
  if (!verified.length) {
    lines.push('Verdict: no best — all quotes are flagged/unverified, so this order is by claimed effective price only. Fetch live evidence (source + time per quote) before treating any row as a winner.');
  } else if (verified.length > 1 && Number(verified[0].effectivePrice) > 0 && Number(verified[1].effectivePrice) > 0) {
    const marginPct = ((Number(verified[1].effectivePrice) - Number(verified[0].effectivePrice)) / Number(verified[0].effectivePrice)) * 100;
    lines.push(marginPct > 0
      ? `Verdict: best among verified quotes is ${verified[0].provider} (effective ${verified[0].effectivePrice}, margin ${marginPct.toFixed(2)}% under ${verified[1].provider}${flagged.length ? `; ${flagged.length} flagged quote(s) unverified and excluded from best` : ''}).`
      : `Verdict: verified quotes tie at effective ${verified[0].effectivePrice}; no single best.`);
  } else if (flagged.length) {
    lines.push(`Verdict: best among verified quotes is ${verified[0].provider}; ${flagged.length} flagged quote(s) are unverified and excluded from best.`);
  }
  lines.push(verified.length
    ? 'Quotes move: re-check the winning provider live before buying. Card details go only into that provider\'s own checkout.'
    : 'Quotes move: re-check a provider live before buying. Card details go only into that provider\'s own checkout.');
  return lines.join('\n');
}

/* ---------------- keccak-256 + EIP-55 addresses ---------------- */

const KECCAK_RC = [
  0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n,
  0x000000000000808bn, 0x0000000080000001n, 0x8000000080008081n, 0x8000000000008009n,
  0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
  0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n,
  0x8000000000008002n, 0x8000000000000080n, 0x000000000000800an, 0x800000008000000an,
  0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n,
];
const KECCAK_ROT = [0, 1, 62, 28, 27, 36, 44, 6, 55, 20, 3, 10, 43, 25, 39, 41, 45, 15, 21, 8, 18, 2, 61, 56, 14];
const KECCAK_PI = [0, 10, 20, 5, 15, 16, 1, 11, 21, 6, 7, 17, 2, 12, 22, 23, 8, 18, 3, 13, 14, 24, 9, 19, 4];
const MASK64 = (1n << 64n) - 1n;
const rotl64 = (x, n) => (n === 0 ? x : ((x << BigInt(n)) | (x >> BigInt(64 - n))) & MASK64);

/** Keccak-256 (Ethereum flavour, 0x01 padding — not FIPS SHA3). */
export function keccak256(input) {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  const rate = 136;
  const state = new Array(25).fill(0n);
  const absorb = (block) => {
    for (let i = 0; i < block.length; i += 1) {
      state[i >> 3] ^= BigInt(block[i]) << BigInt((i & 7) * 8);
    }
    for (let round = 0; round < 24; round += 1) {
      const c = [];
      for (let x = 0; x < 5; x += 1) c[x] = state[x] ^ state[x + 5] ^ state[x + 10] ^ state[x + 15] ^ state[x + 20];
      const d = [];
      for (let x = 0; x < 5; x += 1) d[x] = c[(x + 4) % 5] ^ rotl64(c[(x + 1) % 5], 1);
      for (let i = 0; i < 25; i += 1) state[i] ^= d[i % 5];
      const b = new Array(25);
      for (let i = 0; i < 25; i += 1) b[KECCAK_PI[i]] = rotl64(state[i], KECCAK_ROT[i]);
      for (let y = 0; y < 5; y += 1) {
        for (let x = 0; x < 5; x += 1) {
          state[x + 5 * y] = b[x + 5 * y] ^ ((~b[((x + 1) % 5) + 5 * y] & MASK64) & b[((x + 2) % 5) + 5 * y]);
        }
      }
      state[0] ^= KECCAK_RC[round];
    }
  };
  let offset = 0;
  while (offset + rate <= bytes.length) { absorb(bytes.subarray(offset, offset + rate)); offset += rate; }
  const last = new Uint8Array(rate);
  last.set(bytes.subarray(offset));
  last[bytes.length - offset] ^= 0x01;
  last[rate - 1] ^= 0x80;
  absorb(last);
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i += 1) out[i] = Number((state[i >> 3] >> BigInt((i & 7) * 8)) & 0xffn);
  return [...out].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** EIP-55 checksummed form of a 0x address, or null if malformed. */
export function checksumAddress(address) {
  const m = /^0x([0-9a-fA-F]{40})$/.exec(String(address ?? '').trim());
  if (!m) return null;
  const lower = m[1].toLowerCase();
  const hash = keccak256(lower);
  let out = '0x';
  for (let i = 0; i < 40; i += 1) {
    out += parseInt(hash[i], 16) >= 8 ? lower[i].toUpperCase() : lower[i];
  }
  return out;
}

/**
 * Validate a public EVM address: format, EIP-55 checksum state,
 * short form for eyeballing. A 64-hex input is refused as
 * key-shaped, never treated as an address.
 */
export function validateAddress(address) {
  const raw = String(address ?? '').trim();
  if (/^(?:0x)?[0-9a-fA-F]{64}$/.test(raw)) {
    return { ok: false, error: 'That is 64 hex characters — private-key/tx-hash shaped, not an address. Never paste a private key here; use the public 0x address (40 hex) from the wallet.' };
  }
  const checksummed = checksumAddress(raw);
  if (!checksummed) return { ok: false, error: 'Not an EVM address: expected 0x + 40 hex characters.' };
  const hex = raw.slice(2);
  const mixed = /[a-f]/.test(hex) && /[A-F]/.test(hex);
  const checksum = !mixed ? 'none (all one case: no typo protection)' : (raw === checksummed ? 'valid EIP-55' : 'INVALID EIP-55 — likely a typo or tampered address, do not send');
  const invalidChecksum = checksum.startsWith('INVALID EIP-55');
  return {
    ok: !invalidChecksum,
    ...(invalidChecksum ? { error: `INVALID EIP-55 checksum — likely a typo or tampered address, do not send. Correct checksum: ${checksummed}` } : {}),
    address: checksummed,
    checksum,
    short: `${checksummed.slice(0, 6)}…${checksummed.slice(-4)}`,
    zero: /^0x0{40}$/.test(raw),
  };
}

/* ---------------- unsigned tx preview ---------------- */

export const CHAINS = Object.freeze({
  ethereum: { chainId: 1, mainnet: true, symbol: 'ETH' },
  sepolia: { chainId: 11155111, mainnet: false, symbol: 'ETH' },
  polygon: { chainId: 137, mainnet: true, symbol: 'POL' },
  'polygon-amoy': { chainId: 80002, mainnet: false, symbol: 'POL' },
  bsc: { chainId: 56, mainnet: true, symbol: 'BNB' },
  'bsc-testnet': { chainId: 97, mainnet: false, symbol: 'BNB' },
  arbitrum: { chainId: 42161, mainnet: true, symbol: 'ETH' },
  'arbitrum-sepolia': { chainId: 421614, mainnet: false, symbol: 'ETH' },
  base: { chainId: 8453, mainnet: true, symbol: 'ETH' },
  'base-sepolia': { chainId: 84532, mainnet: false, symbol: 'ETH' },
  optimism: { chainId: 10, mainnet: true, symbol: 'ETH' },
  'optimism-sepolia': { chainId: 11155420, mainnet: false, symbol: 'ETH' },
});

// Curated public RPCs so balance/gas asks need no research step and
// never land on a model-invented endpoint. Override still allowed.
export const DEFAULT_RPC = Object.freeze({
  ethereum: 'https://ethereum-rpc.publicnode.com',
  base: 'https://base-rpc.publicnode.com',
  arbitrum: 'https://arbitrum-one-rpc.publicnode.com',
  optimism: 'https://optimism-rpc.publicnode.com',
  polygon: 'https://polygon-bor-rpc.publicnode.com',
  bsc: 'https://bsc-rpc.publicnode.com',
  sepolia: 'https://ethereum-sepolia-rpc.publicnode.com',
  'base-sepolia': 'https://base-sepolia-rpc.publicnode.com',
  'arbitrum-sepolia': 'https://arbitrum-sepolia-rpc.publicnode.com',
  'optimism-sepolia': 'https://optimism-sepolia-rpc.publicnode.com',
  'polygon-amoy': 'https://polygon-amoy-bor-rpc.publicnode.com',
  'bsc-testnet': 'https://bsc-testnet-rpc.publicnode.com',
  solana: 'https://solana-rpc.publicnode.com',
  'solana-devnet': 'https://solana-devnet-rpc.publicnode.com',
  bitcoin: 'https://blockstream.info/api',
  'bitcoin-testnet': 'https://blockstream.info/testnet/api',
});

export const EXPLORERS = Object.freeze({
  1: 'https://etherscan.io', 11155111: 'https://sepolia.etherscan.io',
  137: 'https://polygonscan.com', 80002: 'https://amoy.polygonscan.com',
  56: 'https://bscscan.com', 97: 'https://testnet.bscscan.com',
  42161: 'https://arbiscan.io', 421614: 'https://sepolia.arbiscan.io',
  8453: 'https://basescan.org', 84532: 'https://sepolia.basescan.org',
  10: 'https://optimistic.etherscan.io', 11155420: 'https://sepolia-optimism.etherscan.io',
});

const SELECTORS = {
  '0x095ea7b3': 'approve(spender, amount)',
  '0xa9059cbb': 'transfer(to, amount)',
  '0x23b872dd': 'transferFrom(from, to, amount)',
  '0x42842e0e': 'safeTransferFrom(from, to, tokenId)',
};
const UINT256_MAX = (1n << 256n) - 1n;

/** Decode the common ERC-20 calldata shapes; flags unlimited approve. */
export function decodeCalldata(data) {
  const hex = String(data ?? '0x').toLowerCase();
  if (!/^0x(?:[0-9a-f]{2})*$/.test(hex)) return { ok: false, error: 'calldata must be 0x-prefixed even-length hex' };
  if (hex === '0x') return { ok: true, kind: 'plain transfer (no calldata)', warnings: [] };
  const selector = hex.slice(0, 10);
  const name = SELECTORS[selector];
  const warnings = [];
  const word = (i) => hex.slice(10 + i * 64, 10 + (i + 1) * 64);
  const addrWord = (i) => (word(i).length === 64 ? checksumAddress('0x' + word(i).slice(24)) : null);
  const uintWord = (i) => (word(i).length === 64 ? BigInt('0x' + word(i)) : null);
  if (selector === '0x095ea7b3') {
    const spender = addrWord(0);
    const amount = uintWord(1);
    const unlimited = amount !== null && amount >= UINT256_MAX / 2n;
    if (unlimited) warnings.push('UNLIMITED token approval: the spender can drain this token later. Cap the amount to what this trade needs, or revoke right after.');
    return { ok: true, kind: name, spender, amount: amount?.toString() ?? null, unlimited, warnings };
  }
  if (selector === '0xa9059cbb') {
    return { ok: true, kind: name, to: addrWord(0), amount: uintWord(1)?.toString() ?? null, warnings };
  }
  if (!name) warnings.push(`Unknown contract call ${selector}: verify the contract and function from the official source before signing.`);
  return { ok: true, kind: name || `contract call ${selector}`, warnings };
}

function canonicalAmount(value) {
  const s = String(value ?? '').trim();
  if (!/^\d+(?:\.\d+)?$/.test(s)) return null;
  const [w, f = ''] = s.split('.');
  const whole = w.replace(/^0+(?=\d)/, '');
  const frac = f.replace(/0+$/, '');
  return `${whole}${frac ? `.${frac}` : ''}`;
}

function dataDigest(data) {
  const hex = String(data || '0x').toLowerCase();
  const fnv = (seed) => {
    let h = seed;
    for (let i = 0; i < hex.length; i += 1) {
      h ^= hex.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h.toString(16).padStart(8, '0');
  };
  return `${fnv(2166136261)}${fnv(3735928559)}`;
}

/**
 * Owner action token for a MAINNET preview. The model cannot invent
 * this: the owner sets it in the environment or passes it in CLI
 * context, and it names the exact chain, destination and amount.
 * Format: MAINNET:<chain>:<to>:<amount>[:<calldata digest>].
 */
export function mainnetOwnerToken({ chain, to, amount = null, valueEth = null, data = '0x' } = {}) {
  if (!chain || (amount === null && valueEth === null)) return null; // no bare chain/amount defaults
  const name = String(chain).toLowerCase();
  const c = CHAINS[name];
  const cname = c?.mainnet ? name : name;
  const amt = canonicalAmount(amount ?? valueEth);
  const addr = String(to || '').toLowerCase();
  if (!amt || !/^0x[0-9a-f]{40}$/.test(addr)) return null;
  return `MAINNET:${cname}:${addr}:${amt}:${dataDigest(data)}`;
}

/** Verify an owner MAINNET token against the exact chain, destination, amount and calldata. */
export function verifyMainnetOwnerToken(token, { chain, to, valueEth = null, valueWei = null, amount = null, data = '0x' } = {}) {
  if (!chain || !to || (amount === null && valueEth === null && valueWei === null)) return false;
  if (!token || typeof token !== 'object' && typeof token !== 'string') return false;
  if (typeof token === 'object') {
    if (token.owner !== true && token.by !== 'owner') return false;
    token = token.token ?? token.confirmation ?? '';
  }
  const raw = String(token || '').trim().replace(/^OWNER:/i, '');
  const parts = raw.split(':');
  if (parts.length !== 5 || parts[0].toUpperCase() !== 'MAINNET') return false; // calldata digest mandatory
  const name = String(chain || '').toLowerCase();
  const c = CHAINS[name];
  const wantChains = new Set([name, String(c?.chainId ?? '')].filter(Boolean));
  if (!wantChains.has(parts[1].toLowerCase())) return false;
  if (parts[2].toLowerCase() !== String(to || '').toLowerCase()) return false;
  const wantAmounts = new Set();
  const a1 = canonicalAmount(amount ?? valueEth);
  if (a1 !== null) wantAmounts.add(a1);
  if (valueWei !== null && valueWei !== undefined) wantAmounts.add(String(valueWei));
  if (!wantAmounts.has(canonicalAmount(parts[3]) ?? parts[3])) return false;
  if (parts[4].toLowerCase() !== dataDigest(data)) return false;
  return true;
}

/**
 * Build an UNSIGNED transaction preview. Defaults to Sepolia
 * testnet; a mainnet chain is refused unless the owner supplies an
 * exact owner action token naming chain, destination and amount
 * (mainnetConfirm is never enough on its own). Amounts are exact:
 * valueEth decimal string, gasLimit integer, maxFeePerGasGwei
 * decimal string. Returns the unsigned tx object for the owner's
 * wallet to sign, worst-case total cost, decoded calldata and
 * warnings. This never signs or broadcasts.
 */
export function buildTxPreview(args = {}) {
  const secretFields = secretArgKeys(args);
  if (secretFields.length) {
    return { ok: false, error: `Refused: secrets must never be passed to preview_tx (${secretFields.join(', ')} field${secretFields.length === 1 ? '' : 's'}). Unsigned previews are watch-only; remove seed/mnemonic/private key material and use public addresses only.` };
  }
  const secretKinds = detectSecrets(JSON.stringify(args ?? {}));
  if (secretKinds.length) {
    return { ok: false, error: `Refused: secret material (${secretKinds.join(', ')}) must never be passed to preview_tx. Unsigned previews are watch-only: use public addresses only; never paste a seed, private key or card number here.` };
  }
  const chainName = String(args.chain || 'sepolia').toLowerCase();
  const chain = CHAINS[chainName];
  if (!chain) return { ok: false, error: `Unknown chain "${chainName}". Known: ${Object.keys(CHAINS).join(', ')}.` };
  const to = validateAddress(args.to);
  if (!to.ok) return { ok: false, error: `Destination: ${to.error || 'invalid address'}` };
  if (chain.mainnet) {
    const ownerToken = args.ownerConfirmation ?? args.ownerToken ?? args.ownerConfirm ?? process.env.TERMUX_CODE_MAINNET_CONFIRM ?? null;
    const valueUnitsCheck = parseDecimal(args.valueEth ?? '0');
    const dataCheck = String(args.data || '0x');
    if (!verifyMainnetOwnerToken(ownerToken, {
      chain: chainName, to: to.address, valueEth: args.valueEth ?? '0',
      valueWei: valueUnitsCheck === null ? null : valueUnitsCheck.toString(), data: dataCheck,
    })) {
      return {
        ok: false,
        error: `${chainName} is MAINNET (real money). Preview refused without an owner action token naming the exact chain, destination and amount (set TERMUX_CODE_MAINNET_CONFIRM or pass the owner token in CLI context; mainnetConfirm alone is not confirmation). Testnet default is sepolia.`,
      };
    }
  }
  const warnings = [];
  if (to.zero) warnings.push('Destination is the zero address: funds sent there are burned.');
  if (to.checksum.startsWith('none')) warnings.push('Destination has no EIP-55 checksum casing: eyeball first/last characters against the wallet.');
  let from = null;
  if (args.from) {
    const f = validateAddress(args.from);
    if (!f.ok) return { ok: false, error: `From: ${f.error || 'invalid address'}` };
    from = f.address;
    if (from.toLowerCase() === to.address.toLowerCase()) warnings.push('From and to are the same address.');
  }
  const valueUnits = parseDecimal(args.valueEth ?? '0');
  if (valueUnits === null || valueUnits < 0n) return { ok: false, error: 'valueEth must be a non-negative decimal string, e.g. "0.05".' };
  const gasLimit = Number(args.gasLimit ?? 21000);
  if (!Number.isInteger(gasLimit) || gasLimit < 21000) return { ok: false, error: 'gasLimit must be an integer >= 21000.' };
  const maxFeeGwei = parseDecimal(args.maxFeePerGasGwei ?? '0');
  if (maxFeeGwei === null || maxFeeGwei < 0n) return { ok: false, error: 'maxFeePerGasGwei must be a non-negative decimal string (live gas price, labelled with source/time in the report).' };
  if (maxFeeGwei === 0n) warnings.push('maxFeePerGasGwei is 0: gas ceiling unknown, worst-case total understates cost. Fetch a live gas price first.');
  const gasSource = args.gasSource ? String(args.gasSource) : null;
  const gasCheckedAt = args.gasCheckedAt ? String(args.gasCheckedAt) : null;
  if (maxFeeGwei > 0n && (!gasSource || !gasCheckedAt)) warnings.push('Gas price has no source/time label: re-read a live gas price and pass gasSource + gasCheckedAt so the ceiling is verifiable.');
  if (chain.mainnet) {
    if (to.zero) return { ok: false, error: 'MAINNET refused: destination is the zero address (funds would be burned).' };
    if (/none|INVALID/i.test(String(to.checksum || ''))) return { ok: false, error: 'MAINNET refused: destination has no valid EIP-55 checksum; re-read the exact checksummed address.' };
    if (maxFeeGwei === 0n) return { ok: false, error: 'MAINNET refused: maxFeePerGasGwei is 0 (zero gas ceiling). Fetch a live gas price first.' };
    if (!gasSource || !gasCheckedAt) return { ok: false, error: 'MAINNET refused: gas price has no source/time label; pass gasSource and gasCheckedAt from a live read.' };
  }
  const data = String(args.data || '0x');
  const decoded = decodeCalldata(data);
  if (!decoded.ok) return { ok: false, error: decoded.error };
  warnings.push(...decoded.warnings);
  if (valueUnits === 0n && data === '0x') warnings.push('Zero value and no calldata: this transaction does nothing but burn gas.');
  // wei math, exact: valueEth(1e18 units) is already wei; gas cost =
  // gasLimit * maxFeeGwei(1e18 units of gwei) * 1e9 wei/gwei / 1e18.
  const gasCeilingWei = (BigInt(gasLimit) * maxFeeGwei * 1_000_000_000n) / UNIT;
  const totalWei = valueUnits + gasCeilingWei;
  return {
    ok: true,
    network: chain.mainnet ? 'MAINNET' : 'testnet',
    chain: chainName,
    chainId: chain.chainId,
    watchOnly: true,
    signing: 'none — owner wallet/hardware only; termux-code never signs or broadcasts',
    unsignedTx: {
      watchOnly: true,
      from, to: to.address, valueWei: valueUnits.toString(), data,
      gasLimit, maxFeePerGasWei: ((maxFeeGwei * 1_000_000_000n) / UNIT).toString(),
      chainId: chain.chainId,
    },
    summary: {
      toShort: to.short,
      checksum: to.checksum,
      value: `${formatDecimal(valueUnits, 18)} ${chain.symbol}`,
      gasCeiling: `${formatDecimal(gasCeilingWei, 18)} ${chain.symbol} (${gasLimit} gas)`,
      worstCaseTotal: `${formatDecimal(totalWei, 18)} ${chain.symbol}`,
      call: decoded.kind,
      gasSource, gasCheckedAt,
      ...(decoded.spender ? { spender: decoded.spender } : {}),
      ...(decoded.amount ? { tokenAmountRaw: decoded.amount } : {}),
    },
    warnings,
    next: 'Unsigned only. The owner reviews this exact preview and signs in their own wallet/hardware; termux-code never holds keys or broadcasts.',
  };
}

/* ---------------- read-only address check ---------------- */

const READ_ONLY_RPC = new Set([
  'eth_chainId', 'eth_getBalance', 'eth_getTransactionCount', 'eth_gasPrice', 'eth_blockNumber',
  'eth_call', 'eth_getCode', 'eth_getTransactionByHash', 'eth_getTransactionReceipt', 'eth_getLogs',
]);
const SOL_READ_RPC = new Set(['getBalance', 'getTokenAccountsByOwner', 'getTokenSupply', 'getAccountInfo', 'getTransaction', 'getSlot']);

/* ---------------- RPC resolution: owner map > explicit owner URL > default ---------------- */

function normalizeChainName(chain) {
  const raw = String(chain ?? '').trim().toLowerCase().replace(/[\s_]+/g, '-');
  if (raw === 'btc' || raw === 'bitcoin-mainnet' || raw === 'mainnet-btc') return 'bitcoin';
  if (raw === 'sol' || raw === 'solana-mainnet') return 'solana';
  if (raw === 'testnet-btc' || raw === 'btc-testnet') return 'bitcoin-testnet';
  return raw;
}

function parseRpcMap(value) {
  if (!value) return {};
  if (typeof value === 'object' && !Array.isArray(value)) {
    const out = {};
    for (const [k, v] of Object.entries(value)) if (typeof v === 'string' && /^https?:\/\//i.test(v.trim())) out[normalizeChainName(k)] = v.trim();
    return out;
  }
  const text = String(value).trim();
  if (!text) return {};
  if (text.startsWith('{')) {
    try { return parseRpcMap(JSON.parse(text)); } catch { return {}; }
  }
  const out = {};
  for (const part of text.split(/[,\n]/)) {
    const m = /^([\w-]+)\s*[=:]\s*(https?:\/\/\S+)$/i.exec(part.trim());
    if (m) out[normalizeChainName(m[1])] = m[2];
  }
  if (!Object.keys(out).length && /^https?:\/\//i.test(text)) out.__single = text;
  return out;
}

function ownerConfig(env = process.env, config = null) {
  if (config && typeof config === 'object') return config;
  try {
    const home = env?.HOME || env?.USERPROFILE || os.homedir();
    const file = path.join(home, '.termux-code', 'config.json');
    const raw = fs.readFileSync(file, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch { return {}; }
}

/** Resolve the read-only RPC URL for a chain. An owner map from env or
 * ~/.termux-code/config.json wins per chain; an explicit owner rpcUrl wins
 * over the built-in default. Model calls still only get allowlisted reads. */
export function resolveRpcUrl(chain, { rpcUrl = null, env = process.env, config = null, rpcMap = null } = {}) {
  const name = normalizeChainName(chain);
  if (!name) return null;
  const cfg = ownerConfig(env, config);
  const maps = [];
  for (const v of [rpcMap, cfg.money?.rpc, cfg.money?.rpcUrls, cfg.moneyRpc, cfg.moneyRpcUrls, cfg.rpcUrls, cfg.rpc]) {
    maps.push(parseRpcMap(v));
  }
  const envMap = {};
  for (const key of ['TERMUX_CODE_MONEY_RPC_URLS', 'TERMUX_CODE_MONEY_RPC', 'TERMUX_CODE_RPC_URLS', 'TERMUX_CODE_RPC', 'TERMUX_CODE_RPC_MAP']) {
    Object.assign(envMap, parseRpcMap(env?.[key]));
  }
  // Per-chain env variables too: TERMUX_CODE_RPC_BASE_SEPOLIA or TERMUX_CODE_BASE_SEPOLIA_RPC_URL.
  const suffix = name.toUpperCase().replace(/[^A-Z0-9]/g, '_');
  for (const key of [`TERMUX_CODE_RPC_${suffix}`, `TERMUX_CODE_${suffix}_RPC_URL`, `TERMUX_CODE_MONEY_RPC_${suffix}`]) {
    const val = env?.[key];
    if (typeof val === 'string' && /^https?:\/\//i.test(val.trim())) { envMap[name] = val.trim(); break; }
  }
  const mapUrl = envMap[name]
    || maps.map((m) => m[name]).find(Boolean)
    || envMap.__single
    || maps.map((m) => m.__single).find(Boolean)
    || null;
  if (mapUrl) return mapUrl;
  const explicit = String(rpcUrl ?? '').trim();
  if (/^https?:\/\//i.test(explicit)) return explicit;
  return DEFAULT_RPC[name] || null;
}

function rpcRead(rpcUrl, method, params, fetchImpl, allowed) {
  if (!allowed.has(method)) throw new Error(`refused non-read RPC method ${method}`);
  return Promise.resolve(fetchImpl(rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })).then(async (res) => {
    if (res && res.ok === false) throw new Error(`${method}: HTTP ${res.status || 'error'}`);
    const body = await res.json();
    if (body?.error) throw new Error(`${method}: ${body.error.message || 'RPC error'}`);
    return body?.result;
  });
}

function parseHexBigInt(value) {
  if (value === null || value === undefined || value === '' || value === '0x') return 0n;
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number') return BigInt(Math.trunc(value));
  const s = String(value).trim();
  if (/^0x[0-9a-f]+$/i.test(s)) return BigInt(s);
  if (/^\d+$/.test(s)) return BigInt(s);
  throw new Error(`unexpected numeric RPC result ${s.slice(0, 40)}`);
}

/** Format raw integer units (token lamports/sats/wei) at any decimals. */
export function formatRawUnits(raw, decimals = 18) {
  const units = typeof raw === 'bigint' ? raw : parseHexBigInt(raw);
  const d = Math.max(0, Math.min(36, Math.trunc(Number(decimals) || 0)));
  const neg = units < 0n;
  const abs = neg ? -units : units;
  if (d === 0) return `${neg ? '-' : ''}${abs.toString()}`;
  const base = 10n ** BigInt(d);
  const whole = abs / base;
  const frac = (abs % base).toString().padStart(d, '0').slice(0, Math.min(d, 18)).replace(/0+$/, '');
  return `${neg ? '-' : ''}${whole.toString()}${frac ? `.${frac}` : ''}`;
}

function encodeAddressWord(address) {
  return String(address).replace(/^0x/i, '').toLowerCase().padStart(64, '0');
}

function decodeAbiString(hex) {
  const h = String(hex ?? '').replace(/^0x/i, '');
  if (!/^[0-9a-f]+$/i.test(h) || h.length < 128) return '';
  try {
    const offset = Number(BigInt(`0x${h.slice(0, 64)}`)) * 2;
    if (!Number.isFinite(offset) || offset + 64 > h.length) return '';
    const len = Number(BigInt(`0x${h.slice(offset, offset + 64)}`)) * 2;
    if (!Number.isFinite(len) || len < 0 || offset + 64 + len > h.length) return '';
    const bytes = Buffer.from(h.slice(offset + 64, offset + 64 + len), 'hex');
    const text = bytes.toString('utf8').replace(/[\u0000-\u001f\u007f]/g, '').trim();
    return text.slice(0, 32);
  } catch { return ''; }
}

function validateSolanaAddress(address) {
  const raw = String(address ?? '').trim();
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(raw)) {
    return { ok: false, error: 'Not a Solana public address: expected base58, 32-44 characters.' };
  }
  return { ok: true, address: raw };
}

function validateBitcoinAddress(address) {
  const raw = String(address ?? '').trim();
  if (/^(?:bc1|tb1|bcrt1)[02-9ac-hj-np-z]{11,71}$/i.test(raw) || /^[13mn2][1-9A-HJ-NP-Za-km-z]{25,34}$/.test(raw)) {
    return { ok: true, address: raw };
  }
  return { ok: false, error: 'Not a Bitcoin public address: expected base58 (1/3/m/n/2...) or bech32 (bc1/tb1...).' };
}

function validTxHash(txHash) {
  const raw = String(txHash ?? '').trim();
  if (!/^0x[0-9a-fA-F]{64}$/.test(raw)) return null;
  return `0x${raw.slice(2).toLowerCase()}`;
}

/** Read-only EVM public-address check over JSON-RPC: chain id, native
 * balance, nonce, gas price. Only allowlisted read methods are sent. */
export async function checkAddress({ address, rpcUrl, chain = 'ethereum', fetchImpl = globalThis.fetch, now = () => new Date(), env = process.env, config = null, rpcMap = null } = {}) {
  const chainName = normalizeChainName(chain || 'ethereum');
  rpcUrl = resolveRpcUrl(chainName, { rpcUrl, env, config, rpcMap });
  const valid = validateAddress(address);
  if (!valid.ok) return { ok: false, error: valid.error || 'invalid address' };
  if (!/^https?:\/\//i.test(String(rpcUrl || ''))) {
    return { ok: false, error: 'rpcUrl required (public JSON-RPC endpoint for the chain, researched live). Read-only check only.' };
  }
  const call = (method, params) => rpcRead(rpcUrl, method, params, fetchImpl, READ_ONLY_RPC);
  try {
    const [chainIdHex, balanceHex, nonceHex, gasHex, blockHex] = await Promise.all([
      call('eth_chainId', []),
      call('eth_getBalance', [valid.address, 'latest']),
      call('eth_getTransactionCount', [valid.address, 'latest']),
      call('eth_gasPrice', []),
      call('eth_blockNumber', []),
    ]);
    const balanceWei = BigInt(balanceHex);
    const chainId = Number(BigInt(chainIdHex));
    const expectedChainId = CHAINS[chainName]?.chainId || null;
    if (expectedChainId && chainId !== expectedChainId) return { ok: false, error: `RPC chainId ${chainId} does not match requested chain ${chainName} (${expectedChainId}); refusing the read.` };
    const explorerBase = EXPLORERS[chainId] || null;
    return {
      ok: true,
      address: valid.address,
      short: valid.short,
      checksum: valid.checksum,
      chainId,
      block: Number(BigInt(blockHex)),
      explorerUrl: explorerBase ? `${explorerBase}/address/${valid.address}` : null,
      balanceWei: balanceWei.toString(),
      balance: formatDecimal(balanceWei, 18),
      nonce: Number(BigInt(nonceHex)),
      gasPriceGwei: formatDecimal(BigInt(gasHex) * UNIT / 1_000_000_000n, 6),
      source: rpcUrl,
      checkedAt: now().toISOString(),
      note: 'Live chain read at the stated block/time. Read-only public-address data. No keys involved, nothing signed or sent. A balance is real only as of that block; re-read before claiming it later.',
    };
  } catch (err) {
    return { ok: false, error: `Read-only check failed via ${rpcUrl}: ${err.message}` };
  }
}

/* ---------------- read-only token, tx, BTC and SOL reads ---------------- */

const ABI_BALANCE_OF = '0x70a08231';
const ABI_DECIMALS = '0x313ce567';
const ABI_SYMBOL = '0x95d89b41';

/** ERC-20 balanceOf(address) via eth_call. Read-only, no signing. */
export async function tokenBalance({ address, token, chain = 'ethereum', decimals = null, rpcUrl, fetchImpl = globalThis.fetch, now = () => new Date(), env = process.env, config = null, rpcMap = null } = {}) {
  const chainName = normalizeChainName(chain || 'ethereum');
  const chainInfo = CHAINS[chainName];
  if (!chainInfo) return { ok: false, error: `Unknown EVM chain "${chain || ''}". Known: ${Object.keys(CHAINS).join(', ')}.` };
  const valid = validateAddress(address);
  if (!valid.ok) return { ok: false, error: `Holder address: ${valid.error || 'invalid address'}` };
  const tokenAddr = validateAddress(token);
  if (!tokenAddr.ok) return { ok: false, error: `Token contract: ${tokenAddr.error || 'invalid address'}` };
  const resolved = resolveRpcUrl(chainName, { rpcUrl, env, config, rpcMap });
  if (!/^https?:\/\//i.test(String(resolved || ''))) return { ok: false, error: `ERC-20 balance needs an RPC URL for ${chainName}. Read-only check only.` };
  const call = (method, params) => rpcRead(resolved, method, params, fetchImpl, READ_ONLY_RPC);
  try {
    const data = `${ABI_BALANCE_OF}${encodeAddressWord(valid.address)}`;
    const [chainIdHex, rawHex] = await Promise.all([
      call('eth_chainId', []).catch(() => null),
      call('eth_call', [{ to: tokenAddr.address, data }, 'latest']),
    ]);
    const chainId = chainIdHex !== null && chainIdHex !== undefined ? Number(parseHexBigInt(chainIdHex)) : null;
    if (chainId !== null && chainId !== chainInfo.chainId) return { ok: false, error: `RPC chainId ${chainId} does not match requested chain ${chainName} (${chainInfo.chainId}); refusing the read.` };
    const balanceRaw = parseHexBigInt(rawHex);
    let dec = decimals !== null && decimals !== undefined && decimals !== '' && Number.isInteger(Number(decimals)) && Number(decimals) >= 0 && Number(decimals) <= 36 ? Number(decimals) : null;
    if (dec === null) {
      try {
        const dh = await call('eth_call', [{ to: tokenAddr.address, data: ABI_DECIMALS }, 'latest']);
        const n = Number(parseHexBigInt(dh));
        if (Number.isInteger(n) && n >= 0 && n <= 36) dec = n;
      } catch { /* optional metadata */ }
    }
    if (dec === null) dec = 18;
    let symbol = '';
    try { symbol = decodeAbiString(await call('eth_call', [{ to: tokenAddr.address, data: ABI_SYMBOL }, 'latest'])); } catch { /* optional metadata */ }
    const explorerBase = EXPLORERS[chainInfo.chainId] || null;
    return {
      ok: true, kind: 'erc20', chain: chainName, chainId: chainInfo.chainId ?? chainId,
      address: valid.address, short: valid.short, token: tokenAddr.address,
      symbol, decimals: dec, balanceRaw: balanceRaw.toString(), balance: formatRawUnits(balanceRaw, dec),
      explorerUrl: explorerBase ? `${explorerBase}/token/${tokenAddr.address}?a=${valid.address}` : null,
      source: resolved, checkedAt: now().toISOString(),
      note: 'Read-only ERC-20 balanceOf call. No keys involved, nothing signed or sent.',
    };
  } catch (err) {
    return { ok: false, error: `Read-only ERC-20 balance failed via ${resolved}: ${err.message}` };
  }
}
export const erc20Balance = tokenBalance;

/** SPL token balance for an owner + mint via Solana JSON-RPC. Read-only. */
export async function splTokenBalance({ address, mint, chain = 'solana', decimals = null, rpcUrl, fetchImpl = globalThis.fetch, now = () => new Date(), env = process.env, config = null, rpcMap = null } = {}) {
  const chainName = normalizeChainName(chain || 'solana');
  const owner = validateSolanaAddress(address);
  if (!owner.ok) return { ok: false, error: owner.error };
  const mintAddr = validateSolanaAddress(mint);
  if (!mintAddr.ok) return { ok: false, error: `Token mint: ${mintAddr.error}` };
  const resolved = resolveRpcUrl(chainName, { rpcUrl, env, config, rpcMap });
  if (!/^https?:\/\//i.test(String(resolved || ''))) return { ok: false, error: `SPL balance needs a Solana RPC URL for ${chainName}. Read-only check only.` };
  try {
    const result = await rpcRead(resolved, 'getTokenAccountsByOwner', [owner.address, { mint: mintAddr.address }, { encoding: 'jsonParsed', commitment: 'confirmed' }], fetchImpl, SOL_READ_RPC);
    const values = Array.isArray(result?.value) ? result.value : null;
    if (!values) return { ok: false, error: `Read-only SPL balance returned no account list via ${resolved}.` };
    let raw = 0n;
    let dec = decimals !== null && decimals !== undefined && decimals !== '' && Number.isInteger(Number(decimals)) && Number(decimals) >= 0 && Number(decimals) <= 36 ? Number(decimals) : null;
    for (const entry of values) {
      const amount = entry?.account?.data?.parsed?.info?.tokenAmount;
      if (!amount) continue;
      raw += parseHexBigInt(amount.amount);
      const d = Number(amount.decimals);
      if (dec === null && Number.isInteger(d) && d >= 0 && d <= 36) dec = d;
    }
    if (dec === null) dec = 0;
    return {
      ok: true, kind: 'spl', chain: chainName, address: owner.address, mint: mintAddr.address,
      accounts: values.length, decimals: dec, balanceRaw: raw.toString(), balance: formatRawUnits(raw, dec),
      source: resolved, checkedAt: now().toISOString(),
      note: 'Read-only Solana getTokenAccountsByOwner call. No keys involved, nothing signed or sent.',
    };
  } catch (err) {
    return { ok: false, error: `Read-only SPL balance failed via ${resolved}: ${err.message}` };
  }
}
export const splBalance = splTokenBalance;

/** Native SOL balance via Solana JSON-RPC getBalance. Read-only. */
export async function solBalance({ address, chain = 'solana', rpcUrl, fetchImpl = globalThis.fetch, now = () => new Date(), env = process.env, config = null, rpcMap = null } = {}) {
  const chainName = normalizeChainName(chain || 'solana');
  const owner = validateSolanaAddress(address);
  if (!owner.ok) return { ok: false, error: owner.error };
  const resolved = resolveRpcUrl(chainName, { rpcUrl, env, config, rpcMap });
  if (!/^https?:\/\//i.test(String(resolved || ''))) return { ok: false, error: `SOL balance needs a Solana RPC URL for ${chainName}. Read-only check only.` };
  try {
    const result = await rpcRead(resolved, 'getBalance', [owner.address, { commitment: 'confirmed' }], fetchImpl, SOL_READ_RPC);
    const lamports = parseHexBigInt(result?.value ?? result);
    return {
      ok: true, kind: 'sol', chain: chainName, address: owner.address, slot: result?.context?.slot ?? null,
      lamports: lamports.toString(), balance: formatRawUnits(lamports, 9),
      source: resolved, checkedAt: now().toISOString(),
      note: 'Read-only Solana getBalance call. No keys involved, nothing signed or sent.',
    };
  } catch (err) {
    return { ok: false, error: `Read-only SOL balance failed via ${resolved}: ${err.message}` };
  }
}

/** Native BTC balance from a read-only Esplora-style API. No keys, no broadcast. */
export async function btcBalance({ address, chain = 'bitcoin', rpcUrl, fetchImpl = globalThis.fetch, now = () => new Date(), env = process.env, config = null, rpcMap = null } = {}) {
  let chainName = normalizeChainName(chain || 'bitcoin');
  if (chainName === 'testnet' || chainName === 'bitcoin-testnet' || chainName === 'testnet3') chainName = 'bitcoin-testnet';
  if (chainName !== 'bitcoin' && chainName !== 'bitcoin-testnet') chainName = 'bitcoin';
  const valid = validateBitcoinAddress(address);
  if (!valid.ok) return { ok: false, error: valid.error };
  const resolved = resolveRpcUrl(chainName, { rpcUrl, env, config, rpcMap });
  if (!/^https?:\/\//i.test(String(resolved || ''))) return { ok: false, error: 'BTC balance needs a Blockstream/Esplora API URL. Read-only check only.' };
  try {
    const endpoint = /\/address\//i.test(resolved)
      ? resolved.replace(/\/$/, '')
      : `${resolved.replace(/\/$/, '')}/address/${encodeURIComponent(valid.address)}`;
    const deadlineAt = now();
    const finish = (sats, unconfirmed, txCount, note) => ({
      ok: true, kind: 'btc', chain: chainName, address: valid.address,
      balanceSats: sats.toString(), balance: formatRawUnits(sats, 8),
      unconfirmedSats: unconfirmed.toString(), unconfirmed: formatRawUnits(unconfirmed, 8),
      txCount, source: resolved, checkedAt: deadlineAt.toISOString(), note,
    });
    let restError = null;
    try {
      const res = await fetchImpl(endpoint, { method: 'GET', headers: { accept: 'application/json' } });
      if (res && res.ok === false) throw new Error(`HTTP ${res.status || 'error'}`);
      const body = await res.json();
      const stats = body?.chain_stats || null;
      if (stats && stats.funded_txo_sum !== undefined && stats.spent_txo_sum !== undefined) {
        const funded = parseHexBigInt(stats.funded_txo_sum);
        const spent = parseHexBigInt(stats.spent_txo_sum);
        const sats = funded - spent;
        const mem = body?.mempool_stats;
        const unconfirmed = mem && mem.funded_txo_sum !== undefined && mem.spent_txo_sum !== undefined
          ? parseHexBigInt(mem.funded_txo_sum) - parseHexBigInt(mem.spent_txo_sum) : 0n;
        return finish(sats, unconfirmed, Number(stats.tx_count ?? 0) || 0,
          'Read-only block-explorer address balance. No keys involved, nothing signed or sent.');
      }
      restError = 'Esplora response had no chain_stats';
    } catch (err) { restError = err.message; }
    // Also accept a Bitcoin Core-style read-only JSON-RPC endpoint.
    const toSats = (value) => {
      const units = parseDecimal(String(value ?? '0'));
      return units === null ? null : units / 10_000_000_000n;
    };
    const attempts = [
      ['scantxoutset', ['start', [{ desc: `addr(${valid.address})` }]], (r) => {
        if (r?.total_amount !== undefined) return toSats(r.total_amount);
        if (Array.isArray(r?.unspents)) return r.unspents.reduce((a, u) => a + (toSats(u.amount) ?? 0n), 0n);
        return null;
      }],
      ['getreceivedbyaddress', [valid.address], (r) => toSats(r)],
      ['listunspent', [1, 9999999, [valid.address]], (r) => Array.isArray(r) ? r.reduce((a, u) => a + (toSats(u.amount) ?? 0n), 0n) : null],
    ];
    for (const [method, params, parse] of attempts) {
      try {
        const result = await rpcRead(resolved, method, params, fetchImpl, new Set([method]));
        const sats = parse(result);
        if (sats !== null && sats >= 0n) return finish(sats, 0n, 0,
          `Read-only Bitcoin JSON-RPC ${method} balance. No keys involved, nothing signed or sent.`);
      } catch { /* try the next read-only form */ }
    }
    return { ok: false, error: `Read-only BTC balance failed via ${resolved}: ${restError || 'unsupported response'}` };
  } catch (err) {
    return { ok: false, error: `Read-only BTC balance failed via ${resolved}: ${err.message}` };
  }
}

function txStatusFields(receipt, tx, latestBlock) {
  const statusHex = receipt?.status !== undefined && receipt?.status !== null ? String(receipt.status).toLowerCase() : '';
  const status = !receipt ? 'pending' : (statusHex === '0x1' || statusHex === '1' ? 'success' : (statusHex === '0x0' || statusHex === '0' ? 'reverted' : 'unknown'));
  const blockNumber = receipt?.blockNumber !== undefined && receipt?.blockNumber !== null ? Number(parseHexBigInt(receipt.blockNumber)) : null;
  let confirmations = 0;
  if (blockNumber !== null && latestBlock !== null && latestBlock >= blockNumber) confirmations = latestBlock - blockNumber + 1;
  return {
    status, confirmed: Boolean(receipt), blockNumber, confirmations,
    blockHash: receipt?.blockHash || null,
    from: tx?.from || receipt?.from || null,
    to: tx?.to || receipt?.to || null,
    valueWei: tx?.value !== undefined && tx?.value !== null ? parseHexBigInt(tx.value).toString() : null,
    gasUsed: receipt?.gasUsed !== undefined && receipt?.gasUsed !== null ? parseHexBigInt(receipt.gasUsed).toString() : null,
    cumulativeGasUsed: receipt?.cumulativeGasUsed !== undefined && receipt?.cumulativeGasUsed !== null ? parseHexBigInt(receipt.cumulativeGasUsed).toString() : null,
    effectiveGasPrice: receipt?.effectiveGasPrice !== undefined && receipt?.effectiveGasPrice !== null ? parseHexBigInt(receipt.effectiveGasPrice).toString() : null,
    contractAddress: receipt?.contractAddress || null,
    logsCount: Array.isArray(receipt?.logs) ? receipt.logs.length : 0,
  };
}

/** Read-only EVM transaction status (pending/success/reverted) via JSON-RPC. */
export async function txStatus({ txHash, chain = 'ethereum', rpcUrl, fetchImpl = globalThis.fetch, now = () => new Date(), env = process.env, config = null, rpcMap = null } = {}) {
  const hash = validTxHash(txHash);
  if (!hash) return { ok: false, error: 'txHash must be 0x + 64 hex characters (a public transaction hash, never a key).' };
  const chainName = normalizeChainName(chain || 'ethereum');
  const chainInfo = CHAINS[chainName];
  if (!chainInfo) return { ok: false, error: `Unknown EVM chain "${chain || ''}". Known: ${Object.keys(CHAINS).join(', ')}.` };
  const resolved = resolveRpcUrl(chainName, { rpcUrl, env, config, rpcMap });
  if (!/^https?:\/\//i.test(String(resolved || ''))) return { ok: false, error: `Transaction status needs an RPC URL for ${chainName}. Read-only check only.` };
  const call = (method, params) => rpcRead(resolved, method, params, fetchImpl, READ_ONLY_RPC);
  try {
    const [chainIdHex, receipt, tx, blockHex] = await Promise.all([
      call('eth_chainId', []).catch(() => null),
      call('eth_getTransactionReceipt', [hash]),
      call('eth_getTransactionByHash', [hash]).catch(() => null),
      call('eth_blockNumber', []).catch(() => null),
    ]);
    const chainId = chainIdHex !== null && chainIdHex !== undefined ? Number(parseHexBigInt(chainIdHex)) : chainInfo.chainId;
    if (chainId !== null && chainId !== chainInfo.chainId) return { ok: false, error: `RPC chainId ${chainId} does not match requested chain ${chainName} (${chainInfo.chainId}); refusing the read.` };
    if (!receipt && !tx) return { ok: false, found: false, error: `Transaction ${hash} was not found on ${chainName}.` };
    const latestBlock = blockHex !== null && blockHex !== undefined ? Number(parseHexBigInt(blockHex)) : null;
    const fields = txStatusFields(receipt, tx, latestBlock);
    const explorerBase = EXPLORERS[chainInfo.chainId] || null;
    return {
      ok: true, found: true, txHash: hash, chain: chainName, chainId: chainInfo.chainId ?? chainId,
      ...fields,
      explorerUrl: explorerBase ? `${explorerBase}/tx/${hash}` : null,
      source: resolved, checkedAt: now().toISOString(),
      note: 'Read-only eth_getTransactionByHash/eth_getTransactionReceipt call. No keys involved, nothing signed, sent or broadcast.',
    };
  } catch (err) {
    return { ok: false, error: `Read-only transaction status failed via ${resolved}: ${err.message}` };
  }
}

/** Read-only EVM transaction receipt with status, confirmations and gas details. */
export async function txReceipt({ txHash, chain = 'ethereum', rpcUrl, fetchImpl = globalThis.fetch, now = () => new Date(), env = process.env, config = null, rpcMap = null } = {}) {
  const hash = validTxHash(txHash);
  if (!hash) return { ok: false, error: 'txHash must be 0x + 64 hex characters (a public transaction hash, never a key).' };
  const chainName = normalizeChainName(chain || 'ethereum');
  const chainInfo = CHAINS[chainName];
  if (!chainInfo) return { ok: false, error: `Unknown EVM chain "${chain || ''}". Known: ${Object.keys(CHAINS).join(', ')}.` };
  const resolved = resolveRpcUrl(chainName, { rpcUrl, env, config, rpcMap });
  if (!/^https?:\/\//i.test(String(resolved || ''))) return { ok: false, error: `Transaction receipt needs an RPC URL for ${chainName}. Read-only check only.` };
  const call = (method, params) => rpcRead(resolved, method, params, fetchImpl, READ_ONLY_RPC);
  try {
    const [chainIdHex, receipt, tx, blockHex] = await Promise.all([
      call('eth_chainId', []).catch(() => null),
      call('eth_getTransactionReceipt', [hash]),
      call('eth_getTransactionByHash', [hash]).catch(() => null),
      call('eth_blockNumber', []).catch(() => null),
    ]);
    const chainId = chainIdHex !== null && chainIdHex !== undefined ? Number(parseHexBigInt(chainIdHex)) : chainInfo.chainId;
    if (chainId !== null && chainId !== chainInfo.chainId) return { ok: false, error: `RPC chainId ${chainId} does not match requested chain ${chainName} (${chainInfo.chainId}); refusing the read.` };
    if (!receipt) return { ok: false, found: false, error: `No receipt yet for ${hash} on ${chainName} (pending or unknown transaction).` };
    const latestBlock = blockHex !== null && blockHex !== undefined ? Number(parseHexBigInt(blockHex)) : null;
    const fields = txStatusFields(receipt, tx, latestBlock);
    const explorerBase = EXPLORERS[chainInfo.chainId] || null;
    return {
      ok: true, found: true, txHash: hash, chain: chainName, chainId: chainInfo.chainId ?? chainId,
      ...fields,
      explorerUrl: explorerBase ? `${explorerBase}/tx/${hash}` : null,
      source: resolved, checkedAt: now().toISOString(),
      note: 'Read-only eth_getTransactionReceipt call. No keys involved, nothing signed, sent or broadcast.',
    };
  } catch (err) {
    return { ok: false, error: `Read-only transaction receipt failed via ${resolved}: ${err.message}` };
  }
}
export const transactionStatus = txStatus;
export const transactionReceipt = txReceipt;

/* ---------------- tool surface ---------------- */

export const MONEY_TOOL = {
  name: 'money',
  description:
    'Real-money, legit only: compare_quotes (exact fee math, source+time), validate_address (EIP-55), ' +
    'check_address (read-only EVM native balance/nonce/gas), token_balance (read-only ERC-20 balanceOf), spl_balance (read-only Solana SPL token balance), sol_balance (read-only SOL balance), btc_balance (read-only BTC balance), tx_status and tx_receipt (read-only EVM transaction status/receipt), ' +
    'preview_tx (UNSIGNED watch-only, testnet default; mainnet needs the owner TERMUX_CODE_MAINNET_CONFIRM action token, never a model string; flags unlimited approvals), testnet_send (TESTNET ONLY: signs and broadcasts one small Base Sepolia/Sepolia transfer from a funded temporary key file and polls to a receipt; mainnet is refused), ' +
    'wealth_report (Real vs Paper/sim from live evidence only; no evidence = Real not verified), receipt_record/receipts_list (local receipt log, no card/seed), ' +
    'cc_run/cc_verify (CC-to-crypto plan/checkpoint/landing proof), exchange_demo (paper exchange). ' +
    'Leave payment entry to the owner on the verified checkout page. Mainnet never signs or broadcasts; only testnet_send signs a testnet transaction.',
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['cc_run', 'cc_verify', 'exchange_demo', 'cc_compare', 'cc_plan', 'price', 'buy_calc', 'validate_coin_address', 'check_domain', 'compare_quotes', 'validate_address', 'check_address', 'token_balance', 'erc20_balance', 'spl_balance', 'spl_token_balance', 'sol_balance', 'solana_balance', 'btc_balance', 'bitcoin_balance', 'tx_status', 'transaction_status', 'tx_receipt', 'transaction_receipt', 'preview_tx', 'testnet_send', 'wealth_report', 'receipt_record', 'receipts_list'] },
      coin: { type: 'string', description: 'BTC|ETH|SOL|USDC|USDT' },
      payCad: { type: 'number', description: 'CAD amount to spend by card, e.g. 100' },
      network: { type: 'string', description: 'delivery network, e.g. bitcoin, ethereum, base, solana' },
      domain: { type: 'string', description: 'check_domain / cc_plan provider domain or URL' },
      priceCad: { type: 'number', description: 'buy_calc spot price CAD (omit to fetch live)' },
      providerFeePct: { type: 'number', description: 'buy_calc provider fee percent' }, fixedFeeCad: { type: 'number', description: 'buy_calc fixed fee CAD' }, spreadPct: { type: 'number', description: 'buy_calc spread percent over spot' }, networkFeeCoin: { type: 'number', description: 'buy_calc network/withdrawal fee in coin' }, minFeeCad: { type: 'number', description: 'buy_calc known minimum fee CAD floor (fee = max(pct+fixed, minFee)); omit when no exact CAD minimum fee is known, never guess one' },
      quotes: { type: 'array', description: 'compare_quotes: [{provider,pay,currency,providerFee,networkFee,pricePerCoin,receive,coin,source,quotedAt}] from live provider pages.' },
      address: { type: 'string', description: 'Public address (EVM 0x for validate_address/check_address/token_balance/tx reads, Solana base58 for sol_balance/spl_balance, Bitcoin base58/bech32 for btc_balance). Never a private key or seed.' },
      token: { type: 'string', description: 'token_balance: public ERC-20 token contract address (0x...).' },
      mint: { type: 'string', description: 'spl_balance: public Solana SPL token mint address (base58).' },
      decimals: { type: 'number', description: 'Optional token decimals for token_balance/spl_balance (read from chain/account when omitted).' },
      rpcUrl: { type: 'string', description: 'Optional owner RPC/API URL override; owner map from env (TERMUX_CODE_MONEY_RPC_URLS JSON or TERMUX_CODE_RPC_<CHAIN>) or ~/.termux-code/config.json (moneyRpc) also works per chain.' },
      chain: { type: 'string', description: 'Chain name (ethereum, sepolia, base, base-sepolia, arbitrum, optimism, polygon, bsc, solana, bitcoin, ...); preview_tx defaults sepolia.' },
      from: { type: 'string', description: 'preview_tx sender public address (optional).' },
      to: { type: 'string', description: 'preview_tx destination public address.' },
      valueEth: { type: 'string', description: 'preview_tx/testnet_send native amount as decimal string, e.g. "0.05"; testnet_send cap 0.01.' },
      keyFile: { type: 'string', description: 'testnet_send: path to a mode-0600 file holding the funded temporary testnet key (created inside the test; never paste a key into chat or args).' },
      gasLimit: { type: 'number', description: 'preview_tx gas limit integer (21000 plain transfer).' },
      maxFeePerGasGwei: { type: 'string', description: 'preview_tx live gas ceiling in gwei, decimal string.' },
      data: { type: 'string', description: 'preview_tx calldata hex, default 0x.' },
      gasSource: { type: 'string', description: 'preview_tx live gas price source URL/API name.' },
      gasCheckedAt: { type: 'string', description: 'preview_tx ISO time the gas price was read.' },
      watchOnly: { type: 'boolean', description: 'preview_tx: always true; unsigned preview from public addresses only.' },
      provider: { type: 'string', description: 'cc_plan / receipt_record provider name' },
      receiveCoin: { type: 'number', description: 'receipt_record: coin amount received (or quoted)' },
      feeCad: { type: 'number', description: 'receipt_record: fee paid in CAD' },
      priceCad: { type: 'number', description: 'receipt_record: spot price CAD at quote time' },
      quotedAt: { type: 'string', description: 'receipt_record: quote time (ISO)' },
      note: { type: 'string', description: 'receipt_record: free-text note; card/seed material is refused/redacted' },
      txHash: { type: 'string', description: 'Public tx hash (0x + 64 hex) for tx_status/tx_receipt/cc_verify.' }, expectedAmount: { type: 'string', description: 'cc_verify: expected landed amount in coin; binds proof to the buy.' }, notBefore: { type: 'string', description: 'cc_verify: ISO time the buy started; older tx cannot verify.' },
      live: { type: 'boolean', description: 'cc_run: owner asked real/live in their prompt: prepare checkout to owner tap, never simulation. Dry only if owner said dry/paper/test.' },
      swapTo: { type: 'string', description: 'cc_run: coin to swap into after landing.' },
      realEvidence: { type: 'array', description: 'wealth_report: [{kind: wallet-balance|tx|fill|receipt|payout, amount, asset, evidenceUrl, checkedAt|block|txHash, address?}] from live chain/API evidence only.' },
      paperEvidence: { type: 'array', description: 'wealth_report: [{kind, amount, asset, note?}] paper/sim entries, rendered labelled SIMULATION, never added to Real.' },
    },
    required: ['action'],
  },
};

/** Run the money tool. Secret material in args is refused, not echoed. */
const MONEY_ACTION_ALIASES = {
  erc20_balance: 'token_balance', erc20_token_balance: 'token_balance', token_balance: 'token_balance',
  spl_token_balance: 'spl_balance', spl_balance: 'spl_balance', solana_token_balance: 'spl_balance',
  solana_balance: 'sol_balance', sol_balance: 'sol_balance', bitcoin_balance: 'btc_balance', btc_balance: 'btc_balance',
  transaction_status: 'tx_status', tx_status: 'tx_status', txstatus: 'tx_status',
  transaction_receipt: 'tx_receipt', tx_receipt: 'tx_receipt', txreceipt: 'tx_receipt',
};

export async function runMoneyTool(args = {}, ctx = {}) {
  const rawAction = String(args.action || '');
  const action = MONEY_ACTION_ALIASES[rawAction.toLowerCase()] || rawAction;
  if (action === 'testnet_send') {
    const secretFields = secretArgKeys(args ?? {});
    if (secretFields.length) {
      return `Refused: testnet_send takes keyFile for the temporary testnet key, never ${secretFields.join(', ')} in tool args. Nothing was signed or sent.`;
    }
    const { sendTestnetTransaction, formatTestnetSendLines } = await import('./testnet-tx.mjs');
    const pollMs = Number(args.pollMs);
    const timeoutMs = Number(args.timeoutMs);
    const r = await sendTestnetTransaction({
      chain: args.chain || args.network || 'base-sepolia', to: args.to, valueEth: args.valueEth ?? '0.0001',
      keyFile: args.keyFile, rpcUrl: args.rpcUrl, env: ctx.env || process.env, config: ctx.config || null,
      fetchImpl: ctx.fetchImpl || globalThis.fetch,
      pollMs: Number.isFinite(pollMs) && pollMs >= 0 ? pollMs : 1500,
      timeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.min(timeoutMs, 120_000) : 90_000,
    });
    return formatTestnetSendLines(r).join('\n');
  }
  if (action === 'preview_tx') {
    const secretFields = secretArgKeys(args ?? {});
    if (secretFields.length) {
      return `Refused: secrets must never be passed to preview_tx (${secretFields.join(', ')} field${secretFields.length === 1 ? '' : 's'}). It was not stored, logged or echoed. Unsigned previews are watch-only; remove seed/mnemonic/private key material and use public addresses only.`;
    }
  }
  const secrets = detectSecrets(JSON.stringify(args ?? {})).filter((k) => k !== 'card' && k !== 'cvv');
  if (secrets.length) {
    return `Refused: secret material (${secrets.join(', ')}) was passed to the money tool. It was not stored or echoed. Card details belong only on the provider checkout; seeds/keys stay in the owner's wallet, which signs. Use public addresses, quotes and unsigned previews here.`;
  }
  // Real ask: paper/estimate actions are not a substitute. The model
  // must call cc_run (prepared to owner tap) or name the exact blocker.
  if (ctx.userPrompt && ['exchange_demo', 'cc_plan', 'cc_compare', 'buy_calc', 'compare_quotes', 'price'].includes(action)) {
    const { ccModeFromPrompt } = await import('./cc-script.mjs');
    if (ccModeFromPrompt(ctx.userPrompt) === 'real') {
      return `Real run asked: ${action} is paper/estimate only and will not substitute for it. Call cc_run with the coin, CAD amount, own-wallet address and network from the ask; checkout prepares to the owner's bank/KYC/confirm tap. If a detail is missing, name that exact blocker.`;
    }
  }
  if (ctx.userPrompt && ['price', 'cc_compare', 'buy_calc', 'cc_plan', 'compare_quotes'].includes(action)) {
    const { parseCcIntent } = await import('./cc-script.mjs');
    const intent = parseCcIntent(ctx.userPrompt);
    if (ctx.isSubagent === true && intent) return `Refused: ${action} from a subagent prompt binds nothing to the owner's ask. Nothing was quoted.`;
    if (intent?.ambiguous) return `Refused: ${action} ask is ambiguous (${intent.reasons.join('; ')}). State one coin and one exact CAD amount; nothing was quoted and model args never fill these in.`;
    if (intent && !intent.ambiguous && intent.coin) {
      const mism = [];
      if (action === 'compare_quotes') {
        for (const q of (Array.isArray(args.quotes) ? args.quotes : [])) {
          if (String(q?.coin || '').toUpperCase() !== intent.coin) mism.push(`coin ${q?.coin || '(empty)'} != asked ${intent.coin}`);
          if (intent.payCad && Number(q?.pay) !== intent.payCad) mism.push(`pay ${q?.pay} != asked ${intent.payCad}`);
          if (String(q?.currency || '').toUpperCase() !== 'CAD') mism.push(`currency ${q?.currency || '(empty)'} != asked CAD`);
        }
        if (!Array.isArray(args.quotes) || !args.quotes.length) mism.push('no quote rows');
      } else {
        if (String(args.coin || '').toUpperCase() !== intent.coin) mism.push(`coin ${args.coin || '(empty)'} != asked ${intent.coin}`);
        if (action !== 'price' && intent.payCad && Number(args.payCad) !== intent.payCad) mism.push(`amount ${args.payCad} CAD != asked ${intent.payCad} CAD`);
      }
      if (mism.length) return `Refused: ${action} args do not match the owner's ask (${[...new Set(mism)].join('; ')}). Nothing was quoted. Re-call with the exact coin and CAD amount from the ask.`;
    }
  }
  if (action === 'price' || action === 'cc_compare' || action === 'buy_calc' || action === 'cc_plan') {
    const coin = String(args.coin || '').toUpperCase();
    if (!coin) return `Missing coin: ${action} needs an explicit coin. No BTC default was assumed and no numbers were guessed.`;
    const payCad = Number(args.payCad);
    if (action !== 'price' && (!Number.isFinite(payCad) || payCad <= 0)) return `Missing amount: ${action} needs payCad (CAD amount the owner wants to spend). No default amount was assumed and no numbers were guessed.`;
    // Model-supplied price is never a quote: always fetch live.
    const live = await fetchPrices([coin], { fetchImpl: ctx.fetchImpl || globalThis.fetch });
    if (!live.ok) return `Live price failed: ${live.error}. No numbers guessed; retry or web_search a price with source+time.`;
    const priceCad = live.prices[coin]?.cad;
    if (action === 'price') return `${coin} $${priceCad} CAD${live.prices[coin]?.usd ? ` / $${live.prices[coin].usd} USD` : ''} (${live.source} @ ${live.fetchedAt})`;
    if (action === 'cc_compare') return formatProviderRanking(rankProviders({ coin, payCad, priceCad }), { coin, payCad, priceCad, source: live.source, fetchedAt: live.fetchedAt });
    const calc = buyCalc({ payCad, priceCad, providerFeePct: args.providerFeePct, fixedFeeCad: args.fixedFeeCad, spreadPct: args.spreadPct, networkFeeCoin: args.networkFeeCoin, minFeeCad: args.minFeeCad ?? null, coin });
    if (action === 'buy_calc') return formatBuyCalc(calc, `spot ${live.source} @ ${live.fetchedAt}`) + '\nEstimate only: fees were supplied in the tool call, not fetched from the provider; receive amount is not exact until a live provider quote confirms those fees.';
    return buyPlan({ provider: args.provider || 'chosen provider', coin, payCad, address: args.address, network: args.network, calc: calc.ok ? calc : null, domain: args.domain }) + (calc.ok ? '' : `\nFee calc refused: ${calc.error}`)
      + '\nEstimate only: fees were supplied in the tool call, not fetched from the provider; receive amount is not exact until a live provider quote confirms those fees.'
      + ((Number(args.providerFeePct || 0) === 0 && Number(args.fixedFeeCad || 0) === 0 && Number(args.spreadPct || 0) === 0) ? '\nWARNING: all-zero fees/spread supplied — unverified, real card providers charge fees/spread.' : '');
  }
  if (action === 'validate_coin_address') {
    const v = validateCoinAddress(args.coin, args.address, args.network);
    return v.ok ? `${v.coin} address ${v.address} (${v.short}) valid${v.network ? ` on ${v.network}` : ''}${v.checksum ? ` (${v.checksum})` : ''}.${v.warnings?.length ? ` WARNINGS: ${v.warnings.join(' ')}` : ''} Eyeball first/last characters against the wallet.` : `Invalid: ${v.error}`;
  }
  if (action === 'check_domain') {
    const d = checkOfficialDomain(args.domain || '');
    return d.ok ? `Official: ${d.host} is ${d.provider}.` : `WARNING: ${d.warning || d.error}`;
  }
  if (action === 'compare_quotes') return formatQuoteComparison(compareQuotes(args.quotes, {
    fetchedEvidence: Array.isArray(ctx.fetchedEvidence) ? ctx.fetchedEvidence : null,
  }));
  if (action === 'validate_address') {
    const r = validateAddress(args.address);
    return r.ok
      ? `Address ${r.address} (${r.short}), checksum: ${r.checksum}${r.zero ? ', ZERO address (burn)' : ''}. Eyeball first/last characters against the wallet and confirm the chain matches the coin before any send.`
      : `Invalid address: ${r.error}`;
  }
  if (action === 'check_address') {
    if (!args.chain && !args.network) return 'Missing chain: check_address needs an explicit chain/network. No ethereum default was assumed.';
    const r = await checkAddress({ address: args.address, rpcUrl: args.rpcUrl, chain: args.chain || args.network, fetchImpl: ctx.fetchImpl || globalThis.fetch, env: ctx.env || process.env, config: ctx.config || null, rpcMap: ctx.rpcMap || ctx.rpcUrls || null });
    return r.ok
      ? `${r.address} (${r.short}) chainId ${r.chainId} block ${r.block}: balance ${r.balance} (native, ${r.balanceWei} wei), nonce ${r.nonce}, gas ${r.gasPriceGwei} gwei. Source ${r.source} @ ${r.checkedAt}.${r.explorerUrl ? ` Explorer: ${r.explorerUrl}` : ''} ${r.note}`
      : r.error;
  }
  if (action === 'token_balance') {
    const r = await tokenBalance({
      address: args.address, token: args.token || args.contract || args.tokenAddress,
      chain: args.chain || args.network || 'ethereum', decimals: args.decimals,
      rpcUrl: args.rpcUrl, fetchImpl: ctx.fetchImpl || globalThis.fetch,
      env: ctx.env || process.env, config: ctx.config || null, rpcMap: ctx.rpcMap || ctx.rpcUrls || null,
    });
    if (!r.ok) return `ERC-20 balance failed: ${r.error}`;
    return `${r.address} (${r.short}) ${r.symbol ? `${r.symbol} ` : ''}ERC-20 token ${r.token} on ${r.chain} (chainId ${r.chainId}): balance ${r.balance} (raw ${r.balanceRaw}, decimals ${r.decimals}). Source ${r.source} @ ${r.checkedAt}.${r.explorerUrl ? ` Explorer: ${r.explorerUrl}.` : ''} ${r.note}`;
  }
  if (action === 'spl_balance') {
    const r = await splTokenBalance({
      address: args.address, mint: args.mint || args.token || args.contract,
      chain: args.chain || args.network || 'solana', decimals: args.decimals,
      rpcUrl: args.rpcUrl, fetchImpl: ctx.fetchImpl || globalThis.fetch,
      env: ctx.env || process.env, config: ctx.config || null, rpcMap: ctx.rpcMap || ctx.rpcUrls || null,
    });
    if (!r.ok) return `SPL balance failed: ${r.error}`;
    return `${r.address} SPL token ${r.mint} on ${r.chain}: balance ${r.balance} (raw ${r.balanceRaw}, decimals ${r.decimals}, ${r.accounts} token account${r.accounts === 1 ? '' : 's'}). Source ${r.source} @ ${r.checkedAt}. ${r.note}`;
  }
  if (action === 'sol_balance') {
    const r = await solBalance({
      address: args.address, chain: args.chain || args.network || 'solana',
      rpcUrl: args.rpcUrl, fetchImpl: ctx.fetchImpl || globalThis.fetch,
      env: ctx.env || process.env, config: ctx.config || null, rpcMap: ctx.rpcMap || ctx.rpcUrls || null,
    });
    if (!r.ok) return `SOL balance failed: ${r.error}`;
    return `${r.address} on ${r.chain}: balance ${r.balance} SOL (${r.lamports} lamports)${r.slot !== null && r.slot !== undefined ? ` at slot ${r.slot}` : ''}. Source ${r.source} @ ${r.checkedAt}. ${r.note}`;
  }
  if (action === 'btc_balance') {
    const r = await btcBalance({
      address: args.address, chain: args.chain || args.network || 'bitcoin',
      rpcUrl: args.rpcUrl, fetchImpl: ctx.fetchImpl || globalThis.fetch,
      env: ctx.env || process.env, config: ctx.config || null, rpcMap: ctx.rpcMap || ctx.rpcUrls || null,
    });
    if (!r.ok) return `BTC balance failed: ${r.error}`;
    return `${r.address} on ${r.chain}: balance ${r.balance} BTC (${r.balanceSats} sats${r.unconfirmedSats !== '0' ? `, unconfirmed ${r.unconfirmed} BTC` : ''}, ${r.txCount} tx). Source ${r.source} @ ${r.checkedAt}. ${r.note}`;
  }
  if (action === 'tx_status') {
    const r = await txStatus({
      txHash: args.txHash || args.hash, chain: args.chain || args.network || 'ethereum',
      rpcUrl: args.rpcUrl, fetchImpl: ctx.fetchImpl || globalThis.fetch,
      env: ctx.env || process.env, config: ctx.config || null, rpcMap: ctx.rpcMap || ctx.rpcUrls || null,
    });
    if (!r.ok) return `Transaction status failed: ${r.error}`;
    return `${r.txHash} on ${r.chain} (chainId ${r.chainId}): status ${r.status}${r.confirmed ? `, block ${r.blockNumber}, confirmations ${r.confirmations}` : ', pending (no receipt yet)'}${r.gasUsed ? `, gasUsed ${r.gasUsed}` : ''}${r.from ? `, from ${r.from}` : ''}${r.to ? `, to ${r.to}` : ''}. Source ${r.source} @ ${r.checkedAt}.${r.explorerUrl ? ` Explorer: ${r.explorerUrl}.` : ''} ${r.note}`;
  }
  if (action === 'tx_receipt') {
    const r = await txReceipt({
      txHash: args.txHash || args.hash, chain: args.chain || args.network || 'ethereum',
      rpcUrl: args.rpcUrl, fetchImpl: ctx.fetchImpl || globalThis.fetch,
      env: ctx.env || process.env, config: ctx.config || null, rpcMap: ctx.rpcMap || ctx.rpcUrls || null,
    });
    if (!r.ok) return `Transaction receipt failed: ${r.error}`;
    return `${r.txHash} on ${r.chain} (chainId ${r.chainId}): status ${r.status}, block ${r.blockNumber}, confirmations ${r.confirmations}, gasUsed ${r.gasUsed ?? 'n/a'}, cumulativeGasUsed ${r.cumulativeGasUsed ?? 'n/a'}, effectiveGasPrice ${r.effectiveGasPrice ?? 'n/a'}, logs ${r.logsCount}${r.contractAddress ? `, contractAddress ${r.contractAddress}` : ''}${r.from ? `, from ${r.from}` : ''}${r.to ? `, to ${r.to}` : ''}. Source ${r.source} @ ${r.checkedAt}.${r.explorerUrl ? ` Explorer: ${r.explorerUrl}.` : ''} ${r.note}`;
  }
  if (action === 'preview_tx') {
    const ownerConfirmation = ctx.ownerMainnetConfirmation ?? ctx.ownerConfirmation ?? process.env.TERMUX_CODE_MAINNET_CONFIRM ?? null;
    const safeArgs = { ...args };
    delete safeArgs.ownerConfirmation;
    delete safeArgs.ownerToken;
    delete safeArgs.ownerConfirm;
    delete safeArgs.mainnetConfirm;
    const r = buildTxPreview({ ...safeArgs, ...(ownerConfirmation ? { ownerConfirmation } : {}) });
    if (!r.ok) return `Preview refused: ${r.error}`;
    return [
      `Unsigned tx preview (${r.network} ${r.chain}, chainId ${r.chainId}):`,
      `to ${r.summary.toShort} checksum ${r.summary.checksum}; value ${r.summary.value}; gas ceiling ${r.summary.gasCeiling}; worst-case total ${r.summary.worstCaseTotal}; call ${r.summary.call}` +
        (r.summary.spender ? `; spender ${r.summary.spender}` : '') +
        (r.summary.tokenAmountRaw ? `; token amount (raw) ${r.summary.tokenAmountRaw}` : ''),
      ...(r.warnings.length ? [`WARNINGS: ${r.warnings.join(' ')}`] : []),
      `gas price source ${r.summary.gasSource ?? 'not labelled'} @ ${r.summary.gasCheckedAt ?? 'no time'}`,
      `unsignedTx ${JSON.stringify(r.unsignedTx)}`,
      r.next,
    ].join('\n');
  }
  if (action === 'cc_run' || action === 'cc_verify') {
    const { runCcScript, verifyLanding, ownerCandidateHandleFromPrompt } = await import('./cc-script.mjs');
    if (action === 'cc_verify') {
      const v = await verifyLanding({ coin: args.coin, address: args.address, txHash: args.txHash, network: args.network, expectedAmount: args.expectedAmount ?? null, notBefore: args.notBefore ?? null, fetchImpl: ctx.fetchImpl || globalThis.fetch });
      if (v.verified) { v.verified = false; v.evidence = 'landing-only'; v.evidenceNote = 'landing proof only: expectedAmount/notBefore were supplied in this tool call, not bound to a checkpointed quote, so this does not by itself prove this tx was the card buy; no receipt issued here'; }
      return JSON.stringify(v, null, 2);
    }
    // Bind model args to the owner's ask: a substituted amount,
    // coin or address must never prepare a REAL plan.
    if (ctx.userPrompt) {
      const { parseCcIntent, ccModeFromPrompt } = await import('./cc-script.mjs');
      const intent = parseCcIntent(ctx.userPrompt);
      // REAL with null/ambiguous intent, or from a subagent prompt
      // (model-authored ask), binds nothing: refuse, never let
      // model args choose coin/amount/address/network for real.
      // Verify-only intent binds via signed-checkpoint resolution
      // instead of parser-extracted buy fields; ambiguous (illicit)
      // and subagent verify asks still refuse.
      if (ccModeFromPrompt(ctx.userPrompt) === 'real'
        && (ctx.isSubagent === true || !intent || intent.ambiguous
          || (!intent.verifyOnly && (!intent.coin || !intent.payCad || !intent.address || !intent.network)))) {
        // Missing extraction = free model choice (200 USD/bucks/no
        // address became REAL $9999 to invented address). REAL
        // requires parser-extracted coin+CAD+address+network.
        const missing = !intent ? 'no parsed intent'
          : [['coin', intent.coin], ['exact CAD amount', intent.payCad],
            ['own-wallet address', intent.address], ['network', intent.network]]
            .filter(([, v]) => !v).map(([k]) => k).join(', ');
        return `Refused: REAL cc_run needs the owner's own unambiguous ask naming ${missing || 'one coin, one exact CAD amount, own-wallet address, network'}${intent?.reasons?.length ? `: ${intent.reasons.join('; ')}` : ''}. Nothing was prepared; model args never fill these in.`;
      }
      if (intent && !intent.ambiguous) {
        const mism = [];
        if (intent.coin && args.coin && String(args.coin).toUpperCase() !== intent.coin) mism.push(`coin ${args.coin} != asked ${intent.coin}`);
        if (intent.payCad && Number(args.payCad) !== intent.payCad) mism.push(`amount ${args.payCad} CAD != asked ${intent.payCad} CAD`);
        if (intent.address && args.address && String(args.address).toLowerCase() !== intent.address.toLowerCase()) mism.push('destination address differs from the address in the ask');
        if (intent.network && args.network && String(args.network).toLowerCase() !== intent.network) mism.push(`network ${args.network} != asked ${intent.network}`);
        if (mism.length) return `Refused: cc_run args do not match the owner's ask (${mism.join('; ')}). Nothing was prepared. Re-call with the exact coin, CAD amount, own-wallet address and network from the ask.`;
      }
    }
    const ownerConfirmation = ctx.ownerLiveConfirmation ?? ctx.ownerConfirmation ?? process.env.TERMUX_CODE_CC_LIVE_CONFIRM ?? null;
    // Whitelist: model args taskId/resume/checkpoint/verifyTx are
    // dropped — checkpoint identity and landing verification are
    // harness-owned, never model-supplied.
    const safeCc = { coin: args.coin, payCad: args.payCad, address: args.address, network: args.network,
      // swapTo unbound model choice dropped; preferDirect capped.
      swapTo: undefined,
      preferDirectWithinPct: Math.min(2, Math.max(0, Number(args.preferDirectWithinPct) || 0)) || undefined,
      live: args.live === true };
    const out = await runCcScript(safeCc, { fetchImpl: ctx.fetchImpl, stateDir: ctx.stateDir, ownerConfirmation, userPrompt: ctx.userPrompt ?? '', verifyTx: ctx.verifyTx || null, verifyAddress: ctx.verifyAddress || null, candidateHandle: ctx.candidateHandle || (ctx.isSubagent === true ? null : ownerCandidateHandleFromPrompt(ctx.userPrompt || '')) });
    return out.ok ? `${out.text}\ncheckpoint: ${out.checkpoint} · elapsed ${out.plan.elapsedMs}ms${out.landing ? `\nlanding: ${JSON.stringify(out.landing)}` : ''}${out.wealthEvidence?.length ? `\nwealthEvidence: ${JSON.stringify(out.wealthEvidence)}` : ''}` : out.error;
  }
  if (action === 'exchange_demo') {
    const payCad = Number(args.payCad);
    if (!Number.isFinite(payCad) || payCad <= 0) return 'Missing amount: exchange_demo needs payCad (paper CAD amount). No default amount was assumed.';
    const { Exchange } = await import('./exchange/engine.mjs');
    const ex = new Exchange({ mode: 'paper' });
    const livePrices = await ex.refreshPrices(['BTC', 'ETH', 'SOL'], { fetchImpl: ctx.fetchImpl || globalThis.fetch });
    if (!livePrices.ok || !(livePrices.prices?.BTC?.cad > 0)) return `Paper exchange refused: live BTC price unavailable (${livePrices.error || 'missing BTC'}). No stale fallback price was used.`;
    const btc = livePrices.prices.BTC.cad;
    ex.deposit('j', 'CAD', '10000'); ex.deposit('maker', 'BTC', '1'); ex.deposit('j', 'ETH', '10');
    ex.placeOrder('maker', 'BTC/CAD', { side: 'sell', type: 'limit', qty: '0.05', price: String(Math.round(btc * 1.001)) });
    const buy = ex.placeOrder('j', 'BTC/CAD', { side: 'buy', type: 'market', quoteBudget: String(payCad) });
    ex.addLiquidity('j', 'ETH/CAD', '5', '5000');
    const swap = ex.swap('j', 'ETH/CAD', 'buy', String(payCad));
    return JSON.stringify({ mode: 'paper', livePrices: livePrices.ok ? livePrices.prices : livePrices.error, buy: { order: buy.order, trades: buy.trades }, swap: { amountOut: swap.amountOut, fee: swap.fee, impactPct: swap.priceImpactPct }, dashboard: ex.dashboard('j') }, null, 2);
  }
  if (action === 'receipt_record') {
    const { appendReceipt } = await import('./cc-script.mjs');
    const rec = receiptRecord({
      provider: args.provider, coin: args.coin, payCad: args.payCad,
      receiveCoin: args.receiveCoin, txHash: args.txHash, explorerUrl: args.explorerUrl,
      source: args.source || null, quotedAt: args.quotedAt || null,
      feeCad: args.feeCad, priceCad: args.priceCad, address: args.address || null,
      note: args.note,
    });
    const file = await appendReceipt(rec, { dir: ctx.stateDir });
    return `Receipt saved (${rec.evidence === 'live' ? 'live tx/explorer proof' : 'unverified — no tx hash/explorer proof yet'}): ${file}\n${JSON.stringify(rec, null, 2)}`;
  }
  if (action === 'receipts_list') {
    const { listReceipts } = await import('./cc-script.mjs');
    const rows = await listReceipts({ dir: ctx.stateDir, limit: args.limit || 20 });
    if (!rows.length) return 'No receipts recorded yet. A receipt is logged after landing verification or via receipt_record.';
    return rows.map((r) => `${r.at} · ${r.provider || 'provider?'} · $${r.payCad} CAD -> ${r.receiveCoin} ${r.coin} · evidence ${r.evidence}${r.txHash ? ` · tx ${r.txHash}` : ''}${r.explorerUrl ? ` · ${r.explorerUrl}` : ''} · source ${r.source || 'none'} @ ${r.quotedAt || 'no time'}`).join('\n');
  }
  if (action === 'wealth_report') {
    return wealthReportLines({ realEvidence: ctx.verifiedWealthEvidence || [], paperEvidence: args.paperEvidence }).join('\n'); // model realEvidence args are never evidence
  }
  return 'money needs an action: cc_run, cc_verify, exchange_demo, cc_compare, cc_plan, price, buy_calc, validate_coin_address, check_domain, compare_quotes, validate_address, check_address, token_balance, spl_balance, sol_balance, btc_balance, tx_status, tx_receipt, preview_tx, testnet_send, wealth_report, receipt_record or receipts_list.';
}
