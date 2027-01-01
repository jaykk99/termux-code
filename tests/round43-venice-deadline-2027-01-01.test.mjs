/**
 * Round 43: the Venice local runner must end failed calls with a deadline
 * and report a non-200 JSON error, never loop forever or open an empty stream.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { handleNative, handleOpenAI, runWithIdentity } from '../runner/venice-local.mjs';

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
    write(chunk) {
      this.chunks.push(String(chunk));
      return true;
    },
    end(chunk) {
      if (chunk) this.chunks.push(String(chunk));
      this.ended = true;
      this.writableEnded = true;
    },
    getHeader(name) {
      if (!this.headers) return undefined;
      const key = Object.keys(this.headers).find((k) => k.toLowerCase() === name.toLowerCase());
      return key ? this.headers[key] : undefined;
    },
    body() { return this.chunks.join(''); },
  };
}

function fakePool() {
  let id = 0;
  return {
    served: 0,
    acquired: 0,
    released: [],
    discarded: [],
    async acquire() {
      this.acquired++;
      return { id: ++id, uses: 0, busy: true };
    },
    release(ident) { this.released.push(ident.id); },
    discard(ident) { this.discarded.push(ident.id); },
  };
}

test('round43: a call that always returns no reply ends at the attempt cap, not forever', async () => {
  const logs = [];
  const oldLog = console.log;
  console.log = (...a) => logs.push(a.join(' '));
  const pool = fakePool();
  const started = Date.now();
  try {
    const run = await runWithIdentity(
      async () => ({ status: 504, text: 'no reply' }),
      Date.now() + 30000,
      pool,
    );
    const elapsed = Date.now() - started;
    assert.equal(run.failed, true);
    assert.equal(run.out.status, 504);
    assert.equal(run.out.text, 'no reply');
    assert.equal(run.attempts, 3, 'hard attempt cap stops the loop');
    assert.equal(run.ident, null, 'identity already released on the last attempt');
    assert.ok(elapsed < 5000, `ended quickly, took ${elapsed}ms`);
    assert.deepEqual(pool.discarded, [1, 2], 'soft failures discard until the last attempt');
    assert.deepEqual(pool.released, [3], 'last attempt releases the identity instead of discarding it');
    assert.ok(
      logs.some((l) => l.includes('venice call gave up after 3 attempts: 504: no reply')),
      `gave-up line logged: ${logs.join(' | ')}`,
    );
  } finally {
    console.log = oldLog;
  }
});

test('round43: a call past its deadline ends with the last failure, not another rotation', async () => {
  const logs = [];
  const oldLog = console.log;
  console.log = (...a) => logs.push(a.join(' '));
  const pool = fakePool();
  const started = Date.now();
  try {
    const run = await runWithIdentity(
      async () => {
        await new Promise((r) => setTimeout(r, 80));
        return { status: 504, text: 'no reply' };
      },
      Date.now() + 50,
      pool,
    );
    const elapsed = Date.now() - started;
    assert.equal(run.failed, true);
    assert.equal(run.attempts, 1, 'deadline stops after the in-flight attempt');
    assert.equal(run.out.status, 504);
    assert.equal(run.out.text, 'no reply');
    assert.ok(elapsed < 1000, `deadline respected, took ${elapsed}ms`);
    assert.deepEqual(pool.discarded, []);
    assert.deepEqual(pool.released, [1], 'last attempt just releases the identity');
    assert.ok(logs.some((l) => l.includes('venice call gave up after 1 attempts: 504: no reply')));
  } finally {
    console.log = oldLog;
  }
});

test('round43: a failed stream request answers with a JSON error and non-200 status, never an empty stream', async () => {
  const failedRun = async () => ({
    out: { status: 504, text: 'no reply' },
    ident: null,
    attempts: 3,
    failed: true,
    lastReason: '504: no reply',
  });
  for (const [name, handler, body] of [
    ['openai', handleOpenAI, { model: 'm', stream: true, messages: [{ role: 'user', content: 'hi' }] }],
    ['native', handleNative, { model: 'm', stream: true, prompt: 'hi' }],
  ]) {
    const res = fakeRes();
    await handler(fakeReq(body), res, {
      runWithIdentity: failedRun,
      pool: fakePool(),
      models: async () => ['m'],
    });
    assert.equal(res.status, 504, `${name}: non-200 status`);
    assert.equal(res.headers['content-type'], 'application/json', `${name}: JSON response, not SSE`);
    assert.equal(res.headersSent, true);
    assert.equal(res.ended, true, `${name}: response ended`);
    const text = res.body();
    assert.ok(!text.includes('data:'), `${name}: no SSE frames`);
    assert.doesNotMatch(text, /text\/event-stream/);
    const parsed = JSON.parse(text);
    assert.equal(parsed.error.attempts, 3, `${name}: attempts reported`);
    assert.equal(parsed.error.lastReason, '504: no reply', `${name}: reason reported`);
    assert.match(parsed.error.message, /504: no reply/);
  }
});

test('round43: failed non-stream calls return the real status and error body, not HTTP 200', async () => {
  const failedRun = async () => ({
    out: { status: 502, text: 'send failed (network)' },
    ident: null,
    attempts: 3,
    failed: true,
    lastReason: '502: send failed (network)',
  });
  const openai = fakeRes();
  await handleOpenAI(
    fakeReq({ model: 'm', stream: false, messages: [{ role: 'user', content: 'hi' }] }),
    openai,
    { runWithIdentity: failedRun, pool: fakePool(), models: async () => ['m'] },
  );
  assert.equal(openai.status, 502);
  const o = JSON.parse(openai.body());
  assert.equal(o.error.attempts, 3);
  assert.match(o.error.message, /send failed \(network\)/);
  assert.equal(o.choices, undefined, 'no fake choices on failure');

  const native = fakeRes();
  await handleNative(
    fakeReq({ model: 'm', stream: false, prompt: 'hi' }),
    native,
    { runWithIdentity: failedRun, pool: fakePool(), models: async () => ['m'] },
  );
  assert.equal(native.status, 502);
  const n = JSON.parse(native.body());
  assert.equal(n.error.attempts, 3);
  assert.match(n.error.message, /send failed \(network\)/);
  assert.equal(n.text, undefined, 'no fake text on failure');
});

test('round43: a successful call still returns 200 with the reply text', async () => {
  const pool = fakePool();
  const ident = { id: 1 };
  const okRun = async () => ({ out: { status: 200, text: 'hello from venice' }, ident, attempts: 1, failed: false });
  const openai = fakeRes();
  await handleOpenAI(
    fakeReq({ model: 'm', stream: false, messages: [{ role: 'user', content: 'hi' }] }),
    openai,
    { runWithIdentity: okRun, pool, models: async () => ['m'] },
  );
  assert.equal(openai.status, 200);
  const o = JSON.parse(openai.body());
  assert.equal(o.choices[0].message.content, 'hello from venice');
  assert.deepEqual(pool.released, [1], 'identity released after success');

  const native = fakeRes();
  await handleNative(
    fakeReq({ model: 'm', stream: false, prompt: 'hi' }),
    native,
    { runWithIdentity: okRun, pool, models: async () => ['m'] },
  );
  assert.equal(native.status, 200);
  assert.equal(JSON.parse(native.body()).text, 'hello from venice');

  const empty = fakeRes();
  await handleOpenAI(
    fakeReq({ model: 'm', stream: false, messages: [{ role: 'user', content: 'hi' }] }),
    empty,
    {
      runWithIdentity: async () => ({ out: { status: 200, text: '' }, ident: null, attempts: 1, failed: false }),
      pool,
      models: async () => ['m'],
    },
  );
  assert.equal(empty.status, 502, 'empty reply text is not a 200 success');
});
