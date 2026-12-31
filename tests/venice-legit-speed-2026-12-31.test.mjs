/**
 * Venice guest legit speed/reliability (2026-12-31).
 *
 * Live probe that motivated this (1 attempt, 0 guest replies spent,
 * stopped on 429): health 2106ms, POST headers 38ms then 20.07s of
 * silence, then Browser Rendering launch 429 "Unable to create new
 * browser: code: 429: Rate limit exceeded" while limits said
 * usedBrowserTimeSeconds 9.168/600, activeSessions [],
 * allowedBrowserAcquisitions 1, timeUntilNextAllowedBrowserAcquisition 0.
 * Root cause: 1-acquisition/20s launch limit + uncached limits() on
 * health + no SSE byte until first delta + launch 429 never retried.
 * These tests are simulated (fake browser); they prove the Worker
 * behavior, not a live Venice reply. Cap handling untouched.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createVeniceGuestCore } from '../workers/venice-guest/src/core.js';
import { collectProbeStream } from '../scripts/venice-probe.mjs';

const prompt = 'Reply with only the single word PONG.';
const bodyWith = (reply) => [
  'Search', 'Chats', prompt, '', 'GLM 4.7 Flash Heretic', '1.35s',
  'Thought Process', reply, '', 'Get Pro Access', 'GLM 4.7 Flash Heretic',
].join('\n');

const timing = {
  maxPromptChars: 12000, bootWaitMs: 1000, replyWaitMs: 3000,
  pollMs: 120, stablePolls: 5, safetyPollMs: 1000, stableDoneMs: 60,
  submitWaitMs: 800, submitRetryWaitMs: 800,
  keepAliveMs: 60000, capParkMs: 900000,
  launchPacingMs: 40, limitsCacheMs: 15000, heartbeatMs: 60000,
};

function fakeBrowser({ onPress = null } = {}) {
  let submitted = false;
  let binding = null;
  let current = 'Search\nChats';
  const page = {
    keyboard: {
      press: async () => {
        submitted = true;
        onPress?.();
        setTimeout(() => { current = bodyWith('PONG'); binding?.({ text: current, generating: false }); }, 20);
      },
      insertText: async () => {},
    },
    setViewport: async () => {},
    setUserAgent: async () => {},
    emulateTimezone: async () => {},
    setExtraHTTPHeaders: async () => {},
    goto: async () => { submitted = false; },
    exposeFunction: async (name, fn) => { if (name === '__tcVenicePush') binding = fn; },
    evaluate: async (fn, arg) => {
      const source = String(fn);
      if (source.includes('__tcVeniceObserver')) return true;
      if (source.includes('cleared')) return { cleared: submitted, rendered: submitted, hasBox: true };
      if (source.includes('document.body')) return current;
      if (source.includes('aria-haspopup')) return { selected: true };
      if (source.includes('HTMLTextAreaElement')) return { ok: true, length: String(arg || '').length };
      if (source.includes('querySelector("textarea, [contenteditable], input[type=text]")')) return true;
      return undefined;
    },
  };
  return { newPage: async () => page, close: async () => {} };
}

const post = (core, body) => core.fetch(new Request('https://worker.test/', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
}));

test('health: limits() cached across GETs, age + warm state reported', async () => {
  let limitCalls = 0;
  const core = createVeniceGuestCore({
    launchBrowser: async () => fakeBrowser(),
    browserLimits: async () => { limitCalls += 1; return { usedBrowserTimeSeconds: 9.168, allowedBrowserAcquisitions: 1 }; },
    timing,
  });
  const a = await (await core.fetch(new Request('https://worker.test/?limits=1'))).json();
  const b = await (await core.fetch(new Request('https://worker.test/?limits=1'))).json();
  assert.equal(limitCalls, 1, 'second GET must hit the limits cache, not puppeteer.limits()');
  assert.equal(a.browserLimits.usedBrowserTimeSeconds, 9.168);
  assert.equal(typeof b.browserLimitsAgeMs, 'number');
  assert.equal(b.reliability.limitsCacheMs, 15000);
  assert.equal(b.reliability.statusEvents, true);
  assert.equal(b.reliability.launchRateLimitRetryOnce, true);
  assert.equal(b.warm.browserAlive, false);
});

test('stream: queued/status events arrive before first delta, done intact', async () => {
  const core = createVeniceGuestCore({ launchBrowser: async () => fakeBrowser(), timing });
  const res = await post(core, { model: 'olafangensan-glm-4.7-flash-heretic', prompt, stream: true });
  const events = (await res.text()).split('\n').filter((l) => l.startsWith('data:'))
    .map((l) => JSON.parse(l.slice(5).trim()));
  const statuses = events.filter((e) => e.status).map((e) => e.status);
  assert.equal(statuses[0], 'queued', 'first byte is an immediate queued status, not silence');
  assert.ok(statuses.includes('launching'));
  assert.ok(statuses.includes('submitting'));
  const firstDelta = events.findIndex((e) => e.delta);
  const queuedAt = events.findIndex((e) => e.status === 'queued');
  assert.ok(queuedAt < firstDelta);
  const done = events.find((e) => e.done);
  assert.equal(done.ok, true);
  assert.equal(done.text, 'PONG');
});

test('launch 429 retries once after pacing and succeeds (pre-submit, no credit)', async () => {
  let launches = 0;
  const core = createVeniceGuestCore({
    launchBrowser: async () => {
      launches += 1;
      if (launches === 1) throw new Error('Unable to create new browser: code: 429: message: Rate limit exceeded');
      return fakeBrowser();
    },
    timing,
  });
  const res = await post(core, { model: 'deepseek-v4-1-flash-uncensored', prompt, stream: true });
  const events = (await res.text()).split('\n').filter((l) => l.startsWith('data:'))
    .map((l) => JSON.parse(l.slice(5).trim()));
  assert.equal(launches, 2, 'one pacing-spaced retry, never more');
  assert.ok(events.some((e) => e.status === 'launch-rate-limited'), 'retry is announced, not silent');
  const done = events.find((e) => e.done);
  assert.equal(done.ok, true);
  assert.equal(done.phases.launchRateLimitedRetry, true);
});

test('launch 429 twice reports rateLimited, no third launch', async () => {
  let launches = 0;
  const core = createVeniceGuestCore({
    launchBrowser: async () => {
      launches += 1;
      throw new Error('Unable to create new browser: code: 429: message: Rate limit exceeded');
    },
    timing,
  });
  const body = await (await post(core, { model: 'deepseek-v4-1-flash-uncensored', prompt })).json();
  assert.equal(launches, 2);
  assert.equal(body.rateLimited, true);
});

test('prewarm boots + selects without submitting or counting a call', async () => {
  let presses = 0;
  const core = createVeniceGuestCore({
    launchBrowser: async () => fakeBrowser({ onPress: () => { presses += 1; } }),
    timing,
  });
  const warm = await (await post(core, { model: 'olafangensan-glm-4.7-flash-heretic', prewarm: true })).json();
  assert.equal(warm.ok, true);
  assert.equal(warm.prewarm, true);
  assert.equal(presses, 0, 'prewarm never submits: no guest credit spent');
  assert.equal(core.health().callCount, 0);
  const reply = await (await post(core, { model: 'olafangensan-glm-4.7-flash-heretic', prompt })).json();
  assert.equal(reply.ok, true);
  assert.equal(reply.phases.warm, true, 'POST after prewarm reuses the warm page');
  assert.equal(reply.phases.selectCached, true);
});

test('probe collector timestamps first delta incrementally, not at body end', async () => {
  const enc = new TextEncoder();
  const body = new ReadableStream({
    async start(controller) {
      controller.enqueue(enc.encode('data: {"status":"queued"}\n\n'));
      controller.enqueue(enc.encode('data: {"delta":"PON"}\n\n'));
      await new Promise((r) => setTimeout(r, 120));
      controller.enqueue(enc.encode('data: {"ok":true,"done":true,"text":"PONG","ttftMs":5}\n\n'));
      controller.close();
    },
  });
  const started = Date.now();
  const out = await collectProbeStream(body, started);
  assert.equal(out.deltas, 1);
  assert.equal(out.done.text, 'PONG');
  assert.deepEqual(out.statuses.map((s) => s.status), ['queued']);
  assert.ok(out.firstDeltaAt - started < 100,
    `first delta stamped at ${out.firstDeltaAt - started}ms, before the 120ms-later done frame`);
});
