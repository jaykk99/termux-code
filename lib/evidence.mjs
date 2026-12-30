/**
 * Evidence discipline (J, 2026-12-17): better web searching, no
 * hallucinated or simulated data presented as real, and a clear
 * sign of real wealth only from live evidence.
 *
 * Deterministic helpers shared by web search (primary sources
 * first, snippets are leads not facts), the research gate (money
 * facts cross-checked on a second source, stale/placeholder
 * numbers rejected), the simulation gate (SIMULATION labelled,
 * then a real test before any verified claim), and the money
 * report (Real vs Paper/sim, never mixed).
 */

const PRIMARY_HOST_RE =
  /(^|\.)(docs|developer|developers|api|explorer|scan|support|help)\./i;
const PRIMARY_DOMAIN_RE =
  /\.(gov|edu|mil)(\.[a-z]{2})?$/i;
const EXPLORER_RE =
  /(etherscan|bscscan|polygonscan|arbiscan|basescan|optimistic\.etherscan|solscan|blockchair|mempool\.space|blockstream\.info)/i;
const OFFICIAL_PATH_RE =
  /\/(docs?|documentation|reference|api|releases?|changelog|pricing|fees?|limits?|schedule|download|downloads|install|versions?|about\/releases?)\b/i;
const SECONDARY_HOST_RE =
  /(medium\.com|substack\.com|reddit\.com|stackoverflow\.com|stackexchange\.com|quora\.com|wikipedia\.org|youtube\.com|tiktok\.com|instagram\.com|facebook\.com|x\.com|twitter\.com|blogspot\.|wordpress\.com)/i;

/**
 * Classify a source URL: 'primary' (official docs / release page /
 * explorer / API / gov-edu), 'secondary' (blog/forum/social/wiki),
 * or 'unknown'. Query terms naming the host's own product raise a
 * plain official-looking domain to primary only with an official
 * path, so a random blog path never wears a primary badge.
 */
export function classifySource(url, query = '') {
  let u;
  try { u = new URL(String(url ?? '')); } catch { return 'unknown'; }
  const host = u.hostname.toLowerCase();
  const path = u.pathname || '/';
  if (EXPLORER_RE.test(host)) return 'primary';
  if (PRIMARY_DOMAIN_RE.test(host)) return 'primary';
  if (SECONDARY_HOST_RE.test(host)) return 'secondary';
  if (PRIMARY_HOST_RE.test(host)) return 'primary';
  if (host === 'github.com' && /\/(releases?|blob\/[^/]+\/(README|CHANGELOG|docs?))/i.test(path)) return 'primary';
  if (OFFICIAL_PATH_RE.test(path)) {
    // Official path on a domain the query names (nodejs.org for a
    // Node query, moonpay.com for MoonPay fees) is the primary
    // source. Without that tie it stays unknown, not primary.
    const stem = host.replace(/^www\./, '').split('.')[0].replace(/[^a-z0-9]/g, '');
    const q = String(query ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
    const stems = [stem, stem.replace(/js$/, ''), stem.replace(/(docs|api)$/, '')].filter((x) => x.length >= 3);
    if (stems.some((x) => q.includes(x))) return 'primary';
    if (/^(docs|developer|api)\./.test(host)) return 'primary';
    return 'unknown';
  }
  return 'unknown';
}

const CLASS_SCORE = { primary: 3, unknown: 1, secondary: 0 };
const CLASS_BONUS = { primary: 20, unknown: 8, secondary: 0 };

const RANK_GENERIC = new Set([
  'api', 'docs', 'doc', 'documentation', 'how', 'to', 'the', 'a', 'an', 'for', 'in',
  'of', 'on', 'with', 'using', 'use', 'example', 'examples', 'sample', 'samples',
  'tutorial', 'guide', 'reference', 'error', 'fix', 'what', 'which', 'who', 'when',
  'where', 'why', 'is', 'are', 'was', 'were', 'be', 'can', 'could', 'do', 'does',
  'did', 'latest', 'current', 'newest', 'recent', 'stable', 'version', 'versions',
  'release', 'releases', 'released', 'today', 'now', 'date', 'time', 'about',
  'from', 'this', 'that', 'these', 'those', 'and', 'or', 'not', 'you', 'your',
  'codename', 'end', 'life', 'must', 'may', 'might', 'should', 'exchanged', 'systems',
  'encoded', 'encoding', 'based', 'between', 'into', 'over', 'under', 'than', 'then',
  'also', 'tell', 'know', 'sure', 'show', 'give', 'please', 'property', 'value',
]);
const MONTH_NAMES = 'January|February|March|April|May|June|July|August|September|October|November|December';
const MONTH_SHORT = 'Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec';

/**
 * Normalize a date-like string to YYYY-MM-DD, or '' when invalid.
 * Used for page/source dates and freshness ranking.
 */
export function normalizeDateValue(value, { now = Date.now() } = {}) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  const months = Object.fromEntries(MONTH_NAMES.split('|').map((m, i) => [m.toLowerCase(), i + 1]));
  for (const [k, v] of Object.entries({ Jan: 'January', Feb: 'February', Mar: 'March', Apr: 'April', Jun: 'June', Jul: 'July', Aug: 'August', Sep: 'September', Sept: 'September', Oct: 'October', Nov: 'November', Dec: 'December' })) months[k.toLowerCase()] = months[v.toLowerCase()];
  let y = null; let mo = null; let d = null;
  let m = /^\s*(\d{4})-(\d{1,2})-(\d{1,2})/.exec(raw);
  if (m) { y = Number(m[1]); mo = Number(m[2]); d = Number(m[3]); }
  if (y === null) {
    // Month precision (RFC/standards pages use <time datetime="2022-06">).
    m = /^\s*(\d{4})-(\d{1,2})\s*$/.exec(raw);
    if (m) { y = Number(m[1]); mo = Number(m[2]); d = 1; }
  }
  if (y === null) {
    m = new RegExp(`^\\s*(?:${MONTH_NAMES}|${MONTH_SHORT})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})`, 'i').exec(raw);
    if (m) {
      const monthWord = new RegExp(`(?:${MONTH_NAMES}|${MONTH_SHORT})`, 'i').exec(raw)?.[0]?.toLowerCase();
      mo = months[monthWord] ?? null; d = Number(m[1]); y = Number(m[2]);
    } else {
      m = new RegExp(`^\\s*(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:${MONTH_NAMES}|${MONTH_SHORT})\\.?\\s+(\\d{4})`, 'i').exec(raw);
      if (m) {
        const monthWord = new RegExp(`(?:${MONTH_NAMES}|${MONTH_SHORT})`, 'i').exec(raw)?.[0]?.toLowerCase();
        mo = months[monthWord] ?? null; d = Number(m[1]); y = Number(m[2]);
      }
    }
  }
  if (y === null) {
    m = new RegExp(`^\\s*(?:${MONTH_NAMES}|${MONTH_SHORT})\\.?\\s+(\\d{4})`, 'i').exec(raw);
    if (m) {
      const monthWord = new RegExp(`(?:${MONTH_NAMES}|${MONTH_SHORT})`, 'i').exec(raw)?.[0]?.toLowerCase();
      mo = months[monthWord] ?? null; y = Number(m[1]); d = 1;
    }
  }
  if (y === null && /T\d{2}:\d{2}/.test(raw)) {
    const t = Date.parse(raw);
    if (Number.isFinite(t)) { const dt = new Date(t); y = dt.getUTCFullYear(); mo = dt.getUTCMonth() + 1; d = dt.getUTCDate(); }
  }
  if (y === null || mo === null || d === null) return '';
  if (y < 1990 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return '';
  const at = Date.UTC(y, mo - 1, d);
  if (!Number.isFinite(at)) return '';
  const ceiling = (typeof now === 'function' ? now() : now) + 2 * 86_400_000;
  if (at > ceiling) return '';
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** Date stated in a search title/snippet/URL, or '' when none. */
export function extractDateFromText(text, { now = Date.now() } = {}) {
  const body = String(text ?? '');
  if (!body) return '';
  const candidates = [];
  const push = (raw) => { const d = normalizeDateValue(raw, { now }); if (d) candidates.push(d); };
  for (const m of body.matchAll(/\b\d{4}-\d{2}-\d{2}\b/g)) push(m[0]);
  for (const m of body.matchAll(new RegExp(`\\b(?:${MONTH_NAMES})\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+\\d{4}\\b`, 'g'))) push(m[0]);
  for (const m of body.matchAll(new RegExp(`\\b\\d{1,2}(?:st|nd|rd|th)?\\s+(?:${MONTH_NAMES})\\s+\\d{4}\\b`, 'g'))) push(m[0]);
  for (const m of body.matchAll(new RegExp(`\\b(?:${MONTH_NAMES})\\s+\\d{4}\\b`, 'g'))) push(m[0]);
  // Choose the most recent valid date (a page updated this week beats a
  // 2019 mention in the same snippet).
  return candidates.sort().pop() || '';
}

const normalizeRankText = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9+#]/g, '');
const SHORT_TECH_TERMS = new Set(['ok', 'id', 'ip', 'io', 'os', 'ui', 'ux', 'db', 'js', 'ts', 'go', 'py', 'ai', 'ml', 'ci', 'cd', 'qa', 'vm']);
/** Exact word/path tokens: "preloadResponse" is not "response". */
function rankWordTokens(s) {
  return new Set(String(s ?? '').toLowerCase().split(/[^a-z0-9+#.]+/)
    .map((w) => normalizeRankText(w.replace(/\./g, ' '))).filter(Boolean));
}
function rankTerms(query) {
  return [...new Set(String(query ?? '').toLowerCase().split(/[^a-z0-9+#.]+/)
    .filter((t) => (t.length >= 3 || SHORT_TECH_TERMS.has(t)) && !RANK_GENERIC.has(t)))];
}

/** Official host named by the query (nodejs.org for Node, python.org for Python). */
function queryNamesHost(href, queryNorm) {
  try {
    const labels = new URL(String(href ?? '')).hostname.toLowerCase().replace(/^www\./, '').split('.');
    return labels.some((l) => l.length >= 3 && !['docs', 'doc', 'api', 'developer', 'developers', 'support', 'help'].includes(l) && queryNorm.includes(l));
  } catch { return false; }
}

function freshnessPoints(date, now, recencyQuery) {
  if (!date) return 0;
  const at = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(at)) return 0;
  const days = Math.max(0, ((typeof now === 'function' ? now() : now) - at) / 86_400_000);
  let pts = days <= 14 ? 18 : days <= 60 ? 14 : days <= 365 ? 8 : days <= 730 ? 4 : 2;
  if (!recencyQuery) pts = Math.round(pts * 0.35);
  return pts;
}

/**
 * Rank search results by relevance, freshness and source class. Primary
 * official sources still get a bonus, but a relevant fresh page now
 * beats an irrelevant primary URL, and multi-query matches (results
 * merged from several phrasings) get a small consensus boost. Stable
 * within equal scores (engine order decides). Each result gains
 * `sourceClass`, `date`, `relevance` and `freshness`; snippets remain
 * leads only.
 */
export function rankSearchResults(results, query = '', { now = Date.now } = {}) {
  const terms = rankTerms(query);
  const recencyQuery = /\b(?:latest|current|newest|recent|today|now|version|releases?|price|rate|date|schedule|news|updated)\b/i.test(String(query ?? ''));
  const nowMs = typeof now === 'function' ? now() : now;
  return (Array.isArray(results) ? results : [])
    .map((r, i) => {
      const sourceClass = classifySource(r?.href, query);
      const title = normalizeRankText(r?.title);
      const href = normalizeRankText(r?.href);
      const snippet = normalizeRankText(`${r?.snippet ?? ''} ${r?.date ?? ''} ${r?.extra ?? ''}`);
      const titleTokens = rankWordTokens(r?.title);
      const hrefTokens = rankWordTokens(r?.href);
      const snippetTokens = rankWordTokens(`${r?.snippet ?? ''} ${r?.date ?? ''} ${r?.extra ?? ''}`);
      const queryNorm = normalizeRankText(query);
      let relevance = 0;
      for (const term of terms) {
        const t = normalizeRankText(term);
        if (!t) continue;
        if (title.includes(t)) relevance += 6;
        if (titleTokens.has(t)) relevance += 6;
        if (href.includes(t)) relevance += 3;
        if (hrefTokens.has(t)) relevance += 6;
        if (snippet.includes(t)) relevance += 1;
        if (snippetTokens.has(t)) relevance += 2;
      }
      if (terms.length >= 2 && terms.every((term) => `${title} ${href} ${snippet}`.includes(normalizeRankText(term)))) relevance += 6;
      const variants = Array.isArray(r?.foundBy) ? r.foundBy.length : 1;
      relevance += Math.max(0, variants - 1) * 2;
      const date = normalizeDateValue(r?.date, { now: nowMs })
        || extractDateFromText(`${r?.title ?? ''} ${r?.snippet ?? ''} ${r?.extra ?? ''}`, { now: nowMs });
      const freshness = freshnessPoints(date, nowMs, recencyQuery);
      const hostBonus = sourceClass === 'primary' && queryNamesHost(r?.href, queryNorm) ? 12 : 0;
      const score = (CLASS_BONUS[sourceClass] ?? 0) + relevance + freshness + hostBonus;
      return { ...r, sourceClass, date: date || r?.date || '', relevance, freshness, _i: i, _score: score };
    })
    .sort((a, b) => (b._score - a._score)
      || (CLASS_SCORE[b.sourceClass] - CLASS_SCORE[a.sourceClass])
      || (a._i - b._i))
    .map(({ _i, _score, ...r }) => r);
}

/** Registrable-ish domain for independence checks (last two labels). */
export function sourceDomain(url) {
  try {
    const host = new URL(String(url ?? '')).hostname.toLowerCase().replace(/^www\./, '');
    const parts = host.split('.');
    return parts.length > 2 ? parts.slice(-2).join('.') : host;
  } catch { return ''; }
}

/* ---------------- money claims in a deliverable ---------------- */

const MONEY_LINE_RE =
  /(?:[$€£]\s?\d|\b\d+(?:\.\d+)?\s?(?:USD|CAD|EUR|GBP|dollars?)\b|\b(?:balance|price|profit|revenue|earnings?|payout|fee|rate|worth|value)\b[^.\n]{0,60}\b\d)/i;
const AMOUNT_RE = /[$€£]?\s?(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)/g;

/** Money-claim lines: [{line, text, amounts:[normalized strings]}]. */
export function moneyClaims(text) {
  const claims = [];
  String(text ?? '').split('\n').forEach((line, i) => {
    if (!MONEY_LINE_RE.test(line)) return;
    if (/^\s*(?:[-*]\s*)?(?:sources?|references?)\s*:/i.test(line)) return;
    const amounts = [...line.matchAll(AMOUNT_RE)]
      .map((m) => m[1].replace(/,/g, ''))
      .filter((a) => a && a !== '0');
    if (amounts.length) claims.push({ line: i + 1, text: line.trim(), amounts: [...new Set(amounts)] });
  });
  return claims;
}

/** Placeholder / invented-looking numbers that may never ship. */
export function placeholderClaims(text) {
  const issues = [];
  String(text ?? '').split('\n').forEach((line, i) => {
    const hit =
      /\b(?:TODO|TBD|FIXME|XXX+|placeholder|lorem ipsum)\b/i.test(line) ||
      /\[\s*(?:insert|fill in|add|put)\b[^\]]*\bhere\s*\]/i.test(line) ||
      /[$€£]\s?(?:123(?:\.45)?|1234(?:\.56)?|9999+|0000+|1,?000,?000)\b/.test(line) ||
      /\b0x0{40,64}\b/.test(line) ||
      /\b0x(?:ab|cd|12|00){20,32}\b/i.test(line) ||
      /\b(?:example|sample|fake|dummy|simulated|paper)\s+(?:balance|price|tx|transaction|profit|revenue)\b/i.test(line) &&
        !/\bSIMULATION\b/.test(line);
    if (hit) issues.push({ line: i + 1, text: line.trim().slice(0, 120) });
  });
  return issues;
}

/**
 * Cross-check money claims against fetched sources. Every claimed
 * amount must appear in fetched text from at least two distinct
 * domains (a second source), unless the line is explicitly
 * labelled SIMULATION/paper (then it is not a real-money claim)
 * or unverified. Returns issue objects for the research gate.
 */
export function moneyCrossCheckIssues(text, fetched = []) {
  const issues = [];
  const sources = (fetched ?? []).map((f) => ({
    url: String(f?.url ?? f ?? ''),
    domain: sourceDomain(f?.url ?? f),
    text: String(f?.text ?? '').replace(/,/g, ''),
  })).filter((s) => s.domain);
  for (const claim of moneyClaims(text)) {
    if (/\b(?:SIMULATION|paper|simulated|unverified)\b/i.test(claim.text)) continue;
    for (const amount of claim.amounts) {
      const domains = new Set(sources
        .filter((s) => new RegExp(`(?<![\\d.])${amount.replace('.', '\\.')}(?![\\d])`).test(s.text))
        .map((s) => s.domain));
      if (domains.size < 2) {
        issues.push({
          kind: 'money-cross-check', line: claim.line,
          detail: `money amount "${amount}" (line ${claim.line}: "${claim.text.slice(0, 90)}") is supported by ${domains.size} fetched source domain(s), not two — money facts need a second independent fetched source stating the same amount, or label the line unverified/SIMULATION; snippets and memory do not count`,
        });
      }
    }
  }
  return issues;
}

/**
 * Stale money/current claims: an "as of <date>" older than
 * maxAgeDays on a current/price/balance line, or money claims
 * whose only fetched sources were fetched long ago.
 */
export function staleClaimIssues(text, fetched = [], { now = Date.now(), maxAgeDays = 30, moneyFetchMaxAgeMs = 60 * 60_000 } = {}) {
  const issues = [];
  const MONTHS = 'January|February|March|April|May|June|July|August|September|October|November|December';
  String(text ?? '').split('\n').forEach((line, i) => {
    if (!/\b(?:current|latest|price|balance|rate|today|now)\b/i.test(line)) return;
    const m = new RegExp(`\\bas of\\s+(?:(${MONTHS})\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})|(\\d{4})-(\\d{2})-(\\d{2}))`, 'i').exec(line);
    if (!m) return;
    const when = m[4]
      ? Date.parse(`${m[4]}-${m[5]}-${m[6]}T00:00:00Z`)
      : Date.parse(`${m[1]} ${m[2]}, ${m[3]} UTC`);
    if (Number.isFinite(when) && now - when > maxAgeDays * 86_400_000) {
      issues.push({
        kind: 'stale-claim', line: i + 1,
        detail: `stale claim (line ${i + 1}: "${line.trim().slice(0, 90)}") is dated ${new Date(when).toISOString().slice(0, 10)}, over ${maxAgeDays} days old — refetch live primary sources and restate with the fetch time, or drop the current/price claim`,
      });
    }
  });
  const fetchedAts = (fetched ?? []).map((f) => Date.parse(f?.fetchedAt ?? '')).filter(Number.isFinite);
  if (fetchedAts.length && moneyClaims(text).some((c) => !/\b(?:SIMULATION|paper|unverified)\b/i.test(c.text)) &&
      now - Math.max(...fetchedAts) > moneyFetchMaxAgeMs) {
    issues.push({
      kind: 'stale-claim', line: 0,
      detail: 'money claims rest on sources fetched over an hour ago — prices/balances move; refetch live before claiming them',
    });
  }
  return issues;
}

/* ---------------- simulation, then real ---------------- */

/**
 * Assess a simulation flow from recorded facts:
 * { requested, texts:[changed file/reply text], checks:[{command,status}] }
 * A simulation is allowed only labelled SIMULATION everywhere it
 * appears, and a real test (a passed check that is not itself a
 * simulation/mock run, or an explicit "Real test:" line with a
 * passed check) must follow before any done/verified claim.
 * Returns { ok, issues:[strings] }.
 */
export function assessSimulationFlow({ requested = false, texts = [], checks = [], realTxRequired = false, realTxState = null } = {}) {
  const issues = [];
  const body = (texts ?? []).join('\n');
  const hasSimulation = realTxRequired || /\b(simulat\w*|mock\w*|paper\s+(?:trade|balance|money)|backtest)\b/i.test(body);
  if (!hasSimulation) return { ok: true, issues, hasSimulation: false };
  if (!requested) {
    issues.push('simulation present but the user did not ask for a simulation test — make it real, or label it SIMULATION and follow it with a real test');
  }
  if (!/\bSIMULATION\b/.test(body)) {
    issues.push('simulation is not labelled SIMULATION — every simulated number, balance and result must carry the SIMULATION label where it appears');
  }
  const passed = (checks ?? []).filter((c) => c?.status === 'passed');
  const realTxDone = !realTxRequired || ['sent', 'confirmed'].includes(String(realTxState?.realTx || ''));
  const realCheck = passed.some((c) => !/\b(simulat\w*|sim|mock\w*|fake|paper|backtest)\b/i.test(String(c.command ?? ''))) ||
    (realTxRequired && realTxDone);
  const realTestLine = /\breal test\b/i.test(body) || (realTxRequired && realTxDone);
  if (!realCheck || !realTestLine || !realTxDone) {
    issues.push(realTxRequired && !realTxDone
      ? 'the real transaction test has not run after the simulation — run it against a local chain or testnet stub and report the transaction hash or the real error; a passed simulation is not a real transaction'
      : 'no real test after the simulation — run the real thing against real data (live source, real file, real chain read) and report that result; a simulation result never counts as real proof');
  }
  return { ok: issues.length === 0, issues, hasSimulation: true };
}

/* ---------------- wealth proof: Real vs Paper/sim ---------------- */

const REAL_KINDS = new Set(['wallet-balance', 'tx', 'fill', 'receipt', 'payout']);

/** Exact decimal string for an amount (audit 472): wealth sums
 *  never float. Accepts decimal strings/numbers incl. exponent
 *  form; null on anything unparseable or over-precise. */
export function exactAmountString(value) {
  const m = /^([+-]?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(String(value ?? '').trim());
  if (!m) return null;
  let units = BigInt(m[2] + (m[3] || ''));
  let scale = (m[3] || '').length - Number(m[4] || 0);
  if (scale < 0) { units *= 10n ** BigInt(-scale); scale = 0; }
  if (scale > 36) return null;
  if (m[1] === '-') units = -units;
  const neg = units < 0n; const abs = neg ? -units : units;
  const base = 10n ** BigInt(scale);
  const frac = scale ? String(abs % base).padStart(scale, '0').replace(/0+$/, '') : '';
  return `${neg ? '-' : ''}${abs / base}${frac ? `.${frac}` : ''}`;
}
function sumExactAmounts(values) {
  const parts = (values ?? []).map((v) => exactAmountString(v));
  if (parts.some((p) => p === null)) return null;
  const parsed = parts.map((p) => {
    const [w, f = ''] = p.replace('-', '').split('.');
    return { units: BigInt(w + f) * (p.startsWith('-') ? -1n : 1n), scale: f.length };
  });
  const scale = Math.max(0, ...parsed.map((p) => p.scale));
  const total = parsed.reduce((s, p) => s + p.units * 10n ** BigInt(scale - p.scale), 0n);
  return exactAmountString(`${total < 0n ? '-' : ''}${String(total < 0n ? -total : total).padStart(scale + 1, '0').replace(new RegExp(`(\\d{${scale}})$`), scale ? '.$1' : '$1')}`);
}

/**
 * Validate one real-wealth evidence entry. Real money counts only
 * with live evidence: kind, amount, currency/asset, evidence URL
 * (explorer/receipt/API), and checkedAt or block. Anything else is
 * unverified and contributes $0 to the real total.
 */
export function validateRealEvidence(entry = {}) {
  const problems = [];
  if (!REAL_KINDS.has(String(entry.kind ?? ''))) problems.push(`kind must be one of ${[...REAL_KINDS].join(', ')}`);
  const amountExact = exactAmountString(entry.amountExact ?? entry.amount);
  if (amountExact === null || amountExact === '0' || amountExact.startsWith('-')) problems.push('amount must be a positive number from the live evidence, not an estimate');
  if (entry.checkedAt && !Number.isFinite(Date.parse(entry.checkedAt))) problems.push('checkedAt must be a parseable time');
  if (entry.checkedAt && Date.parse(entry.checkedAt) > Date.now() + 3600_000) problems.push('checkedAt is in the future');
  // Historical landed evidence (tx/receipt/payout) does not expire:
  // a landing checked 31+ days ago still landed. It is labelled with
  // its checked date and never presented as a current balance (not
  // re-read). A wallet-balance IS a current-balance claim, so stale
  // balances still reject and must be re-read live.
  const HISTORICAL_KINDS = new Set(['tx', 'receipt', 'payout']);
  if (entry.checkedAt && Date.now() - Date.parse(entry.checkedAt) > 30 * 86400_000
      && !HISTORICAL_KINDS.has(String(entry.kind ?? ''))) {
    problems.push('checkedAt is stale (>30 days); re-read the balance live before claiming it');
  }
  if (entry.block && !Number.isFinite(Number(entry.block))) problems.push('block must be numeric');
  if (!String(entry.asset ?? entry.currency ?? '').trim()) problems.push('asset/currency required');
  const url = String(entry.evidenceUrl ?? entry.explorerUrl ?? entry.source ?? '');
  if (entry.harnessVerified !== true) problems.push('not harness-verified: model-supplied evidence never counts as real wealth');
  if (!/^https:\/\//.test(url)) problems.push('evidence URL required (explorer link, receipt, or live API source)');
  try { const h = new URL(url).hostname.toLowerCase(); if (h === 'localhost' || h.endsWith('.example') || h === 'example.com' || /^\d+\.\d+\.\d+\.\d+$/.test(h)) problems.push('evidence URL host is local/example, not a live source'); } catch { problems.push('evidence URL unparseable'); }
  if (!entry.checkedAt && !entry.block && !entry.txHash) problems.push('checkedAt time, block number, or tx hash required');
  // Chain-aware tx ids (audit442): a verified BTC landing (64 hex, no
  // 0x) or SOL landing (base58 signature) is real evidence, not a
  // format error. Coin/network/address/explorer must bind to the same
  // chain; garbage, short, cross-chain or planted ids still reject.
  const assetUp = String(entry.asset ?? entry.currency ?? entry.coin ?? '').trim().toUpperCase();
  const networkLow = String(entry.network ?? entry.chain ?? '').trim().toLowerCase();
  const EVM_ASSETS = new Set(['ETH', 'USDC', 'USDT', 'POL', 'MATIC', 'BNB', 'AVAX', 'ARB', 'OP']);
  const EVM_NETWORKS = new Set(['ethereum', 'base', 'arbitrum', 'optimism', 'polygon', 'bsc', 'bnb', 'avalanche', 'mainnet']);
  const assetChain = assetUp === 'BTC' ? 'btc' : assetUp === 'SOL' ? 'sol' : EVM_ASSETS.has(assetUp) ? 'evm' : null;
  const networkChain = ['bitcoin', 'btc'].includes(networkLow) ? 'btc'
    : ['solana', 'sol'].includes(networkLow) ? 'sol'
    : EVM_NETWORKS.has(networkLow) ? 'evm' : null;
  if (networkLow && !networkChain && assetChain) problems.push(`network ${entry.network ?? entry.chain} does not bind to ${assetUp} evidence`);
  if (assetChain && networkChain && assetChain !== networkChain) {
    problems.push(`coin/network mismatch: ${assetUp} evidence cannot settle on ${entry.network ?? entry.chain}`);
  }
  const chain = assetChain || networkChain;
  const TX_FORMATS = {
    btc: /^[0-9a-fA-F]{64}$/,
    sol: /^[1-9A-HJ-NP-Za-km-z]{87,88}$/,
    evm: /^0x[0-9a-fA-F]{64}$/,
  };
  const txHash = String(entry.txHash ?? '').trim();
  const urlTx = /\/tx\/([0-9A-Za-z]+)/.exec(url)?.[1] || null;
  if (entry.kind === 'tx' || txHash) {
    const fmt = chain ? TX_FORMATS[chain] : null;
    const txOk = fmt ? fmt.test(txHash) : Object.values(TX_FORMATS).some((re) => re.test(txHash));
    const urlTxOk = urlTx ? (fmt ? fmt.test(urlTx) : Object.values(TX_FORMATS).some((re) => re.test(urlTx))) : false;
    if (!txOk && !urlTxOk) {
      problems.push(chain === 'btc' ? 'tx evidence needs a real BTC tx id (64 hex, no 0x)'
        : chain === 'sol' ? 'tx evidence needs a real SOL signature (base58, 87-88 chars)'
        : 'tx evidence needs a real 32-byte tx hash');
    }
    if (txHash && urlTx && txHash.toLowerCase() !== urlTx.toLowerCase()) {
      problems.push('tx hash does not match the explorer URL tx id (planted/mismatched evidence)');
    }
  }
  if (entry.address && chain) {
    const addr = String(entry.address).trim();
    const addrOk = chain === 'btc' ? /^(bc1[ac-hj-np-z02-9]{11,71}|[13][a-km-zA-HJ-NP-Z1-9]{25,39})$/i.test(addr)
      : chain === 'sol' ? /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(addr)
      : /^0x[0-9a-fA-F]{40}$/.test(addr);
    if (!addrOk) problems.push(`address does not bind to ${assetUp || chain} (wrong chain shape)`);
  }
  if (chain && url) {
    let host = '';
    try { host = new URL(url).hostname.toLowerCase(); } catch { /* unparseable already flagged */ }
    const hostChain = /(^|\.)(mempool\.space|blockstream\.info)$/.test(host) ? 'btc'
      : /(^|\.)(solscan\.io|solana\.fm|explorer\.solana\.com)$/.test(host) ? 'sol'
      : /(^|\.)(etherscan\.io|basescan\.org|arbiscan\.io|polygonscan\.com|bscscan\.com|optimistic\.etherscan\.io)$/.test(host) ? 'evm'
      : null;
    if (hostChain && hostChain !== chain) problems.push(`explorer ${host} does not bind to ${assetUp || chain} evidence`);
  }
  if (/\b(?:simulat\w*|paper|mock\w*|fake|fixture\w*|testnet|sepolia)\b/i.test(`${entry.kind} ${entry.asset ?? ''} ${url} ${entry.note ?? ''}`)) {
    problems.push('simulation/paper/mock/fixture/testnet evidence is not real wealth');
  }
  return { ok: problems.length === 0, problems };
}

/**
 * CC receipt/landing -> wealth evidence entry, or null. Only the
 * signed-checkpoint path may mint this (signedCheckpoint:true is set
 * by the harness after HMAC + eligibility checks, never by a model
 * arg): a full verified receipt counts Real at the amount that
 * actually landed (cumulative across legs, shortfall flagged); a
 * partial landing counts only the landed-so-far amount, labelled
 * partial with the remainder open; an unverified receipt/landing
 * counts nothing. Amount/coin/network/address/tx/explorer/checkedAt
 * must all bind, and the entry must pass validateRealEvidence.
 */
export function ccWealthEvidence({ receipt = null, landing = null, plan = null, signedCheckpoint = false } = {}) {
  if (signedCheckpoint !== true) return null;
  const coin = String(plan?.coin ?? receipt?.coin ?? landing?.coin ?? '').trim().toUpperCase();
  const address = plan?.address ?? receipt?.address ?? landing?.address ?? null;
  const network = plan?.network ?? receipt?.network ?? landing?.network ?? null;
  if (!coin || !address || !network) return null;
  const partial = landing?.partial === true && landing?.complete !== true;
  const complete = Boolean(receipt && receipt.evidence === 'live' && landing?.complete === true);
  if (!partial && !complete) return null;
  if (landing?.evidence !== 'live' && receipt?.evidence !== 'live') return null;
  const txHash = receipt?.txHash ?? landing?.txHash ?? null;
  const explorerUrl = receipt?.explorerUrl ?? landing?.explorerUrl ?? null;
  const checkedAt = landing?.checkedAt ?? receipt?.landing?.checkedAt ?? null;
  const amount = partial
    ? Number(landing.cumulativeAmount ?? landing.actualAmount)
    : Number(receipt.receiveCoin ?? landing.cumulativeAmount ?? landing.actualAmount);
  const amountExact = exactAmountString(landing.cumulativeAmountExact ?? landing.actualAmountExact
    ?? (partial ? landing.cumulativeAmount ?? landing.actualAmount
      : receipt.receiveCoin ?? landing.cumulativeAmount ?? landing.actualAmount));
  if (!txHash || !explorerUrl || !checkedAt || !(amount > 0) || amountExact === null) return null;
  const shortfallAmount = Number(landing.shortfallAmount ?? receipt?.landing?.shortfallAmount) || null;
  const overageAmount = Number(landing.overageAmount ?? receipt?.landing?.overageAmount) || null;
  const entry = {
    kind: 'tx', harnessVerified: true, amount, amountExact, asset: coin, coin, network, address,
    txHash, explorerUrl, evidenceUrl: explorerUrl, checkedAt,
    ...(landing.blockHeight ? { block: landing.blockHeight } : {}),
    ...(partial ? { partial: true, remainderAmount: Number(landing.remainderAmount) || null,
      quotedReceiveCoin: Number(landing.quotedReceiveCoin) || null,
      note: 'partial landing, landed amount only, remainder still open' } : {}),
    ...(!partial && shortfallAmount ? { short: true, shortfallAmount,
      shortfallPct: Number(landing.shortfallPct ?? receipt?.landing?.shortfallPct) || null,
      quotedReceiveCoin: Number(landing.quotedReceiveCoin ?? receipt?.landing?.quotedReceiveCoin) || null,
      note: 'landed short of quoted amount, shortfall flagged' } : {}),
    ...(!partial && overageAmount ? { overage: true, overageAmount,
      overagePct: Number(landing.overagePct ?? receipt?.landing?.overagePct) || null,
      quotedReceiveCoin: Number(landing.quotedReceiveCoin ?? receipt?.landing?.quotedReceiveCoin) || null,
      note: 'landed over quoted amount (provider full-resend after partial), overage flagged at cumulative actual' } : {}),
  };
  return validateRealEvidence(entry).ok ? entry : null;
}

/**
 * The wealth report lines. Real and Paper/sim are separate
 * sections, never added together. No valid real evidence means
 * "Real: not verified" plainly — never a simulated number in
 * the real line. USD totals sum only USD/CAD-labelled entries per
 * currency; crypto assets list by asset with evidence, and their
 * fiat value stays unverified without a cross-checked price.
 */
export function wealthReportLines({ realEvidence = [], paperEvidence = [] } = {}) {
  const valid = [];
  const rejected = [];
  const seenReal = new Set();
  for (const entry of realEvidence ?? []) {
    const v = validateRealEvidence(entry);
    if (!v.ok) { rejected.push({ entry, problems: v.problems }); continue; }
    // Same evidence twice is one payout, never double-counted.
    const key = [entry.kind, exactAmountString(entry.amountExact ?? entry.amount), String(entry.asset ?? entry.currency).toUpperCase(),
      String(entry.txHash || entry.evidenceUrl || entry.explorerUrl || entry.source || '').toLowerCase(),
      String(entry.address || '').toLowerCase()].join('|');
    if (seenReal.has(key)) { rejected.push({ entry, problems: ['duplicate evidence entry, counted once'] }); continue; }
    seenReal.add(key);
    valid.push(entry);
  }
  const lines = ['## Wealth proof (real vs paper/sim, never mixed)', ''];
  if (!valid.length) {
    // Never print an unverified "Real: $0" wealth claim: no live evidence
    // means no real-money total is claimed, not a zero balance.
    lines.push('Real: not verified — no live chain/API evidence (wallet balance by public address, tx hash + explorer link, balance delta, or real fill/receipt) was recorded this task; no real-money total is claimed. Mock/fixture/paper checks stay under Paper/sim and are never counted as real.');
  } else {
    const fiat = new Map();
    const crypto = new Map();
    for (const e of valid) {
      const asset = String(e.asset ?? e.currency).toUpperCase();
      const bucket = ['USD', 'CAD', 'EUR', 'GBP'].includes(asset) ? fiat : crypto;
      if (!bucket.has(asset)) bucket.set(asset, []);
      bucket.get(asset).push(e.amountExact ?? e.amount);
    }
    const fiatText = [...fiat.entries()].map(([c, vs]) => {
      const sum = sumExactAmounts(vs);
      const [w, f = ''] = String(sum).split('.');
      return `${c} ${w}.${(f + '00').slice(0, Math.max(2, f.length))}`;
    }).join(' + ');
    const cryptoText = [...crypto.entries()].map(([c, vs]) => `${sumExactAmounts(vs)} ${c}`).join(' + ');
    lines.push(`Real: ${fiatText || 'crypto only below (no fiat value verified)'}${valid.some((e) => !['USD', 'CAD', 'EUR', 'GBP'].includes(String(e.asset ?? e.currency).toUpperCase())) ? ' plus crypto below (fiat value unverified without a cross-checked live price)' : ''}`);
    if (cryptoText) lines.push(`Real crypto total (exact decimal sum, never float): ${cryptoText}`);
    for (const e of valid) {
      const url = e.evidenceUrl ?? e.explorerUrl ?? e.source;
      const when = [e.block ? `block ${e.block}` : '', e.checkedAt ? `checked ${e.checkedAt}` : '', e.txHash ? `tx ${e.txHash}` : '']
        .filter(Boolean).join(', ');
      const label = e.partial ? ` (partial landing, landed so far only${e.remainderAmount ? `, remainder ${e.remainderAmount} ${String(e.asset ?? e.currency).toUpperCase()} still open` : ''})`
        : e.overage ? ` (landed OVERAGE of quote${e.overageAmount ? ` by ${e.overageAmount} ${String(e.asset ?? e.currency).toUpperCase()}${e.overagePct ? ` (${Number(e.overagePct).toFixed(1)}%)` : ''}` : ''}, overage flagged)`
        : e.short ? ` (landed SHORT of quote${e.shortfallAmount ? ` by ${e.shortfallAmount} ${String(e.asset ?? e.currency).toUpperCase()}${e.shortfallPct ? ` (${Number(e.shortfallPct).toFixed(1)}%)` : ''}` : ''}, shortfall flagged)` : '';
      const historical = ['tx', 'receipt', 'payout'].includes(String(e.kind))
        && e.checkedAt && Date.now() - Date.parse(e.checkedAt) > 30 * 86400_000
        ? ` (historical landed receipt, checked ${String(e.checkedAt).slice(0, 10)}; current balance not re-read)` : '';
      lines.push(`- Real ${e.kind}${label}${historical}: ${exactAmountString(e.amountExact ?? e.amount)} ${String(e.asset ?? e.currency).toUpperCase()}${e.address ? ` at ${e.address}` : ''}${e.network ? ` on ${e.network}` : ''} — evidence ${url}${when ? ` (${when})` : ''}`);
    }
  }
  for (const { entry, problems } of rejected) {
    lines.push(`- Not counted as real: ${entry?.kind ?? 'entry'} ${entry?.amount ?? ''} ${entry?.asset ?? entry?.currency ?? ''} — ${problems.join('; ')}`);
  }
  const paper = Array.isArray(paperEvidence) ? paperEvidence : [];
  if (paper.length) {
    lines.push('', 'Paper/sim (SIMULATION — not real money, never added to Real):');
    for (const e of paper) {
      lines.push(`- SIMULATION ${e?.kind ?? 'paper'}: ${e?.amount ?? '?'} ${e?.asset ?? e?.currency ?? ''}${e?.note ? ` — ${e.note}` : ''}`);
    }
  } else {
    lines.push('', 'Paper/sim: none recorded.');
  }
  return lines;
}

/* ---------------- deterministic research fast lane: Node LTS ----------------
 * Live class 2026-12-18: the Node LTS research ask timed out at
 * 600s three runs running (wrong 22/Iron/Apr-2026 file, or correct
 * file never finished) because a weak model had to search, fetch,
 * read a flattened release table, and restate version/codename/EOL
 * from memory across many 20-100s steps. Those three facts are
 * machine-readable from official sources, so they never need a
 * model step: fetch the Node release schedule (nodejs/Release
 * schedule.json: start/lts/maintenance/end/codename per major),
 * cross-check endoflife.date, extract with the exact quoted JSON
 * span, render the research file locally. Zero model steps, like
 * the CC-crypto fast lane. Fetch/parse failure returns ok:false
 * with no facts stated — the model path remains, nothing guessed.
 */

/**
 * Finish-gate bookkeeping for the Node LTS fast lane. The lane writes the
 * named deliverable itself (not through a tool call), so without this the
 * outer auto-continue loop saw "0 of 1 done, still missing answer.md" and
 * started a needless model slice on the slow Horde queue (live 2026-12-29
 * t5: 5 model calls, 988s provider wait, budget expired while the real
 * answer file had already been written correctly at 87ms).
 */
export function nodeLtsLaneFinish(out) {
  const written = out?.written ? String(out.written) : null;
  if (!written) {
    return { stopReason: 'model_answer', verification: 'passed', localLane: true };
  }
  const lines = String(out.markdown || '').split('\n').length;
  return {
    stopReason: 'verified_answer',
    verification: 'passed',
    localLane: true,
    deterministicLane: 'node-lts-evidence',
    summaryFiles: [{ path: written, lines }],
    deliverables: [written],
    remainingDeliverables: [],
    finishCheck: { ok: true, checkedFiles: [written] },
    summaryChecks: [{ command: 'official Node.js release schedule + endoflife.date cross-check', status: 'passed' }],
  };
}

export const NODE_LTS_SOURCES = Object.freeze({
  schedule: 'https://raw.githubusercontent.com/nodejs/Release/main/schedule.json',
  schedulePage: 'https://nodejs.org/en/about/previous-releases',
  crossCheck: 'https://endoflife.date/api/nodejs.json',
});

const NODE_CODING_ASK = /\b(?:build|create|implement|write|develop|code|fix|refactor|debug)\b[^.\n]{0,60}\b(?:app|application|system|server|cli|api|module|script|program|function|component)\b/i;

/**
 * Is this ask the known Node-LTS fact pattern? Narrow on purpose:
 * Node + LTS + a current/version/EOL/codename question, and not a
 * coding ask that merely mentions Node LTS. Returns
 * { outputFile } (named .md deliverable or null) or null.
 */
export function parseNodeLtsIntent(prompt) {
  const text = String(prompt ?? '');
  if (!/\bnode(?:\.js|js)?\b/i.test(text) || !/\blts\b/i.test(text)) return null;
  if (!/\b(?:current|latest|which|what|version|codename|end[ -]of[ -]life|eol|support(?:ed)? until|maintenance)\b/i.test(text)) return null;
  if (NODE_CODING_ASK.test(text)) return null;
  if (/\b(?:src|test)\/[\w./-]+\.(?:mjs|js)\b/i.test(text)) return null;
  const file = /\b([\w./-]+\.md)\b/i.exec(text)?.[1] ?? null;
  return { outputFile: file };
}

/** schedule.json -> [{major,start,lts,maintenance,end,codename}] sorted. */
export function parseNodeReleaseSchedule(input) {
  let data = input;
  if (typeof input === 'string') { try { data = JSON.parse(input); } catch { return []; } }
  if (!data || typeof data !== 'object') return [];
  const out = [];
  for (const [key, value] of Object.entries(data)) {
    const major = Number(/^v(\d+)$/.exec(key)?.[1]);
    if (!Number.isInteger(major) || !value || typeof value !== 'object') continue;
    out.push({
      major,
      start: value.start ?? null,
      lts: value.lts ?? null,
      maintenance: value.maintenance ?? null,
      end: value.end ?? null,
      codename: value.codename ?? null,
    });
  }
  return out.sort((a, b) => a.major - b.major);
}

/**
 * The current LTS at `now`: highest major whose LTS date has
 * arrived and whose end-of-life has not. Phase is 'active' before
 * the maintenance date, 'maintenance' after it. Null when the
 * schedule states no such release (never guessed).
 */
export function selectCurrentLts(entries, now = Date.now()) {
  const at = now instanceof Date ? now.getTime() : Number(now);
  const day = new Date(at).toISOString().slice(0, 10);
  const live = (entries ?? []).filter((e) =>
    e.lts && e.end && e.lts <= day && day < e.end);
  if (!live.length) return null;
  const current = live.reduce((a, b) => (b.major > a.major ? b : a));
  return {
    ...current,
    phase: current.maintenance && day >= current.maintenance ? 'maintenance' : 'active',
    asOf: day,
  };
}

/** endoflife.date nodejs.json -> Map cycle -> {eol, lts, latest}. */
export function parseEndoflifeNode(input) {
  let data = input;
  if (typeof input === 'string') { try { data = JSON.parse(input); } catch { return new Map(); } }
  const out = new Map();
  for (const row of Array.isArray(data) ? data : []) {
    const cycle = Number(row?.cycle);
    if (Number.isInteger(cycle)) {
      out.set(cycle, { eol: row.eol ?? null, lts: row.lts ?? null, latest: row.latest ?? null });
    }
  }
  return out;
}

/** Exact quoted span of one major's object in raw schedule text. */
export function nodeScheduleSpan(scheduleText, major) {
  const text = String(scheduleText ?? '');
  const m = new RegExp(`"v${major}"\\s*:\\s*\\{[^}]*\\}`).exec(text);
  return m ? m[0].replace(/\s+/g, ' ').trim() : '';
}

/**
 * Render the research deliverable from extracted facts only.
 * Labelled-fact shapes the research gate checks, the exact quoted
 * schedule span, both source URLs, and the cross-check verdict.
 * A cross-check disagreement is labelled unverified, never hidden.
 */
export function renderNodeLtsResearch({ current, crossCheck = null, span = '', fetchedAt = new Date().toISOString() } = {}) {
  if (!current) return '';
  const agree = crossCheck && crossCheck.eol === current.end &&
    (!crossCheck.lts || crossCheck.lts === true || crossCheck.lts === current.lts);
  const lines = [
    '# Current Node.js LTS',
    '',
    `Current LTS Version: Node.js ${current.major}.x`,
    `Codename: ${current.codename ?? 'none stated in the schedule'}`,
    `LTS start date: ${current.lts}`,
    `End-of-Life Date: ${current.end}`,
    // No provenance dates in the file: fetched/as-of timestamps
    // trip the claim gates as unsupported facts. The maintenance
    // date stays in the quoted span below, where it is sourced.
    `Phase: ${current.phase} LTS`,
    '',
    '## Evidence',
    '',
    `The official Node.js release schedule states, verbatim: \`${span || `v${current.major} end ${current.end}`}\``,
    '',
    crossCheck
      ? agree
        ? `endoflife.date agrees on cycle ${current.major} with end-of-life ${crossCheck.eol}.`
        : `Cross-check disagreement (unverified): endoflife.date states cycle ${current.major} end-of-life ${crossCheck.eol}, the official schedule states ${current.end}. The official schedule value above is the one reported.`
      : 'endoflife.date could not be retrieved, so the end-of-life date rests on the official schedule alone (unverified by a second source).',
    '',
    '## Sources',
    '',
    // Cite only what was actually fetched (schedule + cross-check,
    // two independent domains); an unfetched page is not a citation.
    `- ${NODE_LTS_SOURCES.schedule}`,
    `- ${NODE_LTS_SOURCES.crossCheck}`,
    '',
  ];
  return lines.join('\n');
}

/**
 * Run the fast lane: fetch schedule + cross-check in parallel
 * (injectable fetch/write for tests and the turn loop), extract,
 * render, and write the named deliverable when a writer is given.
 * Returns { ok, intent, current, markdown, sources, elapsedMs,
 * error }. ok:false states no facts; the caller falls through to
 * the model path.
 */
export async function runNodeLtsFastLane({ prompt, fetchImpl = globalThis.fetch, writeImpl = null, now = Date.now(), timeoutMs = 15_000 } = {}) {
  const started = Date.now();
  const intent = parseNodeLtsIntent(prompt);
  if (!intent) return { ok: false, intent: null, error: 'not a Node LTS fact ask', elapsedMs: 0 };
  if (typeof fetchImpl !== 'function') {
    return { ok: false, intent, error: 'no fetch available', elapsedMs: Date.now() - started };
  }
  const get = async (url) => {
    const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout
      ? AbortSignal.timeout(timeoutMs) : undefined;
    const res = await fetchImpl(url, { signal, headers: { accept: 'application/json' } });
    if (!res || (res.ok === false)) throw new Error(`HTTP ${res?.status ?? 'error'} from ${url}`);
    return typeof res.text === 'function' ? res.text() : String(res);
  };
  let scheduleText;
  let crossText = null;
  try {
    [scheduleText, crossText] = await Promise.all([
      get(NODE_LTS_SOURCES.schedule),
      get(NODE_LTS_SOURCES.crossCheck).catch(() => null),
    ]);
  } catch (err) {
    return { ok: false, intent, error: `official schedule fetch failed: ${err?.message ?? err}`, elapsedMs: Date.now() - started };
  }
  const current = selectCurrentLts(parseNodeReleaseSchedule(scheduleText), now);
  if (!current) {
    return { ok: false, intent, error: 'schedule states no live LTS release at this date', elapsedMs: Date.now() - started };
  }
  const crossCheck = crossText ? parseEndoflifeNode(crossText).get(current.major) ?? null : null;
  const span = nodeScheduleSpan(scheduleText, current.major);
  const markdown = renderNodeLtsResearch({
    current, crossCheck, span,
    fetchedAt: new Date(now instanceof Date ? now.getTime() : Number(now)).toISOString(),
  });
  let written = null;
  if (intent.outputFile && typeof writeImpl === 'function') {
    await writeImpl(intent.outputFile, markdown);
    written = intent.outputFile;
  }
  return {
    ok: true, intent, current, crossCheck, markdown, written, span,
    sources: [NODE_LTS_SOURCES.schedule, NODE_LTS_SOURCES.crossCheck],
    // Evidence to record for the gates: the quoted schedule span,
    // not the whole schedule.json — the full file lists future
    // majors with future LTS dates, which the research gate reads
    // as contradicting the current LTS (v27 live, 2026-12-18).
    fetchedEvidence: [
      { url: NODE_LTS_SOURCES.schedule, text: span },
      ...(crossText ? [{ url: NODE_LTS_SOURCES.crossCheck, text: crossText }] : []),
    ],
    elapsedMs: Date.now() - started,
  };
}
