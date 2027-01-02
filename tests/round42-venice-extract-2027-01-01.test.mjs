/**
 * Round 42: Venice local runner reply extraction and failure diagnostics.
 * - outerface/router JSON and error objects are never returned as a reply
 * - browser fetch network errors retry with backoff and log URL/status/body
 * - a completed UI reply is extracted only after streaming settles
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  apiCompletionWithRetry,
  describeFailure,
  extractUiReply,
  parseCompletion,
  retryWithBackoff,
  truncateBody,
  waitForUiReply,
} from '../runner/venice-extract.mjs';
import { complete } from '../runner/venice-local.mjs';

test('round42: outerface/router JSON is never returned as a model reply', () => {
  const router = JSON.stringify({
    modelId: 'venice-uncensored',
    text: 'router picked a model',
    choices: [{ message: { content: 'router text should not win' } }],
  });
  assert.equal(parseCompletion(router), '', 'router JSON is rejected even with content fields');
  assert.equal(parseCompletion({ modelId: 'x', text: 'nope' }), '');
  assert.equal(parseCompletion(JSON.stringify({ error: 'Programmatic use forbidden' })), '');
  assert.equal(parseCompletion({ error: { message: 'bad' }, venice_request_id: '1' }), '');
  assert.equal(parseCompletion('{not valid json'), '', 'broken JSON is not a reply');
  assert.equal(parseCompletion(''), '');

  const real = JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'Hello from Venice' } }] });
  assert.equal(parseCompletion(real), 'Hello from Venice');
  const sse = 'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\ndata: {"choices":[{"delta":{"content":"lo"}}]}\n\ndata: [DONE]\n';
  assert.equal(parseCompletion(sse), 'Hello');
  assert.equal(parseCompletion('plain UI reply'), 'plain UI reply');
});

test('round42: network errors retry with backoff and log URL, status and body text', async () => {
  const url = 'https://venice.ai/api/v1/chat/completions';
  const sleeps = [];
  const logs = [];
  const responses = [
    { status: 0, text: 'page-fetch: Failed to fetch' },
    { status: 503, text: 'upstream down: service unavailable and this body is long enough to need truncation '.repeat(4) },
    { status: 200, text: JSON.stringify({ choices: [{ message: { content: 'final answer' } }] }) },
  ];
  let calls = 0;
  const out = await apiCompletionWithRetry({
    url,
    id: 7,
    tries: 3,
    baseMs: 500,
    sleepFn: async (ms) => { sleeps.push(ms); },
    log: (line) => logs.push(line),
    fetchOnce: async () => responses[calls++],
  });
  assert.equal(out.status, 200);
  assert.equal(out.text, 'final answer');
  assert.equal(calls, 3, 'retried both failures');
  assert.deepEqual(sleeps, [500, 1000], 'exponential backoff');
  assert.ok(logs.some((l) => l.includes(`url=${url}`) && l.includes('status=0') && l.includes('page-fetch: Failed to fetch')));
  const second = logs.find((l) => l.includes('status=503'));
  assert.ok(second, '503 logged');
  assert.ok(second.includes('body="upstream down'), 'first 200 chars of body logged');
  assert.ok(!second.includes('truncation '.repeat(3)), 'body log is truncated to 200 chars');
});

test('round42: non-retryable error is logged once and a router 200 is rejected', async () => {
  const url = 'https://outerface.venice.ai/api/inference/model_router_v3';
  const logs = [];
  let calls = 0;
  const out = await apiCompletionWithRetry({
    url,
    id: 3,
    tries: 3,
    baseMs: 1,
    sleepFn: async () => {},
    log: (line) => logs.push(line),
    fetchOnce: async () => { calls++; return { status: 403, text: '{"error":"Programmatic use forbidden"}'.repeat(10) }; },
  });
  assert.equal(out.status, 403);
  assert.equal(calls, 1, '403 is not retried');
  assert.equal(logs.length, 1);
  assert.ok(logs[0].includes('status=403'));
  assert.ok(logs[0].includes('Programmatic use forbidden'));

  let routerCalls = 0;
  const routerOut = await apiCompletionWithRetry({
    url,
    id: 3,
    tries: 2,
    log: () => {},
    sleepFn: async () => {},
    fetchOnce: async () => {
      routerCalls++;
      return { status: 200, text: JSON.stringify({ modelId: 'venice-uncensored', text: 'router' }) };
    },
  });
  assert.equal(routerOut.status, 502, 'router response is not a success reply');
  assert.equal(routerOut.text, 'response had no completion content');
});

test('round42: retryWithBackoff retries thrown fetch errors too', async () => {
  let n = 0;
  const sleeps = [];
  const { res, attempts } = await retryWithBackoff(async () => {
    n++;
    if (n < 2) throw new Error('Failed to fetch');
    return { status: 200, text: 'ok' };
  }, { tries: 3, baseMs: 250, sleepFn: async (ms) => { sleeps.push(ms); } });
  assert.equal(attempts, 2);
  assert.equal(res.status, 200);
  assert.deepEqual(sleeps, [250]);
});

test('round42: completed UI reply is extracted after streaming settles', async () => {
  const prompt = 'Write a short node script that prints 5050';
  const partialBody = `Venice\n${prompt}\nHel`;
  const fullBody = `Venice\n${prompt}\nHello world, done.\nCopy`;
  let clock = 0;
  const sleepFn = async (ms) => { clock += ms; };
  const takeSnapshot = async () => {
    if (clock < 1600) return { bodyText: partialBody, stopVisible: true, submitDisabled: true };
    return { bodyText: fullBody, stopVisible: false, submitDisabled: false };
  };
  const out = await waitForUiReply({
    takeSnapshot,
    promptText: prompt,
    id: 5,
    pageUrl: 'https://venice.ai/chat/classic',
    maxMs: 20000,
    pollMs: 800,
    stableMs: 2000,
    idleStableMs: 4000,
    sleepFn,
    nowFn: () => clock,
  });
  assert.equal(out.status, 200);
  assert.equal(out.text, 'Hello world, done.');
  assert.equal(out.source, 'dom');
  assert.ok(clock >= 3600, 'waited until the reply text was stable for 2s');
});

test('round42: UI path logs status, body and last DOM when no reply arrives', async () => {
  const logs = [];
  let clock = 0;
  const body = 'Venice\nmy prompt\nSomething is still loading';
  const out = await waitForUiReply({
    takeSnapshot: async () => ({ bodyText: body, stopVisible: true, submitDisabled: true }),
    promptText: 'my prompt',
    pageUrl: 'https://venice.ai/chat/classic',
    id: 9,
    log: (l) => logs.push(l),
    maxMs: 1600,
    pollMs: 800,
    sleepFn: async (ms) => { clock += ms; },
    nowFn: () => clock,
  });
  assert.equal(out.status, 504);
  assert.equal(out.text, 'no reply');
  assert.ok(logs.some((l) => l.includes('status=504') && l.includes('url=https://venice.ai/chat/classic')));
  assert.ok(logs.some((l) => l.includes('last DOM text after submit') && l.includes('Something is still loading')));
});

test('round42: UI network error text is reported, not returned as the reply', async () => {
  const logs = [];
  const body = 'Venice\nmy prompt\nYour message couldn\u2019t be sent. Check your signal.';
  const out = await waitForUiReply({
    takeSnapshot: async () => ({ bodyText: body, stopVisible: false, submitDisabled: false }),
    promptText: 'my prompt',
    pageUrl: 'https://venice.ai/chat/classic',
    id: 11,
    log: (l) => logs.push(l),
    maxMs: 5000,
    sleepFn: async () => {},
    nowFn: () => 0,
  });
  assert.equal(out.status, 502);
  assert.notEqual(out.text, 'Your message couldn\u2019t be sent. Check your signal.');
  assert.ok(logs.some((l) => l.includes('status=502')));
  assert.ok(logs.some((l) => l.includes('last DOM text after submit')));
  assert.equal(truncateBody('abcdef', 3), 'abc');
  assert.match(describeFailure({ url: 'u', status: 500, body: 'x'.repeat(300) }), /body="x{200}"/);
});

function fakeIdent(id, page) { return { id, page }; }

test('round42: fake page — API retries fail, router reply rejected, UI reply extracted', async () => {
  const logs = [];
  const oldLog = console.log;
  console.log = (...a) => logs.push(a.join(' '));
  let typed = '';
  let apiCalls = 0;
  const page = {
    url: () => 'https://venice.ai/chat/classic',
    waitForSelector: async () => ({}),
    click: async () => {},
    type: async () => {},
    keyboard: { press: async () => {} },
    evaluate: async (fn, ...args) => {
      const src = String(fn);
      if (src.includes('outerface.venice.ai')) return { status: 403, text: '{"error":"Programmatic use forbidden by TOS"}' };
      if (src.includes('page-fetch')) {
        apiCalls++;
        if (apiCalls === 1) return { status: 0, text: 'page-fetch: Failed to fetch' };
        if (apiCalls === 2) return { status: 503, text: 'upstream unavailable' };
        return { status: 200, text: JSON.stringify({ modelId: 'router-model', text: 'router nope', choices: [{ message: { content: 'router nope' } }] }) };
      }
      if (src.includes('__vnCapPatched')) return undefined;
      if (src.includes('proto.set')) { typed = args[0]; return undefined; }
      if (src.includes('return btn && !btn.disabled')) return true;
      if (src.includes('btn.click()')) return true;
      if (src.includes('stopVisible')) return { bodyText: `Venice\n${typed}\nFinal UI answer.`, stopVisible: false, submitDisabled: false };
      if (src.includes('window.__vnCap || []')) return [];
      return undefined;
    },
  };
  try {
    const out = await complete(fakeIdent(42, page), {
      messages: [{ role: 'user', content: 'say hi' }],
      prompt: 'say hi',
      model: 'venice-uncensored',
    });
    assert.equal(out.status, 200);
    assert.equal(out.text, 'Final UI answer.', 'completed UI reply extracted');
    assert.ok(!out.text.includes('router nope'), 'router text never returned');
    const joined = logs.join('\n');
    assert.ok(joined.includes('pageFetch chat call attempt 1/3') && joined.includes('url=https://venice.ai/api/v1/chat/completions'));
    assert.ok(joined.includes('status=0') && joined.includes('page-fetch: Failed to fetch'));
    assert.ok(joined.includes('status=503') && joined.includes('upstream unavailable'));
    assert.ok(joined.includes('pageFetch chat call had no completion content') && joined.includes('router/error/empty JSON rejected'));
    assert.ok(joined.includes('submitted url=https://venice.ai/chat/classic via=click'), 'clicked line logged');
  } finally {
    console.log = oldLog;
  }
});

test('round42: fake page — API retry recovers with a real completion', async () => {
  const logs = [];
  const oldLog = console.log;
  console.log = (...a) => logs.push(a.join(' '));
  let apiCalls = 0;
  let uiTouched = false;
  const page = {
    url: () => { uiTouched = true; return 'https://venice.ai/chat/classic'; },
    waitForSelector: async () => { uiTouched = true; return {}; },
    click: async () => {},
    type: async () => {},
    keyboard: { press: async () => {} },
    evaluate: async (fn) => {
      const src = String(fn);
      if (src.includes('outerface.venice.ai')) return { status: 403, text: '{"error":"forbidden"}' };
      if (src.includes('page-fetch')) {
        apiCalls++;
        if (apiCalls === 1) return { status: 500, text: 'internal error body' };
        return { status: 200, text: JSON.stringify({ choices: [{ message: { content: 'API answer' } }] }) };
      }
      uiTouched = true;
      return undefined;
    },
  };
  try {
    const out = await complete(fakeIdent(43, page), {
      messages: [{ role: 'user', content: 'hi' }],
      prompt: 'hi',
      model: 'venice-uncensored',
    });
    assert.equal(out.status, 200);
    assert.equal(out.text, 'API answer');
    assert.equal(apiCalls, 2, 'retried once then succeeded');
    assert.equal(uiTouched, false, 'UI path not used after API success');
    assert.ok(logs.some((l) => l.includes('pageFetch chat call attempt 1/3') && l.includes('status=500') && l.includes('internal error body')));
  } finally {
    console.log = oldLog;
  }
});

test('round50: venice local runner does not mention outerface', () => {
  const src = readFileSync(new URL('../runner/venice-local.mjs', import.meta.url), 'utf8');
  assert.ok(!/outerface/i.test(src), 'runner/venice-local.mjs must not mention outerface');
});
