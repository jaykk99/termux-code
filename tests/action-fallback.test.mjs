import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { turn } from '../bin/termux-code.mjs';
import { promisesAction, actionNudge, runActionFallback, plainHttpFetch, fallbackSearch, localFileLookup } from '../lib/action-fallback.mjs';

const reply = (text, toolCalls = []) => ({ text, toolCalls, assistantMessage: { role: 'assistant', content: text } });
const call = (name, args) => reply('', [{ name, args }]);
const fakeModel = { id: 'x', provider: 'kilo', auth: 'none', label: 'x uncensored' };

async function captureLog(fn) {
  const lines = [];
  const orig = console.log;
  console.log = (...args) => lines.push(args.join(' '));
  try { return { out: await fn(), lines, text: lines.join('\n') }; }
  finally { console.log = orig; }
}

describe('promised action detection', () => {
  it('detects search/lookup/open/run promises and rejects questions/negatives', () => {
    assert.equal(promisesAction("I'll search that up now."), true);
    assert.equal(promisesAction('Let me look that up for you.'), true);
    assert.equal(promisesAction("I'm going to open the page and check."), true);
    assert.equal(promisesAction('I will run the tests now.'), true);
    assert.equal(promisesAction('Searching the web now.'), true);
    assert.equal(promisesAction('Should I search that up?'), false);
    assert.equal(promisesAction("I can't search the web."), false);
    assert.equal(promisesAction('Here is the answer.'), false);
    assert.match(actionNudge("I'll search that up."), /\[Action required\].*web_search/);
    assert.match(actionNudge('I will run the tests.'), /bash or run_tests/);
  });
});

describe('promise with no tool call gets one corrective nudge', () => {
  it('rejects the sentence and forces the real tool call in the same turn', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-promise-'));
    const seen = [];
    const replies = [
      reply('I will search the web for the Zorblax Quintus release schedule.'),
      call('web_search', { query: 'Zorblax Quintus release schedule' }),
      reply('Found it.'),
    ];
    const messages = [{ role: 'user', content: 'Look up the Zorblax Quintus release schedule with the web search tool and tell me the answer.' }];
    try {
      const metrics = {};
      await captureLog(() => turn(
        fakeModel,
        messages,
        null, root,
        async () => { seen.push(messages.map((m) => m.content)); return replies.shift(); },
        {},
        {
          metrics, maxSteps: 6, autoContinue: false, qualityGates: false, verify: { enabled: false },
          toolRunner: async (name) => {
            if (name === 'web_search') return 'Search results: Zorblax Quintus release schedule is Q4.';
            return 'ok';
          },
        },
      ));
      assert.ok(seen.length >= 2, 'turn continued after the promise');
      const nudge = seen[1].find((c) => typeof c === 'string' && c.includes('[Action required]'));
      assert.ok(nudge, 'corrective nudge was sent');
      assert.match(nudge, /web_search or fetch_url/);
      assert.ok(metrics.toolResults >= 1, 'the actual tool call ran');
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});

describe('tool failure fallback', () => {
  it('one failure does not switch; it retries the normal path', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-fail-once-'));
    let toolCalls = 0;
    const replies = [
      call('web_search', { query: 'node lts' }),
      call('web_search', { query: 'node lts' }),
      reply('Done.'),
    ];
    try {
      const metrics = {};
      const { text } = await captureLog(() => turn(
        fakeModel,
        [{ role: 'user', content: 'Search for node lts and save note.txt.' }],
        null, root,
        async () => replies.shift(),
        {},
        {
          metrics, maxSteps: 6, autoContinue: false, qualityGates: false, verify: { enabled: false },
          toolRunner: async () => {
            toolCalls += 1;
            if (toolCalls === 1) throw new Error('search route down');
            return 'Search results: Node 24 LTS';
          },
        },
      ));
      assert.equal(toolCalls, 2);
      assert.equal(metrics.actionFallbacks, undefined);
      assert.doesNotMatch(text, /\[fallback\]/);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('two failures switch at once and print one plain switch line', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-fail-twice-'));
    let toolCalls = 0;
    const replies = [
      call('fetch_url', { url: 'http://127.0.0.1:1/' }),
      call('fetch_url', { url: 'http://127.0.0.1:1/' }),
      reply('Could not read it.'),
    ];
    try {
      const metrics = {};
      const { text } = await captureLog(() => turn(
        fakeModel,
        [{ role: 'user', content: 'Open http://127.0.0.1:1/ and save the result.' }],
        null, root,
        async () => replies.shift(),
        {},
        {
          metrics, maxSteps: 6, autoContinue: false, qualityGates: false, verify: { enabled: false },
          toolRunner: async () => { toolCalls += 1; throw new Error('fetch tool failed'); },
        },
      ));
      assert.equal(toolCalls, 2, 'the same failing call ran only twice');
      assert.equal(metrics.actionFallbacks?.length, 1);
      assert.equal(metrics.actionFallbacks[0].route, 'plain HTTP fetch');
      assert.match(text, /\[fallback\] Switched to plain HTTP fetch for http:\/\/127\.0\.0\.1:1\//);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('successful search fallback via next search route returns real data', async () => {
    const html = '<html><body><a class="result__a" href="https://nodejs.org/en/about/releases">Node.js Releases</a></body></html>';
    const fetchImpl = async (url) => ({
      ok: true, status: 200, url,
      headers: { get: () => 'text/html' },
      text: async () => html,
    });
    const out = await runActionFallback({ name: 'web_search', args: { query: 'node lts releases' } }, { fetchImpl, root: null });
    assert.equal(out.ok, true);
    assert.equal(out.route, 'DuckDuckGo HTML search');
    assert.match(out.line, /^Switched to DuckDuckGo HTML search for "node lts releases"/);
    assert.match(out.text, /Node\.js Releases/);
    assert.match(out.text, /nodejs\.org/);
  });

  it('plain HTTP fetch fallback returns page text for a URL', async () => {
    const fetchImpl = async () => ({
      ok: true, status: 200, url: 'https://example.test/docs',
      headers: { get: () => 'text/html' },
      text: async () => '<html><body><h1>Docs</h1><p>Real answer here.</p></body></html>',
    });
    const out = await plainHttpFetch('https://example.test/docs', { fetchImpl });
    assert.equal(out.ok, true);
    assert.match(out.text, /Real answer here\./);
    const fb = await runActionFallback({ name: 'fetch_url', args: { url: 'https://example.test/docs' } }, { fetchImpl, root: null });
    assert.equal(fb.ok, true);
    assert.match(fb.line, /^Switched to plain HTTP fetch for https:\/\/example\.test\/docs/);
  });

  it('falls back to a local file search when every search route is down', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-local-search-'));
    try {
      await writeFile(path.join(root, 'notes.md'), 'Node lts release is version 24.\n', 'utf8');
      const down = async () => { throw new Error('offline'); };
      const search = await fallbackSearch('Node lts release', { fetchImpl: down, root, timeoutMs: 50 });
      assert.equal(search.ok, true);
      assert.equal(search.route, 'local file search');
      assert.match(search.text, /notes\.md:1/);
      const local = await localFileLookup('Node lts release', { root });
      assert.equal(local.ok, true);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
