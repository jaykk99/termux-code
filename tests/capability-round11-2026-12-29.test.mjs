/**
 * Round 11 live capability regressions (2026-12-29).
 *
 * t2 live with the real pinned Horde GLM Steam route: after an empty
 * generation the retry was cut to a 60s queue budget, Horde's ETA was ~130s,
 * so the only uncensored GLM retry was abandoned before it could answer.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { complete, clearHordeProbeCache } from '../lib/agent.mjs';
import { clearHordeWorkerMemory } from '../lib/models.mjs';
import { observedCheckStatus } from '../lib/verify.mjs';
import { scanErrorSignals } from '../lib/run-errors.mjs';
import { openTodosNeedFinishNudge } from '../lib/todo.mjs';
import { createPlanStepCap } from '../lib/plan-step-cap.mjs';

test('round11 t2: pinned Horde GLM empty-reply retry keeps its full queue budget', async () => {
  const GLM = 'GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3';
  const OTHER = 'koboldcpp/L3-8B-Stheno-v3.2-GGUF';
  const hordeModel = {
    id: GLM, provider: 'horde', providerLabel: 'AI Horde',
    source: 'direct', free: true, auth: 'horde',
    url: 'https://aihorde.net/api/v2/generate/text/async',
  };
  const jsonRes = (body) => ({ ok: true, status: 200, json: async () => body });
  const realFetch = globalThis.fetch;
  const submits = [];
  const jobs = [];
  clearHordeProbeCache();
  clearHordeWorkerMemory();
  globalThis.fetch = async (url, options = {}) => {
    const u = String(url);
    if (u.includes('/status/models')) {
      return jsonRes([
        { name: GLM, count: 1, eta: 130, performance: 6, jobs: 3 },
        { name: OTHER, count: 1, eta: 0, performance: 18, jobs: 4 },
      ]);
    }
    if (u.endsWith('/async')) {
      submits.push(JSON.parse(options.body));
      return jsonRes({ id: `job-r11-${submits.length}` });
    }
    if (u.includes('job-r11-1')) {
      return jsonRes({ done: true, generations: [{ text: '', worker_name: 'WorkerGLM', model: GLM }] });
    }
    return jsonRes({ done: true, generations: [{ text: 'retry answered', worker_name: 'WorkerGLM', model: GLM }] });
  };
  try {
    const reply = await complete(hordeModel, [{ role: 'user', content: 'say hi' }], {}, [], {
      hordeQueueBudgetMs: 600_000,
      pinStrict: true,
      onHordeJob: (j) => jobs.push(j),
    });
    assert.equal(reply.text, 'retry answered');
    assert.equal(reply.hordeWorker, GLM);
    assert.deepEqual(submits.map((s) => s.models), [[GLM], [GLM]], 'strict pin retries only the pinned GLM worker');
    assert.equal(jobs.length, 2);
    assert.equal(jobs[0].budgetMs, 600_000, 'initial submit keeps the configured queue budget');
    assert.equal(jobs[1].budgetMs, 600_000, 'pinned GLM empty-reply retry must not be cut to 60s');
  } finally {
    globalThis.fetch = realFetch;
    clearHordeProbeCache();
    clearHordeWorkerMemory();
  }
});

test('round11 t2: requested node run with an exit-code echo suffix counts as passing evidence', () => {
  const prompt = 'Run `node main.js` and make sure it exits 0 and prints both lines.';
  const out = 'exit 0\nhello, world\nDONE\nEXIT_CODE=0\n';
  assert.equal(observedCheckStatus('node main.js; echo "EXIT_CODE=$?"', out, { promptText: prompt }), 'passed');
  assert.equal(observedCheckStatus('node other.js; echo "EXIT_CODE=$?"', out, { promptText: prompt }), null, 'only the prompt-named script counts');
  assert.equal(observedCheckStatus('node main.js; echo "EXIT_CODE=$?"', 'exit 0\nEXIT_CODE=0\n', { promptText: prompt }), null, 'echo alone is not output evidence');
  assert.equal(observedCheckStatus('node main.js; echo "EXIT_CODE=$?"', 'exit 1\nError: boom\nEXIT_CODE=1\n', { promptText: prompt }), 'failed');
});

test('round11 t2: a split-batch queued placeholder is harmless, not an open error', () => {
  const signals = scanErrorSignals({
    name: 'bash',
    args: { command: 'node --input-type=module -e "x"' },
    ok: false,
    held: true,
    result: 'Queued: this batch was split for safety and this call runs automatically in order as the next step. Do not resend it.',
  });
  assert.equal(signals.length, 1);
  assert.equal(signals[0].harmless, true);
  assert.match(signals[0].harmless_reason, /batch split guard/);
});

test('round11 t2: stale run/verify and invented research todos do not force another model call after a passing check', () => {
  const prompt = 'Create a Node ESM script in three files: lib/format.js, lib/run.js, main.js. Run `node main.js` and make sure it exits 0 and prints both lines.';
  const files = ['lib/format.js', 'lib/run.js', 'main.js'];
  const open = [
    { content: 'Research Node ESM best practices', status: 'in_progress' },
    { content: 'Run node main.js and verify output', status: 'pending' },
  ];
  assert.equal(openTodosNeedFinishNudge(open, { prompt, checkPassed: true, files }), false);
  assert.equal(openTodosNeedFinishNudge([{ content: 'Document main.js usage', status: 'pending' }], { prompt, checkPassed: true, files }), true, 'real docs work still gets the completeness nudge');
  assert.equal(openTodosNeedFinishNudge([{ content: 'Write missing.js', status: 'pending' }], { prompt, checkPassed: true, files }), true, 'missing file still gets the nudge');
  assert.equal(openTodosNeedFinishNudge([{ content: 'Research Node ESM best practices', status: 'pending' }], { prompt: 'Research Node ESM and write report.md', checkPassed: true, files: ['report.md'] }), true, 'asked-for research still counts');
});

test('round11 t2: shifted deadline stays on the shared agent for the next auto-continue slice', () => {
  const src = readFileSync(new URL('../bin/termux-code.mjs', import.meta.url), 'utf8');
  assert.ok(src.includes('agent.deadlineMs = deadlineMs;'), 'provider-wait deadline shift is stored on the agent');
});

test('round11 t6: provider queue wait shifts the plan-step cap and staged phase start', () => {
  let now = 1_000_000;
  const cap = createPlanStepCap({ capMs: 540_000, now: () => now });
  cap.notePlan([{ content: 'write answer.txt', status: 'in_progress' }]);
  now += 541_000;
  assert.equal(cap.check().expired, true, '541s wait reaches the 540s plan cap without the shift');
  cap.shift(541_000);
  const after = cap.check();
  assert.equal(after.expired, false, 'excluded provider wait must not consume plan-step time');
  assert.equal(after.ageMs, 0);
  const src = readFileSync(new URL('../bin/termux-code.mjs', import.meta.url), 'utf8');
  assert.ok(src.includes('for (const [id, at] of phaseStarts) phaseStarts.set(id, at + ms);'), 'provider-wait shift moves staged phase starts');
  assert.ok(src.includes('if (planCap && typeof planCap.shift === \'function\') planCap.shift(ms);'), 'provider-wait shift moves the plan-step cap');
  assert.ok(src.includes('if (stagedProviderFailureStreak >= 2)'), 'staged step allows one provider retry, then stops instead of spinning');
});

test('round11 t7: pinned Horde GLM Steam poll waits the full queue budget, not a pessimistic snapshot ETA', async () => {
  const GLM = 'GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3';
  const hordeModel = {
    id: GLM, provider: 'horde', providerLabel: 'AI Horde',
    source: 'direct', free: true, auth: 'horde', timeoutMs: 600_000,
    url: 'https://aihorde.net/api/v2/generate/text/async',
  };
  const jsonRes = (body) => ({ ok: true, status: 200, json: async () => body });
  const realFetch = globalThis.fetch;
  let polls = 0;
  clearHordeProbeCache();
  clearHordeWorkerMemory();
  globalThis.fetch = async (url, options = {}) => {
    const u = String(url);
    if (u.includes('/status/models')) {
      return jsonRes([{ name: GLM, count: 1, eta: 451, performance: 5, jobs: 12 }]);
    }
    if (u.endsWith('/async')) {
      // Fast retry option keeps the test quick while exercising the same poll
      // branch that early-abandoned the real 600s budget at 213s.
      return jsonRes({ id: 'job-r11-t7' });
    }
    polls += 1;
    if (polls < 2) {
      return jsonRes({ done: false, queue_position: 19, wait_time: 451, processing: 0, is_possible: true });
    }
    return jsonRes({ done: true, generations: [{ text: 'full queue budget answered', worker_name: 'WorkerGLM', model: GLM }] });
  };
  try {
    const reply = await complete(hordeModel, [{ role: 'user', content: 'fix stats' }], {}, [], {
      hordeQueueBudgetMs: 120_000,
      pinStrict: true,
    });
    assert.equal(reply.text, 'full queue budget answered');
    assert.equal(reply.hordeWorker, GLM);
    assert.ok(polls >= 2, 'polls through a static queue ETA instead of early-abandoning');
  } finally {
    globalThis.fetch = realFetch;
    clearHordeProbeCache();
    clearHordeWorkerMemory();
  }
});
