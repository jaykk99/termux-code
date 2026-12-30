import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createVeniceGuestCore } from '../workers/venice-guest/src/core.js';

const prompt = 'Reply with only the single word PONG.';
const pageText = [
  'Search', 'Agentic Chat', 'Studio', 'More', 'Classic Chat', 'Folders', 'Chats',
  prompt, '', 'Invite & Earn $10', '', 'Venice Guest', '',
  'GLM 4.7 Flash Heretic', '', '1.35s', '', 'Thought Process', '', 'PONG', '',
  'Get Pro Access', '', 'GLM 4.7 Flash Heretic',
].join('\n');

function fakeBrowser(replyText = pageText) {
  const page = {
    keyboard: { press: async () => {} },
    setViewport: async () => {},
    setUserAgent: async () => {},
    emulateTimezone: async () => {},
    setExtraHTTPHeaders: async () => {},
    goto: async () => {},
    evaluate: async (fn) => {
      const source = String(fn);
      if (source.includes('querySelector("textarea, [contenteditable], input[type=text]")')) return true;
      if (source.includes('querySelectorAll("[data-message]')) return replyText;
      return undefined;
    },
  };
  return { newPage: async () => page, close: async () => {} };
}

test('Worker advertises the current two-model catalogue', async () => {
  const core = createVeniceGuestCore({ launchBrowser: async () => fakeBrowser() });
  const response = await core.fetch(new Request('https://worker.test/'));
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.capStrategy, 'park-on-cap');
  assert.equal(body.capParkMs, 900000);
  assert.deepEqual(body.models.map((m) => m.id), [
    'deepseek-v4-1-flash-uncensored',
    'olafangensan-glm-4.7-flash-heretic',
  ]);
});

test('classic GLM response is cleaned before returning to Termux-Code', async () => {
  const core = createVeniceGuestCore({
    launchBrowser: async () => fakeBrowser(),
    timing: { maxPromptChars: 12000, bootWaitMs: 100, replyWaitMs: 100, pollMs: 1, stablePolls: 2, keepAliveMs: 600000 },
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


test('empty model response is a retryable 502, never a successful blank answer', async () => {
  const core = createVeniceGuestCore({
    launchBrowser: async () => fakeBrowser(''),
    timing: { maxPromptChars: 12000, bootWaitMs: 100, replyWaitMs: 100, pollMs: 1, stablePolls: 2, keepAliveMs: 600000 },
    sleep: async () => {},
  });
  const response = await core.fetch(new Request('https://worker.test/', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'deepseek-v4-1-flash-uncensored', prompt, pinned: true }),
  }));
  const body = await response.json();
  assert.equal(response.status, 502);
  assert.equal(body.ok, false);
  assert.equal(body.retryable, true);
  assert.equal(body.pinned, true);
  assert.match(body.error, /no reply.*empty response/i);
  assert.equal(body.text, undefined);
});

test('a daily cap parks the Worker and the next request launches no browser', async () => {
  let launches = 0;
  const capText = 'Daily limit reached. Come back tomorrow.';
  const core = createVeniceGuestCore({
    launchBrowser: async () => { launches += 1; return fakeBrowser(capText); },
    timing: { maxPromptChars: 12000, bootWaitMs: 100, replyWaitMs: 100, pollMs: 1, stablePolls: 2, keepAliveMs: 600000, capParkMs: 900000 },
    now: () => 1000,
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
  assert.equal(firstBody.retryAfterMs, 900000);
  assert.equal(launches, 1);

  const second = await core.fetch(request());
  const secondBody = await second.json();
  assert.equal(secondBody.capped, true);
  assert.equal(secondBody.parked, true);
  assert.equal(secondBody.retryAfterMs, 900000);
  assert.equal(launches, 1, 'parked request must not launch another browser');
});


test('agent DeepSeek response is cleaned without classic-page assumptions', async () => {
  const deepseekText = [
    'Search', 'Agentic Chat', 'Studio', 'More', 'Folders', 'Chats',
    prompt, '', 'DeepSeek V4.1 Flash Uncensored', '1.2s', 'Thought Process', 'PONG',
    'Get Pro Access',
  ].join('\n');
  const core = createVeniceGuestCore({
    launchBrowser: async () => fakeBrowser(deepseekText),
    timing: { maxPromptChars: 12000, bootWaitMs: 100, replyWaitMs: 100, pollMs: 1, stablePolls: 2, keepAliveMs: 600000, capParkMs: 900000 },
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
  const core = createVeniceGuestCore({
    launchBrowser: async () => {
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
  assert.equal(body.rateLimitedUntil, 30_000);
  assert.equal(body.capped, undefined);
});
