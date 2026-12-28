import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { directModels } from '../lib/models.mjs';
import { buildFailoverPlan, completeWithFailover, FailureTracker, isLabelledSameFamilySubstitute } from '../lib/failover.mjs';
import { orderRoutes } from '../lib/task-routing.mjs';
import { preflightRoutes } from '../lib/queue-race.mjs';
import { classifyChatIntent, exactReplyText } from '../lib/chat-intent.mjs';
import { formatFinalReply } from '../lib/reply-guard.mjs';
import { complete, clearHordeProbeCache } from '../lib/agent.mjs';
import { clearHordeWorkerMemory } from '../lib/models.mjs';

const jsonRes = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'content-type': 'application/json' },
});

async function withServer(handler, fn) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    return await fn(`http://127.0.0.1:${port}/v1/chat/completions`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('audit3 core: keyless priority follows the 2026-12-28 honest route order with OVH last', () => {
  const horde = { id: 'GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3', provider: 'horde', auth: 'horde', free: true, tools: true, url: 'https://aihorde.net/api/v2/generate/text/async' };
  const models = [horde, ...directModels({})];
  const plan = buildFailoverPlan(models);
  const order = plan.map((m) => m.provider);
  const first = order.findIndex((p) => p === 'abliteratedai');
  assert.ok(first >= 0);
  // Brief order (owner brief 2026-12-28): AbliteratedAI -> GrexLabs ->
  // vireonix/auto -> OVH DeepSeek -> freeseek DeepSeek -> Inferway -> FLM
  // -> APIsFreeLLM (apisfreellm, apiaifree) -> Kilo free -> BlockRun free
  // -> Horde (GLM Steam low priority) -> venice-guest last resort.
  const idx = (p) => order.indexOf(p);
  assert.ok(idx('grexlabs') < idx('vireonix'));
  assert.ok(idx('vireonix') < idx('ovh'));
  assert.ok(idx('ovh') < idx('freeseek'));
  assert.ok(idx('freeseek') < idx('inferway'));
  assert.ok(idx('inferway') < idx('flm'));
  assert.ok(idx('flm') < idx('apisfreellm'));
  assert.ok(idx('apisfreellm') < idx('apiaifree'));
  assert.ok(idx('apiaifree') < idx('kilo'));
  assert.ok(idx('kilo') < idx('blockrun'));
  assert.ok(idx('blockrun') < idx('horde'));
  assert.ok(idx('inferway') < idx('apiaifree'));
  const fast = orderRoutes(plan, 'fast').map((m) => m.provider);
  assert.ok(fast.indexOf('grexlabs') < fast.indexOf('horde'));
  assert.ok(fast.indexOf('vireonix') < fast.indexOf('ovh'));
  assert.ok(fast.indexOf('ovh') < fast.indexOf('freeseek'));
  const { eligible } = preflightRoutes(plan, { tracker: null });
  assert.equal(eligible[0].provider, 'abliteratedai');
  const ep = eligible.map((m) => m.provider);
  assert.ok(ep.indexOf('inferway') < ep.indexOf('apiaifree'));
  assert.ok(ep.indexOf('apiaifree') < ep.indexOf('horde'));
  assert.equal(directModels({}).find((m) => m.provider === 'apiaifree')?.tools, true, 'APIsFree uses native tool calls');
});

test('audit3 core: same-family Horde substitute is accepted only when labelled and not demoted', () => {
  assert.equal(isLabelledSameFamilySubstitute('koboldcpp/GLM-Steam-320B', 'GLM-5.3-Flash-Uncensored'), true);
  assert.equal(isLabelledSameFamilySubstitute('koboldcpp/GLM-Steam-320B', 'koboldcpp/Llama-3.2-3B'), false);
  assert.equal(isLabelledSameFamilySubstitute('any', 'koboldcpp/GLM-Steam-320B'), false);
  assert.equal(isLabelledSameFamilySubstitute('koboldcpp/GLM-Steam-320B', ''), false);
});

test('audit3 core: exact reply prompt and short ack stay plain answers, not unverified task replies', () => {
  const intent = classifyChatIntent('Reply with only: OK', {});
  assert.equal(intent.chat, true);
  assert.equal(classifyChatIntent('Make a plan for a $100 daily ad budget: which days get spend, how to track it, and how to test it without spending any real money.', { coding: true }).chat, true);
  assert.equal(classifyChatIntent('Draft a quote for a $450 landing page build: list the line items, payment schedule, and scope. Do not send or charge anything.', { coding: true }).chat, true);
  assert.equal(exactReplyText('Reply with only: OK'), 'OK');
  assert.equal(formatFinalReply('OK', { task: false }), 'OK');
  assert.equal(formatFinalReply('OK', { task: true, verified: false }), 'OK');
  assert.equal(formatFinalReply('Done.', { task: true, verified: false }), 'Still missing: the independent check did not pass yet');
});

test('audit3 core: reasoning-only replies using reasoning (not just reasoning_content) are real replies', async () => {
  const model = { id: 'test-reasoner', provider: 'abliteratedai', auth: 'none', tools: false };
  await withServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '', reasoning: 'Hello from reasoning' }, finish_reason: 'stop' }] }));
    });
  }, async (url) => {
    const reply = await complete({ ...model, url }, [{ role: 'user', content: 'hi' }], {}, [], { stream: false, noSignupCapReserved: true });
    assert.match(reply.text, /Hello from reasoning/);
  });
});

test('audit3 core: AbliteratedAI compacts over 32 KB and maps HTTP 413 to a plain skip line, never bare 413', async () => {
  const model = { id: 'deepseek-v4.1-flash-abliterated', provider: 'abliteratedai', auth: 'none', tools: false };
  let seenBytes = 0;
  let seenBody = '';
  await withServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      seenBytes = body.length;
      seenBody = body.toString('utf8');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'compacted ok' }, finish_reason: 'stop' }] }));
    });
  }, async (url) => {
    const big = 'x'.repeat(44 * 1024) + ' TAIL-MARKER';
    const reply = await complete({ ...model, url }, [{ role: 'user', content: big }], {}, [], { stream: false, noSignupCapReserved: true });
    assert.match(reply.text, /compacted ok/);
    assert.ok(seenBody.includes('TAIL-MARKER'), 'newest user tail kept');
    assert.ok(seenBytes <= 32 * 1024, `payload stayed under 32 KB, got ${seenBytes}`);
  });
  await withServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(413, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'payload too large' } }));
    });
  }, async (url) => {
    await assert.rejects(
      () => complete({ ...model, url }, [{ role: 'user', content: 'x'.repeat(80 * 1024) }], {}, [], { stream: false, noSignupCapReserved: true }),
      (err) => {
        assert.equal(err.status, 413);
        assert.equal(err.code, 'PAYLOAD_TOO_LARGE');
        assert.match(err.message, /payload limit/);
        assert.doesNotMatch(err.message, /^413$/);
        return true;
      },
    );
  });
});

test('audit3 core: a failed route gets a per-run cooldown and the winning route stays pinned for the next step', async () => {
  const direct = directModels({});
  const ab = { id: 'koboldcpp/Qwen3.5-35B-A3B-heretic-v2', provider: 'horde', auth: 'horde', free: true, tools: false, url: 'https://aihorde.net/api/v2/generate/text/async' };
  const gx = direct.find((m) => m.provider === 'inferway');
  const tracker = new FailureTracker();
  const calls = [];
  let first = true;
  const completeFn = async (model) => {
    calls.push(model.provider);
    if (first && model.provider === 'horde') {
      const err = new Error('Horde 403 forbidden'); err.status = 403; err.retryable = false; throw err;
    }
    return { text: `${model.provider} answer`, toolCalls: [] };
  };
  const one = await completeWithFailover([ab, gx], [{ role: 'user', content: 'hi' }], completeFn, tracker, { retryBaseMs: 0, seatFirst: ab });
  assert.equal(one.model.provider, 'inferway');
  assert.ok(calls.includes('horde'));
  first = false;
  calls.length = 0;
  const two = await completeWithFailover([ab, gx], [{ role: 'user', content: 'next' }], completeFn, tracker, { retryBaseMs: 0, seatFirst: ab });
  assert.equal(two.model.provider, 'inferway');
  assert.deepEqual(calls, ['inferway'], 'failed route not retried and winner stays pinned');
  assert.equal(tracker.isRunFailed(ab.provider, ab.id), true);
});

test('audit3 core: Horde same-family labelled substitute accepted; other-family substitute fails over at once', async () => {
  const realFetch = globalThis.fetch;
  const requested = 'koboldcpp/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3';
  const model = { id: requested, provider: 'horde', auth: 'horde', free: true, url: 'https://aihorde.net/api/v2/generate/text/async' };
  const mock = (servedModel) => async (url) => {
    const u = String(url);
    if (u.includes('/status/models')) return jsonRes([{ name: requested, count: 1, eta: 0 }]);
    if (u.endsWith('/async')) return jsonRes({ id: 'job-sub' });
    return jsonRes({ done: true, generations: [{ text: 'substitute answer', model: servedModel, worker_name: 'w' }] });
  };
  try {
    clearHordeProbeCache(); clearHordeWorkerMemory();
    globalThis.fetch = mock('koboldcpp/GLM-5.3-Flash-Uncensored');
    const ok = await complete(model, [{ role: 'user', content: 'hi' }], {}, [], { pinStrict: true });
    assert.match(ok.text, /substitute answer/);

    clearHordeProbeCache(); clearHordeWorkerMemory();
    globalThis.fetch = mock('koboldcpp/Llama-3.2-3B-Instruct-Q4_K_M');
    const started = Date.now();
    await assert.rejects(
      () => complete(model, [{ role: 'user', content: 'hi' }], {}, [], { pinStrict: true }),
      /different model family|failing over at once/,
    );
    assert.ok(Date.now() - started < 3000, 'failed over at once, not a queue wait');
  } finally {
    globalThis.fetch = realFetch;
    clearHordeProbeCache(); clearHordeWorkerMemory();
  }
});
