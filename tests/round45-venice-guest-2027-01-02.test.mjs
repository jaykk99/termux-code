/**
 * Round 45: Venice guest default moves to GLM 4.7 Flash Heretic,
 * Venice Unrestricted 1.2 joins the guest model list, and the Worker's
 * DeepSeek login-only 502 is shown plainly without a retry or fallback.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  complete,
  VENICE_GUEST_DEFAULT_MODEL,
  resetVeniceGuestProbeCache,
} from '../lib/agent.mjs';
import { directModels, listModels } from '../lib/models.mjs';
import { VENICE_TWO_DEFS, VENICE_TWO_LABEL } from '../lib/venice-two.mjs';
import {
  VENICE_DEEPSEEK_LOGIN_ONLY_MESSAGE,
  isVeniceDeepSeekLoginOnly,
} from '../lib/venice-guest.mjs';
import { autoUncensoredPlan } from '../lib/auto-uncensored.mjs';
import {
  TARGET_UNCENSORED_MODEL,
  poolProviders,
  completeWithFailover,
  resetProviderStats,
} from '../src/providers.js';

const GLM = 'olafangensan-glm-4.7-flash-heretic';
const VENICE = 'venice-uncensored-1-2';
const DEEPSEEK = 'deepseek-v4-1-flash-uncensored';
const WORKER_502 = 'Venice now needs a login for DeepSeek V4.1 Flash (1214); guests can use Venice Unrestricted 1.2 or GLM 4.7 Flash Heretic';

const jsonRes = (body, { ok = true, status = 200 } = {}) => ({
  ok, status, statusText: '',
  headers: { get: () => 'application/json' },
  json: async () => body,
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
});

async function withFetch(responder, fn) {
  const real = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method || 'GET', options });
    return responder(String(url), options, calls);
  };
  try {
    return await fn(calls);
  } finally {
    globalThis.fetch = real;
  }
}

test('round45: guest default is GLM 4.7 Flash Heretic in agent, venice-two, and pool client', () => {
  assert.equal(VENICE_GUEST_DEFAULT_MODEL, GLM);
  assert.equal(VENICE_TWO_DEFS[0].id, GLM, 'GLM leads the venice guest model list');
  assert.equal(TARGET_UNCENSORED_MODEL, GLM);
  const prev = process.env.VENICE_MODEL;
  delete process.env.VENICE_MODEL;
  try {
    assert.equal(poolProviders()[0].defaultModel, GLM);
  } finally {
    if (prev === undefined) delete process.env.VENICE_MODEL;
    else process.env.VENICE_MODEL = prev;
  }
});

test('round45: guest model list includes Venice Unrestricted 1.2 with its label', () => {
  const guest = directModels({}).filter((m) => m.provider === 'venice-guest');
  assert.deepEqual(guest.map((m) => m.id), [GLM, VENICE, DEEPSEEK]);
  const venice = guest.find((m) => m.id === VENICE);
  assert.ok(venice, 'venice-uncensored-1-2 is registered');
  assert.equal(venice.label, 'Venice Unrestricted 1.2 (Venice guest)');
  assert.equal(venice.auth, 'venice-guest');
  assert.equal(venice.free, true);
  assert.equal(venice.tools, false);
  assert.ok(VENICE_TWO_DEFS.some((d) => d.id === VENICE && d.label === 'Venice Unrestricted 1.2 (Venice guest)'));
  assert.match(VENICE_TWO_LABEL, /Venice Unrestricted 1\.2/);
});

test('round45: /models picks Venice Unrestricted 1.2 when the Worker advertises it', async () => {
  const endpoint = 'https://venice-round45.example.workers.dev';
  const env = { VENICE_GUEST_ENDPOINT: endpoint };
  await withFetch((url) => {
    if (url.startsWith(endpoint)) {
      return jsonRes({ ok: true, default: VENICE, models: [
        { id: VENICE, label: 'Venice Unrestricted 1.2' },
        { id: GLM, label: 'GLM 4.7 Flash Heretic' },
        { id: DEEPSEEK, label: 'DeepSeek V4.1 Flash Uncensored' },
      ] });
    }
    if (url.includes('aihorde.net')) return jsonRes([]);
    return jsonRes({ data: [] });
  }, async () => {
    const models = await listModels(env);
    const guest = models.filter((m) => m.provider === 'venice-guest');
    assert.deepEqual(guest.map((m) => m.id), [GLM, VENICE, DEEPSEEK]);
    assert.equal(guest.find((m) => m.id === VENICE).label, 'Venice Unrestricted 1.2 (Venice guest)');
  });
});

test('round45: DeepSeek Worker 502 login message is plain, not retried, and not capped', async () => {
  resetVeniceGuestProbeCache();
  const endpoint = 'https://venice-round45-deepseek.example.workers.dev';
  const env = { VENICE_GUEST_ENDPOINT: endpoint, VENICE_GUEST_STATE_FILE: 'off' };
  const deepseek = { ...directModels({}).find((m) => m.provider === 'venice-guest' && m.id === DEEPSEEK), url: endpoint };
  await withFetch((url, options) => {
    if (options.method === 'GET') {
      return jsonRes({ ok: true, models: [GLM, VENICE, DEEPSEEK] });
    }
    return jsonRes({ ok: false, error: WORKER_502 }, { ok: false, status: 502 });
  }, async (calls) => {
    assert.equal(isVeniceDeepSeekLoginOnly({ ok: false, error: WORKER_502 }, ''), true);
    const err = await complete(deepseek, [{ role: 'user', content: 'hi' }], env).catch((e) => e);
    assert.equal(err.message, VENICE_DEEPSEEK_LOGIN_ONLY_MESSAGE);
    assert.equal(err.message, 'venice guest: DeepSeek is login-only now, use GLM 4.7 Flash Heretic or Venice Unrestricted 1.2');
    assert.equal(err.loginOnly, true);
    assert.equal(err.retryable, false);
    assert.equal(err.terminal, true, 'terminal stops the failover walk');
    assert.equal(err.capped, undefined);
    assert.equal(calls.filter((c) => c.method === 'POST').length, 1, 'one POST, no retry');
  });
});

test('round45: worker pool client shows the DeepSeek message once and does not retry or rotate slots', async () => {
  const prevWorker = process.env.VENICE_WORKER_URLS;
  const prevBase = process.env.VENICE_BASE_URL;
  process.env.VENICE_WORKER_URLS = 'https://venice-round45-w1.example.workers.dev,https://venice-round45-w2.example.workers.dev';
  delete process.env.VENICE_BASE_URL;
  resetProviderStats({ clearDisk: true });
  try {
    let seen = null;
    const err = await withFetch((url, options) => jsonRes({ ok: false, error: WORKER_502 }, { ok: false, status: 502 }), (calls) => {
      seen = calls;
      return completeWithFailover({
        requestedModel: DEEPSEEK,
        messages: [{ role: 'user', content: 'hi' }],
        timeoutMs: 2000,
      }).catch((e) => e);
    });
    assert.equal(err.message, VENICE_DEEPSEEK_LOGIN_ONLY_MESSAGE);
    assert.equal(err.loginOnly, true);
    assert.equal(seen.length, 1, 'one request only: no retry and no slot rotation');
    assert.match(seen[0].url, /venice-round45-w1/);
  } finally {
    if (prevWorker === undefined) delete process.env.VENICE_WORKER_URLS;
    else process.env.VENICE_WORKER_URLS = prevWorker;
    if (prevBase === undefined) delete process.env.VENICE_BASE_URL;
    else process.env.VENICE_BASE_URL = prevBase;
    resetProviderStats({ clearDisk: true });
  }
});

test('round45: auto uncensored never includes a Venice guest route', () => {
  const guest = directModels({}).filter((m) => m.provider === 'venice-guest');
  const plan = autoUncensoredPlan(guest, { env: {} });
  assert.equal(plan.eligible.some((row) => row.provider === 'venice-guest'), false);
});
