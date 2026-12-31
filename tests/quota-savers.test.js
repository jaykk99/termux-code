import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';

import {
  resetProviderStats,
  markCooldown,
  completeWithFailover,
  probePool,
  formatProbeReport,
  getCacheStats,
  TARGET_UNCENSORED_MODEL,
} from '../src/providers.js';

// Keep provider state out of the project folder during tests.
process.env.TERMUX_CODE_STATUS_FILE = path.join(os.tmpdir(), 'termux-code-quota-savers-state.json');

test('quota savers: identical final reply is reused without a second request', async () => {
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return new Response(
      JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'same-answer' } }], usage: {} }),
      { status: 200 }
    );
  };
  try {
    resetProviderStats();
    const req = { requestedModel: TARGET_UNCENSORED_MODEL, messages: [{ role: 'user', content: 'same question' }], freeOnly: true };
    const a = await completeWithFailover(req);
    const b = await completeWithFailover(req);
    assert.equal(a.message.content, 'same-answer');
    assert.equal(b.message.content, 'same-answer');
    assert.equal(b.cached, true);
    assert.equal(calls, 1, 'Second identical request spends no quota');
    assert.equal(getCacheStats().hits, 1);
  } finally {
    globalThis.fetch = realFetch;
    resetProviderStats();
  }
});

test('quota savers: tool-call decisions are never replayed from cache', async () => {
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return new Response(
      JSON.stringify({
        choices: [{ message: { role: 'assistant', content: '', tool_calls: [{ id: 't1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.txt"}' } }] } }],
        usage: {},
      }),
      { status: 200 }
    );
  };
  try {
    resetProviderStats();
    const req = {
      requestedModel: TARGET_UNCENSORED_MODEL,
      messages: [{ role: 'user', content: 'edit a' }],
      tools: [{ type: 'function', function: { name: 'read_file', parameters: { type: 'object', properties: {} } } }],
      freeOnly: true,
    };
    await completeWithFailover(req);
    await completeWithFailover(req);
    assert.equal(calls, 2, 'Tool decisions are re-asked, not cached');
    assert.equal(getCacheStats().entries, 0);
  } finally {
    globalThis.fetch = realFetch;
    resetProviderStats();
  }
});

test('quota savers: a slot that rejected tools goes straight to plain chat next time', async () => {
  const realFetch = globalThis.fetch;
  const bodies = [];
  resetProviderStats();
  globalThis.fetch = async (_url, opts) => {
    const body = JSON.parse(opts.body);
    bodies.push(body);
    if (body.tools) return new Response(JSON.stringify({ error: 'tools are not supported by this model' }), { status: 400 });
    return new Response(
      JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'plain-ok' } }], usage: {} }),
      { status: 200 }
    );
  };
  try {
    const tools = [{ type: 'function', function: { name: 'read_file', parameters: { type: 'object', properties: {} } } }];
    await completeWithFailover({ requestedModel: '', messages: [{ role: 'user', content: 'q1' }], tools, freeOnly: true });
    const second = await completeWithFailover({ requestedModel: '', messages: [{ role: 'user', content: 'q2' }], tools, freeOnly: true });
    assert.equal(second.message.content, 'plain-ok');
    assert.equal(bodies.length, 3, 'Second turn skips the doomed tools request');
    assert.ok(bodies[0].tools, 'First attempt used tools');
    assert.equal(bodies[1].tools, undefined);
    assert.equal(bodies[2].tools, undefined, 'Second turn goes straight to plain chat');
  } finally {
    globalThis.fetch = realFetch;
    resetProviderStats();
  }
});

test('quota savers: a 429 rotates to the next slot without retrying the exhausted one', async () => {
  const realFetch = globalThis.fetch;
  process.env.VENICE_WORKER_URLS = 'https://w1.example.dev,https://w2.example.dev';
  const hits = { w1: 0, w2: 0 };
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('w1.')) {
      hits.w1 += 1;
      return new Response(JSON.stringify({ error: 'guest quota exhausted' }), { status: 429 });
    }
    hits.w2 += 1;
    return new Response(
      JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'from-w2' } }], usage: {} }),
      { status: 200 }
    );
  };
  try {
    resetProviderStats();
    const res = await completeWithFailover({
      requestedModel: TARGET_UNCENSORED_MODEL,
      messages: [{ role: 'user', content: 'hi' }],
    });
    assert.equal(res.providerId, 'venice-w2');
    assert.equal(hits.w1, 1, 'Exhausted slot is tried once, then parked');
    assert.equal(hits.w2, 1);
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.VENICE_WORKER_URLS;
    resetProviderStats();
  }
});

test('quota savers: /usage skips parked slots unless --all is requested', async () => {
  const realFetch = globalThis.fetch;
  process.env.VENICE_WORKER_URLS = 'https://w1.example.dev,https://w2.example.dev';
  const hits = { w1: 0, w2: 0 };
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('w1.')) hits.w1 += 1;
    else hits.w2 += 1;
    return new Response(
      JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'p' } }], usage: {} }),
      { status: 200 }
    );
  };
  try {
    resetProviderStats();
    markCooldown('venice-w1', 60 * 60 * 1000);
    const results = await probePool();
    assert.equal(hits.w1, 0, 'Parked slot is not probed');
    assert.equal(hits.w2, 1);
    const byId = Object.fromEntries(results.map((r) => [r.id, r]));
    assert.equal(byId['venice-w1'].status, 'parked');
    assert.equal(byId['venice-w2'].status, 'ok');
    const report = formatProbeReport(results);
    assert.match(report, /\[PARKED\].*Venice Worker #1/);
    assert.match(report, /Available now: 1\/2 slot\(s\)/);

    const all = await probePool({ includeParked: true });
    assert.equal(hits.w1, 1, 'includeParked forces the probe');
    assert.equal(all.find((r) => r.id === 'venice-w1').status, 'ok');
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.VENICE_WORKER_URLS;
    resetProviderStats();
  }
});
