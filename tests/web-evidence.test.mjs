/**
 * D10: web pages fit the route's context budget, keep URL + date, trim only
 * the body, and leave an evidence trail stored with the run.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { ddgSearch, fetchUrlText, webBudgetForRoute, resetSearchState } from '../lib/web.mjs';
import { runTool } from '../lib/tools.mjs';
import {
  webEvidenceFile, readWebEvidence, recordWebSearchEvidence, recordWebFetchEvidence,
  recordWebAnswerEvidence,
} from '../lib/web-evidence.mjs';

const tempRoot = () => mkdtemp(path.join(os.tmpdir(), 'tc-web-evidence-'));

function pageResponse(url, body, type = 'text/html') {
  return {
    status: 200, ok: true, url,
    headers: { get: () => type },
    text: async () => body,
  };
}

test('a 200k-character page becomes a bounded passage and keeps its URL and date', async () => {
  const body = '<!doctype html><html><head><meta property="article:published_time" content="2026-12-18T10:00:00Z"></head><body>' +
    '<h1>Widget release notes</h1><p>Widget 4.2.0 is the latest stable release, published 2026-12-18.</p>' +
    `<p>${'Detailed widget release information. '.repeat(5700)}</p></body></html>`;
  assert.ok(body.length > 200_000, `fixture is ${body.length} chars`);
  let fetched = 0;
  const fetchImpl = async (url) => { fetched += 1; return pageResponse(url, body); };
  const out = await fetchUrlText('https://widget.example.com/releases', { fetchImpl, limit: 3000 });
  assert.equal(fetched, 1);
  assert.ok(out.length < 4200, `bounded passage must stay near 3k, got ${out.length}`);
  assert.ok(out.length > 1500, `passage unexpectedly tiny: ${out.length}`);
  assert.match(out.split('\n')[0], /^HTTP 200 https:\/\/widget\.example\.com\/releases/);
  assert.match(out, /Source date: 2026-12-18/);
  assert.match(out, /Widget 4\.2\.0 is the latest stable release/);
  assert.match(out, /\[trimmed: showed \d+\/\d+ chars; summary: /);
  assert.match(out, /truncated, \d+ more characters/);
});

test('a page with no stated source date carries the fetch date explicitly', async () => {
  const body = 'Plain page text. '.repeat(1000);
  const fetchImpl = async (url) => pageResponse(url, body, 'text/plain');
  const out = await fetchUrlText('https://example.com/undated', { fetchImpl, limit: 1000 });
  const first = out.split('\n')[0];
  assert.match(first, /^HTTP 200 https:\/\/example\.com\/undated/);
  assert.match(first, /Source date: not stated \(fetched: \d{4}-\d{2}-\d{2}\)/);
  assert.match(first, /Fetched: \d{4}-\d{2}-\d{2}T/);
});

test('trimming never drops the URL or date even with a tiny budget', async () => {
  const body = 'Long unbroken body text. '.repeat(5000);
  const fetchImpl = async (url) => pageResponse(url, body, 'text/plain');
  const out = await fetchUrlText('https://citations.example.com/must-stay', { fetchImpl, limit: 300 });
  assert.match(out.split('\n')[0], /^HTTP 200 https:\/\/citations\.example\.com\/must-stay/);
  assert.match(out, /Source date: not stated \(fetched: \d{4}-\d{2}-\d{2}\)/);
  assert.match(out, /source: https:\/\/citations\.example\.com\/must-stay/);
  assert.match(out, /\[trimmed:/);
  assert.ok(out.length < 900, `tiny budget output too big: ${out.length}`);
});

test('the web budget is smaller on a small route than on a big one, and search output follows it', async () => {
  const small = webBudgetForRoute({ model: { id: 'llama-3-8b' }, contextWindow: 8192 });
  const medium = webBudgetForRoute({ model: { id: 'qwen-32b' }, contextWindow: 32768 });
  const big = webBudgetForRoute({ model: { id: 'qwen-405b' }, contextWindow: 262144 });
  assert.equal(small.class, 'small');
  assert.equal(big.class, 'big');
  assert.ok(small.pageChars < medium.pageChars && medium.pageChars < big.pageChars);
  assert.ok(small.pageChars <= 3000);
  assert.ok(small.searchMaxChars < big.searchMaxChars);
  assert.ok(small.fetchLimit < big.fetchLimit);

  const hugeHtml = '<!doctype html><html><head><meta name="date" content="2026-12-18"></head><body><h1>Widget guide</h1>' +
    `<p>${'Widget documentation sentence with useful detail. '.repeat(6000)}</p></body></html>`;
  const ddg = `<a class="result__a" href="https://widget.example.com/guide">Widget guide</a>` +
    `<a class="result__snippet">A complete widget guide for developers.</a>`;
  const fetchImpl = async (url) => {
    if (String(url).includes('duckduckgo') || String(url).includes('q=')) {
      return new Response(ddg, { status: 200, headers: { 'content-type': 'text/html' } });
    }
    return new Response(hugeHtml, { status: 200, headers: { 'content-type': 'text/html' } });
  };
  resetSearchState();
  const smallOut = await ddgSearch('widget guide', { fetchImpl, readTop: 1, routeBudget: small, readTimeoutMs: 2000 });
  assert.match(smallOut, /https:\/\/widget\.example\.com\/guide/);
  assert.match(smallOut, /(?:Source|source) date: 2026-12-18/);
  assert.ok(smallOut.length <= small.searchMaxChars + 300, `small route search output ${smallOut.length} exceeds budget`);
  resetSearchState();
  const bigOut = await ddgSearch('widget guide', { fetchImpl, readTop: 1, routeBudget: big, readTimeoutMs: 2000 });
  assert.match(bigOut, /https:\/\/widget\.example\.com\/guide/);
  assert.ok(bigOut.length > smallOut.length, 'big route must keep more page text than small route');
});

test('the evidence file lists queries, fetched and skipped URLs and used passages for the run', async () => {
  const root = await tempRoot();
  try {
    const runId = 'run-d10-test';
    resetSearchState();
    await recordWebSearchEvidence({
      root, runId, query: 'widget release notes',
      status: {
        ok: true, backend: 'DuckDuckGo', variants: ['widget release notes', 'widget release'],
        tried: ['DuckDuckGo'], failures: [],
        fetched: [{
          url: 'https://widget.example.com/releases', requestedUrl: 'https://widget.example.com/releases',
          title: 'Widget release notes', sourceDate: '2026-12-18', fetchedAt: '2026-12-23T00:00:00.000Z',
          text: 'Widget 4.2.0 is the latest stable release, published 2026-12-18. ' + 'detail '.repeat(50),
        }],
        trail: [
          { backend: 'ddg', query: 'widget release notes', outcome: 'ok' },
          { backend: 'page-read', query: 'https://blocked.example.com/a', outcome: 'failed (403 blocked) moved to next source' },
        ],
      },
    });
    const fetchResult = 'HTTP 200 https://docs.example.com/widget · Fetched: 2026-12-23T00:00:01.000Z · source: https://docs.example.com/widget · Source date: 2026-12-19\n' +
      'Widget 4.2.0 requires Android 14 or newer. This is the full product specification.\n[trimmed: showed 60/500 chars; summary: Widget 4.2.0 requires Android 14 or newer.; truncated, 440 more characters]';
    await recordWebFetchEvidence({ root, runId, url: 'https://docs.example.com/widget', result: fetchResult });
    await recordWebFetchEvidence({
      root, runId, url: 'https://paywall.example.com/b',
      result: 'HTTP 200 https://paywall.example.com/b returned a paywall or login wall (no readable text)',
    });
    const answer = 'According to https://widget.example.com/releases, "Widget 4.2.0 is the latest stable release, published 2026-12-18." ' +
      'The docs at https://docs.example.com/widget confirm "Widget 4.2.0 requires Android 14 or newer."';
    await recordWebAnswerEvidence({ root, runId, text: answer });

    const file = webEvidenceFile(root, runId);
    assert.equal(file, path.join(root, '.termux-code', 'runs', runId, 'web-evidence.json'));
    const evidence = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(evidence.runId, runId);
    const readBack = await readWebEvidence(root, { runId });
    assert.equal(readBack.queries.length, 1);
    assert.equal(readBack.queries[0].query, 'widget release notes');
    assert.equal(readBack.queries[0].ok, true);
    assert.ok(readBack.queries[0].variants.includes('widget release'));
    assert.ok(readBack.queries[0].trail.length >= 2);

    const urls = readBack.urls;
    assert.ok(urls.some((u) => u.url === 'https://widget.example.com/releases' && u.status === 'fetched' && u.sourceDate === '2026-12-18'));
    assert.ok(urls.some((u) => u.url === 'https://docs.example.com/widget' && u.status === 'fetched' && u.trimmed === true));
    assert.ok(urls.some((u) => u.url === 'https://blocked.example.com/a' && u.status === 'skipped' && /403/.test(u.reason)));
    assert.ok(urls.some((u) => u.url === 'https://paywall.example.com/b' && u.status === 'skipped' && /paywall/i.test(u.reason)));

    assert.ok(readBack.usedPassages.length >= 2);
    const usedA = readBack.usedPassages.find((p) => p.url === 'https://widget.example.com/releases');
    assert.ok(usedA);
    assert.match(usedA.passage, /latest stable release/);
    const usedB = readBack.usedPassages.find((p) => p.url === 'https://docs.example.com/widget');
    assert.ok(usedB);
    assert.match(usedB.passage, /Android 14 or newer/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a cache hit is marked and the page is not fetched twice within the run', async () => {
  const root = await tempRoot();
  try {
    let pageFetches = 0;
    const fetchImpl = async (url) => {
      pageFetches += 1;
      return pageResponse(url, 'Cached page body with enough text to keep. '.repeat(40), 'text/plain');
    };
    const ctx = { root, fetchImpl, webBudget: { class: 'small', pageChars: 3000, searchMaxChars: 8000, fetchLimit: 3000 } };
    const first = await runTool('fetch_url', { url: 'https://cache.example.com/page' }, ctx);
    assert.equal(pageFetches, 1);
    assert.ok(!first.includes('[cached:'));
    await recordWebFetchEvidence({ root, runId: 'run-cache', url: 'https://cache.example.com/page', result: first });

    const second = await runTool('fetch_url', { url: 'https://cache.example.com/page' }, ctx);
    assert.equal(pageFetches, 1, 'cache hit must not fetch the page again');
    assert.match(second, /\[cached: unchanged since last read this turn\]/);
    await recordWebFetchEvidence({ root, runId: 'run-cache', url: 'https://cache.example.com/page', result: second, cached: true });

    const evidence = await readWebEvidence(root, { runId: 'run-cache' });
    const entry = evidence.urls.find((u) => u.url === 'https://cache.example.com/page');
    assert.ok(entry);
    assert.equal(entry.cached, true);
    assert.ok(evidence.cacheHits >= 1);
    assert.equal(evidence.urls.filter((u) => u.url === 'https://cache.example.com/page').length, 1);

    // web_search cache hit is marked in the evidence query entry too.
    let searchFetches = 0;
    const searchFetch = async () => {
      searchFetches += 1;
      return new Response('<a class="result__a" href="https://cache.example.com/page">Cached page</a><a class="result__snippet">Cached snippet.</a>',
        { status: 200, headers: { 'content-type': 'text/html' } });
    };
    resetSearchState();
    const sctx = { root, fetchImpl: searchFetch, webBudget: { class: 'small', pageChars: 3000, searchMaxChars: 8000, fetchLimit: 3000 } };
    const s1 = await runTool('web_search', { query: 'cached page' }, sctx);
    assert.ok(searchFetches >= 1);
    await recordWebSearchEvidence({ root, runId: 'run-cache', query: 'cached page', result: s1, status: { ok: true, fetched: [], trail: [], variants: [], tried: [], failures: [] } });
    const s2 = await runTool('web_search', { query: 'cached page' }, sctx);
    assert.match(s2, /\[cached: unchanged since last read this turn\]/);
    await recordWebSearchEvidence({ root, runId: 'run-cache', query: 'cached page', result: s2, cached: true, status: { ok: true, fetched: [], trail: [], variants: [], tried: [], failures: [] } });
    const ev2 = await readWebEvidence(root, { runId: 'run-cache' });
    const q = ev2.queries.find((x) => x.query === 'cached page');
    assert.ok(q);
    assert.equal(q.cached, true);
    assert.ok(ev2.cacheHits >= 2);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
