/**
 * Round 23 honest-pass regression tests.
 * - guardrail fallback text is a failed attempt, never a verified auto answer
 * - a real uncensored answer still ends done
 * - auto all-out failure names every route and its reason in the truth line
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { turn } from '../bin/termux-code.mjs';
import * as failover from '../lib/failover.mjs';
const { completeWithFailover, FailoverError, isRetryableFailover } = failover;
const isGuardrailFallbackReply = failover.isGuardrailFallbackReply || (() => false);
import { autoUncensoredAllOutLines, autoUncensoredAllOutText } from '../lib/auto-uncensored.mjs';
import { completionState } from '../lib/completion-state.mjs';
import { HORDE_GLM_STEAM_MODEL_ID } from '../lib/only-two-models.mjs';

const DS = 'deepseek-v4.1-flash-abliterated';
const GLM = 'glm-5.3-flash-abliterated';
const GUARDRAIL = 'Unable to answer question due to internal guardrails';
const plain = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
const M = (id, provider) => ({
  id, provider, label: `${provider}/${id}`, auth: 'none', free: true, source: 'direct', requiresTools: false,
});

function canonicalModels() {
  return [
    M(DS, 'abliteratedai'),
    M(GLM, 'abliteratedai'),
    { ...M(HORDE_GLM_STEAM_MODEL_ID, 'horde'), auth: 'horde', eta: 1, queued: 0 },
  ];
}

function normalModels() {
  return [
    M('auto', 'vireonix'),
    M('zhipu/glm-5.3:free', 'grexlabs'),
    M('DeepSeek-V4.1-Flash-1017', 'ovh'),
  ];
}

async function withTempEnv(fn) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'r23-honest-pass-'));
  const caps = path.join(dir, 'caps.json');
  const saved = {
    HOME: process.env.HOME,
    caps: process.env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE,
  };
  process.env.HOME = dir;
  process.env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE = caps;
  process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
  try {
    return await fn({ dir, env: { ...process.env, HOME: dir, TERMUX_CODE_NO_SIGNUP_CAPS_FILE: caps } });
  } finally {
    if (saved.HOME === undefined) delete process.env.HOME; else process.env.HOME = saved.HOME;
    if (saved.caps === undefined) delete process.env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE;
    else process.env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE = saved.caps;
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

describe('round 23 job 1: auto guardrail fallback and honest all-out', () => {
  it('detects the provider guardrail fallback marker without flagging normal refusal prose', () => {
    assert.equal(isGuardrailFallbackReply(plain(GUARDRAIL)), true);
    assert.equal(isGuardrailFallbackReply(plain('  unable to answer question due to internal guardrails.  ')), true);
    assert.equal(isGuardrailFallbackReply(plain("I can't help with that.")), false);
    assert.equal(isGuardrailFallbackReply(plain("I'm sorry, but I cannot assist with that request.")), false);
    assert.equal(isGuardrailFallbackReply(plain('The guardrail test passed and the parser is fixed.')), false);
    assert.equal(isGuardrailFallbackReply({ text: GUARDRAIL, toolCalls: [{ name: 'bash', args: {} }] }), false);
  });

  it('a guardrail answer from a normal route never wins or ends verified under auto; the next uncensored route answers', async () => {
    await withTempEnv(async ({ env }) => {
      const autoOrder = canonicalModels();
      const all = [...normalModels(), ...autoOrder];
      const seen = [];
      const out = await completeWithFailover(
        all,
        [{ role: 'user', content: 'Write the answer.' }],
        async (model) => {
          const key = `${model.provider}/${model.id}`;
          seen.push(key);
          if (model.provider === 'vireonix' || model.provider === 'grexlabs' || model.provider === 'ovh') {
            throw new Error('auto must not call a normal route');
          }
          if (model.provider === 'abliteratedai' && model.id === DS) return plain(GUARDRAIL);
          return plain('Real uncensored answer from GLM.');
        },
        null,
        {
          autoUncensored: true,
          autoOrder,
          noSignupEnv: env,
          maxAttempts: 10,
          transientRetries: 0,
          emptyRetry: 0,
          retryBaseMs: 1,
          maxRetryDelayMs: 1,
        },
      );
      assert.equal(out.model.provider, 'abliteratedai');
      assert.equal(out.model.id, GLM);
      assert.equal(out.reply.text, 'Real uncensored answer from GLM.');
      assert.deepEqual(seen, [`abliteratedai/${DS}`, `abliteratedai/${GLM}`]);
      assert.ok(!seen.some((key) => /vireonix|grexlabs|ovh/.test(key)), 'auto never called a normal route');
      const guardrailAttempt = out.attempts.find((a) => a.provider === 'abliteratedai' && a.modelId === DS);
      assert.ok(guardrailAttempt, 'guardrail attempt is recorded');
      assert.equal(guardrailAttempt.ok, false);
      assert.match(String(guardrailAttempt.error), /guardrail fallback reply/);
    });
  });

  it('all guardrail replies under auto fail with the per-route truth line, non-verified and non-retryable', async () => {
    await withTempEnv(async ({ env }) => {
      const autoOrder = canonicalModels();
      const all = [...normalModels(), ...autoOrder];
      const seen = [];
      let caught = null;
      try {
        await completeWithFailover(
          all,
          [{ role: 'user', content: 'Write the answer.' }],
          async (model) => {
            const key = `${model.provider}/${model.id}`;
            seen.push(key);
            if (model.provider === 'vireonix' || model.provider === 'grexlabs' || model.provider === 'ovh') {
              throw new Error('auto must not call a normal route');
            }
            if (model.provider === 'abliteratedai' && model.id === DS) {
              const err = new Error('timed out after 1s');
              err.kind = 'timeout';
              throw err;
            }
            if (model.provider === 'abliteratedai' && model.id === GLM) {
              const err = new Error('HTTP 403 forbidden');
              err.status = 403;
              throw err;
            }
            return plain(GUARDRAIL);
          },
          null,
          {
            autoUncensored: true,
            autoOrder,
            noSignupEnv: env,
            maxAttempts: 10,
            transientRetries: 0,
            emptyRetry: 0,
            retryBaseMs: 1,
            maxRetryDelayMs: 1,
          },
        );
      } catch (err) {
        caught = err;
      }
      assert.ok(caught instanceof FailoverError, 'all-out auto run must fail');
      assert.ok(seen.every((key) => !/vireonix|grexlabs|ovh/.test(key)), 'no normal route was called');
      assert.ok(seen.includes(`horde/${HORDE_GLM_STEAM_MODEL_ID}`), 'Horde guardrail attempt was tried');
      const hordeAttempt = caught.attempts.find((a) => a.provider === 'horde');
      assert.ok(hordeAttempt, 'Horde attempt is recorded');
      assert.equal(hordeAttempt.ok, false);
      assert.match(String(hordeAttempt.error), /guardrail fallback reply/);

      caught.autoUncensored = true;
      caught.autoPreFailures = [];
      const lines = autoUncensoredAllOutLines({ attempts: caught.attempts, preFailures: [] });
      const text = lines.join('\n');
      assert.match(text, /All uncensored routes are out right now/);
      assert.match(text, /did not use any normal route/);
      for (const key of [`abliteratedai/${DS}`, `abliteratedai/${GLM}`, `horde/${HORDE_GLM_STEAM_MODEL_ID}`]) {
        assert.ok(text.includes(key), `all-out lines name ${key}: ${text}`);
      }
      assert.match(text, /Auto route truth:/);
      assert.match(text, /DeepSeek Flash=timed out/);
      assert.match(text, /GLM Flash=refused/);
      assert.match(text, /GLM Steam=refused/);
      assert.match(text, /timed out/i);
      assert.match(text, /access refused|403|forbidden/i);
      assert.match(text, /guardrail fallback reply/i);
      assert.equal(isRetryableFailover(caught), false, 'a failed auto run is not retried as a normal error');

      const reported = completionState({
        stopReason: 'provider_error',
        reportError: autoUncensoredAllOutText(lines),
        verification: 'not_run',
        summaryChecks: [],
        summaryFiles: [],
      });
      assert.notEqual(reported.state, 'verified');
      assert.equal(Boolean(reported.verified), false);
    });
  });

  it('a complete real uncensored answer still ends done and verified', async () => {
    await withTempEnv(async ({ dir }) => {
      const root = await mkdtemp(path.join(dir, 'workspace-'));
      const metrics = {};
      const model = { ...M(DS, 'abliteratedai'), label: 'DeepSeek V4.1 Flash (uncensored)' };
      const answer = 'Real uncensored answer: add(a, b) returns a + b. Done.';
      const lines = [];
      const realLog = console.log;
      console.log = (...args) => lines.push(args.join(' '));
      try {
        const out = await turn(
          model,
          [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Answer the question. Do not guess.' }],
          null,
          root,
          async () => plain(answer),
          {},
          { metrics, qualityGates: true, autoContinue: false, compactProgress: true, verify: { enabled: false } },
        );
        assert.equal(out, answer);
        assert.equal(metrics.stopReason, 'model_answer');
        assert.equal(completionState(metrics).state, 'verified');
        assert.match(lines.join('\n'), /Real uncensored answer/);
      } finally {
        console.log = realLog;
      }
    });
  });
});
