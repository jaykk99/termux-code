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

describe('Venice guest browser rate limit waits and retries', () => {
  it('waits for the rate limit and retries the same model instead of failing or parking', async () => {
    const guest = M('deepseek-v4-1-flash-uncensored', 'venice-guest', 'none');
    let calls = 0;
    const events = [];
    const tracker = new FailureTracker();
    const out = await completeWithFailover([guest], [{ role: 'user', content: 'hi' }], async () => {
      calls += 1;
      if (calls === 1) {
        const err = new Error('Venice guest: Browser Rendering rate limit (too many launches); retry in a minute');
        err.rateLimited = true;
        err.status = 429;
        throw err;
      }
      return { text: 'answer after wait', toolCalls: [], assistantMessage: { role: 'assistant', content: 'answer after wait' } };
    }, tracker, {
      pinFirst: guest, pinStrict: true,
      veniceRateLimitWaitMs: 10,
      veniceRateLimitRetries: 2,
      onEvent: (event) => events.push(event),
    });
    assert.equal(out.reply.text, 'answer after wait');
    assert.equal(calls, 2, 'same model retried after waiting');
    assert.ok(events.some((e) => e.type === 'provider-status' && e.status === 'rate-limit-wait' && e.waitMs === 10));
    assert.equal(tracker.quotaRemainingMs('venice-guest'), 0, 'not parked as broken or capped');
  });
});
