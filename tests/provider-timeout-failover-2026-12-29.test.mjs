/**
 * Round 11 owner follow-up 2026-12-29: provider timeout + 403 trial gate
 * must not kill reasoning answers, loop the same route, or end in a
 * "type continue" stall.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { directModels, uncensoredOnlyRoutes } from '../lib/models.mjs';
import { completeWithFailover, FailureTracker, routeTimeoutMsFor } from '../lib/failover.mjs';
import { policyFor } from '../lib/agent.mjs';
import {
  ABLITERATEDAI_ROUTE_WAIT_MS,
  ABLITERATEDAI_CONNECT_MS,
  resolveTimeouts,
} from '../lib/timeouts.mjs';
import { FAST_DIRECT_ROUTE_WAIT_MS } from '../lib/fast-routing.mjs';
import {
  resetNoSignupCaps,
  reserveNoSignupCall,
  noSignupStateFile,
} from '../lib/no-signup-routes.mjs';
import { formatRouteCooldown } from '../lib/error-clarity.mjs';
import { autoContinueDecision, cleanScreenNextLine } from '../lib/not-done.mjs';

const AB_DEEPSEEK = 'deepseek-v4.1-flash-abliterated';
const AB_GLM = 'glm-5.3-flash-abliterated';
const HORDE_GLM = 'GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3';

function abModel(id) {
  const model = directModels({}).find((m) => m.provider === 'abliteratedai' && m.id === id);
  assert.ok(model, `abliteratedai/${id} is registered`);
  return model;
}

function hordeGlm() {
  return {
    provider: 'horde', id: HORDE_GLM, auth: 'horde', source: 'direct',
    label: 'AI Horde GLM Steam 320B', free: true, url: 'https://aihorde.net/api/v2',
  };
}

async function withTempCaps(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-round11-'));
  const env = { ...process.env, HOME: dir, TERMUX_CODE_NO_SIGNUP_CAPS_FILE: path.join(dir, 'caps.json') };
  delete env.TERMUX_CODE_HORDE_GLM_LEDGER_FILE;
  try {
    await resetNoSignupCaps({ env });
    return await fn({ dir, env });
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

test('round11 AbliteratedAI budget covers measured 2443ms reasoning answers and keeps both ids', () => {
  assert.ok(ABLITERATEDAI_ROUTE_WAIT_MS >= 20_000, 'measured-latency route budget has reasoning room');
  assert.ok(ABLITERATEDAI_CONNECT_MS >= 20_000, 'buffered header wait covers reasoning answers');
  const opts = {
    fastRoutePreference: true,
    routeTimeoutMs: 55_000,
    timeouts: { callWaitMs: 55_000, providerWaitMs: 300_000, firstTokenMs: 180_000 },
  };
  for (const id of [AB_DEEPSEEK, AB_GLM]) {
    const model = abModel(id);
    assert.equal(routeTimeoutMsFor(opts, 0, model), ABLITERATEDAI_ROUTE_WAIT_MS,
      `${id} gets the 55s route budget, not the 12s fast cap`);
    assert.ok(routeTimeoutMsFor(opts, 0, model) > 2443 * 8,
      `${id} budget leaves room beyond the 2443ms measured reply`);
    const policy = policyFor({}, {}, model);
    assert.ok(policy.connectMs >= 20_000,
      `${id} header wait covers reasoning and is not cut to the 15s no-signup default`);
  }
  const flm = { provider: 'flm', id: 'flm-auto', auth: 'none', source: 'direct', free: true };
  assert.ok(routeTimeoutMsFor(opts, 0, flm) <= FAST_DIRECT_ROUTE_WAIT_MS,
    'fast direct routes still use the 12s cap');
});

test('round11 provider timeout fails over to the next uncensored route without repeating the dead route', async () => {
  await withTempCaps(async ({ env }) => {
    const calls = [];
    const tracker = new FailureTracker();
    const timeout = () => Object.assign(
      new Error(`Route wait limit reached (55000ms) for abliteratedai/${AB_DEEPSEEK}`),
      { routeTimeout: true },
    );
    const result = await completeWithFailover(
      [abModel(AB_DEEPSEEK), abModel(AB_GLM), hordeGlm()],
      [{ role: 'user', content: 'Reply with OK.' }],
      async (model) => {
        calls.push(`${model.provider}/${model.id}`);
        if (model.provider === 'abliteratedai') throw timeout();
        return { text: 'OK', toolCalls: [], assistantMessage: { role: 'assistant', content: 'OK' } };
      },
      tracker,
      {
        pinFirst: abModel(AB_DEEPSEEK), pinStrict: true, pinSilentFallback: true,
        fastRoutePreference: true, routeTimeoutMs: 55_000,
        timeouts: { callWaitMs: 55_000, providerWaitMs: 300_000, firstTokenMs: 180_000 },
        noSignupEnv: env, retryBaseMs: 0,
      },
    );
    assert.equal(result.model.provider, 'horde');
    assert.equal(result.model.id, HORDE_GLM);
    assert.equal(calls.filter((c) => c === `abliteratedai/${AB_DEEPSEEK}`).length, 1,
      'timed-out route is called once, never three times');
    assert.equal(calls.at(-1), `horde/${HORDE_GLM}`, 'turn continues on Horde GLM in the same call');
    assert.equal(tracker.isSliceParked('abliteratedai', AB_DEEPSEEK), true,
      'timed-out route stays parked for the next step/slice');
  });
});

test('round11 403 trial_verification_required caps/cooldowns the route and fails over to Horde GLM', async () => {
  await withTempCaps(async ({ env }) => {
    const calls = [];
    const tracker = new FailureTracker();
    const gate = () => Object.assign(
      new Error('AbliteratedAI trial_verification_required (HTTP 403)'),
      { status: 403 },
    );
    const result = await completeWithFailover(
      [abModel(AB_DEEPSEEK), abModel(AB_GLM), hordeGlm()],
      [{ role: 'user', content: 'Reply with OK.' }],
      async (model) => {
        calls.push(`${model.provider}/${model.id}`);
        if (model.provider === 'abliteratedai') throw gate();
        return { text: 'OK', toolCalls: [], assistantMessage: { role: 'assistant', content: 'OK' } };
      },
      tracker,
      {
        pinFirst: abModel(AB_DEEPSEEK), pinStrict: true, pinSilentFallback: true,
        fastRoutePreference: true, routeTimeoutMs: 55_000,
        timeouts: { callWaitMs: 55_000, providerWaitMs: 300_000, firstTokenMs: 180_000 },
        noSignupEnv: env, retryBaseMs: 0,
      },
    );
    assert.equal(result.model.provider, 'horde');
    assert.equal(result.model.id, HORDE_GLM);
    assert.equal(calls.filter((c) => c === `abliteratedai/${AB_DEEPSEEK}`).length, 1,
      '403 gate is not retried on the same route');
    assert.equal(calls.filter((c) => c === `abliteratedai/${AB_GLM}`).length, 0,
      'capped provider siblings are skipped without another network call');
    assert.equal(tracker.modelParked('abliteratedai', AB_DEEPSEEK), true,
      '403 gate parks the route in cooldown');
    const state = JSON.parse(await fs.readFile(noSignupStateFile(env), 'utf8'));
    assert.equal(state.routes.abliteratedai.capped, true);
    assert.match(state.routes.abliteratedai.cappedReason || '', /trial verification required/i);
    const cap = await reserveNoSignupCall('abliteratedai', { env, modelId: AB_GLM });
    assert.equal(cap.ok, false);
    assert.equal(cap.capped, true);
    assert.match(cap.reason || '', /trial verification required|00:00 UTC/i);
  });
});

test('round11 default race path also persists a 403 trial gate and fails over', async () => {
  await withTempCaps(async ({ env }) => {
    const calls = [];
    const tracker = new FailureTracker();
    const result = await completeWithFailover(
      [abModel(AB_DEEPSEEK), hordeGlm()],
      [{ role: 'user', content: 'Reply with OK.' }],
      async (model) => {
        calls.push(`${model.provider}/${model.id}`);
        if (model.provider === 'abliteratedai') {
          throw Object.assign(new Error('AbliteratedAI trial_verification_required (HTTP 403)'), { status: 403 });
        }
        return { text: 'OK from Horde', toolCalls: [], assistantMessage: { role: 'assistant', content: 'OK from Horde' } };
      },
      tracker,
      {
        fastRoutePreference: true, requiresTools: false,
        queueRace: { maxConcurrent: 2, hedgeDelayMs: 0 },
        routeTimeoutMs: 55_000,
        timeouts: { callWaitMs: 55_000, providerWaitMs: 300_000, firstTokenMs: 180_000 },
        noSignupEnv: env, retryBaseMs: 0,
      },
    );
    assert.equal(result.model.provider, 'horde');
    assert.ok(calls.includes(`abliteratedai/${AB_DEEPSEEK}`));
    assert.equal(calls.filter((c) => c === `abliteratedai/${AB_DEEPSEEK}`).length, 1);
    const state = JSON.parse(await fs.readFile(noSignupStateFile(env), 'utf8'));
    assert.equal(state.routes.abliteratedai.capped, true,
      'race-path 403 persists cap/cooldown for the next auto-continue slice');
    const cap = await reserveNoSignupCall('abliteratedai', { env, modelId: AB_DEEPSEEK });
    assert.equal(cap.ok, false);
    assert.equal(cap.capped, true);
  });
});

test('round11 manual pinned uncensored route can fall through to Horde GLM on outage', () => {
  const pool = [abModel(AB_DEEPSEEK), abModel(AB_GLM), hordeGlm()];
  const uncensored = uncensoredOnlyRoutes(pool).map((m) => `${m.provider}/${m.id}`);
  assert.ok(uncensored.includes(`horde/${HORDE_GLM}`));
  const src = readFileSync(new URL('../bin/termux-code.mjs', import.meta.url), 'utf8');
  assert.ok(src.includes('const scoped = uncensoredOnly ? uncensoredOnlyRoutes(chain) : chain;'),
    'uncensored-only manual pins keep Horde GLM as a cross-family failover route');
  assert.ok(!src.includes('uncensoredOnlyRoutes(chain, uncensoredRouteFamilyFor('),
    'manual pin is not family-filtered away from eligible uncensored fallbacks');
});

test('round11 403 trial gate prints cooldown wording, not "not a code defect"', () => {
  const cooldown = formatRouteCooldown('abliteratedai/deepseek-v4.1-flash-abliterated', {
    reason: 'capped: AbliteratedAI trial verification required (HTTP 403)',
  });
  assert.match(cooldown.plain, /^route cooling down \(abliteratedai\/deepseek-v4\.1-flash-abliterated\)/);
  assert.match(cooldown.plain, /trial verification required/i);
  assert.match(cooldown.plain, /on cooldown until 00:00 UTC/);
  assert.doesNotMatch(cooldown.plain, /not a code defect/i);
  assert.equal(cooldown.code, 'PROVIDER_COOLDOWN');
});

test('round11/round17 provider outage auto-continues with backoff while a route can recover and stops plainly when none can', () => {
  const metrics = {
    stopReason: 'provider_error',
    remainingDeliverables: ['Create c.txt'],
    summaryFiles: [{ path: 'a.txt', action: 'created', lines: 1 }],
  };
  const first = autoContinueDecision(metrics, { continuations: 0, failedSlices: 0 });
  assert.equal(first.action, 'continue');
  assert.ok(first.providerBackoffMs >= 1_000 && first.providerBackoffMs <= 4_000,
    `provider outage retry has bounded backoff: ${first.providerBackoffMs}`);
  assert.match(first.reason, /retrying once after backoff/);

  const second = autoContinueDecision({ ...metrics, retryWaitMs: 30_000 }, {
    continuations: 1, failedSlices: 1, lastSignature: first.signature,
    providerOutageSpentMs: 1_000, providerOutageBudgetMs: 600_000,
  });
  assert.equal(second.action, 'continue', 'round17: a recoverable route gets another retry inside the outage budget');

  const exhausted = autoContinueDecision({ ...metrics, retryWaitMs: 900_000 }, {
    continuations: 2, failedSlices: 2, lastSignature: first.signature,
    providerOutageSpentMs: 0, providerOutageBudgetMs: 600_000,
  });
  assert.equal(exhausted.action, 'stop');
  assert.match(exhausted.reason, /no provider route can recover/);
  assert.match(exhausted.reason, /\/resume/);
  assert.doesNotMatch(exhausted.reason, /type continue/i);

  const parked = autoContinueDecision({ ...metrics, noEligibleRoute: true }, {});
  assert.equal(parked.action, 'stop');
  assert.match(parked.reason, /no free route is available right now/);
  assert.doesNotMatch(parked.reason, /type continue/i);

  const next = cleanScreenNextLine({ stopReason: 'provider_error', providerFailureCategory: 'provider_unavailable' });
  assert.match(next, /^Next: the free service stopped answering/);
  assert.match(next, /\/resume retries/);
  assert.doesNotMatch(next, /type continue/i);
  // Non-provider endings keep an honest /resume hint and never ask for continue.
  const verifiedFail = cleanScreenNextLine({ stopReason: 'verification_failed' });
  assert.match(verifiedFail, /^Next: fix the missing items and rerun the check; \/resume picks it up here/);
  assert.doesNotMatch(verifiedFail, /type continue/i);
});
