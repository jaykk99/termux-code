/**
 * Citation evidence: canonical fetched URLs and independent domains.
 *
 * Pure helpers, no network/filesystem. The turn loop records the final
 * URL a fetch actually landed on (redirects included), canonicalized
 * here, and the finish gates check cited text against that evidence:
 * saved research must cite min(2, fetched distinct registrable
 * domains), a current-facts chat answer at least 1 fetched URL.
 * Audit 2026-12-16 item 2: one substring-matched URL used to pass no
 * matter how many sources were fetched, utm/trailing-slash variants
 * counted as cross-checks, and the requested (pre-redirect) URL was
 * the evidence, so a redirecting source could fail the gate or pass
 * on a page never read.
 */

/** Query params that identify the click, not the page. */
const TRACKING_PARAMS = new Set([
  'fbclid', 'gclid', 'dclid', 'gbraid', 'wbraid', 'msclkid', 'yclid',
  'mc_cid', 'mc_eid', 'igshid', '_ga', 'ref_src', 'ref_url', 'spm',
]);

/** Common two-label public suffixes, so example.co.uk is one domain. */
const MULTI_SUFFIXES = new Set([
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'com.au', 'net.au', 'org.au',
  'co.nz', 'org.nz', 'com.br', 'com.cn', 'com.tw', 'com.hk', 'com.sg',
  'co.jp', 'co.kr', 'co.in', 'com.mx', 'com.ar', 'com.co', 'co.za',
  'com.pl', 'com.tr', 'co.il', 'com.vn', 'com.my', 'com.ph', 'co.id',
]);

function isLocalHost(host) {
  return host === 'localhost' || host.endsWith('.local') ||
    /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) || host === '::1';
}

/**
 * Canonical form of a fetched/cited URL, or '' when it is not an
 * http(s) URL: tracking params and fragment stripped, remaining query
 * sorted, trailing slash folded, http/https folded (https, except
 * local hosts which fold to http), www. and default ports folded,
 * credentials dropped so they never land in evidence or a nudge.
 * Scheme-less input ("nodejs.org/en/learn") is read as https.
 */
export function canonicalizeUrl(value) {
  let text = String(value ?? '').trim().replace(/^[<("'`]+|[>)"'`.,;:!?]+$/g, '');
  if (!text) return '';
  if (!/^https?:\/\//i.test(text)) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(text) && !/^(localhost|[\w-]+(\.[\w-]+)+)(:\d+)?([/?#]|$)/.test(text)) return '';
    text = `${/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(text) ? 'http' : 'https'}://${text}`;
  }
  let url;
  try { url = new URL(text); } catch { return ''; }
  if (!/^https?:$/.test(url.protocol)) return '';
  let host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (!host) return '';
  if (host.startsWith('www.')) host = host.slice(4);
  const scheme = isLocalHost(host) ? 'http' : 'https';
  const port = url.port && url.port !== '80' && url.port !== '443' ? `:${url.port}` : '';
  const path = url.pathname.replace(/\/+$/, '');
  const params = [...url.searchParams.entries()]
    .filter(([name]) => !name.toLowerCase().startsWith('utm_') && !TRACKING_PARAMS.has(name.toLowerCase()))
    .sort(([a, av], [b, bv]) => a.localeCompare(b) || av.localeCompare(b));
  const query = params.length ? `?${new URLSearchParams(params).toString()}` : '';
  return `${scheme}://${host}${port}${path}${query}`;
}

/** Registrable domain (eTLD+1, approximated) of a URL or bare host. */
export function registrableDomain(value) {
  const canonical = canonicalizeUrl(value);
  let host = '';
  if (canonical) {
    try { host = new URL(canonical).hostname; } catch { host = ''; }
  } else {
    host = String(value ?? '').trim().toLowerCase().replace(/^www\./, '').split(/[/:?#]/)[0];
  }
  if (!host || isLocalHost(host) || /^\d+\.\d+\.\d+\.\d+$/.test(host)) return host;
  const labels = host.split('.').filter(Boolean);
  if (labels.length <= 2) return labels.join('.');
  const lastTwo = labels.slice(-2).join('.');
  return MULTI_SUFFIXES.has(lastTwo) ? labels.slice(-3).join('.') : lastTwo;
}

/** Distinct registrable domains across URLs, first-seen order. */
export function distinctDomains(urls) {
  const seen = [];
  for (const url of urls ?? []) {
    const domain = registrableDomain(url);
    if (domain && !seen.includes(domain)) seen.push(domain);
  }
  return seen;
}

/**
 * URLs cited in text, canonicalized and deduped. Extraction, not
 * substring search: citing example.com.evil.com/a or a wrapper URL
 * that merely contains the fetched URL in its query does not count
 * as citing the fetched page. Scheme-less citations count.
 */
export function citedUrlsInText(text) {
  const body = String(text ?? '');
  const found = body.match(/(?:https?:\/\/)?(?:localhost|(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,})(?::\d+)?(?:\/[^\s<>"'`)\]}]*)?/gi) || [];
  const out = [];
  for (const raw of found) {
    const canonical = canonicalizeUrl(raw.replace(/[.,;:!?]+$/, ''));
    if (canonical && !out.includes(canonical)) out.push(canonical);
  }
  return out;
}

/**
 * Check text against fetched evidence.
 * requiredDomains = min(cap, distinct fetched domains); ok needs at
 * least that many distinct cited domains, each backed by an exact
 * canonical fetched page cited in the text (citing a homepage never
 * fetched does not cite the deep page that was). Zero fetched is
 * never ok when required: there is nothing to cite yet.
 */
export function checkCitations(fetchedUrls, text, { required = true, cap = 2, searchUnavailable = false } = {}) {
  const fetched = [];
  const dateEntries = [];
  const fetchedEntries = [];
  for (const entry of fetchedUrls ?? []) {
    const canonical = canonicalizeUrl(entry?.url ?? entry);
    if (canonical && !fetched.includes(canonical)) fetched.push(canonical);
    if (canonical) {
      dateEntries.push({
        url: canonical,
        sourceDate: String(entry?.sourceDate ?? ''), fetchedAt: String(entry?.fetchedAt ?? ''),
      });
    }
    if (canonical && typeof entry?.text === 'string' && entry.text.trim()) {
      fetchedEntries.push({
        url: canonical, text: entry.text,
        sourceDate: String(entry?.sourceDate ?? ''), fetchedAt: String(entry?.fetchedAt ?? ''),
      });
    }
  }
  // When the caller supplies fetched text, claims must also be
  // span-supported by it (see citationSpanIssues below): citing
  // the right URL while stating facts it never said is the live
  // wrong-LTS class. URL-only callers keep the domain bar alone.
  const span = fetchedEntries.length
    ? citationSpanIssues(text, fetchedEntries)
    : { issues: [], supported: [] };
  // Every cited page that has a recorded source date must carry that
  // date next to its citation. Pages with no recorded source date are
  // not blocked here (the answer still states the fetched date).
  const dateIssues = citationDateIssues(text, dateEntries);
  const cited = new Set(citedUrlsInText(text));
  const present = fetched.filter((url) => cited.has(url));
  const missing = fetched.filter((url) => !cited.has(url));
  const fetchedDomains = distinctDomains(fetched);
  const citedDomains = distinctDomains(present);
  const missingDomains = fetchedDomains.filter((d) => !citedDomains.includes(d));
  const requiredDomains = Math.min(cap, fetchedDomains.length);
  // Search genuinely down and nothing fetched directly either:
  // there is no source to cite, so the gate must not force invented
  // citations or kill the task. What it can demand is the honest
  // gap stated in the text itself. Once anything was fetched, the
  // normal bar applies to what was actually read.
  const gapStated = /search (?:was )?unavailable|no search results were retrieved|sources? could not be (?:retrieved|verified)/i
    .test(String(text ?? ''));
  const unavailableGap = searchUnavailable === true && fetched.length === 0;
  return {
    required: required === true,
    searchUnavailable: unavailableGap,
    gapStated,
    present,
    missing,
    fetched,
    fetchedDomains,
    citedDomains,
    missingDomains,
    requiredDomains,
    spanIssues: span.issues,
    supportedSpans: span.supported,
    dateIssues,
    ok: (!required || (unavailableGap ? gapStated : fetched.length > 0 && citedDomains.length >= requiredDomains)) &&
      span.issues.length === 0 && dateIssues.length === 0,
  };
}

/**
 * The final URL a fetch_url result landed on, from its
 * `HTTP <status> <url>` header (lib/web.mjs prints the post-redirect
 * URL there), canonicalized. Falls back to the requested URL when
 * the header carries none.
 */
export function finalUrlFromFetchResult(result, requested) {
  const firstLine = String(result ?? '').split('\n', 1)[0];
  const match = /^HTTP \d{3} (\S+)/.exec(firstLine);
  return canonicalizeUrl(match?.[1]) || canonicalizeUrl(requested);
}

/** Source date printed in a fetch_url header (`Source date: YYYY-MM-DD`). */
export function sourceDateFromFetchResult(result) {
  const firstLine = String(result ?? '').split('\n', 1)[0];
  return /Source date:\s*(\d{4}-\d{2}-\d{2})\b/.exec(firstLine)?.[1] || '';
}

/** Fetch timestamp printed in a fetch_url header (`Fetched: ISO`). */
export function fetchedAtFromFetchResult(result) {
  const firstLine = String(result ?? '').split('\n', 1)[0];
  return /Fetched:\s*(\d{4}-\d{2}-\d{2}T[\d:.]+Z)/.exec(firstLine)?.[1] || '';
}

const CITATION_MONTHS = 'January|February|March|April|May|June|July|August|September|October|November|December';
const CITATION_MONTH_NUM = Object.fromEntries(CITATION_MONTHS.split('|').map((m, i) => [m.toLowerCase(), i + 1]));

function dateTokensInText(text) {
  const out = [];
  const body = String(text ?? '');
  for (const m of body.matchAll(/\b\d{4}-\d{2}-\d{2}\b/g)) out.push(m[0]);
  for (const m of body.matchAll(new RegExp(`\\b(?:${CITATION_MONTHS})\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`, 'gi'))) {
    const mo = CITATION_MONTH_NUM[new RegExp(`(?:${CITATION_MONTHS})`, 'i').exec(m[0])[0].toLowerCase()];
    out.push(`${m[2]}-${String(mo).padStart(2, '0')}-${String(m[1]).padStart(2, '0')}`);
  }
  for (const m of body.matchAll(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:${CITATION_MONTHS})\\s+(\\d{4})\\b`, 'gi'))) {
    const mo = CITATION_MONTH_NUM[new RegExp(`(?:${CITATION_MONTHS})`, 'i').exec(m[0])[0].toLowerCase()];
    out.push(`${m[2]}-${String(mo).padStart(2, '0')}-${String(m[1]).padStart(2, '0')}`);
  }
  return out;
}

/**
 * Every cited fetched page that has a known source date must carry that
 * date next to its citation in the answer/file. Missing dates and wrong
 * dates are separate issues so the repair names the exact date to add.
 */
export function citationDateIssues(text, fetchedEntries = []) {
  const body = String(text ?? '');
  const issues = [];
  const occ = [];
  const urlRe = /https?:\/\/[^\s<>"'`)\]}]+|(?:[a-z0-9-]+\.)+[a-z]{2,}\/[^\s<>"'`)\]}]*/gi;
  for (const m of body.matchAll(urlRe)) {
    const canonical = canonicalizeUrl(m[0].replace(/[.,;:!?]+$/, ''));
    if (canonical) occ.push({ url: canonical, index: m.index, length: m[0].length });
  }
  for (const entry of fetchedEntries ?? []) {
    const sourceDate = String(entry?.sourceDate ?? '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(sourceDate)) continue;
    const mine = occ.filter((o) => o.url === entry.url);
    if (!mine.length) continue;
    const dated = mine.some((o) => {
      const window = body.slice(Math.max(0, o.index - 180), o.index + o.length + 180);
      const dates = dateTokensInText(window);
      return dates.includes(sourceDate);
    });
    if (!dated) {
      const hasOtherDate = mine.some((o) => dateTokensInText(body.slice(Math.max(0, o.index - 180), o.index + o.length + 180)).length > 0);
      issues.push({
        kind: hasOtherDate ? 'wrong-citation-date' : 'undated-citation',
        url: entry.url, sourceDate,
        detail: hasOtherDate
          ? `citation ${entry.url} carries a different date than its source date ${sourceDate} — cite the source date next to the URL`
          : `citation ${entry.url} has no source date — its source is dated ${sourceDate}; add "(source date: ${sourceDate})" next to the citation`,
      });
    }
  }
  return issues;
}

/* ---------------- how do you know? show the excerpt used ---------------- */

export function needsHowYouKnow(prompt) {
  return /\bhow (?:do|can) you know\b|\bhow are you sure\b|\bprove (?:it|that)\b|\bshow (?:me )?(?:the )?excerpt\b|\bshow (?:me )?(?:the )?evidence\b|\bwhat(?:'s| is) your (?:source|evidence)\b|\bwhere did you (?:get|find) (?:that|this|it)\b|\bquote (?:the )?source\b/i.test(String(prompt ?? ''));
}

const EXCERPT_STOP = new Set(['what', 'when', 'where', 'which', 'about', 'there', 'their', 'would', 'could', 'should', 'have', 'has', 'with', 'from', 'this', 'that', 'these', 'those', 'your', 'does', 'know', 'show', 'tell', 'give', 'source', 'sources', 'evidence', 'excerpt', 'dated', 'date', 'today', 'current', 'latest', 'version', 'answer', 'please', 'they', 'them', 'were', 'been', 'being', 'into', 'over', 'under', 'than', 'then', 'also']);

/**
 * Best verbatim excerpt(s) from fetched text for a question, with URL and
 * source date. The excerpt is an exact substring (whitespace collapsed)
 * so the answer can quote it and the user can see what the claim rests on.
 */
export function evidenceExcerptsFor(question, fetched = [], { max = 3 } = {}) {
  const terms = [...new Set(String(question ?? '').toLowerCase().split(/[^a-z0-9+#.]+/)
    .filter((t) => t.length >= 3 && !EXCERPT_STOP.has(t)))];
  const out = [];
  for (const f of fetched ?? []) {
    const url = canonicalizeUrl(f?.url ?? f);
    const text = String(f?.text ?? '').replace(/\s+/g, ' ').trim();
    if (!url || !text) continue;
    const parts = text.split(/(?<=[.!?])\s+/).filter((s) => s.length >= 30 && s.length <= 420);
    let best = '';
    let bestScore = -1;
    for (const sentence of parts) {
      const low = sentence.toLowerCase();
      let score = terms.reduce((n, t) => n + (low.includes(t) ? 1 : 0), 0);
      if (/\d/.test(sentence) && terms.length) score += 0.5;
      if (score > bestScore) { bestScore = score; best = sentence; }
    }
    if (!best) {
      const first = text.slice(0, 240);
      if (first.length >= 20) best = first;
    }
    if (!best) continue;
    out.push({
      url,
      sourceDate: String(f?.sourceDate ?? ''),
      fetchedAt: String(f?.fetchedAt ?? ''),
      excerpt: best,
    });
    if (out.length >= max) break;
  }
  return out;
}

/**
 * Check the answer when the user asks how it knows / asks to see the
 * excerpt: it must cite a fetched URL, show a verbatim excerpt that
 * appears in the fetched text, and carry the source date when known.
 */
export function howYouKnowCheck(prompt, text, fetched = []) {
  const required = needsHowYouKnow(prompt);
  if (!required) return { required: false, ok: true, issues: [], excerpts: [] };
  const excerpts = evidenceExcerptsFor(prompt, fetched);
  const answerNorm = String(text ?? '').replace(/\s+/g, ' ').trim();
  const lowAnswer = answerNorm.toLowerCase();
  const entries = (fetched ?? []).map((f) => ({
    url: canonicalizeUrl(f?.url ?? f),
    text: String(f?.text ?? '').replace(/\s+/g, ' ').trim(),
    sourceDate: String(f?.sourceDate ?? ''),
    fetchedAt: String(f?.fetchedAt ?? ''),
  })).filter((e) => e.url && e.text);
  const issues = [];
  if (!entries.length) {
    issues.push({ kind: 'no-fetched-excerpt', detail: 'no fetched source text is on record to show as the excerpt — fetch the source first (web_search reads top pages; fetch_url reads a page), then answer showing the quote and its URL + source date' });
    return { required, ok: false, issues, excerpts };
  }
  const cited = new Set(citedUrlsInText(text));
  const citedEntries = entries.filter((e) => cited.has(e.url));
  if (!citedEntries.length) {
    issues.push({ kind: 'uncited-excerpt', detail: `the answer does not cite any fetched URL — cite the exact fetched URL(s): ${entries.map((e) => e.url).join(', ')}` });
  }
  const quoted = [...answerNorm.matchAll(/["\u201c'`]([^"\u201d'`]{20,500})["\u201d'`]/g)].map((m) => m[1].trim().toLowerCase());
  const shown = citedEntries.some((e) => {
    if (quoted.some((q) => e.text.toLowerCase().includes(q))) return true;
    const best = evidenceExcerptsFor(prompt, [e], { max: 1 })[0]?.excerpt?.toLowerCase() || '';
    return best.length >= 20 && lowAnswer.includes(best.slice(0, Math.min(best.length, 120)));
  });
  if (!shown) {
    issues.push({ kind: 'missing-excerpt', detail: `the answer does not show a verbatim excerpt from its fetched source — quote one exactly (in quotes) from the fetched text and cite its URL + source date; candidate excerpt(s): ${excerpts.map((e) => `"${e.excerpt.slice(0, 220)}" (${e.url}${e.sourceDate ? `, source date ${e.sourceDate}` : ''})`).join(' | ') || 'none available'}` });
  }
  for (const e of citedEntries) {
    if (e.sourceDate && !dateTokensInText(answerNorm).includes(e.sourceDate)) {
      issues.push({ kind: 'undated-excerpt-citation', url: e.url, detail: `excerpt citation ${e.url} is missing its source date ${e.sourceDate} — add the date next to the citation` });
    }
  }
  return { required, ok: issues.length === 0, issues, excerpts };
}

export function howYouKnowNudge(check) {
  const lines = ['[Evidence] The user asked how you know. Show the exact excerpt you used, its source URL and the source date, then answer again:'];
  for (const issue of check?.issues ?? []) lines.push(`- ${issue.detail}`);
  if (check?.excerpts?.length) {
    lines.push('Verbatim excerpts from fetched sources you can quote:');
    for (const e of check.excerpts) {
      lines.push(`- "${e.excerpt.slice(0, 260)}" — ${e.url}${e.sourceDate ? ` (source date: ${e.sourceDate})` : e.fetchedAt ? ` (fetched: ${e.fetchedAt.slice(0, 10)})` : ''}`);
    }
  }
  lines.push('Quote one of these exactly, cite its URL and date, and do not state anything the fetched page does not say.');
  return lines.join('\n');
}

/**
 * True for a docs/developer/api page by host label or first path
 * segment (docs.python.org, developer.mozilla.org, nodejs.org/api).
 * A blog path that merely contains the word (example.com/blog/docs-tips,
 * example.com/apiary) is not documentation evidence.
 */
export function isDocsUrl(value) {
  const canonical = canonicalizeUrl(value);
  if (!canonical) return false;
  let url;
  try { url = new URL(canonical); } catch { return false; }
  const labels = url.hostname.split('.');
  if (labels.slice(0, -2).some((label) => ['docs', 'developer', 'api'].includes(label))) return true;
  if (labels.length === 2 && ['docs', 'developer', 'api'].includes(labels[0])) return true;
  const firstSegment = url.pathname.split('/').filter(Boolean)[0]?.toLowerCase();
  return ['docs', 'developer', 'api'].includes(firstSegment);
}

/**
 * What the model is told when citations fall short. Lists every
 * missing domain and every uncited fetched URL, never truncated:
 * a 3-URL cap hid the independent source the gate actually wanted.
 */
export function citationNudge(check, { target = 'file' } = {}) {
  const where = target === 'answer' ? 'the answer' : 'the saved file';
  if (!check?.fetched?.length && check?.searchUnavailable) {
    return (
      '[Citations] Search was unavailable and no source was fetched, so there is nothing to cite. ' +
      `State that gap plainly in ${where} (for example: "Search unavailable; no sources were retrieved."), ` +
      'do not invent sources or citations, and finish with what is known. ' +
      'If you can name a known official/docs page, fetch_url it directly and cite that instead.'
    );
  }
  if (!check?.fetched?.length) {
    return target === 'answer'
      ? '[Citations] This question needs current facts and the answer cites no fetched source. Use web_search and fetch_url first, then answer again citing at least one fetched URL exactly.'
      : '[Citations] No source was fetched yet: use web_search and fetch_url on sources from at least two independent domains when available, then cite their URLs in the file.';
  }
  const lines = [
    target === 'answer'
      ? '[Citations] The answer does not cite any fetched source. Answer again citing at least one fetched URL exactly; do not answer current facts from memory.'
      : `[Citations] The saved file cites ${check.citedDomains.length} of the ${check.requiredDomains} independent domain(s) required. Add a Sources section citing fetched URLs from distinct domains, then summarize.`,
  ];
  if (check.missingDomains?.length) lines.push(`Missing cited domain(s): ${check.missingDomains.join(', ')}`);
  if (check.missing?.length) lines.push(`URLs to cite in ${where} (all uncited fetched sources): ${check.missing.join(', ')}`);
  for (const issue of check.spanIssues ?? []) lines.push(`- ${issue.detail}`);
  for (const issue of check.dateIssues ?? []) lines.push(`- ${issue.detail}`);
  return lines.join('\n');
}

/* ---------------- citation span support ----------------
 * A cited URL whose fetched text never states the claim is not
 * support (live class: research.md cited nodejs.org pages while
 * stating 22/Iron/Apr-2026, none of which the fetched text said).
 * Span support binds each checkable token on a claim line to an
 * exact quoted span of fetched text; a citation with no fetched
 * text on record is unverified, never verified by URL alone.
 */

const SPAN_MONTHS = { january: '01', february: '02', march: '03', april: '04', may: '05', june: '06', july: '07', august: '08', september: '09', october: '10', november: '11', december: '12' };
const SPAN_TOKEN_RE = /\b\d{4}-\d{2}-\d{2}\b|\b(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+(?:\d{1,2}(?:st|nd|rd|th)?,?\s+)?\d{4}\b|(?<![\w.])\d+(?:\.\d+)?[kKmMbB]\b|(?<![\w.])\d{1,3}(?:,\d{3})+(?:\.\d+)?(?![\w.])|(?<![\w.])\d+(?:\.\d+){2,3}(?![\w.])|(?<![\w.])\d+\.\d+(?![\w.])|(?<![\w.])\d+(?![\w])/gi;
const SPAN_RISKY_RE = /\b(?:current|latest|today|price|balance|fee|rate|version|lts|release|end[ -]of[ -]life|eol|deadline|tests?|passed|lines?|population|users?|revenue|downloads?|followers?|sales|earnings|income|salary|market cap|valuation|costs?|dollars?|coins?|holds?|grew|growth|adoption|resigned|ceo)\b|[$€£%]/i;

function spanTokenForms(token) {
  const t = String(token).trim();
  const forms = new Set([t, t.replace(/,/g, '')]);
  let m = /^([A-Za-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/.exec(t);
  if (m && SPAN_MONTHS[m[1].toLowerCase()]) {
    forms.add(`${m[3]}-${SPAN_MONTHS[m[1].toLowerCase()]}-${m[2].padStart(2, '0')}`);
  }
  m = /^([A-Za-z]+)\s+(\d{4})$/.exec(t);
  if (m && SPAN_MONTHS[m[1].toLowerCase()]) forms.add(`${m[2]}-${SPAN_MONTHS[m[1].toLowerCase()]}`);
  m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
  if (m) {
    const name = Object.keys(SPAN_MONTHS).find((k) => SPAN_MONTHS[k] === m[2]);
    if (name) {
      const cap = name[0].toUpperCase() + name.slice(1);
      forms.add(`${cap} ${Number(m[3])}, ${m[1]}`);
      forms.add(`${cap} ${m[1]}`);
    }
  }
  return [...forms];
}

/**
 * Exact quoted span of `text` stating `token` (any equivalent
 * form: ISO date, "April 30, 2029", comma-grouped number), or ''.
 * The span is a verbatim substring, whitespace-collapsed, so a
 * report can quote the source instead of paraphrasing from memory.
 */
export function findSupportingSpan(text, token, { window = 90 } = {}) {
  const body = String(text ?? '');
  if (!body || !token) return '';
  for (const form of spanTokenForms(token)) {
    const escaped = form.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const m = new RegExp(`(?<![\\d.])${escaped}(?![\\d])`).exec(body);
    if (m) {
      const start = Math.max(0, m.index - window);
      const end = Math.min(body.length, m.index + m[0].length + window);
      return body.slice(start, end).replace(/\s+/g, ' ').trim();
    }
  }
  return '';
}

/**
 * Span-check claim lines against fetched entries [{url, text}].
 * Returns { issues, supported } where supported carries the exact
 * quoted span + source URL per token. Lines labelled unverified /
 * simulation, headings and Sources lines are exempt. A URL cited
 * in the text with no fetched text on record is its own issue:
 * citing a page never read supports nothing.
 */
export function normalizeQuotationText(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

/** Quoted phrases on one line (double or curly quotes, not inline code). */
export function quotedSpansInLine(line) {
  const usable = String(line ?? '')
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/https?:\/\/[^\s<>"'`)\]}]+/gi, ' ');
  const spans = [];
  for (const m of usable.matchAll(/"([^"\n]+)"|“([^”\n]+)”/g)) {
    const quote = (m[1] ?? m[2] ?? '').trim();
    const words = quote.split(/\s+/).filter(Boolean);
    // Single words and tiny phrases are emphasis, not quoted evidence.
    if (words.length < 2 || quote.length < 8) continue;
    spans.push(quote);
  }
  return spans;
}

/**
 * Quoted words next to a citation must appear verbatim (whitespace-collapsed)
 * in the fetched text of that cited page. A fabricated sentence is unverified
 * even when its numbers/dates happen to appear in the source.
 */
export function quotationIssuesInText(text, fetched = []) {
  const entries = (fetched ?? []).map((f) => ({
    url: canonicalizeUrl(f?.url ?? f),
    text: String(f?.text ?? ''),
  })).filter((e) => e.url && e.text.trim());
  const issues = [];
  const supported = [];
  if (!entries.length) return { issues, supported };
  String(text ?? '').split('\n').forEach((line, i) => {
    const spans = quotedSpansInLine(line);
    if (!spans.length) return;
    const trimmed = line.trim();
    const lineCited = citedUrlsInText((line.match(/https?:\/\/[^\s<>"'`)}\]]+|(?:[a-z0-9-]+\.)+[a-z]{2,}\/[^\s<>"'`)}\]]*/gi) || []).join(' '));
    const scoped = lineCited.length ? entries.filter((e) => lineCited.includes(e.url)) : entries;
    for (const quote of spans) {
      const norm = normalizeQuotationText(quote);
      const parts = norm.split(/\s*(?:\.{3,}|…)\s*/).map((p) => p.trim()).filter(Boolean);
      const pieces = parts.length ? parts : [norm];
      const hit = scoped.find((e) => {
        const body = normalizeQuotationText(e.text);
        return pieces.every((piece) => body.includes(piece));
      });
      if (hit) {
        supported.push({ line: i + 1, quote: norm, url: hit.url });
      } else {
        issues.push({
          kind: 'unverified-quotation', line: i + 1, quote: norm,
          detail: `quotation "${norm.slice(0, 90)}" (line ${i + 1}: "${trimmed.slice(0, 110)}") does not appear verbatim in the fetched text of ${scoped.map((e) => e.url).join(', ') || 'any fetched source'} — mark the claim unverified, quote only words a fetched source actually contains, or remove the quotation`,
        });
      }
    }
  });
  return { issues, supported };
}

export function citationSpanIssues(text, fetched = []) {
  const entries = (fetched ?? []).map((f) => ({
    url: canonicalizeUrl(f?.url ?? f),
    text: String(f?.text ?? ''),
  })).filter((e) => e.url);
  const withText = entries.filter((e) => e.text.trim());
  const issues = [];
  const supported = [];
  const quotes = quotationIssuesInText(text, withText);
  issues.push(...quotes.issues);
  supported.push(...quotes.supported.map((q) => ({ line: q.line, token: q.quote, url: q.url, span: q.quote, quote: true })));
  // Only scheme/path citations count as cited sources here: prose
  // mentions ("Node.js", "endoflife.date agrees") are not citations
  // and must not demand fetched text.
  const cited = citedUrlsInText(
    (String(text ?? '').match(/https?:\/\/[^\s<>"'`)\]}]+|(?:[a-z0-9-]+\.)+[a-z]{2,}\/[^\s<>"'`)\]}]*/gi) || []).join(' '));
  for (const url of cited) {
    if (!withText.some((e) => e.url === url)) {
      issues.push({
        kind: 'cited-not-fetched', line: 0, url,
        detail: `cited source ${url} has no fetched text on record — fetch_url it so its text can support the claims, or remove the citation; a URL alone verifies nothing`,
      });
    }
  }
  String(text ?? '').split('\n').forEach((line, i) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    // Headings are claims too ("# Current price is 987654" exempt).
    if (/^\s*(?:[-*]\s*)?(?:sources?|references?)\s*:/i.test(line)
      && !SPAN_RISKY_RE.test(line.replace(/https?:\/\/\S+/gi, ' '))) return;
    // URLs and provenance timestamps (fetched/as-of/source date) are not claims.
    const withoutUrls = line.replace(/https?:\/\/\S+/gi, ' ')
      .replace(/\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:?\d{2})?/g, ' ')
      .replace(/\b(?:as of|fetched|checked)\s+\d{4}-\d{2}-\d{2}\b/gi, ' ')
      .replace(/\b(?:source date|dated|published|updated)\s*:?\s*\d{4}-\d{2}-\d{2}\b/gi, ' ');
    // Labels only on the prose, not the URL host (example.com citations
    // must still be span-checked).
    if (/^\s*(?:[-*]\s*)?(?:unverified|simulation|paper|example|assumption)\b/i.test(withoutUrls)
      || /\b(?:labelled|labeled|marked)\s+(?:unverified|simulation|paper)\b/i.test(withoutUrls)) return;
    const tokens = [...new Set([...withoutUrls.matchAll(SPAN_TOKEN_RE)].map((m) => m[0]))]
      .filter((t) => !/^\d$/.test(t));
    if (!tokens.length) return;
    const hasDate = tokens.some((t) => /\d{4}/.test(t));
    if (!hasDate && !SPAN_RISKY_RE.test(line)) return;
    // Cited-entry binding: token in another page's footer does not
    // support a claim citing this page. Line-cited URLs scope the
    // search; uncited lines search all fetched.
    const lineCited = citedUrlsInText((line.match(/https?:\/\/[^\s<>"'`)}\]]+|(?:[a-z0-9-]+\.)+[a-z]{2,}\/[^\s<>"'`)}\]]*/gi) || []).join(' '));
    const scoped = lineCited.length ? withText.filter((e) => lineCited.includes(e.url)) : withText;
    for (const token of tokens) {
      const hit = scoped
        .map((e) => ({ url: e.url, span: findSupportingSpan(e.text, token) }))
        .find((h) => h.span);
      if (hit) {
        supported.push({ line: i + 1, token, url: hit.url, span: hit.span });
      } else {
        issues.push({
          kind: 'unsupported-citation-span', line: i + 1, token,
          detail: `claim "${token}" (line ${i + 1}: "${trimmed.slice(0, 90)}") appears in no fetched source text — restate exactly what a fetched source states (quote its span), fetch the source that states it, or label the line unverified`,
        });
      }
    }
  });
  return { issues, supported };
}
