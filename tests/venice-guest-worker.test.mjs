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
  it('holds exactly the two configured guest models, DeepSeek default', () => {
    assert.equal(DEFAULT_MODEL_ID, 'deepseek-v4-1-flash-uncensored');
    assert.deepEqual(MODELS.map((m) => m.id), [
      'deepseek-v4-1-flash-uncensored',
      'olafangensan-glm-4.7-flash-heretic',
    ]);
    assert.deepEqual(MODELS.map((m) => m.flow), ['classic', 'classic']);
    assert.deepEqual(modelList(), [
      { id: 'deepseek-v4-1-flash-uncensored', label: 'DeepSeek V4.1 Flash Uncensored', default: true },
      { id: 'olafangensan-glm-4.7-flash-heretic', label: 'GLM 4.7 Flash Heretic' },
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

  });

  it('rejects a model the guest page does not hold', () => {
    assert.equal(resolveModelId('qwen-3-6-plus'), null);
    assert.equal(resolveModelId('glm-5-3-flash-uncensored'), null);
    assert.equal(resolveModelId('obliteratus-kimi-k3-1-pro'), null);
    assert.equal(resolveModelId('venice-uncensored-1-2'), null);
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
      'Show code.', '', 'GLM 4.7 Flash Heretic', '', '0.81s', '',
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
      error: 'daily limit reached',
    });
  });

  it('uses bounded waits and parks on the shared daily cap', () => {
    assert.equal(WORKER_TIMING.bootWaitMs, 20000);
    assert.equal(WORKER_TIMING.replyWaitMs, 90000);
    assert.equal(WORKER_TIMING.pollMs, 120, 'scrape poll quantizes TTFT; 700ms was dead time');
    assert.equal(WORKER_TIMING.stablePolls, 5, '5x120ms = 600ms stability window, not 2.1s tail');
    assert.equal(WORKER_TIMING.keepAliveMs, 60000, 'warm browser must not burn the 10min/day free browser budget idle');
    assert.equal(WORKER_TIMING.capParkMs, 900000);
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
