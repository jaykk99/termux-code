/**
 * Finish check for money reports.
 *
 * A money report must say what it checked: list the input values and sources
 * it used, and never state a balance, price or gas figure that is not in the
 * prompt data or read from a real source (a tool result or fetched page).
 * Derived values are allowed only when the line labels them computed.
 */
import { parseExact, roundUnits, addUnits, subUnits, mulUnits, divUnits } from './exact-decimal.mjs';
import { foldDigits, spelledNumbersIn } from './grounding.mjs';
const TOPIC_RE = /\b(?:wallet|wallets|balance|balances|swap|swaps|transfer|transfers|gas|fees?|fiat|currenc(?:y|ies)|exchange\s+rate|conversion|portfolio|price|prices|wealth|invoice|invoices|subscription|revenue|holdings?|net\s+worth|crypto|bitcoin|ethereum|btc|eth|usdc|usdt|sol|card|cash|funds?|money)\b/i;
const REPORT_RE = /\b(?:write|create|make|produce|generate|draft|prepare|give|show|provide|calculate|convert|summarize|summarise|list)\b[^\n]{0,80}\b(?:report|summary|statement|quote|plan|conversion|breakdown)\b|\b(?:wallet|balance|swap|transfer|fiat|portfolio|wealth|invoice|subscription|revenue)\s+(?:report|summary|statement|quote|plan|conversion|breakdown)\b|\bhow\s+much\b[^\n]{0,60}\b(?:money|crypto|balance|wealth|have)\b/i;
const CODE_FILE_RE = /\b(?:build|write|create|implement|add|fix|refactor|code)\b[^\n]{0,60}\.(?:js|mjs|cjs|ts|tsx|jsx|py|rb|go|rs|java|php|sh|html|css)\b/i;
const REPORT_ARTIFACT_RE = /\.(?:md|txt|json|csv|html|xlsx)\b/i;
const UNIT_RE = 'USDC|USDT|WBTC|USD|CAD|EUR|GBP|AUD|JPY|ETH|BTC|SOL|DAI|POL|BNB|gwei|gas|%';
const NUMBER_TOKEN_RE = /(?<![A-Za-z0-9_.])-?\$?\s*\d[\d,]*(?:\.\d+)?/g;
const FIGURE_RE = new RegExp(`(-\\$\\s*|\\$\\s*|-)?(\\d[\\d,]*(?:\\.\\d+)?)([kKmMbB])?(?:\\s*(${UNIT_RE}))?`, 'gi');
const COMPUTED_RE = /\b(?:computed|calculated|derived|worst-case)\b/i;
const UNVERIFIED_RE = /\b(?:unverified|not\s+(?:yet\s+)?verified|estimated?|assumed|from\s+memory|guess(?:ed)?|unknown|not\s+checked|did\s+not\s+check|without\s+(?:a\s+)?(?:source|check|reading)|no\s+(?:live\s+)?(?:source|evidence|check))\b/i;
const BALANCE_RE = /\bbalances?\b/i;

/** True when the prompt asks for a money report/quote/plan/calculation. */
export function isMoneyReportTask(prompt) {
  const text = String(prompt ?? '');
  // A huge build spec mentioning money/card incidentally is a code
  // task, not a money report (HookWatch 100k regression).
  if (text.length > 8000 && /\b(?:build|implement|design)\b/i.test(text.slice(0, 500))
    && !/\b(?:wallet|balance|wealth|invoice)\b[^\n]{0,60}\.(?:md|txt|csv|html)\b/i.test(text.slice(0, 500))) return false;
  if (!TOPIC_RE.test(text)) return false;
  const artifact = REPORT_ARTIFACT_RE.test(text);
  // A task that only builds a program file (for example a price fetcher) is
  // not a money report task, even if its prose says "report the BTC price".
  if (CODE_FILE_RE.test(text) && !artifact) return false;
  return artifact || REPORT_RE.test(text) || /\b(?:summarize|summarise|list|show)\b[^\n]{0,60}\b(?:wallet|balances?|portfolio|fees?|prices?)\b/i.test(text);
}

const ACTION_RE = /\b(?:swap|send|transfer|cashout|cash\s+out|withdraw|deposit|buy|sell|approve|bridge|purchase|convert|move|pay)\b/i;
const MONEY_ASSET_RE = /\b(?:eth|btc|usdc|usdt|sol|solana|bitcoin|ethereum|wallet|coin|cash)\b|\bcrypto\s+(?:currency|wallet|exchange|coin|token)\b|0x[0-9a-f]{6,}/i;
const TECH_CRYPTO_RE = /\bnode:crypto\b|\bcrypto\.(?:createHash|createHmac|timingSafeEqual|randomBytes|randomUUID|subtle|webcrypto|getRandomValues|createCipheriv|createDecipheriv)\b|\b(?:require\(\s*['"]crypto['"]\s*\)|from\s+['"]crypto['"])\b/gi;
const FINANCE_ACTION_RE = /\b(?:(?:swap|send|transfer|cashout|cash\s+out|withdraw|deposit|buy|sell|approve|bridge|purchase|convert|move|pay)\b[^.\n]{0,45}\b(?:eth|btc|usdc|usdt|sol|solana|bitcoin|ethereum|wallet|address|coin|crypto|cash|usd|cad)\b|\b(?:eth|btc|usdc|usdt|sol|solana|bitcoin|ethereum|wallet|address|coin|crypto|cash|usd|cad)\b[^.\n]{0,45}\b(?:swap|send|transfer|cashout|cash\s+out|withdraw|deposit|buy|sell|approve|bridge|purchase|convert|move|pay)\b|\b(?:swap|send|transfer|cashout|withdraw|deposit|buy|sell|approve|bridge|purchase|convert|move|pay)\s+\d)/i;

/** True when the prompt asks to move money, not only to write a report. */
export function isMoneyActionTask(prompt) {
  const raw = String(prompt ?? '');
  if (raw.length > 8000 && /\b(?:build|implement|design)\b/i.test(raw.slice(0, 500))) return false;
  const text = raw.replace(TECH_CRYPTO_RE, ' ');
  if (!ACTION_RE.test(text) || !(TOPIC_RE.test(text) || MONEY_ASSET_RE.test(text))) return false;
  const artifact = REPORT_ARTIFACT_RE.test(text);
  if (CODE_FILE_RE.test(text) && !artifact && !/\b(?:swap|send|transfer|buy|purchase|convert|move|pay)\b[^\n]{0,40}\b\d/i.test(text) && !/0x[0-9a-f]{40}/i.test(text)) return false;
  // A code build that mentions sending webhooks or crypto libraries is not a
  // money action; require an action near a money asset/amount or a report ask.
  if (!artifact && !FINANCE_ACTION_RE.test(text)) return false;
  return true;
}

/** A money plan/action may not say ready until address, balance and preview
 *  checks are present in the reply/report and backed by tool sources. */
export function checkMoneyActionReadiness({ prompt = '', report = '', reports = null, sources = '' } = {}) {
  if (!isMoneyActionTask(prompt)) return { ok: true, issues: [], required: false };
  const texts = Array.isArray(reports)
    ? reports.map((r) => (typeof r === 'string' ? r : `${r?.path ? `# ${r.path}\n` : ''}${r?.text ?? ''}`))
    : [String(report ?? '')];
  const body = texts.filter((t) => String(t).trim()).join('\n');
  const sourceText = credibleSources(sources);
  const issues = [];
  if (!/\bpreview\b/i.test(body)) {
    issues.push(issue('money-action-missing-preview', 0, 'money action plan must include an unsigned preview (to, value, gas ceiling, worst case) before saying ready'));
  }
  if (!/\baddress(?:es)?\b/i.test(body) && !/0x[0-9a-f]{40}\b/i.test(body)) {
    issues.push(issue('money-action-missing-address', 0, 'money action plan must name the destination address and validate it before saying ready'));
  }
  if (!/\bbalance(?:s)?\b/i.test(body)) {
    issues.push(issue('money-action-missing-balance', 0, 'money action plan must include a balance check before saying ready'));
  }
  if (!sourceText) {
    issues.push(issue('money-action-missing-source', 0, 'money action plan must cite live tool results (address, balance, preview) with a real source, time or block'));
  } else {
    if (!/\b(?:preview_tx|preview|worst[- ]case|gas\s*(?:ceiling|estimate))\b[^\n]{0,80}\d/i.test(sourceText)) {
      issues.push(issue('money-action-unbacked-preview', 0, 'the preview step is not backed by a money tool result in this run'));
    }
    if (!/\b(?:validate_(?:coin_)?address|check_address|checksum|eip[- ]?55)\b/i.test(sourceText) && !/0x[0-9a-f]{40}\b/i.test(sourceText)) {
      issues.push(issue('money-action-unbacked-address', 0, 'the address check is not backed by a validation tool result in this run'));
    }
    if (!/\bbalance(?:s)?\b[^\n]{0,60}\d/i.test(sourceText)) {
      issues.push(issue('money-action-unbacked-balance', 0, 'the balance check is not backed by a balance tool result in this run'));
    }
    // Binding, not keywords: negation never counts as a check, every
    // destination address must be validated, and every amount/gas/
    // worst-case figure in the plan must appear in tool sources.
    if (/\b(?:no|not|never|missing|skipped|without)\b[^\n]{0,30}\b(?:preview|balance\s+check|address\s+check|checked)\b|\b(?:preview|balance|address)\b[^\n]{0,20}\b(?:not\s+checked|missing|skipped|not\s+done)\b/i.test(body)) {
      issues.push(issue('money-action-negated-check', 0, 'the plan says a preview/balance/address check was not done; readiness requires the checks actually run'));
    }
    for (const addr of body.match(/0x[0-9a-f]{40}\b/gi) || []) {
      if (!sourceText.toLowerCase().includes(addr.toLowerCase())) {
        issues.push(issue('money-action-address-mismatch', 0, 'a plan address does not match any validated address in tool sources'));
        break;
      }
    }
    const sourceFigs = new Set(figureTokens(sourceText));
    for (const line of body.split(/\r?\n/)) {
      if (!/\b(?:send|swap|transfer|value|amount|gas\s+ceiling|worst[- ]case|ready)\b/i.test(line)) continue;
      for (const f of figuresWithUnit(line)) {
        if (f.unit && !sourceFigs.has(f.value)) {
          issues.push(issue('money-action-amount-mismatch', 0, `plan figure ${f.value} ${f.unit} is not bound to any preview/balance tool source figure`));
        }
      }
    }
    const balM = /\bbalance(?:s)?\b[^\n]{0,40}?(\d[\d,]*(?:\.\d+)?)\s*(ETH|BTC|SOL|USDC|USDT|USD|CAD)?/i.exec(sourceText);
    const worstM = /\bworst[- ]case\b[^\n]{0,40}?(\d[\d,]*(?:\.\d+)?)\s*(ETH|BTC|SOL|USDC|USDT|USD|CAD)?/i.exec(body);
    if (balM && worstM && (!balM[2] || !worstM[2] || balM[2].toUpperCase() === worstM[2].toUpperCase())) {
      const bal = parseExact(canonicalNumber(balM[1]) || '0');
      const worst = parseExact(canonicalNumber(worstM[1]) || '0');
      if (bal !== null && worst !== null && bal < worst) {
        issues.push(issue('money-action-insufficient-balance', 0, 'checked balance is below the plan worst-case total'));
      }
    }
  }
  return { ok: issues.length === 0, issues, required: true };
}

function stripNoise(text) {
  return foldDigits(text)
    .replace(/https?:\/\/[^\s)\]>]+/gi, ' ')
    .replace(/\b0x[0-9a-fA-F]{8,}\b/g, ' ')
    .replace(/\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z?)?/g, ' ')
    .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, ' ');
}

/** Canonical exact decimal token: "2,500.1000" -> "2500.1". */
export function canonicalNumber(token) {
  let s = String(token ?? '').trim().replace(/,/g, '');
  let sign = '';
  if (s.startsWith('-')) { sign = '-'; s = s.slice(1); } else if (s.startsWith('+')) s = s.slice(1);
  if (!/^\d+(?:\.\d+)?$/.test(s)) return null;
  let [whole, frac = ''] = s.split('.');
  whole = whole.replace(/^0+(?=\d)/, '');
  frac = frac.replace(/0+$/, '');
  const body = `${whole}${frac ? `.${frac}` : ''}`;
  return sign && body !== '0' ? `-${body}` : body;
}

function numericTokens(text) {
  const out = [...spelledNumbersIn(text, { min: 0 })];
  for (const m of stripNoise(text).replace(/^\s*[-*]\s+/gm, '').matchAll(NUMBER_TOKEN_RE)) {
    const value = canonicalNumber(m[0].replace(/[$\s]/g, ''));
    if (value !== null) out.push(value);
  }
  return out;
}

function scaledValue(raw, token, suffix) {
  const base = canonicalNumber((/^\s*-/.test(raw) ? '-' : '') + token.replace(/,$/, ''));
  if (base === null || !suffix) return base;
  const mult = { k: '1000', m: '1000000', b: '1000000000' }[suffix.toLowerCase()];
  const scaled = mulUnits(parseExact(base), parseExact(mult));
  // formatExact-free canonical: strip via Number only for integers < 2^53, else keep base
  const asNum = Number(scaled) / 1e18;
  return Number.isSafeInteger(asNum) ? String(asNum) : base;
}
function figureTokens(line) {
  const clean = stripNoise(line).replace(/^\s*(?:#{1,6}\s*)?(?:[-*]\s+|\d+[.)]\s+)/, '');
  const out = [];
  for (const m of clean.matchAll(FIGURE_RE)) {
    const raw = m[0];
    const token = m[2];
    const hasDot = token.includes('.');
    const hasComma = token.includes(',');
    const hasUnit = Boolean(m[4]);
    const hasCurrency = /^\s*\$\s*/.test(raw);
    if (!hasDot && !hasComma && !hasUnit && !hasCurrency && !m[3]) continue;
    const value = scaledValue(raw, token, m[3]);
    if (value !== null) out.push(value);
  }
  return out;
}

/** Money input figures a prompt gives the report (balances, prices, rates, fees, gas). */
export function moneyInputNumbers(prompt) {
  const out = new Set();
  for (const line of String(prompt ?? '').split(/\r?\n/)) {
    const clean = stripNoise(line);
    for (const m of clean.matchAll(FIGURE_RE)) {
      const token = m[2];
      const hasDot = token.includes('.');
      const hasComma = /^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(token);
      const hasUnit = Boolean(m[4]);
      const hasCurrency = /\$/.test(m[0]);
      // Plain integers count only when labelled as a money value
      // ("pay: 200", "amount = 50"). A bare count/year in the prompt
      // ("write 3 reports", "in 2026") must not whitelist $3/$2026.
      const labelled = /(?:balance|price|fee|amount|pay|total|quote|rate|gas|value|cost|charged|receive[ds]?|subtotal)\s*(?::|=|is|of)?\s*\$?\s*$/i
        .test(clean.slice(0, m.index));
      if (!hasDot && !hasComma && !hasUnit && !hasCurrency && !m[3] && !labelled) continue;
      const value = scaledValue(m[0], token, m[3]);
      if (value !== null) out.add(value);
    }
  }
  return [...out];
}

function issue(kind, line, message) {
  return { kind, line, message };
}

/** Structured source allowlist: only known live-data tool kinds can
 *  whitelist live figures. Raw strings, unknown kinds, authored,
 *  bash, read, search and browser output are never a money source:
 *  a marker word ("source:") in printf output laundered invented
 *  balances when sources arrived as plain tool-message strings. */
const MONEY_SOURCE_KIND_RE = /^(?:fetch|money(?:[_ -].*)?|cc(?:[_ -].*)?|wallet(?:[_ -].*)?|price(?:[_ -].*)?|rpc|explorer|check_address|preview_tx)$/i;
function credibleSources(sources) {
  if (!sources) return '';
  const parts = Array.isArray(sources) ? sources : [sources];
  const out = [];
  for (const part of parts) {
    if (!part || typeof part !== 'object') continue;
    const kind = String(part.kind ?? '');
    if (!MONEY_SOURCE_KIND_RE.test(kind)) continue;
    if (part.authored === true) continue;
    // Expired evidence never resurrects as a live money source.
    const atMs = Number(part.at ?? part.fetchedAtMs ?? (part.fetchedAt ? Date.parse(part.fetchedAt) : NaN));
    const ttlMs = Number(part.ttlMs);
    if (Number.isFinite(atMs) && Number.isFinite(ttlMs) && ttlMs > 0 && Date.now() - atMs > ttlMs) continue;
    const url = String(part.url ?? part.source ?? '');
    // Fetch evidence needs a real http(s) source URL; a bare kind
    // label with no origin is not a source. Example/local hosts are
    // never live money evidence.
    if (/^fetch$/i.test(kind) && !/^https?:\/\//i.test(url)) continue;
    if (/^https?:\/\/(?:[^/]*\.)?(?:example\.(?:com|org|net)|localhost|127\.0\.0\.1)(?::\d+)?(?:\/|$)/i.test(url)) continue;
    let text = String(part.evidenceText ?? part.text ?? '');
    // Authored-token taint: numbers the model itself supplied into a
    // tool echo (compare_quotes/preview_tx args) are not evidence,
    // even when the ledger kept them in evidenceText.
    const tainted = new Set([...(part.authoredTokens || []), ...(part.taintedTokens || [])].map((t) => canonicalNumber(String(t).replace(/[$,\s]/g, ''))).filter(Boolean));
    if (tainted.size) {
      text = text.replace(/-?\$?\s*\d[\d,]*(?:\.\d+)?/g, (m) => (tainted.has(canonicalNumber(m.replace(/[$,\s]/g, ''))) ? ' ' : m));
    }
    if (!text.trim()) continue;
    out.push(url && /^https?:\/\//i.test(url) ? `${url}\n${text}` : text);
  }
  return out.join('\n');
}

const CRYPTO_UNITS = new Set(['ETH','BTC','SOL','USDC','USDT','WBTC','DAI','POL','BNB']);
const FIAT_UNITS = new Set(['USD','CAD','EUR','GBP','AUD','JPY','$']);
function derivableFrom(token, allowed, { unit = '', unitMap = new Map(), percentValues = new Set(), computedValues = new Set(), roundedLabel = false, displayPlaces = null } = {}) {
  const target = parseExact(token);
  if (target === null) return false;
  const places = Math.min(18, displayPlaces ?? (String(token).split('.')[1] || '').length);
  // Exact at stated precision: rounding only to cents-or-finer, or
  // when the line says rounded. 100/3 -> "33" is a forge, not exact.
  const matches = (units) => (places >= 2 || roundedLabel ? roundUnits(units, places) === target : units === target);
  const entries = [...allowed].slice(-32).map((v) => ({ v, n: parseExact(v) })).filter((e) => e.n !== null);
  const unitsOf = (v) => new Set([...(unitMap.get(v) || [])].map((u) => (u === '$' ? 'USD' : u)).filter(Boolean));
  const resultUnitOk = (op, a, b) => {
    if (!unit) return true;
    const want = unit === '$' ? 'USD' : unit;
    const ua = unitsOf(a.v); const ub = unitsOf(b.v);
    if (op === 'add' || op === 'sub') return ua.has(want) || ub.has(want) || (!ua.size && !ub.size);
    if (op === 'percent') return ua.has(want) || (!ua.size && FIAT_UNITS.has(want));
    // mul/div: crypto result only from crypto scaled by unitless/
    // percent, never crypto x fiat price relabelled as crypto.
    if (CRYPTO_UNITS.has(want)) {
      const cryptoSide = ua.has(want) ? ub : (ub.has(want) ? ua : null);
      if (!cryptoSide) return false;
      return [...cryptoSide].every((u) => u === '%' || u === 'GAS' || u === 'GWEI' || CRYPTO_UNITS.has(u));
    }
    if (FIAT_UNITS.has(want)) return true;
    return ua.has(want) || ub.has(want) || !ua.size || !ub.size;
  };
  const hundred = parseExact('100');
  const one = parseExact('1');
  for (let i = 0; i < entries.length; i += 1) {
    for (let j = 0; j < entries.length; j += 1) {
      const a = entries[i]; const b = entries[j];
      // No self-division/subtraction forge, no doubling a computed
      // value into a chain (100 -> 200 -> 400 -> 800).
      if (i === j && computedValues.has(a.v)) continue;
      const cand = i === j
        ? [['add', addUnits(a.n, b.n)], ['mul', mulUnits(a.n, b.n)]]
        : [['add', addUnits(a.n, b.n)], ['sub', subUnits(a.n, b.n)], ['mul', mulUnits(a.n, b.n)]];
      if (i !== j && b.n !== 0n) cand.push(['div', divUnits(a.n, b.n)]);
      // Percent forms only when b was actually given as a percent.
      if (i !== j && percentValues.has(b.v) && b.n > 0n && b.n <= hundred) {
        const frac = divUnits(b.n, hundred);
        cand.push(['percent', mulUnits(a.n, frac)], ['percent', mulUnits(a.n, subUnits(one, frac))], ['percent', mulUnits(a.n, addUnits(one, frac))]);
        const denom = addUnits(one, frac);
        if (denom !== 0n) cand.push(['percent', divUnits(a.n, denom)]);
      }
      for (const [op, result] of cand) {
        if (matches(result) && resultUnitOk(op, a, b)) return true;
      }
    }
  }
  return false;
}

function figuresWithUnit(line) {
  const clean = stripNoise(line).replace(/^\s*(?:#{1,6}\s*)?(?:[-*]\s+|\d+[.)]\s+)/, '');
  const out = [];
  for (const m of clean.matchAll(FIGURE_RE)) {
    const hasDot = m[2].includes('.'); const hasComma = m[2].includes(',');
    const hasCurrency = /\$/.test(m[0]);
    if (!hasDot && !hasComma && !m[4] && !hasCurrency && !m[3]) continue;
    const value = scaledValue(m[0], m[2], m[3]);
    if (value !== null) out.push({ value, unit: (m[4] || (hasCurrency ? '$' : '')).toUpperCase(), places: (m[2].split('.')[1] || '').length, index: m.index, clean });
  }
  return out;
}


/** Context binding: a figure is bound to the label it was given
 *  under. A $5 fee restated as a $5 balance, a BTC price restated
 *  as a balance, gas restated as fee received: same number, same
 *  unit, invented claim. Nearest label before the figure wins. */
const CONTEXT_LABELS = [
  ['balance', /\bbalances?\b/gi], ['holdings', /\bholdings?\b/gi],
  ['price', /\bprices?\b/gi], ['rate', /\b(?:exchange\s+)?rates?\b/gi],
  ['quote', /\bquotes?\b/gi], ['fee', /\bfees?\b/gi], ['gas', /\bgas\b|maxFeePerGas|feePerGas/gi],
  ['rent', /\brent\b/gi], ['salary', /\b(?:salary|wages?|payroll)\b/gi],
  ['income', /\bincome\b/gi], ['revenue', /\brevenue\b/gi],
  ['profit', /\bprofit\b/gi], ['received', /\breceived\b/gi],
  ['paid', /\bpaid\b/gi], ['deposit', /\bdeposits?\b/gi],
  ['withdrawal', /\bwithdrawals?\b/gi], ['charged', /\bcharged\b/gi],
  ['cost', /\bcosts?\b/gi], ['due', /\bdue\b/gi],
];
const CONTEXT_COMPAT = {
  fee: ['fee', 'gas', 'cost', 'charged'], gas: ['gas', 'fee', 'cost', 'price'],
  cost: ['cost', 'fee', 'gas', 'charged'], charged: ['charged', 'fee', 'cost'],
  balance: ['balance', 'holdings'], holdings: ['holdings', 'balance'],
  price: ['price', 'rate', 'quote', 'gas'], rate: ['rate', 'price', 'quote'],
  quote: ['quote', 'price', 'rate'],
};
function contextBefore(line, index) {
  const head = String(line).slice(0, index ?? String(line).length);
  let best = null; let bestAt = -1;
  for (const [name, re] of CONTEXT_LABELS) {
    re.lastIndex = 0;
    for (const m of head.matchAll(re)) if (m.index > bestAt) { bestAt = m.index; best = name; }
  }
  return best;
}
function periodOf(line) {
  if (/\b(?:per\s+month|monthly|\/\s*mo\b|a\s+month)\b/i.test(line)) return 'month';
  if (/\b(?:per\s+year|yearly|annual(?:ly)?|\/\s*yr\b|a\s+year)\b/i.test(line)) return 'year';
  if (/\b(?:per\s+week|weekly)\b/i.test(line)) return 'week';
  if (/\b(?:per\s+day|daily)\b/i.test(line)) return 'day';
  return null;
}


const ENTITY_STOP = new Set(['Inputs','Checked','Balance','Price','Fee','Gas','Total','Revenue','Profit','Rent','Salary','Income','Deposit','Withdrawal','Amount','Value','Quote','Rate','Cost','Due','Paid','Received','Holdings','Wallet','Report','Summary','Source','Sources','Prompt','Data','January','February','March','April','May','June','July','August','September','October','November','December','Base','Ethereum','Bitcoin','Solana','Testnet','Mainnet']);
function entityBefore(line, index) {
  const head = String(line).slice(0, index ?? String(line).length);
  const out = [];
  const last = (re, fmt) => { let v = null; for (const m of head.matchAll(re)) v = fmt(m); if (v) out.push(v); };
  last(/\b(testnet|mainnet)\b/gi, (m) => `chain:${m[1].toLowerCase()}`);
  last(/\b(BTC|ETH|SOL|USDC|USDT|WBTC)\b/g, (m) => `coin:${m[1]}`);
  last(/\b0x[0-9a-fA-F]{6,}\b/g, (m) => `addr:${m[0].toLowerCase()}`);
  let name = null;
  // Account name only in account position: "Bob balance", "Bob:",
  // "Bob 100 USD" — sentence-start verbs (Swap/Use) are not accounts.
  for (const m of head.matchAll(/\b([A-Z][a-z]{2,})\b(?=\s+(?:balance|price|holdings|account|wallet)\b|\s*:|\s+\d)/g)) {
    if (!ENTITY_STOP.has(m[1])) name = m[1];
  }
  if (name) out.push(`name:${name}`);
  return out;
}

/** Bound total recompute: a total/subtotal over a contiguous list or
 *  table must equal the sum of the same-unit row figures above it.
 *  Expression search must not forge $31 from $10+$20 via a stray 1.
 *  Blocks with subtotal/tax/fee intermediates are skipped (the
 *  derivable check owns those chains, row sum would double count). */
function rowTotalVerdict(lines, i) {
  const line = lines[i];
  if (!/\b(?:grand\s+)?(?:total|subtotal)\b/i.test(line)) return null;
  const figs = figuresWithUnit(line);
  if (!figs.length) return null;
  const total = figs[figs.length - 1];
  const rows = [];
  let blanks = 0;
  for (let j = i - 1; j >= 0 && i - j <= 50; j -= 1) {
    const prev = lines[j];
    // A blank line does not break the block (forge: rows, blank,
    // wrong total). Two blanks or a heading does.
    if (!prev.trim()) { blanks += 1; if (blanks > 1) break; continue; }
    if (/^\s*#{1,6}\s/.test(prev)) break;
    if (/\binputs?\s+(?:checked|used|values?)\b|\bprovenance\b/i.test(prev)) break;
    if (/\b(?:grand\s+)?(?:total|subtotal)\b/i.test(prev)) break;
    const same = figuresWithUnit(prev).filter((f) => f.unit === total.unit);
    if (same.length) {
      const v = same[same.length - 1].value;
      // Tax/fee intermediates add, discount/deposit subtract:
      // modelled in the sum, never a verdict bypass.
      rows.push(/\b(?:discount|deposit|credit|refund)\b/i.test(prev) && !v.startsWith('-') ? `-${v}` : v);
    }
  }
  if (rows.length < 2) return null;
  const sum = rows.map(parseExact).reduce((a, b) => a + b, 0n);
  const target = parseExact(total.value);
  const places = Math.min(18, (total.value.split('.')[1] || '').length);
  // Half a displayed unit, plus half a row unit per decimal row
  // (rows displayed rounded, total from unrounded). Integer rows
  // are exact: $10+$20 total $31 must fail.
  let tolerance = places >= 18 ? 0n : (10n ** BigInt(18 - places)) / 2n;
  for (const row of rows) {
    const rp = (row.split('.')[1] || '').length;
    if (rp > 0 && rp < 18) tolerance += (10n ** BigInt(18 - rp)) / 2n;
  }
  const diff = sum > target ? sum - target : target - sum;
  const ok = diff <= tolerance;
  return { ok, value: total.value, rows: rows.length };
}

/**
 * Check one or more money report texts (deliverable files and/or the final
 * answer). `sources` is the text of real data read this turn: tool results
 * and fetched pages; `prompt` is the user's request and given data.
 * Returns { ok, issues, inputs, provenance }.
 */
export function checkMoneyReport({ prompt = '', report = '', reports = null, sources = '' } = {}) {
  const texts = Array.isArray(reports) ? reports.map((r) => (typeof r === 'string' ? r : `${r?.path ? `# ${r.path}\n` : ''}${r?.text ?? ''}`)) : [String(report ?? '')];
  const body = texts.filter((t) => String(t).trim()).join('\n');
  if (!body.trim()) {
    const required = isMoneyReportTask(prompt) || isMoneyActionTask(prompt);
    return { ok: !required, issues: required ? [issue('money-report-empty', 0, 'money task produced no report; an empty report is not a checked money report')] : [], inputs: moneyInputNumbers(prompt), provenance: false };
  }
  const issues = [];
  const allowed = new Set(moneyInputNumbers(prompt));
  if (/\bgwei\b/i.test(`${prompt}\n${body}`)) { allowed.add('0.000000001'); allowed.add('1000000000'); }
  for (const line of credibleSources(sources).split(/\r?\n/)) {
    for (const value of figureTokens(line)) allowed.add(value);
    // Labelled plain values in a credible source ("balance 2").
    for (const value of moneyInputNumbers(line)) allowed.add(value);
    for (const m of line.matchAll(/\b(?:block|chainid)\s*#?\s*(\d[\d,]*)/gi)) { const v = canonicalNumber(m[1]); if (v) allowed.add(v); }
  }

  const reportNumbers = new Set(numericTokens(body));
  const inputs = moneyInputNumbers(prompt);
  const missingInputs = inputs.filter((value) => !reportNumbers.has(value));
  if (missingInputs.length) {
    issues.push(issue(
      'money-report-missing-input', 0,
      `money report must list every input value it used; missing prompt input value(s): ${missingInputs.slice(0, 8).join(', ')}`,
    ));
  }
  const provenance = /\b(?:inputs?\s+(?:checked|used|values?)|checked\s+inputs?|sources?\s*:|data\s+used|prompt\s+data|given\s+data|read\s+from|from\s+the\s+prompt|what\s+i\s+checked)\b/i.test(body);
  if (!provenance) {
    issues.push(issue(
      'money-report-missing-provenance', 0,
      'money report must state what it checked: add an Inputs checked section listing the input values and their sources (prompt data, RPC/block/time or source URL)',
    ));
  }

  const unitMap = new Map();
  const noteUnits = (text) => { for (const l of String(text).split(/\r?\n/)) for (const f of figuresWithUnit(l)) {
    if (!unitMap.has(f.value)) unitMap.set(f.value, new Set());
    unitMap.get(f.value).add(f.unit);
  } };
  noteUnits(prompt); noteUnits(credibleSources(sources));
  const contextMap = new Map(); const periodMap = new Map();
  const noteContexts = (text) => { for (const l of String(text).split(/\r?\n/)) for (const f of figuresWithUnit(l)) {
    const ctx = contextBefore(f.clean || l, f.index);
    if (ctx) { if (!contextMap.has(f.value)) contextMap.set(f.value, new Set()); contextMap.get(f.value).add(ctx); }
    const per = periodOf(l);
    if (per) { if (!periodMap.has(f.value)) periodMap.set(f.value, new Set()); periodMap.get(f.value).add(per); }
  } };
  noteContexts(prompt); noteContexts(credibleSources(sources));
  const entityMap = new Map();
  const noteEntities = (text) => { for (const l of String(text).split(/\r?\n/)) for (const f of figuresWithUnit(l)) {
    for (const e of entityBefore(f.clean || l, f.index)) {
      if (!entityMap.has(f.value)) entityMap.set(f.value, new Set());
      entityMap.get(f.value).add(e);
    }
  } };
  noteEntities(prompt); noteEntities(credibleSources(sources));
  const mentionedUnits = new Set();
  for (const l of `${prompt}\n${credibleSources(sources)}`.split(/\r?\n/)) for (const f of figuresWithUnit(l)) if (f.unit) mentionedUnits.add(normUnitEarly(f.unit));
  for (const m of `${prompt}\n${credibleSources(sources)}`.matchAll(/\b(ETH|BTC|SOL|USDC|USDT|WBTC|DAI|POL|BNB|USD|CAD|EUR|GBP|AUD|JPY|gwei)\b/gi)) mentionedUnits.add(normUnitEarly(m[1].toUpperCase()));
  function normUnitEarly(u) { return u === '$' ? 'USD' : u; }
  const percentValues = new Set();
  const notePercents = (text) => { for (const l of String(text).split(/\r?\n/)) for (const f of figuresWithUnit(l)) if (f.unit === '%') percentValues.add(f.value); };
  notePercents(prompt); notePercents(credibleSources(sources));
  const computedValues = new Set();
  const normUnit = (u) => (u === '$' ? 'USD' : u);
  const lines = body.split(/\r?\n/);
  let pendingHeader = false;
  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i];
    if (!rawLine.trim()) { pendingHeader = false; continue; }
    const lineNo = i + 1;
    const line = rawLine.replace(/^\s*(?:[-*]\s*)?(?:\d+[.)]\s+)/, '');
    const headerMoney = /\b(?:balance|price|amount|total|revenue|profit|fee|savings|assets)\b|balance_|_balance|balanceUsd/i.test(line)
      && (/^\s*#{1,6}\s/.test(rawLine) || line.includes('|') || /^[^,]+,[^,]+/.test(line) || /:\s*$/.test(line.trim()));
    if (headerMoney) pendingHeader = true;
    const claimLabel = /\b(?:balances?|prices?|gas|fees?|revenue|profit|received|due|total|subtotal|amount|paid|dollars?|euros?|pounds?|holdings?|net\s+worth|own|owned|income|cost|quote|rate|wealth|worth|value|salary|rent|deposit|withdrawal|savings|assets)\b|balance_|_balance|balance[A-Z]|[$€£]/i.test(line) || pendingHeader;
    const unverified = UNVERIFIED_RE.test(line);
    if (claimLabel && BALANCE_RE.test(line) && unverified) {
      issues.push(issue(
        'unverified-balance', lineNo,
        `line ${lineNo} makes an unverified balance claim: "${line.trim().slice(0, 120)}" — read the balance from a real source or the prompt data, or do not claim it`,
      ));
    } else if (claimLabel && unverified) {
      issues.push(issue(
        'unverified-figure', lineNo,
        `line ${lineNo} makes an unverified balance/price/gas claim: "${line.trim().slice(0, 120)}"`,
      ));
    }
    const computed = COMPUTED_RE.test(line);
    const verdict = rowTotalVerdict(lines, i);
    if (verdict && !verdict.ok) {
      issues.push(issue('invented-figure', lineNo,
        `line ${lineNo} total ${verdict.value} does not recompute from the ${verdict.rows} row figure(s) above it; restate the exact row sum; the computed label cannot whitelist a wrong total`));
    }
    const tokens = new Set(figureTokens(line));
    if (claimLabel) {
      for (const value of numericTokens(line)) tokens.add(value);
    }
    const lineFigs = figuresWithUnit(line);
    const lineUnits = new Map(lineFigs.map((f) => [f.value, f.unit]));
    const linePlaces = new Map(lineFigs.map((f) => [f.value, f.places]));
    for (const value of tokens) {
      if (verdict && value === verdict.value) {
        if (verdict.ok) { allowed.add(value); continue; }
        continue; // mismatch already reported; no derivable forge
      }
      if (allowed.has(value)) {
        const unit = lineUnits.get(value);
        const known = new Set([...(unitMap.get(value) || [])].filter(Boolean));
        const cryptoUnit = /^(?:ETH|BTC|SOL|USDC|USDT|WBTC|DAI|POL|BNB)$/.test(unit || '');
        if (unit && known?.size && (!computed || cryptoUnit) && ![...known].some((u) => normUnit(u) === normUnit(unit))) {
          issues.push(issue('invented-figure', lineNo,
            `line ${lineNo} states ${value} ${unit} but that value was only given in ${[...known].join('/')} ("${line.trim().slice(0, 110)}"); units do not transfer`));
        }
        // Bare figure gains a unit it was never given: amount 100
        // is not 100 ETH, and not 100 CAD when CAD appears nowhere.
        if (!computed && unit && unit !== '$' && !known?.size && !mentionedUnits.has(normUnit(unit))) {
          issues.push(issue('invented-figure', lineNo,
            `line ${lineNo} states ${value} ${unit} but that value was given with no unit and ${unit} appears in no input or source ("${line.trim().slice(0, 110)}"); units are not invented`));
        }
        if (!computed) {
          const fig = lineFigs.find((f) => f.value === value);
          const ctx = fig ? contextBefore(fig.clean || line, fig.index) : null;
          const knownCtx = contextMap.get(value);
          if (ctx && knownCtx?.size && ![...knownCtx].some((k) => (CONTEXT_COMPAT[k] || [k]).includes(ctx))) {
            issues.push(issue('invented-figure', lineNo,
              `line ${lineNo} states ${value} as ${ctx} but that value was only given as ${[...knownCtx].join('/')} ("${line.trim().slice(0, 110)}"); figures do not change what they are`));
          }
          const knownEnt = entityMap.get(value);
          for (const ent of (fig ? entityBefore(fig.clean || line, fig.index) : [])) {
            if (knownEnt?.size && !knownEnt.has(ent)
              && [...knownEnt].some((k) => k.split(':')[0] === ent.split(':')[0])) {
              issues.push(issue('invented-figure', lineNo,
                `line ${lineNo} states ${value} for ${ent.split(':')[1]} but that value was only given for ${[...knownEnt].filter((k) => k.split(':')[0] === ent.split(':')[0]).map((k) => k.split(':')[1]).join('/')} ("${line.trim().slice(0, 110)}"); figures do not move between accounts, coins or chains`));
            }
          }
          const per = periodOf(line);
          const knownPer = periodMap.get(value);
          if (knownPer?.size && ((per && !knownPer.has(per)) || (!per && /\btotal\b[^\n]{0,30}\bpaid\b|\bpaid\s+in\s+total\b/i.test(line)))) {
            issues.push(issue('invented-figure', lineNo,
              `line ${lineNo} restates a per-${[...knownPer].join('/')} figure ${value} ${per ? `as per-${per}` : 'as a total paid'} without computing it ("${line.trim().slice(0, 110)}")`));
          }
        }
        continue;
      }
      const periodConvert = (() => {
        if (!computed) return false;
        const per = periodOf(line) || (/\bannual\b/i.test(line) ? 'year' : null);
        if (!per) return false;
        const factors = { 'month>year': '12', 'week>year': '52', 'day>year': '365', 'week>month': null, 'year>month': null };
        for (const [operand, periods] of periodMap) {
          for (const from of periods) {
            const f = factors[`${from}>${per}`];
            if (f && mulUnits(parseExact(operand), parseExact(f)) === parseExact(value)) return true;
            if (from === 'year' && per === 'month' && divUnits(parseExact(operand), parseExact('12')) === parseExact(value)) return true;
          }
        }
        return false;
      })();
      if (computed && (periodConvert || derivableFrom(value, allowed, { unit: lineUnits.get(value) || '', unitMap, percentValues, computedValues, roundedLabel: /\brounded\b/i.test(line), displayPlaces: linePlaces.get(value) ?? null }))) {
        allowed.add(value); computedValues.add(value);
        const u = lineUnits.get(value);
        if (u) { if (!unitMap.has(value)) unitMap.set(value, new Set()); unitMap.get(value).add(u); }
        continue;
      }
      issues.push(issue(
        'invented-figure', lineNo,
        computed
          ? `line ${lineNo} labels ${value} computed, but that value does not follow from any listed input values ("${line.trim().slice(0, 110)}"); the computed label cannot whitelist an arbitrary figure`
          : `line ${lineNo} states ${value} on a money figure line ("${line.trim().slice(0, 110)}") but that value is not in the prompt data or in any credible source read this turn; list the real input or label a derived value as computed`,
      ));
    }
    noteUnits(line); notePercents(line);
  }
  return { ok: issues.length === 0, issues, inputs, provenance };
}

/** Short repair instruction for the finish gate. */
export function moneyReportNudge(result) {
  const list = (result?.issues || []).slice(0, 8).map((i, n) => `${n + 1}. ${i.message}`).join('\n');
  return `[Money report check] Fix the money report before finishing:\n${list}\nList every input value and source you checked. Use exact decimal arithmetic and label derived figures computed. Never state a balance, price or gas figure that is not in the prompt data or read from a real source this turn.`;
}
