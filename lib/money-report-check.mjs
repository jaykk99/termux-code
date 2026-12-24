/**
 * Finish check for money reports.
 *
 * A money report must say what it checked: list the input values and sources
 * it used, and never state a balance, price or gas figure that is not in the
 * prompt data or read from a real source (a tool result or fetched page).
 * Derived values are allowed only when the line labels them computed.
 */
import { parseExact, roundUnits, addUnits, subUnits, mulUnits, divUnits } from './exact-decimal.mjs';
const TOPIC_RE = /\b(?:wallet|wallets|balance|balances|swap|swaps|transfer|transfers|gas|fees?|fiat|currenc(?:y|ies)|exchange\s+rate|conversion|portfolio|price|prices)\b/i;
const REPORT_RE = /\b(?:write|create|make|produce|generate|draft|prepare|give|show|provide|calculate|convert)\b[^\n]{0,80}\b(?:report|summary|statement|quote|plan|conversion|breakdown)\b|\b(?:wallet|balance|swap|transfer|fiat|portfolio)\s+(?:report|summary|statement|quote|plan|conversion|breakdown)\b/i;
const CODE_FILE_RE = /\b(?:build|write|create|implement|add|fix|refactor|code)\b[^\n]{0,60}\.(?:js|mjs|cjs|ts|tsx|jsx|py|rb|go|rs|java|php|sh|html|css)\b/i;
const REPORT_ARTIFACT_RE = /\.(?:md|txt|json)\b/i;
const UNIT_RE = 'USDC|USDT|WBTC|USD|CAD|EUR|GBP|AUD|JPY|ETH|BTC|SOL|DAI|POL|BNB|gwei|gas|%';
const NUMBER_TOKEN_RE = /(?<![A-Za-z0-9_.])-?\$?\s*\d[\d,]*(?:\.\d+)?/g;
const FIGURE_RE = new RegExp(`(-\\$\\s*|\\$\\s*|-)?(\\d[\\d,]*(?:\\.\\d+)?)(?:\\s*(${UNIT_RE}))?`, 'gi');
const COMPUTED_RE = /\b(?:computed|calculated|derived|worst-case)\b/i;
const UNVERIFIED_RE = /\b(?:unverified|not\s+(?:yet\s+)?verified|estimated?|assumed|from\s+memory|guess(?:ed)?|unknown|not\s+checked|did\s+not\s+check|without\s+(?:a\s+)?(?:source|check|reading)|no\s+(?:live\s+)?(?:source|evidence|check))\b/i;
const BALANCE_RE = /\bbalances?\b/i;

/** True when the prompt asks for a money report/quote/plan/calculation. */
export function isMoneyReportTask(prompt) {
  const text = String(prompt ?? '');
  if (!TOPIC_RE.test(text)) return false;
  const artifact = REPORT_ARTIFACT_RE.test(text);
  // A task that only builds a program file (for example a price fetcher) is
  // not a money report task, even if its prose says "report the BTC price".
  if (CODE_FILE_RE.test(text) && !artifact) return false;
  return artifact || REPORT_RE.test(text);
}

const ACTION_RE = /\b(?:swap|send|transfer|cashout|cash\s+out|withdraw|deposit|buy|sell|approve|bridge)\b/i;
const MONEY_ASSET_RE = /\b(?:eth|btc|usdc|usdt|sol|solana|bitcoin|ethereum|wallet|coin|cash)\b|\bcrypto\s+(?:currency|wallet|exchange|coin|token)\b|0x[0-9a-f]{6,}/i;
const TECH_CRYPTO_RE = /\bnode:crypto\b|\bcrypto\.(?:createHash|createHmac|timingSafeEqual|randomBytes|randomUUID|subtle|webcrypto|getRandomValues|createCipheriv|createDecipheriv)\b|\b(?:require\(\s*['"]crypto['"]\s*\)|from\s+['"]crypto['"])\b/gi;
const FINANCE_ACTION_RE = /\b(?:(?:swap|send|transfer|cashout|cash\s+out|withdraw|deposit|buy|sell|approve|bridge)\b[^.\n]{0,45}\b(?:eth|btc|usdc|usdt|sol|solana|bitcoin|ethereum|wallet|address|coin|crypto|cash|usd|cad)\b|\b(?:eth|btc|usdc|usdt|sol|solana|bitcoin|ethereum|wallet|address|coin|crypto|cash|usd|cad)\b[^.\n]{0,45}\b(?:swap|send|transfer|cashout|cash\s+out|withdraw|deposit|buy|sell|approve|bridge)\b|\b(?:swap|send|transfer|cashout|withdraw|deposit|buy|sell|approve|bridge)\s+\d)/i;

/** True when the prompt asks to move money, not only to write a report. */
export function isMoneyActionTask(prompt) {
  const text = String(prompt ?? '').replace(TECH_CRYPTO_RE, ' ');
  if (!ACTION_RE.test(text) || !(TOPIC_RE.test(text) || MONEY_ASSET_RE.test(text))) return false;
  const artifact = REPORT_ARTIFACT_RE.test(text);
  if (CODE_FILE_RE.test(text) && !artifact) return false;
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
  const sourceText = Array.isArray(sources) ? sources.join('\n') : String(sources ?? '');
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
  if (!credibleSources(sourceText)) {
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
    const bodyAddr = body.match(/0x[0-9a-f]{40}\b/i)?.[0];
    if (bodyAddr && !sourceText.toLowerCase().includes(bodyAddr.toLowerCase())) {
      issues.push(issue('money-action-address-mismatch', 0, 'the plan address does not match any validated address in tool sources'));
    }
  }
  return { ok: issues.length === 0, issues, required: true };
}

function stripNoise(text) {
  return String(text ?? '')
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
  const out = [];
  for (const m of stripNoise(text).matchAll(NUMBER_TOKEN_RE)) {
    const value = canonicalNumber(m[0].replace(/[$\s]/g, ''));
    if (value !== null) out.push(value);
  }
  return out;
}

function figureTokens(line) {
  const clean = stripNoise(line).replace(/^\s*(?:#{1,6}\s*)?(?:[-*]\s+|\d+[.)]\s+)/, '');
  const out = [];
  for (const m of clean.matchAll(FIGURE_RE)) {
    const raw = m[0];
    const token = m[2];
    const hasDot = token.includes('.');
    const hasComma = token.includes(',');
    const hasUnit = Boolean(m[3]);
    const hasCurrency = /^\s*\$\s*/.test(raw);
    if (!hasDot && !hasComma && !hasUnit && !hasCurrency) continue;
    const value = canonicalNumber((/^\s*-/.test(raw) ? '-' : '') + token);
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
      const hasUnit = Boolean(m[3]);
      const hasCurrency = /\$/.test(m[0]);
      // Plain integers count only when labelled as a money value
      // ("pay: 200", "amount = 50"). A bare count/year in the prompt
      // ("write 3 reports", "in 2026") must not whitelist $3/$2026.
      const labelled = /(?:balance|price|fee|amount|pay|total|quote|rate|gas|value|cost|charged|receive[ds]?|subtotal)\s*(?::|=|is|of)?\s*\$?\s*$/i
        .test(clean.slice(0, m.index));
      if (!hasDot && !hasComma && !hasUnit && !hasCurrency && !labelled) continue;
      const value = canonicalNumber((/^\s*-/.test(m[0]) ? '-' : '') + token.replace(/,$/, ''));
      if (value !== null) out.add(value);
    }
  }
  return [...out];
}

function issue(kind, line, message) {
  return { kind, line, message };
}

const SOURCE_MARKER_RE = /https?:\/\/|\b(?:source|sources|rpc|explorer|block\s*#?\s*\d+|chainid|checked\s+at|fetched\s+at)\b|@\s*\d{4}-\d{2}-\d{2}/i;

/** Only text that identifies a real source can whitelist live figures. */
function credibleSources(sources) {
  if (!sources) return '';
  // Per-entry credibility: a string blob is split by line so one
  // "source" word cannot whitelist every tool output in the blob.
  const parts = Array.isArray(sources) ? sources : String(sources).split(/\r?\n/);
  const out = [];
  for (const part of parts) {
    const text = typeof part === 'string' ? part : `${part?.url ?? ''}\n${part?.text ?? ''}`;
    if (SOURCE_MARKER_RE.test(text)) out.push(text);
  }
  return out.join('\n');
}

function closeTo(value, target, token) {
  const decimals = (String(token).split('.')[1] || '').length;
  const tolerance = 0.5 * 10 ** (-decimals) + 1e-9 * Math.max(1, Math.abs(target));
  return Math.abs(value - target) <= tolerance;
}

function derivableFrom(token, allowed) {
  const target = parseExact(token);
  if (target === null) return false;
  const places = Math.min(18, (String(token).split('.')[1] || '').length);
  const half = places >= 18 ? 0n : (10n ** BigInt(18 - places)) / 2n;
  const matches = (units) => roundUnits(units, places) === target;
  const near = (units) => units >= target - half && units <= target + half;
  // Bound recompute: many-input reports use row-total recompute;
  // expression search over >16 values is slow and forges totals.
  const base = [...allowed].slice(-16).map(parseExact).filter((v) => v !== null);
  if (base.some(matches)) return true;
  // Exact sums of listed/derived values (e.g. portfolio total over 3 assets).
  if (base.length <= 24) {
    const sums = [0n];
    for (const v of base) {
      for (const s of [...sums]) sums.push(s + v);
      if (sums.length > 4096) break;
    }
    if (sums.some(matches)) return true;
  }
  // Bounded exact-decimal expressions over listed inputs and derived lines
  // already accepted: one operation forms atoms (products, quotients,
  // percent/100 and 1-x factors); combining up to four atoms covers sums of
  // products and chained fee formulas without letting arbitrary constants
  // forge a number.
  const cap = parseExact('1000000000000000');
  const one = parseExact('1');
  const hundred = parseExact('100');
  const atomSet = new Set(base.map((v) => v.toString()));
  const addAtom = (v) => {
    if (v > cap || v < -cap) return false;
    if (matches(v)) return true;
    atomSet.add(v.toString());
    return false;
  };
  for (const a of base) {
    if (addAtom(divUnits(a, hundred)) || addAtom(subUnits(one, a)) || addAtom(subUnits(one, divUnits(a, hundred)))) return true;
  }
  for (let i = 0; i < base.length; i += 1) {
    const a = base[i];
    for (let j = 0; j < base.length; j += 1) {
      const b = base[j];
      const results = [addUnits(a, b), subUnits(a, b), mulUnits(a, b)];
      if (b !== 0n) results.push(divUnits(a, b));
      for (const v of results) {
        if (addAtom(v)) return true;
        if (addAtom(divUnits(v, hundred))) return true;
      }
    }
  }
  const atoms = [...atomSet].map(BigInt);
  if (atoms.length > 350) atoms.length = 350;
  // Two atoms combined: portfolios (sum of products), gross/fee chains.
  const pairSums = new Set();
  for (let i = 0; i < atoms.length; i += 1) {
    const a = atoms[i];
    for (let j = 0; j < atoms.length; j += 1) {
      const b = atoms[j];
      const results = [addUnits(a, b), subUnits(a, b), mulUnits(a, b)];
      if (b !== 0n) results.push(divUnits(a, b));
      for (const v of results) {
        if (near(v) && matches(v)) return true;
      }
      const sum = addUnits(a, b);
      if (sum <= cap && sum >= -cap) pairSums.add(sum.toString());
    }
  }
  const sums = [...pairSums].map(BigInt).sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
  // Three or four atoms summed (e.g. total over three products).
  if (atoms.length) {
    const sortedAtoms = [...atoms].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
    const findAtom = (low, high) => {
      let lo = 0; let hi = sortedAtoms.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (sortedAtoms[mid] < low) lo = mid + 1; else hi = mid; }
      return lo;
    };
    for (const s of sums) {
      if (s > cap || s < -cap) continue;
      const idx = findAtom(target - half - s, target + half - s);
      for (let k = idx; k < sortedAtoms.length && sortedAtoms[k] <= target + half - s; k += 1) {
        if (matches(addUnits(s, sortedAtoms[k]))) return true;
      }
    }
  }
  if (sums.length) {
    let i = 0; let j = sums.length - 1;
    while (i <= j) {
      const total = sums[i] + sums[j];
      if (matches(total)) return true;
      if (total < target - half) i += 1; else j -= 1;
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
    if (!hasDot && !hasComma && !m[3] && !hasCurrency) continue;
    const value = canonicalNumber((/^\s*-/.test(m[0]) ? '-' : '') + m[2]);
    if (value !== null) out.push({ value, unit: (m[3] || (hasCurrency ? '$' : '')).toUpperCase() });
  }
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
  for (let j = i - 1; j >= 0 && i - j <= 50; j -= 1) {
    const prev = lines[j];
    if (!prev.trim() || /^\s*#{1,6}\s/.test(prev)) break;
    if (/\binputs?\s+(?:checked|used|values?)\b|\bprovenance\b/i.test(prev)) break;
    if (/\b(?:subtotal|tax|gst|pst|hst|qst|fee|discount|deposit|balance due)\b/i.test(prev)) return null;
    if (/\b(?:grand\s+)?(?:total|subtotal)\b/i.test(prev)) break;
    const same = figuresWithUnit(prev).filter((f) => f.unit === total.unit);
    if (same.length) rows.push(same[same.length - 1].value);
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
  if (!body.trim()) return { ok: true, issues: [], inputs: moneyInputNumbers(prompt), provenance: false };
  const issues = [];
  const allowed = new Set(moneyInputNumbers(prompt));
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
  const CURRENCY = new Set(['$', 'USD', 'CAD', 'EUR', 'GBP', 'AUD', 'JPY']);
  const lines = body.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i];
    if (!rawLine.trim()) continue;
    const lineNo = i + 1;
    const line = rawLine.replace(/^\s*(?:[-*]\s*)?(?:\d+[.)]\s+)/, '');
    const claimLabel = /\b(?:balances?|prices?|gas)\b/i.test(line);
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
    if (claimLabel || /\b(?:total|subtotal)\b/i.test(line)) {
      for (const value of numericTokens(line)) tokens.add(value);
    }
    const lineUnits = new Map(figuresWithUnit(line).map((f) => [f.value, f.unit]));
    for (const value of tokens) {
      if (verdict && value === verdict.value) {
        if (verdict.ok) { allowed.add(value); continue; }
        continue; // mismatch already reported; no derivable forge
      }
      if (allowed.has(value)) {
        const unit = lineUnits.get(value);
        const known = new Set([...(unitMap.get(value) || [])].filter(Boolean));
        if (!computed && unit && known?.size && !known.has(unit) && !(CURRENCY.has(unit) && [...known].some((u) => CURRENCY.has(u)))) {
          issues.push(issue('invented-figure', lineNo,
            `line ${lineNo} states ${value} ${unit} but that value was only given in ${[...known].join('/')} ("${line.trim().slice(0, 110)}"); units do not transfer`));
        }
        continue;
      }
      if (computed && derivableFrom(value, allowed)) { allowed.add(value); continue; }
      issues.push(issue(
        'invented-figure', lineNo,
        computed
          ? `line ${lineNo} labels ${value} computed, but that value does not follow from any listed input values ("${line.trim().slice(0, 110)}"); the computed label cannot whitelist an arbitrary figure`
          : `line ${lineNo} states ${value} on a money figure line ("${line.trim().slice(0, 110)}") but that value is not in the prompt data or in any credible source read this turn; list the real input or label a derived value as computed`,
      ));
    }
  }
  return { ok: issues.length === 0, issues, inputs, provenance };
}

/** Short repair instruction for the finish gate. */
export function moneyReportNudge(result) {
  const list = (result?.issues || []).slice(0, 8).map((i, n) => `${n + 1}. ${i.message}`).join('\n');
  return `[Money report check] Fix the money report before finishing:\n${list}\nList every input value and source you checked. Use exact decimal arithmetic and label derived figures computed. Never state a balance, price or gas figure that is not in the prompt data or read from a real source this turn.`;
}
