/**
 * Tests for lib/task-routing.mjs — task-based model routing within the
 * uncensored pool — and its ordering hook in lib/failover.mjs.
 * Run: node --test tests/task-routing.test.mjs
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyTaskRoute,
  modelTier,
  orderRoutes,
  routingEnabled,
  ROUTE_CLASSES,
} from '../lib/task-routing.mjs';
import {
  FailureTracker,
  completeWithFailover,
} from '../lib/failover.mjs';
import { runFailoverTurn } from '../bin/termux-code.mjs';

// Fixtures are uncensored-lineage by label marker, like failover.test.mjs:
// the plan is uncensored-only, so a neutral fixture would be filtered out.
const M = (id, provider, auth, extra = {}) => ({
  id, provider, auth, source: 'direct', label: `${id} uncensored`, free: false, ...extra,
});
const msg = [{ role: 'user', content: 'do it' }];

describe('classifyTaskRoute()', () => {
  it('routes heavy planning / multi-file refactoring / deep debugging to heavy', () => {
    for (const prompt of [
      'Refactor the auth module across multiple files and rewrite the session handling',
      'Migrate the API from REST to GraphQL end to end',
      'Audit the whole codebase for security issues before the production deploy',
      'Debug the crash when the server restarts intermittently',
      'Plan the migration of the billing system to the new architecture',
      'Rewrite the entire frontend in the new framework',
    ]) {
      const { routeClass, reason } = classifyTaskRoute(prompt);
      assert.equal(routeClass, 'heavy', prompt);
      assert.match(reason, /keyword|effort=deep/, prompt);
    }
  });

  it('routes commit messages, summaries, syntax fixes, and one-liners to fast', () => {
    for (const prompt of [
      'Write a commit message for these changes',
      'Summarize this file for me',
      'Fix the syntax error on line 12',
      'Fix the typo in the README',
      'What is the capital of France?',
    ]) {
      const { routeClass, reason } = classifyTaskRoute(prompt);
      assert.equal(routeClass, 'fast', prompt);
      assert.ok(reason.length > 0, prompt);
    }
  });

  it('a short-output task wins over heavy keywords in the same prompt', () => {
    assert.equal(classifyTaskRoute('Write a commit message for the refactor').routeClass, 'fast');
    assert.equal(classifyTaskRoute('Summarize the multi-file refactor').routeClass, 'fast');
  });

  it('routes build, research and debug work to heavy; small work stays fast', () => {
    // Build tasks research how first and build to a quality bar, so
    // they belong on the strongest rungs (2026-12-14 smarter routing).
    assert.equal(classifyTaskRoute('Implement a dark mode toggle in the settings page').routeClass, 'heavy');
    assert.equal(classifyTaskRoute('Build a budget tracker').routeClass, 'heavy');
    assert.equal(classifyTaskRoute('Research the best caching approach for this').routeClass, 'heavy');
    assert.equal(classifyTaskRoute('Fix the bug where login fails').routeClass, 'heavy');
    assert.equal(classifyTaskRoute('Fix the syntax error on line 12').routeClass, 'fast');
  });

  it('falls back to the effort classification when no pattern matches', () => {
    // Long, multi-part work reads deep; a short question reads fast.
    assert.equal(classifyTaskRoute(
      'Compare the three caching approaches we discussed last week, weigh the trade-offs for read-heavy versus write-heavy workloads, estimate the implementation cost of each in days, rank them by risk, and recommend one with reasons, including what would change the recommendation if traffic doubles next quarter and how we would roll it back safely',
    ).routeClass, 'heavy');
    assert.equal(classifyTaskRoute('hello').routeClass, 'fast');
  });

  it('names the reason so a bad routing decision is diagnosable', () => {
    const { reason } = classifyTaskRoute('Refactor the billing module');
    assert.match(reason, /refactor/i);
  });
});

describe('modelTier()', () => {
  it('ranks by parameter count from the id', () => {
    assert.equal(modelTier(M('nousresearch/hermes-4-405b', 'openrouter', 'bearer')), 2); // old RP lineage caps below flagships, size alone no longer seats it first
    assert.equal(modelTier(M('Qwen3.5-35B-Heretic', 'horde', 'horde')), 2);
    assert.equal(modelTier(M('Rocinante-X-12B', 'horde', 'horde')), 1);
    assert.equal(modelTier(M('Judas-Uncensored-3.2-1B', 'horde', 'horde')), 0);
  });

  it('ranks the flagship 1M-context families as large without a B-number', () => {
    assert.equal(modelTier(M('dealignai-deepseek-v4.1-flash-uncensored-fp8:free', 'oneai', 'bearer')), 3);
    assert.equal(modelTier(M('glm-5-3-flash-uncensored', 'llm7', 'bearer')), 3);
  });

  it('treats a model with no size evidence as medium, never promoted or demoted', () => {
    assert.equal(modelTier(M('bro', 'bro', 'none')), 1);
    assert.equal(modelTier(M('venice-uncensored-1-2', 'venice', 'bearer')), 1);
  });
});

describe('orderRoutes()', () => {
  const tinyHorde = M('Judas-Uncensored-3.2-1B', 'horde', 'horde', { free: true });
  const smallHorde = M('L3-8B-Stheno', 'horde', 'horde', { free: true });
  const deepseek = M('dealignai-deepseek-v4.1-flash-uncensored-fp8:free', 'oneai', 'bearer', { free: true, tools: true, ctx: 1_000_000 });
  const hermes = M('nousresearch/hermes-4-405b', 'openrouter', 'bearer', { tools: true });
  const hfQwen = M('0bserverx/Qwen3.8-27B-Heretic-Abliterated-Uncensored-GGUF', 'hf', 'hf', { free: true });
  const guest = M('deepseek-v4-1-flash-uncensored', 'venice-guest', 'venice-guest', { free: true, tools: true });
  const pool = [tinyHorde, smallHorde, deepseek, hermes, hfQwen, guest];

  it('orders heavy strongest first and keeps venice-guest last', () => {
    const ordered = orderRoutes(pool, 'heavy');
    assert.deepEqual(ordered.map((m) => m.id), [
      'dealignai-deepseek-v4.1-flash-uncensored-fp8:free',
      '0bserverx/Qwen3.8-27B-Heretic-Abliterated-Uncensored-GGUF',
      'nousresearch/hermes-4-405b',
      'L3-8B-Stheno',
      'Judas-Uncensored-3.2-1B',
      'deepseek-v4-1-flash-uncensored',
    ]);
  });

  it('orders fast smallest first and keeps venice-guest last', () => {
    const ordered = orderRoutes(pool, 'fast');
    assert.deepEqual(ordered.map((m) => m.id), [
      'Judas-Uncensored-3.2-1B',
      'L3-8B-Stheno',
      'nousresearch/hermes-4-405b',
      'dealignai-deepseek-v4.1-flash-uncensored-fp8:free',
      '0bserverx/Qwen3.8-27B-Heretic-Abliterated-Uncensored-GGUF',
      'deepseek-v4-1-flash-uncensored',
    ]);
  });

  it('leaves balanced (and unknown classes) in the fixed failover order', () => {
    assert.deepEqual(orderRoutes(pool, 'balanced'), pool);
    assert.deepEqual(orderRoutes(pool, 'nope'), pool);
    assert.deepEqual(orderRoutes(pool, null), pool);
  });

  it('never drops a route and never mutates the input', () => {
    const before = [...pool];
    const ordered = orderRoutes(pool, 'heavy');
    assert.equal(ordered.length, pool.length);
    assert.deepEqual(pool, before);
    assert.notEqual(ordered, pool);
  });

  it('keeps a cooling-down provider demoted even when it is the strongest', () => {
    const tracker = new FailureTracker();
    for (let i = 0; i < 3; i++) tracker.recordFailure('openrouter');
    assert.equal(tracker.isCoolingDown('openrouter'), true);
    const ordered = orderRoutes(pool, 'heavy', tracker);
    assert.deepEqual(ordered.map((m) => m.id), [
      'dealignai-deepseek-v4.1-flash-uncensored-fp8:free',
      '0bserverx/Qwen3.8-27B-Heretic-Abliterated-Uncensored-GGUF',
      'L3-8B-Stheno',
      'Judas-Uncensored-3.2-1B',
      'nousresearch/hermes-4-405b',
      'deepseek-v4-1-flash-uncensored',
    ]);
  });

  it('exposes exactly the three route classes', () => {
    assert.deepEqual([...ROUTE_CLASSES].sort(), ['balanced', 'fast', 'heavy']);
  });
});

describe('routingEnabled()', () => {
  it('defaults on', () => {
    assert.equal(routingEnabled({}, {}), true);
    assert.equal(routingEnabled(), true);
  });

  it('the config knob turns it off', () => {
    assert.equal(routingEnabled({ taskRouting: false }, {}), false);
    assert.equal(routingEnabled({ taskRouting: true }, {}), true);
  });

  it('the env override wins over the config knob either way', () => {
    assert.equal(routingEnabled({ taskRouting: true }, { TERMUX_CODE_TASK_ROUTING: 'off' }), false);
    assert.equal(routingEnabled({ taskRouting: true }, { TERMUX_CODE_TASK_ROUTING: '0' }), false);
    assert.equal(routingEnabled({ taskRouting: false }, { TERMUX_CODE_TASK_ROUTING: 'on' }), true);
    assert.equal(routingEnabled({ taskRouting: false }, { TERMUX_CODE_TASK_ROUTING: '1' }), true);
  });
});

describe('completeWithFailover() with a route class', () => {
  const smallKeyless = M('L3-8B-Stheno', 'horde', 'horde', { free: true });
  const strongKeyed = M('dealignai-deepseek-v4.1-flash-uncensored-fp8:free', 'oneai', 'bearer', { free: true, tools: true, ctx: 1_000_000 });
  const replyFor = (model) => ({ text: `ok from ${model.provider}`, toolCalls: [], assistantMessage: { role: 'assistant', content: 'ok' } });

  it('starts a heavy run on the strongest route, not the fixed-order first', async () => {
    const tried = [];
    const { model } = await completeWithFailover(
      [smallKeyless, strongKeyed], msg,
      async (m) => { tried.push(m.id); return replyFor(m); },
      null, { routeClass: 'heavy' },
    );
    assert.deepEqual(tried, [strongKeyed.id]);
    assert.equal(model.id, strongKeyed.id);
  });

  it('starts a fast run on the smallest route', async () => {
    const tried = [];
    const { model } = await completeWithFailover(
      [strongKeyed, smallKeyless], msg,
      async (m) => { tried.push(m.id); return replyFor(m); },
      null, { routeClass: 'fast' },
    );
    assert.deepEqual(tried, [smallKeyless.id]);
    assert.equal(model.id, smallKeyless.id);
  });

  it('without a route class the fixed failover order stands (keyless first)', async () => {
    // A small keyless tool-capable route leads the fixed order (rank 0)
    // ahead of the keyed flagship (rank 1); routing is what flips that.
    const kiloSmall = M('gemma-4-uncensored', 'kilo', 'none', { free: true, tools: true });
    const tried = [];
    await completeWithFailover(
      [strongKeyed, kiloSmall], msg,
      async (m) => { tried.push(m.id); return replyFor(m); },
      null, {},
    );
    assert.deepEqual(tried, [kiloSmall.id]);
    const routed = [];
    await completeWithFailover(
      [strongKeyed, kiloSmall], msg,
      async (m) => { routed.push(m.id); return replyFor(m); },
      null, { routeClass: 'heavy' },
    );
    assert.deepEqual(routed, [strongKeyed.id]);
  });

  it('a preferred route being down falls through once weak deferral is spent', async () => {
    const tried = [];
    const tracker = new FailureTracker();
    tracker.heavyWeakDeferrals = 2; // strong rungs already retried twice
    const { model, attempts } = await completeWithFailover(
      [smallKeyless, strongKeyed], msg,
      async (m) => {
        tried.push(m.id);
        if (m.id === strongKeyed.id) throw new Error('503 upstream down');
        return replyFor(m);
      },
      tracker, { routeClass: 'heavy' },
    );
    assert.deepEqual(tried, [strongKeyed.id, strongKeyed.id, smallKeyless.id]);
    // A 503 is transient, so the route gets its one in-route retry before
    // the walk moves on; the point is the walk reaches the next route and
    // the attempt log stays honest about the one failed route.
    assert.equal(tried[0], strongKeyed.id);
    assert.equal(model.id, smallKeyless.id);
    assert.equal(attempts.filter((a) => !a.ok && !a.skipped).length, 1);
  });

  it('a manual pin always wins over routing', async () => {
    const tried = [];
    const { model } = await completeWithFailover(
      [smallKeyless, strongKeyed], msg,
      async (m) => { tried.push(m.id); return replyFor(m); },
      null, { routeClass: 'heavy', pinFirst: smallKeyless },
    );
    assert.deepEqual(tried, [smallKeyless.id]);
    assert.equal(model.id, smallKeyless.id);
  });
});

describe('runFailoverTurn() with routing', () => {
  const smallKeyless = M('L3-8B-Stheno', 'horde', 'horde', { free: true });
  const strongKeyed = M('dealignai-deepseek-v4.1-flash-uncensored-fp8:free', 'oneai', 'bearer', { free: true, tools: true, ctx: 1_000_000 });
  const replyFor = (model) => ({ text: 'ok', toolCalls: [], assistantMessage: { role: 'assistant', content: 'ok' } });

  it('routes a heavy turn to the strongest route and logs the decision', async () => {
    const tried = [];
    const lines = [];
    const origLog = console.log;
    console.log = (...args) => lines.push(args.join(' '));
    try {
      const out = await runFailoverTurn(
        smallKeyless, [smallKeyless, strongKeyed], msg, new FailureTracker(),
        async (m) => { tried.push(m.id); return replyFor(m); }, new Set(),
        { routeClass: 'heavy', routeReason: 'keyword "refactor"', verbose: true },
      );
      assert.equal(out.responseRoute.provider, 'oneai');
    } finally {
      console.log = origLog;
    }
    assert.deepEqual(tried, [strongKeyed.id]);
    assert.ok(lines.some((l) => l.includes('[route]') && l.includes('heavy') && l.includes('refactor')), lines.join('\n'));
  });

  it('a manual model keeps its pin under a heavy route class', async () => {
    const tried = [];
    await runFailoverTurn(
      smallKeyless, [smallKeyless, strongKeyed], msg, new FailureTracker(),
      async (m) => { tried.push(m.id); return replyFor(m); }, new Set(),
      { routeClass: 'heavy', routeReason: 'keyword "refactor"', manualModel: true },
    );
    assert.deepEqual(tried, [smallKeyless.id]);
  });
});

describe('heavy weak-rung deferral', () => {
  const strong = M('Qwen/Qwen4-35B-A3B', 'horde', 'horde', { free: true });
  const weak = M('koboldcpp/L3-8B-Stheno-v3.2', 'kilo', 'none', { free: true });
  const miniMagnum = M('mini-magnum-12B-uncensored', 'horde', 'horde', { free: true });

  it('caps known weak lineages at tier 1 whatever the family name', () => {
    assert.equal(modelTier(miniMagnum), 1);
    assert.equal(modelTier(M('koboldcpp/Rocinante-X-12B', 'horde', 'horde')), 1);
    assert.equal(modelTier(M('Magnum-72B-uncensored', 'horde', 'horde')), 2); // capped: older RP lineage
  });

  it('holds weak rungs out of the first two failed heavy walks, then lets them answer', async () => {
    const tracker = new FailureTracker();
    const tried = [];
    const completeFn = async (model) => {
      tried.push(model.id);
      if (model.id === strong.id) throw new Error('socket hang up');
      return { text: 'weak answer', toolCalls: [] };
    };
    for (let walk = 0; walk < 2; walk++) {
      await assert.rejects(
        completeWithFailover([strong, weak], msg, completeFn, tracker, { routeClass: 'heavy' }),
        (err) => err.weakRungsDeferred === true,
      );
    }
    assert.ok(!tried.includes(weak.id), 'weak rung never tried while deferred');
    const result = await completeWithFailover([strong, weak], msg, completeFn, tracker, { routeClass: 'heavy' });
    assert.equal(result.model.id, weak.id);
  });

  it('a strong success resets deferral; balanced walks never defer', async () => {
    const tracker = new FailureTracker();
    tracker.heavyWeakDeferrals = 2;
    tracker.recordSuccess('horde', strong.id, 'direct', 2);
    assert.equal(tracker.heavyWeakDeferrals, 0);
    const completeFn = async (model) => {
      if (model.id === strong.id) throw new Error('socket hang up');
      return { text: 'weak answer', toolCalls: [] };
    };
    const result = await completeWithFailover([strong, weak], msg, completeFn, new FailureTracker(), { routeClass: 'balanced' });
    assert.equal(result.model.id, weak.id);
  });
});
