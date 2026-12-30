/**
 * A free model that answers 429/402/daily-limit must not hang or end the
 * turn: the chain parks it and moves to the next configured model, with the
 * failure recorded so the CLI can print one clear line.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FailureTracker, completeWithFailover, chainFailureLines, isQuotaError } from '../lib/failover.mjs';

const model = (id, provider) => ({
  id,
  label: id,
  provider,
  providerLabel: provider,
  auth: 'bearer',
  source: 'direct',
  free: true,
  url: `https://${provider}.test/v1/chat/completions`,
});

const reply = { text: 'second model answered', toolCalls: [], assistantMessage: { role: 'assistant', content: 'ok' } };

describe('quota fallback', () => {
  it('recognises quota and rate-limit errors', () => {
    assert.equal(isQuotaError(new Error('One AI 429: daily allowance exhausted')), true);
    assert.equal(isQuotaError(new Error('402 payment required: out of credits')), true);
    assert.equal(isQuotaError(new Error('500 upstream exploded')), false);
    assert.equal(isQuotaError(new Error('invalid model id')), false);
  });

  it('falls back to the next configured model and parks the exhausted provider', async () => {
    const tracker = new FailureTracker();
    const calls = [];
    const out = await completeWithFailover(
      [model('deepseek-free-uncensored', 'oneai'), model('chutes-uncensored', 'chutes')],
      [{ role: 'user', content: 'hi' }],
      async (m) => {
        calls.push(m.provider);
        if (m.provider === 'oneai') throw new Error('429 daily quota exhausted for this free model');
        return reply;
      },
      tracker,
      { transientRetries: 0 },
    );
    assert.deepEqual(calls, ['oneai', 'chutes']);
    assert.equal(out.model.provider, 'chutes');
    assert.equal(out.reply.text, 'second model answered');
    assert.ok(out.attempts.some((a) => a.provider === 'oneai' && !a.ok));
    assert.equal(tracker.isQuotaBlocked('oneai'), true);
  });

  it('reports the quota failure when it is the only model', async () => {
    const tracker = new FailureTracker();
    await assert.rejects(
      completeWithFailover(
        [model('only-uncensored', 'oneai')],
        [{ role: 'user', content: 'hi' }],
        async () => { throw new Error('429: daily limit reached'); },
        tracker,
        { transientRetries: 0 },
      ),
      (err) => err.attempts?.length === 1 && isQuotaError(err.attempts[0].error),
    );
  });
});

it('does not retry a rate-limited route when no shared tracker was supplied', async () => {
  let calls = 0;
  await assert.rejects(completeWithFailover([model('primary-uncensored', 'alpha')], [], async () => {
    calls++;
    throw Object.assign(new Error('rate limited'), { status: 429, retryAfterMs: 120_000 });
  }, null, { transientRetries: 0 }));
  assert.equal(calls, 1);
});

it('remembers a quota hit on the second pass and lets the cooldown expire', async () => {
  let now = 1000;
  const tracker = new FailureTracker({ now: () => now });
  const routes = [model('primary-uncensored', 'alpha'), model('sibling-uncensored', 'alpha')];
  const calls = [];
  const complete = async (m) => {
    calls.push(m.id);
    if (calls.length <= 2) throw Object.assign(new Error('server busy'), { status: 503 });
    if (calls.length === 3) throw Object.assign(new Error('rate limited'), { status: 429, retryAfterMs: 120_000 });
    return reply;
  };
  const opts = { transientRetries: 0 };
  await assert.rejects(completeWithFailover(routes, [], complete, tracker, opts));
  assert.deepEqual(calls, ['primary-uncensored', 'sibling-uncensored', 'primary-uncensored']);
  now += 119_999;
  await assert.rejects(completeWithFailover(routes, [], complete, tracker, opts), (err) => {
    assert.match(chainFailureLines(err).join(' '), /try again in about 1s/i);
    return true;
  });
  assert.equal(calls.length, 3);
  now += 1;
  assert.equal((await completeWithFailover(routes, [], complete, tracker, opts)).reply.text, reply.text);
});

it('displays HTTP quota status even when the upstream message is vague', async () => {
  await assert.rejects(completeWithFailover([model('primary-uncensored', 'horde')], [], async () => {
    throw Object.assign(new Error('Request failed'), { status: 429, retryAfterMs: 120_000 });
  }, new FailureTracker(), { transientRetries: 0 }), (err) => {
    assert.match(chainFailureLines(err).join(' '), /horde: quota\/rate limit \(HTTP 429\)/);
    return true;
  });
});

it('keeps a provider cooldown if a blank reply is followed by a quota response', async () => {
  const tracker = new FailureTracker({ now: () => 1000 });
  const routes = [model('primary-uncensored', 'alpha'), model('sibling-uncensored', 'alpha')];
  const seen = [];
  await assert.rejects(completeWithFailover(routes, [], async m => {
    seen.push(m.id);
    if (seen.length === 1) return { text: '', toolCalls: [] };
    throw Object.assign(new Error('Too many requests'), { status: 429, retryAfterMs: 120_000 });
  }, tracker, { transientRetries: 0, emptyRetry: true }));
  assert.deepEqual(seen, ['primary-uncensored', 'primary-uncensored']);
  assert.equal(tracker.quotaRemainingMs('alpha'), 120_000);
});

it('remembers a cooldown from a 429 rejection without retrying or waiting', async () => {
  let now = 1000;
  const tracker = new FailureTracker({ now: () => now });
  const routes = [model('only-uncensored', 'alpha')];
  let hits = 0;
  const retries = [];
  const started = Date.now();
  await assert.rejects(completeWithFailover(routes, [], async () => {
    hits++;
    throw Object.assign(new Error('Too many requests'), { status: 429, retryAfterMs: 15_000 });
  }, tracker, {
    transientRetries: 1, maxRetryDelayMs: 20_000,
    onRetry: (info) => retries.push(info),
  }), { name: 'FailoverError' });
  assert.equal(hits, 1);
  assert.deepEqual(retries, [], 'a 429 moves on at once with no same-route backoff');
  assert.ok(Date.now() - started < 500, 'no wait on a 429 rejection');
  assert.equal(tracker.quotaRemainingMs('alpha'), 15_000);
  now += 14_999;
  await assert.rejects(completeWithFailover(routes, [], async () => { hits++; return reply; }, tracker),
    err => err.quotaWaitMs === 1 && err.attempts.length === 0);
  assert.equal(hits, 1);
  now += 1;
  await completeWithFailover(routes, [], async () => { hits++; return reply; }, tracker);
  assert.equal(hits, 2);
});
