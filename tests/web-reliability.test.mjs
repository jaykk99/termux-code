import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ddgSearch, fetchUrlText, readPageText, isSearchSuccess, isSearchUnavailable, searchStatus, searchEvents, resetSearchState, SAVE_FETCH_CHARS } from '../lib/web.mjs';
import { setUntrackable } from '../lib/untrackable.mjs';
import { isToolErrorResult } from '../lib/errors.mjs';
import { createStageFlow, recordStageEvidence, citationsInText } from '../lib/stage-flow.mjs';

test('bounds slow web response bodies after headers arrive', async () => {
  const fetchImpl = async (_url, { signal }) => ({
    status: 200, ok: true,
    text: () => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }),
  });
  await assert.rejects(readPageText('https://example.com', { fetchImpl, timeoutMs: 20 }), /timed out/i);
  assert.match(await ddgSearch('sample documentation', { fetchImpl, timeoutMs: 20 }), /Search unavailable.*timed out/i);
});

test('reports search verification and rate limits as failures, not empty results', async () => {
  let count = 0;
  const fetchImpl = async () => {
    count++;
    return new Response('<form class="anomaly-modal">Verify you are human</form>', { status: 202 });
  };
  const out = await ddgSearch('sample documentation', { fetchImpl });
  assert.match(out, /^Search unavailable for "sample documentation"/);
  assert.match(out, /verification page \(HTTP 202\)/);
  assert.match(out, /Continue the task/);
  assert.match(out, /do not invent sources or citations/);
  assert.equal(isSearchUnavailable(out), true);
  assert.equal(isSearchSuccess(out), false);
  // DDG + Bing + Stack Exchange + reader were tried; Lite/RSS share
  // a parked family with a walled sibling, so they are not re-hit.
  assert.equal(count, 4);
  assert.deepEqual(searchStatus().tried, ['DuckDuckGo', 'Bing', 'Stack Exchange', 'text reader']);
  // Same query again: cached gap, no re-walk, no loop.
  assert.equal(await ddgSearch('sample documentation', { fetchImpl }), out);
  assert.equal(count, 4);
  // A different query skips every parked route without a request.
  const again = await ddgSearch('another topic entirely', { fetchImpl });
  assert.match(again, /parked \(blocked earlier this session\)/);
  assert.equal(count, 4);
  resetSearchState();
  const throttled = async () => new Response('retry later', { status: 429 });
  assert.match(await ddgSearch('sample documentation', { fetchImpl: throttled }), /Search unavailable.*HTTP 429/i);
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
  assert.match(saved, /truncated, \d+ more characters/);
  assert.ok(saved.includes(body.slice(9000, 9010)), 'the save fetch keeps text the default clip drops');
});

test('fetchUrlText keeps table rows and link targets (release schedule class)', async () => {
  const body = '<html><body><p>Full details are available <a href="https://github.com/nodejs/release#release-schedule">on GitHub</a>.</p>' +
    '<table><tr><td>v 26</td><td>Lithium</td><td>Dec 17, 2026</td><td>LTS</td></tr>' +
    '<tr><td>v 22</td><td>Jod</td><td>Dec 07, 2026</td><td>LTS</td></tr></table></body></html>';
  const fetchImpl = async () => ({
    status: 200, ok: true, url: 'https://nodejs.org/en/about/releases/',
    headers: { get: () => 'text/html' },
    text: async () => body,
  });
  const out = await fetchUrlText('https://nodejs.org/en/about/releases/', { fetchImpl });
  assert.match(out, /v 26 \| Lithium \| Dec 17, 2026 \| LTS/);
  assert.match(out, /Links on this page:/);
  assert.match(out, /on GitHub: https:\/\/github\.com\/nodejs\/release#release-schedule/);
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
  assert.equal(isSearchSuccess('Search unavailable for "x": every route tried was blocked'), false);
  assert.equal(isSearchUnavailable('Search unavailable for "x"'), true);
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

test('DDG verification parks its family; Bing RSS still answers', async () => {
  resetSearchState();
  const calls = [];
  const rss = '<?xml version="1.0"?><rss><channel>' +
    '<item><title>CoinGecko API docs</title><link>https://docs.coingecko.com/reference/simple-price</link>' +
    '<description>Prices by coin ids.</description></item></channel></rss>';
  const fetchImpl = async (url) => {
    calls.push(String(url));
    if (String(url).includes('html.duckduckgo.com')) {
      return new Response('<form class="anomaly-modal">Verify you are human</form>', { status: 202 });
    }
    if (String(url).includes('format=rss')) return new Response(rss);
    if (String(url).includes('bing.com')) return new Response('retry later', { status: 429 });
    throw new Error(`unexpected route ${url}`);
  };
  const out = await ddgSearch('CoinGecko simple price', { fetchImpl });
  assert.match(out, /1\. \[primary\] CoinGecko API docs\n   https:\/\/docs\.coingecko\.com\/reference\/simple-price/);
  assert.equal(isSearchSuccess(out), true);
  assert.ok(!calls.some((u) => u.includes('lite.duckduckgo.com')), 'parked DDG family must not be re-hit via Lite');
  assert.equal(searchStatus().backend, 'Bing RSS');
  assert.ok(searchEvents().some((e) => e.type === 'route-blocked' && e.backend === 'DuckDuckGo'));
});

test('text reader route parses markdown results when general routes wall', async () => {
  resetSearchState();
  const readerMd = 'Title: x - Bing\n\nMarkdown Content:\n[Skip to content](https://www.bing.com/search?q=x#)\n' +
    '[CoinGecko API **docs**](https://www.bing.com/ck/a?!&&u=a1aHR0cHM6Ly9kb2NzLmNvaW5nZWNrby5jb20vcmVmZXJlbmNlL3NpbXBsZS1wcmljZQ&ntb=1)\n' +
    'Simple price endpoint reference for coin ids and currencies.\n' +
    '[Read more](https://www.bing.com/ck/a?!&&u=a1aHR0cHM6Ly9kb2NzLmNvaW5nZWNrby5jb20vcmVmZXJlbmNlL3NpbXBsZS1wcmljZQ&ntb=1)\n';
  const fetchImpl = async (url) => {
    if (String(url).startsWith('https://r.jina.ai/')) return new Response(readerMd);
    return new Response('<div>captcha — verify you are human</div>', { status: 202 });
  };
  const out = await ddgSearch('coingecko price endpoint', { fetchImpl });
  assert.match(out, /1\. \[primary\] CoinGecko API docs\n   https:\/\/docs\.coingecko\.com\/reference\/simple-price/);
  assert.doesNotMatch(out, /Read more|Skip to content/);
  assert.equal(searchStatus().backend, 'text reader');
});

test('topical site search answers a docs query; irrelevant MDN hits are dropped', async () => {
  resetSearchState();
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.includes('developer.mozilla.org')) {
      return Response.json({ documents: [{ title: 'Fetch API', mdn_url: '/en-US/docs/Web/API/Fetch_API', summary: 'Fetching resources.' }] });
    }
    if (u.includes('api.stackexchange.com')) {
      return Response.json({ items: [{ title: 'How to access the price on coingecko API?', link: 'https://stackoverflow.com/questions/1/x', is_answered: true, tags: ['coingecko'] }] });
    }
    return new Response('retry later', { status: 429 });
  };
  const out = await ddgSearch('coingecko api javascript docs', { fetchImpl });
  assert.match(out, /How to access the price on coingecko API\?/);
  assert.doesNotMatch(out, /Fetch API/);
  assert.equal(searchStatus().backend, 'Stack Exchange');
});

test('untrackable mode never hands the query to the text reader', async () => {
  resetSearchState();
  const calls = [];
  const fetchImpl = async (url) => { calls.push(String(url)); return new Response('down', { status: 503 }); };
  setUntrackable(true);
  try {
    const out = await ddgSearch('private topic', { fetchImpl });
    assert.match(out, /text reader: skipped in untrackable mode/);
  } finally {
    setUntrackable(false);
  }
  assert.ok(!calls.some((u) => u.includes('r.jina.ai')));
});

test('fail-closed proxy refusal stops the walk instead of repeating per backend', async () => {
  resetSearchState();
  let count = 0;
  const fetchImpl = async () => { count++; throw new Error('Proxy required (always mode) but none is configured. No direct call was made.'); };
  const out = await ddgSearch('anything at all', { fetchImpl });
  assert.match(out, /^Search unavailable/);
  assert.equal(count, 1);
});

test('all routes down: honest gap, no loop, scripted task still finishes', async () => {
  resetSearchState();
  let count = 0;
  const fetchImpl = async () => { count++; return new Response('verify you are human', { status: 202 }); };
  // Step 1-2 of the scripted task: search, every route walls.
  const out = await ddgSearch('latest widget release citations', { fetchImpl });
  assert.match(out, /^Search unavailable/);
  // Not a tool error: no error streak, the task is told to continue.
  assert.equal(isToolErrorResult(out), false);
  const afterFirst = count;
  // A repeat of the same search is answered from the recorded gap.
  assert.equal(await ddgSearch('latest widget release citations', { fetchImpl }), out);
  assert.equal(count, afterFirst);
  // The scripted model writes the deliverable with the gap stated;
  // the citation gate accepts that instead of forcing fake sources.
  const flow = createStageFlow('research the latest widget release with citations, save it as research.md', { outputFile: 'research.md' });
  recordStageEvidence(flow, { kind: 'search-unavailable', value: { query: 'latest widget release citations', tried: searchStatus().tried } });
  const deliverable = '# Widget\n\nKnown from prior knowledge. Search unavailable; no sources were retrieved, so current details are unverified.';
  assert.equal(citationsInText(flow, deliverable).ok, true);
  assert.deepEqual(searchStatus().tried, ['DuckDuckGo', 'Bing', 'text reader']);
});

test('a results page about captcha is results, not a wall; bad entities cannot crash decode', async () => {
  resetSearchState();
  const ddg = '<a class="result__a" href="https://example.com/captcha-guide">Captcha &#999999999; guide &#x110000;</a>' +
    '<a class="result__snippet" href="https://example.com/captcha-guide">How captcha verification works &#8212; explained.</a>';
  const out = await ddgSearch('captcha verification guide', { fetchImpl: async () => new Response(ddg) });
  assert.match(out, /1\. \[unknown\] Captcha guide/);
  assert.match(out, /How captcha verification works — explained\./);
  assert.equal(isSearchSuccess(out), true);
});

test('cached gap refreshes search status after an intervening success', async () => {
  resetSearchState();
  let calls = 0;
  const fetchImpl = async (url) => {
    calls++;
    if (String(url).includes('api.stackexchange.com')) {
      return Response.json({ items: [{ title: 'Widget API error fix', link: 'https://stackoverflow.com/questions/2/y', is_answered: true, tags: ['widget'] }] });
    }
    return new Response('verify you are human', { status: 202 });
  };
  const gap = await ddgSearch('blocked topic', { fetchImpl });
  assert.match(gap, /^Search unavailable/);
  const ok = await ddgSearch('widget api error', { fetchImpl });
  assert.match(ok, /Widget API error fix/);
  assert.equal(searchStatus().ok, true);
  const before = calls;
  assert.equal(await ddgSearch('blocked topic', { fetchImpl }), gap);
  assert.equal(calls, before, 'cached gap must not re-walk routes');
  assert.equal(searchStatus().ok, false);
  assert.equal(searchStatus().query, 'blocked topic');
  assert.deepEqual(searchStatus().tried, ['DuckDuckGo', 'Bing', 'text reader']);
});

test('Stack Exchange 400 throttle parks that backend; walk continues', async () => {
  resetSearchState();
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    if (String(url).includes('api.stackexchange.com')) {
      return Response.json({ error_id: 502, error_message: 'too many requests from this IP' }, { status: 400 });
    }
    if (String(url).startsWith('https://r.jina.ai/')) {
      return new Response('[Widget API docs](https://example.com/widget-api)\nWidget API reference and examples for developers.\n');
    }
    return new Response('verify you are human', { status: 202 });
  };
  const out = await ddgSearch('widget api error', { fetchImpl });
  assert.match(out, /1\. \[unknown\] Widget API docs/);
  assert.equal(searchStatus().backend, 'text reader');
  assert.ok(searchStatus().failures.some((f) => /Stack Exchange: HTTP 400 \(rate limited\)/.test(f)));
  const seCalls = calls.filter((u) => u.includes('api.stackexchange.com')).length;
  await ddgSearch('widget api timeout', { fetchImpl });
  assert.equal(calls.filter((u) => u.includes('api.stackexchange.com')).length, seCalls, 'throttled backend stays parked');
});
