/**
 * Tests for lib/queue-race.mjs — queue preflight, bounded
 * speculative race, sticky fast route, identical-prompt cache,
 * queue-vs-generation timing. Stubbed submit/clock/fetch only:
 * no live Horde, no venice-guest spend, ever.
 * Run: node --test tests/queue-race.test.mjs
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  preflightRoutes, preflightSkipReason, raceRoutes, RaceLimiter, RaceBudget,
  StickyRoutes, PromptResultCache, promptCacheKey, TimingLedger,
  cancelHordeJob, RACE_MAX_CONCURRENT,
} from '../lib/queue-race.mjs';
import { completeWithFailover, FailureTracker } from '../lib/failover.mjs';
import { RouteHealth } from '../lib/first-attempt.mjs';

const horde = (id, extra = {}) => ({
  id, provider: 'horde', auth: 'horde', free: true, source: 'direct',
  label: `${id} uncensored`, eta: 0, queued: 0, jobs: 0, workers: 4, params: 31,
  ...extra,
});
const guest = { id: 'venice-guest', provider: 'venice-guest', auth: 'venice-guest', label: 'Venice guest uncensored' };
const fallback = { id: 'kilo-uncensored', provider: 'kilo', auth: 'none', label: 'Kilo uncensored' };
const reply = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
const freshLimiter = () => new RaceLimiter();
const freshBudget = () => new RaceBudget();

describe('queue preflight', () => {
  it('skips busy routes before submit, cheapest healthy first', () => {
    const busy = horde('busy-heretic-31B', { eta: 240, queued: 26000, workers: 2 });
    const slow = horde('warm-heretic-31B', { eta: 1900, queued: 40, workers: 2 });
    const idle = horde('idle-heretic-35B', { eta: 5 });
    const idle2 = horde('idle2-heretic-31B', { eta: 20 });
    const { eligible, skipped } = preflightRoutes([busy, slow, idle2, idle]);
    assert.deepEqual(eligible.map((m) => m.id), ['idle-heretic-35B', 'idle2-heretic-31B']);
    assert.equal(skipped.length, 2);
    assert.match(skipped[0].reason, /queue too long: 26000 queued jobs \(limit 25000\)/);
    assert.match(skipped[1].reason, /queue too long: eta 1900s/);
  });

  it('race gate skips eta over 120 when a fast route exists; all-busy races best two', () => {
    const moving = horde('moving-heretic-35B', { eta: 150, queued: 5000, workers: 4 });
    const queuedOnly = horde('queued-only-heretic-35B', { eta: 0, queued: 25001, workers: 4 });
    const slowEta = horde('slow-eta-heretic-35B', { eta: 1801, queued: 2, workers: 4 });
    const good = horde('good-heretic-35B', { eta: 10, queued: 12, workers: 4 });
    const { eligible, skipped } = preflightRoutes([queuedOnly, slowEta, good, moving]);
    assert.deepEqual(eligible.map((m) => m.id), ['good-heretic-35B']);
    assert.equal(skipped.length, 3);
    const allBusy = preflightRoutes([slowEta, moving]);
    assert.deepEqual(allBusy.eligible.map((m) => m.id), ['moving-heretic-35B']);
  });

  it('skips parked/cooling/backoff/no-worker routes; unknown eta is not busy', () => {
    const tracker = new FailureTracker();
    tracker.parkModel('horde', 'parked-heretic-31B');
    tracker.recordQueueTimeout('horde', 'backoff-heretic-31B');
    const { eligible, skipped } = preflightRoutes([
      horde('parked-heretic-31B'),
      horde('backoff-heretic-31B'),
      horde('gone-heretic-31B', { workers: 0 }),
      horde('unknown-heretic-31B', { eta: null, workers: null }),
      guest,
    ], { tracker });
    assert.deepEqual(eligible.map((m) => m.id), ['unknown-heretic-31B']);
    assert.equal(skipped.length, 4);
    assert.match(preflightSkipReason(guest), /never raced/);
  });

  it('all busy: eligible is empty, preflight never promotes a deep-queue rung', () => {
    const { eligible, skipped } = preflightRoutes([
      horde('a-heretic-31B', { eta: 2000 }),
      horde('b-heretic-31B', { eta: 1900 }),
    ]);
    assert.deepEqual(eligible, []);
    assert.equal(skipped.length, 2);
    assert.ok(skipped.every((s) => /queue too long/.test(s.reason)));
  });
});

describe('bounded speculative race', () => {
  it('first valid wins; loser aborted and cancelled server-side by job id', async () => {
    const slow = horde('slow-heretic-31B');
    const fast = horde('fast-heretic-35B');
    const cancels = [];
    let slowSignal = null;
    const out = await raceRoutes({
      routes: [slow, fast], limiter: freshLimiter(), budget: freshBudget(),
      cancel: async (model, jobId) => { cancels.push([model.id, jobId]); return { cancelled: true }; },
      submit: (model, { signal, onJobId }) => {
        onJobId(`job-${model.id}`);
        if (model === fast) return Promise.resolve(reply('fast answer'));
        slowSignal = signal;
        return new Promise((_, reject) => {
          signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        });
      },
    });
    assert.equal(out.model, fast);
    assert.equal(out.reply.text, 'fast answer');
    assert.equal(out.raced, true);
    assert.deepEqual(cancels, [['slow-heretic-31B', 'job-slow-heretic-31B']]);
    assert.equal(slowSignal.aborted, true);
  });

  it('invalid reply is a loser, not a stop: valid sibling wins', async () => {
    const a = horde('a-heretic-31B');
    const b = horde('b-heretic-31B');
    const out = await raceRoutes({
      routes: [a, b], limiter: freshLimiter(), budget: freshBudget(),
      validate: (r) => r.text === 'good',
      submit: async (model) => reply(model === a ? '' : 'good'),
    });
    assert.equal(out.model, b);
    assert.equal(out.attempts.find((x) => x.modelId === a.id).ok, false);
  });

  it('hard cap: maxConcurrent 9 still submits at most 3', async () => {
    const routes = Array.from({ length: 6 }, (_, i) => horde(`r${i}-heretic-31B`));
    let submits = 0;
    const out = await raceRoutes({
      routes, maxConcurrent: 9, limiter: freshLimiter(), budget: freshBudget(),
      submit: (model, { signal }) => {
        submits += 1;
        if (model.id === 'r2-heretic-31B') return Promise.resolve(reply('third'));
        return new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('x')), { once: true }));
      },
    });
    assert.equal(RACE_MAX_CONCURRENT, 3);
    assert.equal(submits, 3);
    assert.equal(out.model.id, 'r2-heretic-31B');
  });

  it('hedge: fast lead route answers before any duplicate is submitted', async () => {
    let submits = 0;
    const out = await raceRoutes({
      routes: [horde('a-heretic-31B'), horde('b-heretic-31B')],
      hedgeDelayMs: 60_000, limiter: freshLimiter(), budget: freshBudget(),
      sleep: () => new Promise(() => {}), // hedge timer never fires in the test
      submit: async () => { submits += 1; return reply('lead wins'); },
    });
    assert.equal(submits, 1);
    assert.equal(out.reply.text, 'lead wins');
  });

  it('extends a busy racer that keeps reporting processing instead of timing it out', async () => {
    let reports = 0;
    const out = await raceRoutes({
      routes: [horde('busy-heretic-31B')], timeoutMs: 40, maxProcessingExtensions: 3,
      limiter: freshLimiter(), budget: freshBudget(),
      submit: (model, { onStatus }) => new Promise((resolve) => {
        const status = setInterval(() => {
          reports += 1;
          onStatus({ status: 'processing', processing: true });
        }, 10);
        setTimeout(() => { clearInterval(status); resolve(reply('finished while busy')); }, 115);
      }),
    });
    assert.equal(out.reply.text, 'finished while busy');
    assert.equal(out.attempts[0].ok, true);
    assert.ok(reports >= 3, 'provider kept reporting processing across extensions');
  });

  it('processing extensions stay bounded, then timeout preserves the job for resume', async () => {
    const cancels = [];
    const started = Date.now();
    await assert.rejects(
      raceRoutes({
        routes: [horde('busy-hung-heretic-31B')], timeoutMs: 30, maxProcessingExtensions: 1,
        limiter: freshLimiter(), budget: freshBudget(),
        cancel: async (model, jobId) => { cancels.push(jobId); },
        submit: (model, { onJobId, onStatus, signal }) => {
          onJobId('job-busy-hung');
          onStatus({ status: 'processing', processing: true });
          const status = setInterval(() => onStatus({ status: 'processing', processing: true }), 10);
          signal.addEventListener('abort', () => clearInterval(status), { once: true });
          return new Promise(() => {});
        },
      }),
      (err) => { assert.deepEqual(err.preservedJobs.map((j) => j.jobId), ['job-busy-hung']); return true; },
    );
    assert.deepEqual(cancels, [], 'no winner: job preserved, not deleted');
    assert.ok(Date.now() - started >= 55, 'got one bounded extension before timing out');
  });

  it('per-racer timeout settles a hung submit and preserves its job', async () => {
    const cancels = [];
    await assert.rejects(
      raceRoutes({
        routes: [horde('hung-heretic-31B')], timeoutMs: 20,
        limiter: freshLimiter(), budget: freshBudget(),
        cancel: async (model, jobId) => { cancels.push(jobId); },
        submit: (model, { onJobId }) => { onJobId('job-hung'); return new Promise(() => {}); },
      }),
      (err) => { assert.deepEqual(err.preservedJobs.map((j) => j.jobId), ['job-hung']); return true; },
    );
    assert.deepEqual(cancels, []);
  });

  it('one race at a time: busy budget degrades to a single submit', async () => {
    const budget = freshBudget();
    assert.equal(budget.acquire(), true);
    let submits = 0;
    const out = await raceRoutes({
      routes: [horde('a-heretic-31B'), horde('b-heretic-31B')],
      limiter: freshLimiter(), budget,
      submit: async () => { submits += 1; return reply('single'); },
    });
    assert.equal(submits, 1);
    assert.equal(out.raced, false);
    budget.release();
  });
});

describe('429, pin and venice-guest are never raced', () => {
  it('429 parks racing: next step submits single until the window passes', async () => {
    let t = 1_000_000;
    const limiter = new RaceLimiter({ now: () => t });
    const a = horde('a-heretic-31B');
    const b = horde('b-heretic-31B');
    const err429 = Object.assign(new Error('Horde 429: too many requests'), { status: 429, retryAfterMs: 120_000 });
    const out = await raceRoutes({
      routes: [a, b], limiter, budget: freshBudget(), now: () => t,
      submit: async (model) => { if (model === a) throw err429; return reply('sibling finished'); },
    });
    assert.equal(out.reply.text, 'sibling finished');
    assert.ok(limiter.remainingMs('horde') >= 120_000, 'Retry-After is a floor');

    let submits = 0;
    const second = await raceRoutes({
      routes: [a, b], limiter, budget: freshBudget(), now: () => t,
      submit: async () => { submits += 1; return reply('single while parked'); },
    });
    assert.equal(submits, 1, 'no racing inside the 429 window');
    assert.equal(second.raced, false);

    t += 10 * 60_000; // window passes: racing allowed again
    submits = 0;
    await raceRoutes({
      routes: [a, b], limiter, budget: freshBudget(), now: () => t,
      submit: (model, { signal }) => {
        submits += 1;
        if (model === b) return Promise.resolve(reply('raced again'));
        return new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('x')), { once: true }));
      },
    });
    assert.equal(submits, 2);
  });

  it('429 on the lead route with a hedge launches nothing new', async () => {
    let submits = 0;
    const limiter = freshLimiter();
    await assert.rejects(
      raceRoutes({
        routes: [horde('a-heretic-31B'), horde('b-heretic-31B')],
        hedgeDelayMs: 10, limiter, budget: freshBudget(),
        submit: async () => {
          submits += 1;
          throw Object.assign(new Error('429 rate limit'), { status: 429 });
        },
      }),
      /rate-limited.*racing parked/,
    );
    assert.equal(submits, 1);
    assert.ok(limiter.remainingMs('horde') > 0);
  });

  it('exact pin is a single submit, never a race', async () => {
    let submits = 0;
    const out = await raceRoutes({
      routes: [horde('pinned-heretic-31B'), horde('other-heretic-31B')],
      pinned: true, limiter: freshLimiter(), budget: freshBudget(),
      submit: async (model) => { submits += 1; return reply(model.id); },
    });
    assert.equal(submits, 1);
    assert.equal(out.model.id, 'pinned-heretic-31B');
    assert.equal(out.raced, false);
  });

  it('venice-guest is never a speculative submit', async () => {
    const submitted = [];
    const out = await raceRoutes({
      routes: [guest, horde('a-heretic-31B'), horde('b-heretic-31B')],
      limiter: freshLimiter(), budget: freshBudget(),
      submit: (model, { signal }) => {
        submitted.push(model.provider);
        if (model.id === 'b-heretic-31B') return Promise.resolve(reply('horde wins'));
        return new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('x')), { once: true }));
      },
    });
    assert.deepEqual(submitted, ['horde', 'horde']);
    assert.equal(out.model.provider, 'horde');
    await assert.rejects(
      raceRoutes({ routes: [guest], submit: async () => reply('never'), limiter: freshLimiter(), budget: freshBudget() }),
      /no raceable routes/,
    );
  });
});

describe('identical-prompt cache', () => {
  it('cache hit is zero submits; workspace change and TTL invalidate', async () => {
    let t = 0;
    const cache = new PromptResultCache({ ttlMs: 60_000, now: () => t });
    cache.setWorkspaceStamp('head-a');
    const key = promptCacheKey({ messages: [{ role: 'user', content: 'hi' }], workspaceStamp: 'head-a' });
    let submits = 0;
    const run = () => raceRoutes({
      routes: [horde('a-heretic-31B')], cache, cacheKey: key,
      limiter: freshLimiter(), budget: freshBudget(), now: () => t,
      submit: async () => { submits += 1; return reply('answer'); },
    });
    const first = await run();
    assert.equal(first.cacheHit, false);
    assert.equal(submits, 1);
    const second = await run();
    assert.equal(second.cacheHit, true);
    assert.equal(second.reply.text, 'answer');
    assert.equal(submits, 1, 'cache hit submits nothing');

    cache.setWorkspaceStamp('head-b'); // workspace changed
    await run();
    assert.equal(submits, 2);

    t += 61_000; // TTL expired
    await run();
    assert.equal(submits, 3);
  });

  it('tool-call replies are not cached unless opted in', () => {
    const cache = new PromptResultCache();
    const callReply = { text: '', toolCalls: [{ name: 'bash', args: { command: 'ls' } }] };
    assert.equal(cache.set('k', callReply), false);
    assert.equal(cache.get('k'), null);
    const optIn = new PromptResultCache({ cacheToolCalls: true });
    assert.equal(optIn.set('k', callReply), true);
    assert.equal(optIn.get('k').toolCalls[0].name, 'bash');
  });
});

describe('sticky fast route', () => {
  it('fastest route for the task kind leads; busy sticky is not forced', () => {
    const sticky = new StickyRoutes();
    const a = horde('a-heretic-31B');
    const b = horde('b-heretic-31B');
    sticky.record('coding', a, 90_000);
    sticky.record('coding', b, 15_000);
    assert.deepEqual(sticky.reorder([a, b], 'coding').map((m) => m.id), [b.id, a.id]);
    const busyB = horde('b-heretic-31B', { eta: 2000 });
    assert.deepEqual(sticky.reorder([a, busyB], 'coding').map((m) => m.id), [a.id, b.id]);
    assert.deepEqual(sticky.reorder([a, b], 'research').map((m) => m.id), [a.id, b.id]);
  });

  it('seeds from route-health latency EMA when no sticky record exists', () => {
    const health = new RouteHealth();
    health.record('horde/a-heretic-31B', { taskKind: 'coding', ok: true, firstAttempt: true, latencyMs: 120_000 });
    health.record('horde/a-heretic-31B', { taskKind: 'coding', ok: true, latencyMs: 110_000 });
    health.record('horde/b-heretic-31B', { taskKind: 'coding', ok: true, firstAttempt: true, latencyMs: 14_000 });
    health.record('horde/b-heretic-31B', { taskKind: 'coding', ok: true, latencyMs: 16_000 });
    const sticky = new StickyRoutes();
    const plan = [horde('a-heretic-31B'), horde('b-heretic-31B')];
    assert.deepEqual(
      sticky.reorder(plan, 'coding', { health }).map((m) => m.id),
      ['b-heretic-31B', 'a-heretic-31B'],
    );
  });
});

describe('timing instrumentation', () => {
  it('splits queue vs generation from the status stream; bench rows export', async () => {
    let t = 0;
    const timing = new TimingLedger();
    const out = await raceRoutes({
      routes: [horde('a-heretic-31B')], timing, taskKind: 'coding',
      limiter: freshLimiter(), budget: freshBudget(), now: () => t,
      submit: async (model, { onStatus }) => {
        t += 100_000; // 100s in queue
        onStatus({ status: 'processing', processing: true });
        t += 15_000; // 15s generating
        return reply('done');
      },
    });
    assert.equal(out.timing.queueMs, 100_000);
    assert.equal(out.timing.generationMs, 15_000);
    assert.equal(out.timing.totalMs, 115_000);
    const rows = timing.exportRows();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].route, 'horde/a-heretic-31B');
    const summary = timing.summary();
    assert.equal(summary['horde/a-heretic-31B'].queue.avg, 100_000);
    assert.equal(summary['horde/a-heretic-31B'].generation.avg, 15_000);
  });

  it('no status stream: queue/generation stay null, never invented', async () => {
    const timing = new TimingLedger();
    const out = await raceRoutes({
      routes: [horde('a-heretic-31B')], timing,
      limiter: freshLimiter(), budget: freshBudget(),
      submit: async () => reply('done'),
    });
    assert.equal(out.timing.queueMs, null);
    assert.equal(out.timing.generationMs, null);
    assert.ok(out.timing.totalMs >= 0);
  });
});

describe('cancelHordeJob', () => {
  it('DELETEs the status path with the apikey header (stubbed fetch)', async () => {
    const seen = [];
    const res = await cancelHordeJob({
      jobId: 'job-123',
      fetchFn: async (url, opts) => { seen.push([url, opts]); return { ok: true, status: 200 }; },
    });
    assert.equal(res.cancelled, true);
    assert.equal(seen[0][0], 'https://aihorde.net/api/v2/generate/text/status/job-123');
    assert.equal(seen[0][1].method, 'DELETE');
    assert.equal(seen[0][1].headers.apikey, '0000000000');
  });
});

describe('completeWithFailover queueRace opt-in', () => {
  const msgs = [{ role: 'user', content: 'do the thing' }];

  it('preflight skips the busy rung, races idle siblings, winner answers', async () => {
    const busy = horde('busy-heretic-31B', { eta: 240, queued: 900, workers: 2 });
    const a = horde('a-heretic-35B', { eta: 5 });
    const b = horde('b-heretic-31B', { eta: 10 });
    const submitted = [];
    const cancels = [];
    const out = await completeWithFailover([busy, a, b], msgs, (model, _m, extra) => {
      submitted.push(model.id);
      extra?.onJobId?.(`job-${model.id}`);
      if (model === b) return Promise.resolve(reply('b answers'));
      return new Promise((_, reject) => extra.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
    }, new FailureTracker(), {
      queueRace: {
        hedgeDelayMs: 0, limiter: freshLimiter(), budget: freshBudget(),
        cancel: async (model, jobId) => { cancels.push([model.id, jobId]); },
      },
    });
    assert.equal(out.reply.text, 'b answers');
    assert.equal(out.raced, true);
    assert.ok(!submitted.includes('busy-heretic-31B'), 'busy rung never submitted');
    assert.deepEqual(cancels, [['a-heretic-35B', 'job-a-heretic-35B']]);
  });

  it('lost race walks the remainder, no resubmit of racers, venice-guest never automatic', async () => {
    const a = horde('a-heretic-35B', { eta: 5 });
    const b = horde('b-heretic-31B', { eta: 10 });
    const counts = {};
    const out = await completeWithFailover([a, b, guest, fallback], msgs, async (model) => {
      counts[model.id] = (counts[model.id] || 0) + 1;
      if (model.provider === 'kilo') return reply('guest last resort');
      throw new Error('Horde: job faulted in the queue');
    }, new FailureTracker(), {
      queueRace: { hedgeDelayMs: 0, limiter: freshLimiter(), budget: freshBudget() },
    });
    assert.equal(out.reply.text, 'guest last resort');
    assert.equal(counts[a.id], 1);
    assert.equal(counts[b.id], 1);
    assert.equal(counts[fallback.id], 1);
    assert.equal(counts[guest.id] || 0, 0, 'venice-guest pin-only');
  });

  it('without the opt-in a long-queue worker is still skipped, next short-queue route answers', async () => {
    const a = horde('a-heretic-35B', { eta: 240, queued: 26000 });
    const b = horde('b-heretic-31B', { eta: 0, queued: 0 });
    const submitted = [];
    const out = await completeWithFailover([a, b], msgs, async (model) => {
      submitted.push(model.id);
      return reply(`${model.id} answers`);
    }, new FailureTracker(), {});
    assert.deepEqual(submitted, [b.id]);
    assert.equal(out.raced, undefined);
  });

  it('every Horde route too long: fails over to fallback with a plain skip event, venice untouched', async () => {
    const a = horde('a-heretic-35B', { eta: 0, queued: 26000 });
    const b = horde('b-heretic-31B', { eta: 1900, queued: 3 });
    const events = [];
    const submitted = [];
    const out = await completeWithFailover([a, b, guest, fallback], msgs, async (model) => {
      submitted.push(model.id);
      return reply('guest answers');
    }, new FailureTracker(), {
      queueRace: { hedgeDelayMs: 0, limiter: freshLimiter(), budget: freshBudget() },
      onEvent: (e) => events.push(e),
    });
    assert.equal(out.reply.text, 'guest answers');
    assert.deepEqual(submitted, [fallback.id]);
    const skips = events.filter((e) => e.type === 'route-skipped' && e.reason === 'horde-queue-too-long');
    assert.equal(skips.length, 2, 'each busy route reported once, no duplicate from the walk');
    assert.ok(skips.every((e) => /queue too long/.test(e.reasonText)));
  });

  it('any-worker entry is skipped too when every listed Horde worker is too busy', async () => {
    const busy = horde('a-heretic-35B', { eta: 0, queued: 26000 });
    const anyHorde = { ...horde('any', { eta: null, queued: null }), label: 'Any uncensored worker' };
    const submitted = [];
    const out = await completeWithFailover([busy, anyHorde, guest, fallback], msgs, async (model) => {
      submitted.push(model.id);
      return reply('guest answers');
    }, new FailureTracker(), {});
    assert.deepEqual(submitted, [fallback.id]);
    assert.equal(out.reply.text, 'guest answers');
  });
});
