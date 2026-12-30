/**
 * Venice observer speed round 2 (2026-12-30). SIMULATED page
 * timeline only: a fake page pushes MutationObserver-style events
 * on a scripted schedule. This proves the Worker overhead math
 * (TTFT no longer quantized to the 120ms scrape poll, stability
 * tail 600ms -> stableDoneMs once generating stops, safety poll
 * instead of hot polling). It is NOT a live Venice measurement;
 * live TTFT/total wait for the post-reset probe
 * (scripts/venice-probe.mjs, max 3 guest replies).
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createVeniceGuestCore } from '../workers/venice-guest/src/core.js';
import { WORKER_TIMING } from '../workers/venice-guest/src/helpers.js';
import { complete } from '../lib/agent.mjs';
import { probePlan } from '../scripts/venice-probe.mjs';

const prompt = 'Reply with only the single word PONG.';
const bodyWith = (reply) => [
  'Search', 'Chats', prompt, '', 'GLM 4.7 Flash Heretic', '1.35s',
  'Thought Process', reply, '', 'Get Pro Access', 'GLM 4.7 Flash Heretic',
].join('\n');

function observerBrowser() {
  let submitted = false;
  let binding = null;
  let current = 'Search\nChats';
  const page = {
    keyboard: {
      press: async () => {
        submitted = true;
        // Simulated Venice paint timeline: first token at +25ms
        // (inside one old 120ms poll quantum), done at +50ms.
        setTimeout(() => {
          current = bodyWith('PON');
          binding?.({ text: current, generating: true });
        }, 25);
        setTimeout(() => {
          current = bodyWith('PONG');
          binding?.({ text: current, generating: false });
        }, 50);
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

const timing = {
  maxPromptChars: 12000, bootWaitMs: 1000, replyWaitMs: 3000,
  pollMs: 120, stablePolls: 5, safetyPollMs: 1000, stableDoneMs: 60,
  submitWaitMs: 800, submitRetryWaitMs: 800,
  keepAliveMs: 60000, capParkMs: 900000,
};

test('simulated timeline: observer delta beats poll quantum, tail is stableDoneMs', async () => {
  const core = createVeniceGuestCore({ launchBrowser: async () => observerBrowser(), timing });
  const started = Date.now();
  const response = await core.fetch(new Request('https://worker.test/', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'olafangensan-glm-4.7-flash-heretic', prompt, stream: true }),
  }));
  const text = await response.text();
  const wallMs = Date.now() - started;
  const events = text.split('\n').filter((l) => l.startsWith('data:'))
    .map((l) => JSON.parse(l.slice(5).trim()));
  assert.deepEqual(events.filter((e) => e.delta).map((e) => e.delta), ['PON', 'G']);
  const done = events.find((e) => e.done);
  assert.equal(done.ok, true);
  assert.equal(done.text, 'PONG');
  assert.ok(done.ttftMs < 120, `simulated TTFT ${done.ttftMs}ms must beat the 120ms poll quantum`);
  // Old path: first poll up to 120ms late + 600ms stable tail.
  // Observer path: done ~50ms paint + 60ms stableDoneMs (test timing).
  assert.ok(wallMs < 450, `simulated wall ${wallMs}ms, old tail alone was 600ms`);
  assert.equal(done.phases.observer, true);
  assert.ok(done.phases.observerEvents >= 2);
  assert.ok(done.phases.polls <= 2, `safety polls only, got ${done.phases.polls}`);
  assert.equal(typeof done.phases.replyMs, 'number');
  assert.equal(typeof done.phases.totalMs, 'number');
});

test('timing budget: observer tail and safety poll beat hot polling', () => {
  assert.ok(WORKER_TIMING.stableDoneMs < WORKER_TIMING.pollMs * WORKER_TIMING.stablePolls,
    `stableDone ${WORKER_TIMING.stableDoneMs} vs generating tail ${WORKER_TIMING.pollMs * WORKER_TIMING.stablePolls}`);
  assert.ok(WORKER_TIMING.safetyPollMs > WORKER_TIMING.pollMs);
  assert.ok(WORKER_TIMING.submitWaitMs < 25 * WORKER_TIMING.submitPollMs);
});

test('GET advertises observer speed shape without spending quota', async () => {
  const core = createVeniceGuestCore({ launchBrowser: async () => observerBrowser(), timing });
  const body = await (await core.fetch(new Request('https://worker.test/'))).json();
  assert.equal(body.speed.observerStreaming, true);
  assert.equal(body.speed.warmWindowMs, 60000);
  assert.equal(body.speed.dailyBrowserSeconds, 600);
});

test('client: venice-two path posts GLM with no build-probe GET', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tc-venice-two-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    calls.push({ url, method: options?.method || 'GET' });
    return {
      ok: true, status: 200, statusText: '',
      headers: { get: () => 'application/json' },
      text: async () => JSON.stringify({ ok: true, text: 'PONG', model: 'olafangensan-glm-4.7-flash-heretic' }),
    };
  };
  t.after(() => { globalThis.fetch = realFetch; });
  const model = {
    id: 'olafangensan-glm-4.7-flash-heretic', provider: 'venice-guest',
    providerLabel: 'Venice Guest', auth: 'venice-guest',
    url: 'https://venice-guest.example.workers.dev', free: true, label: 'GLM heretic',
  };
  const reply = await complete(model, [{ role: 'user', content: 'hi' }],
    { VENICE_GUEST_STATE_FILE: path.join(dir, 'state.json') }, [], { veniceTwo: true });
  assert.equal(reply.text, 'PONG');
  assert.deepEqual(calls.map((c) => c.method), ['POST'], 'no probe GET on venice-two path');
});

test('post-reset probe plan: max 3 calls, quota gate on reset', () => {
  const before = probePlan(Date.UTC(2026, 11, 30, 12, 0, 0));
  assert.equal(before.maxCalls, 3);
  assert.equal(before.quotaReady, false);
  assert.equal(before.resetAt, '2026-12-31T00:00:00.000Z');
  assert.equal(probePlan(Date.UTC(2026, 11, 31, 0, 0, 1)).quotaReady, true);
});
