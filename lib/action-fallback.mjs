/**
 * Promised-action guard and two-failure fallback.
 *
 * A reply that says "I'll search that up" or "Let me open the page" and
 * sends no tool call is not an answer. The guard detects that promise so
 * the turn loop can send one short corrective nudge that asks for the real
 * call. When a tool has failed twice, the fallback runs a different path
 * (plain HTTP fetch for a URL, another search route, or a local file scan)
 * instead of repeating the same failing call.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';

const PROMISE_LEAD = /\b(?:i(?:'ll| will| am going to|'m going to| am gonna|'m gonna| need to| should| must| can)|let me|let's|gonna|going to|time to|next,? i(?:'ll| will))\b/i;
const ACTION_WORD = /\b(?:search\w*|look(?:ing)?\s+(?:it\s+|that\s+|this\s+)?up|look up|open(?:ing)?\s+(?:the\s+)?(?:page|url|site|link|browser)|fetch(?:ing)?|run(?:ning)?\s+(?:the\s+)?(?:command|test|tests|check|script|it|that|this)|check(?:ing)?\s+(?:the\s+)?(?:web|online|docs|page|site|file)|brows(?:e|ing)|googl(?:e|ing)|read(?:ing)?\s+(?:the\s+)?(?:page|url|site|docs))\b/i;
const PROGRESSIVE_LEAD = /^\s*(?:searching|looking\s+(?:it\s+|that\s+|this\s+)?up|opening\s+(?:the\s+)?(?:page|url|site|link)|fetching|running\s+(?:the\s+)?(?:command|test|tests|check|script)|checking\s+(?:the\s+)?(?:web|online|docs|page|site))\b/i;
const NEGATIVE = /\b(?:cannot|can't|can not|unable to|won't|will not|not able to)\b/i;

/** True when text promises a search/lookup/open/run and no tool call followed. */
export function promisesAction(text) {
  const raw = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!raw || raw.length > 1200) return false;
  if (/\?\s*$/.test(raw)) return false;
  if (NEGATIVE.test(raw)) return false;
  if (PROGRESSIVE_LEAD.test(raw)) return true;
  return PROMISE_LEAD.test(raw) && ACTION_WORD.test(raw);
}

/** One short corrective nudge that forces the actual tool call in this turn. */
export function actionNudge(text = '') {
  const raw = String(text ?? '');
  const wantsRun = /\b(?:run(?:ning)?|command|test|check|script)\b/i.test(raw) && !/\b(?:search|look\w*\s+up|open|fetch|page|site|url)\b/i.test(raw);
  const wantsOpen = /\b(?:open(?:ing)?|fetch(?:ing)?|page|url|site|link)\b/i.test(raw) && !/\bsearch/i.test(raw);
  const call = wantsRun ? 'bash or run_tests' : wantsOpen ? 'fetch_url' : 'web_search or fetch_url';
  return `[Action required] You said you would do it, but sent no tool call. Do it now in this same turn with the real tool call (${call}). Do not repeat the promise.`;
}

function stripHtml(html) {
  return String(html ?? '')
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<\/(?:p|div|li|h[1-6]|tr|br)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

function safeTarget(call) {
  return call?.args?.url || call?.args?.query || call?.args?.command || call?.args?.path || call?.name || 'tool';
}

/** Pull the URL out of a fetch call or a shell command that curls/wgets one. */
export function extractUrl(call) {
  if (typeof call?.args?.url === 'string' && /^https?:\/\//i.test(call.args.url.trim())) {
    return call.args.url.trim();
  }
  const command = String(call?.args?.command ?? '');
  const m = command.match(/https?:\/\/[^\s'"<>]+/i);
  return m ? m[0] : null;
}

/** Query for a search call, or a shell/curl command that looks like a search. */
export function searchQuery(call) {
  if (typeof call?.args?.query === 'string' && call.args.query.trim()) return call.args.query.trim();
  if (typeof call?.args?.q === 'string' && call.args.q.trim()) return call.args.q.trim();
  const command = String(call?.args?.command ?? '');
  const m = /\b(?:search|query|q)\s+["']([^"']{2,})["']/i.exec(command);
  return m ? m[1].trim() : null;
}

const textOf = async (res, limit = 12000) => {
  const raw = await res.text();
  return raw.length > limit ? raw.slice(0, limit) : raw;
};

/** Plain HTTP fetch: no search backend and no browser reader, just the page. */
export async function plainHttpFetch(url, { fetchImpl = globalThis.fetch, limit = 12000, timeoutMs = 20_000 } = {}) {
  const target = String(url ?? '').trim();
  if (!/^https?:\/\//i.test(target)) return { ok: false, route: 'plain HTTP fetch', error: 'not an http(s) URL' };
  if (typeof fetchImpl !== 'function') return { ok: false, route: 'plain HTTP fetch', error: 'fetch is not available' };
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), Math.max(100, Number(timeoutMs) || 20_000));
  timer.unref?.();
  try {
    const res = await fetchImpl(target, {
      method: 'GET',
      redirect: 'follow',
      signal: ctl.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 14) termux-code', Accept: 'text/html,text/plain,application/json,*/*' },
    });
    if (!res?.ok) return { ok: false, route: 'plain HTTP fetch', error: `HTTP ${res?.status ?? 'error'}` };
    const raw = await textOf(res, Math.max(limit * 3, limit));
    const type = String(res.headers?.get?.('content-type') ?? '');
    const body = /html/i.test(type) || /<html|<body|<div/i.test(raw) ? stripHtml(raw) : raw.trim();
    const text = body.length > limit ? body.slice(0, limit) : body;
    if (!text) return { ok: false, route: 'plain HTTP fetch', error: 'empty page' };
    return {
      ok: true,
      route: 'plain HTTP fetch',
      url: res.url || target,
      text: `HTTP 200 ${res.url || target} (read via plain HTTP fetch)\n${text}`,
    };
  } catch (err) {
    return { ok: false, route: 'plain HTTP fetch', error: String(err?.message || err) };
  } finally {
    clearTimeout(timer);
  }
}

function parseDuckHtml(html, limit = 8) {
  const out = [];
  const re = /<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html)) && out.length < limit) {
    const href = m[1].replace(/&amp;/g, '&');
    const title = stripHtml(m[2]);
    if (title) out.push(`${out.length + 1}. ${title}${href ? ` — ${href}` : ''}`);
  }
  if (!out.length) {
    const lite = /<a[^>]+href="(https?:\/\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
    while ((m = lite.exec(html)) && out.length < limit) {
      const href = m[1].replace(/&amp;/g, '&');
      const title = stripHtml(m[2]);
      if (title && !/duckduckgo/i.test(href)) out.push(`${out.length + 1}. ${title} — ${href}`);
    }
  }
  return out;
}

function parseBingRss(xml, limit = 8) {
  const out = [];
  const re = /<item>([\s\S]*?)<\/item>/gi;
  let m;
  while ((m = re.exec(xml)) && out.length < limit) {
    const block = m[1];
    const title = stripHtml(/<title>([\s\S]*?)<\/title>/i.exec(block)?.[1] ?? '');
    const link = (/<link>([\s\S]*?)<\/link>/i.exec(block)?.[1] ?? '').trim();
    const desc = stripHtml(/<description>([\s\S]*?)<\/description>/i.exec(block)?.[1] ?? '').slice(0, 200);
    if (title) out.push(`${out.length + 1}. ${title}${link ? ` — ${link}` : ''}${desc ? `\n   ${desc}` : ''}`);
  }
  return out;
}

/**
 * Next search route after web_search failed twice: direct DuckDuckGo HTML,
 * then Bing RSS, then a local file scan when the terms exist in the workspace.
 */
export async function fallbackSearch(query, { fetchImpl = globalThis.fetch, timeoutMs = 15_000, root = null, limit = 8 } = {}) {
  const q = String(query ?? '').trim();
  if (!q) return { ok: false, route: 'search fallback', error: 'empty query' };
  if (typeof fetchImpl === 'function') {
    const routes = [
      { name: 'DuckDuckGo HTML search', url: `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`, parse: parseDuckHtml },
      { name: 'Bing RSS search', url: `https://www.bing.com/search?format=rss&q=${encodeURIComponent(q)}`, parse: parseBingRss },
    ];
    for (const route of routes) {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), Math.max(100, Number(timeoutMs) || 15_000));
      timer.unref?.();
      try {
        const res = await fetchImpl(route.url, {
          method: 'GET',
          redirect: 'follow',
          signal: ctl.signal,
          headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 14) termux-code', Accept: 'text/html,application/rss+xml,application/xml,text/xml,*/*' },
        });
        if (res?.ok) {
          const raw = await textOf(res, 250_000);
          const lines = route.parse(raw, limit);
          if (lines.length) {
            return {
              ok: true,
              route: route.name,
              url: res.url || route.url,
              text: `Search results for "${q}" via ${route.name}:\n${lines.join('\n')}`,
            };
          }
        }
      } catch { /* try the next route */ }
      finally { clearTimeout(timer); }
    }
  }
  if (root) {
    const local = await localFileLookup(q, { root });
    if (local.ok) return local;
  }
  return { ok: false, route: 'search fallback', error: 'all fallback search routes failed' };
}

/** Look for the same answer in local workspace files (for local/offline tasks). */
export async function localFileLookup(query, { root = null, maxFiles = 600, maxBytes = 200_000, limit = 8 } = {}) {
  const terms = [...new Set(String(query ?? '').toLowerCase().split(/[^a-z0-9_.-]+/i).filter((t) => t.length >= 3))].slice(0, 6);
  if (!root || !terms.length) return { ok: false, route: 'local file search', error: 'no local match possible' };
  const skip = new Set(['node_modules', '.git', '.termux-code', 'dist', 'build', '.cache']);
  const hits = [];
  let visited = 0;
  const walk = async (dir) => {
    if (visited >= maxFiles || hits.length >= limit) return;
    let entries;
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (visited >= maxFiles || hits.length >= limit) return;
      if (entry.name.startsWith('.') && entry.name !== '.env.example') continue;
      if (skip.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { await walk(full); continue; }
      if (!entry.isFile()) continue;
      visited += 1;
      let stat;
      try { stat = await fs.stat(full); } catch { continue; }
      if (stat.size > maxBytes) continue;
      let text;
      try { text = await fs.readFile(full, 'utf8'); } catch { continue; }
      if (text.includes('\u0000')) continue;
      const lines = text.split('\n');
      for (let i = 0; i < lines.length && hits.length < limit; i++) {
        const lower = lines[i].toLowerCase();
        const matched = terms.filter((t) => lower.includes(t)).length;
        if (matched >= Math.min(2, terms.length) || (terms.length === 1 && matched === 1)) {
          hits.push(`${path.relative(root, full)}:${i + 1}: ${lines[i].trim().slice(0, 180)}`);
        }
      }
    }
  };
  await walk(root);
  if (!hits.length) return { ok: false, route: 'local file search', error: 'no matching local file' };
  return {
    ok: true,
    route: 'local file search',
    text: `Local file matches for "${query}":\n${hits.join('\n')}`,
  };
}

/**
 * Run the alternate path for a call that already failed twice.
 * Returns { ok, switched, route, line, text, error }.
 */
export async function runActionFallback(call, { root = null, fetchImpl = globalThis.fetch, limit = 12000, timeoutMs = 20_000, lookup = null } = {}) {
  const name = call?.name || 'tool';
  const url = extractUrl(call);
  const query = searchQuery(call);
  const target = safeTarget(call);
  let out;
  if (url && (name === 'fetch_url' || name === 'bash' || name === 'run_tests' || name === 'web_search')) {
    out = await plainHttpFetch(url, { fetchImpl, limit, timeoutMs });
    if (!out.ok && query) out = await fallbackSearch(query, { fetchImpl, root, timeoutMs });
  } else if (name === 'web_search' || query) {
    out = await fallbackSearch(query || target, { fetchImpl, root, timeoutMs });
  } else if (name === 'bash' || name === 'run_tests') {
    const local = lookup ? await lookup(target, { root }) : await localFileLookup(target, { root });
    out = local?.ok ? local : { ok: false, route: 'local file search', error: local?.error || 'no local match' };
  } else {
    out = await localFileLookup(target, { root });
    if (!out.ok && lookup) out = await lookup(target, { root });
  }
  const route = out?.route || 'fallback';
  const switchLabel = route === 'plain HTTP fetch' && url
    ? `plain HTTP fetch for ${url.length > 80 ? url.slice(0, 77) + '…' : url}`
    : route === 'local file search'
      ? `local file search for "${String(query || target).slice(0, 60)}"`
      : `${route} for "${String(query || target).slice(0, 60)}"`;
  const line = out?.ok
    ? `Switched to ${switchLabel}`
    : `Switched to ${switchLabel}, but that also failed (${String(out?.error || 'no result').slice(0, 100)})`;
  return { ok: Boolean(out?.ok), switched: true, route, line, text: out?.text || '', error: out?.error || null };
}
