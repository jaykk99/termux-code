/**
 * Audit 461 — Inferway seed stale (audit-460 rank1). Live 27.1s vs
 * idle Horde 15.4-16.5s, cold seed 3s: race ordering re-seeded the
 * slow backend as the fast front rung, and race-unavailable
 * (gateway/budget/park) sequential walks paid the full latency
 * first every step. Now: observed p50 samples persist in route
 * health and floor the seed, 2 samples >15s demote the backend
 * (alias = one backend) behind the first idle Horde in race AND
 * sequential order until a fresh fast sample or expiry, and the
 * learned hedge is clamped 6-8s when Inferway leads an idle Horde
 * hedge (no t0 parallel burn). Exact pin unchanged, parks persist
 * (audit 456), venice never touched.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
import { RouteHealth, SLOW_SAMPLE_MS } from '../lib/first-attempt.mjs';
import {
  predictedCostMs, preflightRoutes, demoteSlowInferway,
  hedgeDelayForLead, raceRoutes, RaceLimiter, RaceBudget,
  DIRECT_NO_ETA_SEED_MS,
} from '../lib/queue-race.mjs';
import { completeWithFailover, FailureTracker } from '../lib/failover.mjs';
import { SwarmHealth } from '../lib/provider-swarm.mjs';

const inferway = { id: 'qwen/qwen4-35b-a3b-uncensored', provider: 'inferway', auth: 'none', free: true, label: 'Qwen4 35B A3B Uncensored (Inferway guest)' };
const alias = { id: 'inferway/qwen3.8-27b-uncensored', provider: 'inferway', auth: 'none', free: true, label: 'Qwen3.8 27B Uncensored (Inferway guest, Qwen4 backend)' };
const idle = { id: 'idle-heretic-35B', provider: 'horde', auth: 'horde', free: true, label: 'idle uncensored', eta: 2, queued: 0, workers: 4, params: 35 };
const busy = { id: 'busy-heretic-31B', provider: 'horde', auth: 'horde', free: true, label: 'busy uncensored', eta: 400, queued: 900, workers: 2, params: 31 };
const reply = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
const ROUTE = `inferway/${inferway.id}`;
const slowHealth = (now = Date.now()) => {
  const h = new RouteHealth({}, { now: () => now });
  h.record(ROUTE, { taskKind: 'balanced', ok: true, firstAttempt: true, latencyMs: 27_100, at: now - 60_000 });
  h.record(ROUTE, { taskKind: 'balanced', ok: true, firstAttempt: true, latencyMs: 21_000, at: now - 30_000 });
  return h;
};

test('461 seed floored by persisted observed p50, not stale 3s', () => {
  const now = Date.now();
  const h = new RouteHealth({}, { now: () => now });
  h.record(ROUTE, { taskKind: 'balanced', ok: true, latencyMs: 3_000, at: now - 90_000 });
  h.record(ROUTE, { taskKind: 'balanced', ok: true, latencyMs: 27_100, at: now - 60_000 });
  assert.equal(h.latencyP50Ms(ROUTE, 'balanced', now), 27_100, 'upper-median p50');
  assert.ok(h.entry(ROUTE, 'balanced').latencyEmaMs < 15_000, 'EMA flatters; p50 must floor');
  assert.equal(predictedCostMs(inferway, h, 'balanced'), 27_100);
  assert.ok(predictedCostMs(inferway, h, 'balanced') > predictedCostMs(idle, h, 'balanced'),
    'idle Horde predicted cheaper than slow Inferway');
  // Persisted round-trip (restart) keeps the floor.
  const restored = RouteHealth.fromJSON(JSON.parse(JSON.stringify(h.toJSON())), { now: () => now });
  assert.equal(predictedCostMs(inferway, restored, 'balanced'), 27_100, 'p50 survives restart');
  // Alias id reads the same backend p50.
  assert.equal(predictedCostMs(alias, restored, 'balanced'), 27_100, 'alias is one backend');
  // Cold stays the proven seed; warm fast keeps the front.
  assert.equal(predictedCostMs(inferway, new RouteHealth()), DIRECT_NO_ETA_SEED_MS);
  const fast = new RouteHealth({}, { now: () => now });
  fast.record(ROUTE, { taskKind: 'balanced', ok: true, latencyMs: 2_500, at: now - 1_000 });
  assert.ok(predictedCostMs(inferway, fast, 'balanced') < predictedCostMs(idle, fast, 'balanced'));
  // Stale samples expire back to the seed.
  const stale = new RouteHealth({}, { now: () => now });
  stale.record(ROUTE, { taskKind: 'balanced', ok: true, latencyMs: 27_100, at: now - 31 * 60_000 });
  assert.equal(predictedCostMs(inferway, stale, 'balanced'), DIRECT_NO_ETA_SEED_MS);
});

test('461 demote after 2 slow samples, behind idle Horde only, alias together', () => {
  const now = Date.now();
  const one = new RouteHealth({}, { now: () => now });
  one.record(ROUTE, { taskKind: 'balanced', ok: true, latencyMs: 27_100, at: now - 1_000 });
  assert.equal(one.providerSlowDemoted('inferway', now), false, 'one slow sample never demotes');
  assert.deepEqual(
    demoteSlowInferway([inferway, alias, idle], one, { taskKind: 'balanced' }).map((m) => m.id),
    [inferway.id, alias.id, idle.id]);

  const h = slowHealth(now);
  assert.equal(h.providerSlowDemoted('inferway', now), true);
  assert.deepEqual(
    demoteSlowInferway([inferway, alias, idle, busy], h, { taskKind: 'balanced' }).map((m) => m.id),
    [idle.id, inferway.id, alias.id, busy.id],
    'both alias ids behind first idle Horde, busy order untouched');
  // No idle Horde: never demoted behind a busy queue.
  assert.deepEqual(
    demoteSlowInferway([inferway, busy], h, { taskKind: 'balanced' }).map((m) => m.id),
    [inferway.id, busy.id]);
  // Unknown eta is not idle.
  const unknown = { ...idle, eta: null };
  assert.deepEqual(
    demoteSlowInferway([inferway, unknown], h, { taskKind: 'balanced' }).map((m) => m.id),
    [inferway.id, unknown.id]);
  // Race preflight agrees: idle Horde leads, Inferway is the hedge.
  const { eligible } = preflightRoutes([inferway, alias, idle], { health: h, taskKind: 'balanced' });
  assert.equal(eligible[0].id, idle.id);
  // Alias-earned samples demote the front id too (one backend).
  const viaAlias = new RouteHealth({}, { now: () => now });
  viaAlias.record(`inferway/${alias.id}`, { taskKind: 'balanced', ok: true, latencyMs: 20_000, at: now - 2_000 });
  viaAlias.record(ROUTE, { taskKind: 'balanced', ok: true, latencyMs: 22_000, at: now - 1_000 });
  assert.equal(viaAlias.providerSlowDemoted('inferway', now), true);
});

test('461 fast sample restores, expiry restores, fast failure does not', () => {
  const now = Date.now();
  const h = slowHealth(now);
  h.record(ROUTE, { taskKind: 'balanced', ok: false, latencyMs: 500, at: now - 1_000 });
  assert.equal(h.providerSlowDemoted('inferway', now), true, 'fast 429 is not a fast sample');
  h.record(ROUTE, { taskKind: 'balanced', ok: true, latencyMs: 3_200, at: now });
  assert.equal(h.providerSlowDemoted('inferway', now), false, 'fresh fast success restores');
  assert.deepEqual(
    demoteSlowInferway([inferway, idle], h, { taskKind: 'balanced' }).map((m) => m.id),
    [inferway.id, idle.id], 'warm fast keeps the front');
  // Expiry: demotion window lapses with no new evidence.
  const old = slowHealth(now - 31 * 60_000);
  assert.equal(old.providerSlowDemoted('inferway', now), false, 'expired demotion resumes');
  assert.ok(SLOW_SAMPLE_MS === 15_000);
});

test('461 sequential path demotes too (race unavailable pays idle Horde first)', async () => {
  const tried = [];
  const out = await completeWithFailover(
    [inferway, alias, idle, busy],
    [{ role: 'user', content: 'hi' }],
    async (m) => { tried.push(m.id); return reply(`ok ${m.id}`); },
    new FailureTracker(),
    { routeHealth: slowHealth(), taskKind: 'balanced', maxRetryDelayMs: 0 },
  );
  assert.equal(out.model.id, idle.id);
  assert.deepEqual(tried, [idle.id], 'no Inferway submit before idle Horde answers');
});

test('461 exact pin unchanged under demotion', async () => {
  const tried = [];
  const out = await completeWithFailover(
    [inferway, alias, idle],
    [{ role: 'user', content: 'hi' }],
    async (m) => { tried.push(m.id); return { ...reply('pinned ok'), servedModel: m.id }; },
    new FailureTracker(),
    {
      routeHealth: slowHealth(), taskKind: 'balanced', maxRetryDelayMs: 0,
      pinFirst: inferway, pinStrict: true,
      queueRace: { maxConcurrent: 2, hedgeDelayFor: () => 45_000 },
    },
  );
  assert.equal(out.model.id, inferway.id);
  assert.deepEqual(tried, [inferway.id], 'pin is exact: no demote, no hedge submit');
});

test('461 learned hedge clamped 6-8s vs idle Horde, stub timing no t0 burn', async () => {
  // Existing learned hedge verified: default 8s, widening past it.
  const swarm = new SwarmHealth();
  assert.equal(swarm.learnedHedgeMs(inferway), 8_000);
  for (let i = 0; i < 6; i++) swarm.recordHedge(inferway, swarm.learnedHedgeMs(inferway), 'primary-answered');
  assert.ok(swarm.learnedHedgeMs(inferway) > 8_000, 'learned window widens (the stale-hedge risk)');
  assert.equal(hedgeDelayForLead(inferway, [inferway, idle], swarm.learnedHedgeMs(inferway)), 8_000);
  assert.equal(hedgeDelayForLead(inferway, [inferway, idle], 45_000), 8_000);
  assert.equal(hedgeDelayForLead(inferway, [inferway, idle], 1_500), 6_000, 'no t0 duplicate burn');
  assert.equal(hedgeDelayForLead(inferway, [inferway, busy], 45_000), 45_000, 'no idle hedge, learned unchanged');
  assert.equal(hedgeDelayForLead(idle, [idle, inferway], 45_000), 45_000, 'only Inferway lead clamps');

  // Stub timing: lead hangs with no first token; hedge launches only
  // after the clamped delay elapses (injected sleep records it).
  const sleeps = [];
  const starts = [];
  const out = await raceRoutes({
    routes: [inferway, idle], maxConcurrent: 2,
    hedgeDelayFor: (m) => hedgeDelayForLead(m, [inferway, idle], 45_000),
    limiter: new RaceLimiter(), budget: new RaceBudget(),
    sleep: async (ms) => { sleeps.push(ms); },
    submit: (model, { signal }) => {
      starts.push(model.id);
      if (model === idle) return Promise.resolve(reply('horde hedge answers'));
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
    },
  });
  assert.equal(out.model.id, idle.id);
  assert.deepEqual(starts, [inferway.id, idle.id]);
  assert.ok(sleeps.includes(8_000), `hedge waited clamped 8s, sleeps=${sleeps}`);

  // Failover wiring: learned 45s reaches the race as 8s, and a fast
  // lead answer means the hedge never submits at all.
  const events = [];
  const tried = [];
  const out2 = await completeWithFailover(
    [inferway, idle],
    [{ role: 'user', content: 'hi' }],
    async (m) => { tried.push(m.id); return reply('inferway fast'); },
    new FailureTracker(),
    {
      taskKind: 'balanced', maxRetryDelayMs: 0, onEvent: (e) => events.push(e),
      queueRace: { maxConcurrent: 2, hedgeDelayFor: () => 45_000, limiter: new RaceLimiter(), budget: new RaceBudget() },
    },
  );
  assert.equal(out2.model.id, inferway.id);
  assert.deepEqual(tried, [inferway.id], 'fast lead: hedge never burned');
  const wait = events.find((e) => e.type === 'race-hedge-wait');
  assert.equal(wait?.hedgeMs, 8_000, 'learned 45s clamped to 8s in the real walk');
});
