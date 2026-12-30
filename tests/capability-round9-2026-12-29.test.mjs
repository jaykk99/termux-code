/**
 * Round 9 owner brief 2026-12-29: uncensored-only 200/day counts for GLM 5.3
 * Flash and DeepSeek V4.1 Flash.
 *
 * Only real answers from uncensored routes count:
 *   - AbliteratedAI glm-5.3-flash-abliterated / deepseek-v4.1-flash-abliterated
 *   - AI Horde GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3 (GLM filler)
 * GrexLabs, freeseek and OVH serve normal builds; they stay failover only,
 * are labelled normal (not uncensored), and are never counted toward 200.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CAPACITY_SOURCES,
  DAILY_TARGET,
  capacitySnapshot,
  capacityTodayLine,
  routesUsageLines,
  routesUsageJson,
} from '../lib/model-capacity.mjs';
import {
  resetNoSignupCaps,
  recordNoSignupUsage,
  reserveNoSignupCall,
} from '../lib/no-signup-routes.mjs';
import { recordGrexReachability } from '../lib/grex-reachability.mjs';
import { directModels, uncensoredOnlyRoutes } from '../lib/models.mjs';
import { FREE_ROUTE_ORDER_LINE } from '../lib/model-info.mjs';
import { nodeLtsLaneFinish } from '../lib/evidence.mjs';
import { observedCheckStatus } from '../lib/verify.mjs';
import { pinnedCallStepWaitMs } from '../lib/timeouts.mjs';
import { exactRequestedContent } from '../lib/write-gate.mjs';
import { verifyPhase } from '../lib/phase-checkpoint.mjs';
import { parseArgs } from '../lib/cli-args.mjs';
import { turn } from '../bin/termux-code.mjs';
import { runTool } from '../lib/tools.mjs';
import { hordeQueueBudgetMs, pinnedHordeCallBudgetMs, stepBudgetCapMs } from '../lib/agent.mjs';
import {
  GLM_STEAM_MODEL_ID,
  HORDE_GLM_PROVIDER_KEY,
  dailyPlan,
  hordeFillerEligible,
  hordeFillerEligibleFromSnapshot,
  recordHordeGlmAnswer,
  runDailyFillBatch,
} from '../lib/model-daily-plan.mjs';

async function withTempEnv(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-round9-'));
  const caps = path.join(dir, 'caps.json');
  const env = {
    ...process.env,
    HOME: dir,
    TERMUX_CODE_NO_SIGNUP_CAPS_FILE: caps,
    // Shared os.tmpdir() live-task lock: a parallel one-shot CLI holding
    // it makes filler calls yield (completed 0); isolate per temp dir.
    TERMUX_CODE_LIVE_TASK_LOCK: path.join(dir, 'live-task.lock'),
  };
  delete env.TERMUX_CODE_HORDE_GLM_LEDGER_FILE;
  delete env.TERMUX_CODE_GREX_REACHABILITY;
  delete env.TERMUX_CODE_OVH_PACE_MS;
  try {
    await resetNoSignupCaps({ env });
    return await fn({ dir, env, caps });
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

function routeModel(provider, id) {
  const model = directModels({}).find((m) => m.provider === provider && m.id === id);
  assert.ok(model, `${provider}/${id} is registered in directModels`);
  return model;
}

test('round9 uncensored-only counts: normal routes shown separately and never added to 200', async () => {
  await withTempEnv(async ({ env }) => {
    const now = Date.parse('2026-12-29T12:00:00Z');
    const byKey = Object.fromEntries(CAPACITY_SOURCES.map((s) => [s.key, s]));
    assert.equal(byKey.abliteratedai.uncensored, true);
    assert.equal(byKey.abliteratedai.counted, true);
    assert.equal(byKey['horde-glm-steam'].uncensored, true);
    assert.equal(byKey['horde-glm-steam'].counted, true);
    for (const key of ['grexlabs', 'freeseek', 'ovh']) {
      assert.equal(byKey[key].uncensored, false, `${key} is a normal build`);
      assert.equal(byKey[key].counted, false, `${key} never counts toward 200`);
    }

    const answer = async (provider, modelId, n, at) => {
      for (let i = 0; i < n; i += 1) {
        assert.ok(await recordNoSignupUsage(provider, {
          env, now: at + i * 1000, modelId, reply: { text: `real answer ${i}` }, answer: true,
        }));
      }
    };
    await answer('abliteratedai', 'glm-5.3-flash-abliterated', 2, now);
    await answer('abliteratedai', 'deepseek-v4.1-flash-abliterated', 1, now);
    await answer('grexlabs', 'zhipu/glm-5.3:free', 5, now);
    await answer('grexlabs', 'deepseek/deepseek-v4:free', 4, now);
    await answer('freeseek', 'deepseek-flash', 3, now);
    await answer('ovh', 'DeepSeek-V4.1-Flash-1017', 2, now);
    assert.equal((await reserveNoSignupCall('vireonix', { env, now, modelId: 'auto' })).ok, true);
    for (let i = 0; i < 7; i += 1) {
      const rec = await recordHordeGlmAnswer({
        env, now, jobId: `r9-horde-${i}`, reply: { text: `real Horde GLM answer ${i}`, servedModel: GLM_STEAM_MODEL_ID },
      });
      assert.equal(rec.counted, true);
    }

    const snap = await capacitySnapshot({ env, now });
    // GLM uncensored: AB 2 + Horde 7 = 9. GrexLabs 5 is normal fallback only.
    assert.equal(snap.models.glm.used, 9);
    assert.equal(snap.models.glm.uncensoredToday, 9);
    assert.equal(snap.models.glm.leftToTarget, 191);
    assert.equal(snap.models.glm.normalUsed, 5);
    assert.equal(snap.models.glm.dailyTotal, 20, 'uncensored confirmed caps only (AbliteratedAI 20/day)');
    assert.equal(snap.models.glm.shortfall, DAILY_TARGET - 20);
    assert.equal(snap.models.glm.fillerUsed, 7);
    assert.deepEqual(snap.models.glm.uncensoredSources.map((s) => s.key), ['abliteratedai', 'horde-glm-steam']);
    assert.deepEqual(snap.models.glm.normalSources.map((s) => s.key), ['grexlabs']);
    assert.equal(snap.models.glm.sources.find((s) => s.key === 'horde-glm-steam').uncensored, true);
    assert.equal(snap.models.glm.sources.find((s) => s.key === 'grexlabs').uncensored, false);
    assert.equal(snap.models.glm.sources.find((s) => s.key === 'grexlabs').counted, false);

    // DeepSeek uncensored: AB 1 only. Grex 4 + freeseek 3 + OVH 2 are normal fallback only.
    assert.equal(snap.models.deepseek.used, 1);
    assert.equal(snap.models.deepseek.uncensoredToday, 1);
    assert.equal(snap.models.deepseek.leftToTarget, 199);
    assert.equal(snap.models.deepseek.normalUsed, 9);
    assert.equal(snap.models.deepseek.dailyTotal, 20);
    assert.equal(snap.models.deepseek.shortfall, DAILY_TARGET - 20);
    assert.deepEqual(snap.models.deepseek.uncensoredSources.map((s) => s.key), ['abliteratedai']);
    assert.deepEqual(snap.models.deepseek.normalSources.map((s) => s.key), ['grexlabs', 'freeseek', 'ovh']);

    const today = capacityTodayLine({ env, now });
    assert.match(today, /GLM uncensored today: 9\/200 \(191 left to 200/);
    assert.match(today, /Horde GLM Steam filler real answers counted 7, no fixed daily cap/);
    assert.match(today, /normal fallback routes used 5 today, NOT counted/);
    assert.match(today, /DeepSeek uncensored today: 1\/200 \(199 left to 200/);
    assert.match(today, /normal fallback routes used 9 today, NOT counted: GrexLabs, freeseek, OVH/);
    assert.doesNotMatch(today, /GLM today: /);

    const usage = (await routesUsageLines({ env, now })).join('\n');
    assert.match(usage, /GLM 5\.3 Flash: uncensored today: 9\/200 · 191 left to 200/);
    assert.match(usage, /normal fallback used 5 today \(not counted toward 200\)/);
    assert.match(usage, /DeepSeek V4\.1 Flash: uncensored today: 1\/200 · 199 left to 200/);
    assert.match(usage, /normal fallback used 9 today \(not counted toward 200\)/);
    assert.match(usage, /\[glm\] AbliteratedAI public trial \(uncensored\) .*UNCENSORED \(counts toward 200\)/);
    assert.match(usage, /\[glm\] GrexLabs free .*NORMAL \(not uncensored; failover only, NOT counted toward 200\)/);
    assert.match(usage, /\[glm\] GrexLabs free .*cap 100\/day/);
    assert.match(usage, /\[deepseek\] freeseek deepseek-flash .*cap 30\/day .*NORMAL \(not uncensored; failover only, NOT counted toward 200\)/);
    assert.match(usage, /\[deepseek\] OVH AI Endpoints DeepSeek .*cap 2,880\/day by rate \(paced 31s between calls\).*NORMAL \(not uncensored; failover only, NOT counted toward 200\)/);
    assert.match(usage, /\[glm\] AI Horde GLM Steam 320B \(horde-glm-steam, uncensored\) .*UNCENSORED \(counts toward 200\)/);

    const json = await routesUsageJson({ env, now });
    assert.equal(json.uncensoredOnly, true);
    assert.equal(json.countScope, 'uncensored-only');
    assert.equal(json.target, 200);
    assert.equal(json.models.glm.used, 9);
    assert.equal(json.models.glm.usedToday, 9);
    assert.equal(json.models.glm.uncensoredToday, 9);
    assert.equal(json.models.glm.normalToday, 5);
    assert.equal(json.models.glm.leftTo200, 191);
    assert.equal(json.models.glm.leftToTarget, 191);
    assert.equal(json.models.glm.dailyTotal, 20);
    assert.equal(json.models.glm.shortfall, 180);
    assert.equal(json.models.glm.fillerUsed, 7);
    assert.equal(json.models.deepseek.used, 1);
    assert.equal(json.models.deepseek.usedToday, 1);
    assert.equal(json.models.deepseek.uncensoredToday, 1);
    assert.equal(json.models.deepseek.normalToday, 9);
    assert.equal(json.models.deepseek.leftTo200, 199);
    assert.equal(json.models.deepseek.dailyTotal, 20);
    assert.equal(json.models.deepseek.shortfall, 180);
    for (const family of ['glm', 'deepseek']) {
      for (const row of json.models[family].sources) {
        const expected = row.key === 'abliteratedai' || row.key === HORDE_GLM_PROVIDER_KEY;
        assert.equal(row.countedToward200, expected, `${family}/${row.key} countedToward200`);
        assert.equal(row.uncensored, expected, `${family}/${row.key} uncensored`);
        assert.equal(row.normal, !expected, `${family}/${row.key} normal`);
      }
    }
    const dsJson = json.models.deepseek.sources.find((s) => s.key === 'ovh');
    assert.equal(dsJson.counted, false);
    assert.equal(dsJson.countedToward200, false);
    assert.equal(dsJson.cap, 2880);
  });
});

test('round9 labels: normal fallback models clearly marked normal (not uncensored); uncensored models marked uncensored', () => {
  for (const [provider, id] of [
    ['grexlabs', 'zhipu/glm-5.3:free'],
    ['grexlabs', 'deepseek/deepseek-v4:free'],
    ['freeseek', 'deepseek-flash'],
    ['ovh', 'DeepSeek-V4.1-Flash-1017'],
    ['vireonix', 'auto'],
  ]) {
    const model = routeModel(provider, id);
    assert.match(model.label, /normal(?:\\?\/)?[a-z]*[^()]*not uncensored/i, `${provider}/${id} label says normal, not uncensored`);
    assert.match(String(model.quota), /failover only|never counted|never guaranteed GLM/i, `${provider}/${id} quota says failover/not counted`);
    if (provider !== 'vireonix') assert.equal(model.fallbackOnly, true, `${provider}/${id} is marked fallbackOnly`);
    assert.doesNotMatch(model.label, /\bUncensored\s*\(/, `${provider}/${id} never shown as an uncensored model`);
  }
  for (const [provider, id] of [
    ['abliteratedai', 'glm-5.3-flash-abliterated'],
    ['abliteratedai', 'deepseek-v4.1-flash-abliterated'],
  ]) {
    const model = routeModel(provider, id);
    assert.match(model.label, /Uncensored/i);
    assert.equal(model.fallbackOnly, undefined);
  }
  assert.match(FREE_ROUTE_ORDER_LINE, /normal, not uncensored/);
  assert.match(FREE_ROUTE_ORDER_LINE, /counting ONLY real answers from uncensored routes/);
  assert.match(FREE_ROUTE_ORDER_LINE, /never counted toward 200/);
  assert.match(FREE_ROUTE_ORDER_LINE, /normal routes .* stay as failover/i);
});

test('round9 daily plan/fill: Horde filler ignores normal GrexLabs and DeepSeek normal routes never fill 200', async () => {
  await withTempEnv(async ({ env }) => {
    const now = Date.parse('2026-12-29T12:00:00Z');
    // Normal GrexLabs is reachable, but AbliteratedAI uncensored is capped:
    // Horde filler must be eligible because only uncensored rows count.
    await recordGrexReachability({ reachable: true, status: 200, env, now });
    const glmPlan0 = await dailyPlan({ family: 'glm', env, now });
    assert.equal(glmPlan0.steps.find((s) => s.key === 'abliteratedai').available, true);
    assert.equal(glmPlan0.steps.find((s) => s.key === HORDE_GLM_PROVIDER_KEY).available, false);
    await recordNoSignupUsage('abliteratedai', {
      env, now, modelId: 'glm-5.3-flash-abliterated', reply: { text: '' }, answer: false,
    });
    // Park AbliteratedAI by hitting its cap with real reservations/answers.
    await resetNoSignupCaps({ env, now });
    const { markNoSignupCapped } = await import('../lib/no-signup-routes.mjs');
    await recordGrexReachability({ reachable: true, status: 200, env, now });
    await markNoSignupCapped('abliteratedai', { env, now, reason: 'trial verification required; rests until 00:00 UTC' });
    assert.equal((await hordeFillerEligible({ env, now })).eligible, true);
    const glmPlan = await dailyPlan({ family: 'glm', env, now });
    const grexStep = glmPlan.steps.find((s) => s.key === 'grexlabs');
    assert.equal(grexStep.role, 'normal-fallback');
    assert.equal(grexStep.uncensored, false);
    assert.equal(grexStep.countedToward200, false);
    assert.equal(grexStep.available, false, 'normal GrexLabs never selected for uncensored fill');
    assert.match(grexStep.reason, /normal fallback only \(not uncensored\)/);
    assert.equal(glmPlan.steps.find((s) => s.key === HORDE_GLM_PROVIDER_KEY).available, true);
    assert.equal(glmPlan.steps.find((s) => s.key === HORDE_GLM_PROVIDER_KEY).countedToward200, true);

    const dsPlan = await dailyPlan({ family: 'deepseek', env, now });
    assert.equal(dsPlan.steps.find((s) => s.key === 'abliteratedai').countedToward200, true);
    for (const key of ['grexlabs', 'freeseek', 'ovh']) {
      const step = dsPlan.steps.find((s) => s.key === key);
      assert.equal(step.role, 'normal-fallback');
      assert.equal(step.countedToward200, false);
      assert.equal(step.available, false);
    }

    // DeepSeek fill makes zero calls when uncensored AbliteratedAI is capped,
    // even though normal GrexLabs is reachable and freeseek/OVH are not parked.
    await resetNoSignupCaps({ env, now });
    await recordGrexReachability({ reachable: true, status: 200, env, now });
    await markNoSignupCapped('abliteratedai', { env, now, reason: 'trial verification required' });
    const calls = [];
    const batch = await runDailyFillBatch({
      family: 'deepseek', count: 2, env, now,
      completeImpl: async (model) => {
        calls.push(model.provider);
        return { text: 'must not be called', servedModel: model.id };
      },
    });
    assert.equal(batch.completed, 0);
    assert.deepEqual(calls, [], 'normal fallback routes are never called to fill the uncensored target');
    const snap = await capacitySnapshot({ env, now });
    assert.equal(snap.models.deepseek.used, 0);
    assert.equal(snap.models.deepseek.leftToTarget, 200);
  });
});

test('round9 Horde filler stops at 200 uncensored even when normal GrexLabs usage exists', async () => {
  await withTempEnv(async ({ env }) => {
    const now = Date.parse('2026-12-29T12:00:00Z');
    for (let i = 0; i < 200; i += 1) {
      const rec = await recordHordeGlmAnswer({ env, now, jobId: `r9-stop-${i}`, reply: { text: 'real Horde GLM answer' } });
      assert.equal(rec.counted, true);
    }
    // Normal fallback use must not change the uncensored count or filler stop.
    for (let i = 0; i < 4; i += 1) {
      assert.ok(await recordNoSignupUsage('grexlabs', {
        env, now, modelId: 'zhipu/glm-5.3:free', reply: { text: 'normal answer' }, answer: true,
      }));
    }
    const snap = await capacitySnapshot({ env, now });
    assert.equal(snap.models.glm.used, 200);
    assert.equal(snap.models.glm.normalUsed, 4);
    assert.equal(snap.models.glm.leftToTarget, 0);
    assert.equal(snap.models.glm.fillerUsed, 200);
    const elig = hordeFillerEligibleFromSnapshot(snap, now);
    assert.equal(elig.eligible, false);
    assert.match(String(elig.reason), /already at 200\/200/);
    const usage = (await routesUsageLines({ env, now })).join('\n');
    assert.match(usage, /GLM uncensored today: 200\/200 \(0 left to 200/);
    assert.match(usage, /normal fallback routes used 4 today, NOT counted/);
  });
});

test('round9 --uncensored-only flag and route scope: only AbliteratedAI GLM/DeepSeek and Horde GLM Steam allowed; normal failover off', () => {
  const parsed = parseArgs(['--uncensored-only', '-p', 'hi']);
  assert.equal(parsed.uncensoredOnly, true);
  assert.equal(parsed.error, null);
  assert.equal('uncensoredOnly' in parseArgs(['-p', 'hi']), true);
  assert.equal(parseArgs(['-p', 'hi']).uncensoredOnly, false);

  const pool = [
    ...directModels({}),
    {
      provider: 'horde',
      id: 'GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3',
      label: 'AI Horde GLM Steam 320B',
      free: true,
      auth: 'horde',
      source: 'horde',
    },
    {
      provider: 'horde',
      id: 'koboldcpp/L3-8B-Stheno-v3.2',
      label: 'Horde Stheno',
      free: true,
      auth: 'horde',
      source: 'horde',
    },
  ];
  const all = uncensoredOnlyRoutes(pool);
  assert.deepEqual(
    all.map((m) => `${m.provider}/${m.id}`).sort(),
    [
      'abliteratedai/deepseek-v4.1-flash-abliterated',
      'abliteratedai/glm-5.3-flash-abliterated',
      'horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3',
    ],
  );
  assert.deepEqual(
    uncensoredOnlyRoutes(pool, 'glm').map((m) => `${m.provider}/${m.id}`).sort(),
    ['abliteratedai/glm-5.3-flash-abliterated', 'horde/GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3'],
  );
  assert.deepEqual(
    uncensoredOnlyRoutes(pool, 'deepseek').map((m) => `${m.provider}/${m.id}`),
    ['abliteratedai/deepseek-v4.1-flash-abliterated'],
  );
  for (const normalProvider of ['grexlabs', 'OVH', 'freeseek', 'vireonix']) {
    assert.equal(all.some((m) => new RegExp(normalProvider, 'i').test(m.provider)), false, `${normalProvider} is off under --uncensored-only`);
  }
});

test('round9/round17 Horde GLM Steam queue budget uses model timeout/provider wait even when auto-picked; other rungs stay 55s', () => {
  const glmSteam = {
    provider: 'horde',
    id: 'GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3',
    timeoutMs: 300_000,
  };
  assert.equal(
    hordeQueueBudgetMs('fast', { providerWaitMs: 240_000, callWaitMs: 60_000 }, { model: glmSteam, pinned: true }),
    300_000,
    'pinned GLM Steam keeps at least its 300s model timeout, not the 55s fast budget',
  );
  assert.equal(
    hordeQueueBudgetMs('fast', { providerWaitMs: 480_000, callWaitMs: 300_000 }, { model: glmSteam, pinned: true }),
    480_000,
    'an explicit larger provider wait extends pinned GLM Steam past the 300s default, capped at 600s',
  );
  assert.equal(
    hordeQueueBudgetMs('fast', { providerWaitMs: 240_000, callWaitMs: 60_000 }, { model: glmSteam, pinned: false }),
    300_000,
    'round17: auto/unpinned GLM Steam gets the real long queue budget',
  );
  assert.equal(
    hordeQueueBudgetMs('fast', { providerWaitMs: 240_000, callWaitMs: 60_000 }, { model: { provider: 'horde', id: 'koboldcpp/L3-8B-Stheno-v3.2' }, pinned: true }),
    55_000,
    'other Horde rungs keep the normal budget',
  );
});

test('round9 pinned Horde GLM Steam per-call route wait uses provider wait/model timeout; other routes stay 55s', () => {
  const glmSteam = { provider: 'horde', id: 'GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3', timeoutMs: 300_000 };
  assert.equal(pinnedHordeCallBudgetMs(glmSteam, 480_000, 55_000), 480_000);
  assert.equal(pinnedHordeCallBudgetMs(glmSteam, 240_000, 55_000), 300_000, 'explicit smaller provider wait does not cut below model 300s default');
  assert.equal(pinnedHordeCallBudgetMs(glmSteam, 0, 55_000), 300_000);
  assert.equal(pinnedHordeCallBudgetMs({ provider: 'horde', id: 'koboldcpp/L3-8B-Stheno-v3.2' }, 360_000, 55_000), 55_000);
  assert.equal(pinnedHordeCallBudgetMs({ provider: 'abliteratedai', id: 'glm-5.3-flash-abliterated' }, 360_000, 55_000), 55_000);
});

test('round9 pinned Horde GLM Steam provider wait uses pinned call budget (+30s grace), not 85s', () => {
  // completeFor caps provider wait at callWaitMs + 30_000; for pinned GLM Steam
  // callWaitMs comes from pinnedHordeCallBudgetMs, so the wait cap is 330s.
  const glmSteam = { provider: 'horde', id: 'GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3', timeoutMs: 300_000 };
  const perCall = pinnedHordeCallBudgetMs(glmSteam, 480_000, 55_000);
  assert.equal(Math.min(600_000, perCall + 30_000), 510_000);
  assert.ok(510_000 > 85_000, 'pinned GLM Steam provider wait is not cut to the old 85s');
});

test('round9 walk-order does not hold bash verification in the same batch that writes the first deliverable', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-round9-walk-batch-'));
  const prompt = 'Create a Node ESM script in three files: lib/format.js exporting greet(name) returning "hello, " + name; lib/run.js importing greet and printing greet("world"); and main.js importing lib/run.js and then printing DONE. Run `node main.js` and make sure it exits 0 and prints both lines. Reply with the output.';
  const model = { id: 'x', provider: 'kilo', auth: 'none', label: 'x uncensored' };
  const messages = [{ role: 'system', content: 'sys' }, { role: 'user', content: prompt }];
  const requests = [];
  const metrics = {};
  let calls = 0;
  const realLog = console.log;
  console.log = () => {};
  try {
    await turn(model, messages, null, root, async () => {
      requests.push(JSON.stringify(messages));
      calls += 1;
      if (calls === 1) await new Promise((r) => setTimeout(r, 30));
      if (calls === 1) {
        return {
          text: '', toolCalls: [
            { name: 'write_file', args: { path: 'lib/format.js', content: 'export function greet(name) { return "hello, " + name; }\n' } },
            { name: 'write_file', args: { path: 'lib/run.js', content: 'import { greet } from "./format.js";\nconsole.log(greet("world"));\n' } },
            { name: 'write_file', args: { path: 'main.js', content: 'import "./lib/run.js";\nconsole.log("DONE");\n' } },
            { name: 'bash', args: { command: 'cat main.js && node main.js' } },
          ],
          assistantMessage: { role: 'assistant', content: '' },
        };
      }
      return { text: 'Done: wrote the three files and ran node main.js.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'Done.' } };
    }, {}, {
      maxSteps: 8, maxTurns: 8, autoContinue: false, verify: { enabled: false },
      buildBudgetMs: 4000, metrics,
      toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
    });
  } finally {
    console.log = realLog;
  }
  try {
    assert.equal(requests.some((r) => r.includes('WALK_WRITE_DUE') || r.includes('WALK_READ_ORDER')), false,
      'bash verification in the same batch as the deliverable write is not held');
    assert.ok(!metrics.walkOrder || !(metrics.walkOrder.holds > 0), 'no walk-order hold for the writing batch');
    assert.match(await fs.readFile(path.join(root, 'main.js'), 'utf8'), /DONE/);
    assert.ok(requests.some((r) => r.includes('hello, world')), 'the bash call ran and its output reached the model');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('round9 slow provider queue latency does not trip the 25% write-order gate before the first reply', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-round9-walk-wait-'));
  const prompt = 'Run `node --test parse.test.mjs`; one test reports an assertion error because parse.js accepts a number with trailing junk. Edit parse.js only so both tests pass; do not edit parse.test.mjs. Run the test again and reply with the result.';
  await fs.writeFile(path.join(root, 'parse.test.mjs'), "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport fs from 'node:fs/promises';\ntest('x', () => assert.equal(1, 1));\n");
  const model = { id: 'x', provider: 'kilo', auth: 'none', label: 'x uncensored' };
  const messages = [{ role: 'system', content: 'sys' }, { role: 'user', content: prompt }];
  const requests = [];
  const metrics = {};
  let calls = 0;
  const realLog = console.log;
  console.log = () => {};
  try {
    await turn(model, messages, null, root, async () => {
      requests.push(JSON.stringify(messages));
      calls += 1;
      if (calls === 1) await new Promise((r) => setTimeout(r, 1500)); // slow Horde queue wait
      if (calls === 1) {
        return {
          text: '', toolCalls: [{ name: 'bash', args: { command: 'node --test parse.test.mjs' } }],
          assistantMessage: { role: 'assistant', content: '' },
        };
      }
      return { text: 'Done: ran the check.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'Done.' } };
    }, {}, {
      maxSteps: 5, maxTurns: 5, autoContinue: false, verify: { enabled: false },
      buildBudgetMs: 4000, metrics,
      toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
    });
  } finally {
    console.log = realLog;
  }
  try {
    assert.equal(requests.some((r) => r.includes('WALK_WRITE_DUE')), false,
      'provider wait is not counted as no-file-landed model stalling');
    assert.ok(requests.some((r) => r.includes('pass 1') || r.includes('tests 1')), 'the first-step bash call ran and returned output');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('round9 writing a doc-only deliverable after a passing test run keeps the check passed (not stale)', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-round9-doc-stale-'));
  await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'r9-doc', type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n');
  await fs.writeFile(path.join(root, 'math.test.mjs'), "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport fs from 'node:fs/promises';\ntest('ok', () => assert.equal(1 + 1, 2));\n");
  const model = { id: 'x', provider: 'kilo', auth: 'none', label: 'x uncensored' };
  const messages = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Run the tests, then write REPORT.md and reply TASK COMPLETE.' }];
  const metrics = {};
  let calls = 0;
  const realLog = console.log;
  console.log = () => {};
  try {
    await turn(model, messages, null, root, async () => {
      calls += 1;
      if (calls === 1) return { text: '', toolCalls: [{ name: 'run_tests', args: {} }], assistantMessage: { role: 'assistant', content: '' } };
      if (calls === 2) return { text: '', toolCalls: [{ name: 'write_file', args: { path: 'REPORT.md', content: 'All tests pass.\n' } }], assistantMessage: { role: 'assistant', content: '' } };
      return { text: 'TASK COMPLETE', toolCalls: [], assistantMessage: { role: 'assistant', content: 'TASK COMPLETE' } };
    }, {}, {
      maxSteps: 6, maxTurns: 6, autoContinue: false, verify: { enabled: false },
      buildBudgetMs: 60_000, metrics,
      toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
    });
  } finally {
    console.log = realLog;
  }
  try {
    assert.equal(metrics.observedCheck, 'passed', 'a markdown report does not invalidate the passing node --test run');
    assert.ok(Array.isArray(metrics.summaryChecks) && metrics.summaryChecks.some((c) => c.status === 'passed'),
      'the passing check stays in the summary instead of turning stale');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});


test('round9 Node LTS fast lane registers its written deliverable so auto-continue does not start a model slice', () => {
  const finish = nodeLtsLaneFinish({ written: 'answer.md', markdown: '# Current Node.js LTS\nline1\nline2\n' });
  assert.equal(finish.stopReason, 'verified_answer');
  assert.equal(finish.verification, 'passed');
  assert.equal(finish.localLane, true);
  assert.equal(finish.deterministicLane, 'node-lts-evidence');
  assert.deepEqual(finish.deliverables, ['answer.md']);
  assert.equal(finish.summaryFiles[0].path, 'answer.md');
  assert.deepEqual(finish.remainingDeliverables, [], 'no deliverable left for the auto-continue loop');
  assert.equal(finish.finishCheck.ok, true);
  assert.equal(nodeLtsLaneFinish({ written: null }).stopReason, 'model_answer');
});


test('round9 long-prompt phase cap and non-test call cap allow a slow pinned Horde queue wait', () => {
  assert.equal(stepBudgetCapMs(0), 90_000, 'default stays 90s for fast routes');
  assert.equal(stepBudgetCapMs(120_000), 90_000, 'small wait allowance keeps the 90s floor');
  assert.equal(stepBudgetCapMs(1_200_000), 600_000, '20m provider wait allowance raises the phase cap to 10m');
  assert.ok(stepBudgetCapMs(1_200_000) > 400_000, 'a 250-400s Horde queue wait fits inside the phase budget');
});


test('round9 plain node script named in the prompt counts as a passed execution check', () => {
  assert.equal(observedCheckStatus('node main.js', 'exit 0\nhello, world\nDONE\n', { promptText: 'Run `node main.js` and make sure it exits 0 and prints both lines.' }), 'passed');
  assert.equal(observedCheckStatus('node unrelated.mjs', 'exit 1\nCommand failed', { promptText: 'Fix the counter bug.' }), null, 'unrequested node script is not a check');
  assert.equal(observedCheckStatus('node main.js', 'exit 1\nError: boom\n', { promptText: 'Run `node main.js`' }), 'failed');
  assert.equal(observedCheckStatus('node main.js', 'exit 0\n(no output)\n', { promptText: 'Run `node main.js`' }), null, 'empty run proves nothing');
  assert.equal(observedCheckStatus('node --check lib/format.js', 'exit 0\n'), 'syntax_only');
});


test('round9 staged 60s step wait is raised for a pinned Horde call wait', () => {
  assert.equal(pinnedCallStepWaitMs(60_000, 30_000), 60_000, 'fast route keeps the 60s staged step wait');
  assert.equal(pinnedCallStepWaitMs(60_000, 600_000), 630_000, 'pinned 10m call wait raises the outer provider wait');
  assert.equal(pinnedCallStepWaitMs(60_000, 0), 60_000);
});


test('round9 proof-slice carry flag reads the resumed checkpoint field (no undefined carryChanged)', async () => {
  const src = await fs.readFile(new URL('../bin/termux-code.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /\|\|\s*carryChanged === true/, 'proofPriorWork must read resumedTask.carryChanged, not an undefined identifier');
});


test('round9 exact-content prompt allows its short deliverable through the write gate', () => {
  const longPrompt = 'ROUND9 LONG INPUT TEST. ... FINAL MARKER LINE: NEEDLE-7Q9Z-4421. Write exactly NEEDLE-7Q9Z-4421 into a file named answer.txt and reply with it.';
  assert.equal(exactRequestedContent('answer.txt', 'NEEDLE-7Q9Z-4421\n', longPrompt), true);
  assert.equal(exactRequestedContent('answer.txt', 'NEEDLE-7Q9Z-4421\n', 'Write a long report into answer.txt'), false);
  assert.equal(exactRequestedContent('other.txt', 'NEEDLE-7Q9Z-4421\n', longPrompt), false);
  assert.equal(exactRequestedContent('answer.txt', 'some other text', longPrompt), false);
});


test('round9 phase gate accepts the exact short deliverable the prompt asked for', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-round9-exact-phase-'));
  try {
    await fs.writeFile(path.join(root, 'answer.txt'), 'NEEDLE-7Q9Z-4421\n', 'utf8');
    const longPrompt = 'ROUND9 LONG INPUT TEST. ... FINAL MARKER LINE: NEEDLE-7Q9Z-4421. Write exactly NEEDLE-7Q9Z-4421 into a file named answer.txt and reply with it.';
    const phase = { id: 'P1', title: 'Deliverables', deliverables: ['answer.txt'] };
    const ok = await verifyPhase(root, phase, { commands: [], userPrompt: longPrompt });
    assert.equal(ok.ok, true, ok.reason);
    const noAsk = await verifyPhase(root, phase, { commands: [], userPrompt: 'Write a long report into answer.txt' });
    assert.equal(noAsk.ok, false, 'an unrequested short file is still a stub');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
