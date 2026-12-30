/**
 * Provider swarm pool: live per-route health/scoring, learned hedge window,
 * race with clean cancel, fan-out, shared compact prompt, swarm error
 * repair, route-aware busy waiting, and provider wait timing apart from
 * app time. Deterministic tests only; real routes are checked separately.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  SwarmHealth, SharedPromptCache, ProviderTiming,
  fanOutTasks, repairWithSwarm, withRepairContext,
} from '../lib/provider-swarm.mjs';
import { raceRoutes, RaceLimiter, RaceBudget } from '../lib/queue-race.mjs';
import { completeWithFailover, FailureTracker } from '../lib/failover.mjs';

const M = (id, provider = 'horde', extra = {}) => ({
  id, provider, auth: provider === 'horde' ? 'horde' : 'none', label: `${id} uncensored`,
  free: true, source: 'direct', ...extra,
});
const reply = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freshLimiter = () => new RaceLimiter();
const freshBudget = () => new RaceBudget({ maxRaces: 5 });

describe('live provider health and scoring', () => {
  it('tracks usable now, success rate, first token, full answer and processing', () => {
    let now = 1_000;
    const h = new SwarmHealth({ now: () => now });
    const a = M('a');
    assert.equal(h.isUsable(a), true);
    assert.equal(h.score(a), 0.5, 'cold route is neutral');
    h.recordSuccess(a, { ttftMs: 4_000, totalMs: 12_000 });
    h.recordSuccess(a, { ttftMs: 6_000, totalMs: 20_000 });
    const snap = h.snapshot(a);
    assert.equal(snap.usable, true);
    assert.equal(snap.successRate, 1);
    assert.ok(snap.ttftMs >= 4_000 && snap.ttftMs <= 6_000);
    assert.ok(snap.fullAnswerMs >= 12_000 && snap.fullAnswerMs <= 20_000);
    h.noteProcessing(a, true);
    assert.equal(h.snapshot(a).processing, true);
    assert.equal(h.isUsable(a), true, 'processing is busy, not broken');
    h.recordFailure(a, { status: 429, error: 'too many requests', fastMs: 200 });
    assert.equal(h.isUsable(a), false, 'rate-limited route is not usable now');
    assert.equal(h.snapshot(a).reason, 'rate-limited');
    now += 1_000_000;
    assert.equal(h.isUsable(a), true, 'park expiry makes it eligible again');
  });

  it('picks routes from live state, not fixed order; a fast failure is not first next step', () => {
    let now = 1_000;
    const h = new SwarmHealth({ now: () => now });
    const slow = M('a');
    const good = M('b');
    h.recordSuccess(slow, { totalMs: 90_000 });
    h.recordFailure(slow, { error: 'connection refused', fastMs: 120 });
    h.recordSuccess(good, { totalMs: 10_000 });
    const ordered = h.order([slow, good]);
    assert.equal(ordered[0].id, 'b', 'live healthy route leads');
    h.recordSuccess(good, { totalMs: 10_000 });
    h.recordFailure(good, { error: 'HTTP 402 quota', status: 402, fastMs: 80 });
    const ordered2 = h.order([slow, good], { now: now + 1 });
    // good is unusable (402), slow is usable even with one fast fail.
    assert.equal(ordered2[0].id, 'a');
    assert.equal(h.isUsable(good), false);
    h.recordSuccess(good, { totalMs: 9_000, at: now + 1 });
    assert.equal(h.isUsable(good), true);
    assert.equal(h.order([slow, good], { now: now + 1 })[0].id, 'b');
  });

  it('learned hedge window adapts to observed outcomes and is bounded', () => {
    const h = new SwarmHealth({ defaultHedgeMs: 8_000, minHedgeMs: 1_000, maxHedgeMs: 20_000 });
    const m = M('a');
    assert.equal(h.learnedHedgeMs(m), 8_000);
    h.recordHedge(m, 8_000, 'primary-answered');
    assert.ok(h.learnedHedgeMs(m) > 8_000, 'primary answered widens the window');
    h.recordHedge(m, 20_000, 'hedge-won');
    assert.ok(h.learnedHedgeMs(m) <= 20_000);
  });
});

describe('race and hedge inside provider limits', () => {
  it('hedges when the lead has no first token in its window, keeps the busy lead alive, cancels clean after a win', async () => {
    let t = 0;
    const submitted = [];
    const cancelled = [];
    const events = [];
    const aborted = [];
    const health = new SwarmHealth({ now: () => t });
    let sawProcessing = false;
    const a = M('lead');
    const b = M('backup');
    const out = await raceRoutes({
      routes: [a, b],
      maxConcurrent: 2,
      hedgeDelayFor: () => 40,
      hedgeHealth: health,
      limiter: freshLimiter(), budget: freshBudget(), now: () => t,
      onEvent: (e) => {
        events.push(e);
        if (e.type === 'race-hedge') sawProcessing = health.snapshot(a).processing === true;
      },
      cancel: async (model, jobId) => { cancelled.push([model.id, jobId]); return { cancelled: true }; },
      submit: async (model, extra) => {
        submitted.push(model.id);
        extra.onJobId(`job-${model.id}`);
        if (model.id === 'lead') {
          // Reports processing (busy) with no first token. Must not be
          // cancelled before another route wins.
          extra.onStatus({ status: 'processing', processing: true });
          return new Promise((_, reject) => {
            extra.signal.addEventListener('abort', () => { aborted.push(model.id); reject(new Error('aborted')); }, { once: true });
          });
        }
        await sleep(25);
        return reply('backup answer');
      },
    });
    assert.equal(out.model.id, 'backup');
    assert.equal(out.reply.text, 'backup answer');
    assert.deepEqual(submitted, ['lead', 'backup'], 'second route started while first was still busy');
    assert.ok(events.some((e) => e.type === 'race-hedge'), 'hedge event emitted');
    assert.deepEqual(cancelled, [['lead', 'job-lead']], 'loser cancelled server-side after win');
    assert.deepEqual(aborted, ['lead'], 'loser aborted locally after win');
    assert.equal(sawProcessing, true, 'lead was recorded as processing (busy) when the hedge launched');
  });

  it('does not start a hedge when the lead produces a first token inside its window', async () => {
    let t = 0;
    const submitted = [];
    const out = await raceRoutes({
      routes: [M('lead'), M('backup')],
      maxConcurrent: 2,
      hedgeDelayFor: () => 200,
      limiter: freshLimiter(), budget: freshBudget(), now: () => t,
      submit: async (model, extra) => {
        submitted.push(model.id);
        if (model.id === 'lead') {
          extra.onProgress('token');
          await sleep(30);
          return reply('lead answer');
        }
        return reply('backup answer');
      },
    });
    assert.equal(out.model.id, 'lead');
    assert.deepEqual(submitted, ['lead'], 'fast first token saves the second provider quota');
  });

  it('first verified good answer wins; invalid reply is a loser, not a stop', async () => {
    let t = 0;
    const out = await raceRoutes({
      routes: [M('bad'), M('good')],
      maxConcurrent: 2, hedgeDelayMs: 0,
      limiter: freshLimiter(), budget: freshBudget(), now: () => t,
      validate: (r) => /good answer/.test(String(r?.text ?? '')),
      submit: async (model) => {
        if (model.id === 'bad') return reply('garbage');
        return reply('good answer');
      },
    });
    assert.equal(out.model.id, 'good');
    assert.ok(out.attempts.some((a) => a.modelId === 'bad' && a.ok === false));
  });
});

describe('shared compact prompt, fan-out and error repair', () => {
  it('builds one shared compact prompt once and reuses it for all racers', () => {
    const cache = new SharedPromptCache({ maxChars: 250 });
    const msgs = [
      { role: 'system', content: 'S'.repeat(100) },
      { role: 'user', content: 'X'.repeat(500) },
      { role: 'user', content: 'latest request' },
    ];
    let builds = 0;
    const first = cache.prepare(msgs, (list) => { builds += 1; return list.map((m) => ({ ...m })); });
    const second = cache.prepare(msgs, (list) => { builds += 1; return list.map((m) => ({ ...m })); });
    assert.equal(builds, 1, 'prompt built once');
    assert.equal(cache.hits, 1);
    assert.equal(first, second, 'same array shared');
    assert.ok(first[0].content.length === 100, 'system prompt kept');
    assert.equal(first[first.length - 1].content, 'latest request', 'latest user turn kept');
    const total = first.reduce((n, m) => n + String(m.content).length, 0);
    assert.ok(total <= 250 + 100, `compact prompt stayed bounded (${total})`);
  });

  it('fans independent parts to different routes at once and merges in order', async () => {
    const routes = [M('r1'), M('r2'), M('r3')];
    let active = 0;
    let peak = 0;
    const out = await fanOutTasks([
      { part: 1 }, { part: 2 }, { part: 3 },
    ], {
      routes, maxConcurrent: 3,
      submit: async (model, part) => {
        active += 1; peak = Math.max(peak, active);
        await sleep(20);
        active -= 1;
        return reply(`${model.id}:part${part.part}`);
      },
      validate: (r) => /part\d/.test(String(r?.text ?? '')),
      merge: (results) => results.map((r) => r.reply?.text ?? null),
    });
    assert.equal(out.ok, true);
    assert.equal(peak, 3, 'parts ran at the same time');
    assert.deepEqual(out.merged, ['r1:part1', 'r2:part2', 'r3:part3']);
    assert.ok(out.attempts.every((a) => a.ok));
    assert.ok(new Set(out.attempts.map((a) => a.route)).size === 3, 'different routes used');
  });

  it('fan-out reports a failed part honestly', async () => {
    const out = await fanOutTasks([{ part: 1 }, { part: 2 }], {
      routes: [M('r1'), M('r2')],
      submit: async (model, part) => {
        if (part.part === 2) throw new Error('provider failed');
        return reply('ok');
      },
    });
    assert.equal(out.ok, false);
    assert.equal(out.failed.length, 1);
    assert.match(out.failed[0].error, /provider failed/);
    assert.deepEqual(out.merged, [out.results[0].reply]);
  });

  it('error repair retries a different healthy route with the error text, bounded', async () => {
    const seen = [];
    const health = new SwarmHealth();
    const bad = M('bad');
    const good = M('good');
    health.recordFailure(bad, { error: 'boom', fastMs: 100 });
    health.recordFailure(bad, { error: 'boom', fastMs: 100 });
    health.recordSuccess(good, { totalMs: 1_000 });
    const out = await repairWithSwarm({
      routes: [bad, good],
      messages: [{ role: 'user', content: 'do the step' }],
      error: new Error('previous route returned HTTP 503'),
      health,
      submit: async (model, msgs) => {
        seen.push([model.id, msgs.at(-1).content]);
        return reply('fixed');
      },
      validate: (r) => r?.text === 'fixed',
      maxRepairs: 2,
    });
    assert.equal(out.ok, true);
    assert.equal(out.model.id, 'good');
    assert.equal(seen.length, 1);
    assert.match(seen[0][1], /swarm repair/);
    assert.match(seen[0][1], /HTTP 503/);
    const bounded = await repairWithSwarm({
      routes: [M('x'), M('y'), M('z')],
      messages: [], error: new Error('nope'), maxRepairs: 1,
      submit: async () => { throw new Error('still failing'); },
    });
    assert.equal(bounded.ok, false);
    assert.equal(bounded.attempts.length, 1, 'bounded repair budget');
    assert.match(withRepairContext([], new Error('real error'))[0].content, /real error/);
  });
});

describe('failover uses live swarm state, repair context and route-aware waiting', () => {
  it('orders by live health, attaches the error on the next route, and records outcomes', async () => {
    const health = new SwarmHealth();
    const bad = M('bad');
    const fast = M('fast');
    health.recordSuccess(fast, { totalMs: 500 });
    health.recordFailure(bad, { error: 'fast failure', fastMs: 50 });
    assert.equal(health.order([bad, fast])[0].id, 'fast', 'a route that failed fast is not picked first');

    const primary = M('primary');
    const secondary = M('secondary');
    health.recordSuccess(primary, { totalMs: 400 });
    health.recordSuccess(secondary, { totalMs: 500 });
    const order = [];
    let repairText = '';
    const out = await completeWithFailover([primary, secondary], [{ role: 'user', content: 'step' }], async (model, msgs) => {
      order.push(model.id);
      if (model.id === 'primary') throw new Error('HTTP 503 temporary failure');
      repairText = msgs.at(-1).content;
      return reply('repaired');
    }, new FailureTracker(), { swarmHealth: health, maxRetryDelayMs: 0, maxSwarmRepairs: 2 });
    assert.equal(out.reply.text, 'repaired');
    assert.equal(order[0], 'primary', 'live health seats the stronger route first');
    assert.equal(order.at(-1), 'secondary', 'failed step moves to a different healthy route');
    assert.equal(order.filter((id) => id === 'secondary').length, 1);
    assert.match(repairText, /swarm repair/);
    assert.match(repairText, /HTTP 503/);
    assert.equal(health.recentSuccessRate(secondary), 1);
    assert.notEqual(health.order([primary, secondary])[0].id, 'primary', 'a route that just failed fast is demoted next step');
  });

  it('a busy route reporting processing gets repeated extensions and finishes without a false stall', async () => {
    const busy = M('busy');
    const backup = M('backup');
    const events = [];
    let calls = 0;
    const out = await completeWithFailover([busy, backup], [], async (model, _msgs, extra) => {
      calls += 1;
      if (model.id === 'busy') {
        const poll = setInterval(() => extra?.onProviderStatus?.({ status: 'processing', processing: true }), 12);
        await sleep(140);
        clearInterval(poll);
        return reply('busy finished');
      }
      return reply('backup');
    }, new FailureTracker(), {
      routeTimeoutMs: 5_000, stallMs: 35, generationMs: 60, maxProcessingExtensions: 3,
      maxRetryDelayMs: 0, onEvent: (e) => events.push(e),
    });
    assert.equal(out.model.id, 'busy', 'busy provider was not cancelled and resubmitted');
    assert.equal(out.reply.text, 'busy finished');
    assert.equal(calls, 1);
    assert.ok(!events.some((e) => e.type === 'route-stalled'), 'no false stall switch');
  });
});

describe('provider wait is counted apart from app time', () => {
  it('separates provider wait, app time, route calls, wasted calls, first action, interruptions', () => {
    let now = 0;
    const t = new ProviderTiming({ now: () => now });
    t.start();
    now = 20_000;
    t.noteFirstAction();
    t.beginProviderWait();
    now = 40_000;
    t.endProviderWait();
    t.noteRouteCall({ ok: true });
    t.noteRouteCall({ ok: false });
    t.noteRouteCall({ ok: false, cancelled: true });
    t.noteRouteCall({ skipped: true });
    t.noteInterruption();
    now = 40_500;
    const s = t.summary();
    assert.equal(s.firstActionMs, 20_000);
    assert.equal(s.providerWaitMs, 20_000);
    assert.equal(s.appMs, 20_500);
    assert.equal(s.elapsedMs, 40_500);
    assert.equal(s.routeCalls, 3);
    assert.equal(s.wastedCalls, 2);
    assert.equal(s.cancelledCalls, 1);
    assert.equal(s.interruptions, 1);
    assert.match(t.line(), /provider wait 20\.0s · app 20\.5s · elapsed 40\.5s/);
  });
});
