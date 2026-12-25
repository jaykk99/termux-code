/**
 * Research before guessing (owner, 2026-12-12): complex/API tasks
 * search and read docs before writing files; API keys are keyless
 * first, then env-by-name, never invented/hardcoded, and a missing
 * required key is named exactly with its signup page.
 * Run: node --test tests/research-first.test.mjs
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  researchNeed,
  researchNote,
  missingKeyMessage,
  detectService,
  presentKeyNames,
  findResearchMarkers,
  scanChangedFilesForResearch,
  researchNudge,
  RESEARCH_RULE,
} from '../lib/research-first.mjs';
import { SYSTEM_PROMPT, TEXT_SYSTEM_PROMPT } from '../lib/agent.mjs';
import { turn } from '../bin/termux-code.mjs';
import { runTool } from '../lib/tools.mjs';

describe('research rule in the prompts', () => {
  it('both prompt routes carry it', () => {
    assert.match(SYSTEM_PROMPT, /Research before you guess/);
    assert.match(SYSTEM_PROMPT, /keyless\/public tier first/);
    assert.match(SYSTEM_PROMPT, /never invent a key/i);
    assert.match(TEXT_SYSTEM_PROMPT, /Research first on complex\/API\/build tasks/);
    assert.match(TEXT_SYSTEM_PROMPT, /never guess endpoints/);
    assert.match(RESEARCH_RULE, /exact signup page/);
  });
});

describe('researchNeed', () => {
  it('fires on named-service and generic API integration tasks', () => {
    assert.equal(researchNeed('Build a script that uses the CoinGecko API to report the BTC price').needed, true);
    assert.equal(researchNeed('Create weather.js using the OpenWeatherMap API').service.id, 'openweather');
    assert.equal(researchNeed('Add a Twilio webhook integration to the app').needed, true);
    assert.equal(researchNeed('Write a script that calls the Alpha Vantage API for IBM').service.id, 'alphavantage');
  });

  it('does not fire on plain local tasks', () => {
    assert.equal(researchNeed('Fix the arithmetic module').needed, false);
    assert.equal(researchNeed('Build a todo app with add and remove').needed, false);
    assert.equal(researchNeed('Create price.js that reports the current BTC price').needed, false);
    assert.equal(researchNeed('What is CoinGecko?').needed, false);
  });
});

describe('API key handling', () => {
  it('CoinGecko note leads with the keyless tier', () => {
    const note = researchNote('Build a CoinGecko API price script', {});
    assert.match(note, /\[Research first\]/);
    assert.match(note, /keyless/);
    assert.match(note, /web_search for the official docs/);
  });

  it('missing required key is named exactly, with signup page', () => {
    const service = detectService('OpenWeatherMap API');
    const message = missingKeyMessage(service);
    assert.match(message, /OPENWEATHER_API_KEY/);
    assert.match(message, /OpenWeatherMap/);
    assert.match(message, /https:\/\/home\.openweathermap\.org\/users\/sign_up/);
    const note = researchNote('Create weather.js using the OpenWeatherMap API', {});
    assert.match(note, /Missing API key/);
    assert.match(note, /sign_up/);
  });

  it('an existing env key is reported by name only, never by value', () => {
    const env = { OPENWEATHER_API_KEY: 'secret-value-123456' };
    assert.deepEqual(presentKeyNames(detectService('openweather'), env), ['OPENWEATHER_API_KEY']);
    const note = researchNote('Create weather.js using the OpenWeatherMap API', env);
    assert.match(note, /OPENWEATHER_API_KEY is set/);
    assert.ok(!note.includes('secret-value-123456'), 'key value must never appear in a note');
  });

  it('no research note for local tasks', () => {
    assert.equal(researchNote('Fix the parser bug', {}), null);
  });
});

describe('findResearchMarkers', () => {
  it('flags integration code', () => {
    const hits = findResearchMarkers(
      'const r = await fetch("https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd");\n',
      'price.js',
    );
    assert.deepEqual(hits.map((h) => h.kind), ['integration']);
  });

  it('flags placeholder keys and redacts them', () => {
    const hits = findResearchMarkers('const apiKey = "your_api_key_here";\n', 'weather.js');
    assert.equal(hits[0].kind, 'placeholder-key');
    assert.ok(!hits[0].text.includes('your_api_key_here'));
  });

  it('flags hardcoded keys and redacts the value', () => {
    const hits = findResearchMarkers('const apiKey = "sk-live-abcdef1234567890";\n', 'app.js');
    assert.equal(hits[0].kind, 'hardcoded-key');
    assert.ok(!hits[0].text.includes('abcdef1234567890'), 'key value must be redacted');
  });

  it('env references are integration, not fake keys', () => {
    const hits = findResearchMarkers(
      'const apiKey = process.env.OPENWEATHER_API_KEY;\nconst r = await fetch(`https://api.openweathermap.org/data/2.5/weather?appid=${apiKey}`);\n',
      'weather.js',
    );
    assert.deepEqual(hits.map((h) => h.kind), ['integration']);
  });

  it('comments, localhost and test fixtures do not trip it', () => {
    assert.deepEqual(findResearchMarkers('// docs: https://api.coingecko.com/api/v3\nconsole.log(1);\n', 'a.js'), []);
    assert.deepEqual(findResearchMarkers('await fetch("http://localhost:3000/health");\n', 'a.js'), []);
    assert.deepEqual(findResearchMarkers('const apiKey = "your_api_key";\n', 'tests/a.test.js'), []);
  });

  it('scanChangedFilesForResearch reads what is on disk', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-research-scan-'));
    try {
      await writeFile(path.join(root, 'price.js'),
        'await fetch("https://api.coingecko.com/api/v3/simple/price");\n');
      const hits = await scanChangedFilesForResearch(root, ['price.js']);
      assert.equal(hits.length, 1);
      assert.equal(hits[0].kind, 'integration');
      assert.equal(hits[0].path, 'price.js');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('nudge names the research step and the missing key', () => {
    const need = researchNeed('Create weather.js using the OpenWeatherMap API');
    const text = researchNudge(
      [{ path: 'weather.js', kind: 'placeholder-key', line: 1, text: 'const apiKey = "***";' }],
      need, { researched: false, attempt: 1, max: 2 },
    );
    assert.match(text, /weather\.js:1 \(placeholder-key\)/);
    assert.match(text, /OPENWEATHER_API_KEY/);
    assert.match(text, /sign_up/);
    assert.match(text, /Remove the key literal/);
  });
});

describe('turn() — research-first finish gate', () => {
  const fakeModel = { id: 'x', provider: 'kilo', auth: 'none', label: 'x uncensored' };
  const plainAnswer = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
  const toolReply = (name, args) => ({
    text: '', toolCalls: [{ name, args }], assistantMessage: { role: 'assistant', content: '' },
  });

  async function runTurn(root, request, replies, metrics) {
    const messages = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: request },
    ];
    const queue = [...replies];
    const out = await turn(fakeModel, messages, null, root,
      async () => queue.shift() ?? plainAnswer('Done.'),
      {}, {
        qualityGates: true, maxSteps: 16, autoContinue: false,
        verify: { enabled: false }, metrics,
        toolRunner: (name, args, ctx) => {
          // Research tools answer from a stub: the gate cares that
          // successful search+fetch evidence exists, not the network.
          if (name === 'web_search') return '1. CoinGecko API docs\n   https://docs.coingecko.com/reference/simple-price\n   Price by ids.';
          if (name === 'fetch_url') return 'HTTP 200 https://docs.coingecko.com/reference/simple-price\nGET /simple/price ids vs_currencies. Keyless public tier, low rate limit.';
          return runTool(name, args, { ...ctx, approve: async () => true });
        },
      });
    return { out, messages };
  }

  it('nudges guessed integration code to research first, then lets it finish', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-research-turn-'));
    const metrics = {};
    try {
      const { out, messages } = await runTurn(root,
        'Build price.js that uses the CoinGecko API to report the BTC price',
        [
          toolReply('todo_write', { items: [{ content: 'research CoinGecko docs', status: 'pending' }, { content: 'write price.js', status: 'pending' }] }),
          toolReply('write_file', {
            path: 'price.js',
            content: 'const r = await fetch("https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd");\nconsole.log((await r.json()).bitcoin.usd);\n',
          }),
          plainAnswer('Done, price.js fetches the BTC price.'),
          toolReply('web_search', { query: 'CoinGecko API simple price docs' }),
          toolReply('fetch_url', { url: 'https://docs.coingecko.com/reference/simple-price' }),
          toolReply('todo_write', { items: [{ content: 'research CoinGecko docs', status: 'completed' }, { content: 'write price.js', status: 'completed' }] }),
          plainAnswer('Done. Researched the CoinGecko docs; price.js uses the keyless simple/price endpoint.'),
          plainAnswer('Done. Researched the CoinGecko docs; price.js uses the keyless simple/price endpoint.'),
        ], metrics);
      const notes = messages.filter((m) => m.role === 'user' && String(m.content).includes('[Research first]'));
      assert.ok(notes.length >= 2, 'turn-start note plus finish-gate nudge');
      assert.match(String(notes[0].content), /keyless/);
      assert.notEqual(metrics.stopReason, 'research_unresolved');
      assert.ok(out);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('holds third fetch of same research target, args varied', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-research-repeat-'));
    const metrics = {};
    try {
      const { messages } = await runTurn(root,
        'Write weather.mjs fetching current temperature from Open-Meteo for Winnipeg (49.8951, -97.1384), print source URL',
        [
          toolReply('fetch_url', { url: 'https://docs.coingecko.com/reference/simple-price' }),
          toolReply('fetch_url', { url: 'https://docs.coingecko.com/reference/simple-price?x=1' }),
          toolReply('fetch_url', { url: 'http://docs.coingecko.com/reference/simple-price/' }),
          toolReply('write_file', { path: 'weather.mjs', content: 'console.log("https://api.open-meteo.com/v1/forecast?latitude=49.8951&longitude=-97.1384&current=temperature_2m,weather_code");\n' }),
          plainAnswer('Done.'),
          plainAnswer('Done.'),
        ], metrics);
      const held = messages.filter((m) => String(m.content).includes('RESEARCH_REPEAT'));
      assert.ok(held.length >= 1, 'third same-target fetch held');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('stops incomplete when a placeholder key never goes away', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-research-key-'));
    const metrics = {};
    try {
      const { out, messages } = await runTurn(root,
        'Create weather.js using the OpenWeatherMap API',
        [
          toolReply('todo_write', { items: [{ content: 'write weather.js', status: 'in_progress' }] }),
          toolReply('write_file', {
            path: 'weather.js',
            content: 'const apiKey = "your_api_key_here";\nconst r = await fetch(`https://api.openweathermap.org/data/2.5/weather?q=Winnipeg&appid=${apiKey}`);\nconsole.log(await r.text());\n',
          }),
          plainAnswer('Done.'),
          plainAnswer('Done.'),
          plainAnswer('Done.'),
        ], metrics);
      assert.equal(out, null);
      assert.equal(metrics.stopReason, 'research_unresolved');
      const nudges = messages.filter((m) => m.role === 'user' && String(m.content).includes('placeholder-key'));
      assert.equal(nudges.length, 2, 'nudge is capped, then the turn stops');
      assert.match(String(nudges[0].content), /OPENWEATHER_API_KEY/);
      assert.match(String(nudges[0].content), /sign_up/);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('researched env-key code with an honest missing-key answer finishes', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-research-missing-'));
    const metrics = {};
    try {
      const answer = 'Missing API key: OpenWeatherMap requires a key and OPENWEATHER_API_KEY is not set. ' +
        'Get a free key at https://home.openweathermap.org/users/sign_up, then set OPENWEATHER_API_KEY and re-run.';
      const { out } = await runTurn(root,
        'Create weather.js using the OpenWeatherMap API',
        [
          toolReply('todo_write', { items: [{ content: 'research OpenWeatherMap docs', status: 'in_progress' }, { content: 'write weather.js', status: 'pending' }] }),
          toolReply('web_search', { query: 'OpenWeatherMap API docs appid' }),
          toolReply('fetch_url', { url: 'https://docs.coingecko.com/reference/simple-price' }),
          toolReply('write_file', {
            path: 'weather.js',
            content: 'const apiKey = process.env.OPENWEATHER_API_KEY;\n' +
              'if (!apiKey) { console.error("Missing API key: set OPENWEATHER_API_KEY (https://home.openweathermap.org/users/sign_up)"); process.exit(1); }\n' +
              'const r = await fetch(`https://api.openweathermap.org/data/2.5/weather?q=Winnipeg&appid=${apiKey}`);\nconsole.log(await r.text());\n',
          }),
          toolReply('todo_write', { items: [{ content: 'research OpenWeatherMap docs', status: 'completed' }, { content: 'write weather.js', status: 'blocked' }] }),
          plainAnswer(answer),
          plainAnswer(answer),
          plainAnswer(answer),
        ], metrics);
      assert.notEqual(metrics.stopReason, 'research_unresolved');
      assert.match(String(out), /sign_up/);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('a verified finish with open todos gets one completeness nudge', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-research-todos-'));
    const metrics = {};
    try {
      const { out, messages } = await runTurn(root,
        'Create the check script, run it, and document it',
        [
          toolReply('todo_write', { items: [
            { content: 'Create check.test.js', status: 'pending' },
            { content: 'Document check.test.js', status: 'pending' },
          ] }),
          // Bare PASS is no longer verification evidence (audit
          // 443); the script prints a count summary too.
          toolReply('write_file', { path: 'check.test.js', content: "console.log('PASS ok');\nconsole.log('1 passed');\n" }),
          toolReply('bash', { command: 'node check.test.js' }),
          plainAnswer('Done.'),
          toolReply('todo_write', { items: [
            { content: 'Create check.test.js', status: 'completed' },
            { content: 'Document check.test.js', status: 'blocked' },
          ] }),
          plainAnswer('Done. check.test.js runs; documentation marked blocked.'),
          plainAnswer('Done. check.test.js runs; documentation marked blocked.'),
        ], metrics);
      const nudges = messages.filter((m) => m.role === 'user' && String(m.content).includes('[Task completeness]'));
      assert.equal(nudges.length, 1);
      assert.match(String(nudges[0].content), /Document check\.test\.js/);
      assert.ok(out);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  it('caps research mid-loop so gathering cannot replace writing', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-research-cap-'));
    const metrics = {};
    try {
      const fetches = Array.from({ length: 6 }, (_, i) =>
        toolReply('fetch_url', { url: `https://docs.coingecko.com/reference/page-${i}` }));
      const { messages } = await runTurn(root,
        'Build price.js that uses the CoinGecko API to report the BTC price',
        [
          toolReply('todo_write', { items: [{ content: 'research docs', status: 'in_progress' }, { content: 'write price.js', status: 'pending' }] }),
          ...fetches,
          toolReply('write_file', {
            path: 'price.js',
            content: 'const r = await fetch("https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd");\nconsole.log((await r.json()).bitcoin.usd);\n',
          }),
          toolReply('todo_write', { items: [{ content: 'research docs', status: 'completed' }, { content: 'write price.js', status: 'completed' }] }),
          plainAnswer('Done.'),
          plainAnswer('Done.'),
        ], metrics);
      const notes = messages.filter((m) => String(m.content).includes('[Research cap]'));
      assert.equal(notes.length, 1);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

});
