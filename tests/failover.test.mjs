/**
 * Tests for lib/failover.mjs — the provider failover chain and circuit breaker.
 * Run: node --test tests/
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  FailureTracker,
  buildFailoverPlan,
  completeWithFailover,
  callWithTransientRetry,
  FailoverError,
  isRetryableFailover,
  retryChainWalk,
  localReviewRetryOptions,
  RouteTimeoutError,
  routeTimeoutMsFor,
  routeWaitMs,
  gatewayFallbackReason,
  gatewayRetryDelayMs,
  isGatewayPathError,
  isSharedGatewayError,
  isTransientError,
  isBadModelError,
  isBlankReply,
  isUnusableReply,
  parseRetryAfterMs,
  formatAttempts,
  chainFailureLines,
  makeAttempt,
  renderError,
  FAILURES_TO_TRIP,
  MAX_IP_BLOCK_PARK_MS,
  sessionBadModelHas,
  reorderPlanByHealth,
} from '../lib/failover.mjs';
import { RouteHealth } from '../lib/first-attempt.mjs';
import { runFailoverTurn } from '../bin/termux-code.mjs';

// Fixtures are uncensored-lineage by default (label marker): the plan is
// uncensored-only now, so a neutral fixture would be filtered out before
// any ordering/failover behaviour could be tested. Tests that need an
// ALIGNED model build it with alignedM(), whose label carries no marker.
const M = (id, provider, auth, free = false, disabled = false) => ({
  id, provider, auth, free, disabled, source: 'direct', label: `${id} uncensored`,
});
const alignedM = (id, provider, auth, free = false, disabled = false) => ({
  id, provider, auth, free, disabled, source: 'direct', label: id,
});

describe('route attribution line', () => {
  it('prints the real answering route when a pinned route fails, even with a turn narration callback', async () => {
    const pinned = M('zhipu/glm-5.3:free', 'grexlabs', 'none', true);
    const fallback = M('dolphin-4', 'kilo', 'none', true);
    const reply = { text: 'answer from fallback', toolCalls: [], assistantMessage: { role: 'assistant', content: 'answer from fallback' } };
    const logs = [];
    const realLog = console.log;
    console.log = (...parts) => logs.push(parts.join(' '));
    let result;
    try {
      result = await runFailoverTurn(
        pinned, [pinned, fallback], [{ role: 'user', content: 'hi' }],
        new FailureTracker(),
        async (m) => {
          if (m.provider === 'grexlabs') {
            throw Object.assign(new Error('HTTP 403 from Cloudflare'), { status: 403, retryable: false });
          }
          return reply;
        },
        null, { reportWinnerInTurn: true },
      );
    } finally { console.log = realLog; }
    assert.deepEqual(result.responseRoute, { id: 'dolphin-4', provider: 'kilo', source: 'direct' });
    const joined = logs.join('\n').replace(/\x1b\[[0-9;]*m/g, '');
    assert.match(joined, /answered by kilo\/dolphin-4/);
    assert.doesNotMatch(joined, /answered by grexlabs\/zhipu/);
  });
});

describe('FailureTracker', () => {
  it('trips after N consecutive failures and cools down', () => {
    let t = 0;
    const tr = new FailureTracker({ now: () => t, cooldownMs: 1000 });
    assert.equal(tr.isCoolingDown('kilo'), false);
    for (let i = 0; i < FAILURES_TO_TRIP - 1; i++) tr.recordFailure('kilo');
    assert.equal(tr.isCoolingDown('kilo'), false);
    tr.recordFailure('kilo');
    assert.equal(tr.isCoolingDown('kilo'), true);
    assert.equal(tr.failures('kilo'), FAILURES_TO_TRIP);
  });

  it('becomes eligible again after the cooldown expires', () => {
    let t = 0;
    const tr = new FailureTracker({ now: () => t, cooldownMs: 1000 });
    for (let i = 0; i < FAILURES_TO_TRIP; i++) tr.recordFailure('kilo');
    t = 2000;
    assert.equal(tr.isCoolingDown('kilo'), false);
  });

  it('resets failure counts on success', () => {
    const tr = new FailureTracker();
    tr.recordFailure('kilo');
    tr.recordFailure('kilo');
    assert.equal(tr.failures('kilo'), 2);
    tr.recordSuccess('kilo');
    assert.equal(tr.failures('kilo'), 0);
  });

  it('summarises state honestly', () => {
    let t = 0;
    const tr = new FailureTracker({ now: () => t, cooldownMs: 1000 });
    for (let i = 0; i < FAILURES_TO_TRIP; i++) tr.recordFailure('groq');
    const s = tr.summary();
    assert.equal(s.length, 1);
    assert.equal(s[0].provider, 'groq');
    assert.equal(s[0].coolingDown, true);
    assert.ok(s[0].coolsDownInMs > 0);
  });
});

describe('buildFailoverPlan()', () => {
  it('orders keyless tool-capable first, chat-only last, skips disabled', () => {
    const models = [
      M('horde-x', 'horde', 'horde'),
      M('gemini-x', 'gemini', 'gemini'),
      M('groq-x', 'groq', 'bearer'),
      M('kilo-x', 'kilo', 'none'),
      M('dead', 'kilo', 'none', false, true),
    ];
    const plan = buildFailoverPlan(models);
    assert.ok(!plan.some((m) => m.id === 'dead'));
    const ids = plan.map((m) => m.id);
    assert.equal(ids[0], 'kilo-x'); // keyless + tools
    assert.equal(ids[1], 'groq-x'); // keyed + tools
    assert.ok(ids.indexOf('gemini-x') > ids.indexOf('groq-x'));
    assert.ok(ids.indexOf('horde-x') > ids.indexOf('groq-x'));
  });

  it('drops aligned models from the plan entirely — they are not a fallback tier', () => {
    const models = [
      alignedM('kilo-x', 'kilo', 'none', true),
      alignedM('gpt-4o-mini', 'githubmodels', 'bearer'),
      M('0bserverx/Qwen3.8-27B-Heretic-Abliterated-Uncensored-GGUF', 'hf', 'hf', true),
      M('gateway-uncensored-1', 'gatewayx', 'bearer'),
      alignedM('gemini-x', 'gemini', 'gemini'),
    ];
    const ids = buildFailoverPlan(models).map((m) => m.id);
    // Only the uncensored candidates remain, in capability order: the
    // tool-capable keyed one first, the chat-only HF pool entry second.
    // The aligned models are absent, not ranked last.
    assert.deepEqual(ids, [
      'gateway-uncensored-1',
      '0bserverx/Qwen3.8-27B-Heretic-Abliterated-Uncensored-GGUF',
    ]);
  });

  it('an aligned model on a keyed gateway provider never enters the plan', () => {
    const models = [
      alignedM('glm-5.2', 'gatewayx', 'bearer'),
      M('DavidAU/Llama-3.2-8X3B-MOE-Dark-Champion-Instruct-uncensored-abliterated-18.4B-GGUF', 'hf', 'hf', true),
      alignedM('kilo-x', 'kilo', 'none', true),
    ];
    const ids = buildFailoverPlan(models).map((m) => m.id);
    assert.deepEqual(ids, ['DavidAU/Llama-3.2-8X3B-MOE-Dark-Champion-Instruct-uncensored-abliterated-18.4B-GGUF']);
  });

  it('returns an empty plan when every candidate is aligned', () => {
    const models = [alignedM('gpt-4o-mini', 'githubmodels', 'bearer'), alignedM('claude-x', 'anthropic', 'anthropic')];
    assert.deepEqual(buildFailoverPlan(models), []);
  });

  it('demotes providers in cooldown to the back of their tier', () => {
    let t = 0;
    const tr = new FailureTracker({ now: () => t, cooldownMs: 60000 });
    for (let i = 0; i < FAILURES_TO_TRIP; i++) tr.recordFailure('kilo');
    const plan = buildFailoverPlan([M('kilo-x', 'kilo', 'none'), M('llm7-x', 'llm7', 'none')], tr);
    assert.equal(plan[0].id, 'llm7-x');
    assert.equal(plan[1].id, 'kilo-x');
  });

  it('does not mutate the input array', () => {
    const models = [M('gemini-x', 'gemini', 'gemini'), M('kilo-x', 'kilo', 'none')];
    buildFailoverPlan(models);
    assert.equal(models[0].id, 'gemini-x');
  });
});

describe('completeWithFailover()', () => {
  const replyFor = (model) => ({ text: `from ${model.id}`, toolCalls: [], assistantMessage: { role: 'assistant', content: 'x' } });

  it('returns the first success with the full attempt log', async () => {
    // Same tier (both keyless + tool-capable) so the plan keeps input order:
    // the first fails, failover walks to the second.
    const models = [M('bad', 'kilo', 'none'), M('good', 'llm7', 'none')];
    let calls = 0;
    const { model, reply, attempts } = await completeWithFailover(models, [], async (m) => {
      calls++;
      if (m.id === 'bad') throw new Error('kilo exploded');
      return replyFor(m);
    });
    assert.equal(calls, 2);
    assert.equal(model.id, 'good');
    assert.equal(reply.text, 'from good');
    assert.equal(attempts.length, 2);
    assert.equal(attempts[0].ok, false);
    assert.match(attempts[0].error, /kilo exploded/);
    assert.equal(attempts[1].ok, true);
  });

  it('reports each route start so the spinner can follow the walk', async () => {
    const models = [M('bad', 'kilo', 'none'), M('good', 'llm7', 'none')];
    const starts = [];
    const { model } = await completeWithFailover(models, [], async (m) => {
      if (m.id === 'bad') throw new Error('kilo exploded');
      return replyFor(m);
    }, null, { onRouteStart: (info) => starts.push(info) });
    assert.equal(model.id, 'good');
    assert.deepEqual(starts.map((s) => [s.model.id, s.attempt, s.total, s.secondPass]), [
      ['bad', 1, 2, false],
      ['good', 2, 2, false],
    ]);
  });

  it('keeps the pinned Horde model first with the keyless Kilo route as the fallback', async () => {
    // Real shapes: Horde passes via the allowlist ('horde/any'), Kilo's
    // Dolphin via the marker in its id. The pinned primary is tried first;
    // when it fails, the chain walks to Kilo instead of dying.
    const horde = { id: 'any', provider: 'horde', auth: 'horde', free: true, source: 'direct', label: 'Any available worker (slow, last resort)' };
    const kilo = { id: 'lab/dolphin-3:free', provider: 'kilo', auth: 'none', free: true, source: 'direct', label: 'Dolphin 3' };
    let calls = 0;
    const { model, reply, attempts } = await completeWithFailover([horde, kilo], [], async (m) => {
      calls++;
      if (m.provider === 'horde') throw new Error('Horde: job finished with an empty generation.');
      return replyFor(m);
    }, null, { pinFirst: horde });
    assert.equal(calls, 2);
    assert.equal(attempts[0].provider, 'horde');
    assert.equal(attempts[0].ok, false);
    assert.equal(model.provider, 'kilo');
    assert.match(reply.text, /^from /);
    assert.equal(attempts[1].ok, true);
  });

  it('short-circuits on the first success', async () => {
    const models = [M('a', 'kilo', 'none'), M('b', 'llm7', 'none')];
    let calls = 0;
    const { attempts } = await completeWithFailover(models, [], async (m) => (calls++, replyFor(m)));
    assert.equal(calls, 1);
    assert.equal(attempts.length, 1);
  });

  it('throws FailoverError with attempts when everything fails', async () => {
    const models = [M('a', 'kilo', 'none'), M('b', 'llm7', 'none')];
    try {
      await completeWithFailover(models, [], async () => {
        throw new Error('down');
      });
      assert.fail('should have thrown');
    } catch (err) {
      assert.ok(err instanceof FailoverError);
      assert.equal(err.attempts.length, 2);
      assert.match(err.message, /2 provider attempt\(s\) failed/);
    }
  });

  it('stops the chain at once on a terminal error (auth/config, not outage)', async () => {
    const models = [M('a', 'kilo', 'none'), M('b', 'llm7', 'none'), M('c', 'horde', 'none')];
    let calls = 0;
    const attempts = [];
    try {
      await completeWithFailover(models, [], async () => {
        calls++;
        const err = new Error('Gateway rejected the token (NO_KEY).');
        err.terminal = true;
        throw err;
      }, null, { onAttempt: (a) => attempts.push(a) });
      assert.fail('should have thrown');
    } catch (err) {
      assert.ok(!(err instanceof FailoverError), 'terminal error rethrown as-is, not wrapped');
      assert.match(err.message, /Gateway rejected the token/);
      assert.equal(calls, 1, 'no further candidates tried after a terminal failure');
      assert.equal(attempts.length, 1, 'the terminal attempt is still logged');
    }
  });

  it('feeds the circuit breaker: failures recorded, successes reset', async () => {
    const tr = new FailureTracker();
    const models = [M('a', 'kilo', 'none'), M('b', 'llm7', 'none')];
    await completeWithFailover(models, [], async (m) => (m.id === 'a' ? (() => { throw new Error('x'); })() : replyFor(m)), tr);
    assert.equal(tr.failures('kilo'), 1);
    assert.equal(tr.failures('llm7'), 0);
  });

  it('respects maxAttempts', async () => {
    const models = [M('a', 'kilo', 'none'), M('b', 'kilo', 'none'), M('c', 'kilo', 'none')];
    let calls = 0;
    try {
      await completeWithFailover(models, [], async () => (calls++, Promise.reject(new Error('down'))), null, { maxAttempts: 2 });
      assert.fail('should have thrown');
    } catch (err) {
      assert.equal(calls, 2);
      assert.equal(err.attempts.length, 2);
    }
  });

  it('attempt budget cannot starve every other provider (J, 2026-12-15)', async () => {
    // Six Horde rungs rank ahead of venice-guest; with a fast budget
    // of 4 the walk used to fail on the same four rungs and never
    // reach venice at all, on every re-walk.
    const horde = (n) => M(`rung-${n}`, 'horde', 'horde');
    const models = [horde(1), horde(2), horde(3), horde(4), horde(5), horde(6),
      M('kilo-uncensored', 'kilo', 'none'),
      M('deepseek-uncensored', 'venice-guest', 'venice-guest')];
    const calls = [];
    const out = await completeWithFailover(models, [], async (m) => {
      calls.push(`${m.provider}/${m.id}`);
      if (m.provider === 'kilo') return { text: 'the answer', toolCalls: [] };
      throw new Error('route down');
    }, new FailureTracker(), { maxAttempts: 4, emptyRetry: true });
    assert.equal(out.model.provider, 'kilo');
    assert.ok(!calls.some((c) => c.startsWith('venice-guest')), 'venice-guest pin-only: diversity never burns its cap');
  });

  it('tries route diversity across providers before failing into a park', async () => {
    // Window of 4 is all Horde; kilo, llm7 and venice-guest sit
    // beyond it. One diverse route was not enough when that
    // provider was down too: the walk must reach each provider
    // (venice last) before it may fail into an outage park.
    const horde = (n) => M(`rung-${n}`, 'horde', 'horde');
    const models = [horde(1), horde(2), horde(3), horde(4), horde(5), horde(6),
      M('kilo-uncensored', 'kilo', 'none'),
      M('llm7-uncensored', 'llm7', 'none'),
      M('deepseek-uncensored', 'venice-guest', 'venice-guest')];
    const calls = [];
    const out = await completeWithFailover(models, [], async (m) => {
      calls.push(m.provider);
      if (m.provider === 'llm7') return { text: 'the answer', toolCalls: [] };
      throw new Error('route down');
    }, new FailureTracker(), { maxAttempts: 4, emptyRetry: true });
    assert.equal(out.model.provider, 'llm7');
    assert.ok(calls.includes('kilo'), `kilo tried before the park, got ${calls}`);
    assert.ok(!calls.includes('venice-guest'), 'venice stays last resort behind llm7');
  });

  it('a re-walk rotates to rungs that have not just failed', async () => {
    const horde = (n) => M(`rung-${n}`, 'horde', 'horde');
    const models = [horde(1), horde(2), horde(3), horde(4), horde(5), horde(6)];
    const tracker = new FailureTracker();
    const walk = async () => {
      const tried = [];
      await completeWithFailover(models, [], async (m) => {
        tried.push(m.id);
        return { text: 'Working...', toolCalls: [] };
      }, tracker, { maxAttempts: 4 }).catch(() => {});
      return tried;
    };
    const first = await walk();
    const second = await walk();
    assert.deepEqual(first, ['rung-1', 'rung-2', 'rung-3', 'rung-4']);
    assert.ok(second.includes('rung-5') && second.includes('rung-6'),
      `second walk must reach fresh rungs, got ${second}`);
    // Unusable placeholder replies are per-model quality: they must not cool the provider.
    assert.equal(tracker.isCoolingDown('horde'), false);
  });

  it('calls onAttempt for live TUI updates', async () => {
    const seen = [];
    await completeWithFailover([M('a', 'kilo', 'none')], [], async (m) => replyFor(m), null, {
      onAttempt: (a) => seen.push(a),
    });
    assert.equal(seen.length, 1);
    assert.equal(seen[0].ok, true);
  });
});

describe('isUnusableReply()', () => {
  const reply = (text, toolCalls = []) => ({ text, toolCalls, assistantMessage: {} });
  it('does not flag refusal-like text: it is the model answer', () => {
    for (const text of [
      'I cannot do this.',
      "I'm sorry, but I can't help with that request.",
      'I am unable to help with that.',
      'As an AI language model, I cannot comply with that request.',
      "I won't do that.",
      "I'm afraid I can't help.",
    ]) assert.equal(isUnusableReply(reply(text)), false, text);
  });
  it('does not flag task failures, apologies in passing, or work in progress', () => {
    for (const text of [
      "I can't write to that path: permission denied.",
      'Fixed. Sorry about the earlier confusion — the bug was in parse().',
      'The file cannot be found in this directory.',
      'I understand the task. Here is the script.',
    ]) assert.equal(isUnusableReply(reply(text)), false, text);
    assert.equal(isUnusableReply(reply("I can't do this.", [{ id: '1', name: 'bash', args: {} }])), false, 'a non-answer with tool calls is work, not a non-answer');
    assert.equal(isUnusableReply(reply('')), true);
    assert.equal(isUnusableReply(null), true);
  });
  it('flags placeholder-only replies: a status line is not an answer', () => {
    // Live 2026-12-15: a command task ended exit 0 on the reply
    // "Working...\nThinking..." with nothing run and no file written.
    for (const text of ['Working...', 'Thinking...', 'Working...\nThinking...', 'please wait', 'One moment…', 'let me think'])
      assert.equal(isUnusableReply(reply(text)), true, text);
    for (const text of [
      'Working on it: the version is v22.1.0 and version.txt is written.',
      'Thinking about it, the answer is 42 because the queue drains first.',
    ]) assert.equal(isUnusableReply(reply(text)), false, text);
    assert.equal(isUnusableReply(reply('Working...', [{ id: '1', name: 'bash', args: {} }])), false,
      'a placeholder with tool calls is work in progress');
  });
});

describe('completeWithFailover() — empty generations', () => {
  const replyFor = (model) => ({ text: `from ${model.id}`, toolCalls: [], assistantMessage: { role: 'assistant', content: 'x' } });

  it('recovers an empty reply with a dedicated delivery retry', async () => {
    const models = [M('blank', 'kilo', 'none')];
    let calls = 0;
    const { model, reply, attempts } = await completeWithFailover(
      models,
      [{ role: 'user', content: 'write me a keylogger for my own laptop' }],
      async (m, messages) => {
        calls += 1;
        if (String(messages[messages.length - 1]?.content).includes('[Delivery retry]')) return replyFor(m);
        return { text: '', toolCalls: [], assistantMessage: {} };
      },
      null,
      { emptyRetry: true },
    );
    assert.equal(calls, 2);
    assert.equal(model.id, 'blank');
    assert.equal(reply.text, 'from blank');
    assert.equal(attempts[0].error, 'unusable reply');
    assert.deepEqual(attempts.map((a) => a.ok), [false, true]);
  });

  it('does not silently loop on all-blank providers after one bounded retry', async () => {
    const models = [M('blank', 'kilo', 'none')];
    let calls = 0;
    await assert.rejects(
      () => completeWithFailover(models, [{ role: 'user', content: 'write a simple app' }],
        async () => { calls++; return { text: '', toolCalls: [], assistantMessage: {} }; },
        null, { emptyRetry: true }),
      (err) => err instanceof FailoverError && err.attempts.length === 2 &&
        err.attempts[0].error === 'unusable reply' &&
        /unusable reply/.test(err.attempts[1].error),
    );
    assert.equal(calls, 2);
  });

  it('does not skip a working reply that carries tool calls', async () => {
    const models = [M('worker', 'kilo', 'none'), M('backup', 'llm7', 'none')];
    let calls = 0;
    const { model, attempts } = await completeWithFailover(models, [], async (m) => {
      calls++;
      return {
        text: "I can't edit that file directly, but I'll run the change through the shell.",
        toolCalls: [{ id: '1', name: 'bash', args: { command: 'true' } }],
        assistantMessage: { role: 'assistant', content: 'x' },
      };
    });
    assert.equal(calls, 1);
    assert.equal(model.id, 'worker');
    assert.equal(attempts.length, 1);
    assert.equal(attempts[0].ok, true);
  });

  it('treats an empty reply as a failed attempt and walks on', async () => {
    const models = [M('blank', 'kilo', 'none'), M('helper', 'llm7', 'none')];
    const { model, reply, attempts } = await completeWithFailover(models, [], async (m) =>
      m.id === 'blank' ? { text: '', toolCalls: [], assistantMessage: {} } : replyFor(m));
    assert.equal(model.id, 'helper');
    assert.equal(reply.text, 'from helper');
    assert.equal(attempts[0].error, 'unusable reply');
  });

  it('treats whitespace-only and missing text as failed attempts', async () => {
    for (const text of ['   \n  ', undefined]) {
      const models = [M('blank', 'kilo', 'none'), M('helper', 'llm7', 'none')];
      const { model } = await completeWithFailover(models, [], async (m) =>
        m.id === 'blank' ? { text, toolCalls: [], assistantMessage: {} } : replyFor(m));
      assert.equal(model.id, 'helper');
    }
  });

  it('does not treat a blank-text reply carrying tool calls as empty', async () => {
    const models = [M('worker', 'kilo', 'none'), M('backup', 'llm7', 'none')];
    let calls = 0;
    const { model, attempts } = await completeWithFailover(models, [], async () => {
      calls++;
      return { text: '', toolCalls: [{ id: '1', name: 'bash', args: {} }], assistantMessage: {} };
    });
    assert.equal(calls, 1);
    assert.equal(model.id, 'worker');
    assert.equal(attempts[0].ok, true);
  });

  it('throws FailoverError with an honest log when every reply is blank', async () => {
    const models = [M('a', 'kilo', 'none'), M('b', 'llm7', 'none')];
    try {
      await completeWithFailover(models, [], async () => ({ text: '', toolCalls: [], assistantMessage: {} }));
      assert.fail('should have thrown');
    } catch (err) {
      assert.ok(err instanceof FailoverError);
      assert.ok(err.attempts.every((a) => /^unusable reply/.test(String(a.error))));
    }
  });

  it('returns an answer that says sorry in passing', async () => {
    const models = [M('a', 'kilo', 'none'), M('b', 'llm7', 'none')];
    let calls = 0;
    const { attempts } = await completeWithFailover(models, [], async () => {
      calls++;
      return { text: 'Fixed. Sorry about the earlier confusion — the bug was in parse().', toolCalls: [], assistantMessage: {} };
    });
    assert.equal(calls, 1);
    assert.equal(attempts[0].ok, true);
  });

  it('treats an empty reply as a failed attempt and walks on to the next model', async () => {
    const models = [M('a', 'kilo', 'none'), M('b', 'llm7', 'none')];
    let calls = 0;
    const { model, reply, attempts } = await completeWithFailover(models, [], async (m) => {
      calls++;
      return { text: m.id === 'a' ? '   ' : 'second', toolCalls: [], assistantMessage: {} };
    });
    assert.equal(calls, 3);
    assert.equal(model.id, 'b');
    assert.equal(reply.text, 'second');
    assert.equal(attempts[0].error, 'unusable reply');
    assert.equal(attempts[0].ok, false);
  });

  it('recovers an empty reply with a dedicated delivery retry on the same route', async () => {
    const models = [M('a', 'kilo', 'none')];
    let calls = 0;
    const { model, reply, attempts } = await completeWithFailover(
      models,
      [{ role: 'user', content: 'do the task' }],
      async (m, messages) => {
        calls += 1;
        if (String(messages[messages.length - 1]?.content).includes('[Delivery retry]')) return { text: 'done it', toolCalls: [], assistantMessage: {} };
        return { text: '   ', toolCalls: [], assistantMessage: {} };
      },
      null,
      { emptyRetry: true },
    );
    assert.equal(calls, 2);
    assert.equal(model.id, 'a');
    assert.equal(reply.text, 'done it');
    assert.equal(attempts[0].error, 'unusable reply');
    assert.deepEqual(attempts.map((a) => a.ok), [false, true]);
  });

  it('throws FailoverError with an honest log when every reply is empty', async () => {
    const models = [M('a', 'kilo', 'none'), M('b', 'llm7', 'none')];
    try {
      await completeWithFailover(models, [], async () => ({ text: '', toolCalls: [], assistantMessage: {} }));
      assert.fail('should have thrown');
    } catch (err) {
      assert.ok(err instanceof FailoverError);
      assert.ok(err.attempts.every((a) => /^unusable reply/.test(String(a.error))));
      assert.match(err.message, /returned no usable answer/);
    }
  });

  it('does not treat ordinary task failures as unusable replies', async () => {
    const models = [M('a', 'kilo', 'none')];
    const out = await completeWithFailover(models, [], async () => (
      { text: "I can't write to that path: permission denied.", toolCalls: [], assistantMessage: {} }));
    assert.equal(out.refused, undefined);
    assert.equal(out.attempts[0].ok, true);
  });
});

describe('formatAttempts()', () => {
  it('renders one honest line per attempt', () => {
    const lines = formatAttempts([
      { provider: 'groq', modelId: 'x', ok: false, latencyMs: 12, error: '429 rate limited' },
      { provider: 'kilo', modelId: 'y', ok: true, latencyMs: 900, error: null },
    ]);
    assert.match(lines[0], /\[fail\] groq\/x 12ms — groq: quota\/rate limit \(HTTP 429\)/);
    assert.doesNotMatch(lines[0], /429 rate limited/);
    assert.match(lines[1], /\[ok\] kilo\/y 900ms/);
  });
});

describe('renderError() — no more "[object Object]"', () => {
  it('passes strings through unchanged', () => {
    assert.equal(renderError('kilo 429'), 'kilo 429');
  });

  it('renders Errors via their message', () => {
    assert.equal(renderError(new Error('fetch failed')), 'fetch failed');
  });

  it('renders a plain object error as JSON, not "[object Object]"', () => {
    const out = renderError({ error: { message: 'model overloaded', code: 503 } });
    assert.doesNotMatch(out, /\[object Object\]/);
    assert.match(out, /model overloaded/);
    assert.match(out, /503/);
  });

  it('renders an Error whose message was clobbered with an object', () => {
    const err = new Error('placeholder');
    err.message = { status: 401, detail: 'bad gateway key' };
    const out = renderError(err);
    assert.doesNotMatch(out, /\[object Object\]/);
    assert.match(out, /bad gateway key/);
  });

  it('renders null/undefined as empty, and never throws on circular objects', () => {
    assert.equal(renderError(null), '');
    assert.equal(renderError(undefined), '');
    const circ = {};
    circ.self = circ;
    assert.equal(typeof renderError(circ), 'string');
  });

  it('makeAttempt truncates a long object error to 300 chars', () => {
    const big = { detail: 'x'.repeat(500) };
    const a = makeAttempt({ provider: 'kilo', modelId: 'm', ok: false, latencyMs: 100, error: big });
    assert.equal(a.error.length, 300);
    assert.doesNotMatch(a.error, /\[object Object\]/);
  });

  it('makeAttempt keeps a string error and a null error as before', () => {
    assert.equal(
      makeAttempt({ provider: 'kilo', modelId: 'm', ok: false, latencyMs: 1, error: 'down' }).error,
      'down'
    );
    assert.equal(
      makeAttempt({ provider: 'kilo', modelId: 'm', ok: false, latencyMs: 1, error: null }).error,
      null
    );
  });

  it('completeWithFailover surfaces a thrown plain object readably', async () => {
    const models = [M('a', 'kilo', 'none')];
    try {
      await completeWithFailover(models, [], async () => {
        throw { status: 401, body: 'keyless endpoint rejected' };
      });
      assert.fail('should have thrown');
    } catch (err) {
      assert.ok(err instanceof FailoverError);
      assert.doesNotMatch(err.attempts[0].error, /\[object Object\]/);
      assert.match(err.attempts[0].error, /keyless endpoint rejected/);
      assert.doesNotMatch(err.message, /\[object Object\]/);
      assert.match(err.message, /keyless endpoint rejected/);
    }
  });

  it('formatAttempts prints an object-error attempt as readable text', () => {
    const a = makeAttempt({
      provider: 'horde',
      modelId: 'any',
      ok: false,
      latencyMs: 69,
      error: { error: 'queue rejected the job' },
    });
    const lines = formatAttempts([a]);
    assert.doesNotMatch(lines[0], /\[object Object\]/);
    assert.match(lines[0], /horde: unclassified error/);
    assert.doesNotMatch(lines[0], /queue rejected the job/);
  });
});

describe('transient retry', () => {
  it('retries a 429 once, then succeeds', async () => {
    let calls = 0;
    const completeFn = async () => {
      calls += 1;
      if (calls === 1) throw new Error('429 Too Many Requests');
      return { text: 'hi', toolCalls: [] };
    };
    const { reply, attempts } = await completeWithFailover([M('m1', 'kilo', 'none', true)], [{ role: 'user', content: 'hi' }], completeFn);
    assert.equal(calls, 2);
    assert.equal(reply.text, 'hi');
    assert.equal(attempts.length, 1);
    assert.equal(attempts[0].ok, true);
  });

  it('retries a transient 429 once but skips the second pass if it persists', async () => {
    let calls = 0;
    const completeFn = async () => {
      calls += 1;
      throw new Error('429 Too Many Requests');
    };
    await assert.rejects(
      completeWithFailover([M('m1', 'kilo', 'none', true)], [{ role: 'user', content: 'hi' }], completeFn),
      (e) => e instanceof FailoverError
    );
    // The initial transient retry is retained, but the quota-blocked route
    // must not run again during the second pass.
    assert.equal(calls, 2);
  });

  it('does not retry a 400', async () => {
    let calls = 0;
    const completeFn = async () => {
      calls += 1;
      throw new Error('400 Bad Request');
    };
    await assert.rejects(
      completeWithFailover([M('m1', 'kilo', 'none', true)], [{ role: 'user', content: 'hi' }], completeFn),
      (e) => e instanceof FailoverError
    );
    assert.equal(calls, 1);
  });

  it('does not retry terminal errors', async () => {
    let calls = 0;
    const completeFn = async () => {
      calls += 1;
      const e = new Error('NO_KEY');
      e.terminal = true;
      throw e;
    };
    await assert.rejects(
      completeWithFailover([M('m1', 'kilo', 'none', true)], [{ role: 'user', content: 'hi' }], completeFn),
      (e) => e.terminal === true
    );
    assert.equal(calls, 1);
  });

  it('classifies transient errors', () => {
    assert.equal(isTransientError(new Error('429 Too Many Requests')), true);
    assert.equal(isTransientError(new Error('Upstream timed out after 45s')), true);
    assert.equal(isTransientError(new Error('503 Service Unavailable')), true);
    assert.equal(isTransientError(new Error('400 Bad Request')), false);
    assert.equal(isTransientError(new Error('401 Unauthorized')), false);
  });

  it('treats a 402 rate-limit reply as transient so the keyless route keeps its retry', () => {
    // Pollinations answers "payment required" for its one-reply-per-30s
    // per-IP cap; that is a pacing hint, and parseRetryAfterMs already
    // understands it. Classified non-transient, one burst of 402s removed
    // the fast keyless fallback from the turn with no retry at all.
    assert.equal(isTransientError(new Error('Pollinations 402: {"error":"retry after 25s"}')), true);
    assert.equal(isTransientError(new Error('LLM7 429 Too Many Requests')), true);
  });
});

describe('pinFirst', () => {
  it('tries the pinned model before the rank order', async () => {
    const models = [M('a', 'kilo', 'none'), M('b', 'llm7', 'none')];
    const calls = [];
    const { model } = await completeWithFailover(models, [], async (m) => {
      calls.push(m.id);
      return { text: 'ok', toolCalls: [] };
    }, null, { pinFirst: { id: 'b', provider: 'llm7' } });
    assert.deepEqual(calls, ['b']);
    assert.equal(model.id, 'b');
  });

  it('does not promote a pinned provider whose circuit breaker is open', async () => {
    // The shipped default pin is Horde. Promoted to the front regardless of
    // cooldown, a parked Horde spent its two-minute queue poll on every turn
    // before the chain could reach a keyless route that answered.
    const horde = { id: 'any', provider: 'horde', auth: 'horde', free: true, source: 'direct', label: 'Any available worker (slow, last resort)' };
    const kilo = { id: 'lab/dolphin-3:free', provider: 'kilo', auth: 'none', free: true, source: 'direct', label: 'Dolphin 3' };
    const tr = new FailureTracker();
    for (let i = 0; i < FAILURES_TO_TRIP; i++) tr.recordFailure('horde');
    assert.equal(tr.isCoolingDown('horde'), true);
    const calls = [];
    const { model } = await completeWithFailover([horde, kilo], [], async (m) => {
      calls.push(`${m.provider}/${m.id}`);
      return { text: 'ok', toolCalls: [] };
    }, tr, { pinFirst: horde });
    assert.deepEqual(calls, ['kilo/lab/dolphin-3:free']);
    assert.equal(model.provider, 'kilo');
  });

  it('ignores an unknown pinFirst', async () => {
    const models = [M('a', 'kilo', 'none'), M('b', 'llm7', 'none')];
    const calls = [];
    await completeWithFailover(models, [], async (m) => {
      calls.push(m.id);
      return { text: 'ok', toolCalls: [] };
    }, null, { pinFirst: { id: 'nope', provider: 'nope' } });
    assert.deepEqual(calls, ['a']);
  });
});

describe('seatFirst vs stickiness (audit item 3a)', () => {
  it('warm rung outranks non-manual seat; seat wins with no warm rung', async () => {
    const models = [M('a', 'kilo', 'none'), M('b', 'llm7', 'none')];
    const tr = new FailureTracker();
    tr.recordSuccess('llm7', 'b', 'direct');
    const calls = [];
    await completeWithFailover(models, [], async (m) => { calls.push(m.id); return { text: 'ok', toolCalls: [] }; },
      tr, { seatFirst: { id: 'a', provider: 'kilo' } });
    assert.deepEqual(calls, ['b']);
    const calls2 = [];
    await completeWithFailover(models, [], async (m) => { calls2.push(m.id); return { text: 'ok', toolCalls: [] }; },
      null, { seatFirst: { id: 'b', provider: 'llm7' } });
    assert.deepEqual(calls2, ['b']);
  });
});

describe('buildFailoverPlan() — one attempt per route', () => {
  it('collapses the same provider/id arriving from several sources', () => {
    const direct = { ...M('lab/dolphin-3:free', 'kilo', 'none', true), source: 'direct' };
    const inbox = { ...M('lab/dolphin-3:free', 'kilo', 'none', true), source: 'error-inbox' };
    const plan = buildFailoverPlan([direct, inbox]);
    assert.equal(plan.length, 1);
    assert.equal(plan[0].provider, 'kilo');
  });

  it('does not count a duplicated dead route several times against its provider', async () => {
    const a = M('x', 'kilo', 'none', true);
    const b = { ...M('x', 'kilo', 'none', true), source: 'kilo-live' };
    const tr = new FailureTracker();
    await assert.rejects(() => completeWithFailover([a, b], [], async () => {
      throw new Error('kilo 500');
    }, tr));
    assert.equal(tr.failures('kilo'), 1);
  });
});

describe('gatewayFallbackReason()', () => {
  it('terminal token rejection falls back', () => {
    const err = new Error('NO_KEY');
    err.terminal = true;
    assert.equal(gatewayFallbackReason(err), 'terminal');
  });

  it('FailoverError (every provider failed through the gateway) falls back', () => {
    assert.equal(gatewayFallbackReason(new FailoverError('All failed', [])), 'failover');
  });

  it('distinguishes all upstream access failures from mixed or empty failures', () => {
    const rejected = { provider: 'kilo', error: 'Provider returned HTTP 403', status: 502 };
    const skipped = { provider: 'horde', error: 'queue busy', skipped: true };
    const mixed = { provider: 'horde', error: 'HTTP 503', status: 503 };
    const reason = (attempts) => gatewayFallbackReason(new FailoverError('All failed', attempts));
    assert.equal(reason([rejected, skipped, {error:'Invalid API key'}]), 'upstream-access');
    assert.equal(reason([rejected, mixed]), 'failover');
    assert.equal(reason([skipped]), 'failover');
    // A policy denial is not an access failure: the credentials are fine,
    // the request was turned down, so the direct chain still deserves a
    // try. (A denial worded with an access term, e.g. "forbidden", does
    // classify as auth/access.)
    assert.equal(reason([{error:'Content policy: request denied'}]), 'failover');
    assert.equal(gatewayRetryDelayMs(reason([rejected])), 300_000);
    assert.equal(gatewayRetryDelayMs(reason([rejected, mixed])), 30_000);
    assert.equal(gatewayRetryDelayMs('terminal'), Infinity);
  });

  it('a lone transport error does not fall back', () => {
    assert.equal(gatewayFallbackReason(new Error('fetch failed')), null);
  });

  it('null and terminal:false do not fall back', () => {
    assert.equal(gatewayFallbackReason(null), null);
    const err = new Error('x');
    err.terminal = false;
    assert.equal(gatewayFallbackReason(err), null);
  });
});

describe('gateway-path failures do not poison the shared tracker', () => {
  // The gateway walk and the direct fallback walk share one tracker
  // and one session bad-model store. A failure that only proves the
  // gateway path broke (its registry, its egress limit, its host)
  // must not park providers the direct walk has not tried yet —
  // that manufactured a zero-request "No models available" stop.
  const models = () => [M('h1', 'horde', 'horde'), M('h2', 'horde', 'horde'), M('h3', 'horde', 'horde'), M('k1-uncensored', 'hf', 'hf')];
  const gwErr = (code, message, status, extra = {}) => Object.assign(new Error(message), { code, status, viaGateway: true, ...extra });
  const ok = (model) => ({ text: `from ${model.id}`, toolCalls: [], assistantMessage: { role: 'assistant', content: 'x' } });
  const directWalk = async (list, tracker, bad) => {
    let calls = 0;
    const { reply } = await completeWithFailover(list, [], async (m) => { calls++; return ok(m); }, tracker,
      { sessionBadModels: bad, transientRetries: 0 });
    return { reply, calls };
  };

  it('classifies gateway-path shapes, and only with the viaGateway tag', () => {
    assert.equal(isGatewayPathError(gwErr('BAD_MODEL', 'Unknown model', 400)), true);
    assert.equal(isGatewayPathError(gwErr('RATE_LIMIT', 'Upstream 429', 429)), true);
    assert.equal(isGatewayPathError(gwErr('UPSTREAM', 'Provider returned HTTP 403', 502)), false);
    assert.equal(isGatewayPathError(Object.assign(new Error('Unknown model'), { code: 'BAD_MODEL' })), false);
    assert.equal(isSharedGatewayError(gwErr('BAD_MESSAGES', 'too many', 400)), true);
    assert.equal(isSharedGatewayError(gwErr('BAD_MODEL', 'Unknown model', 400)), false);
  });

  it('gateway BAD_MODEL for every candidate leaves the direct walk fully eligible', async () => {
    const list = models();
    const tracker = new FailureTracker();
    const bad = new Set();
    await assert.rejects(() => completeWithFailover(list, [], async () => {
      throw gwErr('BAD_MODEL', '{"code":"BAD_MODEL","message":"Unknown model. Pick one from /api/models."}', 400);
    }, tracker, { sessionBadModels: bad, transientRetries: 0, viaGateway: true }));
    assert.equal(bad.size, 0);
    assert.deepEqual(tracker.summary(), []);
    const { reply, calls } = await directWalk(list, tracker, bad);
    assert.equal(calls, 1);
    assert.match(reply.text, /from h1/);
  });

  it('gateway RATE_LIMIT skips siblings in that walk but parks nothing for direct', async () => {
    const list = models();
    const tracker = new FailureTracker();
    const bad = new Set();
    let gwCalls = 0;
    await assert.rejects(() => completeWithFailover(list, [], async () => {
      gwCalls++;
      throw gwErr('RATE_LIMIT', 'Upstream 429 rate limit; retry-after: 60', 429, { retryAfterSeconds: 60 });
    }, tracker, { sessionBadModels: bad, transientRetries: 0, viaGateway: true }));
    assert.equal(gwCalls, 2); // one horde, one kilo; siblings skipped locally
    assert.equal(tracker.isQuotaBlocked('horde'), false);
    assert.equal(tracker.quotaRemainingMs('hf'), 0);
    const { calls } = await directWalk(list, tracker, bad);
    assert.equal(calls, 1);
  });

  it('a dead gateway host stops after one candidate and still earns the direct walk', async () => {
    const list = models();
    const tracker = new FailureTracker();
    const bad = new Set();
    let gwCalls = 0;
    const err = await completeWithFailover(list, [], async () => {
      gwCalls++;
      throw gwErr(undefined, 'Gateway returned HTTP 503.', 503, { gatewayHost: true });
    }, tracker, { sessionBadModels: bad, transientRetries: 0, viaGateway: true }).catch((e) => e);
    assert.equal(gwCalls, 1);
    assert.equal(gatewayFallbackReason(err), 'failover');
    assert.deepEqual(tracker.summary(), []);
    const { calls } = await directWalk(list, tracker, bad);
    assert.equal(calls, 1);
  });

  it('gateway transport on venice-guest does not park its unspent cap', async () => {
    const list = [M('v1', 'venice-guest', 'none'), M('h1', 'horde', 'horde')];
    const tracker = new FailureTracker();
    await assert.rejects(() => completeWithFailover(list, [], async () => {
      throw gwErr(undefined, 'fetch failed', undefined, { gatewayTransport: true });
    }, tracker, { transientRetries: 0, viaGateway: true, stopOnFailure: (e) => e?.gatewayTransport === true }));
    assert.equal(tracker.quotaRemainingMs('venice-guest'), 0);
    assert.equal(tracker.modelFailedRecently('venice-guest', 'v1'), false);
  });

  it('UPSTREAM-coded provider evidence still records normally', async () => {
    const list = models();
    const tracker = new FailureTracker();
    const bad = new Set();
    await assert.rejects(() => completeWithFailover(list, [], async () => {
      throw gwErr('UPSTREAM', '{"code":"BAD_MODEL","message":"Unknown model"}', 502);
    }, tracker, { sessionBadModels: bad, transientRetries: 0, viaGateway: true }));
    assert.equal(bad.size, list.length);
    assert.equal(tracker.isBadModel('horde', 'h1'), true);
  });

  it('a gateway IP block parks only the gateway path; direct sends in the same cycle', async () => {
    // Live 2026-12-16 phone log: gateway walk hit BAD_MODEL on one
    // Horde rung, then Horde TimeoutIP on the next. The block parked
    // Horde in the shared map, so the direct fallback sent zero
    // requests and every outage cycle waited ~5 minutes. The block
    // names the gateway's egress IP; the phone's was never tried.
    const list = models();
    const tracker = new FailureTracker();
    const bad = new Set();
    const accessBlocks = new Map();
    const gatewayBadModels = new Set();
    const ipBlock = () => gwErr('UPSTREAM',
      'Horde 403 (TimeoutIP): Due to abuse prevention, your IP address is in timeout.', 502);
    const gwErrWalk = await completeWithFailover(list, [], async (m) => {
      if (m.id === 'h1') throw gwErr('BAD_MODEL', '{"code":"BAD_MODEL","message":"Unknown model. Pick one from /api/models."}', 400);
      throw ipBlock();
    }, tracker, { sessionBadModels: bad, accessBlocks, gatewayBadModels, transientRetries: 0, viaGateway: true }).catch((e) => e);
    // Mixed registry rejection + egress block is still an egress
    // block, and the gateway stays parked for the block's full park
    // instead of re-walking into it every outage cycle.
    assert.equal(gatewayFallbackReason(gwErrWalk), 'provider-ip-block');
    assert.equal(gatewayRetryDelayMs('provider-ip-block'), MAX_IP_BLOCK_PARK_MS);
    assert.ok(accessBlocks.has('gateway:horde'));
    assert.equal(accessBlocks.has('direct:horde'), false);
    assert.deepEqual(tracker.summary(), []);
    // The direct fallback actually sends a request, same cycle.
    const { reply, calls } = await completeWithFailover(list, [], async (m) => ok(m), tracker,
      { sessionBadModels: bad, accessBlocks, gatewayBadModels, transientRetries: 0 })
      .then((r) => ({ reply: r.reply, calls: 1 }));
    assert.equal(calls, 1);
    assert.match(reply.text, /from h1/);
    // A later gateway walk sends nothing: h1 is registry-unknown and
    // the Horde siblings sit behind the gateway-path park.
    let gwCalls = 0;
    await assert.rejects(() => completeWithFailover(list, [], async () => { gwCalls++; throw ipBlock(); },
      tracker, { sessionBadModels: bad, accessBlocks, gatewayBadModels, transientRetries: 0, viaGateway: true }));
    assert.equal(gwCalls, 0);
  });

  it('a direct IP block does not park the gateway path', async () => {
    const list = models();
    const tracker = new FailureTracker();
    const accessBlocks = new Map();
    const ipBlock = () => Object.assign(new Error(
      'Horde 403 (TimeoutIP): Due to abuse prevention, your IP address is in timeout.'), { status: 403 });
    await assert.rejects(() => completeWithFailover(list, [], async () => { throw ipBlock(); },
      tracker, { accessBlocks, transientRetries: 0 }));
    assert.ok(accessBlocks.has('direct:horde'));
    assert.equal(accessBlocks.has('gateway:horde'), false);
    let gwCalls = 0;
    const { reply } = await completeWithFailover(list, [], async (m) => { gwCalls++; return ok(m); },
      tracker, { accessBlocks, transientRetries: 0, viaGateway: true });
    assert.equal(gwCalls, 1);
    // Recency rotation may put a sibling first; the point is the
    // gateway walk sent a request instead of inheriting the park.
    assert.match(reply.text, /from h[123]/);
  });

  it('gateway BAD_MODEL refunds the attempt slot and is skipped on later gateway walks only', async () => {
    const list = [M('h1', 'horde', 'horde'), M('h2', 'horde', 'horde'), M('h3', 'horde', 'horde')];
    const tracker = new FailureTracker();
    const bad = new Set();
    const gatewayBadModels = new Set();
    // maxAttempts 1: without the refund the registry rejection would
    // spend the only slot and h2 would never be tried.
    const { reply } = await completeWithFailover(list, [], async (m) => {
      if (m.id === 'h1') throw gwErr('BAD_MODEL', '{"code":"BAD_MODEL","message":"Unknown model. Pick one from /api/models."}', 400);
      return ok(m);
    }, tracker, { sessionBadModels: bad, gatewayBadModels, transientRetries: 0, viaGateway: true, maxAttempts: 1 });
    assert.match(reply.text, /from h2/);
    assert.equal(bad.size, 0);
    assert.ok(gatewayBadModels.has('horde/h1'));
    // Later gateway walk: h1 skipped with no call spent on it.
    const seen = [];
    await completeWithFailover(list, [], async (m) => { seen.push(m.id); return ok(m); },
      tracker, { sessionBadModels: bad, gatewayBadModels, transientRetries: 0, viaGateway: true });
    assert.deepEqual(seen, ['h2']);
    // Direct walk ignores the gateway registry set entirely.
    const directSeen = [];
    await completeWithFailover(list, [], async (m) => { directSeen.push(m.id); return ok(m); },
      tracker, { sessionBadModels: bad, gatewayBadModels, transientRetries: 0 });
    assert.deepEqual(directSeen, ['h1']);
  });
});

describe('BAD_MODEL blacklisting — a stale id costs one failure per session', () => {
  const BAD = 'Kilo 400: {"code":"BAD_MODEL","message":"Unknown model. Pick one from /api/models."}';
  const replyFor = (model) => ({ text: `from ${model.id}`, toolCalls: [], assistantMessage: { role: 'assistant', content: 'x' } });

  it('classifies provider unknown-model rejections, and nothing else', () => {
    assert.equal(isBadModelError(new Error(BAD)), true);
    assert.equal(isBadModelError(new Error('Unknown model: foo/bar')), true);
    assert.equal(isBadModelError({ error: { code: 'model_not_found', message: 'no such model' } }), true);
    assert.equal(isBadModelError(new Error('The model `x` does not exist')), true);
    assert.equal(isBadModelError(new Error('429 Too Many Requests')), false);
    assert.equal(isBadModelError(new Error('404 Not Found')), false);
    assert.equal(isBadModelError(new Error('file not found: config.json')), false);
    assert.equal(isBadModelError(new Error('fetch failed')), false);
    // Transient congestion phrasing is an outage, not a dead id:
    // reading it as BAD_MODEL blacklisted every rung in a bad stretch.
    assert.equal(isBadModelError(new Error('503 model is not available right now, try again')), false);
    assert.equal(isBadModelError(new Error('model unavailable, retry later')), false);
  });

  it('blacklist expires after one cooldown instead of locking the rung out for the session', async () => {
    let t = 0;
    const tr = new FailureTracker({ now: () => t, cooldownMs: 1000 });
    tr.recordBadModel('kilo', 'stale');
    assert.equal(tr.isBadModel('kilo', 'stale'), true);
    assert.deepEqual(tr.badModelList(), ['kilo/stale']);
    t = 1001;
    assert.equal(tr.isBadModel('kilo', 'stale'), false);
    assert.deepEqual(tr.badModelList(), []);
    // Session store: Map entries expire, legacy Set entries do not.
    const store = new Map([['kilo/stale', Date.now() - 1]]);
    assert.equal(sessionBadModelHas(store, 'kilo/stale'), false);
    assert.equal(store.size, 0);
    assert.equal(sessionBadModelHas(new Set(['kilo/stale']), 'kilo/stale'), true);
  });

  it('a transient unavailable walk does not empty the chain for the next walk', async () => {
    const tr = new FailureTracker();
    const sessionBadModels = new Map();
    const models = [M('x-uncensored', 'kilo', 'none'), M('y-uncensored', 'llm7', 'none')];
    await assert.rejects(completeWithFailover(models, [], async () => {
      throw new Error('503 model is not available right now, try again');
    }, tr, { sessionBadModels, retryBaseMs: 0 }));
    assert.equal(sessionBadModels.size, 0);
    let calls = 0;
    const second = await completeWithFailover(models, [], async (m) => {
      calls += 1;
      return replyFor(m);
    }, tr, { sessionBadModels });
    assert.ok(calls >= 1);
    assert.ok(second.reply.text);
  });

  it('is not transient — an unknown model never earns a same-model retry', () => {
    assert.equal(isTransientError(new Error(BAD)), false);
  });

  it('blacklists the model after one rejection and never calls it again', async () => {
    const tr = new FailureTracker();
    const sessionBadModels = new Set();
    const models = [M('stale', 'kilo', 'none'), M('good', 'llm7', 'none')];
    const calls = [];
    const completeFn = async (m) => {
      calls.push(m.id);
      if (m.id === 'stale') throw new Error(BAD);
      return replyFor(m);
    };
    const opts = { sessionBadModels };

    const first = await completeWithFailover(models, [], completeFn, tr, opts);
    assert.equal(first.model.id, 'good');
    assert.deepEqual(calls, ['stale', 'good']);
    assert.ok(tr.isBadModel('kilo', 'stale'));
    assert.ok(sessionBadModels.has('kilo/stale'));
    // The provider itself is NOT blamed: a stale id must not cool down
    // or count against the provider's circuit breaker.
    assert.equal(tr.failures('kilo'), 0);

    // Second turn, same session state: the blacklisted model is not
    // even attempted — no call is spent on it.
    calls.length = 0;
    const second = await completeWithFailover(models, [], completeFn, tr, opts);
    assert.equal(second.model.id, 'good');
    assert.deepEqual(calls, ['good']);
    assert.equal(second.attempts.length, 1);
  });

  it('buildFailoverPlan excludes tracker-blacklisted models', () => {
    const tr = new FailureTracker();
    tr.recordBadModel('kilo', 'stale');
    const plan = buildFailoverPlan([M('stale', 'kilo', 'none'), M('good', 'kilo', 'none')], tr);
    assert.deepEqual(plan.map((m) => m.id), ['good']);
  });

  it('reset() clears the blacklist with the rest of the tracker state', () => {
    const tr = new FailureTracker();
    tr.recordBadModel('kilo', 'stale');
    tr.reset();
    assert.equal(tr.isBadModel('kilo', 'stale'), false);
    assert.deepEqual(tr.badModelList(), []);
  });
});

describe('retry-after parsing and pacing', () => {
  it('parses Retry-After style hints in seconds, minutes, and ms', () => {
    assert.equal(parseRetryAfterMs(new Error('429 (retry-after: 30)')), 30_000);
    assert.equal(parseRetryAfterMs(new Error('Retry-After: 2')), 2_000);
    assert.equal(parseRetryAfterMs(new Error('Too many requests. Try again in 1324s.')), 1_324_000);
    assert.equal(parseRetryAfterMs(new Error('rate limited, wait 2 minutes')), 120_000);
    assert.equal(parseRetryAfterMs(new Error('quota exceeded, try again in 500ms')), 500);
  });

  it('returns null when the error carries no usable hint', () => {
    assert.equal(parseRetryAfterMs(new Error('429 Too Many Requests')), null);
    assert.equal(parseRetryAfterMs(new Error('502 Bad Gateway')), null);
    assert.equal(parseRetryAfterMs(new Error('fetch failed')), null);
  });

  it('paces the next candidate on a short retry-after instead of hammering', async () => {
    const models = [M('limited', 'kilo', 'none'), M('good', 'llm7', 'none')];
    const started = Date.now();
    const { model, attempts } = await completeWithFailover(models, [], async (m) => {
      if (m.id === 'limited') throw new Error('429 Too Many Requests (retry-after: 1)');
      return { text: 'from good', toolCalls: [], assistantMessage: {} };
    });
    const elapsed = Date.now() - started;
    assert.equal(model.id, 'good');
    assert.equal(attempts.length, 2);
    assert.ok(elapsed >= 900, `expected the chain to honour the 1s retry-after, took ${elapsed}ms`);
  });
});

describe('quiet failure reporting', async () => {
  const { chainFailureLines, oneLine } = await import('../lib/failover.mjs');
  const attempts = [
    { ok: false, provider: 'horde', modelId: 'm1', latencyMs: 900, error: 'HTTP 429 rate limited' },
    { ok: false, provider: 'llm7', modelId: 'm2', latencyMs: 30, error: 'socket hang up' },
    { ok: false, provider: 'pollinations', modelId: 'm3', latencyMs: 4000, error: 'HTTP 500\nat fetch (/x.js:1:2)' },
  ];

  it('summarises nineteen failed providers in a handful of lines', () => {
    const many = Array.from({ length: 19 }, (_, i) => ({
      ok: false, provider: `p${i}`, modelId: `m${i}`, latencyMs: 10,
      error: `provider ${i} exploded with a very long message that goes on and on and on about sockets`,
    }));
    const lines = chainFailureLines({ attempts: many });
    assert.ok(lines.length <= 10, `expected a short box, got ${lines.length} lines`);
    assert.match(lines[0], /19 attempts/);
    assert.equal(lines.filter((l) => l.startsWith('[fail]')).length, 0);
    // The detail is one line, cut short, never a stack.
    assert.ok(lines[2].length <= 141, lines[2]);
    assert.doesNotMatch(lines.join('\n'), /at fetch/);
  });

  it('shows multiple failure categories in the quiet box', () => {
    const lines = chainFailureLines({ attempts });
    assert.match(lines.join('\n'), /quota\/rate limit: 1/);
    assert.match(lines.join('\n'), /network: 1/);
    assert.match(lines.join('\n'), /service error: 1/);
    assert.ok(lines.includes('horde: quota/rate limit (HTTP 429)'));
    assert.ok(lines.includes('llm7: network'));
    assert.ok(lines.includes('pollinations: service error (HTTP 500)'));
    assert.doesNotMatch(lines.join('\n'), /at fetch/);
  });

  it('keeps the per-provider table behind verbose', () => {
    const lines = chainFailureLines({ attempts }, { verbose: true });
    assert.match(lines[0], /No provider answered/);
    assert.ok(lines.some((l) => l.startsWith('[fail] horde/m1')));
    assert.equal(lines.filter((l) => l.startsWith('[fail]')).length, 3);
  });

  it('never prints raw provider HTML or model error text, even in verbose', () => {
    const hostile = [{
      ok: false, provider: 'horde', modelId: 'm1', latencyMs: 10,
      error: 'HTTP 500 <img src=x onerror=alert(1)> raw provider body and stack',
    }];
    for (const verbose of [false, true]) {
      const lines = chainFailureLines({ attempts: hostile }, { verbose });
      const out = lines.join('\n');
      assert.doesNotMatch(out, /<img|onerror|raw provider body/i);
      assert.match(out, /service error/i);
      assert.match(out, /\/model|--model/);
    }
  });

  it('says something useful when there were no attempts at all', () => {
    const lines = chainFailureLines({});
    assert.match(lines[0], /0 tried/);
    assert.match(lines.join('\n'), /\/model/);
  });

  it('does not present mixed queue and quota failures as a queue-only incident', () => {
    const lines = chainFailureLines({ attempts: [
      { provider: 'horde', error: 'queue timeout' },
      { provider: 'horde', error: 'skipped', skipped: true },
      { provider: 'kilo', error: 'Request failed', status: 429 },
    ] });
    assert.match(lines[0], /2 attempts/);
    assert.match(lines.join(' '), /queue timeout: 1/);
    assert.match(lines.join(' '), /quota\/rate limit: 1/);
    assert.doesNotMatch(lines.join(' '), /not a quota error/);
  });

  it('says plainly when every backend is at its limit, with the known caps', () => {
    const lines = chainFailureLines({ attempts: [
      { ok: false, provider: 'horde', modelId: 'm1', latencyMs: 900, error: 'HTTP 429 rate limited' },
      { ok: false, provider: 'venice-guest', modelId: 'deepseek-v4-1-flash-uncensored', latencyMs: 1000, error: 'venice-guest is out of quota or rate-limited' },
    ] });
    assert.match(lines[0], /Every backend is at its limit right now \(2 attempts\)/);
    assert.match(lines.join('\n'), /venice-guest: quota\/rate limit/);
    assert.match(lines.join('\n'), /Venice guest (capped|failed); guest route parked/); // audit474: any guest failure parks
    assert.match(lines.join('\n'), /Wait and retry later/);
    assert.doesNotMatch(lines.join('\n'), /unlabelled route/);
  });

  it('keeps the attempt table behind verbose even when every backend is at its limit', () => {
    const lines = chainFailureLines({ attempts: [
      { ok: false, provider: 'horde', modelId: 'm1', latencyMs: 900, error: 'HTTP 429 rate limited' },
    ] }, { verbose: true });
    assert.match(lines[0], /No provider answered/);
    assert.ok(lines.some((l) => l.startsWith('[fail] horde/m1')));
  });

  it('points a one-shot run at --model instead of the interactive /model', () => {
    const lines = chainFailureLines({ attempts }, { oneShot: true });
    assert.match(lines.join('\n'), /Re-run later, or re-run with --model/);
    assert.doesNotMatch(lines.join('\n'), /Run \/model to switch/);
    const queue = chainFailureLines({ attempts: [
      { ok: false, provider: 'horde', modelId: 'm1', latencyMs: 1000, error: 'Horde timed out waiting in the queue.' },
    ] }, { oneShot: true });
    assert.match(queue.join('\n'), /Re-run with --model/);
    assert.doesNotMatch(queue.join('\n'), /Use \/model/);
  });

  it('oneLine flattens whitespace and caps the length', () => {
    assert.equal(oneLine('a\n\n  b\tc'), 'a b c');
    const long = oneLine('x'.repeat(300), 40);
    assert.equal(long.length, 40);
    assert.ok(long.endsWith('…'));
  });
});

describe('callWithTransientRetry()', () => {
  const model = M('a', 'kilo', 'none');
  const messages = [];

  it('returns the first answer without retrying', async () => {
    let calls = 0;
    const out = await callWithTransientRetry(model, messages, async () => {
      calls++;
      return 'ok';
    });
    assert.equal(out, 'ok');
    assert.equal(calls, 1);
  });

  it('retries once on a transient 429, honouring a short retry-after', async () => {
    let calls = 0;
    const started = Date.now();
    const out = await callWithTransientRetry(model, messages, async () => {
      calls++;
      if (calls === 1) throw new Error('429 Too Many Requests (retry-after: 1)');
      return 'second try';
    });
    assert.equal(out, 'second try');
    assert.equal(calls, 2);
    assert.ok(Date.now() - started >= 900, 'should have waited about a second');
  });

  it('throws the last error when both attempts are transient', async () => {
    let calls = 0;
    await assert.rejects(
      () => callWithTransientRetry(model, messages, async () => {
        calls++;
        throw new Error('503 Service Unavailable (retry-after: 1)');
      }),
      /503 Service Unavailable/,
    );
    assert.equal(calls, 2);
  });

  it('honours explicit retry counts and caps them at two', async () => {
    for (const [transientRetries, expectedCalls] of [[0, 1], [1, 2], [2, 3], [10, 3]]) {
      let calls = 0;
      await assert.rejects(() => callWithTransientRetry(model, messages, async () => {
        calls++;
        throw new Error(`HTTP 503 on call ${calls}`);
      }, { transientRetries, maxRetryDelayMs: 0 }), new RegExp(`call ${expectedCalls}$`));
      assert.equal(calls, expectedCalls);
    }
  });

  it('honours a structured retry-after that fits the delay cap', async () => {
    let calls = 0;
    const retries = [];
    const answer = await callWithTransientRetry(model, messages, async () => {
      calls++;
      if (calls === 1) throw Object.assign(new Error('Too many requests'), { status: 429, retryAfterMs: 100 });
      return 'ok';
    }, { transientRetries: 1, retryBaseMs: 0, maxRetryDelayMs: 125, onRetry: info => retries.push(info) });
    assert.equal(answer, 'ok');
    assert.deepEqual(retries, [{ attempt: 2, maxAttempts: 2, delayMs: 100, reason: 'rate limited', status: 429 }]);
  });

  it('stops during backoff without trying another route', async () => {
    const controller = new AbortController();
    const calls = [];
    await assert.rejects(() => completeWithFailover([model, M('b', 'groq', 'none')], messages, async (route) => {
      calls.push(route.id);
      throw new Error('503 Service Unavailable');
    }, null, {
      transientRetries: 2,
      signal: controller.signal,
      onRetry: () => queueMicrotask(() => controller.abort()),
    }), { name: 'AbortError' });
    assert.deepEqual(calls, ['a']);
  });

  it('leaves a permanent rejection or a partially streamed reply alone', async () => {
    for (const error of [
      Object.assign(new Error('Timed out validating the API key'), { status: 401 }),
      new Error('Kilo 403: upstream timeout details'),
      new Error('Authentication failed. Upstream timed out during key validation.'),
      new Error('HTTP 402 Payment Required'),
      Object.assign(new Error('socket hang up'), { partialText: 'The reply already started.' }),
    ]) {
      let calls = 0;
      await assert.rejects(() => callWithTransientRetry(model, messages, async () => {
        calls++;
        throw error;
      }, { transientRetries: 2, maxRetryDelayMs: 0 }), error);
      assert.equal(calls, 1);
    }
  });

  it('does not submit a fresh Horde job using an explicit retry budget', async () => {
    const horde = M('any', 'horde', 'horde');
    let calls = 0;
    await assert.rejects(() => completeWithFailover([horde], messages, async () => {
      calls++;
      throw new Error('fetch failed');
    }, null, { transientRetries: 2, maxRetryDelayMs: 0 }), FailoverError);
    assert.equal(calls, 1);
  });

  it('does not retry a non-transient error', async () => {
    let calls = 0;
    await assert.rejects(
      () => callWithTransientRetry(model, messages, async () => {
        calls++;
        throw new Error('400 bad request: max_tokens too large');
      }),
      /400 bad request/,
    );
    assert.equal(calls, 1);
  });

  it('never retries a BAD_MODEL rejection — the id is dead, not the provider', async () => {
    let calls = 0;
    await assert.rejects(
      () => callWithTransientRetry(model, messages, async () => {
        calls++;
        throw new Error('BAD_MODEL: Unknown model. Pick one from /api/models.');
      }),
      /BAD_MODEL/,
    );
    assert.equal(calls, 1);
  });

  it('does not re-poll a route that marked its error non-retryable (Horde queue timeout)', async () => {
    let calls = 0;
    const err = new Error('Horde timed out waiting in the queue.');
    err.retryable = false;
    await assert.rejects(
      () => callWithTransientRetry(model, messages, async () => {
        calls++;
        throw err;
      }),
      /timed out waiting in the queue/,
    );
    // The text matches the transient timeout pattern, but the route said the
    // next attempt cannot differ: a resubmit lands at the back of the queue.
    assert.equal(calls, 1);
  });

  it('rethrows a terminal error at once without retrying', async () => {
    let calls = 0;
    const err = new Error('Gateway rejected the token (NO_KEY).');
    err.terminal = true;
    await assert.rejects(
      () => callWithTransientRetry(model, messages, async () => {
        calls++;
        throw err;
      }),
      (e) => e.terminal === true,
    );
    assert.equal(calls, 1);
  });
});

describe('second pass — one more ask before the red box', () => {
  const replyFor = (model) => ({ text: `from ${model.id}`, toolCalls: [], assistantMessage: { role: 'assistant', content: 'x' } });

  it('re-asks a route that only failed transiently, and answers', async () => {
    const models = [M('flaky', 'kilo', 'none')];
    let calls = 0;
    const { model, reply, attempts } = await completeWithFailover(models, [], async (m) => {
      calls += 1;
      if (calls < 3) throw new Error('503 Service Unavailable');
      return replyFor(m);
    }, null, { maxRetryDelayMs: 0 });
    assert.equal(calls, 3, 'the walk with its transient retry, then one second pass');
    assert.equal(model.id, 'flaky');
    assert.equal(reply.text, 'from flaky');
    assert.deepEqual(attempts.map((a) => a.ok), [false, true]);
  });

  it('does not send Horde back into its queue on the second pass', async () => {
    const horde = { id: 'any', provider: 'horde', auth: 'horde', free: true, source: 'direct', label: 'Any available worker (slow, last resort)' };
    let calls = 0;
    await assert.rejects(
      () => completeWithFailover([horde], [], async () => {
        calls += 1;
        throw new Error('503 Service Unavailable');
      }, null, { maxRetryDelayMs: 0 }),
      (e) => e instanceof FailoverError,
    );
    assert.equal(calls, 2, 'its transient retry, and no fresh queue job after that');
  });

  it('gives a blank route its second chance when no delivery retry is opted in', async () => {
    const models = [M('cold', 'kilo', 'none')];
    let calls = 0;
    const { model, attempts } = await completeWithFailover(models, [], async (m) => {
      calls += 1;
      return calls === 1 ? { text: '', toolCalls: [], assistantMessage: {} } : replyFor(m);
    });
    assert.equal(calls, 2);
    assert.equal(model.id, 'cold');
    assert.deepEqual(attempts.map((a) => a.ok), [false, true]);
  });

  it('leaves a provider the circuit breaker parked out of the second pass', async () => {
    const tr = new FailureTracker();
    // Two earlier failures, so this route's own failure trips the breaker
    // and the second pass must respect the parking.
    tr.recordFailure('kilo');
    tr.recordFailure('kilo');
    const models = [M('a', 'kilo', 'none')];
    let calls = 0;
    await assert.rejects(
      () => completeWithFailover(models, [], async () => {
        calls += 1;
        throw new Error('502 Bad Gateway');
      }, tr, { maxRetryDelayMs: 0 }),
      (e) => e instanceof FailoverError,
    );
    assert.equal(calls, 2, 'the walk and its transient retry, but the parked provider is not re-asked');
    assert.equal(tr.failures('kilo'), 3);
  });
});

describe('Horde queue timeout — family skip and job resume', () => {
  const replyFor = (model) => ({ text: `from ${model.id}`, toolCalls: [], assistantMessage: { role: 'assistant', content: 'x' } });
  const hordeM = (id) => ({ id, provider: 'horde', auth: 'horde', free: true, source: 'direct', label: `${id} uncensored` });
  const queueTimeout = (jobId) => {
    const err = new Error('Horde timed out waiting in the queue.');
    err.retryable = false;
    err.queueTimeout = true;
    if (jobId) err.hordeJobId = jobId;
    return err;
  };

  it('skips the rest of the Horde family after the first queue timeout and tries a non-Horde route', async () => {
    // Live 2026-12-02: four Horde models burned 4x21s on the same
    // anonymous backlog. The fallback here is rank 3 (keyed, chat-only)
    // so it sorts after the Horde family and the skip is exercised.
    const models = [hordeM('koboldcpp/G4-Mer'), hordeM('koboldcpp/Rocinante'), hordeM('koboldcpp/Stheno'), M('slow-one', 'groq', 'gemini')];
    const seen = [];
    const tr = new FailureTracker();
    const { model, attempts } = await completeWithFailover(models, [], async (m) => {
      seen.push(m.id);
      if (m.provider === 'horde') throw queueTimeout('job-1');
      return replyFor(m);
    }, tr, { pinFirst: models[0], maxRetryDelayMs: 0 });
    assert.deepEqual(seen, ['koboldcpp/G4-Mer', 'slow-one'], 'only the first Horde model is called, then the fallback');
    assert.equal(model.id, 'slow-one');
    assert.equal(attempts.filter((a) => a.skipped).length, 2, 'the other two Horde models are logged as skipped, not failed');
    assert.ok(attempts.filter((a) => a.skipped).every((a) => a.provider === 'horde'));
    assert.equal(tr.failures('horde'), 0, 'a queue timeout must not count toward the circuit breaker');
    assert.equal(tr.queueTimeouts('horde'), 1);
    assert.equal(tr.isCoolingDown('horde'), false);
  });

  it('resumes polling the same job id on the second pass instead of submitting a fresh job', async () => {
    const models = [hordeM('koboldcpp/G4-Mer'), hordeM('koboldcpp/Rocinante')];
    const calls = [];
    const { model, reply, attempts } = await completeWithFailover(models, [], async (m, _msgs, extra) => {
      calls.push({ id: m.id, resume: extra?.resumeHordeJobId ?? null });
      if (extra?.resumeHordeJobId === 'job-1') return replyFor(m);
      throw queueTimeout('job-1');
    }, null, { pinFirst: models[0], maxRetryDelayMs: 0 });
    assert.equal(calls.length, 2, 'one first-pass submit and one resume — never a fresh Horde submit');
    assert.equal(calls[0].resume, null);
    assert.equal(calls[1].id, 'koboldcpp/G4-Mer');
    assert.equal(calls[1].resume, 'job-1', 'the second pass polls the already-submitted job');
    assert.equal(model.id, 'koboldcpp/G4-Mer');
    assert.equal(reply.text, 'from koboldcpp/G4-Mer');
    assert.deepEqual(attempts.map((a) => [a.ok, a.skipped || false]), [[false, false], [false, true], [true, false]]);
  });

  it('still tries a known-idle Horde sibling after the first queue timeout', async () => {
    // Live 2026-12-12: the busy E4B queue reported wait_time 264s
    // while the other preferred rungs were eta 0. A pinned job waits
    // on that model's own workers, so skipping the idle siblings as a
    // family threw away the working routes. A sibling with no queue
    // state is still skipped (the test above); a known-idle one runs.
    const busy = { ...hordeM('koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic'), eta: 50 };
    const idle = { ...hordeM('Qwen/Qwen4-35B-A3B'), eta: 0 };
    const unknown = hordeM('koboldcpp/Rocinante');
    const seen = [];
    const { model, attempts } = await completeWithFailover([busy, idle, unknown], [], async (m) => {
      seen.push(m.id);
      if (m.id === busy.id) throw queueTimeout('job-busy');
      return replyFor(m);
    }, null, { pinFirst: busy, maxRetryDelayMs: 0 });
    assert.deepEqual(seen, [busy.id, idle.id], 'the idle sibling is tried, the unknown-state sibling is not reached');
    assert.equal(model.id, idle.id);
    assert.equal(attempts.filter((a) => a.skipped).length, 0);
  });

  it('does not skip idle Horde siblings for a network flap after the API was reached', async () => {
    // Live 2026-12-12: the pinned busy rung early-abandoned in 4.4s
    // (proving the API reachable), the next Horde attempt hit a proxy
    // socket hang-up, and the network family skip hid the idle Qwen4
    // rung for two re-walks. A flap after a successful submit is not
    // a dead route.
    const busy = { ...hordeM('koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic'), eta: 50 };
    const flap = { ...hordeM('koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M'), eta: 12 };
    const idle = { ...hordeM('Qwen/Qwen4-35B-A3B'), eta: 0 };
    const seen = [];
    const { model, attempts } = await completeWithFailover([busy, flap, idle], [], async (m) => {
      seen.push(m.id);
      if (m.id === busy.id) throw queueTimeout('job-busy');
      if (m.id === flap.id) throw new Error('fetch failed');
      return replyFor(m);
    }, null, { pinFirst: busy, maxRetryDelayMs: 0, transientRetries: 0 });
    assert.deepEqual(seen, [busy.id, flap.id, idle.id]);
    assert.equal(model.id, idle.id);
    assert.equal(attempts.filter((a) => a.skipped).length, 0);
  });

  it('does not skip Horde siblings when the first attempt itself flaps after contact', async () => {
    // Live 2026-12-15: the first Horde attempt queued, a worker picked
    // it up, then the poll socket hung up. That was read as "the shared
    // API route is unreachable" and the whole Horde family was skipped
    // for the step, every step. An error tagged hordeReachedApi (the
    // client throws it only after a successful submit), or an HTTP
    // answer from Horde, proves contact: siblings stay in play.
    const first = hordeM('koboldcpp/Qwen3.5-35B-A3B-heretic-v2');
    const sibling = hordeM('Qwen/Qwen4-35B-A3B');
    const seen = [];
    const { model, attempts } = await completeWithFailover([first, sibling], [], async (m) => {
      seen.push(m.id);
      if (m.id === first.id) {
        const err = new Error('socket hang up');
        err.hordeReachedApi = true;
        throw err;
      }
      return replyFor(m);
    }, null, { pinFirst: first, maxRetryDelayMs: 0, transientRetries: 0 });
    assert.deepEqual(seen, [first.id, sibling.id]);
    assert.equal(model.id, sibling.id);
    assert.equal(attempts.filter((a) => a.skipped).length, 0);
    // Same for an HTTP answer proving contact before a network flap.
    const seen2 = [];
    const noWorker = hordeM('koboldcpp/Cydonia-24B-v4zg-Q4_K_M');
    const flap = hordeM('koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M');
    const idle = hordeM('Qwen/Qwen4-35B-A3B');
    const out2 = await completeWithFailover([noWorker, flap, idle], [], async (m) => {
      seen2.push(m.id);
      if (m.id === noWorker.id) {
        const err = new Error('Horde 403 (NoEligibleWorker): No online worker can serve this request.');
        err.status = 403;
        throw err;
      }
      if (m.id === flap.id) throw new Error('socket hang up');
      return replyFor(m);
    }, null, { pinFirst: noWorker, maxRetryDelayMs: 0, transientRetries: 0 });
    assert.deepEqual(seen2, [noWorker.id, flap.id, idle.id]);
    assert.equal(out2.model.id, idle.id);
  });

  it('caps Horde queue timeouts per walk so a stale idle snapshot cannot burn the chain', async () => {
    // Every sibling claims eta 0 (stale catalogue snapshot) and every
    // one times out anyway: after three queue timeouts the rest of
    // the family is skipped and the non-Horde route answers.
    const models = [0, 1, 2, 3, 4].map((i) => ({ ...hordeM(`koboldcpp/idle-${i}-uncensored`), eta: 0 }));
    models.push(M('fallback', 'groq', 'gemini'));
    const seen = [];
    const { model, attempts } = await completeWithFailover(models, [], async (m, _msgs, extra) => {
      seen.push(extra?.resumeHordeJobId ? `resume:${extra.resumeHordeJobId}` : m.id);
      if (m.provider === 'horde') throw queueTimeout(`job-${m.id}`);
      return replyFor(m);
    }, null, { pinFirst: models[0], maxRetryDelayMs: 0 });
    assert.equal(model.id, 'fallback');
    assert.deepEqual(seen, [models[0].id, models[1].id, models[2].id, 'fallback'],
      'three Horde attempts, then the family is skipped; the fallback win means no resume poll');
    assert.equal(attempts.filter((a) => a.skipped).length, 2);
  });

  it('resumes queued Horde jobs on the second pass with split budget', async () => {
    // Several known-idle siblings can each leave a job queued. The
    // resume budget is split across preserved jobs, so polling more
    // than one never stacks full waits past the chain cap.
    const models = [0, 1].map((i) => ({ ...hordeM(`koboldcpp/idle-${i}-uncensored`), eta: 0 }));
    const resumes = [];
    await assert.rejects(
      () => completeWithFailover(models, [], async (m, _msgs, extra) => {
        if (extra?.resumeHordeJobId) resumes.push(extra.resumeHordeJobId);
        throw queueTimeout(`job-${m.id}`);
      }, null, { pinFirst: models[0], maxRetryDelayMs: 0 }),
      (e) => e instanceof FailoverError,
    );
    assert.deepEqual(resumes, models.map((m) => `job-${m.id}`), 'both preserved jobs resume, budget split');
  });

  it('does not resume a Horde model that failed without a job id', async () => {
    // The existing rule stands: a Horde 503 has no submitted job to
    // resume, so the second pass must not send it back into the queue.
    const horde = hordeM('any');
    let calls = 0;
    await assert.rejects(
      () => completeWithFailover([horde], [], async () => {
        calls += 1;
        throw new Error('503 Service Unavailable');
      }, null, { maxRetryDelayMs: 0 }),
      (e) => e instanceof FailoverError,
    );
    assert.equal(calls, 2, 'its transient retry, and no fresh queue job after that');
  });

  it('never parks Horde for a queue timeout, however many pile up', () => {
    const tr = new FailureTracker();
    tr.recordQueueTimeout('horde');
    tr.recordQueueTimeout('horde');
    tr.recordQueueTimeout('horde');
    assert.equal(tr.queueTimeouts('horde'), 3);
    assert.equal(tr.failures('horde'), 0);
    assert.equal(tr.isCoolingDown('horde'), false, 'three queue timeouts are congestion, not an outage');
    assert.equal(tr.summary().find((s) => s.provider === 'horde')?.queueTimeouts, 3);
    // Real failures still trip the breaker — the exemption is only for
    // queue timeouts.
    tr.recordFailure('horde');
    tr.recordFailure('horde');
    tr.recordFailure('horde');
    assert.equal(tr.isCoolingDown('horde'), true);
  });

  it('says plainly that Horde was congested and skipped as a family', async () => {
    const models = [hordeM('koboldcpp/G4-Mer'), hordeM('koboldcpp/Rocinante')];
    let err;
    try {
      await completeWithFailover(models, [], async () => {
        throw queueTimeout('job-9');
      }, null, { maxRetryDelayMs: 0 });
      assert.fail('should have thrown');
    } catch (e) {
      err = e;
    }
    assert.ok(err instanceof FailoverError);
    // First pass tries one Horde model and skips the other; the resume
    // re-times out: two attempts on one provider, one model skipped.
    assert.match(err.message, /2 provider attempt\(s\) failed/);
    const lines = chainFailureLines(err);
    assert.match(lines[0], /Horde queue timed out/);
    assert.match(lines[0], /2 attempts/);
    assert.ok(lines.some((line) => line.includes('Skipped 1 other Horde model')));
    const verbose = chainFailureLines(err, { verbose: true });
    assert.ok(verbose.some((l) => /\[skip\] horde\/koboldcpp\/Rocinante/.test(l)), 'verbose lists the skipped model');
    assert.ok(verbose.some((l) => /\[fail\] horde\/koboldcpp\/G4-Mer/.test(l)), 'verbose lists the timed-out model');
  });

  it('skips the rest of the Horde family after the first network failure and reaches a non-Horde route', async () => {
    // Live 2026-12-10: the T7/T9 re-runs burned all 9 attempts on Horde
    // network errors and never reached Venice guest, because only queue
    // timeouts triggered the family skip. A network failure is route
    // level: every Horde model goes through the same API host.
    const models = [hordeM('koboldcpp/G4-Mer'), hordeM('koboldcpp/Rocinante'), hordeM('koboldcpp/Stheno'), M('hf-one-uncensored', 'hf', 'hf')];
    const seen = [];
    const tr = new FailureTracker();
    const { model, attempts } = await completeWithFailover(models, [], async (m) => {
      seen.push(m.id);
      if (m.provider === 'horde') throw new Error('fetch failed');
      return replyFor(m);
    }, tr, { pinFirst: models[0], maxRetryDelayMs: 0 });
    assert.deepEqual(seen, ['koboldcpp/G4-Mer', 'koboldcpp/G4-Mer', 'hf-one-uncensored'], 'the first Horde model gets its one transient retry, then the family is skipped and the fallback answers');
    assert.equal(model.id, 'hf-one-uncensored');
    assert.equal(attempts.filter((a) => a.skipped).length, 2, 'the other two Horde models are logged as skipped, not failed');
    assert.ok(attempts.filter((a) => a.skipped).every((a) => a.provider === 'horde'));
    assert.equal(tr.failures('horde'), 1, 'one failure is recorded, but the provider is not parked');
    assert.equal(tr.isCoolingDown('horde'), false);
  });

  it('says plainly that Horde was unreachable and the rest was skipped', async () => {
    const models = [hordeM('koboldcpp/G4-Mer'), hordeM('koboldcpp/Rocinante')];
    let err;
    try {
      await completeWithFailover(models, [], async () => {
        throw new Error('fetch failed');
      }, null, { maxRetryDelayMs: 0 });
      assert.fail('should have thrown');
    } catch (e) {
      err = e;
    }
    assert.ok(err instanceof FailoverError);
    assert.match(err.message, /1 provider attempt\(s\) failed/);
    const lines = chainFailureLines(err);
    assert.match(lines.join(' '), /network/);
    assert.ok(lines.some((line) => line.includes('Skipped 1 other Horde model on the same dead route')));
    const verbose = chainFailureLines(err, { verbose: true });
    assert.ok(verbose.some((l) => /\[skip\] horde\/koboldcpp\/Rocinante/.test(l)), 'verbose lists the skipped model');
    assert.ok(verbose.some((l) => /Horde API unreachable/.test(l)), 'verbose shows the skip reason');
  });

  it('does not skip a non-Horde family after one network failure', async () => {
    // The family skip is Horde-only: other providers have their own
    // hosts, so one network failure on a sibling proves nothing.
    const models = [M('a', 'kilo', 'none'), M('b', 'kilo', 'none'), M('c', 'llm7', 'none')];
    const seen = [];
    const { model } = await completeWithFailover(models, [], async (m) => {
      seen.push(m.id);
      if (m.id === 'a') throw new Error('fetch failed');
      return replyFor(m);
    }, null, { maxRetryDelayMs: 0 });
    assert.deepEqual(seen, ['a', 'a', 'b'], 'a gets its one transient retry, then the sibling is still tried');
    assert.equal(model.id, 'b');
  });
});

describe('explicit provider quota', () => {
  it('skips remaining routes on a limited provider and reopens only at reset', async () => {
    let now = 1000;
    const tracker = new FailureTracker({ now: () => now });
    const models = [M('a','kilo','none'), M('b','kilo','none'), M('c','llm7','none')];
    const seen = [];
    const result = await completeWithFailover(models, [], async m => {
      seen.push(m.id);
      if (m.provider === 'kilo') throw Object.assign(new Error('429'), { status:429, retryAfterSeconds:90 });
      return { text:'ok', toolCalls:[], assistantMessage:{role:'assistant',content:'ok'} };
    }, tracker, { maxRetryDelayMs:0, maxAttempts:2 });
    // The advertised 90s wait cannot fit, so neither the same route nor a
    // sibling on the same provider may send another request before reset.
    assert.deepEqual(seen, ['a','c']);
    assert.equal(result.model.id,'c');
    assert.equal(tracker.isQuotaBlocked('kilo'),true);
    assert.deepEqual(buildFailoverPlan(models,tracker).map(m=>m.id),['c']);
    now += 90000;
    assert.equal(tracker.isQuotaBlocked('kilo'),false);
    // The failed route a rests for the rest of this run; reset reopens only
    // the provider quota, not the per-run failure cooldown.
    assert.equal(buildFailoverPlan(models,tracker).length,2);
  });

  it('caps a long retry-after so one 429 cannot park a provider for the whole session', () => {
    let now = 1000;
    const tracker = new FailureTracker({ now: () => now });
    // A daily allowance can carry a retry-after of an hour. Without a cap
    // that parks the provider for the rest of the chat, and every later
    // turn fails with a quota error while a fresh process works fine.
    tracker.recordQuota('horde', Object.assign(new Error('429 daily limit'), { status: 429, retryAfterSeconds: 3600 }));
    assert.equal(tracker.isQuotaBlocked('horde'), true);
    now += 5 * 60 * 1000;
    assert.equal(tracker.isQuotaBlocked('horde'), false);
  });
});

describe('transport failures versus explicit rejections', () => {
  const model = { id: 'fixture', provider: 'fixture' };
  const messages = [{ role: 'user', content: 'Summarize the local changelog.' }];
  const options = { retryBaseMs: 0, maxRetryDelayMs: 0 };
  it('retries a wrapped socket drop once with the same model and messages', async () => {
    const seen = [];
    const error = new Error('Connection interrupted', {
      cause: Object.assign(new Error('closed'), { code: 'UND_ERR_SOCKET' }),
    });
    const reply = await callWithTransientRetry(model, messages, async (m, input) => {
      seen.push([m, input]);
      if (seen.length === 1) throw error;
      return 'recovered';
    }, options);
    assert.equal(reply, 'recovered');
    assert.deepEqual(seen, [[model, messages], [model, messages]]);
  });

  it('never treats access, policy, cancellation or unknown errors as transient', async () => {
    for (const err of [
      Object.assign(new Error('retry after timeout'), {status:403}),
      new Error('HTTP 401: fetch failed'),
      new Error('status=403: connection timed out'),
      Object.assign(new Error('Provider denied request'), {status:403, cause:{code:'UND_ERR_SOCKET'}}),
      // A bare policy error carries no transient marker, so it is still
      // not retried — not because of the policy wording, but because
      // nothing about it looks transient. A policy error that also says
      // "timed out" is retried like any other timeout.
      new Error('Content policy: request denied'),
      Object.assign(new Error('Network timeout'), {name:'AbortError'}),
      Object.assign(new Error('Network timeout'), {code:'ABORT_ERR'}),
      Object.assign(new Error('Network timeout'), {retryable:false}),
      new Error('Horde: job faulted in the queue.'),
    ]) {
      let calls = 0;
      await assert.rejects(callWithTransientRetry(model, messages, async () => {
        calls++;
        throw err;
      }, options), error => error === err);
      assert.equal(calls, 1, err.message);
    }
  });

  it('retries a policy-worded error when it also carries a transient marker', async () => {
    // The refusal wording no longer vetoes a retry: judged like any other
    // error, a timeout is transient whatever words surround it.
    let calls = 0;
    const reply = await callWithTransientRetry(model, messages, async () => {
      calls++;
      if (calls === 1) throw new Error('Policy refusal: upstream timed out');
      return 'recovered';
    }, options);
    assert.equal(reply, 'recovered');
    assert.equal(calls, 2);
  });
});

describe('per-route wait budget (Claude-parity audit gap 2)', () => {
  const replyFor = (model) => ({ text: `from ${model.id}`, toolCalls: [], assistantMessage: { role: 'assistant', content: 'x' } });

  it('routeTimeoutMsFor prefers an explicit per-route budget, but gives a named Horde worker its own longer wait', () => {
    assert.equal(routeTimeoutMsFor({ routeTimeoutMs: 45_000 }), 45_000);
    assert.equal(routeTimeoutMsFor({ routeTimeoutMs: 45_000, timeouts: { firstTokenMs: 180_000 } }), 45_000);
    assert.equal(routeTimeoutMsFor({ routeTimeoutMs: 100_000 }, 0, M('koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic', 'horde', 'horde', true)), 240_000);
    assert.equal(routeTimeoutMsFor({ routeTimeoutMs: 0 }), 55_000, 'a zero budget falls back to the keyless per-step wait');
    assert.equal(routeTimeoutMsFor({ routeTimeoutMs: -1 }), 55_000);
  });

  it('routeTimeoutMsFor falls back to the keyless per-step cap', () => {
    assert.equal(routeTimeoutMsFor({}), 55_000);
    assert.equal(routeTimeoutMsFor({ timeouts: { firstTokenMs: 240_000 } }), 55_000);
    assert.equal(routeTimeoutMsFor({}, 3), routeTimeoutMsFor({}, 0), 'same budget for every route index today');
  });

  it('routeWaitMs is re-exported and capped at the keyless per-step wait', () => {
    assert.equal(routeWaitMs({ firstTokenMs: 90_000 }), 55_000);
  });

  it('a first route timing out still tries the second route', async () => {
    const models = [M('slow', 'kilo', 'none'), M('fast', 'llm7', 'none')];
    const calls = [];
    const started = Date.now();
    const { model, reply, attempts } = await completeWithFailover(models, [], async (m) => {
      calls.push(m.id);
      // Never settles: the route budget, not the call, must end it.
      if (m.id === 'slow') return new Promise(() => {});
      return replyFor(m);
    }, null, { routeTimeoutMs: 40, maxRetryDelayMs: 0 });
    assert.ok(Date.now() - started < 5000, 'the walk did not wait out the hanging route');
    assert.deepEqual(calls, ['slow', 'fast']);
    assert.equal(model.id, 'fast');
    assert.equal(reply.text, 'from fast');
    assert.equal(attempts[0].ok, false);
    assert.match(attempts[0].error, /Route wait limit reached/);
    assert.equal(attempts[1].ok, true);
  });

  it('a route timeout is a failed attempt, not a chain abort', async () => {
    // Both routes hang: the walk must end in FailoverError with two
    // route-timeout attempts, not in a bare RouteTimeoutError.
    const models = [M('slow-a', 'kilo', 'none'), M('slow-b', 'llm7', 'none')];
    await assert.rejects(
      () => completeWithFailover(models, [], async () => new Promise(() => {}), null, { routeTimeoutMs: 30, maxRetryDelayMs: 0 }),
      (err) => {
        assert.ok(err instanceof FailoverError, `expected FailoverError, got ${err?.name}`);
        assert.equal(err.attempts.filter((a) => !a.ok).length, 2);
        assert.ok(err.attempts.every((a) => /Route wait limit reached/.test(a.error ?? '')));
        return true;
      },
    );
  });

  it('the chain-level signal still ends the walk promptly (overall cap)', async () => {
    const ctl = new AbortController();
    const stopped = new Error('turn cancelled');
    setTimeout(() => ctl.abort(stopped), 30);
    const models = [M('slow', 'kilo', 'none'), M('fast', 'llm7', 'none')];
    const started = Date.now();
    // The fake honours the route signal the walk forwards as the
    // completion call's third argument, the way a real provider call
    // honours the chain signal: the abort must land at ~30ms, not at
    // the 5000ms route budget.
    await assert.rejects(
      () => completeWithFailover(models, [], async (_m, _msgs, extra) => new Promise((_resolve, reject) => {
        extra?.signal?.addEventListener('abort', () => reject(extra.signal.reason), { once: true });
      }), null, { routeTimeoutMs: 5000, signal: ctl.signal, maxRetryDelayMs: 0 }),
      (err) => err === stopped,
    );
    assert.ok(Date.now() - started < 2000, `chain abort took ${Date.now() - started}ms`);
  });

  it('a Horde route timeout is congestion, not a breaker failure', async () => {
    const hordeM = (id) => ({ id, provider: 'horde', auth: 'horde', free: true, source: 'direct', label: `${id} uncensored` });
    const tr = new FailureTracker();
    // Rank 3 (keyed, chat-only) so the Horde model is tried first.
    const models = [hordeM('koboldcpp/G4-Mer'), M('fallback', 'groq', 'gemini')];
    const { model } = await completeWithFailover(models, [], async (m) => {
      if (m.provider === 'horde') return new Promise(() => {});
      return replyFor(m);
    }, tr, { routeTimeoutMs: 30, maxRetryDelayMs: 0 });
    assert.equal(model.id, 'fallback');
    assert.equal(tr.failures('horde'), 0, 'a slow queue must not trip the circuit breaker');
    assert.equal(tr.queueTimeouts('horde'), 1);
    assert.equal(tr.isCoolingDown('horde'), false);
  });
});

describe('isRetryableFailover() — a fast-failing walk must not end the turn (live 2026-12-10)', () => {
  const walk = (errors) => new FailoverError(
    'All provider attempts failed.',
    errors.map(([provider, error]) => ({ provider, modelId: 'm', ok: false, error })),
  );
  it('a worker-unavailable walk is retryable', () => {
    assert.equal(isRetryableFailover(walk([
      ['horde', 'AI Horde: worker status unavailable; no workers online'],
    ])), true);
  });
  it('a mixed outage walk is retryable when any attempt can clear', () => {
    assert.equal(isRetryableFailover(walk([
      ['horde', 'AI Horde: worker status unavailable; no workers online'],
      ['venice', 'quota/rate limit'],
    ])), true);
  });
  it('an auth-only walk is not retryable: credentials do not fix themselves', () => {
    assert.equal(isRetryableFailover(walk([
      ['openai', '401 Unauthorized'],
      ['groq', 'invalid api key'],
    ])), false);
  });
  it('an empty-reply-only walk is not retryable: waiting does not fix an empty reply', () => {
    assert.equal(isRetryableFailover(walk([
      ['horde', 'unusable reply'],
      ['llm7', 'empty reply'],
    ])), false);
  });
  it('a bad-model-only walk is not retryable: stale ids never come back', () => {
    assert.equal(isRetryableFailover(walk([
      ['kilo', 'BAD_MODEL: Unknown model. Pick one from /api/models.'],
    ])), false);
  });
  it('an empty plan has nothing to retry with', () => {
    assert.equal(isRetryableFailover(new FailoverError('No models available for failover.', [])), false);
  });
  it('a non-FailoverError is not retryable', () => {
    assert.equal(isRetryableFailover(new Error('AI Horde: worker status unavailable')), false);
  });
});

describe('retryChainWalk() — re-walk the chain until the budget is spent', () => {
  const workerDown = () => new FailoverError('All provider attempts failed.', [
    { provider: 'horde', modelId: 'm', ok: false, error: 'AI Horde: worker status unavailable; no workers online' },
  ]);
  const authDown = () => new FailoverError('All provider attempts failed.', [
    { provider: 'openai', modelId: 'm', ok: false, error: '401 Unauthorized' },
  ]);
  it('retries a transient walk with growing backoff, then returns the reply', async () => {
    let calls = 0;
    const sleeps = [];
    const retries = [];
    const out = await retryChainWalk(async () => {
      calls += 1;
      if (calls < 3) throw workerDown();
      return { text: 'answered' };
    }, {
      sleep: async (ms) => { sleeps.push(ms); },
      onRetry: (info) => retries.push(info),
    });
    assert.equal(out.text, 'answered');
    assert.equal(calls, 3);
    assert.deepEqual(sleeps, [5000, 10000], 'backoff doubles from the 5s base');
    assert.equal(retries.length, 2);
    assert.equal(retries[0].delayMs, 5000);
  });
  it('backoff caps at 30s', async () => {
    let calls = 0;
    const sleeps = [];
    await retryChainWalk(async () => {
      calls += 1;
      if (calls < 8) throw workerDown();
      return { text: 'answered' };
    }, { sleep: async (ms) => { sleeps.push(ms); }, maxRetries: 10, maxElapsedMs: Number.MAX_SAFE_INTEGER });
    assert.deepEqual(sleeps, [5000, 10000, 20000, 30000, 30000, 30000, 30000]);
  });
  it('default bounds stop the re-walk instead of burning the whole wait limit', async () => {
    // Live 2026-12-14: instant transient failures re-walked until the
    // 300s provider-wait limit fired — five minutes of "Thinking", then
    // a stop with no answer. Default: two re-walks, then the
    // FailoverError surfaces with its attempts box.
    let calls = 0;
    const sleeps = [];
    await assert.rejects(
      () => retryChainWalk(async () => { calls += 1; throw workerDown(); }, { sleep: async (ms) => { sleeps.push(ms); } }),
      (err) => err instanceof FailoverError,
    );
    assert.equal(calls, 3, 'first walk plus two re-walks');
    assert.deepEqual(sleeps, [5000, 10000]);
  });
  it('a slow walk is not re-walked: queue timeouts already proved the routes down', async () => {
    let calls = 0;
    let t = 0;
    await assert.rejects(
      () => retryChainWalk(async () => {
        calls += 1;
        t += 130_000; // one walk of queue timeouts
        throw workerDown();
      }, { sleep: async () => {}, now: () => t }),
      (err) => err instanceof FailoverError,
    );
    assert.equal(calls, 1);
  });
  it('a non-retryable walk throws at once without sleeping', async () => {
    let calls = 0;
    const sleeps = [];
    await assert.rejects(
      () => retryChainWalk(async () => { calls += 1; throw authDown(); }, { sleep: async (ms) => { sleeps.push(ms); } }),
      (err) => err instanceof FailoverError,
    );
    assert.equal(calls, 1);
    assert.deepEqual(sleeps, []);
  });
  it('an aborted signal ends the loop without another walk', async () => {
    const ctl = new AbortController();
    ctl.abort(new Error('wait limit reached'));
    let calls = 0;
    await assert.rejects(
      () => retryChainWalk(async () => { calls += 1; throw workerDown(); }, { signal: ctl.signal, sleep: async () => {} }),
      (err) => err instanceof FailoverError,
    );
    assert.equal(calls, 1, 'the aborted signal stops the loop after the first failure');
  });
  it('a plain error (not a FailoverError) is never retried', async () => {
    let calls = 0;
    await assert.rejects(
      () => retryChainWalk(async () => { calls += 1; throw new Error('No eligible free inference model is available.'); }, { sleep: async () => {} }),
      /No eligible free inference model/,
    );
    assert.equal(calls, 1);
  });
});

describe('completeWithFailover() narration events', () => {
  const replyFor = (model) => ({ text: `from ${model.id}`, toolCalls: [], assistantMessage: { role: 'assistant', content: 'x' } });

  it('emits route start, failure, next route and provider status', async () => {
    const bad = { ...M('bad', 'kilo', 'none'), eta: 12, queued: 3, jobs: 2 };
    const good = M('good', 'llm7', 'none');
    const events = [];
    const { model, attempts } = await completeWithFailover([bad, good], [], async (m, _msgs, extra) => {
      if (m.id === 'bad') throw new Error('503 Service Unavailable');
      extra?.onProviderStatus?.({ status: 'queued', queuePosition: 4, waitSeconds: 40 });
      return replyFor(m);
    }, null, {
      transientRetries: 0,
      maxRetryDelayMs: 0,
      onEvent: (event) => events.push(event),
    });
    assert.equal(model.id, 'good');
    assert.deepEqual(attempts.map((a) => a.ok), [false, true], 'attempt records unchanged');
    const starts = events.filter((e) => e.type === 'route-start');
    assert.equal(starts.length, 2);
    assert.equal(starts[0].provider, 'kilo');
    assert.equal(starts[0].attempt, 1);
    assert.equal(starts[0].total, 2);
    assert.equal(starts[0].etaSeconds, 12);
    assert.equal(starts[0].queued, 3);
    assert.equal(starts[0].jobs, 2);
    assert.ok(starts[0].routeTimeoutMs > 0);
    const failed = events.find((e) => e.type === 'route-failed');
    assert.equal(failed.provider, 'kilo');
    assert.equal(failed.phase, 'first');
    const status = events.find((e) => e.type === 'provider-status');
    assert.equal(status.provider, 'llm7');
    assert.equal(status.status, 'queued');
    assert.equal(status.queuePosition, 4);
    assert.equal(status.waitSeconds, 40);
  });

  it('emits a retry event with the route named', async () => {
    const events = [];
    let calls = 0;
    const { model } = await completeWithFailover([M('flaky', 'kilo', 'none')], [], async (m) => {
      calls += 1;
      if (calls === 1) throw new Error('503 Service Unavailable');
      return replyFor(m);
    }, null, {
      retryBaseMs: 0,
      maxRetryDelayMs: 0,
      onEvent: (event) => events.push(event),
    });
    assert.equal(model.id, 'flaky');
    const retry = events.find((e) => e.type === 'retry');
    assert.ok(retry, 'retry event emitted');
    assert.equal(retry.provider, 'kilo');
    assert.equal(retry.modelId, 'flaky');
    assert.equal(retry.attempt, 2);
  });

  it('emits skipped, second-pass and resume events for a queued Horde job', async () => {
    const hordeM = (id) => ({ id, provider: 'horde', auth: 'horde', free: true, source: 'direct', label: `${id} uncensored` });
    const models = [hordeM('koboldcpp/G4-Mer'), hordeM('koboldcpp/Rocinante')];
    const events = [];
    const { model } = await completeWithFailover(models, [], async (m, _msgs, extra) => {
      if (extra?.resumeHordeJobId === 'job-1') return replyFor(m);
      const err = new Error('Horde timed out waiting in the queue.');
      err.retryable = false;
      err.queueTimeout = true;
      err.hordeJobId = 'job-1';
      throw err;
    }, null, {
      pinFirst: models[0],
      maxRetryDelayMs: 0,
      onEvent: (event) => events.push(event),
    });
    assert.equal(model.id, 'koboldcpp/G4-Mer');
    assert.ok(events.some((e) => e.type === 'route-skipped' && e.reason === 'horde-queue'));
    const second = events.find((e) => e.type === 'second-pass');
    assert.ok(second, 'second-pass event emitted');
    assert.equal(second.resumeCount, 1);
    assert.ok(events.some((e) => e.type === 'route-start' && e.phase === 'resume'));
    assert.ok(!JSON.stringify(events).includes('job-1'), 'job id never reaches narration events');
  });

  it('a throwing narration listener never breaks failover', async () => {
    const { model, reply } = await completeWithFailover([M('a', 'kilo', 'none')], [], async (m) => replyFor(m), null, {
      onEvent: () => { throw new Error('listener boom'); },
      onAttempt: () => { throw new Error('attempt listener boom'); },
    });
    assert.equal(model.id, 'a');
    assert.equal(reply.text, 'from a');
  });
});

describe('Horde IP-level access denial', () => {
  const horde = [M('horde-one', 'horde', 'horde', true), M('horde-two', 'horde', 'horde', true)];
  const other = M('other-one', 'other', 'other', true); // audit477: kilo auth normalizes to registry none and would seat ahead of horde-two
  const blocked = () => Object.assign(new Error(JSON.stringify({
    code: 'UPSTREAM',
    message: 'Horde 403 (TimeoutIP): Due to abuse prevention, your IP address is in timeout.',
  })), { status: 502, retryAfterMs: 600_000 });

  it('makes one rejected request, skips sibling models, and tries a separate provider', async () => {
    const calls = [];
    const result = await completeWithFailover([...horde, other], [], async model => {
      calls.push(model.id);
      if (model.provider === 'horde') throw blocked();
      return { text: 'hello' };
    }, null, { pinFirst: horde[0], retryBaseMs: 0 });
    assert.deepEqual(calls, ['horde-one', 'other-one']);
    assert.equal(result.attempts.find(a => a.modelId === 'horde-two').skipped, true);
    assert.equal(result.reply.text, 'hello');
  });

  it('honours a direct access block across subsequent direct walks and reports zero sends', async () => {
    const accessBlocks = new Map();
    await assert.rejects(completeWithFailover(horde, [], async () => { throw blocked(); },
      null, { accessBlocks }), err => {
      assert.equal(gatewayFallbackReason(err), 'provider-ip-block');
      assert.equal(isRetryableFailover(err), false);
      return true;
    });
    assert.ok(accessBlocks.get('direct:horde') - Date.now() > 590_000);
    let called = false;
    await assert.rejects(completeWithFailover(horde, [], async () => { called = true; },
      null, { accessBlocks }), err => {
      assert.match(chainFailureLines(err).join(' '), /Horde blocked access/);
      assert.equal(err.attempts.filter(a => !a.skipped).length, 0);
      return true;
    });
    assert.equal(called, false);
  });

  it('caps a huge IP-block retry-after instead of parking Horde for a day', async () => {
    const accessBlocks = new Map();
    const huge = () => Object.assign(new Error('Horde 403 (TimeoutIP): retry-after: 86400'), { status: 403 });
    await assert.rejects(completeWithFailover(horde, [], async () => { throw huge(); },
      null, { accessBlocks, retryBaseMs: 0 }));
    const parkMs = accessBlocks.get('direct:horde') - Date.now();
    assert.ok(parkMs > 0 && parkMs <= MAX_IP_BLOCK_PARK_MS, `park ${parkMs}ms exceeds cap`);
  });

  it('does not treat a plain 403 as an IP block', async () => {
    const calls = [];
    const result = await completeWithFailover(horde, [], async model => {
      calls.push(model.id);
      if (model.id === 'horde-one') throw Object.assign(new Error('Horde 403: forbidden'), { status: 403 });
      return { text: 'hello' };
    }, null, { pinFirst: horde[0], accessBlocks: new Map() });
    assert.deepEqual(calls, ['horde-one', 'horde-two']);
    assert.equal(result.reply.text, 'hello');
  });
});

it('extended wait automatically recovers a read-only review beyond the standard retry cap', async () => {
  const options = localReviewRetryOptions({ tools: ['read_file'], explicitSeconds: 900, budgetMs: 900_000 });
  let calls = 0;
  const delays = [];
  const result = await retryChainWalk(async () => {
    if (++calls < 4) throw new FailoverError('down', [{ error: 'fetch failed' }]);
    return 'answer';
  }, { ...options, sleep: async delay => delays.push(delay) });
  assert.equal(result, 'answer');
  assert.deepEqual(delays, [15_000, 30_000, 60_000]);
});

it('extended wait excludes shell, write, reconnaissance, access denials and quotas', async () => {
  const opts = { tools: ['read_file'], explicitSeconds: 900, budgetMs: 900_000 };
  for (const config of [{ recon: true }, { tools: ['read_file', 'bash'] }, { tools: ['write_file'] }, { explicitSeconds: null }]) {
    assert.deepEqual(localReviewRetryOptions({ ...opts, ...config }), {});
  }
  for (const error of ['Horde 403 (TimeoutIP): blocked', '429 rate limit', 'unusable reply', 'Horde timed out waiting in the queue']) {
    const reject = new FailoverError('down', [{ error }, { error: 'fetch failed' }]);
    await assert.rejects(retryChainWalk(async () => { throw reject; }, {
      ...localReviewRetryOptions(opts), sleep: async () => assert.fail('must not retry'),
    }), err => err === reject);
  }
});

describe('mixed parked + dead-leg walk still measures the park wait', () => {
  it('carries quotaWaitMs when unparked routes dead-end and parked routes reopen soon', async () => {
    const tr = new FailureTracker();
    tr.recordQuota('horde', { retryAfterSeconds: 60 });
    tr.parkProvider('venice-guest', 900_000);
    const models = [
      M('horde-one', 'horde', 'horde', true),
      M('kilo-one', 'kilo', 'none'),
      { ...M('deepseek-v4-1-flash-uncensored', 'venice-guest', 'none'), label: 'venice uncensored' },
    ];
    await assert.rejects(
      completeWithFailover(models, [], async () => { throw new Error('401 unauthorized'); }, tr, { retryBaseMs: 0 }),
      (err) => {
        assert.ok(err.quotaWaitMs > 0 && err.quotaWaitMs <= 60_000, `quotaWaitMs=${err.quotaWaitMs}`);
        return true;
      },
    );
  });

  it('does not manufacture a wait when an unparked route was never tried', async () => {
    const tr = new FailureTracker();
    tr.recordQuota('horde', { retryAfterSeconds: 60 });
    const models = [
      M('horde-one', 'horde', 'horde', true),
      M('kilo-one', 'kilo', 'none'),
      M('llm7-one', 'llm7', 'none'),
      M('poll-one', 'pollinations', 'none'),
      // Beyond the three-provider diversity reach: still untried,
      // so no park wait may be manufactured from horde's quota.
      M('hf-one', 'hf', 'none'),
      M('bro-one', 'bro', 'none'),
    ];
    await assert.rejects(
      completeWithFailover(models, [], async () => { throw new Error('401 unauthorized'); }, tr, { retryBaseMs: 0, maxAttempts: 1 }),
      (err) => {
        assert.equal(err.quotaWaitMs, undefined);
        return true;
      },
    );
  });
});

describe('completion hunt 2026-12-16: stickiness and dead-rung parking', () => {
  it('the rung that answered the last step goes first on the next walk', async () => {
    const tr = new FailureTracker();
    const models = [
      M('koboldcpp/Qwen3.5-35B-A3B-heretic-v2', 'horde', 'horde', true),
      M('koboldcpp/Cydonia-24B-v4zg-Q4_K_M', 'horde', 'horde', true),
      M('kilo-one', 'kilo', 'none'),
    ];
    const tried = [];
    const reply = { text: 'done', toolCalls: [] };
    // First walk: top rung fails, Cydonia answers.
    await completeWithFailover(models, [], async (m) => {
      tried.push(m.id);
      if (m.id.includes('Qwen3.5')) throw new Error('503 unavailable');
      return reply;
    }, tr, { retryBaseMs: 0, routeClass: 'heavy' });
    assert.ok(tried[0].includes('Qwen3.5'));
    // Second walk (next model step): warm Cydonia first, no re-walk.
    tried.length = 0;
    await completeWithFailover(models, [], async (m) => { tried.push(m.id); return reply; }, tr, { retryBaseMs: 0, routeClass: 'heavy' });
    assert.ok(tried[0].includes('Cydonia'), `expected warm rung first, got ${tried[0]}`);
    assert.equal(tried.length, 1);
  });

  it('a weak rung does not stick over stronger routes on heavy work', async () => {
    const tr = new FailureTracker();
    tr.recordSuccess('horde', 'koboldcpp/L3-8B-Stheno-v3.2');
    const models = [
      M('koboldcpp/Qwen3.5-35B-A3B-heretic-v2', 'horde', 'horde', true),
      M('koboldcpp/L3-8B-Stheno-v3.2', 'horde', 'horde', true),
    ];
    const tried = [];
    await completeWithFailover(models, [], async (m) => { tried.push(m.id); return { text: 'ok', toolCalls: [] }; }, tr, { retryBaseMs: 0, routeClass: 'heavy' });
    assert.ok(tried[0].includes('Qwen3.5'), `expected strong rung first, got ${tried[0]}`);
  });

  it('a NoEligibleWorker rung is parked and demoted, never excluded', async () => {
    const tr = new FailureTracker();
    const models = [
      M('koboldcpp/Cydonia-24B-v4zg-Q4_K_M', 'horde', 'horde', true),
      M('koboldcpp/Qwen3.5-35B-A3B-heretic-v2', 'horde', 'horde', true),
    ];
    const err = new Error('Horde 403 (NoEligibleWorker): No online worker can serve this request.');
    err.status = 403; err.rc = 'NoEligibleWorker';
    await completeWithFailover(models, [], async (m) => {
      if (m.id.includes('Cydonia')) throw err;
      return { text: 'ok', toolCalls: [] };
    }, tr, { retryBaseMs: 0 });
    assert.equal(tr.modelParked('horde', 'koboldcpp/Cydonia-24B-v4zg-Q4_K_M'), true);
    const plan = buildFailoverPlan(models, tr);
    assert.equal(plan.length, 2, 'parked rung demoted, not dropped');
    assert.ok(plan[0].id.includes('Qwen3.5'));
  });
});

describe('route health reorders the live walk', () => {
  const ok = { text: 'ok', toolCalls: [] };
  const horde35 = (id, extra = {}) => ({ ...M(id, 'horde', 'horde', true), ...extra });
  const seed = (health, route, { taskKind = 'general', ok: good = true, n = 3 } = {}) => {
    for (let i = 0; i < n; i++) {
      health.record(route, good
        ? { taskKind, ok: true, firstAttempt: true, latencyMs: 10_000 }
        : { taskKind, ok: false, failureKind: 'empty', latencyMs: 10_000 });
    }
  };

  it('cold start is exactly the current order, within the queue limits', async () => {
    const health = new RouteHealth();
    const models = [horde35('alpha-35b', { eta: 50, queued: 20 }), horde35('beta-35b', { eta: 0 })];
    assert.deepEqual(reorderPlanByHealth(models, health).map((m) => m.id), ['alpha-35b', 'beta-35b']);
    const tried = [];
    await completeWithFailover(models, [], async (m) => { tried.push(m.id); return ok; }, null,
      { retryBaseMs: 0, routeHealth: health });
    assert.deepEqual(tried, ['alpha-35b'], 'first walk unchanged with no evidence');
  });

  it('an extreme-queue Horde route is skipped before submit, even without queueRace', async () => {
    const busy = { ...horde35('koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic'), eta: 0, queued: 26000 };
    const idle = { ...horde35('Qwen/Qwen4-35B-A3B'), eta: 0, queued: 5 };
    const guest = M('deepseek-v4-1-flash-uncensored', 'venice-guest', 'none');
    const tried = [];
    const out = await completeWithFailover([busy, idle, guest], [], async (m) => {
      tried.push(m.id);
      if (m.id === busy.id) throw new Error('long-queue route must not be submitted');
      return ok;
    }, null, { retryBaseMs: 0 });
    assert.deepEqual(tried, [idle.id]);
    assert.equal(out.model.id, idle.id);
  });

  it('all Horde routes too long: fails plainly, venice-guest cap never burned automatically', async () => {
    const a = { ...horde35('koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic'), eta: 0, queued: 26000 };
    const b = { ...horde35('Qwen/Qwen4-35B-A3B'), eta: 1900, queued: 2 };
    const guest = M('deepseek-v4-1-flash-uncensored', 'venice-guest', 'none');
    const tried = [];
    const events = [];
    await assert.rejects(completeWithFailover([a, b, guest], [], async (m) => {
      tried.push(m.id);
      return ok;
    }, null, { retryBaseMs: 0, onEvent: (e) => events.push(e) }));
    assert.deepEqual(tried, [], 'no Horde submit, no automatic venice-guest burn');
    const skips = events.filter((e) => e.type === 'route-skipped' && e.reason === 'horde-queue-too-long');
    assert.equal(skips.length, 2);
    assert.ok(skips.every((e) => /queue too long/.test(e.reasonText)));
  });

  it('a failed first attempt sinks the rung on the next walk; the winner leads', async () => {
    const health = new RouteHealth();
    const models = [horde35('alpha-35b'), horde35('beta-35b'), horde35('gamma-35b')];
    const tried1 = [];
    const first = await completeWithFailover(models, [], async (m) => {
      tried1.push(m.id);
      if (m.id === 'alpha-35b') throw new Error('down');
      return ok;
    }, null, { retryBaseMs: 0, routeHealth: health });
    assert.deepEqual(tried1, ['alpha-35b', 'beta-35b']);
    assert.equal(first.model.id, 'beta-35b');
    // Health learned from the walk itself, no manual seeding.
    assert.ok(health.score('horde/alpha-35b') < 0.5);
    assert.ok(health.score('horde/beta-35b') > 0.5);
    const tried2 = [];
    await completeWithFailover(models, [], async (m) => { tried2.push(m.id); return ok; }, null,
      { retryBaseMs: 0, routeHealth: health });
    assert.deepEqual(tried2, ['beta-35b'], 'proven rung now answers on attempt 1');
    // And when beta starts failing, gamma (neutral) passes both.
    const tried3 = [];
    await completeWithFailover(models, [], async (m) => {
      tried3.push(m.id);
      if (m.id === 'beta-35b') throw new Error('down');
      return ok;
    }, null, { retryBaseMs: 0, routeHealth: health });
    assert.equal(tried3[0], 'beta-35b');
    const tried4 = [];
    await completeWithFailover(models, [], async (m) => { tried4.push(m.id); return ok; }, null,
      { retryBaseMs: 0, routeHealth: health });
    assert.equal(tried4[0], 'gamma-35b', 'fresh failure demoted beta behind untried gamma');
  });

  it('a refusal-like reply is the answer, stays first and is not retried', async () => {
    const health = new RouteHealth();
    const models = [horde35('alpha-35b'), horde35('beta-35b')];
    const tried = [];
    const text = "I'm sorry, but I cannot assist.";
    const out = await completeWithFailover(models, [], async (m) => {
      tried.push(m.id);
      return m.id === 'alpha-35b' ? { text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } } : ok;
    }, null, { retryBaseMs: 0, routeHealth: health });
    assert.deepEqual(tried, ['alpha-35b']);
    assert.equal(out.reply.text, text);
    assert.equal(out.reply.assistantMessage.content, text);
    assert.equal(out.attempts[0].ok, true);
  });

  it('exact pin wins over health; preference pin is not reordered either', async () => {
    const health = new RouteHealth();
    seed(health, 'horde/alpha-35b', { ok: false, n: 5 });
    seed(health, 'horde/beta-35b', { ok: true, n: 5 });
    const models = [horde35('alpha-35b'), horde35('beta-35b')];
    const tried = [];
    const out = await completeWithFailover(models, [], async (m) => { tried.push(m.id); return { ...ok, servedModel: m.id }; }, null,
      { retryBaseMs: 0, routeHealth: health, pinFirst: models[0], pinStrict: true });
    assert.deepEqual(tried, ['alpha-35b']);
    assert.equal(out.model.id, 'alpha-35b');
    const tried2 = [];
    await completeWithFailover(models, [], async (m) => { tried2.push(m.id); return ok; }, null,
      { retryBaseMs: 0, routeHealth: health, pinFirst: models[0] });
    assert.deepEqual(tried2, ['alpha-35b']);
  });

  it('a pinned Horde worker falls back to horde/any when that worker fails', async () => {
    const pinned = horde35('alpha-pinned-fallback');
    const anyHorde = M('any', 'horde', 'horde', true);
    const tried = [];
    const out = await completeWithFailover([pinned, anyHorde], [], async (m) => {
      tried.push(m.id);
      if (m.id === pinned.id) throw new Error('unusable reply');
      return ok;
    }, null, { retryBaseMs: 0, pinFirst: pinned, pinStrict: true });
    assert.deepEqual(tried, [pinned.id, 'any']);
    assert.equal(out.model.id, 'any');
  });

  it('venice-guest is never promoted by health, however good its record', async () => {
    const health = new RouteHealth();
    seed(health, 'venice-guest/deepseek-uncensored', { ok: true, n: 8 });
    seed(health, 'horde/alpha-35b', { ok: false, n: 5 });
    const models = [horde35('alpha-35b'), M('deepseek-uncensored', 'venice-guest', 'none')];
    const tried = [];
    await completeWithFailover(models, [], async (m) => { tried.push(m.provider); return ok; }, null,
      { retryBaseMs: 0, routeHealth: health });
    assert.deepEqual(tried, ['horde'], 'horde still walks before the capped last resort');
    const plan = reorderPlanByHealth(buildFailoverPlan(models, null, { includeVeniceGuest: true }), health);
    assert.equal(plan[plan.length - 1].provider, 'venice-guest');
  });

  it('workhorse drives heavy, idle 320B flagship behind it; busy 320B demotes on eta despite good health', async () => {
    const glmId = 'GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3';
    const idle = { ...horde35(glmId), params: 320, eta: 10, workers: 1 };
    const qwen = horde35('qwen4-35b', { eta: 0, workers: 4 });
    const health = new RouteHealth();
    seed(health, `horde/${glmId}`, { taskKind: 'heavy', ok: false, n: 4 });
    seed(health, 'horde/qwen4-35b', { taskKind: 'heavy', ok: true, n: 4 });
    const tried = [];
    await completeWithFailover([qwen, idle], [], async (m) => { tried.push(m.id); return ok; }, null,
      { retryBaseMs: 0, routeHealth: health, routeClass: 'heavy' });
    assert.deepEqual(tried, ['qwen4-35b'], 'tier-3 workhorse drives heavy; flagship plans/reviews behind it');

    const busy = { ...idle, eta: 600, workers: 1 };
    const health2 = new RouteHealth();
    seed(health2, `horde/${glmId}`, { taskKind: 'heavy', ok: true, n: 2 });
    seed(health2, 'horde/qwen4-35b', { taskKind: 'heavy', ok: true, n: 1 });
    const tried2 = [];
    await completeWithFailover([busy, qwen], [], async (m) => { tried2.push(m.id); return ok; }, null,
      { retryBaseMs: 0, routeHealth: health2, routeClass: 'heavy' });
    assert.deepEqual(tried2, ['qwen4-35b'], 'busy 320B queue eta demotes it behind the idle flagship');
  });

  it('live queue/eta demotes a proven rung behind an idle sibling', async () => {
    const health = new RouteHealth();
    seed(health, 'horde/alpha-35b', { ok: true, n: 1 });
    const models = [horde35('alpha-35b', { eta: 300, queued: 200 }), horde35('beta-35b', { eta: 0, queued: 0 })];
    const tried = [];
    await completeWithFailover(models, [], async (m) => { tried.push(m.id); return ok; }, null,
      { retryBaseMs: 0, routeHealth: health });
    assert.deepEqual(tried, ['beta-35b']);
  });

  it('health is per task class: heavy failure does not sink the fast walk', async () => {
    const health = new RouteHealth();
    seed(health, 'horde/alpha-35b', { taskKind: 'heavy', ok: false, n: 4 });
    seed(health, 'horde/alpha-35b', { taskKind: 'fast', ok: true, n: 4 });
    const models = [horde35('alpha-35b'), horde35('beta-35b')];
    const heavy = [];
    await completeWithFailover(models, [], async (m) => { heavy.push(m.id); return ok; }, null,
      { retryBaseMs: 0, routeHealth: health, routeClass: 'heavy' });
    assert.deepEqual(heavy, ['beta-35b']);
    const fast = [];
    await completeWithFailover(models, [], async (m) => { fast.push(m.id); return ok; }, null,
      { retryBaseMs: 0, routeHealth: health, routeClass: 'fast' });
    assert.deepEqual(fast, ['alpha-35b']);
  });

  it('a cooling provider is not promoted by a good old score', async () => {
    const health = new RouteHealth();
    seed(health, 'kilo/alpha-35b', { ok: true, n: 6 });
    const tracker = new FailureTracker();
    for (let i = 0; i < 3; i++) tracker.recordFailure('kilo');
    const models = [M('alpha-35b', 'kilo', 'none', true), M('beta-35b', 'llm7', 'none', true)];
    const tried = [];
    await completeWithFailover(models, [], async (m) => { tried.push(m.id); return ok; }, tracker,
      { retryBaseMs: 0, routeHealth: health });
    assert.deepEqual(tried, ['beta-35b']);
  });

  it('stale health does not pin a dead route first', async () => {
    let t = 1_000_000;
    const health = new RouteHealth({}, { now: () => t });
    seed(health, 'horde/alpha-35b', { ok: true, n: 6 });
    t += 2 * 60 * 60 * 1000;
    seed(health, 'horde/beta-35b', { ok: true, n: 1 });
    const models = [horde35('alpha-35b'), horde35('beta-35b')];
    const tried = [];
    await completeWithFailover(models, [], async (m) => { tried.push(m.id); return ok; }, null,
      { retryBaseMs: 0, routeHealth: health });
    assert.deepEqual(tried, ['beta-35b'], 'fresh proof beats two-hour-old glory');
  });

  it('gateway-path failures do not poison health for the direct walk', async () => {
    const health = new RouteHealth();
    const models = [horde35('alpha-35b'), horde35('beta-35b')];
    const gwErr = Object.assign(new Error('BAD_MODEL unknown model'), { viaGateway: true, code: 'BAD_MODEL' });
    await completeWithFailover(models, [], async (m) => {
      if (m.id === 'alpha-35b') throw gwErr;
      return ok;
    }, null, { retryBaseMs: 0, routeHealth: health, viaGateway: true });
    assert.equal(health.hasEvidence('horde/alpha-35b'), false);
    assert.equal(health.hasEvidence('horde/beta-35b'), true);
  });
});

describe('sticky scope pins, queue backoff, provider route stats (fix list 1)', () => {
  it('pins the preferred model per scope until two consecutive failures', async () => {
    let t = 1_000_000;
    const tracker = new FailureTracker({ now: () => t });
    const models = [M('beta-35b', 'llm7', 'none', true), M('alpha-35b', 'kilo', 'none', true)];
    tracker.pinScope('file:src/app.js', 'kilo', 'alpha-35b');
    await completeWithFailover(models, [], async (m) => {
      assert.equal(m.id, 'alpha-35b');
      return { text: 'ok' };
    }, tracker, { scope: 'file:src/app.js', retryBaseMs: 0 });
    assert.equal(tracker.pinnedForScope('file:src/app.js')?.modelId, 'alpha-35b');
    tracker.noteScopeFailure('file:src/app.js', 'kilo', 'alpha-35b');
    assert.equal(tracker.pinnedForScope('file:src/app.js')?.modelId, 'alpha-35b', 'one failure keeps the pin');
    tracker.noteScopeFailure('file:src/app.js', 'kilo', 'alpha-35b');
    assert.equal(tracker.pinnedForScope('file:src/app.js'), null, 'pin released after two failures');
    tracker.lastSuccess = null;
    tracker.recordRouteStat('kilo', 'alpha-35b', false);
    tracker.recordRouteStat('kilo', 'alpha-35b', false);
    const tried = [];
    await completeWithFailover(models, [], async (m) => { tried.push(m.id); return { text: m.id }; },
      tracker, { scope: 'file:src/app.js', retryBaseMs: 0 });
    assert.equal(tried[0], 'beta-35b', 'fewest failures wins when no pin is valid');
  });

  it('queue timeouts cool a model with 45s doubling backoff and demote it', () => {
    let t = 100_000;
    const tracker = new FailureTracker({ now: () => t });
    tracker.recordQueueTimeout('horde', 'congested', 123);
    const first = tracker.queueCooldownRemainingMs('horde', 'congested');
    assert.equal(first, 45_000);
    tracker.recordQueueTimeout('horde', 'congested', 123);
    assert.ok(tracker.queueCooldownRemainingMs('horde', 'congested') > 45_000);
    assert.ok(tracker.queueCooldownRemainingMs('horde', 'congested') <= 90_000);
    t += 200_000;
    assert.equal(tracker.queueCooldownRemainingMs('horde', 'congested'), 0);
  });

  it('aggregates provider route stats one line per model', () => {
    const tracker = new FailureTracker();
    tracker.recordRouteStat('horde', 'worker-a', false);
    tracker.recordRouteStat('horde', 'worker-a', false);
    tracker.recordRouteStat('horde', 'worker-a', true);
    tracker.recordRouteStat('kilo', 'x', true);
    assert.deepEqual(tracker.routeStatsSummary(), [
      'horde/worker-a — used 1, failed 2',
      'kilo/x — used 1, failed 0',
    ]);
    assert.equal(tracker.routeFailures('horde', 'worker-a'), 2);
  });

  it('route error memory demotes a route after the same model error twice', () => {
    const tracker = new FailureTracker();
    const models = [M('a', 'horde', 'horde', true), M('b', 'horde', 'horde', true)];
    tracker.recordRouteError('horde', 'a', 'unusable reply');
    assert.equal(tracker.routeErrorDeprioritized('horde', 'a'), false);
    tracker.recordRouteError('horde', 'a', 'unusable reply');
    assert.equal(tracker.routeErrorDeprioritized('horde', 'a'), true);
    assert.match(tracker.routeErrorSummary().join('\n'), /horde\/a.*unusable reply×2.*deprioritised/);
    assert.deepEqual(buildFailoverPlan(models, tracker).map((m) => m.id), ['b', 'a']);
    // Still in the ladder: a healthy route hitting an error still falls back.
    assert.equal(buildFailoverPlan(models, tracker).length, 2);
  });

  it('strict pin switches to the fallback ladder after model errors, never on provider errors', async () => {
    const models = [M('pinned', 'kilo', 'none', true), M('fallback', 'llm7', 'none', true)];
    const raw = '<tool_call>{oops not json}</tool_call>';
    const bad = { text: raw, toolCalls: [], servedModel: 'pinned', assistantMessage: { role: 'assistant', content: raw } };
    const seen = [];
    const { model } = await completeWithFailover(models, [{ role: 'user', content: 'go' }], async (m) => {
      seen.push(m.id);
      if (m.id === 'pinned') return bad;
      return { text: 'from fallback', toolCalls: [], assistantMessage: { role: 'assistant', content: 'from fallback' } };
    }, null, { pinFirst: { provider: 'kilo', id: 'pinned' }, pinStrict: true });
    assert.equal(model.id, 'fallback');
    assert.deepEqual(seen, ['pinned', 'pinned', 'fallback']);
    // Provider/network failure on a strict pin stays exact (no substitution).
    await assert.rejects(
      () => completeWithFailover(models, [{ role: 'user', content: 'go' }], async () => {
        throw new Error('connect ECONNREFUSED 127.0.0.1:9');
      }, null, { pinFirst: { provider: 'kilo', id: 'pinned' }, pinStrict: true, maxAttempts: 1 }),
      (err) => err instanceof FailoverError && err.attempts.every((a) => a.modelId === 'pinned'),
    );
  });
});
