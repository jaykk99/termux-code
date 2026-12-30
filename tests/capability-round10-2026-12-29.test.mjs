import { readFileSync } from 'node:fs';
/**
 * Round 10 owner brief 2026-12-29.
 *
 * Regressions for the live round-9/round-10 failures:
 *  - long direct-answer prompts must not be classified as a test command or
 *    seeded with generic test/contract steps that stay open forever;
 *  - provider queue wait must pause the build deadline (not consume task time);
 *  - Horde empty/degenerate replies get one bounded retry, a short retry queue
 *    wait, and then move to the next uncensored worker at once;
 *  - the default two-model route must fall through from DeepSeek to the GLM
 *    uncensored row (only a manual pin stays family-scoped).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { complete, clearHordeProbeCache } from '../lib/agent.mjs';
import { clearHordeWorkerMemory } from '../lib/models.mjs';
import { classifyRequestLine, evaluateRequestLines, requestLines } from '../lib/thinking-system.mjs';
import { outlineFirstStepPlan } from '../lib/big-prompt-contract.mjs';
import { shiftDeadlineForProviderWait, waitForBuildBudget } from '../lib/build-budget.mjs';
import { uncensoredRouteFamilyFor } from '../lib/only-two-models.mjs';
import { directModels, uncensoredOnlyRoutes } from '../lib/models.mjs';
import { buildFailoverPlan, routeTimeoutMsFor } from '../lib/failover.mjs';

function longInputPrompt() {
  const head = 'ROUND9 LONG INPUT TEST. Read the whole text and find the line with the marker NEEDLE-7Q9Z-4421.\n';
  const lines = [];
  let n = 0;
  while (head.length + lines.join('').length < 99_000) {
    n += 1;
    lines.push(`line ${String(n).padStart(5, '0')}: the quick brown fox jumps over the lazy dog ${n % 97}.\n`);
  }
  const tail = 'FINAL MARKER LINE: NEEDLE-7Q9Z-4421. Write exactly NEEDLE-7Q9Z-4421 into a file named answer.txt and reply with it.\n';
  return head + lines.join('') + tail;
}

test('round10 t6: a direct answer-file request accepts the exact answer file without a test step', () => {
  const prompt = longInputPrompt();
  assert.ok(prompt.length > 99_000);
  const first = requestLines(prompt)[0];
  assert.notEqual(classifyRequestLine(first.raw).kind, 'command', 'title word TEST must not make line 1 a test command');
  const evidence = {
    changed: ['answer.txt'],
    contentsByFile: { 'answer.txt': 'NEEDLE-7Q9Z-4421\n' },
    checks: [],
    pages: [],
    exists: (f) => f === 'answer.txt',
    answer: 'NEEDLE-7Q9Z-4421',
  };
  const check = evaluateRequestLines(prompt, evidence);
  assert.equal(check.ok, true, check.unmetText);
  const plan = outlineFirstStepPlan(prompt, [], prompt.split('\n'), ['answer.txt']);
  assert.equal(plan.length, 1, JSON.stringify(plan));
  assert.match(plan[0], /Write answer\.txt now with exactly the requested content/);
  assert.ok(!plan.some((s) => /Run the tests|smoke check|Let the deterministic finish|Check every exact contract line|If more source is needed/.test(s)));
});

test('round10 t6: real test/run lines still require a passing check (verification not weakened)', () => {
  const line = 'Run `node --test` and report the result.';
  assert.equal(classifyRequestLine(line).kind, 'command');
  const check = evaluateRequestLines(line, {
    changed: [], contentsByFile: {}, checks: [], pages: [], exists: () => false, answer: 'done',
  });
  assert.equal(check.ok, false);
  assert.match(check.unmetText, /no passing check recorded/);
  const withCheck = evaluateRequestLines(line, {
    changed: [], contentsByFile: {}, checks: [{ command: 'node --test', status: 'passed' }], pages: [], exists: () => false, answer: 'done',
  });
  assert.equal(withCheck.ok, true, withCheck.unmetText);
});

test('round10 budget: provider queue wait shifts the build deadline and does not eat task time', () => {
  const now = 1_000_000;
  const deadline = now + 60_000;
  const shifted = shiftDeadlineForProviderWait(deadline, 300_000);
  assert.equal(shifted, deadline + 300_000);
  assert.equal(shiftDeadlineForProviderWait(null, 300_000), null);
  assert.equal(shiftDeadlineForProviderWait(deadline, 0), deadline);
  const wait = waitForBuildBudget({ providerWaitMs: 400_000, stepCeilingMs: 300_000, deadlineMs: shifted, now });
  assert.equal(wait.remainingMs, 360_000, 'the full remaining task time is still available after the wait');
  assert.equal(wait.ms, 360_000);
  assert.equal(wait.ceilingMs, 300_000);
});

test('round10 t4: Horde empty/degenerate retry is bounded to one short-wait retry, then next uncensored worker', async () => {
  const A = 'koboldcpp/L3-8B-Stheno-v3.2-GGUF';
  const B = 'koboldcpp/Judas-Uncensored-3.2-1B.Q8';
  const hordeModel = {
    id: 'any', provider: 'horde', providerLabel: 'AI Horde',
    source: 'direct', free: true, auth: 'horde',
    url: 'https://aihorde.net/api/v2/generate/text/async',
  };
  const jsonRes = (body) => ({ ok: true, status: 200, json: async () => body });
  const realFetch = globalThis.fetch;
  const submits = [];
  const jobs = [];
  const statuses = [];
  clearHordeProbeCache();
  clearHordeWorkerMemory();
  globalThis.fetch = async (url, options = {}) => {
    const u = String(url);
    if (u.includes('/status/models')) {
      return jsonRes([
        { name: A, count: 1, eta: 0, performance: 18, jobs: 4 },
        { name: B, count: 1, eta: 0, performance: 5, jobs: 1 },
      ]);
    }
    if (u.endsWith('/async')) {
      submits.push(JSON.parse(options.body));
      return jsonRes({ id: `job-r10-${submits.length}` });
    }
    if (u.includes('job-r10-1') || u.includes('job-r10-2')) {
      return jsonRes({ done: true, generations: [{ text: '', worker_name: 'WorkerA', model: A }] });
    }
    return jsonRes({ done: true, generations: [{ text: 'next worker answered', worker_name: 'WorkerB', model: B }] });
  };
  try {
    const reply = await complete(hordeModel, [{ role: 'user', content: 'say hi' }], {}, [], {
      hordeQueueBudgetMs: 600_000,
      onHordeJob: (j) => jobs.push(j),
      onProviderStatus: (s) => statuses.push(s),
    });
    assert.equal(reply.text, 'next worker answered');
    assert.equal(reply.hordeWorker, B);
    // A is retried once only ([A,B] -> [A]); the second empty reply moves to B.
    assert.deepEqual(submits.map((s) => s.models), [[A, B], [A], [B]]);
    assert.equal(jobs.length, 3);
    assert.equal(jobs[0].budgetMs, 600_000, 'initial submit keeps the configured queue budget');
    assert.ok(jobs[1].budgetMs <= 60_000, `empty-reply retry queue wait is bounded: ${jobs[1].budgetMs}`);
    assert.ok(jobs[2].budgetMs <= 60_000, `worker-switch after degenerate reply is bounded: ${jobs[2].budgetMs}`);
    assert.ok(statuses.some((s) => s.status === 'resubmit' && /empty/.test(s.reason || '')));
    assert.ok(statuses.some((s) => s.status === 'worker-switch' && s.nextWorker === B));
  } finally {
    globalThis.fetch = realFetch;
    clearHordeProbeCache();
    clearHordeWorkerMemory();
  }
});

test('round10 default route: not pinned means both uncensored families are eligible for failover', () => {
  const pool = [
    ...directModels({}),
    {
      provider: 'horde', id: 'GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3',
      label: 'AI Horde GLM Steam 320B', free: true, auth: 'horde', source: 'horde',
    },
  ];
  const all = uncensoredOnlyRoutes(pool, uncensoredRouteFamilyFor({ id: 'deepseek-v4.1-flash-abliterated' }, false));
  const keys = all.map((m) => `${m.provider}/${m.id}`);
  assert.ok(keys.includes('abliteratedai/deepseek-v4.1-flash-abliterated'));
  assert.ok(keys.includes('abliteratedai/glm-5.3-flash-abliterated'));
  assert.ok(keys.some((k) => k.startsWith('horde/') && /GLM-Steam/i.test(k)));
  const planKeys = buildFailoverPlan(all, null).map((m) => `${m.provider}/${m.id}`);
  assert.ok(planKeys.some((k) => /abliteratedai\/deepseek/i.test(k)));
  assert.ok(planKeys.some((k) => /horde\/.*GLM-Steam/i.test(k)), 'default route can fall through to the GLM uncensored row');
  // A manual pin stays family-scoped so it never silently substitutes another family.
  assert.equal(uncensoredRouteFamilyFor({ id: 'glm-5.3-flash-abliterated' }, true), 'glm');
  assert.equal(uncensoredRouteFamilyFor({ id: 'deepseek-v4.1-flash-abliterated' }, true), 'deepseek');
  const pinnedDeepSeek = uncensoredOnlyRoutes(pool, uncensoredRouteFamilyFor({ id: 'deepseek-v4.1-flash-abliterated' }, true));
  assert.ok(pinnedDeepSeek.every((m) => /deepseek/i.test(m.id)));
});

test('round10 default route: fast preference does not cut Horde queue wait to 12s', () => {
  const horde = {
    provider: 'horde', auth: 'horde', id: 'GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3',
    label: 'AI Horde GLM Steam 320B', free: true, source: 'horde',
  };
  const flm = { provider: 'flm', auth: 'none', id: 'flm-auto', label: 'FLM', free: true };
  const opts = {
    fastRoutePreference: true,
    routeTimeoutMs: 55_000,
    timeouts: { callWaitMs: 55_000, providerWaitMs: 420_000, stallMs: 90_000 },
  };
  assert.equal(routeTimeoutMsFor(opts, 0, horde), 55_000, 'Horde fallback keeps its 55s queue/call wait');
  assert.ok(routeTimeoutMsFor(opts, 0, flm) <= 12_000, 'fast direct route still uses the 12s cap');
});

test('round10 /model picker rows carry the real uncensored count out of 200', () => {
  const src = readFileSync(new URL('../bin/termux-code.mjs', import.meta.url), 'utf8');
  const rowsSrc = readFileSync(new URL('../lib/only-two-models.mjs', import.meta.url), 'utf8');
  assert.match(src, /if \(m\.usage\) badges\.push\(m\.usage\)/, 'picker row badge includes usage from onlyTwoModelRows');
  assert.ok(rowsSrc.includes('const usage = `${used}/${DAILY_TARGET} used, ${left} left today`'), 'usage format is used/target out of 200');
});

test('round10 budget: the paused build timer is re-armed even when a provider call waits 0 ms', () => {
  const src = readFileSync(new URL('../bin/termux-code.mjs', import.meta.url), 'utf8');
  assert.ok(src.includes('// Always re-arm: completeFor paused the timer'), 'extendBuildClockBy re-arms on zero wait');
  assert.ok(src.includes('pauseBuildBudgetTimer();\n    sessionSwarmTiming.beginProviderWait();'), 'provider wait pauses the build timer before waiting');
  assert.ok(src.includes('const providerWaitEndedMs = sessionSwarmTiming.endProviderWait();'), 'provider wait end is measured');
  assert.ok(src.includes('const excludedWaitMs = callOutcome?.err instanceof ProviderWaitLimitError ? 0 : providerWaitEndedMs;\n      extendBuildClockBy(excludedWaitMs);'), 'provider wait end shifts and re-arms the clock (a wait-limit failure still counts)');
});
