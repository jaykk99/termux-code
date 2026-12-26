import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { startStallBudget } from '../lib/stall.mjs';
import { completeWithFailover, routeTimeoutMsFor, FailureTracker } from '../lib/failover.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const M = (id, provider, auth = 'none') => ({ id, provider, auth, free: true, source: 'direct', label: `${id} uncensored` });

describe('moving Horde queue keeps waiting', () => {
  it('queue position/wait moving keeps an opted-in Horde route alive past stallMs', async () => {
    const budget = startStallBudget({ stallMs: 90, ceilingMs: 5_000, routeLabel: 'horde/moving', queueWaitForMoves: true });
    let pos = 9;
    const poll = setInterval(() => {
      pos -= 1;
      budget.noteQueueStatus({ status: 'queued', queuePosition: pos, waitSeconds: pos * 20, processing: false });
    }, 25);
    await sleep(240);
    clearInterval(poll);
    assert.equal(budget.state().fired, null, 'moving queue did not stall at 90ms');
    budget.done();
  });

  it('a static queue still stalls even with the opt-in', async () => {
    const budget = startStallBudget({ stallMs: 80, ceilingMs: 5_000, routeLabel: 'horde/static', queueWaitForMoves: true });
    budget.noteQueueStatus({ status: 'queued', queuePosition: 8, waitSeconds: 200, processing: false });
    await sleep(160);
    budget.noteQueueStatus({ status: 'queued', queuePosition: 8, waitSeconds: 200, processing: false });
    await sleep(160);
    assert.ok(budget.state().fired?.stalled, 'static queue stalled');
    budget.done();
  });

  it('Horde route timeout uses the provider wait window so a moving queue is not cut at 180s', () => {
    const model = { id: 'koboldcpp/Qwen3.5-35B-A3B-heretic-v2', provider: 'horde', auth: 'horde' };
    assert.equal(routeTimeoutMsFor({ routeTimeoutMs: 180_000, timeouts: { firstTokenMs: 180_000, providerWaitMs: 420_000 } }, 0, model), 420_000);
    assert.equal(routeTimeoutMsFor({ routeTimeoutMs: 180_000, timeouts: { firstTokenMs: 180_000, providerWaitMs: 300_000 } }, 0, model), 300_000);
  });
});

describe('Venice guest rate limit parks, never retries (audit 474)', () => {
  it('one guest call only: rate-limit failure parks the whole provider, no same-model retry', async () => {
    const guest = M('deepseek-v4-1-flash-uncensored', 'venice-guest', 'none');
    const sibling = M('venice-sibling', 'venice-guest', 'none');
    const horde = M('koboldcpp/RPBizkit-Gemma4-v2-26B-A4B', 'horde', 'horde');
    let guestCalls = 0;
    const events = [];
    const tracker = new FailureTracker();
    const out = await completeWithFailover([guest, sibling, horde], [{ role: 'user', content: 'hi' }], async (model) => {
      if (model.provider === 'venice-guest') {
        guestCalls += 1;
        const err = new Error('Venice guest: Browser Rendering rate limit (too many launches); retry in a minute');
        err.rateLimited = true;
        err.status = 429;
        throw err;
      }
      return { text: 'horde answer', toolCalls: [], assistantMessage: { role: 'assistant', content: 'horde answer' } };
    }, tracker, {
      pinFirst: guest,
      veniceRateLimitWaitMs: 10,
      veniceRateLimitRetries: 2,
      onEvent: (event) => events.push(event),
    });
    assert.equal(out.reply.text, 'horde answer');
    assert.equal(guestCalls, 1, 'exactly one guest call this turn, sibling never walked');
    assert.ok(!events.some((e) => e.status === 'rate-limit-wait'), 'no 60s wait-retry');
    assert.ok(tracker.quotaRemainingMs('venice-guest') > 0, 'whole guest provider parked');
  });
});
