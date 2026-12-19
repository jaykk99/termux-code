/**
 * Keyless web access for the phone: search, and read a page as text.
 *
 * Both are plain fetch + text extraction — no Chromium, no CDP, no gateway, no
 * API key — because that is what actually runs inside Termux (and in this repo's
 * tests). Google's Programmable Search needs a key and a CX; DuckDuckGo's HTML
 * endpoint answers an ordinary GET, so `web_search` uses that.
 *
 * These are the tools that let the agent ground an answer in a real page
 * instead of guessing from its weights, which matters most for the small
 * Horde workers that cannot know anything recent.
 *
 * A plain GET is not enough for the modern web: claude.ai, most app sites
 * and anything behind a bot check answer with an empty <div id="root">, a
 * "Just a moment…" interstitial, or a 403. Returning that empty shell made
 * the agent tell the user it "cannot go on URLs". So a read that comes back
 * empty or challenged is retried once through a keyless text reader
 * (r.jina.ai by default, overridable with TERMUX_CODE_READER_URL), which
 * renders the page and returns readable text. The result says which route
 * answered, so nothing pretends a browser session happened.
 */

import { proxyFetch, getProxyRuntime } from './proxy.mjs';
import { isUntrackable } from './untrackable.mjs';
import { hostRateLimiter, hostKey, retryAfterHeaderMs, jsonBackoffMs, RATE_PARK_MAX_MS } from './rate-limit.mjs';
import { rankSearchResults } from './evidence.mjs';

const UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';
const TIMEOUT_MS = 15_000;
const READER_TIMEOUT_MS = 25_000; // the reader renders the page first; slower than a GET
const MAX_CHARS = 8000;
/**
 * Fetch clip for save-destined work: when the model fetches a page in
 * order to save it (a research summary, a guide), the 8000-char default
 * truncates the source before it can be cited or saved. Pass this as
 * fetchUrlText's `limit` for those fetches. The default stays 8000: the
 * context budget cannot afford 20k on every casual read.
 */
export const SAVE_FETCH_CHARS = 20000;

/**
 * Browser-shaped headers. The old UA string ("termux-code/1.0") was an
 * instant bot signal for Cloudflare-fronted sites, which is most of what
 * the owner asks about.
 */
const BROWSER_HEADERS = {
  'User-Agent': UA,
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,*/*;q=0.7',
  'Accept-Language': 'en-US,en;q=0.9',
};

/** Keyless reader that renders JavaScript. Override to self-host. */
export const READER_BASE = process.env.TERMUX_CODE_READER_URL || 'https://r.jina.ai/';

/** Phrases a wall/interstitial page uses instead of content. */
const CHALLENGE_RE =
  /just a moment|checking your browser|verify (?:that )?you are (?:a )?human|cf-browser-verification|cf_chl_|attention required|ddos protection|unusual traffic|enable javascript|javascript (?:is|must be) (?:required|enabled)|requires javascript|you need to enable javascript|access denied/i;

/**
 * A URL the model sent without a scheme ("example.com/page",
 * "localhost:8000/health") gets the obvious one instead of an error:
 * https for a public host, http for localhost and private addresses.
 * Anything that already has a scheme, or does not look like a host,
 * comes back unchanged for the caller to reject with its own message.
 */
export function normalizeHttpUrl(value) {
  const text = String(value ?? '').trim();
  if (!text) return text;
  // Host first: "localhost:8000/health" and "example.com:8080/x" carry a
  // port colon that a scheme check would misread as "localhost:".
  if (/^(localhost|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)(:\d+)?([/?#]|$)/.test(text)) {
    return `http://${text}`;
  }
  if (/^[\w-]+(\.[\w-]+)+(:\d+)?([/?#]|$)/.test(text)) return `https://${text}`;
  return text;
}

// A bot page can carry &#999999999; — fromCodePoint throws on that,
// and a decode crash must never take a search or fetch down with it.
function codePointText(n) {
  return Number.isInteger(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
}

/** Strip markup down to readable text, same approach as the server's fetch_url. */
export function htmlToText(html) {
  return String(html ?? '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<(nav|header|footer|aside|form)[\s\S]*?<\/\1>/gi, ' ')
    // Keep row/paragraph structure: a flattened release table put
    // every version, date and status on one line, and the model
    // read a last-updated date as end of life (live 2026-12-17).
    .replace(/<\/(?:tr|p|li|h[1-6])>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:td|th)>/gi, ' | ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => codePointText(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => codePointText(parseInt(n, 16)))
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n\s*\n+/g, '\n\n')
    .trim();
}

/** Link targets on a page, resolved and deduped. htmlToText strips
 * hrefs, so "full details are available on GitHub" arrived with no
 * URL to follow and the model guessed instead (live 2026-12-17). */
export function extractLinks(html, baseUrl, cap = 40) {
  const out = [];
  const seen = new Set();
  for (const m of String(html ?? '').matchAll(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    let href;
    try { href = new URL(m[1], baseUrl).href; } catch { continue; }
    if (!/^https?:$/.test(new URL(href).protocol) || seen.has(href)) continue;
    seen.add(href);
    const label = htmlToText(m[2]).replace(/\s+/g, ' ').trim().slice(0, 80);
    out.push(label ? `- ${label}: ${href}` : `- ${href}`);
    if (out.length >= cap) break;
  }
  return out;
}

export function clipText(text, limit = MAX_CHARS) {
  const s = String(text ?? '');
  return s.length <= limit ? s : `${s.slice(0, limit)}\n... truncated, ${s.length - limit} more characters`;
}

async function getText(url, headers = {}, fetchFn = proxyFetch, timeoutMs = TIMEOUT_MS) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const response = await fetchFn(url, {
      headers: { ...BROWSER_HEADERS, ...headers },
      redirect: 'follow',
      signal: ctl.signal,
    });
    // A server can send headers and then stall. Keep the deadline in force
    // until the response body has arrived, not just until fetch() resolves.
    // Stream with a hard cap: response.text() on a huge/chunked body
    // used to OOM the phone session before the 8k clip ever ran.
    const CAP = 2 * 1024 * 1024;
    if (!response.body?.getReader) return { response, text: (await response.text()).slice(0, CAP) };
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let text = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
      if (text.length > CAP) { await reader.cancel().catch(() => {}); text = text.slice(0, CAP); break; }
    }
    return { response, text };
  } catch (error) {
    if (ctl.signal.aborted) throw new Error('Web request timed out.', { cause: error });
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Would a direct read of this response be a wall or an empty app shell?
 * Deliberately conservative: a short but real answer ("Hi there") is
 * returned as-is, not sent to the reader.
 */
export function needsReader({ status = 0, text = '' } = {}) {
  const t = String(text ?? '').trim();
  if ([401, 403, 429, 503].includes(Number(status))) return true;
  if (t.length < 4000 && CHALLENGE_RE.test(t)) return true;
  if (!t) return true;
  if (t.length <= 160 && /^(loading|please wait|redirecting)\b/i.test(t)) return true;
  return false;
}

/** Where the reader fetches a page: <reader-base>/<full url>. */
export function readerUrl(url, base = READER_BASE) {
  return `${String(base).replace(/\/+$/, '')}/${url}`;
}

/** One reader attempt. Null when the reader is down or returns nothing. */
async function readViaReader(url, { fetchImpl, timeoutMs = READER_TIMEOUT_MS } = {}) {
  // The reader is a shared keyless service with its own limits: a 429
  // from it parks the reader host, and a parked reader is not re-hit
  // on every fetch while the park runs.
  const readerKey = hostKey(readerUrl(url));
  if (readerKey && hostRateLimiter.remainingMs(readerKey) > 0) return null;
  let result;
  try {
    result = await getText(readerUrl(url), { Accept: 'text/plain' }, fetchImpl || proxyFetch, timeoutMs);
  } catch {
    return null;
  }
  const { response: res } = result;
  if (Number(res?.status) === 429 && readerKey) {
    hostRateLimiter.noteLimited(readerKey, { headers: res.headers, bodyText: result.text });
  }
  if (res?.ok === false) return null;
  // The reader reports the final URL it landed on; keep it as the
  // fetched evidence instead of the requested pre-redirect URL.
  const sourceUrl = /^URL Source:\s*(\S+)\s*$/m.exec(String(result.text ?? ''))?.[1] || null;
  let text = result.text;
  text = String(text ?? '')
    .replace(/^Title:.*\n+/m, '')
    .replace(/^URL Source:.*\n+/m, '')
    .replace(/^Markdown Content:\s*\n?/m, '')
    .trim();
  if (text.length < 20) return null;
  return { status: res.status ?? 200, text, url: sourceUrl };
}

/**
 * Read one http(s) page. Returns
 *   { ok:true, status, url, text, via:'direct'|'reader', unreadable? }
 *   { ok:false, reason }                     for a bad URL
 * and throws only on a network/timeout error, which the caller turns into
 * text (the gateway route relies on that to report the real failure).
 */
/** Loopback/private hosts: a local dev server, never a public page. */
export function isLocalHost(hostname) {
  const h = String(hostname ?? '').toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h === '::1' || h.endsWith('.local') ||
    /^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) ||
    /^172\.(?:1[6-9]|2\d|3[01])\./.test(h) || h === '0.0.0.0';
}

export async function readPageText(url, { fetchImpl, extract, timeoutMs = TIMEOUT_MS, tryReader = true } = {}) {
  let u;
  try {
    u = new URL(normalizeHttpUrl(url));
  } catch {
    return { ok: false, reason: 'a full http(s) URL, e.g. https://example.com' };
  }
  if (!/^https?:$/.test(u.protocol)) return { ok: false, reason: 'Only http and https URLs are supported.' };

  // A host that rate-limited us stays parked for the span it asked
  // for: no direct re-hit, and no reader detour around its limit.
  // The answer is one plain wait line, not another request.
  const key = isLocalHost(u.hostname) ? null : hostKey(u.href);
  if (key && hostRateLimiter.remainingMs(key) > 0) {
    return { ok: true, status: 429, url: u.href, via: 'direct', rateLimited: true,
      text: hostRateLimiter.waitLine(key, u.hostname) };
  }

  const { response: res, text: raw } = await getText(u.href, {}, fetchImpl || proxyFetch, timeoutMs);
  const isHtml = (res.headers?.get?.('content-type') || '').includes('html');
  const finalUrl = res.url || u.href;
  const status = res.status ?? 200;
  let text = isHtml ? (extract || htmlToText)(raw) : raw;
  if (isHtml && !extract && !isLocalHost(u.hostname)) {
    const links = extractLinks(raw, res.url || u.href);
    if (links.length) text = `${text}\n\nLinks on this page:\n${links.join('\n')}`;
  }

  // A local server's answer is the answer, even when empty or an error
  // status: the text reader cannot reach this device's localhost, and
  // sending it there turned a real 503/empty health check into a vague
  // "bot check" message (reproduced 2026-12-17).
  if (isLocalHost(u.hostname)) return { ok: true, status, url: finalUrl, text, via: 'direct', local: true };
  // Rate limit: park the host. With an explicit Retry-After the limit
  // is honoured as-is — routing around it through the reader would
  // still hit the origin inside the window it named. Without a hint,
  // park briefly and let the reader try once (the old wall fallback).
  if (key && (status === 429 || (status === 503 && retryAfterHeaderMs(res.headers) > 0))) {
    const hinted = retryAfterHeaderMs(res.headers);
    hostRateLimiter.noteLimited(key, { headers: res.headers, bodyText: raw });
    if (hinted > 0) {
      return { ok: true, status, url: finalUrl, via: 'direct', rateLimited: true,
        text: hostRateLimiter.waitLine(key, u.hostname) };
    }
  }
  if (!needsReader({ status, text })) return { ok: true, status, url: finalUrl, text, via: 'direct' };

  // The text reader is a third party that would see the full URL:
  // never hand it a page in untrackable mode.
  const viaReader = tryReader && !isUntrackable() ? await readViaReader(u.href, { fetchImpl }) : null;
  if (viaReader) return { ok: true, status: viaReader.status, url: viaReader.url || finalUrl, text: viaReader.text, via: 'reader' };
  return { ok: true, status, url: finalUrl, text, via: 'direct', unreadable: true };
}

/**
 * Read one http(s) page and return its text. A page that is not HTML comes
 * back as-is (JSON, plain text, a .txt/.md file). A page that is only a
 * JavaScript shell or a bot check is re-read through the keyless reader;
 * when that also fails, the reply says what happened instead of coming
 * back empty.
 */
export async function fetchUrlText(url, { limit = MAX_CHARS, fetchImpl } = {}) {
  let page;
  try {
    page = await readPageText(url, { fetchImpl });
  } catch (err) {
    // A direct network failure (reset, timeout, DNS) used to end the
    // read here, while a 403/429 got the reader fallback. Same wall,
    // same fallback: one blocked route must not kill research.
    const target = normalizeHttpUrl(url);
    let local = false;
    try { local = isLocalHost(new URL(target).hostname); } catch {}
    if (local) {
      return `Could not read ${target}: ${err?.message || err}. That is a local address: check the server is running and listening on that port (process logs, or curl -sf ${target} in bash), then retry.`;
    }
    if (/^https?:\/\//.test(target) && !isUntrackable()) {
      const viaReader = await readViaReader(target, { fetchImpl }).catch(() => null);
      if (viaReader) {
        return clipText(
          `HTTP ${viaReader.status} ${viaReader.url || target} (read via text reader — direct read failed: ${err?.message || err}) · Fetched: ${new Date().toISOString()} · source: ${viaReader.url || target}\n${viaReader.text.trim()}`,
          limit,
        );
      }
    }
    return `Could not read ${String(url ?? '').trim()}: ${err?.message || err}. The text reader could not get it either. Check the URL, retry once, or use web_search to find the right page.`;
  }
  if (!page.ok) {
    return page.reason.startsWith('Only')
      ? page.reason
      : `fetch_url needs ${page.reason}.`;
  }
  if (page.rateLimited) return page.text;
  const body = String(page.text ?? '').trim();
  // A wall or an empty app shell is not content: saying so is better than
  // handing the model "Just a moment…" to quote as the page.
  if (!body || page.unreadable) {
    if (page.local) {
      return `HTTP ${page.status} ${page.url}\n(local server answered with an empty body)`;
    }
    return (
      `HTTP ${page.status} ${page.url} returned no readable text: the page is a bot check or ` +
      'a JavaScript app, and the text reader could not get it either. Try web_search for a ' +
      'copy of the content, or the browser tool (which needs Chromium: pkg install -y chromium).'
    );
  }
  const via = page.via === 'reader' ? ' (read via text reader — the page needs JavaScript)' : '';
  return clipText(`HTTP ${page.status} ${page.url}${via} · Fetched: ${new Date().toISOString()} · source: ${page.url}\n${body}`, limit);
}

/**
 * Keyless web search with fallbacks. One provider used to be the
 * whole story: DuckDuckGo answering a verification page or a 429
 * killed research outright (Dec 11 stress pass: 17 search/fetch
 * failures, research task dead). Now the backends are tried in
 * order, sequentially, stopping at the first that returns parsed
 * results: DuckDuckGo HTML, Bing, DuckDuckGo Lite, Bing RSS,
 * topical site-search APIs, then the text reader. Each
 * is a plain keyless GET; a verification wall parks that route for
 * the session and the walk continues, and if every route is down
 * the result is one plain "search unavailable" line the task works
 * around, never a bare wall or a retry loop. Sequential on purpose: this
 * is resilience against one provider being down, not parallel
 * load or limit dodging.
 *
 * Result links are unwrapped before they are shown (DuckDuckGo
 * `/l/?uddg=`, Bing `/ck/a?u=`) — a model that copies a redirect
 * wrapper into fetch_url would otherwise read the wrapper page,
 * not the result.
 */

function unwrapDdgHref(href) {
  try {
    const u = new URL(href, 'https://duckduckgo.com');
    return u.searchParams.get('uddg') || u.href;
  } catch {
    return href;
  }
}

function unwrapBingHref(href) {
  try {
    const u = new URL(href, 'https://www.bing.com');
    const encoded = u.searchParams.get('u');
    if (encoded && encoded.length > 2) {
      // Bing wraps the target as base64url behind an "a1" prefix.
      const decoded = Buffer.from(encoded.slice(2), 'base64url').toString('utf8');
      if (/^https?:\/\//.test(decoded)) return decoded;
    }
    return u.href;
  } catch {
    return href;
  }
}

function parseDdgHtml(html, limit) {
  const results = [];
  const re = /<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>([\s\S]*?)(?=<a[^>]+class="result__a"|$)/g;
  let m;
  while ((m = re.exec(html)) && results.length < limit) {
    const snippetMatch = /class="result__snippet"[^>]*>([\s\S]*?)<\/a>/.exec(m[3]);
    results.push({
      title: htmlToText(m[2]),
      href: unwrapDdgHref(m[1]),
      snippet: snippetMatch ? htmlToText(snippetMatch[1]) : '',
    });
  }
  return results;
}

function parseDdgLite(html, limit) {
  const results = [];
  const re = /<a[^>]+class=['"]result-link['"][^>]+href=['"]([^'"]+)['"][^>]*>([\s\S]*?)<\/a>([\s\S]*?)(?=<a[^>]+class=['"]result-link['"]|$)/g;
  let m;
  while ((m = re.exec(html)) && results.length < limit) {
    const snippetMatch = /class=['"]result-snippet['"][^>]*>([\s\S]*?)<\/(?:td|div)>/i.exec(m[3]);
    results.push({
      title: htmlToText(m[2]),
      href: unwrapDdgHref(m[1]),
      snippet: snippetMatch ? htmlToText(snippetMatch[1]) : '',
    });
  }
  return results;
}

function parseBing(html, limit) {
  const results = [];
  // Current shape: <div class="b_algoheader"><a href="URL"><h2>title</h2></a></div>
  // Older shape: <li class="b_algo"><h2><a href="URL">title</a></h2>
  const re = /<a[^>]+href="([^"]+)"[^>]*>\s*<h2>([\s\S]*?)<\/h2>|<h2>\s*<a[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>\s*<\/h2>/g;
  let m;
  while ((m = re.exec(html)) && results.length < limit) {
    const href = unwrapBingHref(m[1] || m[3]);
    if (!/^https?:\/\//.test(href) || /bing\.com\/(?:search|ck)\b/.test(href)) continue;
    const tail = html.slice(re.lastIndex, re.lastIndex + 1200);
    const snippetMatch = /<div class="b_caption">\s*<p[^>]*>([\s\S]*?)<\/p>/i.exec(tail)
      || /<p class="b_lineclamp\d"[^>]*>([\s\S]*?)<\/p>/i.exec(tail);
    results.push({
      title: htmlToText(m[2] || m[4]),
      href,
      snippet: snippetMatch ? htmlToText(snippetMatch[1]) : '',
    });
  }
  return results;
}

/* ---------- search backends, parking, unavailable state ---------- */

/**
 * Session parking for blocked routes. A verification/captcha wall is
 * not a transient error: retrying the same route next query (or the
 * same provider's other endpoint) burns a step and re-hits the wall,
 * which is how a research task died at step 2 (live 2026-12-17:
 * "web_search failed on every backend (DuckDuckGo: verification
 * page…)"). Blocked families park for the session, 429/403 park
 * just that backend briefly, and the walk moves to the next route.
 * Parking is keyed by the transport function: a verdict belongs to
 * that egress (proxy/Tor/direct), and a different transport is a
 * different route. Identity headers are never re-rolled to get
 * around a park — the proxy layer holds one steady session identity
 * (lib/untrackable.mjs) and a parked route stays parked.
 */
const parkStates = new WeakMap();
const allParkStates = new Set();
function parkStateFor(fetchFn) {
  let state = parkStates.get(fetchFn);
  if (!state) {
    state = { parked: new Map(), unavailableQueries: new Map() };
    parkStates.set(fetchFn, state);
    allParkStates.add(state);
  }
  return state;
}

/** Test hook / fresh session: forget parks, cached gaps and status. */
export function resetSearchState() {
  hostRateLimiter.clear();
  for (const state of allParkStates) {
    state.parked.clear();
    state.unavailableQueries.clear();
  }
  lastSearchStatus = null;
  searchEventLog.length = 0;
}

let lastSearchStatus = null;
const searchEventLog = [];

/**
 * What the last search did, for the full task report: query, whether
 * it answered, which backend answered or every backend tried with
 * its failure, and which routes are parked. Null before any search.
 */
export function searchStatus() {
  return lastSearchStatus ? { ...lastSearchStatus, tried: [...lastSearchStatus.tried] } : null;
}

/** Recent search events ({type, query, backend?}) for narration. */
export function searchEvents() {
  return [...searchEventLog];
}

function recordSearchEvent(event, onEvent) {
  searchEventLog.push(event);
  if (searchEventLog.length > 50) searchEventLog.splice(0, searchEventLog.length - 50);
  try { onEvent?.(event); } catch { /* narration must never break search */ }
}

function parseBingRss(xml, limit) {
  const results = [];
  const re = /<item>([\s\S]*?)<\/item>/g;
  let m;
  const field = (body, tag) => {
    const hit = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(body);
    return hit ? htmlToText(hit[1].replace(/<!\[CDATA\[|\]\]>/g, '')) : '';
  };
  while ((m = re.exec(xml)) && results.length < limit) {
    const href = field(m[1], 'link');
    if (!/^https?:\/\//.test(href)) continue;
    results.push({ title: field(m[1], 'title'), href, snippet: field(m[1], 'description') });
  }
  return results;
}

/**
 * Results from the text reader's markdown rendering of a Bing
 * search page: [title](bing /ck/a wrapper) links, unwrapped and
 * deduped, navigation chrome dropped. Verified live 2026-12-17
 * (reader returned the full result list as markdown links).
 */
function parseReaderSearch(markdown, limit) {
  const results = [];
  const seen = new Set();
  const re = /\[([^\]]{3,160})\]\((https?:\/\/[^)\s]+)\)/g;
  let m;
  while ((m = re.exec(markdown)) && results.length < limit) {
    const title = m[1].replace(/\*\*/g, '').trim();
    if (/^(read more|skip to content|accessibility feedback|ai mode|all|web mode|images|videos|shopping|flights|rewards)$/i.test(title)) continue;
    const href = unwrapBingHref(m[2]);
    let host = '';
    try { host = new URL(href).hostname; } catch { continue; }
    if (!/^https?:\/\//.test(href) || host === 'bing.com' || host.endsWith('.bing.com')) continue;
    if (seen.has(href)) continue;
    seen.add(href);
    const tail = markdown.slice(re.lastIndex, re.lastIndex + 400)
      .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
      .replace(/\[[^\]]*\]\([^)]*\)/g, ' ')
      .replace(/[#>*`]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    results.push({ title, href, snippet: tail.length >= 30 ? tail.slice(0, 200) : '' });
  }
  return results;
}

function parseMdnSearch(text, limit) {
  let data;
  try { data = JSON.parse(text); } catch { return []; }
  return (data.documents || []).slice(0, limit).map((d) => ({
    title: htmlToText(d.title || ''),
    href: d.mdn_url ? `https://developer.mozilla.org${d.mdn_url}` : '',
    snippet: htmlToText(d.summary || ''),
  }));
}

function parseStackExchange(text, limit) {
  let data;
  try { data = JSON.parse(text); } catch { return []; }
  return (data.items || []).slice(0, limit).map((item) => ({
    title: htmlToText(item.title || ''),
    href: item.link || '',
    snippet: `Stack Overflow question${item.is_answered ? ', answered' : ''}${Array.isArray(item.tags) && item.tags.length ? ` (${item.tags.join(', ')})` : ''}.`,
  }));
}

/**
 * Topical site-search APIs are only walked when the query is about
 * their subject, and their results must mention a significant query
 * term: MDN answering a CoinGecko query with generic Fetch docs
 * would be a wrong result wearing a result's clothes.
 */
const GENERIC_QUERY_TERMS = new Set(['api', 'docs', 'doc', 'documentation', 'how', 'to', 'the', 'a', 'an', 'for', 'in', 'of', 'on', 'with', 'using', 'use', 'example', 'examples', 'tutorial', 'guide', 'reference', 'error', 'fix']);
function significantTerms(query) {
  return [...new Set(String(query).toLowerCase().split(/[^a-z0-9+#.]+/)
    .filter((t) => t.length >= 3 && !GENERIC_QUERY_TERMS.has(t)))];
}
function relevantResults(results, query) {
  const terms = significantTerms(query);
  if (!terms.length) return results;
  return results.filter((r) => {
    const hay = `${r.title} ${r.href} ${r.snippet}`.toLowerCase();
    return terms.some((t) => hay.includes(t));
  });
}

const WEB_TECH_RE = /\b(?:javascript|typescript|node\.?js|css|html|dom|fetch|promise|async|browser|web api|mdn|react|vue|angular|npm)\b/i;
const PROGRAMMING_RE = /\b(?:api|sdk|docs?|documentation|error|exception|stack ?overflow|code|coding|programming|library|function|python|java|rust|golang|php|ruby|sql|git|docker|kubernetes|linux|bash|regex|json|http)\b/i;

/**
 * Backend order: general keyless search first (DuckDuckGo HTML,
 * Bing, DuckDuckGo Lite, Bing RSS), then topical site-search APIs
 * when the query fits (MDN, Stack Exchange — both verified live
 * 2026-12-17, keyless by design), then the text-reader route over
 * a Bing search page. Brave/Ecosia/Mojeek/Yahoo/Qwant/Marginalia
 * were probed the same day and answered captcha/403/JS-shell/no
 * results from this egress, so they are not added as dead weight;
 * a route that only answers a wall is not a fallback.
 */
const SEARCH_BACKENDS = [
  {
    name: 'DuckDuckGo',
    family: 'duckduckgo',
    url: (q) => `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`,
    parse: parseDdgHtml,
  },
  {
    name: 'Bing',
    family: 'bing',
    url: (q) => `https://www.bing.com/search?q=${encodeURIComponent(q)}`,
    parse: parseBing,
  },
  {
    name: 'DuckDuckGo Lite',
    family: 'duckduckgo',
    url: (q) => `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(q)}`,
    parse: parseDdgLite,
  },
  {
    name: 'Bing RSS',
    family: 'bing',
    url: (q) => `https://www.bing.com/search?q=${encodeURIComponent(q)}&format=rss`,
    parse: parseBingRss,
  },
  {
    name: 'MDN',
    family: 'mdn',
    topical: (q) => WEB_TECH_RE.test(q),
    url: (q) => `https://developer.mozilla.org/api/v1/search?q=${encodeURIComponent(q)}`,
    parse: parseMdnSearch,
  },
  {
    name: 'Stack Exchange',
    family: 'stackexchange',
    topical: (q) => PROGRAMMING_RE.test(q),
    url: (q) => `https://api.stackexchange.com/2.3/search/advanced?order=desc&sort=relevance&q=${encodeURIComponent(q)}&site=stackoverflow&pagesize=8`,
    parse: parseStackExchange,
  },
  {
    name: 'text reader',
    family: 'reader',
    // The reader is a third party that would see the query: never
    // hand it a search in untrackable mode (same rule as fetch_url).
    skipWhenUntrackable: true,
    timeoutMs: READER_TIMEOUT_MS,
    url: (q) => readerUrl(`https://www.bing.com/search?q=${encodeURIComponent(q)}`),
    parse: parseReaderSearch,
  },
];

/** Phrases a verification/bot wall uses instead of results. */
const SEARCH_CHALLENGE_RE =
  /anomaly-modal|verify (?:that )?you are (?:a )?human|bots use duckduckgo|complete the following challenge|captcha|confirm you(?:'re| are) not a robot|unusual traffic|just a moment|checking your browser|please solve|access denied|are you a robot/i;

/** One backend attempt: { results } or { failure, blocked?, parkKey?, parkMs? }. */
async function searchBackend(backend, q, { limit, fetchImpl, timeoutMs }) {
  let response;
  let text;
  try {
    ({ response, text } = await getText(backend.url(q), {}, fetchImpl, timeoutMs));
  } catch (err) {
    const message = String(err?.message || err);
    // Fail-closed proxy/Tor: every route shares this transport, so
    // walking the rest would repeat the same refusal and never go
    // direct. Stop the walk here.
    if (/proxy required|no direct call|untrackable/i.test(message)) {
      return { failure: `${backend.name}: ${message}`, transportDown: true };
    }
    return { failure: `${backend.name}: ${message}` };
  }
  const status = Number(response.status);
  // Parse before judging the page: a real result list about
  // "captcha" contains the word captcha. A wall parses to nothing.
  let parsed = [];
  if (status !== 202) {
    try { parsed = backend.parse(text, limit).filter((r) => r.title && r.href); } catch { parsed = []; }
  }
  const results = backend.topical ? relevantResults(parsed, q) : parsed;
  // A JSON backoff field (Stack Exchange) binds even on a successful
  // answer: results now, no further calls to that backend until it
  // expires. The walk applies the park before returning the results.
  const backoffMs = jsonBackoffMs(text);
  if (results.length && response.ok !== false) {
    return backoffMs > 0
      ? { results, parkKey: `backend:${backend.name}`, parkMs: Math.min(backoffMs, RATE_PARK_MAX_MS) }
      : { results };
  }
  if (status === 202 || SEARCH_CHALLENGE_RE.test(text)) {
    return {
      failure: `${backend.name}: verification page (HTTP ${status || 200})`,
      blocked: 'verification',
      parkKey: `family:${backend.family}`,
      parkMs: Infinity,
    };
  }
  // Stack Exchange throttles with 400 "too many requests from this
  // IP" (live 2026-12-17): same park as a 429, not a bad query.
  // Retry-After / JSON backoff is a floor: a backend that asked for
  // an hour is not re-hit after the old fixed 10 minutes.
  const hintedMs = Math.max(retryAfterHeaderMs(response.headers), backoffMs);
  if (status === 429 || (status === 400 && /too many requests|throttl/i.test(text))) {
    return { failure: `${backend.name}: HTTP ${status} (rate limited)`, blocked: 'rate-limited', parkKey: `backend:${backend.name}`, parkMs: Math.min(Math.max(10 * 60_000, hintedMs), RATE_PARK_MAX_MS) };
  }
  if (status === 403) {
    return { failure: `${backend.name}: HTTP 403`, blocked: 'forbidden', parkKey: `backend:${backend.name}`, parkMs: Math.min(Math.max(30 * 60_000, hintedMs), RATE_PARK_MAX_MS) };
  }
  if (response.ok === false) return { failure: `${backend.name}: HTTP ${status}` };
  return { failure: `${backend.name}: no results parsed` };
}

/** Proxy/Tor hops are slower: a 10s cap walls off healthy routes. */
function defaultBackendTimeoutMs(transport) {
  if (isUntrackable()) return 20_000;
  if (transport === proxyFetch) {
    try { if (getProxyRuntime()?.effectiveProxy?.()) return 20_000; } catch { /* direct cap */ }
  }
  return 10_000;
}

export async function ddgSearch(query, { limit = 8, fetchImpl, timeoutMs, onEvent, now = Date.now } = {}) {
  const q = String(query ?? '').trim();
  if (!q) return 'web_search needs a non-empty query.';
  const transport = fetchImpl || proxyFetch;
  const state = parkStateFor(transport);
  const cacheKey = q.toLowerCase().replace(/\s+/g, ' ');
  const cached = state.unavailableQueries.get(cacheKey);
  if (cached && now() - cached.at < 10 * 60_000) {
    // Still this search's verdict: refresh status/event so the flow
    // and summary record this query's gap, not an intervening one.
    lastSearchStatus = { query: q, ok: false, backend: null, tried: [...cached.tried], failures: [...cached.failures], at: now() };
    recordSearchEvent({ type: 'search-unavailable', query: q, tried: [...cached.tried], cached: true }, onEvent);
    return cached.line;
  }
  recordSearchEvent({ type: 'searching', query: q }, onEvent);
  const failures = [];
  const tried = [];
  for (const backend of SEARCH_BACKENDS) {
    if (backend.topical && !backend.topical(q)) continue;
    if (backend.skipWhenUntrackable && isUntrackable()) {
      failures.push(`${backend.name}: skipped in untrackable mode`);
      continue;
    }
    const parkedUntil = Math.max(
      state.parked.get(`family:${backend.family}`) ?? 0,
      state.parked.get(`backend:${backend.name}`) ?? 0,
    );
    if (parkedUntil > now()) {
      failures.push(`${backend.name}: parked (blocked earlier this session)`);
      continue;
    }
    tried.push(backend.name);
    const attempt = await searchBackend(backend, q, {
      limit,
      fetchImpl: transport,
      timeoutMs: timeoutMs ?? backend.timeoutMs ?? defaultBackendTimeoutMs(transport),
    });
    if (attempt.results) {
      if (attempt.parkKey && attempt.parkMs > 0) {
        state.parked.set(attempt.parkKey, now() + attempt.parkMs);
      }
      lastSearchStatus = { query: q, ok: true, backend: backend.name, tried, failures: [...failures], at: now() };
      recordSearchEvent({ type: 'search-answered', query: q, backend: backend.name }, onEvent);
      const ranked = rankSearchResults(attempt.results, q);
      const lines = ranked.map(
        (r, i) => `${i + 1}. [${r.sourceClass}] ${r.title}\n   ${r.href}${r.snippet ? `\n   snippet (lead only, not a fact): ${r.snippet}` : ''}`,
      );
      return clipText([
        'Search results are leads, not facts: snippets are never evidence. Fetch the primary source (official docs, release page, explorer, API) first, cite the fetched URL verbatim, and take every number/date/price only from fetched or live data. Money facts need a second independent fetched source.',
        '',
        ...lines,
      ].join('\n'));
    }
    failures.push(attempt.failure);
    if (attempt.blocked) {
      state.parked.set(attempt.parkKey, attempt.parkMs === Infinity ? Infinity : now() + attempt.parkMs);
      recordSearchEvent({ type: 'route-blocked', query: q, backend: backend.name, reason: attempt.blocked }, onEvent);
    }
    if (attempt.transportDown) break;
  }
  // All routes down is a gap to work around, not a task death: one
  // plain line, no raw failure pile as the headline, no retry loop,
  // and an explicit bar on inventing the sources search could not
  // retrieve. The backends tried are recorded for the full report.
  const line =
    `Search unavailable for "${q}": every route tried was blocked or down (${failures.join('; ')}). ` +
    'No search results were retrieved. Continue the task with what you know, and fetch_url a known ' +
    'official or docs page directly if you can name one. State this search gap plainly in the ' +
    'deliverable and final report, and do not invent sources or citations. Do not retry this ' +
    'search; blocked routes are parked for this session.';
  state.unavailableQueries.set(cacheKey, { at: now(), line, tried: [...tried], failures: [...failures] });
  lastSearchStatus = { query: q, ok: false, backend: null, tried, failures: [...failures], at: now() };
  recordSearchEvent({ type: 'search-unavailable', query: q, tried: [...tried] }, onEvent);
  return line;
}

/**
 * True when a web_search result actually carries results. The
 * finish gates count research evidence from this, not from the
 * call: a failed search that still counted let a guessed
 * integration conclude as researched.
 */
export function isSearchSuccess(result) {
  const text = String(result ?? '');
  return /^1\. \S/m.test(text) && !/^(?:web_search (?:failed|needs)|Search unavailable)/m.test(text);
}

/** True when search genuinely could not retrieve anything. */
export function isSearchUnavailable(result) {
  return /^Search unavailable for /.test(String(result ?? ''));
}
