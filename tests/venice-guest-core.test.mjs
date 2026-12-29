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

function fakeBrowser() {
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
      if (source.includes('querySelectorAll("[data-message]')) return pageText;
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
