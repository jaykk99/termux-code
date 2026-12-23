/**
 * D10 web evidence trail, stored with the run.
 *
 * Records which queries ran, which URLs were fetched or skipped and why,
 * which passages were used in the answer, and cache hits. The file lives in
 * .termux-code/runs/<runId>/web-evidence.json for a run, or
 * .termux-code/web-evidence.json for an interactive session. `.termux-code`
 * is kept by rewind, so a later step or a rewind can still read it.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { finalUrlFromFetchResult, sourceDateFromFetchResult, fetchedAtFromFetchResult, canonicalizeUrl } from './citations.mjs';

export const WEB_EVIDENCE_REL = path.join('.termux-code', 'web-evidence.json');

export function webEvidenceFile(root, runId = null) {
  const base = path.resolve(root || '.');
  return runId
    ? path.join(base, '.termux-code', 'runs', String(runId), 'web-evidence.json')
    : path.join(base, WEB_EVIDENCE_REL);
}

function emptyEvidence(runId = null) {
  return {
    version: 1,
    runId: runId || null,
    updatedAt: null,
    queries: [],
    urls: [],
    usedPassages: [],
    cacheHits: 0,
  };
}

export async function readWebEvidence(root, { runId = null } = {}) {
  try {
    const parsed = JSON.parse(await fs.readFile(webEvidenceFile(root, runId), 'utf8'));
    return {
      ...emptyEvidence(runId),
      ...(parsed && typeof parsed === 'object' ? parsed : {}),
      queries: Array.isArray(parsed?.queries) ? parsed.queries : [],
      urls: Array.isArray(parsed?.urls) ? parsed.urls : [],
      usedPassages: Array.isArray(parsed?.usedPassages) ? parsed.usedPassages : [],
    };
  } catch {
    return emptyEvidence(runId);
  }
}

export async function writeWebEvidence(root, state, { runId = null } = {}) {
  const file = webEvidenceFile(root, runId);
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const next = {
    ...emptyEvidence(runId),
    ...state,
    runId: runId || state?.runId || null,
    updatedAt: new Date().toISOString(),
  };
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(next, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  await fs.rename(tmp, file);
  return next;
}

function cleanUrl(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  return canonicalizeUrl(raw) || raw;
}

function upsertUrl(state, entry) {
  const key = cleanUrl(entry.url) || String(entry.url ?? '').trim();
  if (!key) return null;
  const existing = state.urls.find((u) => u.url === key || (entry.requestedUrl && u.requestedUrl === entry.requestedUrl));
  if (existing) {
    const cachedBefore = existing.cached === true;
    Object.assign(existing, {
      ...existing,
      ...Object.fromEntries(Object.entries(entry).filter(([, v]) => v !== undefined && v !== null && v !== '')),
      url: existing.url || key,
    });
    if (entry.cached) existing.cached = true;
    return { entry: existing, wasCached: cachedBefore };
  }
  const item = {
    url: key,
    requestedUrl: entry.requestedUrl || key,
    status: entry.status || 'fetched',
    ...entry,
  };
  item.url = key;
  state.urls.push(item);
  return { entry: item, wasCached: false };
}

function parseBodyFromFetch(result) {
  const lines = String(result ?? '').split('\n');
  return lines.slice(1).join('\n').trim();
}

export async function recordWebSearchEvidence({
  root = null, runId = null, query = '', result = '', status = null, cached = false,
} = {}) {
  if (!root) return null;
  const state = await readWebEvidence(root, { runId });
  const resultText = String(result ?? '');
  const isCached = cached === true || /\[cached: unchanged/.test(resultText);
  const q = String(query || status?.query || '').trim();
  const at = new Date().toISOString();
  if (q) {
    const existing = state.queries.find((x) => x.query === q && x.cached !== true) || state.queries.find((x) => x.query === q);
    if (isCached && existing) {
      existing.cached = true;
      existing.cacheHit = true;
      state.cacheHits = (Number(state.cacheHits) || 0) + 1;
    } else if (!isCached || !existing) {
      state.queries.push({
        query: q,
        at,
        ok: status ? status.ok === true : false,
        backend: status?.backend || null,
        variants: Array.isArray(status?.variants) ? [...status.variants] : [],
        tried: Array.isArray(status?.tried) ? [...status.tried] : [],
        failures: Array.isArray(status?.failures) ? [...status.failures] : [],
        trail: Array.isArray(status?.trail) ? status.trail.map((t) => ({ ...t })) : [],
        cached: isCached,
        cacheHit: isCached,
      });
      if (isCached) state.cacheHits = (Number(state.cacheHits) || 0) + 1;
    } else if (q) {
      existing.cached = true;
      existing.cacheHit = true;
    }
  }
  for (const page of status?.fetched || []) {
    if (!page?.url) continue;
    const text = String(page.text ?? '');
    upsertUrl(state, {
      url: page.url,
      requestedUrl: page.requestedUrl || page.url,
      status: 'fetched',
      title: page.title || '',
      query: q,
      sourceDate: page.sourceDate || '',
      fetchedAt: page.fetchedAt || '',
      chars: text.length,
      passageChars: text.length,
      trimmed: /\[trimmed:|truncated/.test(text),
      text: text.slice(0, 20000),
      cached: isCached ? true : undefined,
    });
  }
  for (const t of status?.trail || []) {
    if (t.backend !== 'page-read') continue;
    const outcome = String(t.outcome || '');
    if (!/failed|moved to next/i.test(outcome)) continue;
    const url = String(t.query || '').trim();
    if (!url) continue;
    upsertUrl(state, {
      url,
      requestedUrl: url,
      status: 'skipped',
      query: q,
      reason: outcome,
      cached: isCached ? true : undefined,
    });
  }
  return writeWebEvidence(root, state, { runId });
}

export async function recordWebFetchEvidence({
  root = null, runId = null, url = '', result = '', cached = false,
} = {}) {
  if (!root) return null;
  const state = await readWebEvidence(root, { runId });
  const resultText = String(result ?? '');
  const isCached = cached === true || /\[cached: unchanged/.test(resultText);
  const first = resultText.split('\n', 1)[0] || '';
  const okHeader = /^HTTP 2\d{2} (https?:\/\/\S+)/.exec(first)
    && !/ returned (?:no readable text|a paywall or login wall)/.test(first);
  if (okHeader) {
    const finalUrl = finalUrlFromFetchResult(resultText, url) || okHeader[1];
    const body = parseBodyFromFetch(resultText);
    const summaryMatch = /summary:\s*([^;\]]+)/.exec(body);
    const existing = state.urls.find((u) => u.url === cleanUrl(finalUrl));
    const beforeCached = existing?.cached === true;
    if (isCached && beforeCached) state.cacheHits = (Number(state.cacheHits) || 0) + 1;
    else if (isCached) state.cacheHits = (Number(state.cacheHits) || 0) + 1;
    upsertUrl(state, {
      url: finalUrl,
      requestedUrl: url,
      status: 'fetched',
      sourceDate: sourceDateFromFetchResult(resultText) || '',
      fetchedAt: fetchedAtFromFetchResult(resultText) || new Date().toISOString(),
      chars: body.length,
      passageChars: body.length,
      trimmed: /\[trimmed:|truncated/.test(body),
      summary: summaryMatch ? summaryMatch[1].trim() : '',
      text: body.slice(0, 20000),
      cached: isCached ? true : undefined,
    });
  } else {
    const reason = / returned (?:a paywall or login wall|no readable text)/.test(first)
      ? first.trim()
      : (first || resultText.split('\n')[0] || 'fetch failed').trim();
    upsertUrl(state, {
      url: url || first,
      requestedUrl: url,
      status: 'skipped',
      reason,
      cached: isCached ? true : undefined,
    });
    if (isCached) state.cacheHits = (Number(state.cacheHits) || 0) + 1;
  }
  return writeWebEvidence(root, state, { runId });
}

function passageForUrl(answer, url) {
  const text = String(answer ?? '');
  const at = text.indexOf(url);
  if (at < 0) return '';
  // Prefer the quoted excerpt closest to this citation (verbatim evidence),
  // so a quote attached to an earlier URL is not reused for a later one.
  const quoteRe = /[“"]([^”"]{4,400})[”"]/g;
  let bestAfter = null;
  let bestAfterDist = Infinity;
  let bestBefore = null;
  let bestBeforeDist = Infinity;
  let m;
  while ((m = quoteRe.exec(text))) {
    const start = m.index;
    const end = m.index + m[0].length;
    if (start >= at && start - at <= 400) {
      if (start - at < bestAfterDist) { bestAfterDist = start - at; bestAfter = m[1]; }
    } else if (end <= at && at - end <= 400) {
      if (at - end < bestBeforeDist) { bestBeforeDist = at - end; bestBefore = m[1]; }
    }
  }
  if (bestAfter) return bestAfter.replace(/\s+/g, ' ').trim();
  if (bestBefore) return bestBefore.replace(/\s+/g, ' ').trim();
  const lineStart = text.lastIndexOf('\n', at - 1) + 1;
  let lineEnd = text.indexOf('\n', at);
  if (lineEnd < 0) lineEnd = text.length;
  const line = text.slice(lineStart, lineEnd).replace(/\s+/g, ' ').trim();
  return (line || text.slice(Math.max(0, at - 200), at + 200)).slice(0, 400);
}

export async function recordWebAnswerEvidence({ root = null, runId = null, text = '' } = {}) {
  if (!root || !String(text ?? '').trim()) return null;
  const state = await readWebEvidence(root, { runId });
  if (!state.urls.length) return state;
  const answer = String(text ?? '');
  let changed = false;
  for (const page of state.urls) {
    if (page.status !== 'fetched' || !page.url) continue;
    if (!answer.includes(page.url)) continue;
    const passage = passageForUrl(answer, page.url);
    if (!passage) continue;
    if (state.usedPassages.some((p) => p.url === page.url && p.passage === passage)) continue;
    state.usedPassages.push({
      url: page.url,
      passage,
      sourceDate: page.sourceDate || '',
      at: new Date().toISOString(),
    });
    changed = true;
  }
  if (!changed) return state;
  return writeWebEvidence(root, state, { runId });
}

export function formatWebEvidenceSummary(evidence = {}) {
  const queries = evidence.queries?.length || 0;
  const urls = evidence.urls || [];
  const fetched = urls.filter((u) => u.status === 'fetched').length;
  const skipped = urls.filter((u) => u.status === 'skipped').length;
  const used = evidence.usedPassages?.length || 0;
  return `${queries} query(s) · ${fetched} fetched URL(s) · ${skipped} skipped · ${used} used passage(s) · ${evidence.cacheHits || 0} cache hit(s)`;
}
