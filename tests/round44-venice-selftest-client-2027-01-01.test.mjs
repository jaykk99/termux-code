/**
 * Round 44: selftest route, same-browser retry with per-attempt budget, and
 * CLI failure text that names the reason and the runner URL.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { handleSelftest, runWithIdentity } from '../runner/venice-local.mjs';
import { formatVeniceRunnerFailure, veniceRunnerFailureReason } from '../lib/venice-guest.mjs';
import { complete } from '../lib/agent.mjs';
import { completeWithFailover, resetProviderStats } from '../src/providers.js';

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

test('round44: selftest ok path returns 200 with text, ms, attempts, model and logs one line', async () => {
  const logs = [];
  const oldLog = console.log;
  console.log = (...a) => logs.push(a.join(' '));
  let seenArgs = null;
  try {
    const res = fakeRes();
    await handleSelftest(fakeReq({ prompt: 'say ok' }), res, {
      runWithIdentity: async (fn, deadline) => {
        seenArgs = { fn, deadline, now: Date.now() };
        return {
          out: { status: 200, text: 'ok' },
          ident: { id: 1 },
          attempts: 1,
          failed: false,
          lastReason: '',
        };
      },
      pool: { release() {} },
      models: async () => ['deepseek-v4-1-flash-uncensored'],
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers['content-type'], 'application/json');
    const body = JSON.parse(res.body());
    assert.equal(body.ok, true);
    assert.equal(body.text, 'ok');
    assert.equal(body.attempts, 1);
    assert.equal(body.model, 'deepseek-v4-1-flash-uncensored');
    assert.equal(body.lastReason, null);
    assert.ok(Number.isFinite(body.ms) && body.ms >= 0);
    assert.equal(typeof seenArgs.fn, 'function', 'selftest calls the real complete path');
    assert.ok(seenArgs.deadline > seenArgs.now && seenArgs.deadline - seenArgs.now <= 300500, 'one request deadline passed');
    assert.ok(!res.body().includes('data:'), 'selftest does not start a stream');
    assert.ok(logs.some((l) => /selftest ok=true ms=\d+ attempts=1 chars=2/.test(l)), logs.join(' | '));
  } finally {
    console.log = oldLog;
  }
});

test('round44: selftest fail path returns non-200 with reason, attempts and chars=0 log', async () => {
  const logs = [];
  const oldLog = console.log;
  console.log = (...a) => logs.push(a.join(' '));
  try {
    const res = fakeRes();
    await handleSelftest(fakeReq({ prompt: 'say ok' }), res, {
      runWithIdentity: async () => ({
        out: { status: 504, text: 'no reply' },
        ident: null,
        attempts: 2,
        failed: true,
        lastReason: '504: no reply',
      }),
      pool: { release() {} },
      models: async () => ['m'],
    });
    assert.equal(res.status, 504, 'failed selftest is not 200');
    assert.equal(res.headers['content-type'], 'application/json');
    const body = JSON.parse(res.body());
    assert.equal(body.ok, false);
    assert.equal(body.text, '');
    assert.equal(body.attempts, 2);
    assert.equal(body.lastReason, '504: no reply');
    assert.match(body.error.message, /no reply/);
    assert.ok(logs.some((l) => /selftest ok=false ms=\d+ attempts=2 chars=0/.test(l)), logs.join(' | '));
  } finally {
    console.log = oldLog;
  }
});

test('round44: soft failure retries in the same browser, with per-attempt budget, and deadline ends it', async () => {
  const logs = [];
  const oldLog = console.log;
  console.log = (...a) => logs.push(a.join(' '));
  let id = 0;
  const pool = {
    acquired: 0,
    recycled: [],
    released: [],
    discarded: [],
    async acquire() {
      this.acquired++;
      return { id: ++id, uses: 0, busy: true, seed: 1, ua: 'ua' };
    },
    async recyclePage(ident) { this.recycled.push(ident.id); return ident; },
    release(ident) { this.released.push(ident.id); },
    discard(ident) { this.discarded.push(ident.id); },
  };
  const budgets = [];
  const started = Date.now();
  try {
    const run = await runWithIdentity(async (ident, model, budget) => {
      budgets.push(budget);
      if (budgets.length === 1) return { status: 504, text: 'no reply' };
      await new Promise((r) => setTimeout(r, 120));
      return { status: 504, text: 'no reply' };
    }, started + 80, pool);
    const elapsed = Date.now() - started;
    assert.equal(run.failed, true);
    assert.equal(run.out.status, 504);
    assert.equal(run.out.text, 'no reply');
    assert.equal(run.attempts, 2, 'two attempts, then deadline ends the call');
    assert.equal(pool.acquired, 1, 'no second browser acquire');
    assert.deepEqual(pool.recycled, [1], 'same browser gets a new page');
    assert.deepEqual(pool.discarded, [], 'soft failure on last attempt does not discard');
    assert.deepEqual(pool.released, [1], 'last attempt releases the identity');
    assert.ok(elapsed < 1000, `deadline ended the call promptly, took ${elapsed}ms`);
    assert.equal(budgets.length, 2);
    assert.ok(budgets[0] <= 120000 && budgets[0] > 0, 'first budget capped by reply wait');
    assert.ok(budgets[1] <= budgets[0], 'second budget uses remaining time');
    assert.ok(logs.some((l) => l.includes('second attempt in same browser id=1')), logs.join(' | '));
    assert.ok(logs.some((l) => l.includes('venice call gave up after 2 attempts: 504: no reply')), logs.join(' | '));
  } finally {
    console.log = oldLog;
  }
});

test('round44: runner error text names reason, attempts and URL for the CLI', async () => {
  const url = 'http://127.0.0.1:8787';
  const data = { error: { message: 'venice call failed: 504: no reply', attempts: 2, lastReason: '504: no reply' } };
  assert.equal(veniceRunnerFailureReason({ status: 504, data }), 'no reply after 2 attempts (504)');
  assert.equal(
    formatVeniceRunnerFailure({ status: 504, data, url }),
    `venice: no reply after 2 attempts (504) at ${url}`,
  );

  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify(data), {
    status: 504,
    headers: { 'content-type': 'application/json' },
  });
  try {
    const guestModel = {
      id: 'deepseek-v4-1-flash-uncensored',
      provider: 'venice-guest',
      providerLabel: 'Venice Guest',
      auth: 'venice-guest',
      url,
    };
    const env = { VENICE_GUEST_ENDPOINT: url, VENICE_GUEST_STATE_FILE: 'off' };
    await assert.rejects(
      () => complete(guestModel, [{ role: 'user', content: 'hi' }], env),
      (err) => {
        assert.match(err.message, /venice: no reply after 2 attempts \(504\) at http:\/\/127\.0\.0\.1:8787/);
        return true;
      },
    );
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('round44: local runner pool client prints the runner reason and URL', async () => {
  const url = 'http://127.0.0.1:8787';
  const prevWorker = process.env.VENICE_WORKER_URLS;
  const prevBase = process.env.VENICE_BASE_URL;
  const realFetch = globalThis.fetch;
  process.env.VENICE_WORKER_URLS = url;
  delete process.env.VENICE_BASE_URL;
  resetProviderStats();
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Response(JSON.stringify({
      error: { message: 'venice call failed: 504: no reply', attempts: 2, lastReason: '504: no reply' },
    }), { status: 504, headers: { 'content-type': 'application/json' } });
  };
  try {
    await assert.rejects(
      () => completeWithFailover({ messages: [{ role: 'user', content: 'hi' }], timeoutMs: 2000 }),
      (err) => {
        assert.match(err.message, /venice: no reply after 2 attempts \(504\) at http:\/\/127\.0\.0\.1:8787/);
        return true;
      },
    );
    assert.ok(calls >= 1, 'called the local runner');
  } finally {
    globalThis.fetch = realFetch;
    if (prevWorker === undefined) delete process.env.VENICE_WORKER_URLS;
    else process.env.VENICE_WORKER_URLS = prevWorker;
    if (prevBase === undefined) delete process.env.VENICE_BASE_URL;
    else process.env.VENICE_BASE_URL = prevBase;
    resetProviderStats();
  }
});
