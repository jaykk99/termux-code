/**
 * Route-wait regression tests: race the best few working uncensored routes
 * together, fail over automatically from a silent pinned route, and cap the
 * wait budget per model call independent of the whole-task timeout.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { completeWithFailover, FailureTracker, routeTimeoutMsFor, VENICE_GUEST_ROUTE_TIMEOUT_MS } from '../lib/failover.mjs';
import { RaceLimiter, RaceBudget, raceRoutes, preflightRoutes } from '../lib/queue-race.mjs';
import { resolveTimeouts, TIMEOUT_DEFAULTS } from '../lib/timeouts.mjs';
import { outageFailureKind } from '../lib/outage.mjs';

const reply = (text, extra = {}) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text }, ...extra });
const msgs = [{ role: 'user', content: 'build the deliverable' }];
const horde = (id, extra = {}) => ({
  id, provider: 'horde', auth: 'horde', free: true, source: 'direct',
  label: `${id} uncensored`, eta: 0, queued: 0, jobs: 0, workers: 4, params: 31,
  ...extra,
});
const inferway = (id) => ({ id, provider: 'inferway', auth: 'none', free: true, source: 'direct', label: `${id} uncensored` });
const slow = (ms = 30) => new Promise((r) => setTimeout(r, ms));

test('fix 1: three uncensored routes race at the same time; first usable answer stops the rest', async () => {
  const routes = [
    horde('route-a'), horde('route-b'), inferway('route-c'), horde('route-d'),
  ];
  const started = [];
  const signals = new Map();
  const resolvers = new Map();
  const run = completeWithFailover(routes, msgs, (model, _msgs, extra) => {
    started.push(model.id);
    signals.set(model.id, extra.signal);
    return new Promise((resolve, reject) => {
      resolvers.set(model.id, () => resolve(reply(`${model.id} answer`, { servedModel: model.id })));
      extra.signal.addEventListener('abort', () => reject(new Error('cancelled: sibling won')), { once: true });
    });
  }, new FailureTracker(), {
    retryBaseMs: 0,
    queueRace: { maxConcurrent: 3, hedgeDelayMs: 0, limiter: new RaceLimiter(), budget: new RaceBudget() },
  });
  // Never leave the run pending if an assertion below fails.
  const safety = setTimeout(() => { for (const resolve of resolvers.values()) resolve(); }, 250);
  await slow(30);
  assert.equal(started.length, 3, 'three routes submitted together without a hedge delay');
  assert.equal(started.includes('route-d'), false, 'the fourth route stays out of the race');
  resolvers.get(started[2])();
  const out = await run;
  clearTimeout(safety);
  assert.equal(out.model.id, started[2]);
  assert.equal(out.reply.text, `${started[2]} answer`);
  assert.equal(signals.get(started[0]).aborted, true, 'first loser stopped');
  assert.equal(signals.get(started[1]).aborted, true, 'second loser stopped');
});

test('fix 1: healthy proven named Horde worker GLM-Steam-320B stays in the three-route race at warm queue eta', async () => {
  const GLM = 'GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3';
  const glm = horde(GLM, { eta: 150, queued: 2560 });
  // A warm proven worker is race-eligible despite the generic 120s race gate.
  const preflight = preflightRoutes([glm]);
  assert.deepEqual(preflight.eligible.map((m) => m.id), [GLM]);

  const routes = [
    inferway('qwen/qwen4-35b-a3b-uncensored'),
    horde('koboldcpp/Qwen4-35B-A3B-Uncensored', { eta: 5 }),
    horde('lmstudio/devstral-small-2-24b-instruct-2512', { eta: 10 }),
    glm,
  ];
  const started = [];
  const resolvers = [];
  const run = completeWithFailover(routes, msgs, (model, _msgs, extra) => {
    started.push(model.id);
    return new Promise((resolve, reject) => {
      resolvers.push(() => resolve(reply(`${model.id} answer`, { servedModel: model.id })));
      extra.signal.addEventListener('abort', () => reject(new Error('cancelled: sibling won')), { once: true });
    });
  }, new FailureTracker(), {
    retryBaseMs: 0,
    queueRace: { maxConcurrent: 3, hedgeDelayMs: 0, limiter: new RaceLimiter(), budget: new RaceBudget() },
  });
  const safety = setTimeout(() => { for (const resolve of resolvers) resolve(); }, 250);
  await slow(30);
  assert.equal(started.length, 3);
  assert.ok(started.includes(GLM), 'GLM-Steam-320B is raced with the other uncensored routes');
  resolvers[0]();
  await run;
  clearTimeout(safety);
});

test('fix 2: a silent pinned route moves to the next working uncensored route by itself', async () => {
  const pinned = inferway('qwen/qwen4-35b-a3b-uncensored');
  const fallback = horde('koboldcpp/Qwen4-35B-A3B-Uncensored');
  let pinSignal = null;
  const started = [];
  const out = await completeWithFailover([pinned, fallback], msgs, (model, _msgs, extra) => {
    started.push(model.id);
    if (model.id === fallback.id) return slow(20).then(() => reply('fallback answered', { servedModel: model.id }));
    pinSignal = extra.signal;
    return new Promise((_resolve, reject) => extra.signal.addEventListener('abort', () => reject(new Error('cancelled: sibling won')), { once: true }));
  }, new FailureTracker(), {
    pinFirst: pinned,
    pinStrict: true,
    pinSilentFallback: true,
    retryBaseMs: 0,
    queueRace: { maxConcurrent: 3, hedgeDelayMs: 0, limiter: new RaceLimiter(), budget: new RaceBudget() },
  });
  assert.equal(out.model.id, fallback.id);
  assert.equal(out.reply.text, 'fallback answered');
  assert.deepEqual(started, [pinned.id, fallback.id], 'pinned route and next route both run; silent pin is not left alone');
  assert.equal(pinSignal.aborted, true, 'silent pinned attempt stopped when fallback won');
});

test('fix 2: a parked silent pin does not stop the task at attempt 2 when a fallback is available', async () => {
  const pinned = inferway('qwen/qwen4-35b-a3b-uncensored');
  const fallback = horde('koboldcpp/Qwen4-35B-A3B-Uncensored');
  const tracker = new FailureTracker();
  tracker.parkModel(pinned.provider, pinned.id, 60_000);
  let pinCalls = 0;
  const out = await completeWithFailover([pinned, fallback], msgs, async (model) => {
    if (model.id === pinned.id) { pinCalls += 1; throw new Error('should not retry parked pin'); }
    return reply('fallback after parked pin', { servedModel: model.id });
  }, tracker, { pinFirst: pinned, pinStrict: true, pinSilentFallback: true, retryBaseMs: 0 });
  assert.equal(pinCalls, 0, 'parked pin is skipped, not retried');
  assert.equal(out.model.id, fallback.id);
  assert.equal(out.reply.text, 'fallback after parked pin');
});

test('fix 2: silent pin with all routes parked waits for reopening, not an early stop', async () => {
  const pinned = inferway('qwen/qwen4-35b-a3b-uncensored');
  const fallback = horde('koboldcpp/Qwen4-35B-A3B-Uncensored');
  const tracker = new FailureTracker();
  tracker.parkModel(pinned.provider, pinned.id, 60_000);
  tracker.parkModel(fallback.provider, fallback.id, 60_000);
  let calls = 0;
  let err;
  await assert.rejects(
    completeWithFailover([pinned, fallback], msgs, async () => { calls += 1; return reply('never'); }, tracker, {
      pinFirst: pinned, pinStrict: true, pinSilentFallback: true, retryBaseMs: 0,
    }),
    (e) => { err = e; return true; },
  );
  assert.equal(calls, 0);
  assert.equal(err.pinnedUnavailable, undefined, 'pinSilentFallback does not report a dead-end pinned failure');
  assert.ok(Number(err.retryWaitMs) > 0, 'carries a wait so outage survival retries instead of stopping');
  assert.notEqual(outageFailureKind(err), null, 'classified as waitable outage, not an early stop');
});

test('fix 3: per-call wait budget is capped independently of a long whole-task timeout', () => {
  assert.equal(TIMEOUT_DEFAULTS.callWaitMs, 55_000);
  const policy = resolveTimeouts({}, {}, 1860);
  assert.equal(policy.firstTokenMs, 1_860_000, 'whole-task --timeout still sets the long deadline');
  assert.equal(policy.callWaitMs, 55_000, 'one model call waits 45-60s, not the whole task');
  const glm = horde('GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3');
  assert.equal(routeTimeoutMsFor({ routeTimeoutMs: 1_860_000, timeouts: policy }, 0, glm), 55_000);
  assert.equal(routeTimeoutMsFor({ routeTimeoutMs: 1_860_000, timeouts: policy }, 0, inferway('qwen/qwen4-35b-a3b-uncensored')), 55_000);
  const short = resolveTimeouts({ TERMUX_CODE_CALL_WAIT_MS: '90000' }, {}, 1860);
  assert.equal(short.callWaitMs, 90_000);
  assert.equal(routeTimeoutMsFor({ routeTimeoutMs: 1_860_000, timeouts: short }, 0, glm), 90_000);
  assert.equal(resolveTimeouts({}, {}, 45).callWaitMs, 45_000, 'never above the request first-token wait');
  const guest = { id: 'deepseek-v4-1-flash-uncensored', provider: 'venice-guest', auth: 'venice-guest' };
  assert.equal(routeTimeoutMsFor({ routeTimeoutMs: 1_860_000, timeouts: policy }, 0, guest),
    Math.max(1_860_000, VENICE_GUEST_ROUTE_TIMEOUT_MS), 'venice-guest keeps its whole-session exemption');
});

test('fix 3: race timeout uses the per-call cap, not the long task timeout', async () => {
  const pin = inferway('qwen/qwen4-35b-a3b-uncensored');
  const policy = { ...resolveTimeouts({}, {}, 1860), callWaitMs: 40 };
  const started = Date.now();
  await assert.rejects(
    raceRoutes({
      routes: [pin, horde('a')],
      maxConcurrent: 2,
      hedgeDelayMs: 0,
      timeoutMs: routeTimeoutMsFor({ routeTimeoutMs: 1_860_000, timeouts: policy }, 0, pin),
      limiter: new RaceLimiter(),
      budget: new RaceBudget(),
      submit: (_m, extra) => new Promise((_resolve, reject) => extra.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })),
    }),
    /no route returned a valid reply/,
  );
  assert.ok(Date.now() - started < 1000, 'stubbed route does not wait the 1860s task timeout');
});
