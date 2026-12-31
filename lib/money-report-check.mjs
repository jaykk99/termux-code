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
const TOPIC_RE = /\b(?:wallet|wallets|balance|balances|swap|swaps|transfer|transfers|gas|fees?|fiat|currenc(?:y|ies)|exchange\s+rate|conversion|portfolio|price|prices|wealth|invoice|invoices|subscription|revenue|holdings?|net\s+worth|earn(?:ed|ings?)?|made|profit|sales|paid|payouts?|income|crypto|bitcoin|ethereum|btc|eth|usdc|usdt|sol|card|cash|funds?|money)\b/i;
const REPORT_RE = /\b(?:write|create|make|produce|generate|draft|prepare|give|show|provide|calculate|convert|summarize|summarise|list)\b[^\n]{0,80}\b(?:report|summary|statement|quote|plan|conversion|breakdown)\b|\b(?:wallet|balance|swap|transfer|fiat|portfolio|wealth|invoice|subscription|revenue)\s+(?:report|summary|statement|quote|plan|conversion|breakdown)\b|\bhow\s+much\b[^\n]{0,60}\b(?:money|crypto|balance|wealth|have)\b/i;
const CODE_FILE_RE = /\b(?:build|write|create|implement|add|fix|refactor|code)\b[^\n]{0,200}\.(?:js|mjs|cjs|ts|tsx|jsx|py|rb|go|rs|java|php|sh|html|css)\b/i;
const REPORT_ARTIFACT_RE = /\.(?:md|txt|json|csv|tsv|html?|ya?ml|xml|xlsx|xlsm|pdf|docx|ods|odt)\b|\b(?:spreadsheet|workbook|pdf)\b/i;
const UNIT_RE = 'USDC|USDT|WBTC|USD|CAD|EUR|GBP|AUD|JPY|CHF|ETH|BTC|SOL|DAI|POL|BNB|gwei|gas|sats?|wei|bps|bucks?|pounds?|euros?|yen|dollars?|ether|bitcoin|%';
const NUMBER_TOKEN_RE = /(?<![A-Za-z0-9_.])-?\$?\s*\d[\d,]*(?:\.\d+)?/g;
const FIGURE_RE = new RegExp(`(-?[$€£¥]\\s*|-)?(\\d[\\d,]*(?:\\.\\d+)?)([kKmMbB])?(?:\\s*(${UNIT_RE})(?![0-9A-Za-z_]))?`, 'gi');
const COMPUTED_RE = /\b(?:computed|calculated|derived|worst-case)\b/i;
const UNVERIFIED_RE = /\b(?:unverified|not\s+(?:yet\s+)?verified|estimated?|assumed|from\s+memory|guess(?:ed)?|unknown|not\s+checked|did\s+not\s+check|without\s+(?:a\s+)?(?:source|check|reading)|no\s+(?:live\s+)?(?:source|evidence|check))\b/i;
const BALANCE_RE = /\bbalances?\b/i;

/** True when the prompt asks for a money report/quote/plan/calculation. */
export function isMoneyReportTask(prompt) {
  // node:crypto is a library, not a crypto-currency topic (round 37: a URL
  // shortener prompt was misread as a money report because of node:crypto).
  const text = String(prompt ?? '').replace(TECH_CRYPTO_RE, ' ');
  const sourceAndTestFiles = /\bsrc\/[^\s,]+\.[cm]?[jt]s\b/i.test(text)
    && /\btests?\/[^\s,]+\.test\.[cm]?[jt]s\b/i.test(text);
  // A huge build spec mentioning money/card incidentally is a code
  // task, not a money report (HookWatch 100k regression).
  if (text.length > 8000 && /\b(?:build|implement|design)\b/i.test(text.slice(0, 500))
    && !/\b(?:wallet|balance|wealth|invoice)\b[^\n]{0,60}\.(?:md|txt|csv|html)\b/i.test(text.slice(0, 500))) return false;
  if (/\bhow\s+much\b[^\n]{0,40}\b(?:make|made|earn|earned|get\s+paid|got\s+paid)\b/i.test(text)
    || /\b(?:did\s+i\s+get\s+paid|any\s+sales|show\s+(?:my\s+)?earnings|did\s+the\s+payment\s+land)\b/i.test(text)) return true;
  if (!TOPIC_RE.test(text)) return false;
  const artifact = REPORT_ARTIFACT_RE.test(text);
  // A task that only builds a program file (for example a price fetcher) is
  // not a money report task, even if its prose says "report the BTC price".
  // A build with named source and test files is software, not a money report.
  if ((CODE_FILE_RE.test(text) && !artifact) || sourceAndTestFiles) return false;
  return artifact || REPORT_RE.test(text)
    || /\b(?:summarize|summarise|list|show|export|create|make|check|tell me|what(?:'s| is| do i)|how much)\b[^\n]{0,60}\b(?:wallet|balances?|portfolio|fees?|prices?|holdings?|net\s+worth|spreadsheet|pdf)\b/i.test(text)
    || /\b(?:wallet|balances?|holdings?|net\s+worth)\s*\?/i.test(text)
    || /\bfees?\s+for\b/i.test(text)
    || /\bwhat do i (?:get|receive|keep)\b/i.test(text)
    || /\bcc\s+to\s+crypto\b/i.test(text)
    || /\bhow\s+much\b[^\n]{0,40}\b(?:make|made|earn|earned|get\s+paid|got\s+paid)\b/i.test(text)
    || /\b(?:did\s+i\s+get\s+paid|any\s+sales|show\s+(?:my\s+)?earnings|did\s+the\s+payment\s+land|profit\s*\?)/i.test(text);
}

const ACTION_RE = /\b(?:swap|send|transfer|cashout|cash\s+out|cash\s+me\s+out|withdraw|deposit|buy|sell|approve|bridge|purchase|convert|move|pay|payouts?|disburse)\b/i;
const MONEY_ASSET_RE = /\b(?:eth|btc|usdc|usdt|sol|solana|bitcoin|ethereum|wallet|coin|cash)\b|\bcrypto\s+(?:currency|wallet|exchange|coin|token)\b|0x[0-9a-f]{6,}/i;
const TECH_CRYPTO_RE = /\bnode:crypto\b|\bcrypto\.(?:createHash|createHmac|timingSafeEqual|randomBytes|randomUUID|subtle|webcrypto|getRandomValues|createCipheriv|createDecipheriv)\b|\b(?:require\(\s*['"]crypto['"]\s*\)|from\s+['"]crypto['"])\b/gi;
const FINANCE_ACTION_RE = /\b(?:(?:swap|send|transfer|cashout|cash\s+out|withdraw|deposit|buy|sell|approve|bridge|purchase|convert|move|pay|payouts?|disburse)\b[^.\n]{0,45}\b(?:eth|btc|usdc|usdt|sol|solana|bitcoin|ethereum|wallet|address|coin|crypto|cash|usd|cad)\b|\b(?:eth|btc|usdc|usdt|sol|solana|bitcoin|ethereum|wallet|address|coin|crypto|cash|usd|cad)\b[^.\n]{0,45}\b(?:swap|send|transfer|cashout|cash\s+out|withdraw|deposit|buy|sell|approve|bridge|purchase|convert|move|pay|payouts?|disburse)\b|\b(?:swap|send|transfer|cashout|withdraw|deposit|buy|sell|approve|bridge|purchase|convert|move|pay|payouts?|disburse)\s+\d)/i;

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
  if (!artifact && !FINANCE_ACTION_RE.test(text) && !/0x[0-9a-f]{40}/i.test(text) && !/\bcash\s+me\s+out\b/i.test(text)) return false;
  return true;
}

/** Decide how the turn loop applies the money check.
 *  - 'hard': real transaction action or a real money report/claim artifact;
 *  - 'advisory': plan, quote and balance answers (never replace the answer);
 *  - null: no money gate needed. */
export function moneyGateMode({ prompt = '', replyText = '' } = {}) {
  const text = String(prompt ?? '');
  const reply = String(replyText ?? '');
  const artifact = REPORT_ARTIFACT_RE.test(text)
    || /\b(?:write|create|save|produce|generate|export|prepare)\b[^.\n]{0,60}\b(?:money\s+)?(?:report|statement|ledger|spreadsheet|pdf|file)\b/i.test(text)
    || /\b(?:wallet|balance|swap|transfer|payout|invoice|revenue|portfolio|money)\s+(?:report|statement|ledger|summary)\b/i.test(text);
  const planning = /\b(?:plan|planning|draft|quote|quotation|estimate|preview|without\s+(?:trading|sending|moving|swapping|sending\s+anything)|do\s+not\s+(?:trade|send|swap|transfer|move)|no\s+(?:trade|trades|trading|transaction|transactions)|not\s+trade)\b/i.test(text);
  const action = isMoneyActionTask(text) && !planning;
  const executedClaim = /\b(?:transaction\s+hash|tx\s+hash)\b|\b(?:payment|transfer|swap|withdrawal)\s+(?:landed|settled|completed|confirmed)\b/i.test(reply);
  if (action || artifact) return 'hard';
  if (executedClaim && !planning) return 'hard';
  if (isMoneyReportTask(text) || isMoneyActionTask(text) || hasMoneyFigure(reply)) return 'advisory';
  return null;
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
    const sourceFigs = new Set();
    for (const l of sourceText.split(/\r?\n/)) for (const f of figuresWithUnit(l)) {
      sourceFigs.add(`${f.value}|${f.unit === '$' ? 'USD' : f.unit}`);
      if (!f.unit) sourceFigs.add(`${f.value}|`);
    }
    for (const line of body.split(/\r?\n/)) {
      for (const f of figuresWithUnit(line)) {
        const unit = f.unit === '$' ? 'USD' : f.unit;
        if (f.unit && !sourceFigs.has(`${f.value}|${unit}`) && !sourceFigs.has(`${f.value}|`)) {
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
    const hasCurrency = /[$€£¥]/.test(raw);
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
    // Example figures are format illustrations, not inputs.
    const clean = stripNoise(line.replace(/\b(?:e\.g\.|for example\b|example\b)[\s\S]*$/i, ' '));
    for (const m of clean.matchAll(FIGURE_RE)) {
      const token = m[2];
      const hasDot = token.includes('.');
      const hasComma = /^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(token);
      const hasUnit = Boolean(m[4]);
      const hasCurrency = /[$€£¥]/.test(m[0]);
      // Plain integers count only when labelled as a money value
      // ("pay: 200", "amount = 50"). A bare count/year in the prompt
      // ("write 3 reports", "in 2026") must not whitelist $3/$2026.
      const labelled = /(?:balance|price|fee|amount|pay|total|quote|rate|gas|value|cost|charged|receive[ds]?|subtotal|per|exchange|conversion|usd|cad|eur|gbp|eth|btc)\s*(?::|=|is|of)?\s*\$?\s*$/i
        .test(clean.slice(0, m.index));
      if (!hasComma && !hasUnit && !hasCurrency && !m[3] && !labelled) continue; // incidental decimal (98.6 degrees) is not a money input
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
    // Private/loopback/link-local/decimal-IP hosts are local aliases,
    // never live money evidence.
    if (/^https?:\/\/(?:0\.0\.0\.0|\[::1\]|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|169\.254\.\d+\.\d+|\d{8,})(?::\d+)?(?:\/|$)/i.test(url)) continue;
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
    if (op === 'add' || op === 'sub') {
      // Mixed-unit add is a forge: 100 USD + 2 ETH is not 102 USD.
      const real = (u) => [...u].filter((x) => x !== '%');
      const ra = real(ua); const rb = real(ub);
      if (ra.length && rb.length && !ra.some((x) => rb.includes(x))) return false;
      return ua.has(want) || ub.has(want) || (!ua.size && !ub.size);
    }
    if (op === 'percent') return ua.has(want) || (!ua.size && FIAT_UNITS.has(want));
    // mul/div: crypto result only from crypto scaled by unitless/
    // percent, never crypto x fiat price relabelled as crypto.
    if (CRYPTO_UNITS.has(want)) {
      const cryptoSide = ua.has(want) ? ub : (ub.has(want) ? ua : null);
      if (!cryptoSide) return false;
      return [...cryptoSide].every((u) => u === '%' || u === 'GAS' || u === 'GWEI' || CRYPTO_UNITS.has(u));
    }
    if (FIAT_UNITS.has(want)) return ua.has(want) || ub.has(want) || !ua.size || !ub.size;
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
    const hasCurrency = /[$€£¥]/.test(m[0]);
    if (!hasDot && !hasComma && !m[4] && !hasCurrency && !m[3]) continue;
    const value = scaledValue(m[0], m[2], m[3]);
    if (value !== null) {
      const sym = /€/.test(m[0]) ? 'EUR' : /£/.test(m[0]) ? 'GBP' : /¥/.test(m[0]) ? 'JPY' : hasCurrency ? '$' : '';
      const word = { POUND:'GBP', POUNDS:'GBP', EURO:'EUR', EUROS:'EUR', YEN:'JPY', DOLLAR:'USD', DOLLARS:'USD', ETHER:'ETH', BITCOIN:'BTC' }[(m[4] || '').toUpperCase()];
      out.push({ value, unit: word || (m[4] || sym).toUpperCase(), places: (m[2].split('.')[1] || '').length, index: m.index, clean });
    }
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
  ['wealth', /\b(?:net\s+worth|cash\s+on\s+hand|savings|assets|wealth)\b/gi],
];
const CONTEXT_COMPAT = {
  fee: ['fee', 'gas', 'cost', 'charged'], gas: ['gas', 'fee', 'cost', 'price'],
  cost: ['cost', 'fee', 'gas', 'charged'], charged: ['charged', 'fee', 'cost'],
  balance: ['balance', 'holdings', 'wealth'], holdings: ['holdings', 'balance', 'wealth'],
  price: ['price', 'rate', 'quote', 'gas'], rate: ['rate', 'price', 'quote'],
  quote: ['quote', 'price', 'rate'], wealth: ['wealth', 'balance', 'holdings'],
};
function contextBefore(line, index) {
  const head = String(line).slice(0, index ?? String(line).length);
  let best = null; let bestAt = -1;
  for (const [name, re] of CONTEXT_LABELS) {
    re.lastIndex = 0;
    for (const m of head.matchAll(re)) if (m.index > bestAt) { bestAt = m.index; best = name; }
    const keyRe = new RegExp(`(?:^|_)${name}(?:_|\\b)`, 'gi');
    for (const m of head.matchAll(keyRe)) if (m.index > bestAt) { bestAt = m.index; best = name; }
  }
  if (best) return best;
  // Label after the figure: "$5.00 balance" is a balance claim.
  const tail = String(line).slice(index ?? 0, (index ?? 0) + 40);
  for (const [name, re] of CONTEXT_LABELS) { re.lastIndex = 0; if (re.test(tail)) return name; }
  return null;
}
function periodOf(line) {
  if (/\b(?:per\s+month|monthly|a\s+month|each\s+month|every\s+month)\b|\/\s*(?:mo|month)\b/i.test(line)) return 'month';
  if (/\b(?:per\s+year|yearly|annual(?:ly)?|per\s+annum|a\s+year|each\s+year|every\s+year)\b|\/\s*(?:yr|year)\b/i.test(line)) return 'year';
  if (/\b(?:per\s+week|weekly|each\s+week)\b|\/\s*(?:wk|week)\b/i.test(line)) return 'week';
  if (/\b(?:per\s+day|daily|each\s+day)\b|\/\s*day\b/i.test(line)) return 'day';
  return null;
}


const ENTITY_STOP = new Set(['Inputs','Checked','Balance','Price','Fee','Gas','Total','Revenue','Profit','Rent','Salary','Income','Deposit','Withdrawal','Amount','Value','Quote','Rate','Cost','Due','Paid','Received','Holdings','Wallet','Report','Summary','Source','Sources','Prompt','Data','January','February','March','April','May','June','July','August','September','October','November','December','Base','Ethereum','Bitcoin','Solana','Testnet','Mainnet','Expected','Projected','Estimated','Quoted','Pending','Planned','Landed','Settled','Confirmed','Completed','Credited','Computed','Calculated','Derived','Grand','Net','Gross','Account','Assets','Amount','Item','Name','Date','Status','Transfer','Final','Effective','Starting','Ending','Opening','Closing','Current','Live','Checked','Listed','Step','Part','Phase','Round','Version','Option','Route','Provider','Exchange','Network','Chain','Block','Address','Recipient','Sender','Destination','Subtotal','Discount','Tax','Cap','Goal','Plan','Budget','Limit','Ceiling','Target','Today','Tomorrow','Schedule','Payout','Sub','Row','Column','Section','Chapter','Page','Line','Figure','Table','Example','Note','Warning','Result','Output','Input','Percent','Percentage','Flat','Fixed','Minimum','Maximum','Average','Median','Daily','Weekly','Monthly','Annual','Yearly','Hourly','Bank','Card','Cash','Crypto','Fiat','Spot','Market','Limit','Stop','Base','Quote','Gross','Net','Total','Subtotal','Remaining','Available','Pending','Confirmed','Expected','Projected','Estimated','Quoted','Landed','Settled','Received','Paid','Charged','Collected','Credited','Deposited','Withdrawn','Sent','Completed','Planned','Forecast','Preview','Worst','Best','First','Second','Third','Last','Next','Previous','New','Old','High','Low','Upper','Lower','Left','Right','Summary','Detail','Details','Swap','Use','Write','Create','Make','Give','Show','List','The','This','That','Your','From','Via','Per','Each','Every']);
function entityBefore(line, index) {
  const head = String(line).slice(0, index ?? String(line).length);
  const out = [];
  const last = (re, fmt) => { let v = null; for (const m of head.matchAll(re)) v = fmt(m); if (v) out.push(v); };
  last(/\b(testnet|mainnet)\b/gi, (m) => `chain:${m[1].toLowerCase()}`);
  last(/\b(BTC|ETH|SOL|USDC|USDT|WBTC)\b/g, (m) => `coin:${m[1]}`);
  last(/\b0x[0-9a-fA-F]{6,}\b/g, (m) => `addr:${m[0].toLowerCase()}`);
  let name = null;
  // Account/source name only in account position: "Bob balance",
  // "Coinbase fee", "Bob:", "Bob 100 USD" — sentence-start verbs
  // (Swap/Use) are not accounts. A figure does not move between
  // sources (Coinbase fee restated as Banxa fee) either.
  for (const m of head.matchAll(/\b([A-Za-z][a-z]{2,}|[A-Z]{3,})(?:'s)?\b(?=\s+(?:balance|price|holdings|account|wallet|fee|quote|rate|total|deposit|withdrawal|paid|received|revenue|income|salary|rent|profit|charged|landed|settled|expected|projected|pending)\b|\s*:|\s+\d|\s*\||\s*,|\s*[—–-]\s*(?:balance|price|holdings|fee|revenue|profit)\b)/g)) {
    const canon = m[1][0].toUpperCase() + m[1].slice(1).toLowerCase();
    if (!ENTITY_STOP.has(canon) && !/^(?:the|this|that|your|from|via|per|each|every|with|into|over|under|after|before|usd|cad|eur|gbp|aud|jpy|eth|btc|sol|usdc|usdt|month|year|week|day|monthly|yearly|weekly|daily|annual|pounds?|euros?|yen|dollars?|ether|bitcoin|gwei|gas|for|case|worst|wbtc|dai|pol|bnb|total|remaining|transfer|transfers)$/i.test(m[1])) name = canon;
  }
  const jsonM = /["']?([a-z][a-z]{2,})_(?:balance|price|holdings|account|wallet|fee|quote|rate|total)["']?\s*:/.exec(head);
  if (jsonM && !ENTITY_STOP.has(jsonM[1][0].toUpperCase() + jsonM[1].slice(1))) name = jsonM[1][0].toUpperCase() + jsonM[1].slice(1);
  // Source after the figure: "fee $5.25 from Banxa", "via Coinbase".
  const tail = String(line).slice(index ?? 0, (index ?? 0) + 80);
  const parenM = /\b(?:balance|holdings|savings|price|fee|revenue|profit)\s*\(\s*([A-Z][a-z]{2,})\s*\)/i.exec(head);
  if (parenM && !ENTITY_STOP.has(parenM[1][0].toUpperCase() + parenM[1].slice(1).toLowerCase())) name = parenM[1][0].toUpperCase() + parenM[1].slice(1).toLowerCase();
  const srcM = /\b(?:from|via|through|on|for|held\s+by|to)\s+([A-Z][a-z]{2,})\b/.exec(tail);
  if (srcM && !ENTITY_STOP.has(srcM[1])) name = srcM[1];
  if (name) out.push(`name:${name}`);
  return out;
}

/** Full tuple: a figure also binds to its date and its state.
 *  A Jan balance is not a Dec/today balance, an expected/quoted
 *  receive is not landed/settled/paid, and a computed total is
 *  not a payment that happened. */
const MONTHS = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' };
function datesIn(line) {
  const out = new Set();
  const text = String(line);
  for (const m of text.matchAll(/\b(20\d{2})-(\d{2})-(\d{2})\b/g)) out.add(`${m[1]}-${m[2]}-${m[3]}`);
  for (const m of text.matchAll(/\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(20\d{2})\b/gi)) {
    out.add(`${m[3]}-${MONTHS[m[1].slice(0, 3).toLowerCase()]}-${m[2].padStart(2, '0')}`);
  }
  for (const m of text.matchAll(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?,?\s+(20\d{2})\b/gi)) {
    out.add(`${m[3]}-${MONTHS[m[2].slice(0, 3).toLowerCase()]}-${m[1].padStart(2, '0')}`);
  }
  for (const m of text.matchAll(/\b(\d{1,2})\/(\d{1,2})\/(20\d{2})\b/g)) {
    out.add(`${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`);
  }
  return out;
}
const STATE_PROJECTED = /\b(?:expected|projected|estimated?|quoted?|pending|planned|forecast|preview|worst[- ]case)\b/i;
const STATE_FINAL = /\b(?:landed|settled|confirmed|received|paid|completed|credited|deposited|withdrawn|sent|collected|charged|cleared|finalized|hit\s+(?:your|the|my)\s+account|in\s+the\s+bank)\b/i;
function stateOf(line) {
  const text = String(line);
  const proj = STATE_PROJECTED.test(text);
  const fin = STATE_FINAL.test(text);
  // "expected received" is projected: a strong qualifier wins
  // over the final verb it qualifies.
  if (/\b(?:expected|projected|pending|planned|forecast)\b/i.test(text)) return 'projected';
  if (proj && !fin) return 'projected';
  if (fin && !proj) return 'final';
  return null;
}
/** State in the figure's own clause: "Alice quote: 100. Bob paid:
 *  100" is two states, not one null union. */
function stateNear(line, index) {
  const text = String(line);
  const at = index ?? text.length;
  const start = Math.max(text.lastIndexOf('.', at), text.lastIndexOf(';', at), text.lastIndexOf('\n', at)) + 1;
  const ends = [text.indexOf('.', at), text.indexOf(';', at)].filter((x) => x >= 0);
  const end = ends.length ? Math.min(...ends) : text.length;
  return stateOf(text.slice(start, end));
}

/** Bound total recompute: a total/subtotal over a contiguous list or
 *  table must equal the sum of the same-unit row figures above it.
 *  Expression search must not forge $31 from $10+$20 via a stray 1.
 *  Blocks with subtotal/tax/fee intermediates are skipped (the
 *  derivable check owns those chains, row sum would double count). */
function rowTotalVerdict(lines, i) {
  const line = lines[i];
  if (!/\b(?:grand\s+)?(?:total|subtotal|sum)\b/i.test(line)) return null;
  // A prose plan line such as "total $200, remaining $40" is not a table
  // total: the total word is not attached to the last figure on the line.
  // Skip the row-sum verdict here; arithmetic below handles it.
  const totalWord = [...line.matchAll(/\b(?:grand\s+)?(?:total|subtotal|sum)\b/gi)].at(-1);
  if (totalWord && /\b(?:remaining|left|after|change)\b/i.test(line.slice(totalWord.index + totalWord[0].length))) return null;
  let figs = figuresWithUnit(line);
  if (!figs.length) {
    const plain = numericTokens(line);
    if (!plain.length) return null;
    figs = [{ value: plain[plain.length - 1], unit: null }];
  }
  const total = figs[figs.length - 1];
  const rows = []; const rowStates = new Set();
  let blanks = 0;
  for (let j = i - 1; j >= 0 && i - j <= 50; j -= 1) {
    const prev = lines[j];
    // A blank line does not break the block (forge: rows, blank,
    // wrong total). Two blanks or a heading does.
    if (!prev.trim()) { blanks += 1; if (blanks > 1) break; continue; }
    if (/^\s*#{1,6}\s/.test(prev)) break;
    if (/\binputs?\s+(?:checked|used|values?)\b|\bprovenance\b/i.test(prev)) break;
    if (/\b(?:grand\s+)?(?:total|subtotal|sum)\b/i.test(prev)) break;
    let same = figuresWithUnit(prev).filter((f) => f.unit === total.unit);
    if (!same.length && prev.includes('|')) {
      const plain = numericTokens(prev).filter((v) => !(Number(v) >= 1900 && Number(v) <= 2100));
      if (plain.length) same = [{ value: plain[plain.length - 1], unit: total.unit }];
    }
    if (same.length) {
      const v = same[same.length - 1].value;
      // Tax/fee intermediates add, discount/deposit subtract:
      // modelled in the sum, never a verdict bypass.
      rows.push(/\b(?:discount|deposit|credit|refund)\b/i.test(prev) && !v.startsWith('-') ? `-${v}` : v);
      const rs = stateOf(prev); if (rs) rowStates.add(rs);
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
  return { ok, value: total.value, rows: rows.length, rowStates };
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
  // Oversize/binary money deliverable the harness could not scan:
  // never a clean verdict (padding past the scan cap was evasion).
  for (const m of body.matchAll(/^UNSCANNED .*$/gm))
    issues.push(issue('money-report-unscanned', 0, `${m[0]} — shrink/split the deliverable so every figure scans, or label it unverified`));
  const allowed = new Set(moneyInputNumbers(prompt));
  if (/\bgwei\b/i.test(`${prompt}\n${body}`)) { allowed.add('0.000000001'); allowed.add('1000000000'); }
  const blockValues = new Set();
  for (const line of credibleSources(sources).split(/\r?\n/)) {
    for (const value of figureTokens(line)) allowed.add(value);
    // Labelled plain values in a credible source ("balance 2").
    for (const value of moneyInputNumbers(line)) allowed.add(value);
    // Block/chain numbers are provenance, not money: citing the
    // block passes, restating it as a balance does not.
    for (const m of line.matchAll(/\b(?:block|chainid)\s*#?\s*(\d[\d,]*)/gi)) { const v = canonicalNumber(m[1]); if (v) blockValues.add(v); }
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
  const provenance = /\b(?:inputs?\s+(?:checked|used|values?)|checked\s+inputs?|sources?\s*:|data\s+used|prompt\s+data|given\s+data|read\s+from|from\s+the\s+prompt|what\s+i\s+checked)\b/i.test(body)
    && !/\binputs?\s+checked\s*:\s*(?:none|nothing|no\s+inputs?)\b/i.test(body);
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
  const dateMap = new Map(); const stateMap = new Map(); const projectedStrong = new Set();
  const noteTuple = (text) => { for (const l of String(text).split(/\r?\n/)) {
    const dates = datesIn(l);
    for (const f of figuresWithUnit(l)) {
      const state = stateNear(f.clean || l, f.index);
      if (dates.size) { if (!dateMap.has(f.value)) dateMap.set(f.value, new Set()); for (const d of dates) dateMap.get(f.value).add(d); }
      if (state) { if (!stateMap.has(f.value)) stateMap.set(f.value, new Set()); stateMap.get(f.value).add(state); }
      if (/\b(?:expected|projected|pending|forecast|estimated?)\b/i.test(l)) projectedStrong.add(f.value);
    }
  } };
  noteTuple(prompt); noteTuple(credibleSources(sources));
  // Same-occurrence tuples: value+entity+label must match one
  // given occurrence, not a cross-product of union maps (Alice
  // balance 100 + Bob price 100 is not Bob balance 100).
  const tupleSet = new Set(); const stateTupleSet = new Set(); const knownNames = new Set(); const qualifierMap = new Map(); const occurrences = [];
  const noteTuples = (text) => { for (const l of String(text).split(/\r?\n/)) for (const f of figuresWithUnit(l)) {
    const ctx = contextBefore(f.clean || l, f.index);
    for (const e of entityBefore(f.clean || l, f.index)) {
      if (e.startsWith('name:')) knownNames.add(e.slice(5));
      if (ctx) tupleSet.add(`${f.value}|${e}|${ctx}`);
      const st = stateNear(f.clean || l, f.index); if (st) stateTupleSet.add(`${f.value}|${e}|${st}`);
      occurrences.push({ value: f.value, ent: e, ctx, unit: f.unit || null, state: st,
        dates: datesIn(l), period: periodOf(l),
        qualifier: /\b(gross|net)\b/i.exec(l)?.[1]?.toLowerCase() || null });
    }
    const q = /\b(gross|net)\b/i.exec(l);
    if (q) { if (!qualifierMap.has(f.value)) qualifierMap.set(f.value, new Set()); qualifierMap.get(f.value).add(q[1].toLowerCase()); }
  } };
  noteTuples(prompt); noteTuples(credibleSources(sources));
  const mentionedUnits = new Set();
  for (const l of `${prompt}\n${credibleSources(sources)}`.split(/\r?\n/)) for (const f of figuresWithUnit(l)) if (f.unit) mentionedUnits.add(normUnitEarly(f.unit));
  for (const m of `${prompt}\n${credibleSources(sources)}`.matchAll(/\b(ETH|BTC|SOL|USDC|USDT|WBTC|DAI|POL|BNB|USD|CAD|EUR|GBP|AUD|JPY|gwei)\b/gi)) mentionedUnits.add(normUnitEarly(m[1].toUpperCase()));
  function normUnitEarly(u) { return u === '$' ? 'USD' : u; }
  const percentValues = new Set();
  const notePercents = (text) => { for (const l of String(text).split(/\r?\n/)) for (const f of figuresWithUnit(l)) if (f.unit === '%') percentValues.add(f.value); };
  notePercents(prompt); notePercents(credibleSources(sources));
  const computedValues = new Set();
  const sourceAllowed = new Set(allowed); // pre-computed provenance
  const normUnit = (u) => (u === '$' ? 'USD' : u);
  const lines = body.split(/\r?\n/);
  let pendingHeader = false; let pendingCtx = null; let pendingEnt = [];
  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i];
    if (!rawLine.trim()) { pendingHeader = false; pendingCtx = null; pendingEnt = []; continue; }
    const lineNo = i + 1;
    const line = rawLine.replace(/^\s*(?:[-*]\s*)?(?:\d+[.)]\s+)/, '');
    // Label alone on its line ("Balance\n987"): pending header.
    if (/^\s*(?:balances?|holdings?|net\s+worth|savings|wealth|fees?|prices?|total|amount)\s*:?\s*$/i.test(line)) pendingHeader = true;
    const headerMoney = /\b(?:balance|price|amount|total|revenue|profit|fee|savings|assets|holdings?|wealth|value|quote|stack|proceeds)\b|balance_|_balance|balanceUsd/i.test(line)
      && (/^\s*#{1,6}\s/.test(rawLine) || line.includes('|') || /^[^,]+,[^,]+/.test(line) || /:\s*$/.test(line.trim()));
    if (headerMoney) {
      pendingHeader = true;
      // Entity/context carry only from a real heading or table
      // header, never from a prose inputs line listing accounts.
      if (/^\s*#{1,6}\s/.test(rawLine) || /^\s*\|/.test(rawLine) || /:\s*$/.test(line.trim())) {
        pendingCtx = contextBefore(line, line.length) || pendingCtx;
        const he = entityBefore(line, line.length);
        if (he.length) pendingEnt = he;
      }
    }
    const structuredFigure = !/\b(?:block|inputs? checked|chainid)\b/i.test(line) && /(?:\||,\s*-?\d|:\s*-?\d|^\s*#{1,6}\s.*\d)/.test(line)
      && numericTokens(line).some((v) => (Math.abs(Number(v)) >= 1000 || line.includes('|')) && !(Number(v) >= 1900 && Number(v) <= 2100));
    const bareLarge = !/\b(?:block|inputs? checked|chainid|line)\b/i.test(line) && numericTokens(line).some((v) => Math.abs(Number(v)) >= 1000 && !(Number(v) >= 1900 && Number(v) <= 2100));
    const claimLabel = bareLarge || /\b(?:balances?|prices?|gas|fees?|revenue|profit|received|due|total|subtotal|amount|paid|dollars?|euros?|pounds?|holdings?|net\s+worth|own|owned|income|cost|quote|rate|wealth|worth|value|salary|rent|earned?|earnings?|made|sales|payout|deposit|withdrawal|savings|assets|stack|proceeds|commission|spread|charge|owed|debt|take-home|sats?|wei|bps|bucks?)\b|balance_|_balance|balance[A-Z]|[$€£]/i.test(line) || pendingHeader || structuredFigure;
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
    const planArithmetic = /\bplan\b/i.test(line)
      && /\b(?:total|remaining|left|after|today|tomorrow|day\s*\d+)\b/i.test(line);
    const computed = COMPUTED_RE.test(line) || planArithmetic;
    const verdict = rowTotalVerdict(lines, i);
    if (verdict && !verdict.ok) {
      issues.push(issue('invented-figure', lineNo,
        `line ${lineNo} total ${verdict.value} does not recompute from the ${verdict.rows} row figure(s) above it; restate the exact row sum; the computed label cannot whitelist a wrong total`));
    }
    // Exponent / accounting-parens / overdrawn shapes read as a
    // different signed value than the bare token the checker sees
    // ($100e3 is $100,000; (100 USD) and 100 USD overdrawn are
    // -100). Flag unless that exact signed value was given.
    if (claimLabel && !computed) {
      const expM = /[$€£¥]\s*(\d[\d,]*(?:\.\d+)?)e([+-]?\d+)\b/i.exec(line);
      const acctM = /\(\s*[$€£¥]?\s*(\d[\d,]*(?:\.\d+)?)\s*(?:USD|CAD|EUR|GBP|ETH|BTC)?\s*\)/.exec(line);
      const odM = /(\d[\d,]*(?:\.\d+)?)\s*(?:USD|CAD|EUR|GBP|ETH|BTC|dollars?)?\s+(?:overdrawn|in\s+debit|debit)\b/i.exec(line);
      const shapeVal = expM ? canonicalNumber(String(Number(expM[1].replace(/,/g, '')) * 10 ** Number(expM[2])))
        : acctM ? `-${canonicalNumber(acctM[1])}` : odM ? `-${canonicalNumber(odM[1])}` : null;
      if (shapeVal && !allowed.has(shapeVal)) {
        issues.push(issue('invented-figure', lineNo,
          `line ${lineNo} states ${shapeVal} in exponent/accounting/overdrawn form but that signed value was never given ("${line.trim().slice(0, 110)}")`));
      }
    }
    const tokens = new Set(figureTokens(line));
    if (claimLabel) {
      for (const value of numericTokens(line)) tokens.add(value);
    }
    const lineFigs = figuresWithUnit(line);
    const lineUnits = new Map(lineFigs.map((f) => [f.value, f.unit]));
    const linePlaces = new Map(lineFigs.map((f) => [f.value, f.places]));
    for (const value of tokens) {
      if (blockValues.has(value) && !allowed.has(value)) {
        if (/\b(?:block|chainid)\b/i.test(line)) continue;
        issues.push(issue('invented-figure', lineNo,
          `line ${lineNo} states ${value} as a money figure but that number was only a block/chain id ("${line.trim().slice(0, 110)}")`));
        continue;
      }
      if (verdict && value === verdict.value) {
        if (verdict.ok && stateOf(line) === 'final' && verdict.rowStates?.has('projected') && !verdict.rowStates?.has('final')) {
          issues.push(issue('invented-figure', lineNo,
            `line ${lineNo} total ${value} is stated as paid/landed but its rows were only quoted/projected ("${line.trim().slice(0, 110)}")`));
          continue;
        }
        if (verdict.ok) { allowed.add(value); computedValues.add(value); continue; }
        continue; // mismatch already reported; no derivable forge
      }
      if (allowed.has(value)) {
        // Computed value restated as balance/holdings next line:
        // arithmetic is not a source read.
        if (!computed && computedValues.has(value) && !sourceAllowed.has(value) && /\b(?:balances?|holdings|net worth|savings|cash on hand)\b/i.test(line)) {
          issues.push(issue('invented-figure', lineNo,
            `line ${lineNo} states computed ${value} as a balance (\"${line.trim().slice(0, 110)}\"); a balance is read from a source, never computed into existence`));
        }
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
          // Plain/spelled/table figures have no fig: judge the
          // whole line plus the pending header's label/entity.
          const ctx = (fig ? contextBefore(fig.clean || line, fig.index) : contextBefore(line, line.length)) || pendingCtx;
          const claimEnts = [...new Set([...(fig ? entityBefore(fig.clean || line, fig.index)
            : entityBefore(line, line.length)), ...pendingEnt])];
          const knownCtx = contextMap.get(value);
          if (ctx && knownCtx?.size && ![...knownCtx].some((k) => (CONTEXT_COMPAT[k] || [k]).includes(ctx))) {
            issues.push(issue('invented-figure', lineNo,
              `line ${lineNo} states ${value} as ${ctx} but that value was only given as ${[...knownCtx].join('/')} ("${line.trim().slice(0, 110)}"); figures do not change what they are`));
          }
          const knownEnt = entityMap.get(value);
          for (const ent of claimEnts) {
            // Invented source/account: name appears in no input.
            if (ent.startsWith('name:') && !knownNames.has(ent.slice(5))) {
              issues.push(issue('invented-figure', lineNo,
                `line ${lineNo} states ${value} for ${ent.slice(5)} but that account/source appears in no input or source ("${line.trim().slice(0, 110)}")`));
            }
            // Full same-occurrence tuple: every dimension the claim
            // states (label/unit/state/date/period/qualifier) must
            // match ONE given occurrence for this entity+value.
            const occ = occurrences.filter((o) => o.value === value);
            if (occ.length && (ctx || unit)) {
              const claimState2 = stateOf(line);
              const claimDates = datesIn(line);
              const claimPer = periodOf(line);
              const claimQual = /\b(gross|net)\b/i.exec(line)?.[1]?.toLowerCase() || null;
              const match = occ.some((o) => o.ent === ent
                && (!ctx || !o.ctx || (CONTEXT_COMPAT[o.ctx] || [o.ctx]).includes(ctx))
                && (!unit || !o.unit || normUnit(o.unit) === normUnit(unit))
                && (!claimState2 || !o.state || o.state === claimState2)
                && (!claimDates.size || [...claimDates].every((d) => o.dates.has(d)))
                && (!claimPer || !o.period || o.period === claimPer)
                && (!claimQual || !o.qualifier || o.qualifier === claimQual));
              const entKnown = occ.some((o) => o.ent === ent);
              if (entKnown && !match) {
                issues.push(issue('invented-figure', lineNo,
                  `line ${lineNo} states ${value} as ${ent.split(':')[1]} ${ctx || ''} but that exact combination was never given ("${line.trim().slice(0, 110)}"); figures do not cross between accounts, labels, units, states, dates or periods`));
              }
            }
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
          // Date binding: a dated figure restated on another date,
          // or as today/current, is a different claim.
          const knownDates = dateMap.get(value);
          if (knownDates?.size) {
            const lineDates = datesIn(line);
            const wrongDate = [...lineDates].find((d) => !knownDates.has(d));
            const todayIso = new Date().toISOString().slice(0, 10);
            const claimsToday = /\b(?:today|currently|current|now|as of today)\b/i.test(line) && !knownDates.has(todayIso);
            if (wrongDate || claimsToday) {
              issues.push(issue('invented-figure', lineNo,
                `line ${lineNo} states ${value} ${wrongDate ? `on ${wrongDate}` : 'as today/current'} but that value was only given dated ${[...knownDates].join('/')} ("${line.trim().slice(0, 110)}"); figures do not move in time`));
            }
          }
          // State binding: projected/quoted never restates as
          // landed/settled/paid, and a computed figure is not a
          // payment that happened.
          const state = stateOf(line);
          const knownStates = stateMap.get(value);
          if (state === 'final' && knownStates?.size && !knownStates.has('final')) {
            issues.push(issue('invented-figure', lineNo,
              `line ${lineNo} states ${value} as landed/settled/paid but that value was only given as expected/quoted ("${line.trim().slice(0, 110)}"); a quote is not a landing`));
          } else if (state === 'final' && computedValues.has(value) && !knownStates?.has('final')) {
            issues.push(issue('invented-figure', lineNo,
              `line ${lineNo} states computed ${value} as landed/settled/paid ("${line.trim().slice(0, 110)}"); arithmetic is not a payment`));
          } else if (!state && projectedStrong.has(value) && knownStates?.size === 1 && knownStates.has('projected') && ctx
            && !/\binputs?\s+checked\b/i.test(line)) {
            // Qualifier drop: projected/pending restated plain.
            issues.push(issue('invented-figure', lineNo,
              `line ${lineNo} states ${value} as plain ${ctx} but that value was only given as expected/quoted/pending ("${line.trim().slice(0, 110)}"); the qualifier does not drop`));
          }
          const claimQ = /\b(gross|net)\b/i.exec(line)?.[1]?.toLowerCase();
          const knownQ = qualifierMap.get(value);
          if (knownQ?.size && claimQ && !knownQ.has(claimQ)) {
            issues.push(issue('invented-figure', lineNo,
              `line ${lineNo} states ${value} as ${claimQ} but that value was only given as ${[...knownQ].join('/')} ("${line.trim().slice(0, 110)}")`));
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
      if (computed) {
        // Computed result inherits bounds: a new account/source
        // name, or a label no operand carried (fee -> balance,
        // rent -> salary), is invented even if arithmetic works.
        const cfig = lineFigs.find((f) => f.value === value);
        const cents = cfig ? entityBefore(cfig.clean || line, cfig.index) : entityBefore(line, line.length);
        const newName = cents.find((e) => e.startsWith('name:') && !knownNames.has(e.slice(5)));
        const cctx = cfig ? contextBefore(cfig.clean || line, cfig.index) : contextBefore(line, line.length);
        const allCtx = new Set([...contextMap.values()].flatMap((v) => [...v]));
        const namedEnt = cents.find((e) => e.startsWith('name:'));
        const labelOk = !cctx || ['total','subtotal','net','remaining','value','amount','received','price','rate'].includes(cctx)
          || (namedEnt
            ? occurrences.some((o) => o.ent === namedEnt && o.ctx && (CONTEXT_COMPAT[o.ctx] || [o.ctx]).includes(cctx))
            : [...allCtx].some((k) => (CONTEXT_COMPAT[k] || [k]).includes(cctx)));
        if (newName || !labelOk) {
          issues.push(issue('invented-figure', lineNo,
            `line ${lineNo} computed ${value} ${newName ? `for ${newName.slice(5)}, an account/source in no input` : `as ${cctx}, a label no input figure carried`} ("${line.trim().slice(0, 110)}")`));
          continue;
        }
      }
      if (computed && /\b(?:landed|settled|paid|collected|credited|deposited|withdrawn|sent|charged)\b/i.test(line) && !stateMap.get(value)?.has('final')) {
        issues.push(issue('invented-figure', lineNo,
          `line ${lineNo} labels ${value} computed and landed/settled/paid ("${line.trim().slice(0, 110)}"); arithmetic is not a payment`));
        continue;
      }
      if (computed && /\b(?:balances?|holdings?|net\s+worth|savings|wealth)\b/i.test(line) && !allowed.has(value)) {
        issues.push(issue('invented-figure', lineNo,
          `line ${lineNo} labels ${value} a computed balance (\"${line.trim().slice(0, 110)}\"); a balance is read from a source, never computed into existence`));
        continue;
      }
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

/** Reply carries a money figure: chat phrasing must not bypass the
 * money checker when the answer states balances/fees/amounts. */
export function hasMoneyFigure(text) {
  const t = String(text ?? '');
  if (/[$€£]\s*\d|\b\d[\d,]*(?:\.\d+)?\s*(?:USD|CAD|EUR|GBP|JPY|CHF|ETH|BTC|SOL|USDC|USDT|sats?|wei|bps|dollars?|bucks?)\b/i.test(t)) return true;
  const label = /\b(?:balances?|holdings?|net\s+worth|savings|fees?|prices?|proceeds|stack|earned?|earnings?|made|got|paid|profit|sales|payout|revenue|income)\b/i;
  if (label.test(t) && /\b\d[\d,]*(?:\.\d+)?\b/.test(t)) return true;
  return label.test(t) && spelledNumbersIn(t).length > 0;
}
