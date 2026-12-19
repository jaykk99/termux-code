/**
 * Citation evidence bypass suite (audit 2026-12-16 item 2):
 * utm variants, same-domain pair, redirect final URL, 1-of-many
 * cited, chat-only current facts. Each used to pass or go ungated.
 * Run: node --test tests/citations.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  canonicalizeUrl, registrableDomain, distinctDomains, citedUrlsInText,
  checkCitations, finalUrlFromFetchResult, isDocsUrl, citationNudge,
} from '../lib/citations.mjs';
import {
  createStageFlow, recordStageEvidence, citationsInText,
  chatCitationsRequired, chatCitationsInText,
} from '../lib/stage-flow.mjs';
import { fetchUrlText } from '../lib/web.mjs';

const researchFlow = () =>
  createStageFlow('research the latest release with citations, save it as research.md', { outputFile: 'research.md' });
const fetched = (flow, ...urls) => {
  for (const url of urls) recordStageEvidence(flow, { kind: 'fetched', value: url });
  return flow;
};

test('canonicalizeUrl strips tracking/fragment, folds slash, scheme, www, port', () => {
  assert.equal(
    canonicalizeUrl('http://www.Example.com:80/guide/?utm_source=x&b=2&a=1&fbclid=z#section'),
    'https://example.com/guide?a=1&b=2',
  );
  assert.equal(canonicalizeUrl('https://example.com/'), 'https://example.com');
  assert.equal(canonicalizeUrl('nodejs.org/en/learn/'), 'https://nodejs.org/en/learn');
  assert.equal(canonicalizeUrl('http://localhost:8000/health/'), 'http://localhost:8000/health');
  assert.equal(canonicalizeUrl('https://user:secret@example.com/a'), 'https://example.com/a');
  assert.equal(canonicalizeUrl('ftp://example.com/a'), '');
  assert.equal(canonicalizeUrl('not a url'), '');
  // Meaningful params survive; only tracking is stripped.
  assert.equal(canonicalizeUrl('https://example.com/search?q=node&utm_medium=x'), 'https://example.com/search?q=node');
});

test('registrableDomain folds subdomains and two-label suffixes', () => {
  assert.equal(registrableDomain('https://docs.python.org/3/library/'), 'python.org');
  assert.equal(registrableDomain('https://www.bbc.co.uk/news'), 'bbc.co.uk');
  assert.equal(registrableDomain('https://a.b.example.com/x'), 'example.com');
  assert.deepEqual(
    distinctDomains(['https://docs.a.com/x', 'https://blog.a.com/y', 'https://b.org/z']),
    ['a.com', 'b.org'],
  );
});

test('bypass: utm/trailing-slash/http variants are one fetched source', () => {
  const flow = fetched(researchFlow(),
    'https://example.com/guide?utm_source=news',
    'http://www.example.com/guide/',
    'https://example.com/guide#top',
  );
  assert.deepEqual(flow.fetchedUrls, ['https://example.com/guide']);
  assert.deepEqual(distinctDomains(flow.fetchedUrls), ['example.com']);
});

test('bypass: same-domain pair is one independent domain, bar is min(2, 1)', () => {
  const flow = fetched(researchFlow(),
    'https://nodejs.org/en/learn',
    'https://nodejs.org/api/timers.html',
  );
  const one = citationsInText(flow, 'Sources: https://nodejs.org/en/learn');
  assert.equal(one.requiredDomains, 1);
  assert.equal(one.ok, true);
  assert.deepEqual(one.citedDomains, ['nodejs.org']);
});

test('bypass: 1-of-many cited fails when fetched spans 2+ domains', () => {
  const flow = fetched(researchFlow(),
    'https://a.com/one', 'https://b.com/two', 'https://c.com/three',
    'https://d.com/four', 'https://e.com/five',
  );
  const check = citationsInText(flow, 'Sources: https://a.com/one');
  assert.equal(check.requiredDomains, 2);
  assert.equal(check.ok, false);
  assert.deepEqual(check.missingDomains, ['b.com', 'c.com', 'd.com', 'e.com']);
  // Nudge lists every missing domain and URL, not truncated to 3.
  const nudge = citationNudge(check);
  for (const missing of check.missing) assert.ok(nudge.includes(missing), `nudge lists ${missing}`);
  for (const domain of check.missingDomains) assert.ok(nudge.includes(domain), `nudge lists ${domain}`);
  const two = citationsInText(flow, 'Sources: https://a.com/one and b.com/two');
  assert.equal(two.ok, true);
});

test('bypass: substring lookalikes do not cite the fetched page', () => {
  const flow = fetched(researchFlow(), 'https://example.com/guide', 'https://other.org/page');
  for (const text of [
    'Sources: https://example.com.evil.com/guide https://other.org/page',
    'Sources: https://evil.com/?next=https://example.com/guide https://other.org/page',
    'Sources: https://example.com https://other.org/page',
  ]) {
    assert.equal(citationsInText(flow, text).ok, false, text);
  }
  // Tracking-param variant of the exact fetched page does cite it.
  assert.equal(
    citationsInText(flow, 'Sources: http://www.example.com/guide/?utm_source=x, other.org/page').ok,
    true,
  );
});

test('bypass: redirect final URL is the evidence, requested URL is not', () => {
  const result = 'HTTP 200 https://docs.example.com/final-guide (read via text reader — the page needs JavaScript)\nBody text.';
  assert.equal(
    finalUrlFromFetchResult(result, 'https://example.com/old?utm_source=x'),
    'https://docs.example.com/final-guide',
  );
  const flow = fetched(researchFlow(), finalUrlFromFetchResult(result, 'https://example.com/old'));
  assert.deepEqual(flow.fetchedUrls, ['https://docs.example.com/final-guide']);
  assert.equal(citationsInText(flow, 'Sources: https://docs.example.com/final-guide').ok, true);
  assert.equal(citationsInText(flow, 'Sources: https://example.com/old').ok, false);
  // No header URL: fall back to the requested URL, canonicalized.
  assert.equal(finalUrlFromFetchResult('no header', 'http://example.com/a/?utm_source=x'), 'https://example.com/a');
});

test('reader route reports its final URL in the fetch header', async () => {
  const fetchImpl = async (url) => {
    if (String(url).startsWith('https://r.jina.ai/')) {
      return new Response('Title: Guide\nURL Source: https://docs.example.com/final\nMarkdown Content:\nReal guide text, long enough to count as content.');
    }
    throw new Error('socket hang up');
  };
  const out = await fetchUrlText('https://example.com/old', { fetchImpl });
  assert.match(out, /^HTTP 200 https:\/\/docs\.example\.com\/final /);
  assert.equal(finalUrlFromFetchResult(out, 'https://example.com/old'), 'https://docs.example.com/final');
});

test('chat current-facts: at least 1 fetched URL cited; plain chat ungated', () => {
  const chat = createStageFlow('what is the latest Node.js version?');
  assert.equal(chatCitationsRequired(chat), true);
  // Nothing fetched yet: uncited memory answer fails, nudge says fetch first.
  const none = chatCitationsInText(chat, 'The latest version is 99.');
  assert.equal(none.ok, false);
  assert.match(citationNudge(none, { target: 'answer' }), /fetch_url first/);
  fetched(chat, 'https://nodejs.org/en/download', 'https://example.com/notes');
  assert.equal(chatCitationsInText(chat, 'It is 99.').ok, false);
  assert.equal(chatCitationsInText(chat, 'It is 99 (https://nodejs.org/en/download).').ok, true);
  const nudge = citationNudge(chatCitationsInText(chat, 'It is 99.'), { target: 'answer' });
  assert.ok(nudge.includes('https://nodejs.org/en/download'));
  assert.ok(nudge.includes('https://example.com/notes'));

  const plain = createStageFlow('explain the event loop');
  assert.equal(chatCitationsRequired(plain), false);
  assert.equal(chatCitationsInText(plain, 'It runs callbacks.').ok, true);
  // Saved research is judged on the file, not double-gated on the summary.
  assert.equal(chatCitationsRequired(researchFlow()), false);
});

test('saved research with nothing fetched is never ok', () => {
  const check = citationsInText(researchFlow(), 'A report with invented numbers.');
  assert.equal(check.required, true);
  assert.equal(check.ok, false);
  assert.match(citationNudge(check), /two independent domains/);
});

test('isDocsUrl needs a docs host label or first path segment', () => {
  for (const url of [
    'https://docs.python.org/3/', 'https://developer.mozilla.org/en-US/docs/Web',
    'https://api.github.com/repos', 'https://nodejs.org/api/timers.html',
    'https://example.com/docs/guide',
  ]) assert.equal(isDocsUrl(url), true, url);
  for (const url of [
    'https://example.com/blog/docs-tips', 'https://example.com/apiary',
    'https://example.com/news/api-launch', 'https://blog.example.com/post',
  ]) assert.equal(isDocsUrl(url), false, url);
});

test('citedUrlsInText extracts canonical citations, deduped', () => {
  assert.deepEqual(
    citedUrlsInText('See [guide](https://example.com/guide/?utm_source=x) and example.com/guide.'),
    ['https://example.com/guide'],
  );
  assert.equal(checkCitations([], 'anything', { required: false }).ok, true);
});

test('search unavailable: honest gap passes, invented silence does not', () => {
  const flow = researchFlow();
  recordStageEvidence(flow, { kind: 'search-unavailable', value: { query: 'latest release', tried: ['DuckDuckGo', 'Bing'] } });
  // No fetched source exists to cite: stating the gap is the bar.
  assert.equal(citationsInText(flow, 'Findings from prior knowledge. Search unavailable; no sources were retrieved.').ok, true);
  const silent = citationsInText(flow, 'Findings presented as researched fact.');
  assert.equal(silent.ok, false);
  assert.equal(silent.searchUnavailable, true);
  const nudge = citationNudge(silent);
  assert.match(nudge, /nothing to cite/);
  assert.match(nudge, /do not invent sources or citations/);
  // Once a page was fetched directly, the normal citation bar returns.
  fetched(flow, 'https://example.com/guide');
  assert.equal(citationsInText(flow, 'Search unavailable; no sources were retrieved.').ok, false);
  assert.equal(citationsInText(flow, 'Guide: https://example.com/guide').ok, true);
});

test('chat answer with search unavailable states the gap instead of citing air', () => {
  const chat = createStageFlow('what is the latest Node.js version?');
  recordStageEvidence(chat, { kind: 'search-unavailable', value: { query: 'node version', tried: ['DuckDuckGo'] } });
  assert.equal(chatCitationsInText(chat, 'Search unavailable, so I could not verify the current version.').ok, true);
  assert.equal(chatCitationsInText(chat, 'It is 99.').ok, false);
});

/* ---- slice 2026-12-18: span support + Node LTS fast lane ---- */
import { findSupportingSpan, citationSpanIssues } from '../lib/citations.mjs';
import {
  parseNodeLtsIntent, parseNodeReleaseSchedule, selectCurrentLts,
  runNodeLtsFastLane, NODE_LTS_SOURCES,
} from '../lib/evidence.mjs';

test('span: exact quoted span states the token, equivalent date forms match', () => {
  const fetched = 'Release schedule: "v26": { "lts": "2026-10-28", "end": "2029-04-30", "codename": "Lithium" }';
  assert.match(findSupportingSpan(fetched, '2029-04-30'), /"end": "2029-04-30"/);
  assert.match(findSupportingSpan(fetched, 'April 30, 2029'), /2029-04-30/);
  assert.equal(findSupportingSpan(fetched, 'April 2026'), '');
  assert.equal(findSupportingSpan('port 2200 open', '22'), '', 'substring of a bigger number is not support');
});

test('span: cited URL with wrong facts fails even when domains pass', () => {
  const fetched = [{
    url: 'https://nodejs.org/en/about/previous-releases',
    text: 'Node.js 26 Lithium LTS end of life 2029-04-30',
  }, {
    url: 'https://endoflife.date/nodejs',
    text: 'cycle 26 eol 2029-04-30',
  }];
  const wrong = 'Current LTS version is 22, codename Iron, end of life April 2026.\n' +
    'Sources: https://nodejs.org/en/about/previous-releases https://endoflife.date/nodejs';
  const check = checkCitations(fetched, wrong);
  assert.equal(check.citedDomains.length, 2, 'domain bar passes');
  assert.equal(check.ok, false, 'span bar fails the wrong facts');
  assert.ok(check.spanIssues.some((i) => i.kind === 'unsupported-citation-span' && i.token === '22'));
  const right = 'Current LTS version is 26, end of life 2029-04-30.\n' +
    'Sources: https://nodejs.org/en/about/previous-releases https://endoflife.date/nodejs';
  const okCheck = checkCitations(fetched, right);
  assert.equal(okCheck.ok, true, JSON.stringify(okCheck.spanIssues));
  assert.ok(okCheck.supportedSpans.some((s) => s.token === '2029-04-30' && /Lithium/.test(s.span)));
  // Cited but never fetched: unverified by URL alone.
  const unfetched = citationSpanIssues('Current LTS version is 26.\nSources: https://example.com/never-read', fetched);
  assert.ok(unfetched.issues.some((i) => i.kind === 'cited-not-fetched'));
  // URL-only callers keep the old domain-only behaviour.
  assert.equal(checkCitations(['https://a.com/x'], 'Sources: https://a.com/x').ok, true);
});

const SCHEDULE = JSON.stringify({
  v22: { start: '2024-04-24', lts: '2024-10-29', maintenance: '2025-10-21', end: '2027-04-30', codename: 'Jodhpurs' },
  v24: { start: '2025-05-06', lts: '2025-10-28', maintenance: '2026-10-20', end: '2028-04-30', codename: 'Krypton' },
  v26: { start: '2026-05-05', lts: '2026-10-28', maintenance: '2027-10-20', end: '2029-04-30', codename: 'Lithium' },
  v27: { start: '2026-10-20', lts: '2027-04-01', maintenance: '2027-10-20', end: '2030-04-30', codename: '' },
}, null, 2);
const EOL = JSON.stringify([
  { cycle: '26', lts: '2026-10-28', eol: '2029-04-30', latest: '26.2.0' },
  { cycle: '24', lts: '2025-10-28', eol: '2028-04-30', latest: '24.11.0' },
]);

test('node lts fast lane: intent is narrow, coding asks fall through', () => {
  assert.deepEqual(
    parseNodeLtsIntent('Research the current Node.js LTS version, codename and end of life date, save it as research.md with citations'),
    { outputFile: 'research.md' });
  assert.equal(parseNodeLtsIntent('Build a Node.js app on the current LTS with src/cli.mjs and tests'), null);
  assert.equal(parseNodeLtsIntent('what is the latest Python version'), null);
  assert.equal(parseNodeLtsIntent('fix the LTS bug in src/store.mjs'), null);
});

test('node lts fast lane: schedule extraction picks live LTS, not future/EOL', () => {
  const entries = parseNodeReleaseSchedule(SCHEDULE);
  const current = selectCurrentLts(entries, Date.parse('2026-12-18T00:00:00Z'));
  assert.equal(current.major, 26);
  assert.equal(current.codename, 'Lithium');
  assert.equal(current.end, '2029-04-30');
  assert.equal(current.phase, 'active');
  // Before v26 LTS date, v24 is current; after v26 maintenance, phase flips.
  assert.equal(selectCurrentLts(entries, Date.parse('2026-06-01T00:00:00Z')).major, 24);
  assert.equal(selectCurrentLts(entries, Date.parse('2028-01-01T00:00:00Z')).phase, 'maintenance');
  assert.equal(parseNodeReleaseSchedule('not json').length, 0);
});

test('node lts fast lane: zero-model run writes file with quoted span + 2 domains', async () => {
  const written = {};
  const fetchImpl = async (url) => ({
    ok: true, status: 200,
    text: async () => (url === NODE_LTS_SOURCES.schedule ? SCHEDULE : EOL),
  });
  const out = await runNodeLtsFastLane({
    prompt: 'Research the current Node.js LTS version, codename and end of life, save research.md with citations',
    fetchImpl,
    writeImpl: async (file, content) => { written[file] = content; },
    now: Date.parse('2026-12-18T12:00:00Z'),
  });
  assert.equal(out.ok, true, out.error);
  assert.equal(out.written, 'research.md');
  assert.match(written['research.md'], /Current LTS Version: Node\.js 26\.x/);
  assert.match(written['research.md'], /Codename: Lithium/);
  assert.match(written['research.md'], /End-of-Life Date: 2029-04-30/);
  assert.match(written['research.md'], /"v26": \{[^}]*"end": "2029-04-30"/, 'exact quoted schedule span');
  assert.match(written['research.md'], /endoflife\.date agrees on cycle 26/);
  assert.ok(!/22|Iron|April 2026/.test(written['research.md'].replace(/2026-12-18|fetched [^)]+/g, '')), 'no wrong-LTS facts');
  // The rendered file passes span citation against its own sources.
  const check = checkCitations([
    { url: NODE_LTS_SOURCES.schedule, text: SCHEDULE },
    { url: NODE_LTS_SOURCES.crossCheck, text: EOL },
  ], written['research.md']);
  assert.equal(check.ok, true, JSON.stringify(check.spanIssues));
});

test('node lts fast lane: fetch failure states no facts, disagreement labelled', async () => {
  const down = await runNodeLtsFastLane({
    prompt: 'current Node LTS version and end of life?',
    fetchImpl: async () => { throw new Error('network down'); },
    now: Date.parse('2026-12-18T00:00:00Z'),
  });
  assert.equal(down.ok, false);
  assert.equal(down.markdown, undefined, 'no guessed facts on failure');
  const disagree = await runNodeLtsFastLane({
    prompt: 'current Node LTS version and end of life?',
    fetchImpl: async (url) => ({
      ok: true, status: 200,
      text: async () => (url === NODE_LTS_SOURCES.schedule
        ? SCHEDULE
        : JSON.stringify([{ cycle: '26', lts: '2026-10-28', eol: '2030-01-01' }])),
    }),
    now: Date.parse('2026-12-18T00:00:00Z'),
  });
  assert.equal(disagree.ok, true);
  assert.match(disagree.markdown, /disagreement \(unverified\)/);
});
