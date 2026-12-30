/**
 * More free usage routes (owner brief 2026-12-28): FLM, APIsFreeLLM
 * (apisfreellm.com), Kilo free ids, BlockRun free ids.
 *
 * One test per route covers: keyless call (no auth/user key), honest label,
 * provider-reported limits shown, 429 short cooldown (never a day cap), and a
 * reasoning-only reply using the `reasoning` field counted as a real reply.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PROVIDERS, directModels, filterKiloFreeModels, catalogueModels } from '../lib/models.mjs';
import { complete } from '../lib/agent.mjs';
import { completeWithFailover, isBlankReply } from '../lib/failover.mjs';
import { FREE_ROUTE_ORDER_LINE, modelInfoLines } from '../lib/model-info.mjs';
import {
  NO_SIGNUP_ROUTES,
  noSignupCapsSnapshot,
  reserveNoSignupCall,
  resetNoSignupCaps,
} from '../lib/no-signup-routes.mjs';

async function withCapsFile(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-more-usage-'));
  const file = path.join(dir, 'caps.json');
  const prev = process.env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE;
  process.env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE = file;
  const env = { ...process.env, TERMUX_CODE_NO_SIGNUP_CAPS_FILE: file };
  try {
    await resetNoSignupCaps({ env }).catch(() => {});
    return await fn({ env });
  } finally {
    if (prev === undefined) delete process.env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE;
    else process.env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE = prev;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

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

function routeModel(provider, id) {
  const model = directModels({}).find((m) => m.provider === provider && m.id === id);
  assert.ok(model, `${provider}/${id} is registered`);
  return model;
}

/** Shared per-route check. `opts` lets FLM/Kilo/BlockRun assert their own
 * label and request-shape rules while every route proves the same five
 * requirements from the brief. */
async function checkNewRoute(provider, id, opts = {}) {
  const model = routeModel(provider, id);
  assert.equal(PROVIDERS[provider].auth, 'none');
  assert.equal(PROVIDERS[provider].envKey, null);
  assert.equal(NO_SIGNUP_ROUTES[provider].limitsReportedByProvider, true);

  // Honest label: real route name; never DeepSeek/GLM for FLM/Nemotron routes.
  assert.match(model.label, opts.labelPattern);
  if (opts.mustNotClaim) assert.doesNotMatch(model.label, /deepseek|glm/i);
  for (const other of ['deepseek', 'glm']) {
    if (other !== opts.realFamily && !opts.realFamily) {
      assert.ok(!new RegExp(other, 'i').test(model.label));
    }
  }

  // Provider-reported limits are carried on the model and shown by /model-info.
  assert.match(String(model.quota || ''), /reported by provider/i);
  assert.match(String(model.quota || ''), opts.limitPattern);
  const info = modelInfoLines(model).join('\n');
  assert.match(info, /Limits \(reported by provider\)/);
  assert.match(info, opts.limitPattern);
  assert.match(info, new RegExp(provider === 'apisfreellm' ? 'apisfreellm\\.com' : provider));
  assert.match(FREE_ROUTE_ORDER_LINE, /OVH AI Endpoints standard \(last fallback\)/);
  assert.ok(catalogueModels({}).find((m) => m.provider === provider && m.id === id)?.available);

  await withCapsFile(async ({ env }) => {
    const seen = [];
    const bodies = [];
    await withServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        const parsed = JSON.parse(body || '{}');
        seen.push({ url: req.url, auth: req.headers.authorization ?? null, body: parsed });
        bodies.push(parsed);
        if (parsed.stream) {
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning: 'Reasoning-only stream reply' } }] })}\n\n`);
          res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
          res.end('data: [DONE]\n\n');
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          choices: [{ message: { content: '', reasoning: 'Reasoning-only reply' }, finish_reason: 'stop' }],
          usage: { total_tokens: 5 },
        }));
      });
    }, async (url) => {
      // A stray user key must never be sent or needed for these keyless routes.
      const keyedEnv = { ...env, [`${provider.toUpperCase()}_API_KEY`]: 'user-key-must-not-be-used' };
      const out = await completeWithFailover(
        [{ ...model, url }],
        [{ role: 'user', content: 'Reply briefly.' }],
        (m, msgs) => complete(m, msgs, keyedEnv, [], { stream: false }),
        null,
        { pinFirst: model, noSignupEnv: hardEnv(keyedEnv, model) },
      );
      assert.equal(out.model.provider, provider);
      assert.equal(out.reply.text, 'Reasoning-only reply', 'reasoning-only reply is counted');
      assert.equal(isBlankReply(out.reply), false);
      const streamed = await complete({ ...model, url }, [{ role: 'user', content: 'Reply briefly.' }], keyedEnv, [], { stream: true });
      assert.equal(streamed.text, 'Reasoning-only stream reply');
      assert.equal(isBlankReply(streamed), false);
    });

    assert.equal(seen.length, 2, 'one non-stream failover call + one stream call');
    for (const call of seen) {
      assert.equal(call.auth, null, 'keyless call sends no Authorization header');
      assert.equal(call.body.model, id);
    }
    if (model.provider === 'flm') {
      for (const body of bodies) {
        assert.equal(body.max_tokens, 8192, 'FLM always sets max_tokens up to 8,192');
        assert.ok(Number(body.temperature) > 0, 'FLM sends nonzero temperature to avoid its cache');
      }
    }

    // 429 is a short cooldown and failover, never a whole-day cap.
    const calls = [];
    const fallbackModel = routeModel('abliteratedai', 'deepseek-v4.1-flash-abliterated');
    await resetNoSignupCaps({ env });
    const out = await completeWithFailover([model, fallbackModel], [{ role: 'user', content: 'hi' }], async (m) => {
      calls.push(m.provider);
      if (m.provider === provider) {
        const err = new Error(`${provider} 429: Too Many Requests`);
        err.status = 429;
        throw err;
      }
      return { text: 'fallback answered', toolCalls: [] };
    }, null, { pinFirst: model, noSignupEnv: hardEnv(env, model) });
    assert.deepEqual(calls, [provider, 'abliteratedai'], '429 is not retried on the same route');
    assert.equal(out.model.provider, 'abliteratedai');
    const row = (await noSignupCapsSnapshot({ env })).find((r) => r.provider === provider);
    assert.equal(row.capped, false, 'plain 429 never rests the whole UTC day');
    assert.equal(row.coolingDown, true, 'short cooldown applied');
    assert.doesNotMatch(String(row.reason || ''), /daily limit/i);
    const parked = await reserveNoSignupCall(provider, { env });
    assert.equal(parked.ok, false);
    assert.equal(parked.capped, false);
    assert.equal(parked.rateLimited, true);
    const after = await reserveNoSignupCall(provider, { env, now: Date.now() + 120_000 });
    assert.equal(after.ok, true, 'route reopens after the short cooldown');
  });
}

/** completeWithFailover reads noSignupEnv for caps; make sure it points at the
 * temp file and never at a real user HOME file. */
function hardEnv(env) {
  return env;
}

test('FLM: keyless auto route, honest Nemotron label, provider limits, short 429 cooldown, reasoning field counted', async () => {
  await checkNewRoute('flm', 'auto', {
    labelPattern: /FLM auto.*NVIDIA Nemotron/i,
    mustNotClaim: true,
    limitPattern: /60 requests\/min.*20,000 requests.*10M tokens\/day.*65,536.*8,192/i,
  });
  assert.equal(NO_SIGNUP_ROUTES.flm.dailyRequests, 20_000);
  assert.equal(NO_SIGNUP_ROUTES.flm.perMinute, 60);
  assert.equal(NO_SIGNUP_ROUTES.flm.maxOutput, 8_192);
});

test('APIsFreeLLM apisfreellm.com: separate keyless allowance, honest label, limits shown, short 429 cooldown', async () => {
  await checkNewRoute('apisfreellm', 'free-ai', {
    labelPattern: /APIsFreeLLM apisfreellm\.com/i,
    limitPattern: /10,000 requests or 10M tokens\/day.*32k context/i,
  });
  assert.equal(PROVIDERS.apiaifree.altUrl, undefined, 'apisfreellm.com is not an apiaifree alternate');
  assert.equal(PROVIDERS.apisfreellm.url, 'https://api.apisfreellm.com/v1/chat/completions');
  assert.equal(PROVIDERS.apiaifree.url, 'https://api.apiaifree.com/v1/chat/completions');
  assert.notEqual(PROVIDERS.apisfreellm.url, PROVIDERS.apiaifree.url);
  assert.equal(NO_SIGNUP_ROUTES.apisfreellm.dailyRequests, 10_000);
  assert.equal(NO_SIGNUP_ROUTES.apisfreellm.dailyTokens, 10_000_000);
});

test('Kilo free ids: keyless only, paid DeepSeek/GLM never registered, 200/hour shown, short 429 cooldown', async () => {
  await checkNewRoute('kilo', 'nvidia/nemotron-3.5-lightning:free', {
    labelPattern: /Nemotron 3\.5 Lightning \(Kilo free\)/i,
    mustNotClaim: true,
    limitPattern: /200 requests\/hour per IP.*paid DeepSeek\/GLM ids are never called/i,
  });
  const kiloIds = directModels({}).filter((m) => m.provider === 'kilo').map((m) => m.id);
  assert.deepEqual(kiloIds, [
    'kilo-auto/free',
    'nvidia/nemotron-3.5-lightning:free',
    'nvidia/nemotron-3-ultra-550b-a55b:free',
    'particle-ai/particle-1:free',
    'recursive/flint-v1.1:free',
  ]);
  assert.ok(!kiloIds.some((id) => /deepseek|glm/i.test(id)));
  assert.deepEqual(filterKiloFreeModels([
    { id: 'deepseek/deepseek-v4.1:free' },
    { id: 'zhipu/glm-5.3:free' },
    { id: 'dolphin-3:free' },
    { id: 'kilo-auto/free' },
  ]).map((m) => m.id), ['kilo-auto/free']);
  assert.equal(PROVIDERS.kilo.url, 'https://ai-gateway.kilo.ai/api/v1/chat/completions');
  assert.equal(NO_SIGNUP_ROUTES.kilo.hourlyRequests, 200);
  assert.equal(NO_SIGNUP_ROUTES.kilo.freeIdsOnly, true);
});

test('BlockRun free ids: keyless only, paid DeepSeek/GLM never registered, limits shown, reasoning field counted', async () => {
  await checkNewRoute('blockrun', 'nvidia/nemotron-3-super-120b', {
    labelPattern: /Nemotron 3 Super 120B \(BlockRun free/i,
    mustNotClaim: true,
    limitPattern: /about 10 requests\/min and 100 requests\/hour per IP.*paid DeepSeek\/GLM ids are never called/i,
  });
  const blockIds = directModels({}).filter((m) => m.provider === 'blockrun').map((m) => m.id);
  assert.deepEqual(blockIds, [
    'nvidia/nemotron-3-super-120b',
    'nvidia/nemotron-3.5-lightning',
    'nvidia/nemotron-3-ultra-550b',
    'poolside/laguna-xs-2.1',
    'stepfun/step-5-preview',
    'thinkingmachines/inkling-2-small',
    'nvidia/minimax-m3.1-flash',
  ]);
  assert.ok(!blockIds.some((id) => /deepseek|glm/i.test(id)));
  assert.equal(PROVIDERS.blockrun.url, 'https://blockrun.ai/api/v1/chat/completions');
  assert.equal(NO_SIGNUP_ROUTES.blockrun.hourlyRequests, 100);
  assert.equal(NO_SIGNUP_ROUTES.blockrun.freeIdsOnly, true);
});

test('honest route order keeps Horde GLM Steam low priority after Grex/Vireonix/OVH/freeseek', () => {
  const all = directModels({});
  const pos = (provider, id) => all.findIndex((m) => m.provider === provider && (id ? m.id === id : true));
  const order = [
    pos('abliteratedai', 'deepseek-v4.1-flash-abliterated'),
    pos('grexlabs'),
    pos('vireonix'),
    pos('ovh'),
    pos('freeseek'),
    pos('inferway'),
    pos('flm'),
    pos('apisfreellm'),
    pos('apiaifree'),
    pos('kilo'),
    pos('blockrun'),
    pos('horde', 'any'),
  ];
  assert.deepEqual(order, [...order].sort((a, b) => a - b), 'route order matches the brief');
  assert.ok(pos('grexlabs', 'zhipu/glm-5.3:free') < pos('vireonix', 'auto'));
  assert.ok(pos('vireonix', 'auto') < pos('ovh', 'DeepSeek-V4.1-Flash-1017'));
  assert.ok(pos('ovh', 'DeepSeek-V4.1-Flash-1017') < pos('freeseek', 'deepseek-flash'));
  assert.ok(pos('freeseek', 'deepseek-flash') < pos('inferway'));
  assert.ok(pos('blockrun') < pos('horde', 'any'));
  assert.ok(FREE_ROUTE_ORDER_LINE.includes('FLM') && FREE_ROUTE_ORDER_LINE.includes('Kilo free ids'));
  assert.ok(FREE_ROUTE_ORDER_LINE.includes('BlockRun free ids') && FREE_ROUTE_ORDER_LINE.includes('GLM Steam low priority'));
  assert.ok(FREE_ROUTE_ORDER_LINE.includes('GrexLabs standard') && FREE_ROUTE_ORDER_LINE.includes('OVH AI Endpoints standard (last fallback)'));
  assert.ok(FREE_ROUTE_ORDER_LINE.includes('AI Horde uncensored'));
});
