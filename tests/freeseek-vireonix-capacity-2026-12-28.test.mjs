/**
 * Owner brief 2026-12-28: freeseek PoW enrolment, vireonix/auto honest label
 * + Retry-After cooldown, GrexLabs reachability skip, per-source daily
 * capacity sum for GLM 5.3 Flash and DeepSeek V4.1 Flash, /routes usage
 * lines, /model-info and task report line.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PROVIDERS, directModels } from '../lib/models.mjs';
import { complete } from '../lib/agent.mjs';
import { completeWithFailover } from '../lib/failover.mjs';
import {
  ensureFreeseekToken,
  hasLeadingZeroBits,
  solveFreeseekPow,
  freeseekTokenFile,
} from '../lib/freeseek.mjs';
import {
  probeGrexReachability,
  recordGrexReachability,
  grexReachabilityFile,
} from '../lib/grex-reachability.mjs';
import {
  reserveNoSignupCall,
  recordNoSignupUsage,
  noSignupCapsSnapshot,
  resetNoSignupCaps,
} from '../lib/no-signup-routes.mjs';
import {
  CAPACITY_SOURCES,
  capacitySnapshot,
  capacityTodayLine,
  routesUsageLines,
} from '../lib/model-capacity.mjs';
import { recordHordeGlmAnswer } from '../lib/model-daily-plan.mjs';
import { FREE_ROUTE_ORDER_LINE, modelInfoLines } from '../lib/model-info.mjs';
import { taskReportText } from '../lib/task-report.mjs';

async function withTempEnv(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-freeseek-cap-'));
  const caps = path.join(dir, 'caps.json');
  const token = path.join(dir, 'freeseek-token.json');
  const env = {
    ...process.env,
    TERMUX_CODE_NO_SIGNUP_CAPS_FILE: caps,
    TERMUX_CODE_FREESEEK_TOKEN_FILE: token,
  };
  const prevCaps = process.env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE;
  const prevToken = process.env.TERMUX_CODE_FREESEEK_TOKEN_FILE;
  const prevReach = process.env.TERMUX_CODE_GREX_REACHABILITY;
  process.env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE = caps;
  process.env.TERMUX_CODE_FREESEEK_TOKEN_FILE = token;
  delete process.env.TERMUX_CODE_GREX_REACHABILITY;
  try {
    await resetNoSignupCaps({ env });
    return await fn({ dir, env, caps, token });
  } finally {
    if (prevCaps === undefined) delete process.env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE;
    else process.env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE = prevCaps;
    if (prevToken === undefined) delete process.env.TERMUX_CODE_FREESEEK_TOKEN_FILE;
    else process.env.TERMUX_CODE_FREESEEK_TOKEN_FILE = prevToken;
    if (prevReach === undefined) delete process.env.TERMUX_CODE_GREX_REACHABILITY;
    else process.env.TERMUX_CODE_GREX_REACHABILITY = prevReach;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

function routeModel(provider, id) {
  const model = directModels({}).find((m) => m.provider === provider && m.id === id);
  assert.ok(model, `${provider}/${id} is registered`);
  return model;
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

const okJson = (content = 'ok') => JSON.stringify({
  choices: [{ message: { content }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
});

test('freeseek PoW: solves sha256 leading zero bits, enrols once, reuses token and auto-renews after expiry', async () => {
  const challenge = 'tc-freeseek-challenge';
  const nonce = solveFreeseekPow(challenge, 8);
  assert.match(nonce, /^\d+$/);
  const digest = crypto.createHash('sha256').update(`${challenge}:${nonce}`).digest();
  assert.equal(hasLeadingZeroBits(digest, 8), true);

  await withTempEnv(async ({ env, token }) => {
    let calls = [];
    const fetchImpl = async (url, init = {}) => {
      calls.push({ url: String(url), body: init.body || null, headers: init.headers || {} });
      if (String(url).endsWith('/v1/anon/challenge')) {
        return new Response(JSON.stringify({
          challenge: 'unit-challenge', difficulty: 4, algorithm: 'sha256-leading-zero-bits',
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (String(url).endsWith('/v1/anon/token')) {
        return new Response(JSON.stringify({
          token: 'dsf_unit_token', subject: 'unit-subject', tier: 'anon',
          quota: { requests: 30, input_tokens: 60000, output_tokens: 20000 },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      throw new Error(`unexpected fetch ${url}`);
    };
    const now = Date.now();
    const first = await ensureFreeseekToken({ env, now, fetchImpl });
    assert.equal(first.token, 'dsf_unit_token');
    assert.equal(first.reused, false);
    assert.equal(freeseekTokenFile(env), token);
    assert.equal(calls.length, 2, 'one challenge + one token request');
    assert.equal(calls[0].headers.Authorization, undefined);
    const tokenBody = JSON.parse(calls[1].body);
    assert.equal(typeof tokenBody.nonce, 'string', 'nonce is a decimal string');
    assert.match(tokenBody.nonce, /^\d+$/);
    const d = crypto.createHash('sha256').update(`${tokenBody.challenge}:${tokenBody.nonce}`).digest();
    assert.equal(hasLeadingZeroBits(d, 4), true, 'token request nonce solves the challenge');

    const mode1 = (await fs.stat(token)).mode & 0o777;
    assert.equal(mode1, 0o600, 'token file is owner-only');
    const reused = await ensureFreeseekToken({ env, now: now + 60_000, fetchImpl });
    assert.equal(reused.token, 'dsf_unit_token');
    assert.equal(reused.reused, true);
    assert.equal(calls.length, 2, 'valid token is reused; no extra tokens minted');

    const renewed = await ensureFreeseekToken({ env, now: now + 8 * 24 * 60 * 60 * 1000, fetchImpl });
    assert.equal(renewed.reused, false, 'expired token auto-renews');
    assert.equal(calls.length, 4, 'exactly one fresh enrolment after expiry');
  });
});

test('freeseek route: token bearer auth, deepseek-flash, 4096 max output, 402 pool out of credit parks briefly (not a day cap)', async () => {
  const model = routeModel('freeseek', 'deepseek-flash');
  assert.equal(PROVIDERS.freeseek.auth, 'none');
  assert.equal(PROVIDERS.freeseek.envKey, null);
  assert.equal(model.maxOutput, 4096);
  assert.match(model.label, /freeseek|deepseek/i);

  await withTempEnv(async ({ env, token }) => {
    await fs.writeFile(token, JSON.stringify({
      version: 1, token: 'dsf_test_valid_token', subject: 'unit',
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    }), { mode: 0o600 });
    const seen = [];
    let mode = 'ok';
    await withServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        const parsed = JSON.parse(body || '{}');
        seen.push({ auth: req.headers.authorization || null, body: parsed });
        if (mode === '402') {
          res.writeHead(402, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'the free tier has run out of credit', type: 'free_tier_exhausted' } }));
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(okJson('freeseek answered'));
      });
    }, async (url) => {
      const out = await complete({ ...model, url }, [{ role: 'user', content: 'hi' }], env, [], { stream: false, maxTokens: 9000 });
      assert.equal(out.text, 'freeseek answered');
      assert.equal(seen[0].auth, 'Bearer dsf_test_valid_token');
      assert.equal(seen[0].body.model, 'deepseek-flash');
      assert.ok(seen[0].body.max_tokens <= 4096, `max_tokens capped at 4096, got ${seen[0].body.max_tokens}`);

      let snap = await noSignupCapsSnapshot({ env });
      let row = snap.find((r) => r.provider === 'freeseek');
      assert.equal(row.models['deepseek-flash'].requests, 1);
      assert.equal(row.poolEmpty, false);

      mode = '402';
      const err = await complete({ ...model, url }, [{ role: 'user', content: 'hi again' }], env, [], { stream: false })
        .then(() => null, (e) => e);
      assert.ok(err instanceof Error);
      assert.equal(err.poolEmpty, true);
      assert.equal(err.code, 'NO_SIGNUP_POOL_EMPTY');
      assert.match(err.message, /pool out of credit/i);

      snap = await noSignupCapsSnapshot({ env });
      row = snap.find((r) => r.provider === 'freeseek');
      assert.equal(row.poolEmpty, true, 'pool empty is parked');
      assert.equal(row.capped, false, 'pool out of credit is never a day cap');
      assert.match(String(row.reason), /pool out of credit/i);
      const parked = await reserveNoSignupCall('freeseek', { env, modelId: 'deepseek-flash' });
      assert.equal(parked.ok, false);
      assert.equal(parked.poolEmpty, true);
      assert.notEqual(parked.capped, true);
      const again = await complete({ ...model, url }, [{ role: 'user', content: 'hi third' }], env, [], { stream: false })
        .then(() => null, (e) => e);
      assert.ok(again instanceof Error);
      assert.equal(again.code, 'NO_SIGNUP_POOL_EMPTY');
      assert.equal(seen.length, 2, 'parked request is not sent to provider');
    });
  });
});

test('vireonix/auto: keyless honest label, no GLM guarantee, 429 Retry-After short cooldown and failover', async () => {
  const vx = routeModel('vireonix', 'auto');
  assert.equal(PROVIDERS.vireonix.auth, 'none');
  assert.equal(PROVIDERS.vireonix.url, 'https://vireonix.ai/v1/chat/completions');
  assert.match(vx.label, /vireonix\/auto/);
  assert.match(vx.label, /not always GLM/i);
  assert.match(vx.label, /MiniMax/i);
  assert.match(String(vx.quota), /reported by provider/i);
  assert.match(String(vx.quota), /20,000,000 input/);
  assert.match(String(vx.quota), /200,000 output/);
  assert.match(String(vx.quota), /Retry-After/);
  assert.ok(FREE_ROUTE_ORDER_LINE.includes('Vireonix auto'));
  assert.ok(FREE_ROUTE_ORDER_LINE.includes('normal/uncertain, not uncensored'));
  assert.ok(FREE_ROUTE_ORDER_LINE.includes('vireonix/auto'));
  assert.ok(FREE_ROUTE_ORDER_LINE.includes('not always GLM'));

  await withTempEnv(async ({ env }) => {
    const fallback = routeModel('apiaifree', 'free-ai');
    const calls = [];
    await withServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        const parsed = JSON.parse(body || '{}');
        calls.push({ model: parsed.model, auth: req.headers.authorization || null });
        if (parsed.model === 'auto') {
          res.writeHead(429, {
            'content-type': 'application/json',
            'retry-after': '7',
            'x-ratelimit-reset': '9',
          });
          res.end(JSON.stringify({ error: { message: 'rate limited' } }));
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(okJson('vireonix answered'));
      });
    }, async (vxUrl) => {
      await withServer((req, res) => {
        let body = '';
        req.on('data', (c) => { body += c; });
        req.on('end', () => {
          const parsed = JSON.parse(body || '{}');
          calls.push({ model: parsed.model, auth: req.headers.authorization || null });
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(okJson('fallback answered'));
        });
      }, async (fbUrl) => {
        const out = await completeWithFailover(
          [{ ...vx, url: vxUrl }, { ...fallback, url: fbUrl }],
          [{ role: 'user', content: 'hi' }],
          (m, msgs, extra) => complete(m, msgs, env, [], { stream: false, noSignupCapReserved: extra?.noSignupCapReserved === true }),
          null,
          { seatFirst: vx, noSignupEnv: env },
        );
        assert.equal(out.model.provider, 'apiaifree');
        assert.equal(out.reply.text, 'fallback answered');
        assert.equal(calls.length, 2, 'vireonix 429 is not retried on the same free route');
        assert.equal(calls[0].model, 'auto');
        assert.equal(calls[0].auth, null, 'vireonix is keyless, no Authorization header');
        const before = Date.now();
        const snap = await noSignupCapsSnapshot({ env });
        const row = snap.find((r) => r.provider === 'vireonix');
        assert.equal(row.capped, false, '429 never sets a day cap');
        assert.equal(row.coolingDown, true);
        const until = Date.parse(row.cooldownUntil);
        assert.ok(until >= before + 5000 && until <= before + 12_000, 'cooldown follows Retry-After (7s)');
        assert.match(String(row.reason), /rate-limited/i);
        assert.match(String(row.reason), /Retry-After/i);
        assert.equal(row.models.auto.requests, 1);
      });
    });

    // A successful keyless Vireonix call works with no auth header and no GLM claim.
    await resetNoSignupCaps({ env });
    await withServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        assert.equal(req.headers.authorization, undefined);
        assert.equal(JSON.parse(body).model, 'auto');
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(okJson('auto answered'));
      });
    }, async (url) => {
      const out = await complete({ ...vx, url }, [{ role: 'user', content: 'hi' }], env, [], { stream: false });
      assert.equal(out.text, 'auto answered');
    });
  });
});

test('GrexLabs reachability: blocked cache skips fast without provider call, snapshot shows blocked, never a day cap', async () => {
  await withTempEnv(async ({ env }) => {
    const gx = routeModel('grexlabs', 'zhipu/glm-5.3:free');
    await recordGrexReachability({
      reachable: false,
      status: 403,
      reason: 'blocked (Cloudflare challenge, HTTP 403; use the phone IP or retry later)',
      env,
    });
    assert.equal(grexReachabilityFile(env), `${env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE}.grex-reachability.json`);
    const probed = await probeGrexReachability({
      env,
      fetchImpl: async () => { throw new Error('cached probe result must not refetch'); },
    });
    assert.equal(probed.reachable, false);
    assert.equal(probed.source, 'cache');

    const reserved = await reserveNoSignupCall('grexlabs', { env, modelId: 'zhipu/glm-5.3:free' });
    assert.equal(reserved.ok, false);
    assert.equal(reserved.blocked, true);
    assert.notEqual(reserved.capped, true);
    assert.equal(reserved.requests, undefined);

    const snap = await noSignupCapsSnapshot({ env });
    const row = snap.find((r) => r.provider === 'grexlabs');
    assert.equal(row.blocked, true);
    assert.equal(row.capped, false);
    assert.equal(row.requests, 0, 'no request count spent on a blocked skip');
    assert.match(String(row.reason), /blocked/i);

    let calls = 0;
    const err = await completeWithFailover(
      [{ ...gx, url: 'https://www.grexlabs.in/api/v1/chat/completions' }],
      [{ role: 'user', content: 'hi' }],
      async () => { calls += 1; return { text: 'must not run', toolCalls: [] }; },
      null,
      { seatFirst: gx, noSignupEnv: env },
    ).then(() => null, (e) => e);
    assert.ok(err instanceof Error);
    assert.equal(calls, 0, 'blocked GrexLabs route is skipped before any provider call');
    assert.match(err.message, /blocked/i);
  });
});

test('daily capacity sum: per-model counters, shared source rows, Horde own row, /routes usage, /model-info and report lines', async () => {
  await withTempEnv(async ({ env }) => {
    // Use today's UTC day (the earlier hardcoded 2026-12-28 failed after the
    // UTC day rolled over, because /model-info and the task report read today).
    const now0 = Date.now();
    const dayStart = Date.UTC(new Date(now0).getUTCFullYear(), new Date(now0).getUTCMonth(), new Date(now0).getUTCDate());
    const start = Math.max(dayStart + 1, now0 - 10_000);
    const abGlm = routeModel('abliteratedai', 'glm-5.3-flash-abliterated');
    const gxGlm = routeModel('grexlabs', 'zhipu/glm-5.3:free');
    const fsModel = routeModel('freeseek', 'deepseek-flash');
    const ovhModel = routeModel('ovh', 'DeepSeek-V4.1-Flash-1017');
    const vx = routeModel('vireonix', 'auto');
    const hordeGlmId = 'GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3';
    assert.ok(CAPACITY_SOURCES.find((s) => s.key === 'horde-glm-steam').modelIds.includes(hordeGlmId), 'Horde GLM Steam is listed in the capacity table');

    const answer = async (provider, modelId, at) => {
      assert.ok(await recordNoSignupUsage(provider, { env, now: at, modelId, reply: { text: 'real answer' }, answer: true }));
    };
    assert.equal((await reserveNoSignupCall('abliteratedai', { env, now: start, modelId: abGlm.id })).ok, true);
    await answer('abliteratedai', abGlm.id, start);
    assert.equal((await reserveNoSignupCall('abliteratedai', { env, now: start + 1000, modelId: abGlm.id })).ok, true);
    await answer('abliteratedai', abGlm.id, start + 1000);
    for (let i = 0; i < 3; i += 1) {
      assert.equal((await reserveNoSignupCall('grexlabs', { env, now: start + i * 2000, modelId: gxGlm.id })).ok, true);
      await answer('grexlabs', gxGlm.id, start + i * 2000);
    }
    assert.equal((await reserveNoSignupCall('freeseek', { env, now: start, modelId: fsModel.id })).ok, true);
    await answer('freeseek', fsModel.id, start);
    assert.equal((await reserveNoSignupCall('freeseek', { env, now: start + 1000, modelId: fsModel.id })).ok, true);
    await answer('freeseek', fsModel.id, start + 1000);
    assert.equal((await reserveNoSignupCall('ovh', { env, now: start, modelId: ovhModel.id })).ok, true);
    await answer('ovh', ovhModel.id, start);
    assert.equal((await reserveNoSignupCall('vireonix', { env, now: start, modelId: vx.id })).ok, true);
    const hordeAnswer = await recordHordeGlmAnswer({ env, now: start, jobId: 'cap-horde-job-1', reply: { text: 'real Horde GLM answer', servedModel: hordeGlmId } });
    assert.equal(hordeAnswer.counted, true);

    const snap = await capacitySnapshot({ env, now: start });
    assert.equal(snap.models.glm.dailyTotal, 20, 'uncensored-only fixed caps: AbliteratedAI 20/day');
    assert.equal(snap.models.glm.used, 3, 'uncensored only: AbliteratedAI 2 + 1 real Horde GLM answer; GrexLabs 3 is normal and not counted');
    assert.equal(snap.models.glm.leftToTarget, 197);
    assert.equal(snap.models.glm.normalUsed, 3, 'GrexLabs 3 normal fallback shown separately');
    assert.equal(snap.models.glm.shortfall, 180, '180 short by uncensored fixed caps; Horde filler covers');
    assert.equal(snap.models.glm.targetMetOnPaper, false);
    assert.equal(snap.models.glm.fillerUsed, 1);
    assert.equal(snap.models.deepseek.dailyTotal, 20, 'uncensored-only fixed caps: shared AbliteratedAI 20/day');
    assert.equal(snap.models.deepseek.used, 0, 'uncensored only: freeseek 2 + OVH 1 are normal fallback and not counted');
    assert.equal(snap.models.deepseek.leftToTarget, 200);
    assert.equal(snap.models.deepseek.normalUsed, 3, 'freeseek 2 + OVH 1 normal fallback shown separately');
    assert.equal(snap.models.deepseek.targetMetOnPaper, false);
    const glmSources = snap.models.glm.sources.map((s) => s.key);
    const dsSources = snap.models.deepseek.sources.map((s) => s.key);
    assert.ok(glmSources.includes('abliteratedai') && glmSources.includes('grexlabs'));
    assert.ok(dsSources.includes('abliteratedai') && dsSources.includes('grexlabs'), 'shared sources are listed for both models; provider cap is one shared pool');
    assert.ok(dsSources.includes('freeseek') && dsSources.includes('ovh'));
    assert.ok(glmSources.includes('vireonix') && glmSources.includes('horde-glm-steam'));
    const vxRow = snap.models.glm.sources.find((s) => s.key === 'vireonix');
    assert.equal(vxRow.confirmed, false);
    assert.equal(vxRow.counted, false);
    assert.equal(vxRow.capacityPerDay, null, 'vireonix/auto is uncounted, never counted toward GLM or DeepSeek');
    assert.equal(vxRow.usedToday, 1, 'Vireonix usage is shown but not counted');
    const hordeRow = snap.models.glm.sources.find((s) => s.key === 'horde-glm-steam');
    assert.equal(hordeRow.counted, true);
    assert.equal(hordeRow.filler, true);
    assert.equal(hordeRow.usedToday, 1);
    assert.equal(hordeRow.capacityPerDay, null);

    const today = capacityTodayLine({ env, now: start });
    assert.match(today, /GLM uncensored today: 3\/200 \(197 left to 200/);
    assert.match(today, /Horde GLM Steam filler real answers counted 1/);
    assert.match(today, /normal fallback routes used 3 today, NOT counted/);
    assert.match(today, /DeepSeek uncensored today: 0\/200 \(200 left to 200/);
    assert.match(today, /normal fallback routes used 3 today, NOT counted: GrexLabs, freeseek, OVH/);
    assert.match(today, /180 short by uncensored fixed caps/);
    assert.match(today, /vireonix\/auto never counted \(MiniMax M3\.1 Flash\)/);
    assert.match(today, /shared AbliteratedAI pool is one cap total across GLM and DeepSeek/);

    const usage = (await routesUsageLines({ env, now: start })).join('\n');
    assert.match(usage, /GLM 5\.3 Flash: uncensored today: 3\/200 · 197 left to 200/);
    assert.match(usage, /GLM 5\.3 Flash: .*normal fallback used 3 today \(not counted toward 200\)/);
    assert.match(usage, /\[glm\] AbliteratedAI public trial \(uncensored\) — used 2 today for glm · shared pool total 2\/20 across both models · cap 20\/day/);
    assert.match(usage, /\[glm\] GrexLabs free \(GLM\/DeepSeek\) — used 3 today for glm · shared pool total 3\/100 across both models · cap 100\/day/);
    assert.match(usage, /\[glm\] GrexLabs free .*NORMAL \(not uncensored; failover only, NOT counted toward 200\)/);
    assert.match(usage, /\[glm\] Vireonix vireonix\/auto \(uncounted: MiniMax M3\.1 Flash auto router\) — used 1 today \(not counted\) · cap uncounted \(never counted toward either model\)/);
    assert.match(usage, /\[glm\] AI Horde GLM Steam 320B \(horde-glm-steam, uncensored\) — used 1 today · cap no fixed daily cap \(filler; counted real answers only\)/);
    assert.match(usage, /\[deepseek\] freeseek deepseek-flash — used 2 today · cap 30\/day/);
    assert.match(usage, /\[deepseek\] freeseek deepseek-flash .*NORMAL \(not uncensored; failover only, NOT counted toward 200\)/);
    assert.match(usage, /\[deepseek\] OVH AI Endpoints DeepSeek — used 1 today · cap 2,880\/day by rate \(paced 31s between calls\)/);
    assert.match(usage, /DeepSeek V4\.1 Flash: uncensored today: 0\/200 · 200 left to 200/);
    assert.match(usage, /No provider cap is bypassed and no key or signup is used/);

    const info = modelInfoLines(fsModel).join('\n');
    assert.match(info, /GLM uncensored today: 3\/200/);
    const report = taskReportText({}, { verifyCommand: 'node --test' });
    assert.match(report, /GLM uncensored today: 3\/200/);
  });
});

test('round 3 fix: each model total equals the sum of its own counted rows; shared pool is one cap across both models', async () => {
  await withTempEnv(async ({ env }) => {
    const now = Date.parse('2026-12-28T12:00:00Z');
    const snap0 = await capacitySnapshot({ env, now });
    assert.equal(snap0.models.glm.used, 0);
    // One AbliteratedAI GLM call and one GrexLabs deepseek-id call. Both draw
    // down the shared pools; each model counts only its own model id.
    assert.equal((await reserveNoSignupCall('abliteratedai', { env, now, modelId: 'glm-5.3-flash-abliterated' })).ok, true);
    await recordNoSignupUsage('abliteratedai', { env, now, modelId: 'glm-5.3-flash-abliterated', reply: { text: 'OK' }, answer: true });
    assert.equal((await reserveNoSignupCall('grexlabs', { env, now, modelId: 'deepseek/deepseek-v4:free' })).ok, true);
    await recordNoSignupUsage('grexlabs', { env, now, modelId: 'deepseek/deepseek-v4:free', reply: { text: 'OK' }, answer: true });
    const snap = await capacitySnapshot({ env, now });
    const glmRows = snap.models.glm.sources.filter((s) => s.counted === true);
    const dsRows = snap.models.deepseek.sources.filter((s) => s.counted === true);
    assert.equal(glmRows.reduce((n, s) => n + s.usedToday, 0), 1, 'GLM owns only the AbliteratedAI uncensored GLM call');
    assert.equal(dsRows.reduce((n, s) => n + s.usedToday, 0), 0, 'GrexLabs DeepSeek is normal fallback and never counted toward 200');
    assert.equal(snap.models.glm.used, 1);
    assert.equal(snap.models.glm.normalUsed, 0);
    assert.equal(snap.models.deepseek.used, 0);
    assert.equal(snap.models.deepseek.normalUsed, 1, 'GrexLabs DeepSeek use shown separately as normal fallback');
    const usage = (await routesUsageLines({ env, now })).join('\n');
    assert.match(usage, /GLM uncensored today: 1\/200 \(199 left to 200/);
    assert.match(usage, /DeepSeek uncensored today: 0\/200 \(200 left to 200/);
    assert.match(usage, /\[glm\] AbliteratedAI public trial \(uncensored\) — used 1 today for glm · shared pool total 1\/20/);
    assert.match(usage, /\[deepseek\] GrexLabs free \(GLM\/DeepSeek\) — used 1 today for deepseek · shared pool total 1\/100/);
  });
});

test('round 3: blocked GrexLabs cache shows blocked with time left, never ready', async () => {
  await withTempEnv(async ({ env }) => {
    const now = Date.parse('2026-12-28T12:00:00Z');
    // One request already used today; a reachability cache entry recorded
    // blocked must still show blocked (not ready) on that row.
    assert.equal((await reserveNoSignupCall('grexlabs', { env, now, modelId: 'zhipu/glm-5.3:free' })).ok, true);
    await recordNoSignupUsage('grexlabs', { env, now, modelId: 'zhipu/glm-5.3:free', reply: { text: 'real answer' }, answer: true });
    await recordGrexReachability({
      reachable: false,
      status: 403,
      reason: 'blocked (Cloudflare challenge, HTTP 403; use the phone IP or retry later)',
      env,
      now,
      ttlMs: 60 * 60 * 1000,
    });
    const snap = await capacitySnapshot({ env, now });
    const grex = snap.models.glm.sources.find((s) => s.key === 'grexlabs');
    assert.equal(grex.state.blocked, true);
    assert.equal(grex.state.blockedUntil, '2026-12-28T13:00:00.000Z');
    const usage = (await routesUsageLines({ env, now })).join('\n');
    const line = usage.split('\n').find((l) => l.includes('[glm] GrexLabs free'));
    assert.ok(line, usage);
    assert.match(line, /used 1 today/);
    assert.match(line, /status: blocked \(resumes in 1h\)/, line);
    assert.doesNotMatch(line, /status: (?:ready|not used today)/, line);
  });
});
