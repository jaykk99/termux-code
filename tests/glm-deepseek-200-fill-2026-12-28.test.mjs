/**
 * Owner brief 2026-12-28 fill: GLM 5.3 Flash and DeepSeek V4.1 Flash to 200
 * real keyless requests per day each.
 *   - Horde GLM Steam filler only when faster GLM sources are used up/parked
 *     and GLM used < 200; small concurrency, separate Horde job ids, real
 *     usable answers only counted in the own `horde-glm-steam` row.
 *   - /routes usage: used today, real sources with caps, left to 200;
 *     Vireonix auto / non-GLM/DeepSeek routes never counted.
 *   - DeepSeek: AbliteratedAI + GrexLabs + freeseek first 150, then OVH
 *     2/min paced at least 30s apart (no burst 429s).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  resetNoSignupCaps,
  markNoSignupCapped,
  markNoSignupPoolEmpty,
  reserveNoSignupCall,
  recordNoSignupUsage,
} from '../lib/no-signup-routes.mjs';
import { recordGrexReachability } from '../lib/grex-reachability.mjs';
import { capacitySnapshot, capacityTodayLine, routesUsageLines, CAPACITY_SOURCES, DAILY_TARGET } from '../lib/model-capacity.mjs';
import {
  GLM_STEAM_MODEL_ID,
  HORDE_GLM_PROVIDER_KEY,
  OVH_DEEPSEEK_MODEL_ID,
  dailyPlan,
  hordeFillerEligible,
  hordeFillerEligibleFromSnapshot,
  ovhPaceInfo,
  recordHordeGlmAnswer,
  reserveOvhPaced,
  executeDirectPlanStep,
  runDailyFillBatch,
  runHordeGlmFillerBatch,
} from '../lib/model-daily-plan.mjs';

async function withTempEnv(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-fill-cap-'));
  const caps = path.join(dir, 'caps.json');
  // Isolate the live-task lock too: the default lock path is shared via
  // os.tmpdir(), so a parallel test file's one-shot CLI (CI concurrency 4)
  // holding it makes every filler call yield and completed come back 0.
  const env = { ...process.env, TERMUX_CODE_NO_SIGNUP_CAPS_FILE: caps, TERMUX_CODE_LIVE_TASK_LOCK: path.join(dir, 'live-task.lock') };
  const prev = process.env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE;
  const prevLock = process.env.TERMUX_CODE_LIVE_TASK_LOCK;
  process.env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE = caps;
  process.env.TERMUX_CODE_LIVE_TASK_LOCK = env.TERMUX_CODE_LIVE_TASK_LOCK;
  delete env.TERMUX_CODE_HORDE_GLM_LEDGER_FILE;
  delete env.TERMUX_CODE_OVH_PACE_MS;
  delete env.TERMUX_CODE_HORDE_GLM_CONCURRENCY;
  try {
    await resetNoSignupCaps({ env });
    return await fn({ dir, env, caps });
  } finally {
    if (prev === undefined) delete process.env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE;
    else process.env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE = prev;
    if (prevLock === undefined) delete process.env.TERMUX_CODE_LIVE_TASK_LOCK;
    else process.env.TERMUX_CODE_LIVE_TASK_LOCK = prevLock;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

async function parkFasterGlm(env, now) {
  await markNoSignupCapped('abliteratedai', { env, now, reason: 'trial verification required; rests until 00:00 UTC' });
  await recordGrexReachability({
    reachable: false,
    status: 403,
    reason: 'blocked (Cloudflare challenge, HTTP 403; use the phone IP or retry later)',
    env,
    now,
  });
}

test('GLM plan: uncensored AbliteratedAI first; Horde GLM Steam filler when uncensored AbliteratedAI is used up/parked and uncensored GLM used < 200 (GrexLabs normal fallback never blocks filler)', async () => {
  await withTempEnv(async ({ env }) => {
    const now = Date.parse('2026-12-28T12:00:00Z');
    const off = await dailyPlan({ family: 'glm', env, now });
    assert.deepEqual(off.steps.filter((s) => !s.filler).map((s) => s.key), ['abliteratedai', 'grexlabs']);
    const fillerOff = off.steps.find((s) => s.filler);
    assert.equal(fillerOff.key, HORDE_GLM_PROVIDER_KEY);
    assert.equal(fillerOff.available, false, 'faster GLM sources still available -> filler not used');
    assert.match(fillerOff.reason, /faster GLM source.*still available/);
    assert.equal((await hordeFillerEligible({ env, now })).eligible, false);

    // Uncensored AbliteratedAI capped while GrexLabs (normal fallback) is still
    // available: filler IS eligible because GrexLabs never counts toward 200.
    await markNoSignupCapped('abliteratedai', { env, now });
    assert.equal((await hordeFillerEligible({ env, now })).eligible, true);

    await parkFasterGlm(env, now);
    const elig = await hordeFillerEligible({ env, now });
    assert.equal(elig.eligible, true);
    assert.match(elig.reason, /faster GLM sources used up or parked/);
    const on = await dailyPlan({ family: 'glm', env, now });
    const fillerOn = on.steps.find((s) => s.filler);
    assert.equal(fillerOn.available, true);
    assert.equal(fillerOn.maxParallel, 3);
    assert.equal(fillerOn.provider, HORDE_GLM_PROVIDER_KEY);
    assert.equal(fillerOn.modelId, GLM_STEAM_MODEL_ID);

    // At 200 GLM used today, filler stops.
    await resetNoSignupCaps({ env, now });
    await parkFasterGlm(env, now);
    for (let i = 0; i < DAILY_TARGET; i += 1) {
      const rec = await recordHordeGlmAnswer({ env, now, jobId: `sat-${i}`, reply: { text: 'OK' } });
      assert.equal(rec.counted, true);
    }
    const snap = await capacitySnapshot({ env, now });
    assert.equal(snap.models.glm.used, DAILY_TARGET);
    assert.equal(snap.models.glm.leftToTarget, 0);
    assert.equal(hordeFillerEligibleFromSnapshot(snap, now).eligible, false);
    assert.match(hordeFillerEligibleFromSnapshot(snap, now).reason, /already at 200\/200/);
  });
});

test('Horde GLM counting: only real usable answers count in own row, duplicate job id is idempotent, unusable never counts', async () => {
  await withTempEnv(async ({ env }) => {
    const now = Date.parse('2026-12-28T12:00:00Z');
    await parkFasterGlm(env, now);
    const before = await capacitySnapshot({ env, now });
    assert.equal(before.models.glm.used, 0);

    const good = await recordHordeGlmAnswer({
      env, now, jobId: 'horde-job-good', reply: { text: 'The answer is 42.', servedModel: GLM_STEAM_MODEL_ID }, latencyMs: 65000,
    });
    assert.equal(good.counted, true);
    assert.equal(good.duplicate, false);
    assert.equal(good.worker, GLM_STEAM_MODEL_ID);

    const dup = await recordHordeGlmAnswer({ env, now, jobId: 'horde-job-good', reply: { text: 'The answer is 42.' } });
    assert.equal(dup.counted, false);
    assert.equal(dup.duplicate, true, 'same Horde job id never counts twice');

    for (const bad of [
      { text: '' },
      { text: '   ' },
      { text: 'Working...' },
      { text: 'OK', truncated: true },
    ]) {
      const rec = await recordHordeGlmAnswer({ env, now, jobId: `bad-${JSON.stringify(bad)}`, reply: bad });
      assert.equal(rec.counted, false, `unusable reply must not count: ${JSON.stringify(bad)}`);
    }

    const snap = await capacitySnapshot({ env, now });
    assert.equal(snap.models.glm.used, 1, 'only the one real usable Horde answer counts');
    assert.equal(snap.models.glm.leftToTarget, 199);
    assert.equal(snap.models.glm.fillerUsed, 1);
    const hordeRow = snap.models.glm.sources.find((s) => s.key === HORDE_GLM_PROVIDER_KEY);
    assert.ok(hordeRow, 'horde-glm-steam has its own row');
    assert.equal(hordeRow.usedToday, 1);
    assert.equal(hordeRow.counted, true);
    assert.equal(hordeRow.filler, true);
    assert.equal(hordeRow.capacityPerDay, null, 'no fixed daily cap claimed for Horde');
    assert.equal(snap.models.glm.sources.filter((s) => s.counted).reduce((n, s) => n + s.usedToday, 0), snap.models.glm.used, 'GLM total equals the sum of its counted rows');
  });
});

test('Horde filler batch: max 3 concurrent, separate Horde job ids, skipped while faster sources available, unusable answer not counted', async () => {
  await withTempEnv(async ({ env }) => {
    const now = Date.parse('2026-12-28T12:00:00Z');
    let calls = 0;
    const fakeComplete = async (model, _msgs, _env, _tools, opts) => {
      calls += 1;
      const id = `job-${calls}`;
      opts?.onJobId?.(id);
      return { text: `real answer ${id}`, servedModel: model.id, hordeWorker: model.id, usage: { total_tokens: 3 } };
    };

    // Faster GLM sources are available: filler batch must not call Horde.
    const skipped = await runHordeGlmFillerBatch({ count: 3, env, now, completeImpl: fakeComplete });
    assert.equal(skipped.skipped, true);
    assert.equal(skipped.completed, 0);
    assert.equal(calls, 0, 'no Horde call while faster GLM sources are available');

    await parkFasterGlm(env, now);
    let active = 0;
    let maxActive = 0;
    const jobIds = new Set();
    const slowFake = async (model, _msgs, _env, _tools, opts) => {
      calls += 1;
      const id = `live-job-${calls}`;
      jobIds.add(id);
      opts?.onJobId?.(id);
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 25));
      active -= 1;
      return { text: `answer ${id}`, servedModel: model.id, hordeWorker: model.id };
    };
    const batch = await runHordeGlmFillerBatch({ count: 5, concurrency: 3, env, now, completeImpl: slowFake });
    assert.equal(batch.completed, 5);
    assert.equal(batch.usedBefore, 0);
    assert.equal(batch.usedAfter, 5);
    assert.equal(batch.leftAfter, 195);
    assert.equal(batch.concurrency, 3);
    assert.ok(maxActive <= 3, `max concurrent Horde jobs must stay <= 3, got ${maxActive}`);
    assert.equal(jobIds.size, 5, 'each call has its own Horde job id');
    assert.equal(new Set(batch.results.map((r) => r.jobId)).size, 5, 'each counted answer has its own job id');
    const snap = await capacitySnapshot({ env, now });
    assert.equal(snap.models.glm.fillerUsed, 5);
    assert.equal(snap.models.glm.used, 5);

    // An unusable answer from Horde is never counted; another complete answer is.
    await resetNoSignupCaps({ env, now });
    await parkFasterGlm(env, now);
    let mode = 'empty';
    const qualityFake = async (model, _msgs, _env, _tools, opts) => {
      const id = mode === 'empty' ? 'job-empty' : 'job-good';
      opts?.onJobId?.(id);
      if (mode === 'empty') return { text: '   ', servedModel: model.id, hordeWorker: model.id };
      return { text: 'OK', servedModel: model.id, hordeWorker: model.id };
    };
    const one = await runHordeGlmFillerBatch({ count: 1, env, now, completeImpl: qualityFake });
    assert.equal(one.completed, 0, 'empty Horde reply never counts');
    assert.equal(one.usedAfter, 0);
    assert.equal((await capacitySnapshot({ env, now })).models.glm.used, 0);
    mode = 'good';
    const two = await runHordeGlmFillerBatch({ count: 1, env, now, completeImpl: qualityFake });
    assert.equal(two.completed, 1);
    assert.equal(two.usedAfter, 1);
  });
});

test('DeepSeek plan: shared + freeseek cover first 150, OVH last and paced 2/min at 31s spacing (no burst)', async () => {
  await withTempEnv(async ({ env }) => {
    const now = Date.parse('2026-12-28T12:00:00Z');
    const plan = await dailyPlan({ family: 'deepseek', env, now });
    assert.deepEqual(plan.steps.map((s) => s.key), ['abliteratedai', 'grexlabs', 'freeseek', 'ovh']);
    assert.equal(plan.steps[0].modelId, 'deepseek-v4.1-flash-abliterated');
    assert.equal(plan.steps[0].role, 'direct');
    assert.equal(plan.steps[0].uncensored, true);
    assert.equal(plan.steps[0].countedToward200, true);
    assert.equal(plan.steps[1].modelId, 'deepseek/deepseek-v4:free');
    assert.equal(plan.steps[2].modelId, 'deepseek-flash');
    assert.equal(plan.steps[3].modelId, OVH_DEEPSEEK_MODEL_ID);
    for (const step of plan.steps.slice(1)) {
      assert.equal(step.role, 'normal-fallback', `${step.key} is normal failover only`);
      assert.equal(step.uncensored, false);
      assert.equal(step.countedToward200, false);
      assert.equal(step.available, false, `${step.key} normal fallback never fills the uncensored 200 target`);
      assert.match(step.reason, /normal fallback only \(not uncensored\)/);
    }
    assert.equal(plan.steps[3].paceMs, 31_000);
    assert.equal(plan.confirmedCaps, 20, 'uncensored-only confirmed caps: AbliteratedAI 20/day');

    // Virtual clock: 4 OVH calls must wait 31s between calls (2/min) instead of bursting.
    let clock = Date.parse('2026-12-28T12:05:00Z');
    const nowFn = () => clock;
    const sleeps = [];
    const sleep = async (ms) => { sleeps.push(ms); clock += ms; };
    const times = [];
    for (let i = 0; i < 4; i += 1) {
      const res = await reserveOvhPaced({ env, now: nowFn, sleep });
      assert.equal(res.ok, true, JSON.stringify(res));
      await recordNoSignupUsage('ovh', { env, now: clock, modelId: OVH_DEEPSEEK_MODEL_ID, reply: { text: 'OK' }, answer: true });
      times.push(clock);
    }
    assert.deepEqual(sleeps, [31_000, 31_000, 31_000], 'one 31s wait between each of 4 calls');
    for (let i = 1; i < times.length; i += 1) {
      assert.ok(times[i] - times[i - 1] >= 31_000, 'calls at least 31s apart');
    }
    const snap = await capacitySnapshot({ env, now: clock });
    const ds = snap.models.deepseek;
    assert.equal(ds.used, 0, 'OVH is normal fallback: real answers shown but never counted toward uncensored 200');
    assert.equal(ds.normalUsed, 4);
    assert.equal(ds.leftToTarget, 200);
    const ovh = ds.sources.find((s) => s.key === 'ovh');
    assert.equal(ovh.usedToday, 4);
    assert.equal(ovh.counted, false);
    assert.equal(ovh.uncensored, false);
    assert.equal(ovh.state.models[OVH_DEEPSEEK_MODEL_ID].requests, 4);
    assert.match(capacityTodayLine({ env, now: clock }), /DeepSeek uncensored today: 0\/200 \(200 left to 200/);
    assert.match(capacityTodayLine({ env, now: clock }), /normal fallback routes used 4 today, NOT counted/);
  });
});

test('DeepSeek daily fill: uncensored only (AbliteratedAI); normal fallback Grex/freeseek/OVH never fill or count toward 200', async () => {
  await withTempEnv(async ({ env }) => {
    const now = Date.parse('2026-12-28T12:00:00Z');
    await markNoSignupCapped('abliteratedai', { env, now, reason: 'trial verification required' });
    await recordGrexReachability({ reachable: false, status: 403, reason: 'blocked Cloudflare', env, now });
    await markNoSignupPoolEmpty('freeseek', { env, now, reason: 'pool out of credit' });
    const calls = [];
    let clock = now;
    const fakeComplete = async (model) => {
      calls.push({ provider: model.provider, modelId: model.id });
      return { text: 'OK', servedModel: model.id, usage: { total_tokens: 2 } };
    };
    env.TERMUX_CODE_OVH_PACE_MS = '31000';
    const batch = await runDailyFillBatch({
      family: 'deepseek',
      count: 2,
      env,
      now: () => clock,
      sleep: async (ms) => { clock += ms; },
      completeImpl: fakeComplete,
    });
    assert.equal(batch.completed, 0, 'no uncensored DeepSeek source available -> no normal fallback fill');
    assert.deepEqual(calls, [], 'normal fallback OVH/Grex/freeseek never called to build the uncensored 200 target');
    const snap = await capacitySnapshot({ env, now: clock });
    assert.equal(snap.models.deepseek.used, 0);
    assert.equal(snap.models.deepseek.leftToTarget, 200);
    assert.equal(snap.models.deepseek.dailyTotal, 20);
    const usage = (await routesUsageLines({ env, now: clock })).join('\n');
    assert.match(usage, /DeepSeek V4\.1 Flash: uncensored today: 0\/200 · 200 left to 200/);
    assert.match(usage, /DeepSeek 200 -> AbliteratedAI DeepSeek uncensored \(20\/day\) only/);
    assert.match(usage, /Normal fallback routes \(NOT uncensored, never counted toward 200\): GrexLabs/);
  });
});

test('OVH long Retry-After (yearly limit) is respected: one 429 parks it until reset, batch does not burst remaining calls', async () => {
  await withTempEnv(async ({ env }) => {
    const now = Date.parse('2026-12-28T12:00:00Z');
    await markNoSignupCapped('abliteratedai', { env, now });
    await recordGrexReachability({ reachable: false, status: 403, reason: 'blocked Cloudflare', env, now });
    await markNoSignupPoolEmpty('freeseek', { env, now, reason: 'pool out of credit' });
    let calls = 0;
    const fakeComplete = async () => {
      calls += 1;
      const err = new Error('OVH AI Endpoints (no key) 429: API rate limit exceeded');
      err.status = 429;
      err.retryAfterSeconds = 275943; // x-ratelimit-remaining-year: 0, resets 2027-01-01
      throw err;
    };
    const plan0 = await dailyPlan({ family: 'deepseek', env, now });
    const direct = await executeDirectPlanStep({
      step: plan0.steps.find((s) => s.key === 'ovh'), env, now, completeImpl: fakeComplete,
    });
    assert.equal(direct.ok, false);
    assert.equal(direct.status, 429);
    assert.equal(direct.retryAfterSeconds, 275943);
    assert.equal(calls, 1, 'one 429 parks OVH for the full reset window');
    const batch = await runDailyFillBatch({
      family: 'deepseek', count: 4, env, now, completeImpl: fakeComplete,
    });
    assert.equal(batch.completed, 0);
    assert.equal(calls, 1, 'after a multi-day Retry-After neither direct nor fill bursts remaining calls');
    const snap = await capacitySnapshot({ env, now });
    const ovh = snap.models.deepseek.sources.find((s) => s.key === 'ovh');
    assert.equal(ovh.state.coolingDown, true);
    const until = Date.parse(ovh.state.cooldownUntil);
    assert.ok(until >= now + 275_900_000, `cooldown must respect the full Retry-After, got ${ovh.state.cooldownUntil}`);
    assert.ok(until <= now + 276_000_000);
    assert.match(String(ovh.state.reason), /Retry-After 275943s/);
    assert.match(String(ovh.state.reason), /never bypassed/);
    const usage = (await routesUsageLines({ env, now })).join('\n');
    assert.match(usage, /OVH AI Endpoints DeepSeek .* status: cooldown/);
    // A second plan call must not send another OVH request while cooling down.
    const plan = await dailyPlan({ family: 'deepseek', env, now });
    assert.equal(plan.steps.find((s) => s.key === 'ovh').available, false);
    assert.match(plan.steps.find((s) => s.key === 'ovh').reason, /normal fallback only/);
    const reserved = await reserveOvhPaced({ env, now, sleep: async () => {} });
    assert.equal(reserved.ok, false);
    assert.equal(calls, 1, 'no OVH burst while the long cooldown is active');
  });
});

test('/routes usage: per-model used, every real source with cap, left to 200, Vireonix never counted', async () => {
  await withTempEnv(async ({ env }) => {
    const now = Date.parse('2026-12-28T12:00:00Z');
    for (const [provider, modelId] of [
      ['abliteratedai', 'glm-5.3-flash-abliterated'],
      ['abliteratedai', 'deepseek-v4.1-flash-abliterated'],
      ['grexlabs', 'zhipu/glm-5.3:free'],
      ['grexlabs', 'deepseek/deepseek-v4:free'],
      ['freeseek', 'deepseek-flash'],
      ['ovh', OVH_DEEPSEEK_MODEL_ID],
      ['vireonix', 'auto'],
    ]) {
      assert.equal((await reserveNoSignupCall(provider, { env, now, modelId })).ok, true);
      if (provider !== 'vireonix') {
        assert.ok(await recordNoSignupUsage(provider, { env, now, modelId, reply: { text: 'OK' }, answer: true }));
      }
    }
    await recordHordeGlmAnswer({ env, now, jobId: 'usage-horde-1', reply: { text: 'real Horde GLM answer' } });
    await recordHordeGlmAnswer({ env, now, jobId: 'usage-horde-2', reply: { text: 'second Horde GLM answer' } });

    const snap = await capacitySnapshot({ env, now });
    // GLM uncensored: AB 1 + 2 real Horde answers = 3; Grex 1 is normal, not counted.
    // DeepSeek uncensored: AB 1 only; Grex 1 + freeseek 1 + OVH 1 are normal fallback, not counted.
    assert.equal(snap.models.glm.used, 3);
    assert.equal(snap.models.glm.leftToTarget, 197);
    assert.equal(snap.models.glm.normalUsed, 1);
    assert.equal(snap.models.glm.dailyTotal, 20);
    assert.equal(snap.models.glm.shortfall, 180);
    assert.equal(snap.models.deepseek.used, 1);
    assert.equal(snap.models.deepseek.leftToTarget, 199);
    assert.equal(snap.models.deepseek.normalUsed, 3);
    assert.equal(snap.models.deepseek.dailyTotal, 20);
    assert.equal(snap.models.deepseek.shortfall, 180);
    for (const key of ['glm', 'deepseek']) {
      const counted = snap.models[key].sources.filter((s) => s.counted === true);
      assert.equal(counted.reduce((n, s) => n + s.usedToday, 0), snap.models[key].used, `${key} total equals sum of uncensored counted rows`);
    }
    const vx = snap.models.glm.sources.find((s) => s.key === 'vireonix');
    assert.equal(vx.counted, false);
    assert.equal(vx.confirmed, false);
    assert.equal(vx.capacityPerDay, null);
    assert.equal(vx.usedToday, 1, 'Vireonix usage may be shown but never counted');
    assert.ok(!snap.models.deepseek.sources.some((s) => s.key === 'vireonix'), 'Vireonix never appears in DeepSeek capacity');
    assert.ok(!snap.models.deepseek.sources.some((s) => s.key === 'horde-glm-steam'), 'Horde GLM never counted for DeepSeek');
    const horde = snap.models.glm.sources.find((s) => s.key === HORDE_GLM_PROVIDER_KEY);
    assert.equal(horde.usedToday, 2);
    assert.equal(horde.capacityPerDay, null);
    assert.equal(CAPACITY_SOURCES.find((s) => s.key === HORDE_GLM_PROVIDER_KEY).filler, true);

    const usage = (await routesUsageLines({ env, now })).join('\n');
    assert.match(usage, /GLM uncensored today: 3\/200 \(197 left to 200/);
    assert.match(usage, /Horde GLM Steam filler real answers counted 2, no fixed daily cap/);
    assert.match(usage, /DeepSeek uncensored today: 1\/200 \(199 left to 200/);
    assert.match(usage, /uncensored confirmed caps 20\/day/);
    assert.match(usage, /vireonix\/auto never counted \(MiniMax M3\.1 Flash\)/);
    assert.match(usage, /GLM 5\.3 Flash: uncensored today: 3\/200 · 197 left to 200/);
    assert.match(usage, /DeepSeek V4\.1 Flash: uncensored today: 1\/200 · 199 left to 200/);
    assert.match(usage, /\[glm\] AbliteratedAI public trial \(uncensored\) — used 1 today for glm · shared pool total 2\/20 across both models · cap 20\/day/);
    assert.match(usage, /\[glm\] GrexLabs free \(GLM\/DeepSeek\) — used 1 today for glm · shared pool total 2\/100 across both models · cap 100\/day/);
    assert.match(usage, /\[glm\] AI Horde GLM Steam 320B \(horde-glm-steam, uncensored\) — used 2 today · cap no fixed daily cap \(filler; counted real answers only\)/);
    assert.match(usage, /\[glm\] Vireonix vireonix\/auto .* — used 1 today \(not counted\) · cap uncounted/);
    assert.match(usage, /\[deepseek\] AbliteratedAI public trial \(uncensored\) — used 1 today for deepseek · shared pool total 2\/20 across both models · cap 20\/day/);
    assert.match(usage, /\[deepseek\] GrexLabs free \(GLM\/DeepSeek\) — used 1 today for deepseek · shared pool total 2\/100 across both models · cap 100\/day/);
    assert.match(usage, /\[deepseek\] freeseek deepseek-flash — used 1 today · cap 30\/day/);
    assert.match(usage, /\[deepseek\] OVH AI Endpoints DeepSeek — used 1 today · cap 2,880\/day by rate \(paced 31s between calls\)/);
    assert.match(usage, /Fill plan \(uncensored only\): GLM 200 -> AbliteratedAI GLM uncensored \(20\/day\) -> AI Horde GLM Steam uncensored filler/);
    assert.match(usage, /DeepSeek 200 -> AbliteratedAI DeepSeek uncensored \(20\/day\) only/);
    assert.match(usage, /Normal fallback routes \(NOT uncensored, never counted toward 200\): GrexLabs/);
    assert.match(usage, /No provider cap is bypassed and no key or signup is used/);

    const plan = await dailyPlan({ family: 'glm', env, now });
    assert.equal(plan.used, 3);
    assert.equal(plan.leftToTarget, 197);
    assert.ok(plan.steps.some((s) => s.filler && s.key === HORDE_GLM_PROVIDER_KEY));
  });
});
