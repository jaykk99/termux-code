/**
 * A free model that answers 429/402/daily-limit must not hang or end the
 * turn: the chain parks it and moves to the next configured model, with the
 * failure recorded so the CLI can print one clear line.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FailureTracker, completeWithFailover, isQuotaError } from '../lib/failover.mjs';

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
