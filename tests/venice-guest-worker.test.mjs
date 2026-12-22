/**
 * Pure helpers of the venice-guest Worker: supported models, default
 * model resolution, classic-page reply cleaning, and cap wording. No
 * network, no browser, no guest credit spent.
 * Run: node --test tests/venice-guest-worker.test.mjs
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_MODEL_ID,
  MODELS,
  CAP_RE,
  WORKER_TIMING,
  cleanReply,
  cappedResult,
  modelList,
  nextUtcMidnight,
  resolveModelId,
  isRetryableWorkerResult,
  workerFailureText,
} from '../workers/venice-guest/src/helpers.js';

describe('venice-guest Worker models', () => {
  it('holds exactly the three live-verified guest models, DeepSeek default', () => {
    assert.equal(DEFAULT_MODEL_ID, 'deepseek-v4-1-flash-uncensored');
    assert.deepEqual(MODELS.map((m) => m.id), [
      'deepseek-v4-1-flash-uncensored',
      'olafangensan-glm-4.7-flash-heretic',
      'venice-uncensored-1-2',
    ]);
    assert.deepEqual(MODELS.map((m) => m.flow), ['agent', 'classic', 'classic']);
    assert.deepEqual(modelList(), [
      { id: 'deepseek-v4-1-flash-uncensored', label: 'DeepSeek V4.1 Flash Uncensored', default: true },
      { id: 'olafangensan-glm-4.7-flash-heretic', label: 'GLM 4.7 Flash Heretic' },
      { id: 'venice-uncensored-1-2', label: 'Venice Uncensored 1.2' },
    ]);
  });

  it('defaults omitted/empty model to DeepSeek so old callers keep working', () => {
    assert.equal(resolveModelId(undefined), DEFAULT_MODEL_ID);
    assert.equal(resolveModelId(null), DEFAULT_MODEL_ID);
    assert.equal(resolveModelId(''), DEFAULT_MODEL_ID);
    assert.equal(resolveModelId('   '), DEFAULT_MODEL_ID);
  });

  it('resolves ids, friendly labels and aliases case-insensitively', () => {
    assert.equal(resolveModelId('deepseek-v4-1-flash-uncensored'), DEFAULT_MODEL_ID);
    assert.equal(resolveModelId('DeepSeek V4.1 Flash Uncensored'), DEFAULT_MODEL_ID);
    assert.equal(resolveModelId('deepseek'), DEFAULT_MODEL_ID);
    assert.equal(resolveModelId('olafangensan-glm-4.7-flash-heretic'), 'olafangensan-glm-4.7-flash-heretic');
    assert.equal(resolveModelId('GLM 4.7 Flash Heretic'), 'olafangensan-glm-4.7-flash-heretic');
    assert.equal(resolveModelId('glm 4.7 flash heretic'), 'olafangensan-glm-4.7-flash-heretic');
    assert.equal(resolveModelId('venice-uncensored-1-2'), 'venice-uncensored-1-2');
    assert.equal(resolveModelId('Venice Uncensored 1.2'), 'venice-uncensored-1-2');
    assert.equal(resolveModelId('venice uncensored 1.2'), 'venice-uncensored-1-2');
  });

  it('rejects a model the guest page does not hold', () => {
    assert.equal(resolveModelId('qwen-3-6-plus'), null);
    assert.equal(resolveModelId('glm-5-3-flash-uncensored'), null);
    assert.equal(resolveModelId('obliteratus-kimi-k3-1-pro'), null);
  });
});

describe('venice-guest Worker reply cleaning', () => {
  it('strips classic page model label, time, Thought Process and chrome around PONG', () => {
    const prompt = 'Reply with only the single word PONG.';
    const body = [
      'Search', 'Agentic Chat', 'Studio', 'More', 'Classic Chat', 'Folders', 'Chats',
      'Reply with only the single word PONG.', '', 'Invite & Earn $10', '', 'Venice Guest',
      '', 'GLM 4.7 Flash Heretic', '', '1.35s', '', 'Thought Process', '', 'PONG', '',
      'Get Pro Access', '', 'GLM 4.7 Flash Heretic',
    ].join('\n');
    assert.equal(cleanReply(body, prompt, { classic: true, modelLabel: 'GLM 4.7 Flash Heretic' }), 'PONG');
  });

  it('keeps reply indentation and code lines intact on classic', () => {
    const prompt = 'Show code.';
    const body = [
      'Show code.', '', 'Venice Uncensored 1.2', '', '0.81s', '',
      'def f():', '    return 1', '', 'Get Pro Access', '', 'Venice Uncensored 1.2',
    ].join('\n');
    assert.equal(cleanReply(body, prompt, { classic: true, modelLabel: 'Venice Uncensored 1.2' }),
      'def f():\n    return 1');
  });

  it('detects cap notices and returns the capped shape unchanged', () => {
    assert.equal(CAP_RE.test('Daily limit reached. Come back tomorrow.'), true);
    assert.equal(CAP_RE.test('PONG'), false);
    assert.deepEqual(cappedResult(), {
      ok: false,
      capped: true,
      error: 'Daily limit reached: the Venice guest budget on this egress IP is spent. Come back tomorrow or use another backend.',
    });
  });

  it('uses one warm session with tighter waits and a UTC-midnight cap park', () => {
    assert.equal(WORKER_TIMING.bootWaitMs, 10000);
    assert.equal(WORKER_TIMING.replyWaitMs, 75000);
    assert.equal(WORKER_TIMING.pollMs, 700);
    assert.equal(WORKER_TIMING.stablePolls, 2);
    assert.ok(WORKER_TIMING.keepAliveMs >= 600000);
    const now = Date.UTC(2026, 11, 21, 17, 30, 0);
    assert.equal(nextUtcMidnight(now), Date.UTC(2026, 11, 22, 0, 0, 0));
  });

  it('retries a slow/empty answer once on the warm page, never a capped or rate-limited result', () => {
    assert.equal(WORKER_TIMING.replyRetries, 1);
    assert.ok(WORKER_TIMING.retryDelayMs > 0);
    assert.equal(isRetryableWorkerResult({
      ok: false, retryable: true,
      error: 'Venice returned no reply text before the wait ended (slow or empty answer)',
    }), true);
    assert.equal(isRetryableWorkerResult({ ok: false, capped: true, error: 'Daily limit reached' }), false);
    assert.equal(isRetryableWorkerResult({ ok: false, rateLimited: true, error: 'Browser Rendering rate limit' }), false);
    assert.equal(isRetryableWorkerResult({ ok: false, error: 'Venice chat input not found (page layout changed?)' }), false);
    assert.equal(isRetryableWorkerResult({ ok: true, text: 'PONG' }), false);
    assert.equal(workerFailureText({ ok: false, retryable: true,
      error: 'Venice returned no reply text before the wait ended (slow or empty answer)' },
      'GLM 4.7 Flash Heretic', 2),
      'Venice guest (GLM 4.7 Flash Heretic) failed after 2 attempts: Venice returned no reply text before the wait ended (slow or empty answer)');
  });
});
