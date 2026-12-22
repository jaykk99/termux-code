/**
 * Web search quality tests against a LOCAL fake web server (real HTTP,
 * not fake models): query rewriting, multi-query merge/dedupe, relevance
 * + freshness ranking, full top-page reads, blocked/paywall/timeout/empty
 * fallback with a written trail, source dates, citation accuracy and
 * "show the excerpt" checks.
 *
 * Run: node --test tests/web-search-quality.test.mjs
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  ddgSearch, fetchUrlText, searchStatus, resetSearchState,
  isSearchSuccess, isSearchUnavailable, rewriteSearchQueries, focusPageText,
} from '../lib/web.mjs';
import { rankSearchResults, normalizeDateValue, extractDateFromText } from '../lib/evidence.mjs';
import {
  checkCitations, sourceDateFromFetchResult, fetchedAtFromFetchResult,
  needsHowYouKnow, howYouKnowCheck, howYouKnowNudge, evidenceExcerptsFor,
} from '../lib/citations.mjs';
import {
  createStageFlow, recordStageEvidence, chatCitationsInText,
  chatHowYouKnowCheck, howYouKnowRequired,
} from '../lib/stage-flow.mjs';

let server;
let BASE;
const LONG = 'Detailed widget release information. '.repeat(80);

const PAGES = {
  '/page/release': {
    status: 200,
    html: `<!doctype html><html><head><meta property="article:published_time" content="2026-12-18T10:00:00Z"></head>` +
      `<body><h1>Widget release notes</h1><p>Widget 4.2.0 is the latest stable release, published 2026-12-18.</p><p>${LONG}</p></body></html>`,
  },
  '/page/blog': {
    status: 200,
    html: `<!doctype html><html><head><meta name="date" content="2024-01-01"></head>` +
      '<body><h1>Old widget blog</h1><p>An old blog post about widgets from 2024.</p></body></html>',
  },
  '/page/docs': {
    status: 200,
    html: `<!doctype html><html><head><meta name="date" content="2025-06-01"></head>` +
      '<body><h1>Widget documentation</h1><p>Widget reference documentation and API notes.</p></body></html>',
  },
  '/page/full': {
    status: 200,
    html: `<!doctype html><html><head><meta property="article:modified_time" content="2026-12-19T09:00:00Z"></head>` +
      '<body><h1>Widget product specification</h1><p>Widget 4.2.0 requires Android 14 or newer. This is the full product specification.</p></body></html>',
  },
  '/page/blocked': {
    status: 403,
    html: '<html><body><h1>Just a moment...</h1><p>Checking your browser before accessing the site.</p></body></html>',
  },
  '/page/paywall': {
    status: 200,
    html: '<html><body><h1>Premium widget report</h1><p>Subscribe to continue reading this article. Already a subscriber? Log in.</p></body></html>',
  },
};

const URL_TO_PATH = new Map([
  ['https://widget.example.com/releases', '/page/release'],
  ['https://medium.com/@x/widget-old', '/page/blog'],
  ['https://docs.example.com/widget', '/page/docs'],
  ['https://blocked.example.com/a', '/page/blocked'],
  ['https://paywall.example.com/b', '/page/paywall'],
  ['https://slow.example.com/c', '/page/slow'],
  ['https://good.example.com/d', '/page/full'],
]);

function ddgHtml(items) {
  return items.map((r) =>
    `<a class="result__a" href="${r.href}">${r.title}</a>` +
    `<a class="result__snippet">${r.snippet || ''}</a>`,
  ).join('');
}

function pagePathFor(url) {
  const clean = String(url).split('?')[0].split('#')[0];
  return URL_TO_PATH.get(clean) || null;
}

/** Fetch a page from the local server, keeping the requested public URL and handling abort. */
function fetchLocal(requestedUrl, path, signal) {
  return new Promise((resolve, reject) => {
    const req = http.get(`${BASE}${path}`, { signal }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        resolve({
          url: requestedUrl,
          status: res.statusCode,
          ok: res.statusCode >= 200 && res.statusCode < 300,
          headers: new Headers({ 'content-type': res.headers['content-type'] || 'text/html' }),
          text: async () => body,
        });
      });
    });
    req.on('error', reject);
  });
}

function makeFetchImpl({ search, empty = false, pagePath = pagePathFor } = {}) {
  return async (url, opts = {}) => {
    const u = String(url);
    const localPath = pagePath(u);
    if (localPath) return fetchLocal(u, localPath, opts.signal);
    if (empty) return new Response('<html><body>No results found.</body></html>', { status: 200 });
    if (u.startsWith('https://r.jina.ai/')) {
      return new Response('reader unavailable', { status: 503 });
    }
    if (u.startsWith('https://html.duckduckgo.com/html/')) {
      const q = new URL(u).searchParams.get('q') || '';
      return new Response(ddgHtml(search ? await search(q) : []), {
        status: 200, headers: { 'content-type': 'text/html' },
      });
    }
    // Other engines are not reached when DDG answers; if reached, fail closed.
    return new Response('engine unavailable', { status: 503 });
  };
}

before(async () => {
  server = http.createServer((req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (path === '/page/slow') {
      const timer = setTimeout(() => {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end('<html><body><h1>Slow widget page</h1><p>Slow page content never arrives in time.</p></body></html>');
      }, 300);
      req.on('close', () => clearTimeout(timer));
      return;
    }
    const page = PAGES[path];
    if (!page) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found');
      return;
    }
    res.writeHead(page.status, { 'content-type': 'text/html' });
    res.end(page.html);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  BASE = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
});

test('rewriteSearchQueries makes 2-3 useful phrasings and strips question filler', () => {
  const phrasings = rewriteSearchQueries('What is the latest stable Python 3 version?');
  assert.ok(phrasings.length >= 2 && phrasings.length <= 3, JSON.stringify(phrasings));
  assert.equal(phrasings[0], 'What is the latest stable Python 3 version?');
  assert.ok(phrasings.some((p) => /Python 3 version/.test(p)));
  assert.ok(phrasings.some((p) => /site:python\.org/.test(p)));
  assert.deepEqual(rewriteSearchQueries(''), []);
  const generic = rewriteSearchQueries('sample documentation');
  assert.ok(generic.length >= 2);
  assert.equal(new Set(generic.map((s) => s.toLowerCase())).size, generic.length);
});

test('ranking rewards relevance and freshness, primary source wins on ties', () => {
  const now = Date.parse('2026-12-20T00:00:00Z');
  assert.equal(normalizeDateValue('2026-12-18T10:00:00Z', { now }), '2026-12-18');
  assert.equal(normalizeDateValue('December 17, 2026', { now }), '2026-12-17');
  // Month-precision dates are used by RFC/standards pages.
  assert.equal(normalizeDateValue('2022-06', { now }), '2022-06-01');
  assert.equal(extractDateFromText('released 2026-12-15', { now }), '2026-12-15');
  const ranked = rankSearchResults([
    { title: 'Node.js old release', href: 'https://nodejs.org/en/blog/release/v20', snippet: 'Node.js LTS', date: '2024-01-01' },
    { title: 'Node.js new release', href: 'https://nodejs.org/en/blog/release/v26', snippet: 'Node.js LTS', date: '2026-12-15' },
    { title: 'Random blog', href: 'https://medium.com/@x/cats', snippet: 'Node.js and cats' },
  ], 'latest Node.js release', { now });
  assert.equal(ranked[0].title, 'Node.js new release');
  assert.ok(ranked[0].freshness > ranked[1].freshness);
  assert.equal(ranked[0].sourceClass, 'primary');
  assert.equal(ranked[2].sourceClass, 'secondary');
});

test('multi-query search merges, dedupes canonical URLs, ranks fresh primary and reads top pages in full', async () => {
  resetSearchState();
  const fetchImpl = makeFetchImpl({
    search(q) {
      const lower = q.toLowerCase();
      if (lower.startsWith('what is')) {
        return [
          { href: 'https://medium.com/@x/widget-old', title: 'Old widget blog', snippet: 'Widget tips from an old blog' },
          { href: 'https://docs.example.com/widget', title: 'Widget documentation', snippet: 'Widget documentation' },
        ];
      }
      if (lower.includes('official')) {
        return [
          { href: 'https://widget.example.com/releases?utm_source=newsletter', title: 'Widget release notes', snippet: 'Widget 4.2.0 latest release notes' },
        ];
      }
      return [
        { href: 'https://widget.example.com/releases', title: 'Widget release notes', snippet: 'Widget 4.2.0 latest release notes' },
        { href: 'https://medium.com/@x/widget-old', title: 'Old widget blog', snippet: 'Widget tips from an old blog' },
      ];
    },
  });
  const out = await ddgSearch('What is the latest widget release notes?', {
    fetchImpl, readTop: 2, readTimeoutMs: 2000,
  });
  const status = searchStatus();
  assert.equal(isSearchSuccess(out), true);
  assert.ok(status.variants.length >= 2 && status.variants.length <= 3);
  // Canonical URL dedupe: utm variant is the same page, listed once in the result list.
  const resultList = out.split('Fetched top sources')[0];
  const releaseLines = resultList.split('\n').filter((line) => line.trim() === 'https://widget.example.com/releases');
  assert.equal(releaseLines.length, 1, resultList);
  assert.ok(!resultList.includes('utm_source=newsletter'));
  // Fresh primary release page ranks above the old secondary blog.
  assert.ok(out.indexOf('1. [primary] Widget release notes') >= 0, out.slice(0, 800));
  assert.ok(out.indexOf('[primary] Widget release notes') < out.indexOf('[secondary] Old widget blog'));
  // Top pages were read in full (not just snippets), with source date and fetched time.
  assert.equal(status.fetched[0].url, 'https://widget.example.com/releases');
  assert.equal(status.fetched[0].sourceDate, '2026-12-18');
  assert.match(out, /Fetched top sources \(read in full/);
  assert.match(out, /Widget 4\.2\.0 is the latest stable release, published 2026-12-18\./);
  assert.match(out, new RegExp(LONG.slice(0, 80).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.match(out, /source date: 2026-12-18/);
  assert.match(out, /fetched: \d{4}-\d{2}-\d{2}T/);
  assert.ok(status.trail.some((t) => t.backend === 'page-read' && /fetched \d+ chars/.test(t.outcome)));
});

test('blocked, paywalled and timed-out pages fall through to the next source with a trail', async () => {
  resetSearchState();
  const items = [
    { href: 'https://blocked.example.com/a', title: 'Widget release data blocked', snippet: 'Widget release data' },
    { href: 'https://paywall.example.com/b', title: 'Widget release data paywall', snippet: 'Widget release data' },
    { href: 'https://slow.example.com/c', title: 'Widget release data timeout', snippet: 'Widget release data' },
    { href: 'https://good.example.com/d', title: 'Widget release data good', snippet: 'Widget release data' },
  ];
  const fetchImpl = makeFetchImpl({ search: () => items });
  const out = await ddgSearch('widget release data', {
    fetchImpl, readTop: 2, readTimeoutMs: 40,
  });
  const status = searchStatus();
  assert.equal(isSearchSuccess(out), true);
  assert.equal(status.fetched.length, 1);
  assert.equal(status.fetched[0].url, 'https://good.example.com/d');
  assert.match(out, /Widget 4\.2\.0 requires Android 14 or newer\. This is the full product specification\./);
  assert.match(out, /source date: 2026-12-19/);
  const trailText = out.split('Search trail')[1] || '';
  assert.match(trailText, /blocked\(?\/?empty\)?|blocked\/empty|failed \(blocked/);
  assert.match(trailText, /paywall/);
  assert.match(trailText, /timeout/);
  assert.match(trailText, /moved to next source/);
  assert.ok(status.trail.filter((t) => /failed/.test(t.outcome)).length >= 3, JSON.stringify(status.trail));
});

test('very long pages keep the opening plus the passages that match the query', () => {
  const filler = 'Header navigation and unrelated archive text. '.repeat(300);
  const answer = 'The 404 (Not Found) status code indicates the origin server did not find a current representation for the target resource.';
  const long = `${filler}${'Unrelated archive entries. '.repeat(400)}${answer}${'Footer navigation. '.repeat(300)}`;
  const focused = focusPageText(long, 'RFC 9110 HTTP 404 Not Found status code', 4000);
  assert.ok(focused.length <= 4100);
  assert.match(focused, /Page is \d+ chars; opening \+ \d+ relevant passage/);
  assert.ok(focused.includes(answer));
  assert.ok(focused.includes('Header navigation'));
});

test('a reader CAPTCHA wall is a blocked page, not returned as content', async () => {
  const fetchImpl = async (url) => {
    if (String(url).startsWith('https://r.jina.ai/')) {
      return new Response('Warning: This page maybe requiring CAPTCHA. Verifying you are human. This may take a few seconds.', { status: 200 });
    }
    return new Response('<html><body><h1>Forbidden</h1></body></html>', { status: 403 });
  };
  const out = await fetchUrlText('https://blocked.example.com/a', { fetchImpl, timeoutMs: 1000 });
  assert.match(out, /no readable text/i);
  assert.match(out, /text reader returned a bot check/);
  assert.doesNotMatch(out, /Verifying you are human/);
});

test('fetch_url reports a paywall and a bot wall plainly, with what was tried', async () => {
  resetSearchState();
  const fetchImpl = makeFetchImpl({ search: () => [] });
  const paywalled = await fetchUrlText('https://paywall.example.com/b', { fetchImpl, timeoutMs: 1000 });
  assert.match(paywalled, /paywall or login wall/i);
  assert.match(paywalled, /Do not cite this page as support/);
  const blocked = await fetchUrlText('https://blocked.example.com/a', { fetchImpl, timeoutMs: 1000 });
  assert.match(blocked, /no readable text/i);
  assert.match(blocked, /Tried: direct read -> text reader: HTTP 503/);
});

test('empty results from every phrasing and route say plainly that nothing good was found + trail', async () => {
  resetSearchState();
  const fetchImpl = makeFetchImpl({ empty: true });
  const out = await ddgSearch('zzzqx unfindable gadget', { fetchImpl, readTop: 2 });
  assert.equal(isSearchUnavailable(out), true);
  assert.equal(isSearchSuccess(out), false);
  assert.match(out, /^Search unavailable for "zzzqx unfindable gadget": no good results were found/);
  assert.match(out, /No usable sources were retrieved/);
  assert.match(out, /do not invent sources or citations/);
  assert.match(out, /Search trail:/);
  assert.match(out, /zzzqx unfindable gadget/);
  assert.match(out, /no results parsed/);
  const status = searchStatus();
  assert.equal(status.ok, false);
  assert.equal(status.fetched.length, 0);
  assert.ok(status.variants.length >= 2);
  assert.ok(status.tried.includes('DuckDuckGo'));
});

test('small-route web_search output fits the budget while keeping URL/date headers and the failure trail', async () => {
  resetSearchState();
  const items = [
    { href: 'https://blocked.example.com/a', title: 'Widget release data blocked', snippet: 'Widget release data' },
    { href: 'https://paywall.example.com/b', title: 'Widget release data paywall', snippet: 'Widget release data' },
    { href: 'https://slow.example.com/c', title: 'Widget release data timeout', snippet: 'Widget release data' },
    { href: 'https://good.example.com/d', title: 'Widget release data good', snippet: 'Widget release data' },
  ];
  // A page long enough to exceed the small-route per-page cap.
  const bigPage = '<html><body><h1>Widget release details</h1><p>' + ('Widget release notes and details. '.repeat(400)) + '</p></body></html>';
  const fetchImpl = async (url, opts = {}) => {
    const u = String(url);
    if (u.includes('good.example.com')) {
      return { url: u, status: 200, ok: true, headers: new Headers({ 'content-type': 'text/html' }), text: async () => bigPage };
    }
    if (u.includes('blocked.example.com')) {
      return { url: u, status: 403, ok: false, headers: new Headers({ 'content-type': 'text/html' }), text: async () => '<h1>Forbidden</h1>' };
    }
    if (u.includes('paywall.example.com')) {
      return { url: u, status: 200, ok: true, headers: new Headers({ 'content-type': 'text/html' }), text: async () => '<h1>Premium</h1><p>Subscribe to continue reading this article.</p>' };
    }
    if (u.includes('slow.example.com')) return fetchLocal(u, '/page/slow', opts.signal);
    if (u.startsWith('https://html.duckduckgo.com/html/')) {
      return new Response(ddgHtml(items), { status: 200, headers: { 'content-type': 'text/html' } });
    }
    return new Response('unavailable', { status: 503 });
  };
  const maxChars = 5000;
  const out = await ddgSearch('widget release data', { fetchImpl, readTop: 1, readTimeoutMs: 40, maxChars });
  assert.ok(out.length <= maxChars, `output fits small route (${out.length} <= ${maxChars})`);
  assert.match(out, /\[1\] https:\/\/good\.example\.com\/d/);
  assert.match(out, /source date: not stated \(fetched \d{4}-\d{2}-\d{2}\) · fetched: \d{4}-\d{2}-\d{2}T/);
  assert.match(out, /Widget release details/);
  assert.match(out, /Search trail \(route\/page failures and fallbacks\):/);
  assert.match(out, /blocked/);
  assert.match(out, /paywall/);
  assert.match(out, /timeout/);
  assert.match(out, /moved to next source/);
});

test('fetched source date, citation accuracy and "how do you know" excerpt checks', async () => {
  resetSearchState();
  const fetchImpl = makeFetchImpl({ search: () => [] });
  const page = await fetchUrlText('https://widget.example.com/releases', { fetchImpl, timeoutMs: 1000 });
  assert.match(page, /^HTTP 200 https:\/\/widget\.example\.com\/releases /);
  assert.match(page, /Source date: 2026-12-18/);
  assert.equal(sourceDateFromFetchResult(page), '2026-12-18');
  assert.match(fetchedAtFromFetchResult(page), /^\d{4}-\d{2}-\d{2}T/);
  const body = page.split('\n').slice(1).join('\n');
  assert.match(body, /Widget 4\.2\.0 is the latest stable release/);
  const url = 'https://widget.example.com/releases';
  const fetched = [{ url, text: body, sourceDate: '2026-12-18' }];

  const good = 'Widget 4.2.0 is the latest stable release (source: https://widget.example.com/releases, source date: 2026-12-18).';
  const goodCheck = checkCitations(fetched, good);
  assert.equal(goodCheck.ok, true, JSON.stringify({ span: goodCheck.spanIssues, date: goodCheck.dateIssues }));

  // Missing source date fails.
  const undated = 'Widget 4.2.0 is the latest stable release (source: https://widget.example.com/releases).';
  const undatedCheck = checkCitations(fetched, undated);
  assert.equal(undatedCheck.ok, false);
  assert.ok(undatedCheck.dateIssues.some((i) => i.kind === 'undated-citation' && i.sourceDate === '2026-12-18'));

  // A fact the fetched page never states fails the span check.
  const wrongFact = 'Widget 9.9.9 is the latest stable release (source: https://widget.example.com/releases, source date: 2026-12-18).';
  const wrongCheck = checkCitations(fetched, wrongFact);
  assert.equal(wrongCheck.ok, false);
  assert.ok(wrongCheck.spanIssues.some((i) => i.kind === 'unsupported-citation-span' && i.token === '9.9.9'));

  // "How do you know?" must show a verbatim excerpt + URL + date.
  assert.equal(needsHowYouKnow('How do you know widget 4.2.0 is the latest release?'), true);
  const excerpts = evidenceExcerptsFor('How do you know widget 4.2.0 is the latest release?', fetched);
  assert.ok(excerpts.length >= 1);
  assert.ok(excerpts[0].excerpt.includes('Widget 4.2.0 is the latest stable release'));
  const shown = 'The page says: "Widget 4.2.0 is the latest stable release, published 2026-12-18." — ' +
    'https://widget.example.com/releases (source date: 2026-12-18).';
  const shownCheck = howYouKnowCheck('How do you know widget 4.2.0 is the latest release?', shown, fetched);
  assert.equal(shownCheck.ok, true, JSON.stringify(shownCheck.issues));
  const hidden = 'Widget 4.2.0 is the latest stable release (https://widget.example.com/releases, source date: 2026-12-18).';
  const hiddenCheck = howYouKnowCheck('How do you know widget 4.2.0 is the latest release?', hidden, fetched);
  assert.equal(hiddenCheck.ok, false);
  assert.ok(hiddenCheck.issues.some((i) => i.kind === 'missing-excerpt'));
  assert.match(howYouKnowNudge(hiddenCheck), /Verbatim excerpts from fetched sources/);
  assert.match(howYouKnowNudge(hiddenCheck), /Widget 4\.2\.0 is the latest stable release/);

  // Flow integration: dated fetched source enforces citation date and excerpt.
  const flow = createStageFlow('How do you know the latest widget release version?');
  recordStageEvidence(flow, { kind: 'fetched', value: fetched[0] });
  assert.equal(chatHowYouKnowCheck(flow, hidden).ok, false);
  assert.equal(chatHowYouKnowCheck(flow, shown).ok, true, JSON.stringify(chatHowYouKnowCheck(flow, shown).issues));
  const flowUndated = chatCitationsInText(flow, undated);
  assert.equal(flowUndated.ok, false);
  assert.ok(flowUndated.dateIssues.some((i) => i.kind === 'undated-citation'));
  assert.equal(chatCitationsInText(flow, good).ok, true);
  assert.equal(howYouKnowRequired(flow), true);
  assert.equal(howYouKnowRequired(createStageFlow('What is the latest widget release version?')), false);
});
