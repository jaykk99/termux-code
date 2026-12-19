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
  const fetchedEntries = [];
  for (const entry of fetchedUrls ?? []) {
    const canonical = canonicalizeUrl(entry?.url ?? entry);
    if (canonical && !fetched.includes(canonical)) fetched.push(canonical);
    if (canonical && typeof entry?.text === 'string' && entry.text.trim()) {
      fetchedEntries.push({ url: canonical, text: entry.text });
    }
  }
  // When the caller supplies fetched text, claims must also be
  // span-supported by it (see citationSpanIssues below): citing
  // the right URL while stating facts it never said is the live
  // wrong-LTS class. URL-only callers keep the domain bar alone.
  const span = fetchedEntries.length
    ? citationSpanIssues(text, fetchedEntries)
    : { issues: [], supported: [] };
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
    ok: (!required || (unavailableGap ? gapStated : fetched.length > 0 && citedDomains.length >= requiredDomains)) &&
      span.issues.length === 0,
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
const SPAN_TOKEN_RE = /\b\d{4}-\d{2}-\d{2}\b|\b(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+(?:\d{1,2}(?:st|nd|rd|th)?,?\s+)?\d{4}\b|(?<![\w.])\d{1,3}(?:,\d{3})+(?:\.\d+)?(?![\w])|(?<![\w.])\d+\.\d+(?![\w])|(?<![\w.])\d+(?![\w])/gi;
const SPAN_RISKY_RE = /\b(?:current|latest|today|price|balance|fee|rate|version|lts|release|end[ -]of[ -]life|eol|deadline|tests?|passed|lines?)\b|[$€£]/i;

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
export function citationSpanIssues(text, fetched = []) {
  const entries = (fetched ?? []).map((f) => ({
    url: canonicalizeUrl(f?.url ?? f),
    text: String(f?.text ?? ''),
  })).filter((e) => e.url);
  const withText = entries.filter((e) => e.text.trim());
  const issues = [];
  const supported = [];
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
    if (!trimmed || /^#{1,6}\s/.test(trimmed)) return;
    if (/^\s*(?:[-*]\s*)?(?:sources?|references?)\s*:/i.test(line)) return;
    if (/\b(?:unverified|simulation|paper|example|assumption)\b/i.test(line)) return;
    // URLs and provenance timestamps (fetched/as-of) are not claims.
    const withoutUrls = line.replace(/https?:\/\/\S+/gi, ' ')
      .replace(/\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:?\d{2})?/g, ' ')
      .replace(/\b(?:as of|fetched|checked)\s+\d{4}-\d{2}-\d{2}\b/gi, ' ');
    const tokens = [...new Set([...withoutUrls.matchAll(SPAN_TOKEN_RE)].map((m) => m[0]))]
      .filter((t) => !/^\d$/.test(t));
    if (!tokens.length) return;
    const hasDate = tokens.some((t) => /\d{4}/.test(t));
    if (!hasDate && !SPAN_RISKY_RE.test(line)) return;
    for (const token of tokens) {
      const hit = withText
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
