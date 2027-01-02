/**
 * All-routes consistency (2026-12-21): every model and route shares the same
 * chain order (better models first), per-model failover, long-queue skip,
 * retry and plain status reporting.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FailureTracker, buildFailoverPlan, completeWithFailover, FailoverError, VENICE_GUEST_PARK_MS } from '../lib/failover.mjs';
import { directModels, filterKiloFreeModels, HORDE_MAX_QUEUED, hordeQueueSkipReason } from '../lib/models.mjs';
import { modelTier, orderRoutes } from '../lib/task-routing.mjs';
import { autoContinueDecision, GENUINE_BLOCKERS } from '../lib/not-done.mjs';

const M = (id, provider, auth, extra = {}) => ({ id, provider, auth, label: id, ...extra });

describe('better models first everywhere', () => {
  it('ranks the three supported venice-guest models GLM 4.7, Venice Unrestricted 1.2, and DeepSeek', () => {
    const guest = directModels({}).filter((m) => m.provider === 'venice-guest');
    assert.equal(guest.length, 3);
    assert.equal(modelTier(M('deepseek-v4-1-flash-uncensored', 'venice-guest', 'venice-guest', { free: true })), 3);
    assert.equal(modelTier(M('olafangensan-glm-4.7-flash-heretic', 'venice-guest', 'venice-guest', { free: true })), 3);
    assert.equal(modelTier(M('venice-uncensored-1-2', 'venice-guest', 'venice-guest', { free: true })), 1);
    const plan = buildFailoverPlan(guest, null, { includeVeniceGuest: true }).filter((m) => m.provider === 'venice-guest');
    assert.deepEqual(buildFailoverPlan(guest, null), [], 'venice-guest is pin-only, never automatic');
    assert.deepEqual(plan.map((m) => m.id), [
      'olafangensan-glm-4.7-flash-heretic',
      'deepseek-v4-1-flash-uncensored',
      'venice-uncensored-1-2',
    ]);
  });

  it('Kilo live list admits only the owner-brief free ids and drops old/paid/uncensored-named rows', () => {
    const rows = [
      ...Array.from({ length: 14 }, (_, i) => ({ id: `lab/stheno-${i}:free`, name: `Stheno ${i}` })),
      { id: 'lab/dolphin-3:free', name: 'Dolphin 3' },
      { id: 'deepseek/deepseek-v4.1:free', name: 'Paid DeepSeek' },
      { id: 'zhipu/glm-5.3:free', name: 'Paid GLM' },
      { id: 'kilo-auto/free', name: 'Auto' },
      { id: 'nvidia/nemotron-3.5-lightning:free', name: 'Nemotron 3.5 Lightning' },
      { id: 'nvidia/nemotron-3-ultra-550b-a55b:free', name: 'Nemotron 3 Ultra' },
      { id: 'particle-ai/particle-1:free', name: 'Particle 1' },
      { id: 'recursive/flint-v1.1:free', name: 'Flint v1.1' },
    ];
    const out = filterKiloFreeModels(rows);
    assert.deepEqual(out.map((m) => m.id).sort(), [
      'kilo-auto/free',
      'nvidia/nemotron-3-ultra-550b-a55b:free',
      'nvidia/nemotron-3.5-lightning:free',
      'particle-ai/particle-1:free',
      'recursive/flint-v1.1:free',
    ]);
    assert.ok(!out.some((m) => /dolphin|stheno|deepseek|glm/i.test(m.id)));
  });

  it('the shared heavy order keeps flagships first and venice-guest last across routes', () => {
    const guest = directModels({}).filter((m) => m.provider === 'venice-guest');
    const pool = buildFailoverPlan([
      M('Judas-Uncensored-3.2-1B', 'horde', 'horde', { free: true }),
      ...guest,
      M('0bserverx/Qwen3.8-27B-Heretic:free', 'hf', 'hf', { free: true, tools: true }),
    ], null, { includeVeniceGuest: true });
    const ordered = orderRoutes(pool, 'heavy');
    assert.equal(ordered.at(-1).provider, 'venice-guest');
    const guestOrder = ordered.filter((m) => m.provider === 'venice-guest').map((m) => m.id);
    assert.deepEqual(guestOrder, [
      'olafangensan-glm-4.7-flash-heretic',
      'deepseek-v4-1-flash-uncensored',
      'venice-uncensored-1-2',
    ]);
    assert.equal(ordered[0].id, '0bserverx/Qwen3.8-27B-Heretic:free');
  });
});

describe('shared long-queue skip and status', () => {
  it('explains a long Horde queue in one plain line', () => {
    const longQueue = M('model-a', 'horde', 'horde', { free: true, queued: HORDE_MAX_QUEUED + 1 });
    assert.match(hordeQueueSkipReason(longQueue), /queue too long/i);
    const eta = M('model-b', 'horde', 'horde', { free: true, queued: 5, eta: 2000 });
    assert.match(hordeQueueSkipReason(eta), /queue too long|eta/i);
    assert.equal(hordeQueueSkipReason(M('model-c', 'horde', 'horde', { free: true, queued: 2, eta: 10 })), null);
  });
});

describe('venice-guest per-model failover', () => {
  const guestModels = directModels({}).filter((m) => m.provider === 'venice-guest');

  it('a failed pinned guest model does not burn sibling guest models', async () => {
    const tracker = new FailureTracker();
    const tried = [];
    await assert.rejects(completeWithFailover(guestModels, [], async (m) => {
      tried.push(m.id);
      throw new Error('request timed out');
    }, tracker, { pinFirst: guestModels[0], pinStrict: true }), FailoverError);
    assert.deepEqual(tried, ['olafangensan-glm-4.7-flash-heretic'], 'pinned guest: exactly one cap spend, no sibling burn');
    assert.ok(tracker.modelParked?.('venice-guest', 'olafangensan-glm-4.7-flash-heretic'), 'failed guest model parked');
    assert.equal(tracker.isQuotaBlocked?.('venice-guest'), true, 'failed pinned guest parks the shared route');
  });

  it('a capped guest model parks the route, no sibling/fresh retry (audit473)', async () => {
    const tracker = new FailureTracker();
    const tried = [];
    const err = new Error('venice-guest daily cap reached');
    err.capped = true;
    await assert.rejects(completeWithFailover(guestModels, [], async (m) => { tried.push(m.id); throw err; }, tracker, { pinFirst: guestModels[0], pinStrict: true }), FailoverError);
    assert.deepEqual(tried, ['olafangensan-glm-4.7-flash-heretic'], 'one capped attempt, no rotation');
    assert.equal(tracker.isQuotaBlocked('venice-guest'), true, 'cap parks the guest provider 15 min');
  });

  it('when a pinned guest model fails, the whole guest route is parked so outage walks skip it', async () => {
    const tracker = new FailureTracker();
    let calls = 0;
    await assert.rejects(completeWithFailover(guestModels, [], async () => { calls += 1; throw new Error('unusable reply'); }, tracker, { pinFirst: guestModels[0], pinStrict: true }), FailoverError);
    assert.equal(calls, 1, 'one pinned guest attempt, siblings never burn the shared cap');
    assert.ok(tracker.quotaRemainingMs('venice-guest') > VENICE_GUEST_PARK_MS - 5_000);
    await assert.rejects(completeWithFailover(guestModels, [], async () => { calls += 1; throw new Error('unusable reply'); }, tracker, { pinFirst: guestModels[0], pinStrict: true }), FailoverError);
    assert.equal(calls, 1, 'parked guest route is not re-asked');
  });
});

describe('auto-continue never asks the owner to say continue', () => {
  it('finish_check_failed after one repair, unverified verified_answer, provider hiccup and budget all continue', () => {
    for (const metrics of [
      { stopReason: 'finish_check_failed', verification: 'failed', unverified: { check: 'deterministic finish check', reason: 'finish check failed', nextStep: 'fix the issue' } },
      { stopReason: 'verified_answer', verification: 'not_run', unverified: { check: 'project check', reason: 'no check passed', nextStep: 'run the check' } },
      { stopReason: 'provider_error', providerHiccup: true, unverified: { check: 'project check', reason: 'provider hiccup', nextStep: 'resume' } },
      { stopReason: 'budget', unverified: { check: 'build verification', reason: 'budget slice ended', nextStep: 'resume' } },
      { stopReason: 'local_check_stale', verification: 'stale', unverified: { check: 'npm test', reason: 'check pending', nextStep: 'rerun' } },
    ]) {
      const d = autoContinueDecision(metrics, { continuations: 0 });
      assert.equal(d.action, 'continue', `${metrics.stopReason}: ${d.reason}`);
    }
    assert.equal(GENUINE_BLOCKERS.finish_check_failed, undefined);
    assert.equal(GENUINE_BLOCKERS.budget, undefined);
  });

  it('owner-only input and explicit cancel remain genuine blockers; provider failures continue', () => {
    for (const stopReason of ['awaiting_design_input', 'awaiting_brand_brief', 'cancelled']) {
      const d = autoContinueDecision({ stopReason, unverified: { check: 'x', reason: 'y', nextStep: 'z' } }, {});
      assert.equal(d.action, 'stop', stopReason);
      assert.match(d.reason, /genuine blocker/, stopReason);
    }
    for (const stopReason of ['provider_error', 'provider_wait_limit', 'task_blocked', 'verification_failed']) {
      const m = { stopReason, remainingDeliverables: ['part two'], unverified: { check: 'x', reason: 'y', nextStep: 'z' } };
      const d = autoContinueDecision(m, {});
      assert.equal(d.action, 'continue', stopReason);
      assert.equal(d.escalate, true, stopReason);
    }
  });
});
