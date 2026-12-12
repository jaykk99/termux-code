import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ddgSearch, fetchUrlText, readPageText, isSearchSuccess, SAVE_FETCH_CHARS } from '../lib/web.mjs';

test('bounds slow web response bodies after headers arrive', async () => {
  const fetchImpl = async (_url, { signal }) => ({
    status: 200, ok: true,
    text: () => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }),
  });
  await assert.rejects(readPageText('https://example.com', { fetchImpl, timeoutMs: 20 }), /timed out/i);
  assert.match(await ddgSearch('sample documentation', { fetchImpl, timeoutMs: 20 }), /failed.*timed out/i);
});

test('reports search verification and rate limits as failures, not empty results', async () => {
  let count = 0;
  const fetchImpl = async () => {
    count++;
    return new Response('<form class="anomaly-modal">Verify you are human</form>', { status: 202 });
  };
  assert.match(await ddgSearch('sample documentation', { fetchImpl }), /failed.*verification page.*HTTP 202/i);
  // Every backend was tried before giving up: one provider's
  // verification page must not kill research (Dec 11 T4 failures).
  assert.equal(count, 3);
  const throttled = async () => new Response('retry later', { status: 429 });
  assert.match(await ddgSearch('sample documentation', { fetchImpl: throttled }), /failed.*HTTP 429/i);
});

test('keeps ordinary public search results working', async () => {
  const fetchImpl = async () => new Response(
    '<a class="result__a" href="https://example.com/docs">Example documentation</a>' +
    '<a class="result__snippet">Reference summary</a>',
  );
  assert.match(await ddgSearch('sample documentation', { fetchImpl }), /Example documentation[\s\S]*https:\/\/example.com\/docs/);
});

test('SAVE_FETCH_CHARS is the fetch clip for save-destined work', () => {
  assert.equal(SAVE_FETCH_CHARS, 20000);
});

test('fetchUrlText honours a larger limit end to end (save-destined fetch)', async () => {
  // A long guide: 28,000 chars of plain text ('section text. ' is 14 chars).
  // The default 8000-char clip truncates it before the model can cite or
  // save it; a save-destined fetch with SAVE_FETCH_CHARS must return more
  // than 8000 chars.
  const body = 'section text. '.repeat(2000); // 28,000 chars
  assert.equal(body.length, 28000);
  const fetchImpl = async () => ({
    status: 200, ok: true, url: 'https://example.com/guide',
    headers: { get: () => 'text/plain' },
    text: async () => body,
  });
  const clipped = await fetchUrlText('https://example.com/guide', { fetchImpl });
  assert.ok(clipped.length > 8000, `default clip returned ${clipped.length} chars`);
  assert.ok(clipped.length < 9000, `default clip must stay near 8000, got ${clipped.length}`);
  assert.match(clipped, /truncated/);
  const saved = await fetchUrlText('https://example.com/guide', { fetchImpl, limit: SAVE_FETCH_CHARS });
  assert.ok(saved.length > 8000, `save fetch returned only ${saved.length} chars`);
  assert.ok(saved.length > clipped.length, 'a larger limit must return more than the default clip');
  assert.ok(saved.length < 21000, `save fetch must stay near ${SAVE_FETCH_CHARS}, got ${saved.length}`);
  assert.match(saved, /truncated, 8034 more characters/);
  assert.ok(saved.includes(body.slice(9000, 9010)), 'the save fetch keeps text the default clip drops');
});

test('fetchUrlText keeps the 8000-char default for ordinary reads', async () => {
  const body = 'x'.repeat(20000);
  const fetchImpl = async () => ({
    status: 200, ok: true, url: 'https://example.com/page',
    headers: { get: () => 'text/plain' },
    text: async () => body,
  });
  const out = await fetchUrlText('https://example.com/page', { fetchImpl });
  assert.ok(out.length < 9000, `ordinary fetch must stay near 8000, got ${out.length}`);
  assert.match(out, /truncated/);
});

test('search falls back to Bing when DuckDuckGo challenges, then to Lite', async () => {
  const bingHtml =
    '<li class="b_algo"><div class="b_algoheader">' +
    '<a href="https://docs.coingecko.com/reference/simple-price"><h2>Coin <strong>Price</strong> - CoinGecko API Documentation</h2></a></div>' +
    '<div class="b_caption"><p class="b_lineclamp3">Prices by coin ids.</p></div></li>';
  const fetchImpl = async (url) => {
    if (String(url).includes('html.duckduckgo.com')) {
      return new Response('<form class="anomaly-modal">Verify you are human</form>', { status: 202 });
    }
    if (String(url).includes('bing.com')) return new Response(bingHtml);
    throw new Error('lite should not be reached');
  };
  const out = await ddgSearch('CoinGecko API simple price docs', { fetchImpl });
  assert.match(out, /Coin Price - CoinGecko API Documentation/);
  assert.match(out, /https:\/\/docs\.coingecko\.com\/reference\/simple-price/);
  assert.equal(isSearchSuccess(out), true);
});

test('search falls back to DuckDuckGo Lite when HTML and Bing fail', async () => {
  const liteHtml =
    "<a class='result-link' href='//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fdocs'>Example docs</a>" +
    "<td class='result-snippet'>Reference summary</td>";
  const fetchImpl = async (url) => {
    if (String(url).includes('lite.duckduckgo.com')) return new Response(liteHtml);
    return new Response('retry later', { status: 429 });
  };
  const out = await ddgSearch('sample documentation', { fetchImpl });
  assert.match(out, /Example docs[\s\S]*https:\/\/example\.com\/docs/);
});

test('isSearchSuccess counts results, not calls', async () => {
  assert.equal(isSearchSuccess('1. Title\n   https://example.com'), true);
  assert.equal(isSearchSuccess('web_search failed on every backend (DuckDuckGo: HTTP 429)'), false);
  assert.equal(isSearchSuccess('No results parsed. Try fetch_url on a known page instead.'), false);
});

test('fetch_url tries the reader when the direct read throws', async () => {
  const fetchImpl = async (url) => {
    if (String(url).startsWith('https://r.jina.ai/')) {
      return new Response('Title: Docs\nURL Source: https://example.com/docs\nMarkdown Content:\nReal docs text here, long enough to count as content.');
    }
    throw new Error('socket hang up');
  };
  const out = await fetchUrlText('https://example.com/docs', { fetchImpl });
  assert.match(out, /read via text reader/);
  assert.match(out, /Real docs text here/);
});
