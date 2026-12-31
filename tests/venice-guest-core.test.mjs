import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { createVeniceGuestCore } from '../workers/venice-guest/src/core.js';

// Read the worker's declared cap mode instead of hardcoding one mode; the
// tests compare the reported value to it and expect real behavior for either.
const WORKER_CORE_SOURCE = readFileSync(new URL('../workers/venice-guest/src/core.js', import.meta.url), 'utf8');
const DECLARED_CAP_STRATEGY = /capStrategy:\s*["']([^"']+)["']/.exec(WORKER_CORE_SOURCE)?.[1] || '';
const IS_PARK = DECLARED_CAP_STRATEGY === 'park-on-cap';

const prompt = 'Reply with only the single word PONG.';
const pageText = [
  'Search', 'Agentic Chat', 'Studio', 'More', 'Classic Chat', 'Folders', 'Chats',
  prompt, '', 'Invite & Earn $10', '', 'Venice Guest', '',
  'GLM 4.7 Flash Heretic', '', '1.35s', '', 'Thought Process', '', 'PONG', '',
  'Get Pro Access', '', 'GLM 4.7 Flash Heretic',
].join('\n');

function fakeBrowser(replyText = pageText, opts = {}) {
  let submitted = false;
  let navigations = 0;
  const page = {
    keyboard: { press: async () => { submitted = true; }, insertText: async () => {} },
    setViewport: async () => {},
    setUserAgent: async () => {},
    emulateTimezone: async () => {},
    setExtraHTTPHeaders: async () => {},
    goto: async () => { submitted = false; navigations += 1; if (opts.onGoto) await opts.onGoto(navigations); },
    evaluate: async (fn, arg) => {
      const source = String(fn);
      if (source.includes('cleared')) return { cleared: submitted, rendered: submitted, hasBox: true };
      if (source.includes('document.body')) return submitted ? replyText : 'Search\nChats';
      if (source.includes('aria-haspopup')) return { selected: true };
      if (source.includes('HTMLTextAreaElement')) return { ok: true, length: String(arg || '').length };
      if (source.includes('querySelector("textarea, [contenteditable], input[type=text]")')) return true;
      return undefined;
    },
  };
  return { newPage: async () => page, close: async () => {} };
}
const fastTiming = { maxPromptChars: 12000, bootWaitMs: 100, replyWaitMs: 500, pollMs: 1, stablePolls: 2, keepAliveMs: 600000, capParkMs: 900000 };

test('Worker advertises the current two-model catalogue', async () => {
  const core = createVeniceGuestCore({ launchBrowser: async () => fakeBrowser() });
  const response = await core.fetch(new Request('https://worker.test/'));
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(DECLARED_CAP_STRATEGY, 'park-on-cap');
  assert.equal(body.capStrategy, 'park-on-cap');
  assert.equal(body.capParkMs, 0);
  assert.deepEqual(body.models.map((m) => m.id), [
    'deepseek-v4-1-flash-uncensored',
    'olafangensan-glm-4.7-flash-heretic',
  ]);
});

test('classic GLM response is cleaned before returning to Termux-Code', async () => {
  const core = createVeniceGuestCore({
    launchBrowser: async () => fakeBrowser(),
    timing: fastTiming,
    sleep: async () => {},
  });
  const response = await core.fetch(new Request('https://worker.test/', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'olafangensan-glm-4.7-flash-heretic', prompt }),
  }));
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.text, 'PONG');
  assert.equal(body.model, 'olafangensan-glm-4.7-flash-heretic');
});


test('a daily cap parks the Worker until UTC reset without retrying a fresh browser session', async () => {
  let launches = 0;
  const capText = 'Daily limit reached. Come back tomorrow.';
  const now = Date.UTC(2026, 11, 31, 12, 0, 0);
  const core = createVeniceGuestCore({
    launchBrowser: async () => { launches += 1; return fakeBrowser(capText); },
    timing: fastTiming,
    now: () => now,
    sleep: async () => {},
  });
  const request = () => new Request('https://worker.test/', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'deepseek-v4-1-flash-uncensored', prompt }),
  });
  const first = await core.fetch(request());
  const firstBody = await first.json();
  assert.equal(firstBody.capped, true);
  assert.equal(firstBody.parked, true);
  assert.equal(firstBody.rotated, undefined);
  assert.match(firstBody.error, /egress-IP allowance/i);
  assert.equal(firstBody.resetAt, Date.UTC(2027, 0, 1));
  assert.equal(launches, 1, 'a capped response must not launch a replacement browser');

  const second = await core.fetch(request());
  const secondBody = await second.json();
  assert.equal(second.status, 429);
  assert.equal(secondBody.capped, true);
  assert.equal(secondBody.parked, true);
  assert.equal(secondBody.retryAfterMs, Date.UTC(2027, 0, 1) - now);
  assert.equal(launches, 1, 'parked requests must not launch another browser');
});


test('agent DeepSeek response is cleaned without classic-page assumptions', async () => {
  const deepseekText = [
    'Search', 'Agentic Chat', 'Studio', 'More', 'Folders', 'Chats',
    prompt, '', 'DeepSeek V4.1 Flash Uncensored', '1.2s', 'Thought Process', 'PONG',
    'Get Pro Access',
  ].join('\n');
  const core = createVeniceGuestCore({
    launchBrowser: async () => fakeBrowser(deepseekText),
    timing: fastTiming,
    sleep: async () => {},
  });
  const response = await core.fetch(new Request('https://worker.test/', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'deepseek-v4-1-flash-uncensored', prompt }),
  }));
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.text, 'PONG');
  assert.equal(body.model, 'deepseek-v4-1-flash-uncensored');
});


test('browser acquisition 429 returns a retryable response instead of Worker 1101', async () => {
  let launches = 0;
  const core = createVeniceGuestCore({
    launchBrowser: async () => {
      launches += 1;
      const error = new Error('Unable to create new browser: code: 429: message: Rate limit exceeded');
      error.code = 429;
      throw error;
    },
    now: () => 10_000,
    sleep: async () => {},
  });
  const response = await core.fetch(new Request('https://worker.test/', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'deepseek-v4-1-flash-uncensored', prompt, pinned: true }),
  }));
  const body = await response.json();
  assert.equal(response.status, 429);
  assert.equal(body.ok, false);
  assert.equal(body.rateLimited, true);
  assert.equal(body.pinned, true);
  assert.equal(body.retryAfterMs, 20_000);
  assert.match(body.error, /rate limit exceeded/i);
  assert.equal(body.rateLimitedUntil, 30_000);
  assert.equal(body.capped, undefined);
  // 2026-12-31: one pacing-spaced retry is allowed (pre-submit, no
  // guest credit; live probe died on exactly this 429 after 20s of
  // silence). A second 429 still reports rateLimited, never a third.
  assert.equal(launches, 2, 'exactly one pacing-spaced launch retry, then report');
});

test('empty reply is a 502 failure, never ok:true', async () => {
  const core = createVeniceGuestCore({
    launchBrowser: async () => fakeBrowser('Search\nChats'),
    timing: { ...fastTiming, replyWaitMs: 30 },
    sleep: async () => {},
  });
  const response = await core.fetch(new Request('https://worker.test/', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'deepseek-v4-1-flash-uncensored', prompt }),
  }));
  const body = await response.json();
  assert.equal(response.status, 502);
  assert.equal(body.ok, false);
  assert.match(body.error, /no reply/);
  assert.equal(body.retryable, true);
});

test('concurrent POSTs serialize on the shared page (venice-two regression)', async () => {
  let active = 0; let maxActive = 0;
  const core = createVeniceGuestCore({
    launchBrowser: async () => fakeBrowser(pageText, {
      onGoto: async () => { active += 1; maxActive = Math.max(maxActive, active); await new Promise((r) => setTimeout(r, 25)); active -= 1; },
    }),
    timing: fastTiming,
    sleep: async () => {},
  });
  const req = (model) => core.fetch(new Request('https://worker.test/', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model, prompt }),
  }));
  const [a, b] = await Promise.all([req('deepseek-v4-1-flash-uncensored'), req('olafangensan-glm-4.7-flash-heretic')]);
  assert.equal((await a.json()).ok, true);
  assert.equal((await b.json()).ok, true);
  assert.equal(maxActive, 1, 'second call must not navigate the shared page mid-reply');
});

test('stream:true answers SSE deltas then done with ttft', async () => {
  const core = createVeniceGuestCore({
    launchBrowser: async () => fakeBrowser(),
    timing: fastTiming,
    sleep: async () => {},
  });
  const response = await core.fetch(new Request('https://worker.test/', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'olafangensan-glm-4.7-flash-heretic', prompt, stream: true }),
  }));
  assert.match(response.headers.get('content-type'), /text\/event-stream/);
  const text = await response.text();
  assert.match(text, /"delta":"PONG"/);
  assert.match(text, /"done":true/);
  assert.match(text, /"ttftMs":/);
});

test('pre-submit browser failure retries once, then succeeds', async () => {
  let launches = 0;
  const core = createVeniceGuestCore({
    launchBrowser: async () => {
      launches += 1;
      if (launches === 1) throw new Error('worker I/O error');
      return fakeBrowser();
    },
    timing: fastTiming,
    sleep: async () => {},
  });
  const response = await core.fetch(new Request('https://worker.test/', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'olafangensan-glm-4.7-flash-heretic', prompt }),
  }));
  assert.equal((await response.json()).ok, true);
  assert.equal(launches, 2);
});

test('browser launches are paced 20s apart (Workers Free acquisition limit)', async () => {
  const sleeps = [];
  let launches = 0;
  const core = createVeniceGuestCore({
    launchBrowser: async () => {
      launches += 1;
      if (launches === 1) throw new Error('worker I/O error');
      return fakeBrowser();
    },
    timing: fastTiming,
    sleep: async (ms) => { sleeps.push(ms); },
  });
  const response = await core.fetch(new Request('https://worker.test/', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'deepseek-v4-1-flash-uncensored', prompt }),
  }));
  assert.equal((await response.json()).ok, true);
  assert.ok(sleeps.some((ms) => ms > 15000 && ms <= 20000), `expected a ~20s launch pace, got ${sleeps.join(',')}`);
});

test('speed: warm page reuse skips navigation and reports phases', async () => {
  let navigations = 0;
  const core = createVeniceGuestCore({
    launchBrowser: async () => fakeBrowser(pageText, { onGoto: async () => { navigations += 1; } }),
    timing: fastTiming,
    sleep: async () => {},
  });
  const req = () => core.fetch(new Request('https://worker.test/', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'olafangensan-glm-4.7-flash-heretic', prompt }),
  }));
  const first = await (await req()).json();
  assert.equal(first.ok, true);
  assert.equal(first.phases.warm, false);
  assert.equal(typeof first.ttftMs, 'number');
  assert.equal(typeof first.elapsedMs, 'number');
  const second = await (await req()).json();
  assert.equal(second.ok, true);
  assert.equal(second.phases.warm, true, 'repeat call reuses warm page');
  assert.equal(second.phases.selectCached, true, 'verified model selection cached in session');
  assert.equal(navigations, 1, 'warm call must not navigate again');
});

test('speed: default scrape timing has no 700ms poll or 2.1s stable tail', async () => {
  const { WORKER_TIMING } = await import('../workers/venice-guest/src/helpers.js');
  assert.ok(WORKER_TIMING.pollMs <= 150, `pollMs ${WORKER_TIMING.pollMs}`);
  assert.ok(WORKER_TIMING.pollMs * WORKER_TIMING.stablePolls <= 700,
    `stable tail ${WORKER_TIMING.pollMs * WORKER_TIMING.stablePolls}ms`);
  assert.ok(WORKER_TIMING.bootPollMs <= 150);
  assert.ok(WORKER_TIMING.submitPollMs <= 150);
});

test('reliability: queued sibling parks in-queue after first call caps, no second launch', async () => {
  let launches = 0;
  const capText = 'Daily limit reached. Come back tomorrow.';
  const core = createVeniceGuestCore({
    launchBrowser: async () => { launches += 1; return fakeBrowser(capText); },
    timing: fastTiming,
    now: () => 1000,
    sleep: async () => {},
  });
  const req = () => core.fetch(new Request('https://worker.test/', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'deepseek-v4-1-flash-uncensored', prompt, pinned: true }),
  }));
  // Both pass the pre-queue park check; the sibling must recheck
  // inside the queue instead of launching into a known cap.
  const [a, b] = await Promise.all([req(), req()]);
  const first = await a.json();
  const second = await b.json();
  assert.equal(first.capped, true);
  assert.equal(second.capped, true);
  if (IS_PARK) {
    assert.equal(first.parked, true);
    assert.ok(first.phases, 'capped mid-call response carries phase timing');
    assert.equal(second.parked, true);
    assert.equal(second.pinned, true);
    assert.equal(second.retryAfterMs, 900000);
    assert.equal(launches, 1, 'queued sibling must not launch a fresh browser into the cap');
    assert.equal(core.health().callCount, 1, 'parked sibling is not counted as a call');
    assert.equal(core.health().queueDepth, 0);
  } else {
    assert.equal(first.rotated, true);
    assert.equal(second.rotated, true);
    assert.equal(second.pinned, true);
    assert.match(second.error, /daily limit reached after rotation/i);
    assert.equal(launches, 4, 'queued sibling runs its own serialized rotation');
    assert.equal(core.health().callCount, 2);
    assert.equal(core.health().capStrategy, DECLARED_CAP_STRATEGY);
    assert.equal(core.health().queueDepth, undefined);
  }
});

test('reliability: queued stream sibling gets capped SSE, no second launch', async () => {
  let launches = 0;
  const capText = 'Daily limit reached. Come back tomorrow.';
  const core = createVeniceGuestCore({
    launchBrowser: async () => { launches += 1; return fakeBrowser(capText); },
    timing: fastTiming,
    now: () => 1000,
    sleep: async () => {},
  });
  const req = (stream) => core.fetch(new Request('https://worker.test/', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'deepseek-v4-1-flash-uncensored', prompt, stream }),
  }));
  const [a, b] = await Promise.all([req(false), req(true)]);
  assert.equal((await a.json()).capped, true);
  const text = await b.text();
  assert.match(text, /"capped":true/);
  if (IS_PARK) {
    assert.match(text, /"parked":true/);
    assert.match(text, /no rotation/);
    assert.equal(launches, 1);
  } else {
    assert.match(text, /"rotated":true/);
    assert.match(text, /daily limit reached after rotation/);
    assert.equal(launches, 4);
  }
});

test('reliability: GET advertises non-rotation reliability shape and queue depth', async () => {
  const core = createVeniceGuestCore({ launchBrowser: async () => fakeBrowser() });
  const body = await (await core.fetch(new Request('https://worker.test/'))).json();
  assert.equal(body.capStrategy, DECLARED_CAP_STRATEGY);
  if (IS_PARK) {
    assert.equal(body.queueDepth, 0);
    assert.equal(body.reliability.serializedQueue, true);
    assert.equal(body.reliability.parkRecheckInQueue, true);
    assert.equal(body.reliability.observerStreaming, true);
    assert.equal(body.reliability.warmReuse, true);
    assert.equal(body.reliability.verifiedSubmit, true);
    assert.equal(body.reliability.verifiedModelSelect, true);
    assert.equal(body.reliability.emptyReplyIsError, true);
    assert.equal(body.rotations, undefined, 'no rotation counter is advertised');
  } else {
    assert.equal(body.rotations, 0);
    assert.equal(body.serialized, true);
    assert.equal(body.streaming, true);
    // Legit-speed health shape (2026-12-31) rides alongside the
    // existing cap fields, which stay exactly as declared above.
    assert.equal(body.reliability.serializedQueue, true);
    assert.equal(body.reliability.statusEvents, true);
    assert.equal(body.reliability.launchRateLimitRetryOnce, true);
    assert.equal(body.reliability.limitsCacheMs, 15000);
    assert.equal(body.reliability.prewarm, true);
    assert.equal(body.warm.browserAlive, false);
    assert.equal(body.speed.observerStreaming, true);
  }
});


test('automatic rotation gives eight successful DeepSeek replies then eight GLM replies', async () => {
  const core = createVeniceGuestCore({
    launchBrowser: async () => fakeBrowser(),
    timing: { ...fastTiming, modelRotateEvery: 8 },
    sleep: async () => {},
  });
  const req = (extra = {}) => core.fetch(new Request('https://worker.test/', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt, ...extra }),
  }));
  const firstBatch = [];
  for (let i = 0; i < 8; i += 1) {
    const body = await (await req()).json();
    assert.equal(body.ok, true);
    firstBatch.push(body.model);
  }
  assert.ok(firstBatch.every((id) => id === 'deepseek-v4-1-flash-uncensored'));
  const healthAfterDeepSeek = core.health();
  assert.equal(healthAfterDeepSeek.modelRotation.activeModelId, 'olafangensan-glm-4.7-flash-heretic');
  assert.equal(healthAfterDeepSeek.modelRotation.remainingInCurrentBatch, 8);

  const secondBatch = [];
  for (let i = 0; i < 8; i += 1) {
    const body = await (await req()).json();
    assert.equal(body.ok, true);
    secondBatch.push(body.model);
  }
  assert.ok(secondBatch.every((id) => id === 'olafangensan-glm-4.7-flash-heretic'));
  assert.equal(core.health().modelRotation.activeModelId, 'deepseek-v4-1-flash-uncensored');
  assert.equal(core.health().modelRotation.successfulByModel['deepseek-v4-1-flash-uncensored'], 8);
  assert.equal(core.health().modelRotation.successfulByModel['olafangensan-glm-4.7-flash-heretic'], 8);
});

test('pinned model calls bypass automatic rotation and do not consume its batch', async () => {
  const core = createVeniceGuestCore({
    launchBrowser: async () => fakeBrowser(),
    timing: { ...fastTiming, modelRotateEvery: 8 },
    sleep: async () => {},
  });
  const req = (extra) => core.fetch(new Request('https://worker.test/', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt, ...extra }),
  }));
  const pinned = await (await req({ model: 'olafangensan-glm-4.7-flash-heretic', pinned: true })).json();
  assert.equal(pinned.model, 'olafangensan-glm-4.7-flash-heretic');
  assert.equal(core.health().modelRotation.activeModelId, 'deepseek-v4-1-flash-uncensored');
  assert.equal(core.health().modelRotation.successfulInCurrentBatch, 0);
});
