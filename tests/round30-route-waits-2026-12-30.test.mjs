import { test } from 'node:test';
import assert from 'node:assert/strict';
import { completeWithFailover, callWithTransientRetry, isRetryableFailover, FailoverError } from '../lib/failover.mjs';
import { outageFailureKind } from '../lib/outage.mjs';
import { routeTableLines, formatStepRouteLine, meanStepSecondsByRoute, slowSliceReason, slowSlicePlanLine } from '../lib/route-table.mjs';
import { taskSummaryLines } from '../lib/task-summary.mjs';

const route = (id, provider, extra = {}) => ({
  id, provider, auth: 'none', free: true, source: 'direct',
  label: `${id} uncensored`, ...extra,
});
const uncensored = (id, provider, extra = {}) => route(id, provider, { uncensored: true, uncensoredOnly: true, ...extra });

test('round30 job2: capped then gated route reaches third route under 2s with zero wait on capped routes', async () => {
  const models = [route('m1', 'kilo'), route('m2', 'llm7'), route('m3', 'pollinations')];
  const calls = [];
  const events = [];
  const started = Date.now();
  const out = await completeWithFailover(models, [{ role: 'user', content: 'hi' }], async (m) => {
    const at = Date.now();
    calls.push({ id: m.id, at });
    if (m.id === 'm1') throw Object.assign(new Error('capped: daily limit reached'), { status: 429, capped: true });
    if (m.id === 'm2') throw Object.assign(new Error('trial_verification_required (HTTP 403)'), { status: 403 });
    return { text: 'third route answered', toolCalls: [], assistantMessage: { role: 'assistant', content: 'third route answered' } };
  }, null, {
    maxAttempts: 5, transientRetries: 2, emptyRetry: 0, retryBaseMs: 5000, maxRetryDelayMs: 5000,
    onEvent: (e) => events.push(e),
  });
  const elapsed = Date.now() - started;
  assert.equal(out.model.provider, 'pollinations');
  assert.equal(out.reply.text, 'third route answered');
  assert.deepEqual(calls.map((c) => c.id), ['m1', 'm2', 'm3'], 'each route tried once in order');
  assert.ok(elapsed < 2000, `third route reached in under 2s, took ${elapsed}ms`);
  const retryWait = events.filter((e) => e?.type === 'retry').reduce((n, e) => n + (Number(e.delayMs) || 0), 0);
  assert.equal(retryWait, 0, 'total wait on the capped/gated routes is 0');
  assert.equal(events.some((e) => e?.type === 'retry'), false, 'no retry on a capped or gated route');
});

test('round30 job2: all uncensored routes capped or gated stops early, names each real reason, no outage wait', async () => {
  const ds = uncensored('deepseek-v4.1-flash-abliterated', 'abliteratedai');
  const glm = uncensored('glm-5.3-flash-abliterated', 'abliteratedai');
  const hordeGlm = uncensored('GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3', 'horde', { auth: 'horde' });
  let calls = 0;
  const started = Date.now();
  let caught = null;
  try {
    await completeWithFailover([ds, glm, hordeGlm], [{ role: 'user', content: 'hi' }], async (m) => {
      calls += 1;
      if (m.provider === 'abliteratedai') {
        throw Object.assign(new Error('trial_verification_required (HTTP 403)'), { status: 403 });
      }
      throw Object.assign(new Error('capped: Horde GLM daily limit reached'), { status: 429, capped: true });
    }, null, { uncensoredOnly: true, maxAttempts: 5, transientRetries: 2, retryBaseMs: 5000 });
  } catch (err) {
    caught = err;
  }
  const elapsed = Date.now() - started;
  assert.ok(caught instanceof FailoverError);
  assert.equal(caught.uncensoredOnly, true);
  assert.equal(caught.allUncensoredBlocked, true);
  assert.equal(caught.noOutageWait, true);
  assert.equal(isRetryableFailover(caught), false, 'capped/gated uncensored walk is not re-walked');
  assert.equal(outageFailureKind(caught), null, 'no outage wait after every uncensored route said cap/gate');
  assert.ok(elapsed < 2000, `all capped/gated stop is early, took ${elapsed}ms`);
  assert.ok(calls >= 2, 'uncensored routes were tried');
  assert.match(caught.message, /All uncensored routes are out right now/);
  assert.match(caught.message, /deepseek-v4\.1-flash-abliterated — .*(trial|verification|403)/i);
  assert.match(caught.message, /glm-5\.3-flash-abliterated — .*(trial|verification|403|capped|quota)/i);
  assert.doesNotMatch(caught.message, /glm-5\.3-flash-abliterated — not tried/);
  assert.match(caught.message, /GLM-Steam-320B.* — .*(daily cap|capped|429)/i);
});

test('round30 job2: 401, 403, 429, cap and gate never retry on themselves', async () => {
  const errors = [
    Object.assign(new Error('401 Unauthorized'), { status: 401 }),
    Object.assign(new Error('403 Forbidden'), { status: 403 }),
    Object.assign(new Error('429 Too Many Requests'), { status: 429 }),
    Object.assign(new Error('capped: daily limit reached'), { status: 429, capped: true }),
    Object.assign(new Error('trial_verification_required (HTTP 403)'), { status: 403 }),
  ];
  for (const err of errors) {
    let calls = 0;
    const started = Date.now();
    await assert.rejects(() => callWithTransientRetry(route('m', 'kilo'), [], async () => {
      calls += 1;
      throw err;
    }, { transientRetries: 2, retryBaseMs: 5000 }), /./);
    assert.equal(calls, 1, `${err.message} is not retried on itself`);
    assert.ok(Date.now() - started < 500, `${err.message} moves on with no wait`);
  }
});

test('round30 job1: route table records answered route, first failure, waits, retries and mean step seconds', () => {
  const rows = [
    {
      step: 1, answeredBy: 'horde/GLM-Steam-320B', waitSec: 24, ok: true,
      firstFailure: { route: 'abliteratedai/deepseek-v4.1-flash-abliterated', reason: 'trial verification required (403)' },
      retries: [{ route: 'abliteratedai/deepseek-v4.1-flash-abliterated', reason: 'trial verification required', delayMs: 0 }],
    },
    {
      step: 2, answeredBy: 'horde/GLM-Steam-320B', waitSec: 18, ok: true,
      firstFailure: null, retries: [],
    },
    {
      step: 3, answeredBy: null, waitSec: 2.5, ok: false,
      firstFailure: { route: 'horde/GLM-Steam-320B', reason: 'capped: daily limit reached' },
      retries: [{ route: 'all routes', reason: 'quota outage — waited before re-walking', delayMs: 30000 }],
    },
  ];
  const stepLine = formatStepRouteLine(rows[0]);
  assert.match(stepLine, /step 1: answered by horde\/GLM-Steam-320B/);
  assert.match(stepLine, /wait 24\.0s/);
  assert.match(stepLine, /first failed abliteratedai\/deepseek/);
  assert.match(stepLine, /retries: .*trial verification required/);
  const table = routeTableLines(rows).join('\n');
  assert.match(table, /Route table:/);
  assert.match(table, / 1 \| answered by horde\/GLM-Steam-320B/);
  assert.match(table, / 3 \| failed \| horde\/GLM-Steam-320B — capped/);
  assert.match(table, /retry: all routes — quota outage — waited before re-walking · waited 30\.0s/);
  assert.match(table, /mean step seconds by route: horde\/GLM-Steam-320B 21\.0s \(2 steps\)/);
  assert.deepEqual(meanStepSecondsByRoute(rows), [{ route: 'horde/GLM-Steam-320B', steps: 2, totalSec: 42, meanSec: 21 }]);
});

test('round30 job3: slow picked route shrinks the slice and says so in the plan line', () => {
  const rows = [{ step: 1, answeredBy: 'horde/GLM-Steam-320B', waitSec: 24, ok: true }];
  const slow = slowSliceReason(rows, rows[0], 20);
  assert.deepEqual(slow, { route: 'horde/GLM-Steam-320B', meanSec: 24, lastStepSec: 24 });
  const line = slowSlicePlanLine({ route: slow.route, meanSec: slow.meanSec, sliceSteps: 8 });
  assert.match(line, /^Plan: slice shrunk to 8 core steps/);
  assert.match(line, /source \+ tests first, README last/);
  assert.match(line, /picked route horde\/GLM-Steam-320B is slow \(mean 24\.0s\/step\)/);
  assert.equal(slowSliceReason(rows, { ...rows[0], waitSec: 5 }, 20)?.route, 'horde/GLM-Steam-320B', 'mean above threshold still counts as slow');
  assert.equal(slowSliceReason([{ ...rows[0], waitSec: 4 }], { ...rows[0], waitSec: 4 }, 20), null);
});

test('round30 job1/job3: task summary includes the route table, budget left and slow slice plan line', () => {
  const rows = [{
    step: 1, answeredBy: 'horde/GLM-Steam-320B', waitSec: 22, ok: true,
    firstFailure: { route: 'abliteratedai/glm-5.3-flash-abliterated', reason: 'capped: daily limit reached' }, retries: [],
  }];
  const metrics = {
    summaryFiles: [{ path: 'src/a.mjs', action: 'created', detail: '10 lines' }],
    summaryChecks: [{ command: 'npm test', status: 'passed' }],
    verification: 'passed', stopReason: 'verified_answer', plainChat: false,
    stepRoutes: rows,
    budgetLeftLine: 'Budget left: 5m0s of 13m.',
    slowSlice: { planLine: slowSlicePlanLine({ route: 'horde/GLM-Steam-320B', meanSec: 22, sliceSteps: 8 }) },
  };
  const lines = taskSummaryLines(metrics).join('\n');
  assert.match(lines, /Route table:/);
  assert.match(lines, /answered by horde\/GLM-Steam-320B/);
  assert.match(lines, /Budget left: 5m0s of 13m\./);
  assert.match(lines, /Plan: slice shrunk to 8 core steps/);
});
