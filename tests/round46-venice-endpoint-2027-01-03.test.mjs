/**
 * Round 46: pick one Venice guest endpoint per session. Use the local
 * runner only when /health says ok:true and its browser is usable (and
 * no failed selftest is recorded); otherwise use the remote Worker URL.
 * Never switch endpoints after a failed guest call.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import {
  handleHealth,
  handleSelftest,
  resetRunnerHealthState,
} from '../runner/venice-local.mjs';
import {
  resolveVeniceGuestEndpoint,
  configureVeniceGuestEndpoint,
  veniceRunnerHealthVerdict,
  formatVeniceGuestEndpointLine,
  isLocalVeniceUrl,
  LOCAL_VENICE_RUNNER_URL,
  VENICE_GUEST_WORKER_URL,
} from '../lib/venice-guest-endpoint.mjs';
import { runWithIdentity } from '../runner/venice-local.mjs';
import { complete } from '../lib/agent.mjs';

function fakeReq(body) {
  return Readable.from([Buffer.from(JSON.stringify(body))]);
}

function fakeRes() {
  return {
    status: 0,
    headers: null,
    headersSent: false,
    writableEnded: false,
    ended: false,
    chunks: [],
    writeHead(code, headers) {
      this.status = code;
      this.headers = headers;
      this.headersSent = true;
      return this;
    },
    write(chunk) { this.chunks.push(String(chunk)); return true; },
    end(chunk) { if (chunk) this.chunks.push(String(chunk)); this.ended = true; this.writableEnded = true; },
    getHeader(name) {
      if (!this.headers) return undefined;
      const key = Object.keys(this.headers).find((k) => k.toLowerCase() === name.toLowerCase());
      return key ? this.headers[key] : undefined;
    },
    body() { return this.chunks.join(''); },
  };
}

const emptyPool = { stats: () => ({ live: 0 }) };

test('round46: runner /health reports browser ok or unavailable from a real check', async () => {
  resetRunnerHealthState();
  const okRes = fakeRes();
  await handleHealth({}, okRes, { checkBrowser: async () => true, pool: emptyPool });
  const okBody = JSON.parse(okRes.body());
  assert.equal(okRes.status, 200);
  assert.equal(okBody.ok, true);
  assert.equal(okBody.browser, 'ok');

  resetRunnerHealthState();
  const badRes = fakeRes();
  await handleHealth({}, badRes, {
    checkBrowser: async () => { throw new Error("Cannot find package 'puppeteer'"); },
    pool: emptyPool,
  });
  const badBody = JSON.parse(badRes.body());
  assert.equal(badRes.status, 200);
  assert.equal(badBody.ok, true, 'endpoint is up');
  assert.equal(badBody.browser, 'unavailable', 'browser launch failure is reported');
});

test('round46: last selftest failed marks health browser unavailable; ok marks browser ok', async () => {
  resetRunnerHealthState();
  const failRes = fakeRes();
  await handleSelftest(fakeReq({ prompt: 'say ok' }), failRes, {
    runWithIdentity: async () => ({
      out: { status: 504, text: 'no reply' },
      ident: null, attempts: 2, failed: true, lastReason: '504: no reply',
    }),
    pool: { release() {} },
    models: async () => ['olafangensan-glm-4.7-flash-heretic'],
  });
  assert.equal(failRes.status, 504);
  const afterFail = fakeRes();
  await handleHealth({}, afterFail, { checkBrowser: async () => true, pool: emptyPool });
  const failHealth = JSON.parse(afterFail.body());
  assert.equal(failHealth.ok, true);
  assert.equal(failHealth.lastSelftest, 'failed');
  assert.equal(failHealth.browser, 'unavailable');

  resetRunnerHealthState();
  const okRes = fakeRes();
  await handleSelftest(fakeReq({ prompt: 'say ok' }), okRes, {
    runWithIdentity: async () => ({
      out: { status: 200, text: 'ok' },
      ident: null, attempts: 1, failed: false, lastReason: '',
    }),
    pool: { release() {} },
    models: async () => ['olafangensan-glm-4.7-flash-heretic'],
  });
  assert.equal(okRes.status, 200);
  const afterOk = fakeRes();
  await handleHealth({}, afterOk, {
    checkBrowser: async () => { throw new Error('must not re-check after selftest ok'); },
    pool: emptyPool,
  });
  const okHealth = JSON.parse(afterOk.body());
  assert.equal(okHealth.lastSelftest, 'ok');
  assert.equal(okHealth.browser, 'ok');
});

test('round46: startup picks the remote Worker when the runner is down or browser unavailable', async () => {
  assert.equal(VENICE_GUEST_WORKER_URL, 'https://venice-guest.jayomer1234.workers.dev');
  const down = await resolveVeniceGuestEndpoint({
    env: {},
    fetchImpl: async () => { throw new Error('ECONNREFUSED'); },
    startRunner: async () => false,
  });
  assert.deepEqual(down, {
    kind: 'worker', url: VENICE_GUEST_WORKER_URL, reason: 'local runner down',
    setLocal: false, endpointSetByEnv: false,
  });
  assert.match(formatVeniceGuestEndpointLine(down), /^venice guest: using worker at https:\/\/venice-guest\.jayomer1234\.workers\.dev \(local runner down\)$/);

  let startCalls = 0;
  const noBrowser = await resolveVeniceGuestEndpoint({
    env: {},
    fetchImpl: async () => ({ ok: true, json: async () => ({ ok: true, browser: 'unavailable' }) }),
    startRunner: async () => { startCalls += 1; return true; },
  });
  assert.equal(noBrowser.kind, 'worker');
  assert.equal(noBrowser.url, VENICE_GUEST_WORKER_URL);
  assert.equal(noBrowser.reason, 'local runner browser unavailable');
  assert.equal(startCalls, 0, 'do not spawn another runner when it reported a bad browser');

  const failedSelftest = await resolveVeniceGuestEndpoint({
    env: {},
    fetchImpl: async () => ({ ok: true, json: async () => ({ ok: true, browser: 'ok', lastSelftest: 'failed' }) }),
  });
  assert.equal(failedSelftest.kind, 'worker');
  assert.equal(failedSelftest.url, VENICE_GUEST_WORKER_URL);
  assert.equal(failedSelftest.reason, 'local runner last selftest failed');
  assert.equal(veniceRunnerHealthVerdict({ ok: true, browser: 'ok', lastSelftest: 'failed' }).usable, false);
});

test('round46: startup picks the local runner only when health says browser ok', async () => {
  const local = await resolveVeniceGuestEndpoint({
    env: {},
    fetchImpl: async () => ({ ok: true, json: async () => ({ ok: true, browser: 'ok' }) }),
  });
  assert.equal(local.kind, 'local runner');
  assert.equal(local.url, LOCAL_VENICE_RUNNER_URL);
  assert.equal(local.reason, 'health ok and browser ok');
  assert.equal(local.setLocal, true);

  const fromSelftest = await resolveVeniceGuestEndpoint({
    env: {},
    fetchImpl: async () => ({ ok: true, json: async () => ({ ok: true, browser: 'ok', lastSelftest: 'ok' }) }),
  });
  assert.equal(fromSelftest.kind, 'local runner');
  assert.equal(fromSelftest.reason, 'last selftest ok');

  const env = {};
  const saved = await configureVeniceGuestEndpoint({
    env,
    fetchImpl: async () => ({ ok: true, json: async () => ({ ok: true, browser: 'ok' }) }),
  });
  assert.equal(saved.line, formatVeniceGuestEndpointLine(saved));
  assert.equal(env.VENICE_WORKER_URLS, LOCAL_VENICE_RUNNER_URL);
  assert.equal(env.VENICE_GUEST_ENDPOINT, LOCAL_VENICE_RUNNER_URL);

  const workerEnv = {};
  const worker = await configureVeniceGuestEndpoint({
    env: workerEnv,
    fetchImpl: async () => ({ ok: true, json: async () => ({ ok: true, browser: 'unavailable' }) }),
  });
  assert.equal(worker.kind, 'worker');
  assert.equal(workerEnv.VENICE_WORKER_URLS, VENICE_GUEST_WORKER_URL);
  assert.equal(workerEnv.VENICE_GUEST_ENDPOINT, VENICE_GUEST_WORKER_URL);

  const explicit = await resolveVeniceGuestEndpoint({
    env: { VENICE_GUEST_ENDPOINT: 'https://custom-worker.example' },
    fetchImpl: async () => { throw new Error('must not probe with an explicit endpoint'); },
  });
  assert.equal(explicit.kind, 'worker');
  assert.equal(explicit.url, 'https://custom-worker.example');
  assert.equal(isLocalVeniceUrl(LOCAL_VENICE_RUNNER_URL), true);
  assert.equal(isLocalVeniceUrl(VENICE_GUEST_WORKER_URL), false);
});

test('round46: startup can use a freshly started runner once its health reports browser ok', async () => {
  let probes = 0;
  let starts = 0;
  const choice = await resolveVeniceGuestEndpoint({
    env: {},
    fetchImpl: async () => {
      probes += 1;
      if (probes === 1) throw new Error('ECONNREFUSED');
      return { ok: true, json: async () => ({ ok: true, browser: 'ok' }) };
    },
    startRunner: async () => { starts += 1; return true; },
  });
  assert.equal(starts, 1);
  assert.equal(probes, 2);
  assert.equal(choice.kind, 'local runner');
  assert.equal(choice.url, LOCAL_VENICE_RUNNER_URL);
});


test('round46: guest quota and upstream 429 stop without rotating identities', async () => {
  for (const message of ['daily guest quota reached', 'rate limit; too many requests']) {
    const ident = { id: 7, uses: 2 };
    const calls = { acquire: 0, release: 0, discard: 0 };
    const pool = {
      acquire: async () => { calls.acquire += 1; return ident; },
      release: () => { calls.release += 1; },
      discard: () => { calls.discard += 1; },
      served: 0,
    };
    const run = await runWithIdentity(async () => ({ status: 429, text: message }), Date.now() + 5000, pool);
    assert.equal(run.failed, true);
    assert.equal(run.out.status, 429);
    assert.equal(calls.acquire, 1, 'one identity attempt only');
    assert.equal(calls.release, 1, 'return the existing browser to the pool');
    assert.equal(calls.discard, 0, 'do not cycle to a fresh identity');
  }
});

test('round46: failed local guest call never retries the remote Worker endpoint', async () => {
  const realFetch = globalThis.fetch;
  const endpoint = 'http://127.0.0.1:8787';
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return new Response(JSON.stringify({ error: 'local runner failed' }), {
      status: 503,
      headers: { 'content-type': 'application/json' },
    });
  };
  try {
    const model = {
      id: 'olafangensan-glm-4.7-flash-heretic',
      provider: 'venice-guest',
      providerLabel: 'Venice Guest',
      auth: 'venice-guest',
      url: endpoint,
      free: true,
    };
    const env = { VENICE_GUEST_ENDPOINT: endpoint, VENICE_GUEST_STATE_FILE: 'off' };
    await assert.rejects(
      () => complete(model, [{ role: 'user', content: 'hi' }], env),
      /Venice guest: HTTP 503/,
    );
    assert.equal(calls.length, 1, 'one guest attempt only');
    assert.ok(calls.every((u) => u.startsWith(endpoint)), calls.join(', '));
    assert.ok(!calls.some((u) => u.includes('jayomer1234.workers.dev')), 'remote Worker was never called');
  } finally {
    globalThis.fetch = realFetch;
  }
});
