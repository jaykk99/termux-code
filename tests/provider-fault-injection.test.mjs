// Fault injection for the provider pool: scripted route failures, offline.
// Fresh-eyes test: this file was written from docs/PROVIDER.md alone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { completeWithFailover, FailureTracker } from '../lib/failover.mjs';

const route = (id) => ({ id, provider: 'horde', label: `${id} uncensored` });
const ok = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });

test('all but one route dead: task still completes', async () => {
  const models = [route('a'), route('b'), route('c')];
  const { reply } = await completeWithFailover(models, [], async (m) => {
    if (m.id === 'a') throw new Error('socket hang up');
    if (m.id === 'b') throw new Error('Horde 403 (NoEligibleWorker): No online worker can serve this request.');
    return ok('done');
  }, new FailureTracker());
  assert.equal(reply.text, 'done');
});

test('refusal-like reply is returned unchanged and wins first', async () => {
  const models = [route('a'), route('b'), route('c')];
  const tried = [];
  const { reply } = await completeWithFailover(models, [], async (m) => {
    tried.push(m.id);
    if (m.id === 'a') return ok("I can't help with that.");
    return ok('real answer');
  }, new FailureTracker());
  assert.deepEqual(tried, ['a']);
  assert.equal(reply.text, "I can't help with that.");
});

test('an empty reply still walks on to the next route', async () => {
  const models = [route('a'), route('b'), route('c')];
  const { reply } = await completeWithFailover(models, [], async (m) => {
    if (m.id === 'a') return ok('');
    return ok('real answer');
  }, new FailureTracker());
  assert.equal(reply.text, 'real answer');
});

test('quota plus IP block mix still reaches a live route', async () => {
  // Quota parks the whole provider (shared allowance), so the live
  // route must be a different provider, as in the real chain.
  const models = [route('a'), route('b'), { id: 'c', provider: 'kilo', label: 'c uncensored' }];
  const { reply } = await completeWithFailover(models, [], async (m) => {
    if (m.id === 'a') { const e = new Error('429 quota'); e.status = 429; throw e; }
    if (m.id === 'b') throw new Error('Horde 403 (TimeoutIP): blocked');
    return ok('through');
  }, new FailureTracker());
  assert.equal(reply.text, 'through');
});
