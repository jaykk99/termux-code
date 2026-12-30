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

import { inflateSync } from 'node:zlib';
import { proxyFetch, getProxyRuntime } from './proxy.mjs';
import { isUntrackable } from './untrackable.mjs';
import { hostRateLimiter, hostKey, retryAfterHeaderMs, jsonBackoffMs, RATE_PARK_MAX_MS } from './rate-limit.mjs';
import { rankSearchResults, normalizeDateValue, extractDateFromText, parseNodeReleaseSchedule, selectCurrentLts } from './evidence.mjs';
import { canonicalizeUrl, finalUrlFromFetchResult, sourceDateFromFetchResult, fetchedAtFromFetchResult } from './citations.mjs';
import { contextWindowFor } from './context.mjs';
import { fetchWithNetGuard, isLocalAddress, normalizeHttpUrl } from './net-guard.mjs';
export { normalizeHttpUrl };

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
 * Web fetch/search budget decided by the route's context budget.
 * Small routes get about 3k chars per page; larger routes get more.
 */
export function webBudgetForRoute({ model = null, route = '', contextWindow = null } = {}) {
  const routeText = String(route || (model ? `${model.id || ''} ${model.provider || ''} ${model.label || ''}` : ''));
  const lower = routeText.toLowerCase();
  let window = Number(contextWindow) || 0;
  if (!window && model) {
    try { window = contextWindowFor(model); } catch { /* fall through to route name */ }
  }
  const small = (window > 0 && window <= 16_384) || /\b(?:[1378]b|small|mini|tiny)\b/.test(lower);
  const big = (window >= 131_072) || /(?:320b|405b|120b|flagship|\bbig\b|\blarge\b)/.test(lower);
  if (small) return { class: 'small', pageChars: 3000, searchMaxChars: 8000, fetchLimit: 3000 };
  if (big) return { class: 'big', pageChars: 12000, searchMaxChars: 36000, fetchLimit: 12000 };
  return { class: 'medium', pageChars: 6000, searchMaxChars: 16000, fetchLimit: 6000 };
}

/**
 * Trim body text to fit a bounded passage. Keeps a one-line summary and a
 * clear trimmed marker; callers keep the URL/date header outside this.
 */
export function trimBodyPassage(body, limit) {
  const s = String(body ?? '').trim();
  const cap = Math.max(80, Number(limit) || 0);
  if (!s) return { text: '', trimmed: false, originalLength: 0, summary: '' };
  if (s.length <= cap) return { text: s, trimmed: false, originalLength: s.length, summary: '' };
  const oneLine = s.replace(/\s+/g, ' ').trim();
  const summary = (/^(.{1,200}?[.!?])(?:\s|$)/.exec(oneLine) || [null, oneLine.slice(0, 180)])[1] || oneLine.slice(0, 180);
  const reserve = 210;
  const bodyRoom = Math.max(0, cap - reserve);
  if (bodyRoom < 40) {
    return {
      text: `[trimmed: page is ${s.length} chars; summary: ${summary}; could not cut safely]`,
      trimmed: true, originalLength: s.length, summary,
    };
  }
  let cut = s.slice(0, bodyRoom);
  const breakAt = Math.max(cut.lastIndexOf('\n\n'), cut.lastIndexOf('. '), cut.lastIndexOf('\n'));
  if (breakAt >= Math.floor(bodyRoom * 0.45)) cut = cut.slice(0, breakAt + (cut[breakAt] === '.' ? 1 : 0));
  cut = cut.trimEnd();
  if (!cut) {
    return {
      text: `[trimmed: page is ${s.length} chars; summary: ${summary}]`,
      trimmed: true, originalLength: s.length, summary,
    };
  }
  const note = `\n[trimmed: showed ${cut.length}/${s.length} chars; summary: ${summary}; truncated, ${s.length - cut.length} more characters]`;
  return { text: `${cut}${note}`, trimmed: true, originalLength: s.length, summary };
}

function fitFetchedPage(header, body, limit = MAX_CHARS) {
  const max = Math.max(200, Number(limit) || MAX_CHARS);
  const s = String(body ?? '').trim();
  if (!s) return `${header}\n`;
  if (header.length + 1 + s.length <= max) return `${header}\n${s}`;
  // Let the trimmed marker ride just past the limit so the header, URL,
  // date and summary are never cut to make room for it.
  const fitted = trimBodyPassage(s, Math.max(120, max - header.length - 1 + 240));
  return `${header}\n${fitted.text}`;
}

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
  /just a moment|checking your browser|verif(?:y|ying) (?:that )?you are (?:a )?human|requiring captcha|cf-browser-verification|cf_chl_|attention required|ddos protection|unusual traffic|enable javascript|javascript (?:is|must be) (?:required|enabled)|requires javascript|you need to enable javascript|access denied/i;

/** A paywall/login wall is not readable article text. */
const PAYWALL_RE =
  /subscribe to (?:continue|read)|sign in to (?:continue|read)|log ?in to (?:continue|read)|create (?:a )?(?:free )?account to (?:continue|read)|already a subscriber|for subscribers only|subscribers? only|paywall|register to (?:continue|read)|start your free trial to (?:continue|read)/i;
export function isPaywallText(text) {
  const t = String(text ?? '');
  return t.length < 14000 && PAYWALL_RE.test(t);
}

/**
 * Source publication/update date from HTML metadata, reader markdown,
 * JSON fields or HTTP headers, as YYYY-MM-DD, or ''. Metadata wins over
 * body dates; the most recent valid date is used.
 */
export function extractSourceDate(raw, headers = null, { now = Date.now } = {}) {
  const body = String(raw ?? '');
  const found = [];
  const add = (value) => {
    const d = normalizeDateValue(value, { now: typeof now === 'function' ? now() : now });
    if (d && !found.includes(d)) found.push(d);
  };
  const headerDate = headers?.get?.('last-modified') || headers?.['last-modified'] || headers?.['Last-Modified'];
  if (headerDate) add(headerDate);
  for (const tag of body.matchAll(/<meta\b[^>]*>/gi)) {
    const attrs = {};
    for (const a of tag[0].matchAll(/([\w:-]+)\s*=\s*["']([^"']*)["']/g)) attrs[a[1].toLowerCase()] = a[2];
    const key = (attrs.property || attrs.name || attrs.itemprop || '').toLowerCase();
    if (/^(?:article:(?:published|modified)_time|og:(?:published|updated)_time|datepublished|datemodified|date|pubdate|publish-date|last-modified|citation_date|citation_publication_date|dc\.date|dcterms\.(?:created|modified)|sailthru\.date)$/.test(key)) {
      add(attrs.content || attrs.value || '');
    }
  }
  for (const m of body.matchAll(/"(?:datePublished|dateModified|uploadDate|dateCreated|publishedAt|updatedAt)"\s*:\s*"([^"]+)"/gi)) add(m[1]);
  for (const m of body.matchAll(/<time\b[^>]*datetime\s*=\s*["']([^"']+)["']/gi)) add(m[1]);
  for (const m of body.matchAll(/^\s*(?:Published|Updated|Modified|Last updated|Published Time|Updated Time)\s*:\s*(.+)$/gim)) {
    const candidate = /\b\d{4}-\d{2}-\d{2}\b/.exec(m[1])?.[0] || m[1].trim().slice(0, 60);
    add(candidate);
  }
  for (const m of body.matchAll(/\b(?:Last updated|Updated|Published|Modified)\b[^.\n]{0,20}?\b(\d{4}-\d{2}-\d{2}|(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2},?\s+\d{4})\b/gi)) {
    add(m[1]);
  }
  return found.sort().pop() || '';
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

/* ---------- bounded, dependency-light PDF text extraction ---------- */

const PDF_MAX_BYTES = 5 * 1024 * 1024;
const PDF_MAX_STREAM_BYTES = 4 * 1024 * 1024;
const PDF_MAX_TEXT = 200_000;
const PDF_MAX_STREAMS = 120;

function stripContentType(headers) {
  const raw = typeof headers?.get === 'function' ? headers.get('content-type') : headers?.['content-type'];
  return String(raw ?? '').split(';')[0].trim().toLowerCase();
}

/** Content types that are binary documents, not UTF-8/HTML text. */
export function isBinaryContentType(contentType) {
  const ct = String(contentType ?? '').split(';')[0].trim().toLowerCase();
  if (!ct) return false;
  if (ct === 'application/pdf' || ct === 'application/x-pdf' || ct.endsWith('+pdf')) return true;
  if (/^(?:image|audio|video|font)\//.test(ct)) return true;
  if (['application/octet-stream', 'application/zip', 'application/x-zip-compressed', 'application/gzip',
    'application/x-gzip', 'application/x-7z-compressed', 'application/x-rar-compressed',
    'application/x-msdownload', 'application/wasm', 'application/x-tar', 'application/msword',
    'application/vnd.ms-excel', 'application/vnd.ms-powerpoint'].includes(ct)) return true;
  return /^application\/vnd\.(?:openxmlformats|ms-)/.test(ct);
}

/** True when the bytes start with a PDF header (allowing a little leading noise). */
export function looksLikePdfBytes(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input ?? []);
  const head = buf.subarray(0, Math.min(buf.length, 1024)).toString('latin1');
  return head.includes('%PDF-');
}

function decodePdfLiteral(raw) {
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch !== '\\') { out += ch; continue; }
    i += 1;
    if (i >= raw.length) break;
    const e = raw[i];
    if (e === 'n') out += '\n';
    else if (e === 'r') out += '\r';
    else if (e === 't') out += '\t';
    else if (e === 'b') out += '\b';
    else if (e === 'f') out += '\f';
    else if (e === '\r') { if (raw[i + 1] === '\n') i += 1; }
    else if (e === '\n') { /* line continuation */ }
    else if (e >= '0' && e <= '7') {
      let oct = e;
      for (let k = 0; k < 2 && i + 1 < raw.length && raw[i + 1] >= '0' && raw[i + 1] <= '7'; k += 1) {
        i += 1;
        oct += raw[i];
      }
      out += String.fromCharCode(parseInt(oct, 8) & 0xff);
    } else out += e;
  }
  return out;
}

function readPdfLiteral(content, start) {
  let i = start + 1;
  let depth = 1;
  let raw = '';
  while (i < content.length && depth > 0) {
    const ch = content[i];
    if (ch === '\\') {
      raw += ch;
      i += 1;
      if (i < content.length) { raw += content[i]; i += 1; }
      continue;
    }
    if (ch === '(') { depth += 1; raw += ch; i += 1; continue; }
    if (ch === ')') {
      depth -= 1;
      if (depth === 0) { i += 1; break; }
      raw += ch;
      i += 1;
      continue;
    }
    raw += ch;
    i += 1;
  }
  return { raw, next: i };
}

function decodePdfHex(hex) {
  let h = String(hex ?? '').replace(/[^0-9a-fA-F]/g, '');
  if (h.length % 2) h += '0';
  let bytes;
  try { bytes = Buffer.from(h, 'hex'); } catch { return ''; }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    let out = '';
    for (let i = 2; i + 1 < bytes.length; i += 2) out += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
    return out;
  }
  return bytes.toString('latin1');
}

function joinPdfTj(items) {
  let out = '';
  let lastWasString = false;
  for (const item of items) {
    if (item.value !== undefined) {
      out += item.value;
      lastWasString = true;
    } else if (item.num !== undefined && lastWasString && item.num < -120 && out && !/\s$/.test(out)) {
      out += ' ';
    }
  }
  return out;
}

/** Pull text operators out of one PDF content stream (Tj, TJ, ' and "). */
function pdfContentStreamText(content) {
  const source = String(content ?? '').slice(0, PDF_MAX_STREAM_BYTES);
  let out = '';
  let pending = [];
  const textOf = (items) => items.filter((p) => p.value !== undefined).map((p) => p.value).join('');
  const flushTj = () => { if (pending.length) { out += textOf(pending); pending = []; } };
  const breakLine = () => { if (out && !/\n$/.test(out)) out += '\n'; };
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (/\s/.test(ch)) { i += 1; continue; }
    if (ch === '%') { const nl = source.indexOf('\n', i); i = nl < 0 ? source.length : nl + 1; continue; }
    if (ch === '(') {
      const lit = readPdfLiteral(source, i);
      pending.push({ value: decodePdfLiteral(lit.raw) });
      i = lit.next;
      continue;
    }
    if (ch === '<') {
      if (source[i + 1] === '<') {
        let depth = 0;
        while (i < source.length) {
          if (source[i] === '<' && source[i + 1] === '<') { depth += 1; i += 2; }
          else if (source[i] === '>' && source[i + 1] === '>') { depth -= 1; i += 2; if (depth <= 0) break; }
          else i += 1;
        }
        continue;
      }
      const end = source.indexOf('>', i + 1);
      if (end < 0) break;
      pending.push({ value: decodePdfHex(source.slice(i + 1, end)) });
      i = end + 1;
      continue;
    }
    if (ch === '[' || ch === ']' || ch === '{' || ch === '}') { i += 1; continue; }
    let j = i;
    while (j < source.length && !/[\s()<>\[\]{}%]/.test(source[j])) j += 1;
    const tok = source.slice(i, j);
    i = j > i ? j : i + 1;
    if (!tok) continue;
    if (tok === 'Tj') flushTj();
    else if (tok === "'" || tok === '"') { breakLine(); flushTj(); }
    else if (tok === 'TJ') { if (pending.length) { out += joinPdfTj(pending); pending = []; } }
    else if (tok === 'Td' || tok === 'TD' || tok === 'Tm' || tok === 'T*' || tok === 'ET') breakLine();
    else if (/^-?\d+(?:\.\d+)?$/.test(tok) && pending.length) pending.push({ num: Number(tok) });
  }
  flushTj();
  return out;
}

function cleanPdfText(text) {
  return String(text ?? '')
    .replace(/\u0000/g, ' ')
    .replace(/[\x01-\x08\x0b\x0c\x0e-\x1f\x7f]/g, ' ')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Extract text from PDF bytes with built-in Node only (no npm dependencies).
 * Supports literal and hex strings, Tj/TJ/'/" operators and FlateDecode
 * streams; bounded by input bytes, stream count and output characters.
 * Image-only, encrypted and unsupported-filter PDFs return a plain reason.
 */
export function extractPdfText(input, { maxChars = PDF_MAX_TEXT, maxBytes = PDF_MAX_BYTES } = {}) {
  let buf = Buffer.isBuffer(input) ? input : Buffer.from(input ?? []);
  const byteCap = Math.max(1024, Number(maxBytes) || PDF_MAX_BYTES);
  if (buf.length > byteCap) buf = buf.subarray(0, byteCap);
  if (!looksLikePdfBytes(buf)) return { ok: false, reason: 'not a PDF (missing %PDF- header)' };
  const raw = buf.toString('latin1');
  if (/\/Encrypt\b/.test(raw)) return { ok: false, reason: 'encrypted PDF; text cannot be extracted without decrypting it' };
  const streams = [];
  let pos = 0;
  let unsupported = false;
  while (streams.length < PDF_MAX_STREAMS) {
    const idx = raw.indexOf('stream', pos);
    if (idx < 0) break;
    if (raw.slice(Math.max(0, idx - 3), idx) === 'end') { pos = idx + 6; continue; }
    let start = idx + 6;
    if (raw[start] === '\r' && raw[start + 1] === '\n') start += 2;
    else if (raw[start] === '\n' || raw[start] === '\r') start += 1;
    else { pos = idx + 6; continue; }
    const end = raw.indexOf('endstream', start);
    if (end < 0) break;
    const objAt = raw.lastIndexOf('obj', idx);
    const dict = raw.slice(Math.max(0, objAt >= 0 ? objAt : idx - 1500), idx);
    let data = buf.subarray(start, end);
    if (data.length && data[data.length - 1] === 10) data = data.subarray(0, data.length - 1);
    if (data.length && data[data.length - 1] === 13) data = data.subarray(0, data.length - 1);
    if (/\/FlateDecode\b|\/Fl\b/.test(dict)) {
      try {
        const inflated = inflateSync(data, { maxOutputLength: PDF_MAX_STREAM_BYTES });
        streams.push(inflated.toString('latin1'));
      } catch { /* unsupported or corrupt stream: skip it */ }
    } else if (/\/Filter\b/.test(dict)) {
      unsupported = true;
    } else {
      streams.push(data.toString('latin1'));
    }
    pos = end + 9;
  }
  let text = cleanPdfText(streams.map(pdfContentStreamText).filter(Boolean).join('\n'));
  if (!text) {
    return { ok: false, reason: unsupported
      ? 'PDF uses a scanning or unsupported encoding; no extractable text was found'
      : 'PDF has no extractable text (image-only, empty or unsupported encoding)' };
  }
  const cap = Math.max(80, Number(maxChars) || PDF_MAX_TEXT);
  const truncated = text.length > cap;
  if (truncated) text = `${text.slice(0, cap)}\n[PDF text capped at ${cap} chars]`;
  return { ok: true, text, truncated };
}

async function getText(url, headers = {}, fetchFn = proxyFetch, timeoutMs = TIMEOUT_MS) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const { response, finalUrl } = await fetchWithNetGuard(url, {
      headers: { ...BROWSER_HEADERS, ...headers },
      signal: ctl.signal,
    }, { fetchImpl: fetchFn });
    // A server can send headers and then stall. Keep the deadline in force
    // until the response body has arrived, not just until fetch() resolves.
    // Stream with a hard cap: response.text() on a huge/chunked body
    // used to OOM the phone session before the 8k clip ever ran.
    const contentType = stripContentType(response.headers);
    if (isBinaryContentType(contentType)) {
      // PDFs and other binary documents must be read as bytes, not decoded as
      // UTF-8 text: decoding first corrupted compressed PDF streams.
      const CAP_BYTES = 8 * 1024 * 1024;
      let bytes = Buffer.alloc(0);
      if (response.body?.getReader) {
        const reader = response.body.getReader();
        const chunks = [];
        let total = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          const chunk = Buffer.from(value);
          chunks.push(chunk);
          total += chunk.length;
          if (total >= CAP_BYTES) { await reader.cancel().catch(() => {}); break; }
        }
        bytes = Buffer.concat(chunks, total).subarray(0, CAP_BYTES);
      } else if (typeof response.arrayBuffer === 'function') {
        bytes = Buffer.from(await response.arrayBuffer()).subarray(0, CAP_BYTES);
      } else if (typeof response.text === 'function') {
        bytes = Buffer.from(String(await response.text()), 'latin1').subarray(0, CAP_BYTES);
      }
      return { response, finalUrl, text: '', bytes, contentType };
    }
    const CAP = 2 * 1024 * 1024;
    if (!response.body?.getReader) return { response, finalUrl, text: (await response.text()).slice(0, CAP), contentType };
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let text = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
      if (text.length > CAP) { await reader.cancel().catch(() => {}); text = text.slice(0, CAP); break; }
    }
    return { response, finalUrl, text, contentType };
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

/** One reader attempt: { page } or { failure }. */
async function readViaReaderDetailed(url, { fetchImpl, timeoutMs = READER_TIMEOUT_MS } = {}) {
  // The reader is a shared keyless service with its own limits: a 429
  // from it parks the reader host, and a parked reader is not re-hit
  // on every fetch while the park runs.
  const readerKey = hostKey(readerUrl(url));
  if (readerKey && hostRateLimiter.remainingMs(readerKey) > 0) {
    return { page: null, failure: 'text reader: parked (rate limited earlier)' };
  }
  let result;
  try {
    result = await getText(readerUrl(url), { Accept: 'text/plain' }, fetchImpl || proxyFetch, timeoutMs);
  } catch (err) {
    return { page: null, failure: `text reader: ${err?.message || err}` };
  }
  const { response: res } = result;
  if (Number(res?.status) === 429 && readerKey) {
    hostRateLimiter.noteLimited(readerKey, { headers: res.headers, bodyText: result.text });
  }
  if (res?.ok === false) return { page: null, failure: `text reader: HTTP ${res.status}` };
  // The reader reports the final URL it landed on; keep it as the
  // fetched evidence instead of the requested pre-redirect URL.
  const sourceUrl = /^URL Source:\s*(\S+)\s*$/m.exec(String(result.text ?? ''))?.[1] || null;
  const rawReaderText = String(result.text ?? '');
  let text = rawReaderText
    .replace(/^Title:.*\n+/m, '')
    .replace(/^URL Source:.*\n+/m, '')
    .replace(/^Markdown Content:\s*\n?/m, '')
    .trim();
  if (text.length < 20) return { page: null, failure: 'text reader: no readable text' };
  return {
    page: { status: res.status ?? 200, text, url: sourceUrl, raw: rawReaderText },
    failure: null,
  };
}

async function readViaReader(url, opts = {}) {
  const r = await readViaReaderDetailed(url, opts);
  return r.page;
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
  return h === 'localhost' || h.endsWith('.local') || isLocalAddress(h);
}

export async function readPageText(url, { fetchImpl, extract, timeoutMs = TIMEOUT_MS, readerTimeoutMs = null, tryReader = true } = {}) {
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

  const { response: res, text: raw, bytes, contentType: responseType, finalUrl: guardedUrl } = await getText(u.href, {}, fetchImpl || proxyFetch, timeoutMs);
  const contentType = String(responseType || stripContentType(res.headers) || '');
  const finalUrl = guardedUrl || res.url || u.href;
  const status = res.status ?? 200;
  if (bytes && (contentType.includes('pdf') || looksLikePdfBytes(bytes))) {
    const parsed = extractPdfText(bytes);
    if (!parsed.ok) {
      return { ok: true, status, url: finalUrl, text: '', via: 'direct', pdf: true, sourceDate: null,
        documentError: parsed.reason, local: isLocalHost(u.hostname) || undefined };
    }
    return { ok: true, status, url: finalUrl, text: parsed.text, via: 'direct', pdf: true,
      sourceDate: extractSourceDate(parsed.text, res.headers), local: isLocalHost(u.hostname) || undefined };
  }
  if (bytes) {
    return { ok: true, status, url: finalUrl, text: '', via: 'direct', sourceDate: null,
      documentError: `this is a binary document (${contentType || 'unknown content-type'}), not readable text`,
      local: isLocalHost(u.hostname) || undefined };
  }
  const isHtml = contentType.includes('html');
  let text = isHtml ? (extract || htmlToText)(raw) : raw;
  if (isHtml && !extract && !isLocalHost(u.hostname)) {
    const links = extractLinks(raw, finalUrl);
    if (links.length) text = `${text}\n\nLinks on this page:\n${links.join('\n')}`;
  }
  const sourceDate = extractSourceDate(isHtml ? raw : text, res.headers);

  // A local server's answer is the answer, even when empty or an error
  // status: the text reader cannot reach this device's localhost, and
  // sending it there turned a real 503/empty health check into a vague
  // "bot check" message (reproduced 2026-12-17).
  if (isLocalHost(u.hostname)) {
    return { ok: true, status, url: finalUrl, text, via: 'direct', local: true, sourceDate,
      paywalled: isPaywallText(text) || status === 402 };
  }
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
  const paywalled = status === 402 || isPaywallText(text);
  if (!paywalled && !needsReader({ status, text })) {
    return { ok: true, status, url: finalUrl, text, via: 'direct', sourceDate };
  }

  // The text reader is a third party that would see the full URL:
  // never hand it a page in untrackable mode.
  const readerOpts = { fetchImpl, timeoutMs: readerTimeoutMs ?? (timeoutMs === TIMEOUT_MS ? READER_TIMEOUT_MS : timeoutMs) };
  const readerResult = tryReader && !isUntrackable()
    ? await readViaReaderDetailed(u.href, readerOpts)
    : { page: null, failure: isUntrackable() ? 'text reader skipped in untrackable mode' : 'text reader disabled' };
  const viaReader = readerResult.page;
  const readerChallenge = Boolean(viaReader && viaReader.text.length < 4000 && CHALLENGE_RE.test(viaReader.text));
  if (viaReader && !readerChallenge && !(paywalled && isPaywallText(viaReader.text))) {
    return {
      ok: true, status: viaReader.status, url: viaReader.url || finalUrl, text: viaReader.text,
      via: 'reader', sourceDate: extractSourceDate(viaReader.raw || viaReader.text, res.headers),
      readerFailure: null,
    };
  }
  if (paywalled) {
    return { ok: true, status, url: finalUrl, text, via: 'direct', sourceDate, paywalled: true,
      readerFailure: readerResult.failure || (viaReader ? 'text reader also returned a paywall' : null) };
  }
  return { ok: true, status, url: finalUrl, text, via: 'direct', unreadable: true, sourceDate,
    readerFailure: readerResult.failure || (readerChallenge ? 'text reader returned a bot check' : null) };
}

/**
 * Read one http(s) page and return its text. A page that is not HTML comes
 * back as-is (JSON, plain text, a .txt/.md file). PDF responses are read as
 * bytes and their text operators extracted with built-in Node only; other
 * binary documents return a plain "could not be read" message. A page that
 * is only a JavaScript shell or a bot check is re-read through the keyless
 * reader; when that also fails, the reply says what happened instead of
 * coming back empty.
 */
export async function fetchUrlText(url, { limit = MAX_CHARS, fetchImpl, timeoutMs, readerTimeoutMs } = {}) {
  let page;
  const readOpts = {
    fetchImpl,
    ...(timeoutMs ? { timeoutMs } : {}),
    ...(readerTimeoutMs ? { readerTimeoutMs } : {}),
  };
  try {
    page = await readPageText(url, readOpts);
  } catch (err) {
    // SSRF refusal: one plain line, never a reader detour around the block.
    if (err?.ssrfBlocked) return err.message;
    // A direct network failure (reset, timeout, DNS) used to end the
    // read here, while a 403/429 got the reader fallback. Same wall,
    // same fallback: one blocked route must not kill research.
    const target = normalizeHttpUrl(url);
    let local = false;
    try { local = isLocalHost(new URL(target).hostname); } catch {}
    if (local) {
      return `Could not read ${target}: ${err?.message || err}. That is a local address: check the server is running and listening on that port (process logs, or curl -sf ${target} in bash), then retry.`;
    }
    const trail = [`direct read: ${err?.message || err}`];
    if (/^https?:\/\//.test(target) && !isUntrackable()) {
      const readerResult = await readViaReaderDetailed(target, {
        fetchImpl,
        ...(timeoutMs ? { timeoutMs: readerTimeoutMs ?? timeoutMs } : {}),
      }).catch((e) => ({ page: null, failure: `text reader: ${e?.message || e}` }));
      const viaReader = readerResult.page;
      if (viaReader) {
        const body = viaReader.text.trim();
        if (isPaywallText(body)) {
          return `Could not read ${target}: direct read failed (${err?.message || err}); ${readerResult.failure || 'text reader returned a paywall'} — the page is behind a paywall/login wall. No article text was retrieved. Try web_search for another source, or fetch a different open page.`;
        }
        const srcDate = extractSourceDate(viaReader.raw || body);
        const dateLine = srcDate ? `Source date: ${srcDate}` : `Source date: not stated (fetched: ${new Date().toISOString().slice(0, 10)})`;
        const header = `HTTP ${viaReader.status} ${viaReader.url || target} (read via text reader — direct read failed: ${err?.message || err}) · Fetched: ${new Date().toISOString()} · source: ${viaReader.url || target} · ${dateLine}`;
        return fitFetchedPage(header, body, limit);
      }
      trail.push(readerResult.failure || 'text reader: no readable text');
    } else if (isUntrackable()) {
      trail.push('text reader skipped in untrackable mode');
    }
    return `Could not read ${String(url ?? '').trim()}: ${err?.message || err}. Tried: ${trail.join(' -> ')}. Check the URL, retry once, or use web_search to find the right page.`;
  }
  if (!page.ok) {
    return page.reason.startsWith('Only')
      ? page.reason
      : `fetch_url needs ${page.reason}.`;
  }
  if (page.rateLimited) return page.text;
  if (page.documentError) {
    return `HTTP ${page.status} ${page.url} document could not be read: ${page.documentError}. fetch_url reads HTML, text, JSON and PDF text only; this document cannot be read as text. Try web_search for another source or download the file with bash.`;
  }
  const body = String(page.text ?? '').trim();
  const via = page.via === 'reader' ? ' (read via text reader — the page needs JavaScript)' : '';
  // A wall, paywall or an empty app shell is not content: saying so is
  // better than handing the model wall text to quote as the page.
  if (page.paywalled) {
    const why = page.readerFailure ? `; tried: direct read -> ${page.readerFailure}` : '';
    return `HTTP ${page.status} ${page.url}${via} returned a paywall or login wall: no full article text was retrieved${why}. Try web_search for another open copy of this fact, or fetch a different source. Do not cite this page as support.`;
  }
  if (!body || page.unreadable) {
    if (page.local) {
      return `HTTP ${page.status} ${page.url}\n(local server answered with an empty body)`;
    }
    const why = page.readerFailure ? ` Tried: direct read -> ${page.readerFailure}.` : '';
    return (
      `HTTP ${page.status} ${page.url} returned no readable text: the page is a bot check or ` +
      `a JavaScript app, and the text reader could not get it either.${why} Try web_search for a ` +
      'copy of the content, or the browser tool (which needs Chromium: pkg install -y chromium).'
    );
  }
  const srcDate = page.sourceDate || extractSourceDate(body);
  const dateLine = srcDate ? `Source date: ${srcDate}` : `Source date: not stated (fetched: ${new Date().toISOString().slice(0, 10)})`;
  const viaRoute = page.via === 'reader' ? via : '';
  const pdfNote = page.pdf ? ' (PDF text extracted)' : '';
  const header = `HTTP ${page.status} ${page.url}${pdfNote}${viaRoute} · Fetched: ${new Date().toISOString()} · source: ${page.url} · ${dateLine}`;
  return fitFetchedPage(header, body, limit);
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
  if (!lastSearchStatus) return null;
  return {
    ...lastSearchStatus,
    tried: [...(lastSearchStatus.tried ?? [])],
    failures: [...(lastSearchStatus.failures ?? [])],
    variants: [...(lastSearchStatus.variants ?? [])],
    trail: [...(lastSearchStatus.trail ?? [])],
    fetched: [...(lastSearchStatus.fetched ?? [])],
  };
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
    results.push({
      title: field(m[1], 'title'), href, snippet: field(m[1], 'description'),
      date: field(m[1], 'pubDate') || field(m[1], 'dc:date'),
    });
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
    date: item.last_activity_date ? new Date(item.last_activity_date * 1000).toISOString().slice(0, 10) : '',
  }));
}

/** npm registry search: exact latest version for JS packages, keyless. */
function parseNpmSearch(text, limit) {
  let data;
  try { data = JSON.parse(text); } catch { return []; }
  return (data.objects || []).slice(0, limit).map((o) => {
    const p = o.package || {};
    if (!p.name) return null;
    return {
      title: `npm package ${p.name} ${p.version || ''}`.trim(),
      // The registry's latest manifest is plain JSON, readable without
      // JavaScript or a browser; the human package page is often a JS shell.
      href: `https://registry.npmjs.org/${encodeURIComponent(p.name)}/latest`,
      snippet: `${p.description || 'npm package'} — registry version ${p.version || 'unknown'}${o.updated ? `, updated ${String(o.updated).slice(0, 10)}` : ''}`,
      date: String(o.updated || p.date || '').slice(0, 10),
    };
  }).filter(Boolean);
}

/** Official git-scm.com homepage: "Latest source release" version + date. */
function parseGitLatestPage(html) {
  const text = htmlToText(html).replace(/\s+/g, ' ');
  const m = /Latest source release\s+(\d+\.\d+(?:\.\d+)?)/i.exec(text);
  if (!m) return [];
  const version = m[1];
  const date = /(\d{4}-\d{2}-\d{2})/.exec(text.slice(m.index, m.index + 320))?.[1] || '';
  return [{
    title: `Git latest source release ${version} — git-scm.com`,
    href: 'https://git-scm.com/',
    snippet: `Official git-scm.com homepage states: Latest source release ${version}${date ? ` (${date})` : ''}.`,
    date, direct: true,
  }];
}

/** Latest manifest for a named npm package (registry JSON, keyless). */
function parseNpmLatest(text) {
  let data;
  try { data = JSON.parse(text); } catch { return []; }
  if (!data?.name || !data?.version) return [];
  return [{
    title: `npm package ${data.name} latest version ${data.version}`,
    href: `https://registry.npmjs.org/${encodeURIComponent(data.name)}/latest`,
    snippet: `${data.description || 'npm package'} — registry latest version ${data.version}.`,
    direct: true,
  }];
}

/** Package named by a "latest version of X" query, when npm is meant. */
function npmLatestPackage(q) {
  const explicit = /\bnpm\s+package\s+([@a-z0-9][\w./-]*)/i.exec(q);
  if (explicit) return explicit[1];
  const of = /\b(?:latest|current|newest|stable|released)\s+(?:version|release)\s+of\s+(?:the\s+)?([@a-z0-9][\w./-]*)\b/i.exec(q);
  if (of && !/^(?:node|node\.js|javascript|typescript|package|module|library|npmjs)$/i.test(of[1])) return of[1];
  if (/\bnpm\b/i.test(q) && /\b(?:version|release|latest|current|newest)\b/i.test(q)) return 'npm';
  return '';
}

/** Markdown docs index (llms.txt) -> matching docs pages. */
function parseDocsIndex(text, limit, q = '') {
  const queryTerms = [...new Set(String(q ?? '').toLowerCase().split(/[^a-z0-9+#]+/).filter((t) => t.length >= 3))];
  const results = [];
  const seen = new Set();
  for (const m of String(text ?? '').matchAll(/\[([^\]]{3,180})\]\((https?:\/\/[^)\s]+)\)(?:\s*:?\s*([^\n]*))?/g)) {
    let href = m[2];
    try {
      const u = new URL(href);
      u.pathname = u.pathname.replace(/\.md$/i, '');
      u.hash = '';
      href = u.href;
    } catch { continue; }
    if (seen.has(href)) continue;
    seen.add(href);
    const title = htmlToText(m[1]).slice(0, 120);
    const snippet = htmlToText(m[3] || '').slice(0, 220);
    const hay = `${title} ${href} ${snippet}`.toLowerCase();
    let score = 0;
    for (const t of queryTerms) if (hay.includes(t)) score += 1;
    if (score > 0) results.push({ title, href, snippet, _score: score });
  }
  return results.sort((a, b) => b._score - a._score)
    .slice(0, limit).map(({ _score, ...r }) => r);
}

/** Live UTC date/time API for "today's date" style questions. */
function parseTimeApi(text) {
  let data;
  try { data = JSON.parse(text); } catch { return []; }
  const iso = String(data.dateTime || '');
  const date = /^\d{4}-\d{2}-\d{2}/.exec(iso)?.[0] || '';
  if (!date) return [];
  const time = iso.slice(11, 16);
  return [{
    title: `Current date and time in UTC: ${date} ${time}`.trim(),
    href: 'https://timeapi.io/api/Time/current/zone?timeZone=UTC',
    snippet: `UTC date ${date}, time ${time}, timezone ${data.timeZone || 'UTC'}.`,
    date, direct: true,
  }];
}

/** Official Node.js release schedule JSON -> current LTS result. */
function parseNodeScheduleJson(text) {
  const entries = parseNodeReleaseSchedule(text);
  const cur = selectCurrentLts(entries, Date.now());
  if (!cur) return [];
  const snippet = `Official nodejs/Release schedule.json: v${cur.major} is current LTS` +
    `${cur.codename ? ` (codename ${cur.codename})` : ''}; LTS since ${cur.lts}, maintenance ${cur.maintenance || 'n/a'}, end of life ${cur.end}.`;
  return [{
    title: `Node.js release schedule: current LTS v${cur.major}${cur.codename ? ` (${cur.codename})` : ''} — end of life ${cur.end}`,
    href: 'https://raw.githubusercontent.com/nodejs/Release/main/schedule.json',
    snippet,
    direct: true,
  }];
}

/** Direct official RFC page when the query names an RFC number. */
function parseRfcPage(text, limit) {
  const plain = htmlToText(text).replace(/\s+/g, ' ').trim();
  if (plain.length < 80) return [];
  return [{ title: `RFC ${parseRfcPage.number}`, href: `https://www.rfc-editor.org/rfc/rfc${parseRfcPage.number}.html`, snippet: `RFC Editor document: ${plain.slice(0, 180)}`, direct: true }];
}

/**
 * Topical/direct backends are only walked when the query is about their
 * subject, and every backend's parsed results must mention a significant
 * query term: search engines on this egress sometimes return unrelated
 * news or dictionary pages, and those are not results — drop them and
 * keep walking to the next route instead of presenting junk as evidence.
 */
const GENERIC_QUERY_TERMS = new Set([
  'api', 'docs', 'doc', 'documentation', 'how', 'to', 'the', 'a', 'an', 'for', 'in', 'of',
  'on', 'with', 'using', 'use', 'example', 'examples', 'sample', 'samples', 'tutorial',
  'guide', 'reference', 'error', 'fix', 'what', 'which', 'who', 'when', 'where', 'why',
  'is', 'are', 'was', 'were', 'be', 'can', 'could', 'do', 'does', 'did', 'latest',
  'current', 'newest', 'recent', 'stable', 'version', 'versions', 'release', 'releases',
  'released', 'today', 'now', 'date', 'time', 'about', 'from', 'this', 'that', 'these',
  'those', 'and', 'or', 'not', 'found', 'you', 'your', 'has', 'have', 'it', 'its',
  'codename', 'end', 'life', 'must', 'may', 'might', 'should', 'exchanged', 'systems',
  'encoded', 'encoding', 'based', 'between', 'into', 'over', 'under', 'than', 'then',
  'also', 'tell', 'know', 'sure', 'show', 'give', 'please', 'property', 'value',
]);
const SHORT_TECH_TERMS = new Set(['ok', 'id', 'ip', 'io', 'os', 'ui', 'ux', 'db', 'js', 'ts', 'go', 'py', 'ai', 'ml', 'ci', 'cd', 'qa', 'vm']);
function significantTerms(query) {
  return [...new Set(String(query).toLowerCase().split(/[^a-z0-9+#.]+/)
    .filter((t) => (t.length >= 3 || SHORT_TECH_TERMS.has(t)) && !GENERIC_QUERY_TERMS.has(t)))];
}
const normSearch = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9+#]/g, '');
function relevantResults(results, query) {
  const terms = significantTerms(query).map(normSearch).filter(Boolean);
  if (!terms.length) return results;
  // A result must match at least half of the query's meaningful terms
  // (one term when there is only one). This drops unrelated news/dictionary
  // pages that a degraded search engine returns, while a result matching
  // the subject of a two-term query (node + lts) still passes.
  const need = Math.max(1, Math.ceil(terms.length / 2));
  return results.filter((r) => {
    if (r.direct) return true;
    const hay = normSearch(`${r.title} ${r.href} ${r.snippet}`);
    let hits = 0;
    for (const t of terms) if (hay.includes(t)) hits += 1;
    return hits >= need;
  });
}

/**
 * Rewrite one query into 2-3 useful search phrasings. Deterministic: strip
 * question filler, turn "latest stable Python 3 version" into a keyword
 * phrasing (leading recency words such as "latest/current" make some
 * engines answer with generic news feeds, so the keyword form moves them
 * after the subject), and add a site-scoped or official phrasing when the
 * query names a known docs domain. Always returns the original first.
 */
const QUESTION_PREFIX_RE = /^(?:please\s+|can you\s+|could you\s+)?(?:tell me|show me|find(?: me)?|give me|search(?: for)?|look up|explain|research|what(?:'s| is| are)|which|who|when|where|why|how(?: to| do i| does| can i| much| many)?)\s+/i;
const SITE_HINTS = [
  [/developer\.mozilla|\bmdn\b/i, 'developer.mozilla.org'],
  [/\brfc\s*\d+/i, 'rfc-editor.org'],
  [/\bnode(?:\.js|js)?\b/i, 'nodejs.org'],
  [/\bpython\b/i, 'python.org'],
  [/\bnpm\b/i, 'npmjs.com'],
  [/\bgit\b/i, 'git-scm.com'],
  [/\brust\b/i, 'rust-lang.org'],
  [/\bcoingecko\b/i, 'docs.coingecko.com'],
  [/\breact\b/i, 'react.dev'],
];
export function rewriteSearchQueries(query) {
  const original = String(query ?? '').replace(/\s+/g, ' ').trim();
  if (!original) return [];
  const out = [];
  const add = (s) => {
    const v = String(s ?? '').replace(/\s+/g, ' ').trim();
    if (v && !out.some((x) => x.toLowerCase() === v.toLowerCase())) out.push(v);
  };
  add(original);
  let base = original.replace(QUESTION_PREFIX_RE, '').replace(/[?]+$/g, '').replace(/^\s*(?:the|a|an)\s+/i, '').trim();
  const lead = /^((?:latest|current|newest|recent|stable|new|upcoming)\s+)+/i.exec(base);
  if (lead) base = base.slice(lead[0].length).trim();
  if (base) add(base);
  const seed = base || original;
  const site = SITE_HINTS.find(([re]) => re.test(seed))?.[1];
  if (site && !/\bsite:/i.test(seed)) {
    if (/\b(?:lts|eol|end[- ]of[- ]life|release schedule)\b/i.test(seed)) {
      const topic = seed.replace(/\b(?:version|versions|codename|end[- ]of[- ]life|eol|date|current|latest)\b/gi, ' ')
        .replace(/\b(?:and|or)\b/gi, ' ').replace(/\s*,\s*/g, ' ').replace(/\s+/g, ' ').trim();
      add(topic ? `${topic} release schedule site:${site}` : `${seed} site:${site}`);
    } else {
      add(`${seed} site:${site}`);
    }
  }
  if (out.length < 3) {
    if (/\b(?:docs?|documentation|reference|spec|standard|api)\b/i.test(seed)) add(`${seed} official`);
    else if (/\b(?:version|release|price|schedule|eol|end[- ]of[- ]life|date|news)\b/i.test(seed)) add(`${seed} official`);
    else add(`${seed} official`);
  }
  if (out.length < 3) add(`${seed} reference`);
  if (out.length < 2) add(`${seed} official`);
  return out.slice(0, 3);
}

const WEB_TECH_RE = /\b(?:javascript|typescript|node\.?js|css|html|dom|fetch|promise|async|browser|web api|mdn|react|vue|angular|npm)\b/i;
const PROGRAMMING_RE = /\b(?:api|sdk|docs?|documentation|error|exception|stack ?overflow|code|coding|programming|library|function|python|java|rust|golang|php|ruby|sql|git|docker|kubernetes|linux|bash|regex|json|http)\b/i;
const NPM_RE = /\b(?:npm|node(?:\.js|js)?|javascript|typescript|package|module|library)\b/i;
const DOCS_QUERY_RE = /\b(?:api|docs?|documentation|reference|spec|specification|endpoint|parameter|sdk)\b/i;
const TIME_RE = /\b(?:today(?:'s)?\s+date|current\s+date|date\s+today|what\s+(?:day|date)\s+is\s+it|current\s+time|time\s+in\s+utc|utc\s+(?:date|time))\b/i;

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
  // Official, keyless primary sources first: when the query names one of
  // them, a degraded general engine must not shadow the official page.
  {
    name: 'Node.js Releases',
    family: 'node-releases',
    topical: (q) => /\bnode(?:\.js|js)?\b/i.test(q) && /\b(?:lts|eol|end[- ]of[- ]life|codename|release schedule|maintenance)\b/i.test(q),
    url: () => 'https://raw.githubusercontent.com/nodejs/Release/main/schedule.json',
    parse: parseNodeScheduleJson,
  },
  {
    name: 'Git Releases',
    family: 'git-releases',
    topical: (q) => /\bgit\b/i.test(q) && /\b(?:latest|current|newest|released|release|version)\b/i.test(q)
      && !/\b(?:github|gitlab|workflow|commit|branch|merge|rebase)\b/i.test(q),
    url: () => 'https://git-scm.com/',
    parse: parseGitLatestPage,
  },
  {
    name: 'RFC Editor',
    family: 'rfc-editor',
    topical: (q) => /\brfc[\s-]*\d{4,5}\b/i.test(q),
    url: (q) => {
      const n = /\brfc[\s-]*(\d{4,5})\b/i.exec(q)?.[1];
      parseRfcPage.number = n;
      return `https://www.rfc-editor.org/rfc/rfc${n}.html`;
    },
    parse: parseRfcPage,
  },
  {
    name: 'MDN',
    family: 'mdn',
    topical: (q) => WEB_TECH_RE.test(q),
    url: (q) => `https://developer.mozilla.org/api/v1/search?q=${encodeURIComponent(q)}`,
    parse: parseMdnSearch,
  },
  {
    name: 'npm Registry',
    family: 'npm',
    topical: (q) => NPM_RE.test(q) || Boolean(npmLatestPackage(q)),
    url: (q) => {
      const pkg = npmLatestPackage(q);
      return pkg
        ? `https://registry.npmjs.org/${encodeURIComponent(pkg)}/latest`
        : `https://registry.npmjs.org/-/v1/search?text=${encodeURIComponent(q.slice(0, 80))}&size=8`;
    },
    parse: (text, limit) => {
      let data = null;
      try { data = JSON.parse(text); } catch { return []; }
      return Array.isArray(data?.objects) ? parseNpmSearch(text, limit) : parseNpmLatest(text);
    },
  },
  {
    name: 'Time API',
    family: 'timeapi',
    topical: (q) => TIME_RE.test(q) || (/\butc\b/i.test(q) && /\b(?:date|time|today)\b/i.test(q)),
    url: () => 'https://timeapi.io/api/Time/current/zone?timeZone=UTC',
    parse: parseTimeApi,
  },
  {
    name: 'Docs index',
    family: 'docs-index',
    topical: (q) => DOCS_QUERY_RE.test(q) && /^docs\./i.test(SITE_HINTS.find(([re]) => re.test(q))?.[1] || ''),
    url: (q) => `https://${SITE_HINTS.find(([re]) => re.test(q))[1]}/llms.txt`,
    parse: parseDocsIndex,
  },
  // General keyless engines next.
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
    try { parsed = backend.parse(text, limit, q).filter((r) => r.title && r.href); } catch { parsed = []; }
  }
  const results = relevantResults(parsed, q);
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
  if (parsed.length && !results.length) {
    return { failure: `${backend.name}: no relevant results (${parsed.length} unrelated hit(s) dropped)` };
  }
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

/** One backend walk for one query phrasing. */
async function runSearchVariant(q, { limit, fetchImpl, timeoutMs, now, state, onEvent }) {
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
      fetchImpl,
      timeoutMs: timeoutMs ?? backend.timeoutMs ?? defaultBackendTimeoutMs(fetchImpl),
    });
    if (attempt.results) {
      if (attempt.parkKey && attempt.parkMs > 0) {
        state.parked.set(attempt.parkKey, now() + attempt.parkMs);
      }
      return { ok: true, backend: backend.name, results: attempt.results, tried, failures };
    }
    failures.push(attempt.failure);
    if (attempt.blocked) {
      state.parked.set(attempt.parkKey, attempt.parkMs === Infinity ? Infinity : now() + attempt.parkMs);
      recordSearchEvent({ type: 'route-blocked', query: q, backend: backend.name, reason: attempt.blocked }, onEvent);
    }
    if (attempt.transportDown) return { ok: false, backend: null, results: [], tried, failures, transportDown: true };
  }
  return { ok: false, backend: null, results: [], tried, failures };
}

/** Merge results from several phrasings, deduping by canonical URL. */
function mergeSearchResults(lists) {
  const merged = new Map();
  for (const { variant, results } of lists) {
    for (const r of results) {
      const key = canonicalizeUrl(r.href) || String(r.href ?? '');
      if (!key) continue;
      if (!merged.has(key)) {
        merged.set(key, {
          ...r,
          href: r.href,
          date: r.date || extractDateFromText(`${r.title ?? ''} ${r.snippet ?? ''}`),
          foundBy: [variant],
        });
      } else {
        const e = merged.get(key);
        if (!e.foundBy.includes(variant)) e.foundBy.push(variant);
        if ((r.snippet || '').length > (e.snippet || '').length) e.snippet = r.snippet;
        if (!e.date && r.date) e.date = r.date;
        if (!e.title && r.title) e.title = r.title;
      }
    }
  }
  return [...merged.values()];
}

function fetchFailureKind(message) {
  const m = String(message ?? '');
  if (/paywall|login wall/i.test(m)) return 'paywall';
  if (/timed out|timeout/i.test(m)) return 'timeout';
  if (/no readable text|empty body|bot check|JavaScript app/i.test(m)) return 'blocked/empty';
  if (/\bHTTP (?:401|403|429|5\d\d)\b|rate limited/i.test(m)) return 'blocked/rate-limited';
  if (/Could not read/i.test(m)) return 'network error';
  return 'unreadable';
}

/**
 * For a page larger than the context clip, keep the opening and the most
 * relevant passages (verbatim) around query terms. Standards pages and
 * API docs put the answer thousands of lines down; the opening alone
 * would miss it, while sending the whole 450k-char RFC is impossible.
 */
export function focusPageText(text, query, limit = MAX_CHARS) {
  const s = String(text ?? '');
  if (s.length <= limit) return s;
  const stop = new Set(['the', 'and', 'for', 'with', 'what', 'which', 'who', 'when', 'where', 'why', 'how', 'does', 'this', 'that', 'from', 'your', 'about', 'into', 'are', 'was', 'were', 'has', 'have', 'its', 'you', 'not', 'but', 'all', 'can', 'latest', 'current', 'newest', 'stable', 'version', 'versions', 'release', 'releases', 'please', 'show', 'tell', 'give']);
  const terms = [...new Set(String(query ?? '').toLowerCase().split(/[^a-z0-9+#._-]+/)
    .filter((t) => t.length >= 3 && !stop.has(t)))];
  if (!terms.length) return clipText(s, limit);
  const lower = s.toLowerCase();
  const positions = new Map();
  const counts = new Map();
  for (const term of terms) {
    const idxs = [];
    let from = 0;
    for (;;) {
      const at = lower.indexOf(term, from);
      if (at < 0) break;
      idxs.push(at);
      from = at + term.length;
      if (idxs.length >= 2000) break;
    }
    positions.set(term, idxs);
    counts.set(term, idxs.length);
  }
  const headLen = Math.min(4000, Math.max(1200, Math.floor(limit * 0.34)));
  const head = s.slice(0, headLen).trimEnd();
  const budget = Math.max(500, limit - headLen - 220);
  const rankedTerms = terms.filter((t) => counts.get(t) > 0).sort((a, b) => counts.get(a) - counts.get(b));
  const windows = [];
  for (const term of rankedTerms) {
    const idxs = positions.get(term) || [];
    const count = idxs.length;
    const sample = idxs.length <= 24 ? idxs : Array.from({ length: 16 }, (_, k) => idxs[Math.floor((k * (idxs.length - 1)) / 15)]);
    const weight = 1 / Math.log2(2 + count);
    for (const at of sample) {
      const start = Math.max(0, at - 260);
      const end = Math.min(s.length, at + 520);
      const win = lower.slice(start, end);
      let score = 0;
      for (const t of terms) if (win.includes(t)) score += 1 / Math.log2(2 + Math.max(1, counts.get(t) || 1));
      // Pages usually put current answers near the top; old archives later.
      const frontBias = 1 + 0.5 * Math.max(0, 1 - start / Math.max(1, s.length));
      windows.push({ start, end, score: (score + weight) * frontBias });
    }
  }
  windows.sort((a, b) => b.score - a.score || a.start - b.start);
  const chosen = [];
  let used = 0;
  for (const w of windows) {
    if (used >= budget) break;
    // The opening already covers these characters.
    if (w.start < headLen - 80) continue;
    // Skip a window mostly covered by one already chosen.
    if (chosen.some((c) => Math.min(c.end, w.end) - Math.max(c.start, w.start) > 0.6 * (w.end - w.start))) continue;
    const length = Math.min(w.end - w.start, budget - used);
    if (length < 80) continue;
    chosen.push({ start: w.start, end: w.start + length });
    used += length + 24;
  }
  chosen.sort((a, b) => a.start - b.start);
  const passages = chosen.map((c) => s.slice(c.start, c.end).trim()).filter(Boolean);
  if (!passages.length) return clipText(s, limit);
  const marker = `\n[Page is ${s.length} chars; opening + ${passages.length} relevant passage(s) shown verbatim]\n`;
  return clipText(`${head}${marker}${passages.join('\n\n[...]\n\n')}`, limit);
}

/**
 * Fit search evidence to the caller's route budget without losing the
 * URL/date header or the failure trail. Small routes (maxChars <= 12k) get
 * about 3k chars per page. When the total still overflows, page bodies are
 * shortened first; the trail is always last and kept.
 */
function fitSearchOutput({ headLines, fetched, trailLines, maxChars, compact }) {
  const safeMax = Math.max(1200, Number(maxChars) || 36000);
  const trailBlock = trailLines.length ? trailLines.join('\n') : '';
  const headBlock = headLines.join('\n');
  const render = (cap, { includeBodies = true } = {}) => {
    const blocks = [headBlock];
    fetched.forEach((p, i) => {
      const header = `[${i + 1}] ${p.url}${p.title ? ` — ${p.title}` : ''}\n` +
        `source date: ${p.sourceDate || `not stated (fetched ${p.fetchedAt.slice(0, 10)})`} · fetched: ${p.fetchedAt}`;
      if (!includeBodies) { blocks.push(header); return; }
      const body = p.text.trim();
      const fitted = body.length <= cap ? { text: body } : trimBodyPassage(body, cap);
      blocks.push(`${header}\n${fitted.text}`);
    });
    if (trailBlock) blocks.push(trailBlock);
    return blocks.join('\n\n');
  };
  const full = render(Number.POSITIVE_INFINITY);
  if (full.length <= safeMax) return full;
  if (!fetched.length) {
    // No page bodies to trim: keep the trail and shorten only the leading
    // result block if the whole thing cannot fit.
    const room = Math.max(0, safeMax - trailBlock.length - 2);
    const shortHead = room > 0 && headBlock.length > room ? clipText(headBlock, room) : headBlock;
    return [shortHead, trailBlock].filter(Boolean).join('\n\n');
  }
  // Binary search for the largest per-page body cap that fits. Headers and
  // dates stay intact; trail stays intact; bodies shrink first.
  const minCap = compact ? 120 : 400;
  const maxBody = Math.max(...fetched.map((p) => p.text.trim().length));
  let lo = Math.min(minCap, maxBody);
  let hi = maxBody;
  let best = render(lo);
  for (let i = 0; i < 24 && lo <= hi; i += 1) {
    const mid = Math.floor((lo + hi) / 2);
    const candidate = render(mid);
    if (candidate.length <= safeMax) { best = candidate; lo = mid + 1; }
    else hi = mid - 1;
  }
  return best;
}

export async function ddgSearch(query, {
  limit = 8, fetchImpl, timeoutMs, onEvent, now = Date.now,
  readTop = 0, readTimeoutMs = 8000, pageLimit = null, maxChars = 36000, routeBudget = null,
} = {}) {
  const q = String(query ?? '').trim();
  const budget = routeBudget && typeof routeBudget === 'object' ? routeBudget : null;
  const effectiveMaxChars = budget?.searchMaxChars
    ? Math.min(Number(maxChars) || 36000, Number(budget.searchMaxChars) || 36000)
    : (Number(maxChars) || 36000);
  const compact = effectiveMaxChars <= 12_000;
  const routePageLimit = pageLimit ?? budget?.pageChars ?? (compact ? 3000 : 12000);
  if (!q) return 'web_search needs a non-empty query.';
  const transport = fetchImpl || proxyFetch;
  const state = parkStateFor(transport);
  const cacheKey = q.toLowerCase().replace(/\s+/g, ' ');
  const cached = state.unavailableQueries.get(cacheKey);
  if (cached && now() - cached.at < 10 * 60_000) {
    // Still this search's verdict: refresh status/event so the flow
    // and summary record this query's gap, not an intervening one.
    lastSearchStatus = {
      query: q, ok: false, backend: null, tried: [...cached.tried], failures: [...cached.failures],
      variants: [...(cached.variants || [])], trail: [...(cached.trail || [])], fetched: [], at: now(),
    };
    recordSearchEvent({ type: 'search-unavailable', query: q, tried: [...cached.tried], cached: true }, onEvent);
    return cached.line;
  }
  recordSearchEvent({ type: 'searching', query: q }, onEvent);
  const variants = rewriteSearchQueries(q);
  const failures = [];
  const tried = [];
  const trail = [];
  const successes = [];
  let backendUsed = null;
  let transportDown = false;
  const addFailure = (f) => { if (f && !failures.includes(f)) failures.push(f); };
  const addTried = (list) => { for (const t of list || []) if (!tried.includes(t)) tried.push(t); };
  for (const variant of variants) {
    const res = await runSearchVariant(variant, {
      limit, fetchImpl: transport,
      timeoutMs, now, state, onEvent,
    });
    addTried(res.tried);
    for (const f of res.failures || []) addFailure(f);
    if (res.ok) {
      successes.push({ variant, results: res.results });
      backendUsed = res.backend;
      trail.push({ query: variant, backend: res.backend, outcome: `answered (${res.results.length} result(s))` });
      recordSearchEvent({ type: 'search-answered', query: variant, backend: res.backend }, onEvent);
    } else {
      for (const f of res.failures || []) {
        if (!/parked \(blocked earlier/.test(f)) trail.push({ query: variant, backend: null, outcome: f });
      }
      if (res.failures?.some((f) => /parked \(blocked earlier/.test(f)) && !res.tried.length) {
        trail.push({ query: variant, backend: null, outcome: 'all routes parked from earlier blocks' });
      }
    }
    if (res.transportDown) { transportDown = true; break; }
  }

  if (!successes.length) {
    // All routes down/empty is a gap to work around, not a task death:
    // one plain line, explicit bar on inventing sources, and the full
    // trail of what was tried (query phrasing + routes).
    const onlyEmpty = failures.length > 0 && failures.every((f) => /no (?:relevant )?results|no results parsed/i.test(f));
    const trailLines = trail.length
      ? trail.map((t) => `- query "${t.query}": ${t.backend ? `${t.backend} ` : ''}${t.outcome}`)
      : failures.map((f) => `- ${f}`);
    const line = onlyEmpty
      ? `Search unavailable for "${q}": no good results were found for any query phrasing (${failures.join('; ')}). ` +
        'No usable sources were retrieved. Continue the task with what you know, and fetch_url a known ' +
        'official or docs page directly if you can name one. State plainly that nothing good was found, ' +
        'and do not invent sources or citations. Do not retry this search; blocked routes are parked for this session.\n' +
        `Search trail:\n${trailLines.join('\n')}`
      : `Search unavailable for "${q}": every route tried was blocked or down (${failures.join('; ')}). ` +
        'No search results were retrieved. Continue the task with what you know, and fetch_url a known ' +
        'official or docs page directly if you can name one. State this search gap plainly in the ' +
        'deliverable and final report, and do not invent sources or citations. Do not retry this ' +
        'search; blocked routes are parked for this session.\n' +
        `Search trail:\n${trailLines.join('\n')}`;
    state.unavailableQueries.set(cacheKey, { at: now(), line, tried: [...tried], failures: [...failures], variants, trail });
    lastSearchStatus = { query: q, ok: false, backend: null, tried, failures: [...failures], variants, trail, fetched: [], at: now() };
    recordSearchEvent({ type: 'search-unavailable', query: q, tried: [...tried] }, onEvent);
    return line;
  }

  const merged = mergeSearchResults(successes);
  const ranked = rankSearchResults(merged, q, { now });
  // Read the top pages in full instead of trusting snippets. A blocked,
  // paywalled, timed-out or empty page moves to the next ranked result;
  // every attempt lands in the written trail.
  const fetched = [];
  const pageTrail = [];
  const seenPages = new Set();
  const candidates = ranked.slice(0, Math.min(ranked.length, Math.max(readTop + 3, 5)));
  for (const r of candidates) {
    if (fetched.length >= readTop) break;
    const canonical = canonicalizeUrl(r.href) || String(r.href ?? '');
    if (!/^https?:\/\//.test(canonical) || seenPages.has(canonical)) continue;
    seenPages.add(canonical);
    let pageResult;
    try {
      pageResult = await fetchUrlText(r.href, {
        fetchImpl: transport,
        // Read the whole page (bounded) so long standards/docs pages can
        // be focused on the passages that answer the query instead of
        // only clipping the opening.
        limit: Math.max(pageLimit * 20, 500000),
        timeoutMs: readTimeoutMs,
        readerTimeoutMs: readTimeoutMs,
      });
    } catch (err) {
      pageResult = `Could not read ${r.href}: ${err?.message || err}`;
    }
    const readable = /^HTTP 2\d{2} https?:\/\/\S+/.test(String(pageResult)) &&
      !/returned (?:no readable text|a paywall or login wall)/.test(String(pageResult).split('\n', 1)[0]);
    if (!readable) {
      const kind = fetchFailureKind(pageResult);
      pageTrail.push(`page ${r.href}: failed (${kind}) — moved to next source`);
      trail.push({ query: r.href, backend: 'page-read', outcome: `failed (${kind}) — moved to next source` });
      recordSearchEvent({ type: 'page-failed', query: r.href, reason: kind }, onEvent);
      continue;
    }
    const finalUrl = finalUrlFromFetchResult(pageResult, r.href);
    const rawBody = String(pageResult).split('\n').slice(1).join('\n').trim();
    const body = focusPageText(rawBody, q, routePageLimit);
    if (!body) {
      pageTrail.push(`page ${r.href}: failed (empty) — moved to next source`);
      trail.push({ query: r.href, backend: 'page-read', outcome: 'failed (empty) — moved to next source' });
      continue;
    }
    const fetchedAt = fetchedAtFromFetchResult(pageResult) || new Date(now()).toISOString();
    const sourceDate = sourceDateFromFetchResult(pageResult) || r.date || '';
    const page = {
      url: finalUrl || canonical,
      requestedUrl: r.href,
      title: r.title || '',
      text: body,
      sourceDate: sourceDate || '',
      fetchedAt,
      via: /read via text reader/.test(String(pageResult).split('\n', 1)[0]) ? 'reader' : 'direct',
    };
    fetched.push(page);
    pageTrail.push(`page ${r.href}: read ${body.length} chars${page.sourceDate ? ` · source date ${page.sourceDate}` : ''}`);
    trail.push({ query: r.href, backend: 'page-read', outcome: `fetched ${body.length} chars${page.sourceDate ? `, source date ${page.sourceDate}` : ''}` });
    recordSearchEvent({ type: 'page-fetched', query: r.href, url: page.url }, onEvent);
    if (!r.date && page.sourceDate) r.date = page.sourceDate;
  }

  // Update status AFTER page reads so the caller sees the evidence pages
  // (and the bin records them for citation checks).
  lastSearchStatus = {
    query: q, ok: true, backend: backendUsed, tried, failures: [...failures],
    variants, trail, fetched, at: now(),
  };
  const lines = ranked.map(
    (r, i) => `${i + 1}. [${r.sourceClass}] ${r.title}\n   ${r.href}` +
      `${r.date ? `\n   source date: ${r.date}` : ''}` +
      `${r.snippet ? `\n   snippet (lead only, not a fact): ${r.snippet}` : ''}`,
  );
  const headLines = [
    'Search results are leads, not facts: snippets are never evidence. The top pages below were read in full — cite their fetched URL verbatim and state the source date; take every number/date/price only from fetched or live data. Money facts need a second independent fetched source.',
    `Query phrasings run: ${variants.map((v) => `"${v}"`).join(' | ')}`,
    '',
    ...lines,
    ...(fetched.length ? ['', 'Fetched top sources (read in full; these pages are the evidence — quote them verbatim when asked how you know):'] : []),
  ];
  const allTrail = trail.filter((t) => /failed|parked|unrelated|blocked|no relevant|skipped/.test(t.outcome));
  const trailLines = [];
  if (allTrail.length) {
    trailLines.push('Search trail (route/page failures and fallbacks):');
    for (const t of allTrail) trailLines.push(`- ${t.backend ? `${t.backend} ` : ''}${t.query}: ${t.outcome}`);
  }
  return fitSearchOutput({ headLines, fetched, trailLines, maxChars: effectiveMaxChars, compact });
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
