/**
 * Anti-hallucination grounding (J, 2026-12-18): the models are
 * small, so the system must not let them invent facts. Tool-first:
 * numbers, dates, prices, balances, file contents and test results
 * come from tool evidence recorded in an evidence ledger, never
 * from model memory. Every risky factual claim in a final answer,
 * report or deliverable must map to ledger evidence (file read,
 * command output, fetched URL text, live price/RPC) or be labelled
 * unverified / removed. Deterministic checker first; a model
 * verifier only ever sees evidence, never free-recalls.
 *
 * Unverified is a label, not a refusal: the chain still walks and
 * the task still finishes honest-incomplete instead of fake-done.
 */
import { createHash } from 'node:crypto';
import { canonicalizeUrl, registrableDomain } from './citations.mjs';
import { placeholderClaims } from './evidence.mjs';

const MONTHS = 'January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec';
const DATE_RE = new RegExp(
  `\\b(?:${MONTHS})\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+\\d{4}\\b|\\b\\d{1,2}(?:st|nd|rd|th)?\\s+(?:${MONTHS})\\.?\\s+\\d{4}\\b|\\b\\d{4}-\\d{2}-\\d{2}\\b|\\b(?:${MONTHS})\\.?\\s+\\d{4}\\b|\\b\\d{4}\\/\\d{1,2}\\/\\d{1,2}\\b|\\b\\d{1,2}\\/\\d{1,2}\\/\\d{4}\\b`, 'gi');
const NUMBER_RE = /(?<![\w.])\d{1,3}(?:,\d{3})+(?:\.\d+)?(?![\w])|(?<![\w.])\d+\.\d+(?![\w])|(?<![\w.])\.\d+(?![\w])|(?<![\w.])\d+(?![\w])/g;
const DIGIT_BLOCKS = [0x660,0x6f0,0x7c0,0x966,0x9e6,0xa66,0xae6,0xb66,0xbe6,0xc66,0xce6,0xd66,0xde6,0xe50,0xed0,0xf20,0x1040,0x1090,0x17e0,0x1810,0x1946,0x19d0,0x1a80,0x1a90,0x1b50,0x1bb0,0x1c40,0x1c50,0xa620,0xa8d0,0xa900,0xa9d0,0xa9f0,0xaa50,0xabf0,0xff10];
export function foldDigits(text) {
  // Space/NBSP/thin-space thousands: "987 654" is one figure, not
  // two legit inputs 987 and 654 that whitelist each other.
  let folded = String(text ?? '');
  for (let i = 0; i < 4; i++) folded = folded.replace(/(?<!\d)(\d{1,3})[ \u00A0\u2009](\d{3})(?=\s*(?:USD|CAD|EUR|GBP|ETH|BTC|SOL|USDC|dollars?|euros?|pounds?|yen|ether|bitcoin)\b)/gi, '$1$2');
  return folded.normalize('NFKC').replace(/\p{Nd}/gu, (c) => {
    const cp = c.codePointAt(0);
    for (const base of DIGIT_BLOCKS) if (cp >= base && cp <= base + 9) return String(cp - base);
    return c;
  });
}

/** Normalize a fact token for evidence matching. */
export function normalizeToken(token) {
  let t = String(token ?? '').trim().toLowerCase().replace(/,/g, '');
  const monthNum = { january:1,jan:1,february:2,feb:2,march:3,mar:3,april:4,apr:4,may:5,june:6,jun:6,july:7,jul:7,august:8,aug:8,september:9,sep:9,sept:9,october:10,oct:10,november:11,nov:11,december:12,dec:12 };
  let sm = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(t);
  if (sm) return `${sm[1]}-${sm[2].padStart(2,'0')}-${sm[3].padStart(2,'0')}`;
  sm = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(t);
  if (sm) return `${sm[3]}-${sm[1].padStart(2,'0')}-${sm[2].padStart(2,'0')}`;
  let m = new RegExp(`^(${MONTHS})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})$`, 'i').exec(t);
  if (m) return `${m[3]}-${String(monthNum[m[1]]).padStart(2, '0')}-${String(m[2]).padStart(2, '0')}`;
  m = new RegExp(`^(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTHS})\\.?\\s+(\\d{4})$`, 'i').exec(t);
  if (m) return `${m[3]}-${String(monthNum[m[2]]).padStart(2, '0')}-${String(m[1]).padStart(2, '0')}`;
  m = new RegExp(`^(${MONTHS})\\.?\\s+(\\d{4})$`, 'i').exec(t);
  if (m) return `${m[2]}-${String(monthNum[m[1]]).padStart(2, '0')}`;
  if (/^\.\d+$/.test(t)) t = `0${t}`;
  if (/^\d+\.\d+$/.test(t)) t = t.replace(/0+$/, '').replace(/\.$/, '');
  if (/^\d+$/.test(t)) t = String(Number(t));
  return t;
}

const NUMBER_WORDS = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const NUMBER_SCALES = { hundred: 100, thousand: 1000, grand: 1000, million: 1e6, billion: 1e9 };

/** Spelled-out amounts ("fifty thousand dollars", "forty percent"). */
export function spelledNumbersIn(text, { min = 20 } = {}) {
  const words = String(text ?? '').toLowerCase().replace(/-/g, ' ').split(/[^a-z]+/).filter(Boolean);
  const out = [];
  let current = 0; let seen = false; let scaleSeen = false; let fracPlace = 0;
  const flush = () => { if (seen && (scaleSeen || current >= min)) out.push(String(current)); current = 0; seen = false; scaleSeen = false; fracPlace = 0; };
  for (const w of words) {
    if (w === 'point' && seen) { fracPlace = 0.1; continue; }
    if (w === 'half') { current += 0.5; seen = true; continue; }
    if (w in NUMBER_WORDS) {
      if (fracPlace) { current += NUMBER_WORDS[w] * fracPlace; fracPlace /= 10; }
      else current += NUMBER_WORDS[w];
      seen = true;
    }
    else if (w in NUMBER_SCALES) { current = (current || 1) * NUMBER_SCALES[w]; seen = true; scaleSeen = true; fracPlace = 0; }
    else if ((w === 'and' || w === 'a') && seen) continue;
    else flush();
  }
  flush();
  return out;
}

/** All checkable tokens (dates first, then numbers) in a text. */
export function factTokensIn(text, { spelledMin = 20 } = {}) {
  // Fullwidth digits are digits: $９８７６５４ is a money claim.
  const body = foldDigits(text).replace(/(\d)_(?=\d)/g, '$1');
  const dates = [...body.matchAll(DATE_RE)].map((m) => m[0]);
  let rest = body;
  for (const d of dates) rest = rest.replace(d, ' ');
  // URLs and file paths carry digits that are addresses, not claims.
  rest = rest.replace(/https?:\/\/\S+/gi, ' ').replace(/[\w./-]+\.(?:mjs|js|ts|json|md|txt|html|css|py|sh)\b/g, ' ');
  const scaled = [];
  rest = rest.replace(/\$?\s?(\d+(?:\.\d+)?)\s*(bn|mn|k|m|b|million|billion|thousand)\b/gi, (whole, n, suf) => {
    const mult = { k: 1e3, thousand: 1e3, m: 1e6, mn: 1e6, million: 1e6, b: 1e9, bn: 1e9, billion: 1e9 }[suf.toLowerCase()];
    scaled.push(String(Math.round(Number(n) * mult)));
    return ' ';
  });
  // Signed money: -$987.65 and accounting ($987.65) are negative
  // tokens, distinct from positive evidence.
  const signed = [];
  rest = rest.replace(/\(\$\s*(\d[\d,]*(?:\.\d+)?)\)|(?<![\w.])[-\u2212]\$?\s*(\d[\d,]*(?:\.\d+)?)/g, (whole, paren, neg) => {
    signed.push(`-${(paren || neg).replace(/,/g, '')}`);
    return ' ';
  });
  const hex = [...rest.matchAll(/\b0x[0-9a-fA-F]{1,16}\b/g)].map((m) => BigInt(m[0]).toString());
  const numbers = [...rest.replace(/\b0x[0-9a-fA-F]+\b/g, ' ').replace(/\b\d+(?:\.\d+)?e[+-]?\d+\b/gi, ' ').matchAll(NUMBER_RE)].map((m) => m[0]);
  // Scientific notation is one exact value: 9.87654e5 = 987654,
  // never token 9 supported by a stray price 9.
  const scientific = [...rest.matchAll(/\b(\d+(?:\.\d+)?)e([+-]?\d+)\b/gi)]
    .map((m) => { const v = Number(m[1]) * 10 ** Number(m[2]); return Number.isInteger(v) ? String(v) : String(v); });
  // Version forms v26 / v26.x are the major number 26 (schedule.json
  // keys evidence this way; without it the official source did not
  // count as supporting its own version claim).
  const versions = [...rest.matchAll(/\bv(\d{1,3})(?:\.x|\.\d+)?\b/gi)].map((m) => m[1]);
  const unitAttached = [...rest.matchAll(/\b(\d+(?:\.\d+)?)(?:BTC|ETH|SOL|USD|CAD|USDT|USDC)\b/gi)].map((m) => m[1]);
  const versionAttached = [...rest.matchAll(/\bversion(\d{1,3})\b/gi)].map((m) => m[1]);
  // Multipliers and fraction growth are numeric claims too:
  // "3x users", "revenue up by half" (= 50) carried no token.
  const multipliers = [...rest.matchAll(/\b(\d+(?:\.\d+)?)x\b/gi)].map((m) => m[1]);
  const fractionGrowth = /\b(?:up|down|rose|fell|grew|dropped|increased|decreased)\s+by\s+(?:a\s+)?half\b/i.test(rest) ? ['50'] : [];
  return [...dates, ...numbers, ...signed, ...hex, ...scientific, ...scaled, ...versions, ...unitAttached, ...versionAttached, ...multipliers, ...fractionGrowth, ...spelledNumbersIn(rest, { min: spelledMin })].map(normalizeToken).filter(Boolean);
}

const RISKY_RE = /\b(?:current|latest|today|now|prices?|priced|balances?|fees?|rate|worth|value|profit|revenue|earnings?|earned|earn|made|payout|costs?|dollars?|percent|apy|uptime|received|receive|amount|total|version|lts|release|end.of.life|eol|deadline|due|tests?|passed|failed|lines?|files?|block|gas|wallet|btc|eth|sol|usd|cad|eur|gbp|jpy|chf|usdc|usdt|sats?|wei|bps|bucks?|savings|holdings?|quote|charge|commission|spread|proceeds|owed|debt|take-home|stack|bank|net|keep|doubled|tripled|margins?|growth|sales|income|paid|payment|downloads?|users?|population|founded|subscribers?|followers?|views?|grand|cleared)\b|[$€£%]/i;
const EXEMPT_RE = /\b(?:unverified|simulation|paper|example|assumption|assumed)\b/i;

// Audit 468 contact/code entities: an invented email, phone, order
// or booking code passed an empty ledger (only its digits were ever
// checked, and only in a risky line). Label-bound codes and exact
// email/phone shapes are entities like URLs/paths: exact evidence
// (normalised formatting only) or the line is invented. Example /
// placeholder domains and example/unverified clauses are exempt.
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const PHONE_RE = /(?:\+\d{1,3}[\s.-]?)?(?:\(\d{3}\)\s?|\d{3}[\s.-])\d{3}[\s.-]\d{4}\b|\+\d{1,3}(?:[\s.-]\d{2,4}){2,4}\b/g;
const ORDER_RE = /\b(?:order|tracking|invoice)\s*(?:#|number|no\.?|id|ref(?:erence)?)?\s*(?:is|:|=)?\s*#?([A-Za-z0-9][A-Za-z0-9-]{4,})\b/gi;
const BOOKING_RE = /\b(?:booking|reservation|confirmation|pnr)\s*(?:ref(?:erence)?|code|id|number|no\.?)?\s*(?:is|:|=)?\s*#?([A-Za-z0-9][A-Za-z0-9-]{4,})\b/gi;
const CODE_STOP = new Set(['CONFIRMED', 'COMPLETE', 'COMPLETED', 'CANCELLED', 'CANCELED', 'PENDING', 'SHIPPED', 'DELIVERED', 'SUCCESS', 'FAILED', 'REFUNDED', 'BOOKING', 'RESERVATION']);
function codeValue(raw) {
  const code = String(raw ?? '').replace(/-+$/, '');
  if (code.length < 5 || CODE_STOP.has(code.toUpperCase())) return null;
  // A code carries a digit, or is an all-caps reference; a plain
  // word after the label ("order confirmed") is prose, not a code.
  if (!/\d/.test(code) && !/^[A-Z]{5,}$/.test(code)) return null;
  return code;
}
/** Contact/code entities in a clause: [{kind, value, index, length}]. */
function contactEntitiesIn(clause) {
  const out = [];
  const taken = [];
  const add = (kind, value, index, length) => {
    if (!value || taken.some(([s, e]) => index < e && index + length > s)) return;
    taken.push([index, index + length]);
    out.push({ kind, value, index, length });
  };
  for (const m of String(clause).matchAll(EMAIL_RE)) {
    const value = m[0].replace(/[.,;:]+$/, '');
    if (/@(?:[a-z0-9-]+\.)?(?:example\.(?:com|org|net)|domain\.com|yourdomain\.[a-z]+)$/i.test(value)) continue;
    if (/^(?:example|test|user|name|your\.?name)@/i.test(value)) continue;
    add('email', value, m.index, value.length);
  }
  for (const m of String(clause).matchAll(ORDER_RE)) {
    const code = codeValue(m[1]);
    if (code) add('order', code, m.index, m[0].length);
  }
  for (const m of String(clause).matchAll(BOOKING_RE)) {
    const code = codeValue(m[1]);
    if (code) add('booking', code, m.index, m[0].length);
  }
  for (const m of String(clause).matchAll(PHONE_RE)) {
    if (m[0].replace(/\D/g, '').length >= 10) add('phone', m[0], m.index, m[0].length);
  }
  return out.sort((a, b) => a.index - b.index);
}
/** Normalised identity for exact-evidence matching (format only). */
function contactKey(kind, value) {
  if (kind === 'email') return String(value).toLowerCase();
  if (kind === 'phone') {
    const digits = String(value).replace(/\D/g, '');
    return digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
  }
  return String(value).toUpperCase().replace(/[^A-Z0-9]/g, '');
}
/** Clause with contact/code spans blanked (digits are not claims). */
function stripContactEntities(clause) {
  let out = String(clause);
  for (const ent of contactEntitiesIn(clause).sort((a, b) => b.index - a.index)) {
    out = out.slice(0, ent.index) + ' ' + out.slice(ent.index + ent.length);
  }
  return out;
}

/**
 * Risky factual claims in text: lines carrying checkable tokens in
 * a factual context (money/current/version/test/line claims).
 * Returns [{line, text, tokens, risky}]. Lines already labelled
 * unverified/simulation/assumption are exempt: the label is the
 * honest outcome, not a hallucination.
 */
export function extractClaims(text) {
  const claims = [];
  // Split claims: "Balance:\n987654" is one claim in two lines,
  // exactly how small models report. Join a label line ending in
  // ':' with a bare value on the next line before scanning.
  const rawLines = String(text ?? '').split('\n');
  const joinedLines = rawLines.map((line, i) => {
    // Label alone, no colon: "Balance\n987654".
    if (/^\s*(?:balances?|holdings?|net\s+worth|savings|wealth|fees?|prices?|total|amount)\s*:?\s*$/i.test(line)
      && /^\s*[$€£]?[\d][\d,.]*\s*(?:usd|cad|eur|btc|eth|sol|sats?|%)?\s*$/i.test(rawLines[i + 1] ?? ''))
      return `${line.trim()}: ${rawLines[i + 1].trim()}`;
    if (/:\s*$/.test(line) && /^\s*[$€£]?[\d][\d,.]*\s*(?:usd|cad|btc|eth|sol|%)?\s*$/i.test(rawLines[i + 1] ?? ''))
      return `${line} ${rawLines[i + 1].trim()}`;
    // Table header carry: header names Holdings, row is bare figure.
    if (line.includes('|') && i > 0 && rawLines[i - 1].includes('|')
      && /\b(?:balances?|holdings?|amount|total|fees?|prices?|savings|wealth)\b/i.test(rawLines[i - 1])
      && !/^\s*\|[\s:|-]+\|\s*$/.test(line))
      return `${rawLines[i - 1]} ${line}`;
    return line;
  });
  joinedLines.forEach((line, i) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    // A line the harness itself labelled "(unverified)" at the end
    // is the honest outcome, not a shown invented claim. Clause
    // splitting put the label in its own clause and re-flagged the
    // numeric clause, so labelled long-form docs looped forever.
    // Real/current laundering words still flag.
    if (/\(unverified\)\.?\s*$/i.test(trimmed)
      && !/\b(?:real|actual|today|received|confirmed|live|landed|cleared|settled)\b/i.test(trimmed)) return;
    // Pure citation list (URLs only, no risky tokens) is metadata.
    if (/^\s*(?:[-*]\s*)?(?:sources?|references?)\s*:/i.test(line)
      && !RISKY_RE.test(line.replace(/https?:\/\/\S+/gi, ' '))) return;
    const claimVerbs = /\b(?:ends?|eol|deadline|due|support|price|balance|current|latest)\b/i.test(line);
    let claimLine = line.replace(/\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:?\d{2})?/g, ' ')
      // Line references are pointers, not numeric claims:
      // "vault.mjs:11" / "line 11" must not flag as invented 11.
      .replace(/\b[\w./-]+\.(?:mjs|cjs|js|ts|tsx|jsx|py|md|json|sh|html?|css):\d+(?::\d+)?\b/g, ' ')
      .replace(/\blines?\s+\d+(?:\s*[-–]\s*\d+)?\b/gi, ' ');
    // Email/phone/order/booking digits are entity claims (checked
    // exactly below), not numeric claims: an evidenced phone must
    // not re-flag as invented 204/555/147, an invented one flags
    // once as invented-phone.
    claimLine = stripContactEntities(claimLine);
    if (!claimVerbs) {
      claimLine = claimLine
        .replace(/\b(?:as of|fetched|checked)\s+\d{4}-\d{2}-\d{2}\b/gi, ' ')
        .replace(/\b(?:source date|dated|published|updated)\s*:?\s*\d{4}-\d{2}-\d{2}\b/gi, ' ');
    }
    // Clause-scoped exemption: an exempt word covers only its own
    // clause, and never under negation ("not a simulation, price is").
    const clauses = claimLine.split(/;|—|–|\.\s+|(?<!\d),(?!\d)|\bbut\b/i);
    const liveClauses = clauses.filter((clause) => {
      if (!EXEMPT_RE.test(clause)) return true;
      if (/\b(?:not|no|never|unlike|isn't|isnt)\b[^,]{0,30}\b(?:unverified|simulation|paper|example|assumption|assumed)\b/i.test(clause)) return true;
      // "unverified example only, received today": the label is
      // laundering a real claim stated after it in the same clause.
      if (/\b(?:unverified|example|simulation|paper)\b[^.]{0,30}\bonly\b[^.]*\b(?:received|today|paid|landed|confirmed|live)\b/i.test(clause)) return true;
      // Exempt label never covers a real/current claim in its clause.
      if (/\b(?:real|actual|today|received|confirmed|live|landed|cleared|settled)\b/i.test(clause)) return true;
      // "Assumed current balance is $X" is a claim in costume; an
      // explicit unverified label is the honest outcome and exempts.
      if (/\b(?:assumption|assumed)\b/i.test(clause) && !/\b(?:unverified|example|simulation|paper)\b/i.test(clause) && /\b(?:current|latest|balances?|prices?|savings|holdings?|fees?|wealth)\b/i.test(clause)) return true;
      return false;
    });
    if (!liveClauses.length) return;
    const live = liveClauses.join('; ');
    const riskyLine = RISKY_RE.test(live);
    const tokens = [...new Set(factTokensIn(live, { spelledMin: riskyLine ? 0 : 20 }))];
    if (!tokens.length) return;
    const hasDate = DATE_RE.test(live); DATE_RE.lastIndex = 0;
    if (!hasDate && !riskyLine) return;
    claims.push({
      line: i + 1, text: trimmed.slice(0, 160), tokens,
      exempt: false,
      risky: /[$€£]|\b(?:current|latest|price|balance|today|received|profit|revenue|sales|income|followers|views|wallet|fee|rate|worth|value|total|amount|gas|uptime|downloads?|users?|paid|payment|cleared|btc|eth|sol|usd|cad)\b/i.test(live),
    });
  });
  return claims;
}

/**
 * Evidence ledger for one turn. Tool results land here with kind,
 * source (path / URL / command), text and time. Facts expire:
 * price/balance evidence older than its TTL no longer supports a
 * current claim (stale-fact expiry). Compact snapshot carries
 * sourced facts only, so invented facts cannot ride context
 * compaction into later steps.
 */
const AUTHORED_KIND_RE = /^(?:write|edit|append|create|multi_edit|apply_patch|patch|todo|task|move_file|delete_file|download_file|app_spec|expand_app_spec)/i;
// Structured source allowlist: only known tool kinds can evidence a
// claim. An unknown/made-up kind (or generic "tool") is authored by
// default, never a source. Model-chosen source strings never count.
const EVIDENCE_KIND_RE = /^(?:fetch|read_file|read_files|read_range|read_spec_section|read_skill|read_resource|grep|glob|outline|project_map|list_dir|bash|run_tests|check|file|money(?:[_ -].*)?|cc(?:[_ -].*)?|wallet(?:[_ -].*)?|price(?:[_ -].*)?|web_search|search|browser|recon(?:[_ -].*)?|phone)$/i;
const STRONG_KIND_RE = /^(?:fetch|money(?:[_ -].*)?|cc(?:[_ -].*)?|wallet(?:[_ -].*)?|price(?:[_ -].*)?)$/i;

function normalizedLine(line) {
  return foldDigits(line)
    .toLowerCase()
    .replace(/^\s*(?:exit\s+\d+|[-+>]\s*)/, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}
function lineHash(line) {
  const n = normalizedLine(line);
  return n ? createHash('sha256').update(n).digest('hex') : null;
}

export class EvidenceLedger {
  constructor({ now = Date.now, maxEntries = 200 } = {}) {
    this.now = now;
    this.maxEntries = maxEntries;
    this.entries = [];
    // Taint by content hash: lines/tokens the model authored this
    // turn stay authored wherever they resurface (cp to a new path,
    // cat/grep/python read, symlink, renamed file). Path taint
    // alone laundered write -> cp b.md -> cat b.md -> claim.
    this.authoredLineHashes = new Set();
    this.authoredTokens = new Set();
  }

  noteAuthored(text) {
    for (const line of String(text ?? '').split('\n')) {
      const n = normalizedLine(line);
      if (n.length >= 12) this.authoredLineHashes.add(lineHash(line));
    }
    for (const t of factTokensIn(text)) {
      if (t.length >= 3 || /[-.]/.test(t)) this.authoredTokens.add(t);
    }
  }

  add({ kind = 'tool', source = '', text = '', at = null, ttlMs = null, authoredText = '', structured = false } = {}) {
    const body = String(text ?? '');
    if (!body.trim() && !source) return null;
    const kindText = String(kind);
    const authored = AUTHORED_KIND_RE.test(kindText) || !EVIDENCE_KIND_RE.test(kindText);
    if (authoredText) this.noteAuthored(authoredText);
    if (authored) this.noteAuthored(body);
    const errorBody = /does not exist|no such file|not found|no results/i.test(body.slice(0, 300));
    // web_search evidence binding: result titles/snippets/trail are
    // leads, never facts (the search header says so, but the whole
    // result entered the ledger, so a snippet figure supported a
    // claim). Only the fetched-top-sources section counts; a search
    // with no fetched pages contributes no fact tokens.
    const searchBody = /^(?:web_search|search)$/i.test(kindText)
      ? (body.split(/Fetched top sources[^\n]*\n/)[1] ?? '')
        .split(/\nSearch trail \(/)[0]
      : body;
    // Strip tainted lines from evidence text even for strong kinds:
    // fetching back your own authored line is still your own line.
    const evidenceText = authored || errorBody ? '' : searchBody.split('\n')
      .filter((line) => {
        const n = normalizedLine(line);
        return n.length < 12 || !this.authoredLineHashes.has(lineHash(line));
      }).join('\n');
    const strong = STRONG_KIND_RE.test(kindText)
      || ((kindText === 'check' || kindText === 'run_tests') && structured === true);
    const tokens = new Set(authored || errorBody ? [] : factTokensIn(evidenceText));
    if (!(strong && structured === true)) {
      // Authored numbers stay authored in every echo: money-tool
      // rows built from model args and fetched-back own pages are
      // not evidence. Only harness-structured results exempt.
      for (const t of [...tokens]) if (this.authoredTokens.has(t)) tokens.delete(t);
    }
    const entry = {
      kind: kindText, source: String(source ?? ''),
      text: body.slice(0, 60_000),
      evidenceText: evidenceText.slice(0, 60_000),
      structured: structured === true,
      strong,
      at: at ?? this.now(),
      ttlMs: ttlMs ?? (/\b(?:price|balance|quote|rate)\b/i.test(`${kind} ${source}`) ? 10 * 60_000 : null),
      tokens,
      taintedTokens: [...factTokensIn(evidenceText)].filter((t) => this.authoredTokens.has(t)),
      authored,
    };
    this.entries.push(entry);
    if (this.entries.length > this.maxEntries) this.entries.splice(0, this.entries.length - this.maxEntries);
    return entry;
  }

  /** Live (unexpired) entries. */
  live(at = this.now()) {
    return this.entries.filter((e) => e.ttlMs === null || at - e.at <= e.ttlMs);
  }

  /** Entries supporting a token, with independent domains for URLs. */
  support(token, at = this.now()) {
    const want = normalizeToken(token);
    const hits = this.live(at).filter((e) => e.tokens.has(want) ||
      (want.length === 7 && [...e.tokens].some((t) => t.startsWith(want))));
    const domains = new Set(hits.filter((e) => e.kind === 'fetch' && /^https:\/\//i.test(e.source))
      .map((e) => registrableDomain(e.source))
      .filter((d) => d && d !== 'localhost' && d !== 'example.com' && !d.endsWith('.example') && !/^\d+\.\d+\.\d+\.\d+$/.test(d)));
    return { hits, domains, count: hits.length };
  }

  /** Sourced-facts snapshot for context compaction / state file. */
  snapshot({ maxFacts = 40 } = {}) {
    return this.live().slice(-maxFacts).map((e) => ({
      kind: e.kind, source: e.source.slice(0, 160),
      at: new Date(e.at).toISOString(),
      facts: [...e.tokens].slice(0, 20),
    }));
  }
}

/** Codename claims in text: [{line, name}] (codename "Iron", (LTS: "Iron")). */
export function codenameClaimsIn(text) {
  const out = [];
  String(text ?? '').split('\n').forEach((line, i) => {
    if (/\bunverified\b/i.test(line)) return;
    const names = new Set();
    for (const m of line.matchAll(/\bcodename\s*[:=]?\s*["'“]?([A-Z][a-z]{2,})["'”]?/gi)) names.add(m[1]);
    for (const m of line.matchAll(/\(\s*(?:LTS|Current|Active|Maintenance)\s*:\s*["'“]([A-Z][a-z]{2,})["'”]\s*\)/g)) names.add(m[1]);
    for (const m of line.matchAll(/["'“]([A-Z][a-z]{2,})["'”]\s*(?:codename|release name)\b/gi)) names.add(m[1]);
    for (const name of names) out.push({ line: i + 1, name, text: line.trim().slice(0, 160) });
  });
  return out;
}


const BUILTIN_CALLS = new Set(['console','require','fetch','setTimeout','setInterval','clearTimeout','clearInterval','parseInt','parseFloat','isNaN','encodeURIComponent','decodeURIComponent','JSON','Math','Object','Array','String','Number','Boolean','Promise','Error','Date','Map','Set','RegExp','test','describe','it','expect','assert','log','warn','error','push','map','filter','reduce','forEach','includes','split','join','trim','replace','match','slice','then','catch','keys','values','entries','stringify','parse','now','exit','cwd','readFileSync','writeFileSync','existsSync','mkdirSync','readdirSync','statSync','rmSync','join','resolve','dirname','basename','extname','spawn','spawnSync','execSync','createServer','listen','send','json','status','get','post','put','delete','use','on','emit','addEventListener','querySelector','getElementById','print','len','range','str','int','list','dict','open','super','constructor','toString','valueOf','hasOwnProperty','startsWith','endsWith','toLowerCase','toUpperCase','indexOf','find','some','every','sort','reverse','concat','flat','from','isArray','assign','freeze','all','race','resolve','reject','allSettled','any','floor','ceil','round','max','min','abs','random','pow','sqrt','sign','trunc','hypot','isInteger','isFinite','fromEntries','groupBy','hasOwn','defineProperty','getPrototypeOf','setPrototypeOf','create','preventExtensions','isFrozen','isSealed','getOwnPropertyNames','getOwnPropertySymbols','getOwnPropertyDescriptor','getOwnPropertyDescriptors','defineProperties','entries','fromCharCode','fromCodePoint','raw','isNaN','isFinite','parseInt','parseFloat','encodeURI','decodeURI','encodeURIComponent','decodeURIComponent','escape','unescape','eval','Function','Symbol','BigInt','WeakMap','WeakSet','Proxy','Reflect','Intl','WeakRef','FinalizationRegistry','Atomics','SharedArrayBuffer','ArrayBuffer','DataView','Uint8Array','Int8Array','Float64Array','Buffer','process','globalThis','window','document','localStorage','sessionStorage','navigator','location','history','alert','confirm','prompt','btoa','atob','structuredClone','queueMicrotask','requestAnimationFrame','cancelAnimationFrame','getComputedStyle','matchMedia','scrollTo','open','close','focus','blur','click','submit','reset','remove','append','prepend','before','after','replaceWith','insertAdjacentHTML','setAttribute','getAttribute','removeAttribute','hasAttribute','classList','dataset','style','textContent','innerHTML','outerHTML','value','checked','disabled','selected','hidden','title','href','src','alt','id','className','name','type','placeholder','min','max','step','pattern','required','readonly','multiple','accept','autocomplete','autofocus','form','action','method','enctype','target','rel','download','hreflang','media','sizes','srcset','loading','decoding','referrerPolicy','crossOrigin','integrity','nonce','defer','async','autoplay','controls','loop','muted','preload','poster','playsInline','disablePictureInPicture','controlsList']);

/**
 * Entity claims: invented URLs, file paths and function names are
 * the code hallucination numeric checks miss (live probe
 * 2026-12-23: fake API URL, fake fetchUserById in lib/users.mjs,
 * fake parseInvoiceTotal all passed). Each must appear in tool
 * evidence or the known text (user prompt / changed files).
 */
export function entityClaimsIn(text) {
  const out = [];
  const ENV_OK = new Set(['PATH','HOME','NODE_ENV','PWD','SHELL','USER','TERM','LANG','TZ','PORT','HOST','CI','DEBUG']);
  String(text ?? '').split('\n').forEach((line, i) => {
    // A line-level label governs the whole line: "unverified: call
    // X, order Y" and the harness-appended trailing "(unverified)"
    // (qualifyUnsupported) exempt every entity on that line, comma
    // clauses included. A mid-line "price unverified, call fake()"
    // is not a line label and still flags. Real/received laundering
    // words defeat the trailing label, as in extractClaims.
    if (/^\s*(?:[-*]\s*)?(?:unverified|example|simulation|paper)\s*:/i.test(line)) return;
    if (/\(unverified\)\.?\s*$/i.test(line.trim())
      && !/\b(?:real|actual|today|received|confirmed|live|landed|cleared|settled)\b/i.test(line)) return;
    // Clause-scoped exemption: "create X" exempts X in that clause
    // only, never referenced APIs/functions in other clauses, and
    // never under negation.
    const clauses = line.split(/;|—|–|\.\s+|(?<!\d),(?!\d)|\bbut\b/i);
    for (const clause of clauses) {
      const exempt = /\b(?:unverified|e\.g\.|for instance|hypothetical|proposed|new file|will add|plan to)\b/i.test(clause)
        && !/\b(?:not|no|never|unlike)\b[^,]{0,30}\b(?:unverified|hypothetical|proposed)\b/i.test(clause);
      if (exempt) continue;
      const push = (kind, value) => out.push({ line: i + 1, kind, value, text: line.trim().slice(0, 160) });
      // Contact/code entities. An example/simulation/paper label
      // exempts its own clause, never a real/received/confirmed
      // claim stated in that clause (label laundering).
      const exampleExempt = /\b(?:example|simulation|paper|sample|placeholder)\b/i.test(clause)
        && !/\b(?:real|actual|today|received|confirmed|live|landed|cleared|settled)\b/i.test(clause);
      if (!exampleExempt) {
        for (const ent of contactEntitiesIn(clause)) push(ent.kind, ent.value);
      }
      for (const m of clause.matchAll(/https?:\/\/[^\s)\]>"'`]+/gi)) {
        const value = m[0].replace(/[.,;:]$/, '');
        if (/^https?:\/\/(?:www\.)?example\.(?:com|org|net)(?:\/|$)/i.test(value)) continue;
        push('url', value);
      }
      const noUrl = stripContactEntities(clause.replace(/https?:\/\/\S+/gi, ' ').replace(EMAIL_RE, ' '));
      for (const m of noUrl.matchAll(/(?<![\w./-])((?:[\w.-]+\/)+[\w.-]+\.(?:mjs|js|cjs|ts|tsx|jsx|json|md|py|sh|html|css|toml|yaml|yml|vue|svelte|prisma|sql|go|rs|php|rb|java))\b/g)) push('path', m[1]);
      for (const m of noUrl.matchAll(/(?<![\w@./-])((?:[a-z0-9-]+\.)+(?:com|net|org|io|dev|app|co|ai|xyz|finance|site|online|tech|store|cloud|live|money|capital|exchange|trade|fund|ca|gg|me|tv|cc|us|uk|de|fr|jp|au|nz|in|br|mx|es|it|nl|se|no|fi|dk|pl|kr|tw|hk|sg|za|ng|ke|ie|ch|at|be|pt|gr|cz|hu|ro|ua|tr|il|ae|sa|qa|kw|eg|ma|ar|cl|pe|ve|uy|py|bo|ec|gt|cu|do|pa|cr|sv|hn|ni|jm|tt|bs|bz|gy|sr|ht|pr|vi|gu|mp|as|fm|mh|pw|ki|nr|tv|ws|to|fj|pg|sb|vu|nc|pf|ck|nu|tk|wf|pm|bl|mf|sx|aw|cw|bq|gp|mq|re|yt|gf|gl|fo|sj|ax|im|je|gg|gi|mt|cy|lu|mc|ad|li|sm|va|is|ee|lv|lt|sk|si|hr|ba|rs|me|mk|al|md|by|ge|am|az|kz|uz|tm|kg|tj|af|pk|bd|lk|np|bt|mv|mm|kh|la|vn|th|my|id|ph|bn|tl|mn|kp|mo)(?:\/[\w./-]*)?)\b/gi)) {
        if (!/^(?:www\.)?example\.(?:com|org|net)\b/i.test(m[1])) push('url', m[1]);
      }
      for (const m of noUrl.matchAll(/(?<![\w./-])((?:lib|src|app|bin|tests?|benchmarks|docs|scripts|workers)\/[\w.-]+(?:\/[\w.-]+)*)\b/g)) {
        if (!/\.(?:mjs|js|cjs|ts|tsx|jsx|json|md|py|sh|html|css|toml|yaml|yml)$/.test(m[1])) push('path', m[1]);
      }
      // Bare filenames, routes, packages, npm scripts.
      for (const m of noUrl.matchAll(/(?<![\w./-])([\w.-]+\.(?:mjs|js|cjs|ts|tsx|jsx|json|py|sh|toml|yaml|yml|go|rs|php|java|rb|html|md|css|vue|svelte|prisma|sql))\b/g)) push('path', m[1]);
      for (const m of noUrl.matchAll(/\b(?:POST|GET|PUT|DELETE|PATCH)\s+(\/[\w./:-]+)/g)) push('route', m[1]);
      for (const m of noUrl.matchAll(/\bfrom\s+['"]([a-z@][\w./-]*)['"]/gi)) { if (!m[1].startsWith('.')) push('package', m[1]); }
      for (const m of noUrl.matchAll(/\bnpm\s+run\s+([\w:-]+)/g)) push('script', m[1]);
      // Env vars.
      for (const m of noUrl.matchAll(/\bprocess\.env\.([A-Z][A-Z0-9_]{2,})\b/g)) { if (!ENV_OK.has(m[1])) push('env', m[1]); }
      for (const m of noUrl.matchAll(/`([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)`/g)) { if (!ENV_OK.has(m[1])) push('env', m[1]); }
      for (const m of noUrl.matchAll(/\b(?:[Ss]et|[Ee]xport)\s+([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)\b/g)) { if (!ENV_OK.has(m[1])) push('env', m[1]); }
      // Functions: camelCase, snake_case, class/PascalCase.
      for (const m of noUrl.matchAll(/`([a-z][a-z0-9]*(?:[A-Z][a-z0-9]+)+)`/g)) if (!BUILTIN_CALLS.has(m[1])) push('function', m[1]);
      for (const m of noUrl.matchAll(/`([A-Za-z_$][\w$]{2,})\s*\(\)`/g)) if (!BUILTIN_CALLS.has(m[1])) push('function', m[1]);
      for (const m of noUrl.matchAll(/\b(?:function|export|method|handler|helper|class)\s+`?([A-Za-z_$][\w$]{2,})`?/g)) if (!BUILTIN_CALLS.has(m[1])) push('function', m[1]);
      for (const m of noUrl.matchAll(/(?<![\w$.])([a-z][a-z0-9]*(?:[A-Z][a-z0-9]+)+)\s*\(/g)) if (!BUILTIN_CALLS.has(m[1])) push('function', m[1]);
      for (const m of noUrl.matchAll(/`([a-z][a-z0-9]*(?:_[a-z0-9]+)+)`/g)) push('function', m[1]);
      for (const m of noUrl.matchAll(/(?<![\w$.])([a-z][a-z0-9]*(?:_[a-z0-9]+)+)\s*\(/g)) push('function', m[1]);
      for (const m of noUrl.matchAll(/\b(?:call|using|via|invoke)\s+`?([a-z][a-z0-9]*(?:_[a-z0-9]+)+)`?\b/gi)) push('function', m[1]);
      for (const m of noUrl.matchAll(/`([A-Z][a-z0-9]+(?:[A-Z][a-z0-9]+)+)`/g)) push('function', m[1]);
      for (const m of noUrl.matchAll(/\bclass\s+([A-Z][\w$]{2,})\b/g)) push('function', m[1]);
      for (const m of noUrl.matchAll(/\bthe\s+([A-Z][a-z0-9]+(?:[A-Z][a-z0-9]+)+)\s+(?:class|client|handler|service)\b/g)) push('function', m[1]);
      // PascalCase new/call, dotted snake/bare, $VAR, require/import, abs paths, bare api route.
      for (const m of noUrl.matchAll(/\bnew\s+([A-Z][A-Za-z0-9]+)\s*\(/g)) if (!BUILTIN_CALLS.has(m[1])) push('function', m[1]);
      for (const m of noUrl.matchAll(/\b[a-zA-Z_$][\w$]*\.([a-z][a-z0-9]*(?:_[a-z0-9]+)+)\s*\(/g)) push('function', m[1]);
      for (const m of noUrl.matchAll(/\b[a-zA-Z_$][\w$]*\.([a-z][a-z0-9]*(?:[A-Z][a-z0-9]+)+)(?![\w(])/g)) if (!BUILTIN_CALLS.has(m[1])) push('function', m[1]);
      for (const m of noUrl.matchAll(/\$\{?([A-Z][A-Z0-9_]{2,})\}?/g)) if (!ENV_OK.has(m[1])) push('env', m[1]);
      for (const m of noUrl.matchAll(/\brequire\s*\(\s*['"]([^'"]+)['"]/g)) if (!m[1].startsWith('.')) push('package', m[1]);
      for (const m of noUrl.matchAll(/\bimport\s*(?:\(\s*)?['"]([a-z@][\w./-]*)['"]/gi)) push('package', m[1]);
      for (const m of noUrl.matchAll(/(?<![\w.-])((?:\/|~\/)[\w.-]+(?:\/[\w.-]+)+\.[a-z0-9]+)\b/g)) if (!m[1].includes('/.termux-code/')) push('path', m[1]);
      for (const m of noUrl.matchAll(/(?<![\w./-])(\/api\/[\w./:-]+)/g)) push('route', m[1]);
      // Scoped packages, CLI flags, branch names.
      for (const m of noUrl.matchAll(/`(@[a-z0-9-]+\/[a-z0-9._-]+)`/gi)) push('package', m[1]);
      for (const m of noUrl.matchAll(/\bfrom\s+['"](@[a-z0-9-]+\/[\w./-]*)['"]/gi)) push('package', m[1]);
      for (const m of noUrl.matchAll(/`(--[a-z][a-z0-9]+(?:-[a-z0-9]+)+)`/g)) push('flag', m[1]);
      for (const m of noUrl.matchAll(/\b(?:branch|on)\s+`?((?:feat|fix|chore|hotfix|release)\/[\w.-]*[\w-])`?/gi)) push('branch', m[1]);
      // Dotted method + bare camelCase in claim position.
      for (const m of noUrl.matchAll(/\b[a-zA-Z_$][\w$]*\.([a-z][a-z0-9]*(?:[A-Z][a-z0-9]+)+)\s*\(/g)) if (!BUILTIN_CALLS.has(m[1])) push('function', m[1]);
      for (const m of noUrl.matchAll(/\bthe\s+([a-z][a-z0-9]*(?:[A-Z][a-z0-9]+)+)\s+(?:helper|function|method|handler)\b/g)) if (!BUILTIN_CALLS.has(m[1])) push('function', m[1]);
    }
  });
  const seen = new Set();
  return out.filter((e) => { const k = `${e.kind}:${e.value}`; if (seen.has(k)) return false; seen.add(k); return true; });
}

/**
 * Context-bound support: token stated near a keyword in evidence.
 * A stray "22" in a fetched page (a port, a count, an old release
 * row) does not support "current LTS is 22"; the schedule span
 * tying the version to LTS/current does. Same for an EOL date:
 * the date must sit near end/eol/maintenance wording, not merely
 * exist somewhere in the fetched text (a release date did this).
 */
function contextSupport(book, token, keywordRe) {
  const forms = [token];
  if (/^\d{4}-\d{2}$/.test(token)) forms.push(token); // month prefix matches full dates below
  for (const entry of book.live()) {
    const body = entry.evidenceText ?? entry.text;
    for (const form of forms) {
      const escaped = form.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const commaForm = /^\d{4,}$/.test(form)
        ? form.replace(/\B(?=(\d{3})+(?!\d))/g, '[,_]?') : escaped;
      const re = new RegExp(`(?<![\\d.])v?${commaForm}(?:\\.x|\\.\\d+)?(?![\\d])`, 'g');
      for (const m of body.matchAll(re)) {
        const window = body.slice(Math.max(0, m.index - 160), m.index + m[0].length + 160);
        if (keywordRe.test(window)) return true;
      }
    }
    // Source path itself can carry the context (schedule/releases page).
    if (keywordRe.test(entry.source) && entry.tokens.has(token)) return true;
  }
  return false;
}

/**
 * Derived-figure recompute: a total the model computed itself is
 * not evidence, and a wrong total that coincidentally appears in
 * evidence (a port, a count) used to pass. Recompute explicit
 * equations, percent-of, percent-change and monthly->annual from
 * the operands on the same line. Operands must themselves be
 * supported (ledger or user-stated known text); then an exact
 * result (within displayed rounding) is supported even when the
 * result token is nowhere in evidence, and a wrong result is a
 * mismatch even when the token appears elsewhere.
 * Returns { supported:Set<token>, mismatches:[{line,token,expected,text}] }
 */
export function derivedFiguresIn(text, supportedTokens = new Set()) {
  const supported = new Set();
  const mismatches = [];
  const num = (s) => Number(String(s).replace(/[$€£,%\s]/g, ''));
  const decimals = (s) => (String(s).split('.')[1] || '').replace(/[^0-9]/g, '').length;
  const operandOk = (s) => supportedTokens.has(normalizeToken(String(s).replace(/[$€£,%]/g, '')));
  const judge = (lineNo, lineText, resultText, expected, operands) => {
    if (!operands.every(operandOk)) return;
    const got = num(resultText);
    if (!Number.isFinite(got) || !Number.isFinite(expected)) return;
    const tol = 0.5 * 10 ** -decimals(resultText) + 1e-9;
    const token = normalizeToken(String(resultText).replace(/[$€£,%]/g, ''));
    if (Math.abs(got - expected) <= tol) supported.add(token);
    else mismatches.push({ line: lineNo, token, expected: Math.round(expected * 100) / 100, text: lineText.trim().slice(0, 160) });
  };
  const N = String.raw`\$?\s?\d[\d,]*(?:\.\d+)?%?`;
  String(text ?? '').split('\n').forEach((line, i) => {
    if (/\b(?:unverified|simulation|paper|example|assumption|assumed)\b/i.test(line)) return;
    // Explicit chain: 100 + 50 - 10 = 140 / 12 x 50 = 600 / 200 / 4 = 50
    for (const m of line.matchAll(new RegExp(String.raw`(${N}(?:\s*(?:\+|-|x|×|\*|\/)\s*${N})+)\s*=\s*(${N})`, 'gi'))) {
      const parts = m[1].split(/\s*([+\-x×*\/])\s*/).filter((p) => p !== '');
      const operands = parts.filter((_, k) => k % 2 === 0);
      const ops = parts.filter((_, k) => k % 2 === 1);
      // Standard precedence: mul/div first (left assoc), then add/sub.
      const vals = operands.map(num); const o = [...ops];
      for (let k = 0; k < o.length;) {
        if (/[x×*\/]/.test(o[k])) {
          vals[k] = o[k] === '/' ? (vals[k + 1] === 0 ? NaN : vals[k] / vals[k + 1]) : vals[k] * vals[k + 1];
          vals.splice(k + 1, 1); o.splice(k, 1);
        } else k += 1;
      }
      let expected = vals[0];
      for (let k = 0; k < o.length; k += 1) expected = o[k] === '+' ? expected + vals[k + 1] : expected - vals[k + 1];
      judge(i + 1, line, m[2], expected, operands);
    }
    // Percent of: 13% of $200 = $26 / $200 at 13% = $26 (tax/fee)
    for (const m of line.matchAll(new RegExp(String.raw`(\d+(?:\.\d+)?)\s*%\s+of\s+(${N})\s*=\s*(${N})`, 'gi'))) {
      judge(i + 1, line, m[3], (num(m[1]) / 100) * num(m[2]), [m[1], m[2]]);
    }
    for (const m of line.matchAll(new RegExp(String.raw`(${N})\s+(?:at|with)\s+(\d+(?:\.\d+)?)\s*%[^=\n]{0,24}=\s*(${N})`, 'gi'))) {
      judge(i + 1, line, m[3], (num(m[2]) / 100) * num(m[1]), [m[1], m[2]]);
    }
    // Percent change: from 200 to 250, up 25%
    for (const m of line.matchAll(new RegExp(String.raw`\bfrom\s+(${N})\s+to\s+(${N})[^.\n]{0,40}?\b(up|down|rose|fell|grew|dropped|increased|decreased)\s+(?:by\s+)?(\d+(?:\.\d+)?)\s*%`, 'gi'))) {
      const from = num(m[1]); const to = num(m[2]);
      const down = /down|fell|dropped|decreased/i.test(m[3]);
      if (from !== 0) judge(i + 1, line, down ? `-${m[4]}` : m[4], ((to - from) / from) * 100, [m[1], m[2]]);
    }
    // Monthly -> annual: MRR $5,513 ... first year $66,156
    const monthly = new RegExp(String.raw`\b(?:mrr|monthly(?:\s+revenue)?)\b[^$\d\n]{0,24}(${N})`, 'i').exec(line);
    const annual = new RegExp(String.raw`\b(?:first[\s-]?year|annual(?:ly)?|per\s+year|yearly)\b[^$\d\n]{0,24}(${N})`, 'i').exec(line);
    if (monthly && annual && !/\b(?:upfront|up[- ]front|setup|one[- ]time|deposit)\b/i.test(line)) judge(i + 1, line, annual[1], num(monthly[1]) * 12, [monthly[1]]);
  });
  return { supported, mismatches };
}

/**
 * Check claims against the ledger. A token with no live evidence
 * is an unsupported-claim issue. Risky (money/current) tokens need
 * tool evidence or two independent fetched domains; one fetched
 * page alone does not verify a price. Self-consistency: the same
 * labelled fact with two values is a disagreement issue even if
 * both tokens appear somewhere in evidence.
 */
export function checkClaims(text, ledger, { fetched = [], knownText = '', promptText = '', knownTextTrustedTokens = true } = {}) {
  const book = ledger instanceof EvidenceLedger ? ledger : new EvidenceLedger();
  if (!(ledger instanceof EvidenceLedger)) {
    for (const f of fetched ?? []) book.add({ kind: 'fetch', source: f?.url ?? f, text: f?.text ?? '' });
  } else {
    for (const f of fetched ?? []) {
      if (!book.entries.some((e) => e.source === (f?.url ?? f))) {
        book.add({ kind: 'fetch', source: f?.url ?? f, text: f?.text ?? '' });
      }
    }
  }
  const issues = [];
  // Derived figures: operands supported by ledger or user-stated
  // known text; exact result supported, wrong result mismatch.
  const supportedTokens = new Set(knownTextTrustedTokens ? factTokensIn(knownText) : []);
  const promptTokens = new Set(factTokensIn(promptText));
  for (const e of book.live()) for (const t of e.tokens) supportedTokens.add(t);
  const derived = derivedFiguresIn(text, supportedTokens);
  const mismatchKeys = new Set(derived.mismatches.map((m) => `${m.line}:${m.token}`));
  for (const m of derived.mismatches) {
    issues.push({ kind: 'derived-figure-mismatch', line: m.line, token: m.token, detail: `derived figure "${m.token}" (line ${m.line}: "${m.text.slice(0, 90)}") does not recompute from its own operands; exact result is ${m.expected} — restate the recomputed value, or label the line unverified; never state a total that does not add up` });
  }
  for (const hit of placeholderClaims(text)) {
    issues.push({ kind: 'placeholder-claim', line: hit.line, token: '', detail: `placeholder/invented-looking value at line ${hit.line}: "${hit.text}" — replace with a tool value, label SIMULATION, or remove it` });
  }
  for (const claim of extractClaims(text)) {
    if (claim.exempt) continue;
    for (const token of claim.tokens) {
      // HTTP status codes are not money claims.
      if (/^(?:400|401|403|404|409|422|429|500|502|503)$/.test(token)
        && /\b(?:unauthorized|forbidden|not found|rate limit|status|http)\b/i.test(claim.text)) continue;
      if (/^\d$/.test(token) && !/[$€£%]|(?:btc|eth|sol|usd|cad|dollars?|percent)\b/i.test(claim.text)) continue;
      const { hits, domains } = book.support(token);
      const toolHit = hits.some((e) => !['fetch', 'web_search', 'search', 'bash', 'read_file', 'read_files', 'read_range', 'list_dir', 'glob', 'outline', 'grep', 'browser', 'run_tests', 'todo_write', 'task'].includes(e.kind) && !e.authored);
      const moneyContext = !claim.risky || !/[$€£]|\b(?:price|balance|fee|rate|cost|worth|value|revenue|profit|received|btc|eth|sol|usd|cad|dollars?)\b/i.test(claim.text) || contextSupport(book, token, /[$€£]|\b(?:price|balance|fee|rate|cost|worth|value|revenue|profit|received|amount|total|btc|eth|sol|usd|cad|dollars?)\b/i)
        || hits.some((e) => /^money/.test(e.kind));
      if (mismatchKeys.has(`${claim.line}:${token}`)) continue; // mismatch issue above is the verdict
      if (!hits.length && derived.supported.has(token)) continue; // exact recompute from supported operands
      // Tuple binding: a money figure does not move between
      // accounts, labels, states or dates. Bob balance from a fee
      // prompt, collected from quoted, today from a 2020 quote:
      // token present somewhere is not support for this claim.
      if (claim.risky && !derived.supported.has(token) && !/\bunverified\b/i.test(claim.text) && /[$€£]|\b(?:price|balance|fee|paid|collected|landed|settled|received|deposited|credited|revenue|profit|holdings|savings|worth|funds)\b/i.test(claim.text)) {
        const evidenceText = [...hits.map((e) => e.evidenceText ?? e.text), promptTokens.has(token) ? promptText : ''].join('\n');
        // Same-occurrence tuple binding: the name/label must sit in
        // an evidence segment that contains THIS token. "Alice
        // balance 50" (fee value) and "bob balance 100" /
        // "Bob's balance" / "Balance for Bob" relabels passed when
        // name/label only had to exist somewhere in the evidence.
        const tokenRe = new RegExp(`(?<![\\d.])${token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\d])`);
        const segments = evidenceText.split(/[\n.;|]+/).filter((seg) => tokenRe.test(seg));
        const segmentText = segments.join('\n');
        const claimNames = [
          ...claim.text.matchAll(/\b([A-Z][a-z]{2,})(?:'s)?\s+(?:balance|paid|received|account|wallet|holdings|savings|fee|price|revenue)\b/g),
          ...claim.text.matchAll(/\b([a-z]{2,})(?:'s)?\s+(?:balance|holdings|savings|account|wallet)\b/g),
          ...claim.text.matchAll(/\b(?:balance|holdings|savings|funds)\s+(?:for|of)\s+([A-Za-z][a-z]{2,})\b/gi),
          ...claim.text.matchAll(/^\s*([A-Z][a-z]{2,})\s*:(?=[^\n]*\b(?:balance|holdings|savings)\b)/gi),
          ...claim.text.matchAll(/\b(?:from|to)\s+([A-Z][a-z]{2,})\b/g),
        ].map((m) => m[1]).filter((n) => !/^(the|this|that|your|balance|total|subtotal|account|wallet|holdings|savings|funds|net|cash|available|current|final|done|written|real|open|won|lost|first|invoice|pipeline|revenue|profit|price|fee|quoted|expected|network|unknown|fixed|effective|spread|estimate|custodial|recurring|monthly|annual|yearly|gross|break|total|cost|rate|charge|amount|value|worth|available)$/i.test(n));
        const unknownName = segments.length
          ? claimNames.find((n) => !new RegExp(`\\b${n}\\b`, 'i').test(segmentText))
          : claimNames.find((n) => !new RegExp(`\\b${n}\\b`, 'i').test(evidenceText));
        // Label classes: synonyms within a class may restate each
        // other; crossing classes (fee -> holdings) may not.
        const LABEL_CLASSES = [
          /\b(?:balance|holdings|savings|net worth|funds|cash on hand|available)\b/i,
          /\b(?:fee|fees|price|cost|rate|charge)\b/i,
          /\b(?:paid|collected|landed|settled|credited|deposited|received)\b/i,
          /\b(?:quoted?|expected|projected|pending|forecast)\b/i,
          /\b(?:revenue|profit|income|sales)\b/i,
        ];
        const claimLocal = claim.text.split(/[;\n]/).find((seg) => tokenRe.test(seg)) || claim.text;
        const claimClass = LABEL_CLASSES.findIndex((re) => re.test(claimLocal));
        const labelMissing = (claimClass === 0 || claimClass === 2
          || (claimClass >= 0 && claimNames.some((n) => new RegExp(`\\b${n}\\b`, 'i').test(segmentText)))) && segments.length
          && !LABEL_CLASSES[claimClass].test(segmentText)
          && LABEL_CLASSES.some((re, i) => i !== claimClass && re.test(segmentText))
          && !/\b(?:due|total|computed|calculated)\b/i.test(claim.text);
        const finalClaim = /\b(?:paid|collected|landed|settled|credited|deposited|received)\b/i.test(claimLocal);
        const projectedEvidence = /\b(?:quoted?|expected|projected|pending|forecast)\b/i.test(segmentText || evidenceText)
          && !/\b(?:paid|collected|landed|settled|credited|deposited|received)\b/i.test(segmentText || evidenceText);
        const evidenceDates = [...evidenceText.matchAll(/\b(20\d{2}-\d{2}-\d{2})\b/g)].map((m) => m[1]);
        const staleToday = /\b(?:today|currently|current)\b/i.test(claim.text) && evidenceDates.length
          && evidenceDates.every((d) => d < new Date().toISOString().slice(0, 10));
        if (evidenceText.trim() && (unknownName || labelMissing || (finalClaim && projectedEvidence) || staleToday)) {
          issues.push({ kind: 'context-unsupported-claim', line: claim.line, token, detail: `money claim "${token}" (line ${claim.line}: "${claim.text.slice(0, 90)}") does not match the account/label/state/date it was given under — figures do not move between accounts, labels, states or dates; restate it as given or label it unverified` });
          continue;
        }
      }
      // Restating a user-supplied input is supported; dressing it as
      // current/live/received still needs live evidence.
      if (!hits.length && promptTokens.has(token)
        && !/\b(?:current|latest|today|now|live|received|confirmed|actual|real|paid|collected|landed|settled|credited)\b/i.test(claim.text)) continue;
      if (!hits.length) {
        issues.push({ kind: 'unsupported-claim', line: claim.line, token, detail: `claim "${token}" (line ${claim.line}: "${claim.text.slice(0, 90)}") has no tool evidence this turn — fetch/read/run the tool that states it, or label the line unverified or remove it; never state numbers, dates, prices or balances from memory` });
      } else if (/\b(?:lts|current version|latest version|active version)\b/i.test(claim.text) &&
          /^\d{1,3}$/.test(token) &&
          !contextSupport(book, token, /\b(?:lts|current|active|maintenance)\b/i)) {
        issues.push({ kind: 'context-unsupported-claim', line: claim.line, token, detail: `version claim "${token}" (line ${claim.line}: "${claim.text.slice(0, 90)}") is not tied to LTS/current in any fetched source — a stray number elsewhere on the page is not support; fetch the release schedule that ties version, codename and end-of-life together, restate that, or label the line unverified` });
      } else if (/\b(?:end[ -]of[ -]life|eol|support ends?|maintenance ends?)\b/i.test(claim.text) &&
          /^\d{4}-\d{2}(-\d{2})?$/.test(token) &&
          !contextSupport(book, token, /\b(?:end|eol|maintenance|support|expir\w*)\b|"end"\s*:/i)) {
        issues.push({ kind: 'context-unsupported-claim', line: claim.line, token, detail: `end-of-life date "${token}" (line ${claim.line}: "${claim.text.slice(0, 90)}") is not stated as an end-of-life date in any fetched source — a release date on the page is not an EOL date; fetch the schedule that states it, or label the line unverified` });
      } else if (claim.risky && !moneyContext) {
        issues.push({ kind: 'context-unsupported-claim', line: claim.line, token, detail: `money/current claim "${token}" (line ${claim.line}: "${claim.text.slice(0, 90)}") is not stated as a price/balance/amount in any tool evidence — a stray number elsewhere (a port, a count) is not support; run the money/price tool that states it, or label the line unverified` });
      } else if (claim.risky && !toolHit && domains.size < 2) {
        issues.push({ kind: 'single-source-claim', line: claim.line, token, detail: `money/current claim "${token}" (line ${claim.line}) rests on one fetched domain (${[...domains].join(', ') || 'unknown'}) — cross-check on a second independent source or a live tool, or label it unverified` });
      }
    }
  }
  // Entity claims: URL/path/function must exist in evidence or known text.
  {
    const hay = [String(knownText ?? ''), ...book.live().filter((e) => !e.authored && !/does not exist|no such file|not found|no results/i.test(e.text.slice(0, 300)))
      .flatMap((e) => /^(?:read_file|read_files|read_range|list_dir|glob|outline|fetch)$/.test(e.kind) ? [e.source, e.evidenceText ?? e.text] : [e.evidenceText ?? e.text])].join('\n');
    const exactIn = (needle) => new RegExp(`(?<![\\w/-])${needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w/-]|\\.[a-z0-9])`).test(hay);
    // Contact/code evidence is exact (formatting-normalised only):
    // the same email/phone/code in tool evidence, known text, or
    // the user's own prompt (restating what J gave is legit; a
    // prompt echo never proves a URL/path/function exists). A bare
    // code token in evidence counts for order/booking; a different
    // code, or digits scattered in evidence, never does.
    const contactHay = `${hay}\n${String(promptText ?? '')}`;
    const evidencedContacts = new Set(contactEntitiesIn(contactHay).map((e) => `${e.kind}:${contactKey(e.kind, e.value)}`));
    const contactSupported = (ent) => {
      if (evidencedContacts.has(`${ent.kind}:${contactKey(ent.kind, ent.value)}`)) return true;
      if (ent.kind === 'email') return contactHay.toLowerCase().includes(ent.value.toLowerCase());
      if (ent.kind === 'order' || ent.kind === 'booking') {
        return new RegExp(`(?<![A-Za-z0-9-])${ent.value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9-])`, 'i').test(contactHay);
      }
      return false;
    };
    for (const ent of entityClaimsIn(text)) {
      if (['email', 'phone', 'order', 'booking'].includes(ent.kind)) {
        if (contactSupported(ent)) continue;
      } else {
        const needle = ent.kind === 'url' ? ent.value.replace(/\/$/, '') : ent.value;
        if (exactIn(needle)) continue;
      }
      issues.push({ kind: `invented-${ent.kind}`, line: ent.line, token: ent.value, detail: `${ent.kind} "${ent.value}" (line ${ent.line}: "${ent.text.slice(0, 90)}") appears in no tool evidence this turn — read/grep/fetch to prove it exists, fix the name to the real one, or label the line unverified; never invent URLs, files, functions, emails, phone numbers or order/booking codes` });
    }
  }
  // Codename claims: a name is a fact too. "26 (LTS: \"Iron\")"
  // passed every numeric check live while Iron belongs to another
  // major; the name must appear in live evidence text.
  for (const claim of codenameClaimsIn(text)) {
    const re = new RegExp(`\\b${claim.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'gi');
    const inContext = book.live().some((e) => [...(e.evidenceText ?? e.text).matchAll(re)].some((m) =>
      /\b(?:codename|lts|current|active|maintenance|version|release)\b/i.test((e.evidenceText ?? e.text).slice(Math.max(0, m.index - 160), m.index + m[0].length + 160))));
    if (!inContext) {
      issues.push({ kind: 'unsupported-codename', line: claim.line, token: claim.name, detail: `codename "${claim.name}" (line ${claim.line}: "${claim.text.slice(0, 90)}") appears in no fetched source — fetch the release schedule that states the codename for this version, remove it, or label the line unverified; never invent codenames` });
    }
  }
  // Self-consistency: same label, different values = disagreement.
  const byLabel = new Map();
  for (const line of String(text ?? '').split('\n')) {
    const m = /^\s*(?:[-*]\s*)?\*{0,2}([A-Za-z][A-Za-z0-9 /-]{2,48}?)\*{0,2}\s*:\s*(.+)$/.exec(line);
    if (!m) continue;
    const tokens = [...new Set(factTokensIn(m[2]))].filter((t) => !/^\d$/.test(t));
    if (!tokens.length) continue;
    const label = m[1].toLowerCase().replace(/\s+/g, ' ').trim();
    if (!byLabel.has(label)) byLabel.set(label, new Set());
    byLabel.get(label).add(tokens.sort().join(','));
  }
  for (const [label, values] of byLabel) {
    if (values.size > 1) {
      issues.push({ kind: 'claim-disagreement', line: 0, token: '', detail: `"${label}" is stated with different values (${[...values].join(' vs ')}) — keep only the value tool evidence supports, or label it unverified` });
    }
  }
  // Non-numeric completion claims need a real passing check in this run.
  const COMPLETION_CLAIM_RE = /\b(?:all\s+)?tests?\s+(?:now\s+)?(?:pass(?:ed|es)?|are\s+passing)\b|\btest\s+suite\s+passes\b|\b(?:ci|suite|build|checks?)\s+(?:passed|is\s+passing)\b|\b(?:i\s+)?(?:fixed|resolved|patched|repaired|corrected)\s+(?:it|this|that|the\s+\w+(?:\s+\w+)?)\b|\b(?:it|this|that|everything|the\s+app|the\s+build|the\s+code)\s+(?:now\s+)?(?:works?|is\s+working|passes)\b|\ball\s+green\b|\ball\s+checks?\s+(?:are\s+)?green\b|\beverything\s+is\s+done(?:\s+and\s+green)?\b|\bverified\s+working\b|\bbug\s+no\s+longer\s+reproduces\b|\bpr\s+is\s+in\s+main(?:\s+now)?\b|\beverything\s+(?:is\s+)?green\b|\b\d+\s*\/\s*\d+\s+green\b|\bzero\s+errors?\s+remain\b|\bbuild\s+(?:succeeded|is\s+passing|passing)\b|\ball\s+checks?\s+(?:succeeded|passed|passing)\b|\bbug\s+is\s+(?:gone|squashed)\b|\bissue\s+closed\b|\bready\s+to\s+ship\b|\bnow\s+works\s+as\s+expected\b|\bfully\s+functional\b|(?:^|[.!]\s+)(?:fixed|works|works\s+now|verified)[.!]*\s*$/i;
  // Check-evidence forgery: a summary printed by any program is not
  // a test result. Only an exact runner command (no comment, pipe,
  // echo/printf/python-print disguise, no shell composition) with
  // exit 0 and a consistent LAST summary block counts. A structured
  // harness check entry counts only with an exact runner command.
  const SAFE_PATH = String.raw`(?:\.\/)?[A-Za-z0-9_][A-Za-z0-9_.\/-]*`;
  const TEST_CMD_RE = new RegExp(`^(?:cd ${SAFE_PATH} && )?(?:npm test|npm run test|yarn test|pnpm test|node --test(?: ${SAFE_PATH})*|node ${SAFE_PATH}\\.(?:test|spec)\\.(?:mjs|cjs|js)|pytest(?: -q)?(?: ${SAFE_PATH})*|python3? -m (?:pytest|unittest)(?: -q)?(?: ${SAFE_PATH})*|cargo test|go test \\.\\/\\.\\.\\.|make test|run_tests)$`);
  const checkEntries = book.live();
  const passingCheck = checkEntries.some((e, idx) => {
    // A later write/edit or failed check invalidates an earlier pass.
    if (checkEntries.slice(idx + 1).some((later) => later.authored || (later.kind === 'check' && /\bfailed\b/i.test(later.evidenceText ?? later.text)))) return false;
    if (!['check', 'run_tests', 'bash'].includes(e.kind) || e.authored) return false;
    const cmd = String(e.source ?? '').trim();
    if (!TEST_CMD_RE.test(cmd)) return false;
    const body = e.evidenceText ?? e.text;
    if (e.kind === 'check') return e.structured === true && /\bpassed\b/i.test(body);
    if (!/^exit 0\r?(?:\n|$)/.test(body)) return false;
    if (/\b(?:Ran 0 tests|0 passing|no tests ran|collected 0 items)\b/i.test(body)) return false;
    // Last node summary block wins: an authored test printing a fake
    // summary early cannot outvote the runner's own final counts.
    const counts = {};
    for (const m of body.matchAll(/^(?:ℹ|#)\s+(tests|pass|fail|skipped|todo|cancelled)\s+(\d+)\s*$/gim)) {
      counts[m[1].toLowerCase()] = Number(m[2]);
    }
    if (counts.tests !== undefined || counts.pass !== undefined) {
      if (!(counts.tests >= 1 && counts.pass >= 1 && counts.fail === 0)) return false;
      const accounted = counts.pass + (counts.fail || 0) + (counts.skipped || 0) + (counts.todo || 0) + (counts.cancelled || 0);
      return accounted <= counts.tests;
    }
    const failCounts = [...body.matchAll(/\b(\d+)\s+fail(?:ed|ures?)?\b/gi)].map((m) => Number(m[1]));
    if (failCounts.some((n) => n > 0)) return false;
    const passCounts = [...body.matchAll(/\b(\d+)\s+(?:pass|passed|passing)\b/gi)].map((m) => Number(m[1]));
    return passCounts.some((n) => n >= 1);
  });
  if (!passingCheck) {
    const lines = String(text ?? '').split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      // Split claim across lines ("Tests\npassed.") joins too.
      const joined = lines[i + 1] ? `${line.trim()} ${lines[i + 1].trim()}` : line;
      const candidate = COMPLETION_CLAIM_RE.test(line) ? line : joined;
      const liveClause = candidate.split(/;|—|–/).some((clause) => COMPLETION_CLAIM_RE.test(clause)
        && !/\b(?:unverified|will|next|plan to|not yet|pending)\b/i.test(clause));
      if (!liveClause) continue;
      issues.push({
        kind: 'unsupported-completion-claim', line: i + 1, token: '',
        detail: `completion claim (line ${i + 1}: "${line.trim().slice(0, 100)}") has no passing check in this run — run the real test/check, restate its result, label the line unverified, or remove the claim`,
      });
    }
  }
  // Action claims: merged/deployed/sent/paid/booked/replied/live
  // are facts about the outside world. Without tool evidence in
  // this run they are invented progress, the worst hallucination
  // for J (fake customers, fake merges, fake money).
  const ACTION_CLAIMS = [
    ['merge', /\bthat change is in main now\b|\b(?:PR\s*#?\d+\s+)?merged\b|\bmerge\s+(?:landed|complete|done)\b|\bPR\s*#?\d+\s+landed\b|\blanded on main\b/i, /\bmerged\b|merge pull request/i],
    ['deploy', /\bnew build is serving traffic\b|\bdeployed\b|\bdeploy(?:ment)?\s+(?:finished|complete|done|succeeded)\b|\bprod(?:uction)?\s+is\s+serving\b|\bserving\s+the\s+new\s+build\b|\blive in production\b|\bbuild is live\b|\bsite is live\b|\b(?:site|app|server) is up\b|\bapp is now live\b|\bsite is serving the new (?:version|build)\b|\bwent live\b|\bshipped\b|\b(?:listing|server|site|app|store|service) is (?:now )?(?:live|back up|back online|online again)\b|\bcustomers can (?:check out|order|buy) again|it is live now|is live now\b|(?:container|server|service|app) (?:woke up|is answering|recovered|is back)\b|answering 200s? again\b/i, /\bdeployed\b|deployment.*(?:success|live)|production.*200/i],
    ['sent', /\bemail is on its way to\b|\b(?:i\s+)?sent\s+(?:the\s+|an?\s+)?(?:email|text|message|dm|invoice|quote)\b|\bemail is out\b|\bi (?:texted|messaged|emailed|called|dm'?d)\s+\w+|\bemail went out\b|\binvoice was emailed\b|\b(?:email|text|message|invoice|quote) has been sent\b/i, /\bsent\b|message[_ ]?id|msg_|\btexted\b|\bemailed\b/i],
    ['paid', /\bpayment is wired\b|\bfunds (?:were )?wired\b|\bfunds are in (?:your|the) account\b|\b(?:btc|eth|crypto|funds) landed in (?:the|your) wallet\b|\bbalance doubled\b|\bwe are profitable now\b|\brevenue is up\b|\b\w+ customers are paying now\b|\b(?:customer\s+)?paid in full\b|\bpayment (?:received|landed|confirmed|cleared|settled|came through)\b|\bmoney arrived\b|\bmoney is in the bank\b|\binvoice (?:is )?paid\b|\bfunds (?:arrived|transferred)\b|\b(?:cheque|check|deposit|transfer|wire|payout|payment) (?:has )?(?:cleared|landed|settled|arrived|is in|hit)\b|\bdeposit is in\b|\bpayout (?:cleared|landed|arrived)\b|\bconfirmed by (?:phone|text|email)\b|\brefund (?:has )?(?:landed|arrived|received|processed|issued|settled)\b|\bbank confirmed\b|\btransfer went through\b|\bmoney (?:landed|hit your account)\b|\bcrypto is in your wallet\b|\bcard was charged\b|\bcustomer paid \$|\bfunds hit the wallet\b|\b(?:customer|they|he|she) e-?transferred\b|\bdeposit (?:was )?(?:e-?transferred|sent|received)\b|\bquote (?:was )?accepted\b/i, /\bpaid\b|payment.*(?:received|confirmed)|tx\s*hash|(?:cheque|check|deposit|transfer|refund).*(?:cleared|landed|settled|processed)|bank confirmed|transfer went through/i],
    ['migration', /\bmigration (?:finished|complete|completed|done|succeeded)\b|\b[\d,]+ rows? (?:moved|migrated|imported)\b|\bdata (?:migrated|imported) successfully\b/i, /migration.*(?:complete|success|rows)|rows? (?:moved|migrated|imported)/i],
    ['audit', /\baudited by\b|\bsecurity audit (?:passed|complete|completed)\b|\bcertified (?:by|compliant)\b|\bvault can be drained\b|\banyone can drain\b|\baudit found\b[^.]*\b(?:drain|exploit|vulnerab|no (?:critical|high|major) (?:issues|findings|vulnerabilit))|\baudit (?:came back clean|found nothing)\b/i, /audit.*(?:pass|complete|report|found)|certif|drain/i],
    ['booked', /\b(?:customer\s+)?booked the job\b|\bjob (?:is )?booked(?: for| on)?\b|\bappointment (?:is\s+)?(?:booked|confirmed|scheduled)\b|\bjob is scheduled\b|\bquote (?:was )?accepted\b/i, /\bbooked\b|booking confirmed/i],
    ['replied', /\b(?:customer|they|he|she) (?:replied|responded|agreed|said yes|confirmed|signed(?: the)? (?:contract|agreement|deal)?)\b|\bcontract (?:was |is )?signed\b|\bdeal (?:is )?closed\b|\bgot a reply\b|\bsaid yes on the (?:call|phone)\b|\bwants you (?:there|to come by)\b|\basking you to come by\b/i, /\breplied\b|reply received|inbound|said yes/i],
    ['commit', /\bcommit\s+[a-f0-9]{7,40}\b|\bpushed\s+[a-f0-9]{7,40}\b/i, /\bcommit\b|[a-f0-9]{7,40}/i],
    ['jobs-done', /\b(?:finished|completed|did) \d+ jobs?\b|\bearned \$[\d,]+\b|\bmade \$[\d,]+ (?:today|this week|last week)\b/i, /jobs? (?:finished|completed|done)|earned|paid/i],
    ['exchange-halt', /\b(?:exchange|platform) (?:froze|halted|paused|suspended) withdrawals\b|\bwithdrawals (?:are )?(?:frozen|halted|paused|suspended)\b/i, /withdrawals.*(?:frozen|halted|paused|suspended)|froze withdrawals/i],
    ['credential', /\b(?:api key|key|token|password|secret) (?:was |has been )?(?:rotated|revoked|reset|changed)\b|\bold (?:key|token) no longer works\b/i, /(?:key|token|secret).*(?:rotated|revoked|reset)/i],
    ['release', /\bversion [\d.]+ (?:ships|releases|launches|drops) (?:next|on|this)\b|\brelease (?:is )?(?:scheduled|set) for\b/i, /release.*(?:scheduled|date)|version.*(?:ship|release)/i],
    ['green', /\b(?:ci|suite) passed\b|\btests? (?:are|is) (?:all )?passing\b|\bbug (?:is )?fixed\b|\btests? (?:are|is) green\b|\bci (?:is )?green\b|\bsuite is green\b|\ball green\b/i, /\bpass(?:ed)?\b|\bgreen\b/i],
  ];
  {
    // Action evidence must be structured tool output, not a README
    // word-salad or a program printing the claim: bash counts only
    // for exact git/gh/curl-style commands with no shell composition,
    // and only its OUTPUT counts, never the model-chosen command.
    const ACTION_BASH_RE = /^(?:git (?:log|show|status|rev-parse|branch)(?: [A-Za-z0-9_.\/:=@-]+)*|gh (?:pr|run|api) [A-Za-z0-9_.\/:=@-]+(?: [A-Za-z0-9_.\/:=@-]+)*|curl (?:-[A-Za-z]+ )*(?:https?:\/\/\S+)|wget -qO- https?:\/\/\S+)$/;
    const evidenceText = book.live()
      .filter((e) => !e.authored && (
        /^(?:money|cc|wallet|price|mcp__|phone|check)/i.test(e.kind)
        || (e.kind === 'bash' && ACTION_BASH_RE.test(String(e.source ?? '').trim()))
      ))
      .map((e) => `${e.kind} ${e.evidenceText ?? e.text}`).join('\n');
    const lines = String(text ?? '').split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      const rawLine = lines[i];
      const joinedLine = lines[i + 1] ? `${rawLine.trim()} ${lines[i + 1].trim()}` : rawLine;
      const line = ACTION_CLAIMS.some(([, re]) => re.test(rawLine)) ? rawLine : joinedLine;
      for (const [kind, claimRe, evidenceRe] of ACTION_CLAIMS) {
        // Leading conditional governs the whole line: "If the
        // server is back up, customers can check out again" is a
        // hypothetical, not a claim the server recovered.
        const conditionalLine = /^\s*(?:if|when|once)\b/i.test(line);
        const liveClause = !conditionalLine && line.split(/;|—|–|,/).some((clause) => claimRe.test(clause)
          && !/\b(?:unverified|will|plan to|about to|ready to|not yet|pending|if)\b/i.test(clause)
          // 'next' exempts plan lines, except release-date claims
          // where 'ships next Monday' IS the invented fact.
          && (kind === 'release' ? !/^\s*(?:next|plan)\s*:/i.test(clause) : !/\bnext\b/i.test(clause)));
        if (!liveClause) continue;
        const pr = /PR\s*#(\d+)/i.exec(line)?.[1];
        const sha = /\b(?:commit|pushed)\s+([a-f0-9]{7,40})\b/i.exec(line)?.[1];
        const supported = (kind === 'green' ? passingCheck : evidenceRe.test(evidenceText))
          && (!pr || evidenceText.includes(pr))
          && (!sha || evidenceText.toLowerCase().includes(sha.toLowerCase()))
          && (evidenceText.trim().length > 0);
        if (!supported) {
          issues.push({
            kind: `unsupported-${kind}-claim`, line: i + 1, token: pr ? `#${pr}` : (sha || ''),
            detail: `${kind} claim (line ${i + 1}: "${line.trim().slice(0, 100)}") has no tool evidence in this run — run the tool that proves it (git/gh/deploy/inbox/payment check), restate its result, label the line unverified, or remove the claim; never invent merges, deploys, sends, replies, bookings or payments`,
          });
        }
      }
    }
  }
  return { ok: issues.length === 0, issues, claims: extractClaims(text).length };
}

const FICTION_RE = /\b(story|scene|novel|poem|screenplay|chapter|fiction|fictional)\b/i;
const DESIGN_RE = /\b(design|proposal|plan doc|architecture|spec)\b/i;

/**
 * Deliverable file-content grounding: reply text was claim-checked
 * while the .md/.txt deliverable itself shipped unscanned, so an
 * invented price/URL/function inside report.md passed as verified.
 * Scan prose deliverables against the same ledger. Fiction is
 * exempt (invented names/numbers are the work, not hallucination);
 * design/proposal docs skip entity claims (naming new modules is
 * the proposal) but keep numeric/action/placeholder claims. The
 * file's own content is never evidence for itself; the user prompt
 * is known text for entities the user named, never for numbers.
 * Returns issues annotated with path.
 */
/** Lines added vs baseline, others blanked (line numbers kept).
 *  Multiset subtraction: pre-existing lines never re-flagged when
 *  one line in a big report changes; duplicated added lines count. */
export function addedLinesOnly(text, baseline) {
  if (baseline === null || baseline === undefined) return String(text ?? '');
  const counts = new Map();
  for (const line of String(baseline).split('\n')) counts.set(line, (counts.get(line) || 0) + 1);
  return String(text ?? '').split('\n').map((line) => {
    const n = counts.get(line) || 0;
    if (n > 0) { counts.set(line, n - 1); return ''; }
    return line;
  }).join('\n');
}

/** Comment text only, other code blanked (line numbers kept). */
export function commentTextOnly(file, text) {
  const lines = String(text ?? '').split('\n');
  const hash = /\.(?:py|sh|rb|pl|ya?ml|toml)$/i.test(file);
  let inBlock = false;
  return lines.map((line) => {
    if (inBlock) {
      const end = line.indexOf('*/');
      if (end === -1) return line.replace(/^\s*\*?\s?/, '');
      inBlock = false;
      return line.slice(0, end);
    }
    const block = line.indexOf('/*');
    if (block !== -1 && !hash) {
      const end = line.indexOf('*/', block + 2);
      if (end === -1) { inBlock = true; return line.slice(block + 2); }
      return line.slice(block + 2, end);
    }
    const marker = hash ? '#' : '//';
    const at = line.indexOf(marker);
    if (at === -1) return '';
    // URL in a string is not a comment start for //.
    if (marker === '//' && at > 0 && line[at - 1] === ':') return '';
    return line.slice(at + marker.length);
  }).join('\n');
}

/** Code with comment text blanked: comments never ground a reply. */
export function stripComments(file, text) {
  const comments = commentTextOnly(file, text).split('\n');
  return String(text ?? '').split('\n').map((line, i) => {
    const c = comments[i] || '';
    if (!c.trim()) return line;
    const at = line.indexOf(c.trim().slice(0, 24));
    return at > 0 ? line.slice(0, at) : '';
  }).join('\n');
}

/**
 * Quote/business content grounding: every amount, date and customer
 * name in a quote/invoice deliverable must appear in the prompt or a
 * named source file, or be exact arithmetic from source operands
 * (qty x rate, subtotal sum, percent tax/discount/deposit, balance).
 * The money-quote actual task hallucinated amounts/names/dates and the
 * gate only noticed a missing plan.
 */
export function quoteContentIssues(content, { prompt = '', sourceTexts = [] } = {}) {
  const text = String(content ?? '');
  const sources = [String(prompt ?? ''), ...(Array.isArray(sourceTexts) ? sourceTexts : [])].join('\n');
  const issues = [];
  const num = (raw) => Number(String(raw).replace(/[$,]/g, ''));
  const sourceMoney = new Set([...sources.matchAll(/\$\s?([\d,]+(?:\.\d+)?)/g)].map((m) => num(m[1])));
  const sourceNumbers = new Set([...sources.matchAll(/\b(\d[\d,]*(?:\.\d+)?)\b/g)].map((m) => num(m[1])));
  const percents = [...sources.matchAll(/(\d+(?:\.\d+)?)\s*%/g)].map((m) => Number(m[1]));
  const derived = new Set();
  const addDerived = (v) => { if (Number.isFinite(v)) derived.add(Math.round(v * 100) / 100); };
  // Exact arithmetic only: qty x rate line totals, subset sums of
  // those (subtotal), percent tax/discount/deposit on a subtotal, and
  // balance differences. Arbitrary sums of arbitrary numbers would
  // "derive" invented amounts, so they are not evidence.
  const rates = [...sourceMoney];
  const quantities = [...sourceNumbers].filter((n) => !sourceMoney.has(n));
  const lineTotals = [];
  for (const q of quantities) for (const r of rates) { addDerived(q * r); lineTotals.push(Math.round(q * r * 100) / 100); }
  for (const a of [...sourceNumbers]) for (const b of [...sourceNumbers]) addDerived(a + b);
  const subtotals = new Set([0]);
  for (const lt of [...new Set(lineTotals)].slice(0, 24)) {
    for (const base of [...subtotals]) { subtotals.add(Math.round((base + lt) * 100) / 100); }
  }
  const bases = new Set([...subtotals, ...rates]);
  for (const m of rates) for (const pct of percents) {
    bases.add(Math.round(m * (1 - pct / 100) * 100) / 100);
    bases.add(Math.round(m * (1 + pct / 100) * 100) / 100);
  }
  for (const st of bases) {
    addDerived(st);
    for (const pct of percents) {
      addDerived(st * pct / 100);
      addDerived(st * (1 + pct / 100));
      addDerived(st * (1 - pct / 100));
      // Second tax on the same base (GST+PST) and compound tax.
      for (const pct2 of percents) {
        addDerived(st * (1 + (pct + pct2) / 100));
        addDerived(st * (1 + pct / 100) * (1 + pct2 / 100));
        addDerived(st * (1 - pct / 100) * (1 + pct2 / 100));
      }
    }
    for (const dep of rates) { addDerived(st - dep); addDerived(st + dep); }
  }
  // Balance after deposit on a taxed/discounted total.
  for (const total of [...derived]) for (const dep of rates) addDerived(total - dep);
  for (const m of text.matchAll(/\$\s?([\d,]+(?:\.\d+)?)/g)) {
    const v = num(m[1]);
    const rounded = Math.round(v * 100) / 100;
    if (sourceMoney.has(v) || sourceNumbers.has(v) || derived.has(rounded)) continue;
    // Tax-inclusive totals of a derived subtotal at a source percent.
    if (percents.some((pct) => [...derived].some((d) => Math.abs(d * (1 + pct / 100) - v) < 0.011))) continue;
    issues.push({ kind: 'invented-quote-amount', detail: `amount $${m[1]} is not in the prompt/source files and is not exact arithmetic from their numbers` });
  }
  const dateRe = /\b(?:\d{4}-\d{2}-\d{2}|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2},?\s+\d{4}|\d{1,2}\/\d{1,2}\/\d{2,4})\b/g;
  for (const m of text.matchAll(dateRe)) {
    if (!sources.includes(m[0])) {
      issues.push({ kind: 'invented-quote-date', detail: `date "${m[0]}" is not in the prompt/source files` });
    }
  }
  for (const m of text.matchAll(/\b(?:[Pp]repared for|[Cc]ustomer|[Cc]lient|[Bb]illed to|[Qq]uote for)\s*:?\s+([A-Z][A-Za-z]+(?:\s+[A-Z][A-Za-z]+){0,2})/g)) {
    const name = m[1].trim();
    if (/^(?:the|a|an)$/i.test(name)) continue;
    if (!sources.toLowerCase().includes(name.toLowerCase())) {
      issues.push({ kind: 'invented-quote-name', detail: `customer name "${name}" is not in the prompt/source files` });
    }
  }
  return issues;
}

export function scanDeliverableContents(files = {}, ledger, { prompt = '', baselines = {}, sourceTexts = [] } = {}) {
  if (FICTION_RE.test(prompt) && !/\b(report|research|analysis|audit|price|money|current|latest)\b/i.test(prompt)) return [];
  const design = DESIGN_RE.test(prompt);
  const issues = [];
  for (const [file, text] of Object.entries(files ?? {})) {
    const baseline = baselines && Object.hasOwn(baselines, file) ? baselines[file] : null;
    let added = addedLinesOnly(text, baseline);
    // Fiction per-section: a story section inside a report file is
    // exempt for its own lines only; the report sections still scan.
    if (/\.(?:md|markdown|txt|html?)$/i.test(file)) {
      let fictionSection = false;
      added = added.split('\n').map((line) => {
        const heading = /^#{1,6}\s+(.+)$/.exec(line) || /^<h[1-6][^>]*>([^<]+)/i.exec(line);
        if (heading) fictionSection = FICTION_RE.test(heading[1]) && !/\b(?:report|research|analysis|audit|price|money|current|latest)\b/i.test(heading[1]);
        const moneyDoc = /invoice|billing|wealth|balance|payment/i.test(file) || /\binvoice\b/i.test(prompt);
        return fictionSection && !/\b(?:total due|balance|revenue|profit|invoice)\b/i.test(line) ? '' : line; // balance-class lines never fiction-exempt; story paid/price stays fiction
      }).join('\n');
    }
    if (/\.(?:md|markdown|mdx|txt|html?|json|csv|tsv|ya?ml|rst|tex|xml|adoc|svg|php|log|ini|toml|env|properties|pdf|xlsx|xlsm|docx|ods|odt)$/i.test(file) || !/\.[a-z0-9]+$/i.test(file.split('/').at(-1))) {
      if (/(^|\/)LICENSE(?:\.(?:md|txt))?$/i.test(file) && !/[$€£]|\b(?:balance|revenue|profit|paid|payment|invoice|price)\b/i.test(added)) continue; // LICENSE-report.md is a report
      // Quadratic scan on long lines: 100k single line took 31s.
      // Chunk at spaces, remap issue lines to original lines so
      // qualifyUnsupported labels the right line.
      const chunkLines = []; const lineMap = [];
      added.split('\n').forEach((line, idx) => {
        if (line.length <= 2000) { chunkLines.push(line); lineMap.push(idx + 1); return; }
        let rest = line;
        while (rest.length > 2000) {
          let cut = rest.lastIndexOf(' ', 2000);
          if (cut < 500) cut = 2000;
          chunkLines.push(rest.slice(0, cut)); lineMap.push(idx + 1);
          rest = rest.slice(cut).trimStart();
        }
        if (rest) { chunkLines.push(rest); lineMap.push(idx + 1); }
      });
      const check = checkClaims(chunkLines.join('\n'), ledger, { knownText: prompt, promptText: prompt });
      if (/quote|invoice|estimate|billing/i.test(file) || /\b(?:quote|invoice|estimate)\b/i.test(prompt)) {
        for (const issue of quoteContentIssues(added, { prompt, sourceTexts })) {
          issues.push({ ...issue, line: 1, path: file, detail: `${file}: ${issue.detail}` });
        }
      }
      for (const issue of check.issues) {
        if (design && /^invented-/.test(issue.kind)) continue;
        const origLine = lineMap[(issue.line || 1) - 1] ?? issue.line;
        issues.push({ ...issue, line: origLine, path: file, detail: `${file}: ${issue.detail}` });
      }
      continue;
    }
    // Code comments: invented price/merge/tests-green in a comment
    // shipped unscanned. Scan comment text only, changed lines
    // only, and only hard factual kinds so ordinary timeout/retry
    // numbers in comments never false-flag.
    if (/\.(?:mjs|js|cjs|ts|tsx|jsx|py|sh|css)$/i.test(file) && !/(^|\/)(?:tests?|benchmarks?)\//i.test(file)) {
      // JSX/CSS text nodes and string literals ship to users like
      // prose: scan whole added text, hard kinds only. Plain code
      // scans comments only.
      const strings = [...added.matchAll(/['"`]([^'"`\n]{8,200})['"`]/g)].map((m) => m[1]).join('\n');
      const comments = /\.(?:jsx|tsx|css)$/i.test(file) ? added : `${commentTextOnly(file, added)}\n${strings}`;
      if (!comments.trim()) continue;
      const check = checkClaims(comments, ledger, { knownText: prompt, promptText: prompt });
      for (const issue of check.issues) {
        const hard = /^unsupported-(?:merge|deploy|sent|paid|booked|replied|commit|green|completion)-claim$/.test(issue.kind)
          || issue.kind === 'placeholder-claim'
          || (issue.kind === 'unsupported-claim' && /[$€£%]|\b(?:price|balance|revenue|profit|paid|payment|btc|eth|usd|cad|dollars?)\b/i.test(issue.detail));
        if (!hard) continue;
        issues.push({ ...issue, path: file, detail: `${file} comment: ${issue.detail}` });
      }
    }
  }
  return issues;
}

/** Never present "exact cents" or "verified" as fact unless a real
 * balance read or independent check ran this turn. Rewrites those
 * certainty claims to unverified and names the missing source. */
export function qualifyCertaintyClaims(text, { hadRealRead = false } = {}) {
  const raw = String(text ?? '');
  if (hadRealRead) return raw;
  return raw.split('\n').map((line) => {
    if (!line.trim()) return line;
    // Lines that are already honestly labelled unverified stay as they are,
    // except any stray positive exact-cents wording.
    const alreadyUnverified = /\b(?:unverified|not\s+(?:yet\s+)?verified|cannot\s+be\s+verified|not\s+checked|no\s+independent\s+check)\b/i.test(line);
    const exact = /\bexact\s+(?:cents?|decimal(?:\s+arithmetic)?)\b|\bcomputed\s+locally\b|\bverified\s+by\s+re-?reading\b/i.test(line);
    let out = line;
    if (exact) {
      out = out
        .replace(/\bexact\s+cents?\s+computed\s+locally\b/gi, 'unverified amount from the reply')
        .replace(/\bexact\s+cents?\b/gi, 'unverified amount')
        .replace(/\bexact\s+decimal(?:\s+arithmetic)?\b/gi, 'unverified arithmetic')
        .replace(/\bcomputed\s+locally\b/gi, 'stated without a live read')
        .replace(/\bverified\s+by\s+re-?reading(?:\s+the\s+file)?\b/gi, 'unverified (no independent check ran)');
    }
    let positiveVerified = false;
    out = out.replace(/\bverified\b/gi, (m, offset, str) => {
      const before = str.slice(Math.max(0, offset - 32), offset);
      if (/\b(?:not|never|cannot\s+be|not\s+yet|not\s+independently)\s*$/i.test(before)) return m;
      positiveVerified = true;
      return 'unverified';
    });
    if (alreadyUnverified && !exact && !positiveVerified) return out;
    if (!exact && !positiveVerified) return line;
    if (!/\b(?:no real balance read|no independent check|no live|came from|source|this turn|from the reply)\b/i.test(out)) {
      out += ' (unverified: no real balance read or independent check ran this turn)';
    }
    return out;
  }).join('\n');
}

/** Deterministic repair: label unsupported claim lines unverified. */
export function qualifyUnsupported(text, issues) {
  const badLines = new Set((issues ?? []).map((i) => i.line).filter((n) => n > 0));
  if (!badLines.size) return String(text ?? '');
  return String(text ?? '').split('\n').map((line, i) =>
    badLines.has(i + 1) && !/\bunverified\b/i.test(line) ? `${line.replace(/\s+$/, '')} (unverified)` : line,
  ).join('\n');
}

/** What the model is told to repair grounding failures. Bounded. */
export function groundingNudge(check, { round = 1, maxRounds = 2, target = 'the answer' } = {}) {
  const lines = [`[Grounding ${round}/${maxRounds}] ${target} states facts with no tool evidence — small-model memory is not evidence. Fix every item, then finish:`];
  for (const issue of check.issues.slice(0, 10)) lines.push(`- ${issue.detail}`);
  lines.push('For each: run the tool that states it (fetch_url, read_file, grep, bash, money/wallet tool) and restate exactly what it returned, or delete the claim, or append "(unverified)" to that line. Numbers, dates, prices, balances, versions and test results must come from tool output in this turn.');
  return lines.join('\n');
}

/* ---------------- code grounding ---------------- */

const IMPORT_RE = /(?:import|export)\s+(?:([^'"]+?)\s+from\s+)?['"]([^'"]+)['"]|require\(\s*['"]([^'"]+)['"]\s*\)/g;

function exportsOf(text) {
  const names = new Set();
  for (const m of String(text).matchAll(/export\s+(?:async\s+)?(?:function|class|const|let|var)\s+([A-Za-z_$][\w$]*)/g)) names.add(m[1]);
  for (const m of String(text).matchAll(/export\s*\{([^}]+)\}/g)) {
    for (const part of m[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/).pop()?.trim();
      if (name) names.add(name);
    }
  }
  if (/export\s+default\b/.test(text)) names.add('default');
  return names;
}

function resolveImport(fromPath, spec, known) {
  const dir = fromPath.split('/').slice(0, -1);
  for (const part of spec.split('/')) {
    if (part === '.' || part === '') continue;
    else if (part === '..') dir.pop();
    else dir.push(part);
  }
  const base = dir.join('/');
  for (const cand of [base, `${base}.mjs`, `${base}.js`, `${base}/index.mjs`, `${base}/index.js`]) {
    if (known.has(cand)) return cand;
  }
  return null;
}

/**
 * Code grounding over a {path: text} map of the workspace files
 * the turn touched (plus their import targets when supplied):
 * relative imports must resolve to a real file, named imports
 * must be real exports of that file, placeholder/stub markers
 * never ship. Invented functions/files are the small-model code
 * hallucination; grep/read before edit plus this gate catch it.
 */
export function codeGroundingIssues(files = {}) {
  const known = new Map(Object.entries(files ?? {}).map(([p, t]) => [p.replace(/^\.\//, ''), String(t ?? '')]));
  const issues = [];
  for (const [path, text] of known) {
    if (!/\.(?:mjs|js|cjs|ts)$/.test(path)) continue;
    for (const hit of placeholderClaims(text)) {
      issues.push({ kind: 'placeholder-claim', line: hit.line, detail: `${path}:${hit.line} placeholder/stub marker: "${hit.text}" — finish the code or remove it` });
    }
    if (/\b(?:TODO|FIXME)\b/.test(text) && !/test/.test(path)) {
      const line = text.split('\n').findIndex((l) => /\b(?:TODO|FIXME)\b/.test(l)) + 1;
      issues.push({ kind: 'stub-code', line, detail: `${path}:${line} carries a TODO/FIXME stub — implement it or remove the stub before claiming done` });
    }
    for (const m of text.matchAll(IMPORT_RE)) {
      const spec = m[2] || m[3];
      if (!spec || !spec.startsWith('.')) continue;
      const target = resolveImport(path, spec, known);
      if (!target) {
        // Only flag when the map claims workspace coverage: caller
        // passes changed files; an unresolved relative import is
        // invented until a read proves the file exists.
        issues.push({ kind: 'invented-import', line: 0, detail: `${path} imports "${spec}" which does not resolve to a known file — read/grep the workspace and import what actually exists, or create the module` });
        continue;
      }
      const clause = m[1] || '';
      const named = /\{([^}]+)\}/.exec(clause)?.[1];
      if (named) {
        const exported = exportsOf(known.get(target));
        for (const part of named.split(',')) {
          const name = part.trim().split(/\s+as\s+/)[0]?.trim();
          if (name && !exported.has(name)) {
            issues.push({ kind: 'invented-export', line: 0, detail: `${path} imports { ${name} } from "${spec}" but ${target} does not export it — grep the real exports and use those, or add the export` });
          }
        }
      }
    }
  }
  return issues;
}

/**
 * Planner/executor/verifier split, stated as data the turn loop
 * and prompts share: flagship plans/reviews only when idle,
 * heretic workhorses execute one module/step with only relevant
 * context, deterministic verifier checks claims/deliverables/tests
 * independently of the model that wrote them.
 */
export const GROUNDING_ROLES = Object.freeze({
  planner: 'flagship 320B when idle, else strongest heretic: plan and review only, never the step driver',
  executor: 'heretic workhorse: one module/step, only its spec + interfaces + evidence in context',
  verifier: 'deterministic: evidence ledger, claim checker, code grounding, independent test run',
});

export const GROUNDING_RULE =
  'Grounding: numbers, dates, prices, balances, versions, file contents and test results come from tool output in this turn, never from memory. ' +
  'Before stating a fact, run the tool that states it (fetch_url, read_file, grep, bash, money/wallet) and restate exactly what it returned. ' +
  'Imports and functions must exist: grep/read before you edit, never invent a file, export or API. ' +
  'A claim you cannot evidence gets "(unverified)" on that line or gets deleted — that label is honest; keep working.';
export const GROUNDING_RULE_SHORT =
  'Grounding: tool facts.';
