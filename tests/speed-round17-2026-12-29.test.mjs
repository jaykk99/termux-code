/**
 * Round 17 regression tests: speed and finish-rate fixes from the speed audit.
 * No live provider requests; fake completions, fake Horde fetch and a fake clock.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  clearHordeProbeCache,
  pickHordeUncensoredModels,
  hordeQueueBudgetMs,
  hordeResumeBudgetMs,
  complete,
} from '../lib/agent.mjs';
import { routeTimeoutMsFor, completeWithFailover, FailoverError } from '../lib/failover.mjs';
import { autoUncensoredPlan } from '../lib/auto-uncensored.mjs';
import { routeCapabilityDecision, rankFastRoutes } from '../lib/fast-routing.mjs';
import { autoContinueDecision } from '../lib/not-done.mjs';
import { SlowFallbackState } from '../lib/slow-fallback.mjs';
import { HORDE_GLM_STEAM_MODEL_ID } from '../lib/only-two-models.mjs';
import { clearHordeWorkerMemory } from '../lib/models.mjs';
import { turn } from '../bin/termux-code.mjs';
import { runTool } from '../lib/tools.mjs';
import { resolveTimeouts } from '../lib/timeouts.mjs';
import { stageBigPrompt } from '../lib/prompt-input.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PROMPT = path.join(ROOT, 'benchmarks', 'hookwatch-prompt-100k.txt');
const GLM_S = 'GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3';
const DS = 'deepseek-v4.1-flash-abliterated';
const GLM_A = 'glm-5.3-flash-abliterated';
const jsonRes = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: new Headers(),
  json: async () => body,
  text: async () => JSON.stringify(body),
});
const plain = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
const toolReply = (name, args) => ({
  text: '', toolCalls: [{ name, args }],
  assistantMessage: { role: 'assistant', content: '' },
});

test('round17 item1: auto-picked Horde GLM Steam resolves to the real long queue and resume budget', () => {
  const glm = { provider: 'horde', id: GLM_S, timeoutMs: 300_000 };
  const timeouts = { providerWaitMs: 300_000, callWaitMs: 60_000 };
  assert.equal(
    hordeQueueBudgetMs('fast', timeouts, { model: glm, pinned: false }),
    120_000,
    'auto/unpinned GLM Steam uses the 120s hard cap, not the 55s fast budget',
  );
  assert.equal(
    hordeQueueBudgetMs('fast', { providerWaitMs: 480_000, callWaitMs: 60_000 }, { model: glm, pinned: false }),
    120_000,
    'an explicit larger provider wait is capped at 120s for auto GLM Steam',
  );
  assert.equal(
    hordeResumeBudgetMs(timeouts, { model: glm }),
    120_000,
    'the resume pass keeps the capped GLM Steam budget too',
  );
  assert.equal(
    routeTimeoutMsFor({ autoUncensored: true, routeTimeoutMs: 55_000, timeouts }, 0, glm),
    120_000,
    'the auto route timeout for GLM Steam keeps the 120s cap',
  );
});

test('round17 item2: a Horde route timeout keeps the job id and second-pass resume polls the same job', async () => {
  const horde = {
    id: 'koboldcpp/L3-8B-Stheno-v3.2-GGUF', provider: 'horde', auth: 'horde',
    free: true, source: 'direct', label: 'Stheno uncensored',
  };
  let submits = 0;
  const resumed = [];
  const result = await completeWithFailover(
    [horde],
    [{ role: 'user', content: 'hello' }],
    async (m, _msgs, extra) => {
      if (extra?.resumeHordeJobId) {
        resumed.push(extra.resumeHordeJobId);
        return plain('resumed answer');
      }
      submits += 1;
      extra?.onJobId?.('job-r17-keep');
      extra?.onHordeJob?.({ jobId: 'job-r17-keep', status: 'submitted', provider: 'horde', modelId: m.id });
      return new Promise(() => {}); // a route that times out before answering
    },
    null,
    { routeTimeoutMs: 40, maxRetryDelayMs: 0, transientRetries: 0 },
  );
  assert.equal(result.reply.text, 'resumed answer');
  assert.equal(submits, 1, 'only one job was submitted');
  assert.deepEqual(resumed, ['job-r17-keep'], 'the second pass polled the preserved job id');
});

test('round17 item3: a Horde queue timeout keeps the job instead of resubmitting to another worker', async () => {
  const realFetch = globalThis.fetch;
  const hordeModel = {
    id: 'horde', provider: 'horde', auth: 'horde', free: true, source: 'direct',
    url: 'https://round17-item3.example/api/v2/generate/text/async',
  };
  const submits = [];
  clearHordeWorkerMemory();
  clearHordeProbeCache();
  globalThis.fetch = async (url, options) => {
    const u = String(url);
    if (u.includes('/status/models')) {
      return jsonRes([
        { name: 'koboldcpp/L3-8B-Stheno-v3.2-GGUF', count: 1, eta: 0 },
        { name: 'koboldcpp/Judas-Uncensored-3.2-1B.Q8', count: 1, eta: 12 },
      ]);
    }
    if (u.endsWith('/async')) {
      submits.push(JSON.parse(options.body));
      return jsonRes({ id: `job-r17-${submits.length}` });
    }
    if (u.includes('/status/job-')) {
      return jsonRes({ done: false, faulted: false, wait_time: 0, queue_position: 0, processing: 0, is_possible: false });
    }
    return jsonRes({});
  };
  try {
    await assert.rejects(
      () => complete(hordeModel, [{ role: 'user', content: 'hi' }], {}, [], {
        effort: 'balanced', hordeQueueBudgetMs: 30,
      }),
      (err) => err?.queueTimeout === true && err.hordeJobId === 'job-r17-1',
    );
    assert.equal(submits.length, 1, 'one submit total; no fresh worker job on queue timeout');
  } finally {
    globalThis.fetch = realFetch;
    clearHordeProbeCache();
  }
});

test('round17 item4: the ETA cap never empties horde/any; it keeps the lowest-ETA worker', () => {
  const rows = [
    { name: 'koboldcpp/L3-8B-Stheno-v3.2-GGUF', count: 1, eta: 400, queued: 0 },
    { name: 'koboldcpp/Judas-Uncensored-3.2-1B.Q8', count: 1, eta: 500, queued: 0 },
  ];
  const picked = pickHordeUncensoredModels(rows, { waitCapSeconds: 55 });
  assert.deepEqual(picked, ['koboldcpp/L3-8B-Stheno-v3.2-GGUF'], 'all ETAs above cap still produces one call');
});

test('round17 item5: GLM AbliteratedAI gets the tool-capability pass and stays on fast routes for tool tasks', () => {
  const glm = {
    provider: 'abliteratedai', id: GLM_A, auth: 'none', free: true,
    source: 'direct', tools: false, url: 'https://api.abliteratedai.io/v1/chat/completions',
  };
  assert.equal(routeCapabilityDecision(glm, { requiresTools: true, promptChars: 1000 }).ok, true);
  const ranked = rankFastRoutes([glm], {
    requiresTools: true, promptChars: 1000, maxOutputTokens: 2048,
    allowTextToolFallback: true, slowFallbackLimit: 0,
  });
  assert.ok(ranked.plan.some((m) => m.provider === 'abliteratedai' && m.id === GLM_A),
    'GLM AbliteratedAI is kept as a fast tool-capable route, not skipped as a capped slow fallback');
  const row = ranked.decisions.find((d) => d.route === `abliteratedai/${GLM_A}`);
  assert.equal(row?.kept, true);
  assert.notEqual(row?.slowFallback, true);
});

test('round17 item6: a short park demotes an auto route to last instead of dropping it', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-r17-auto-'));
  try {
    clearHordeWorkerMemory();
    const env = {
      ...process.env, HOME: dir,
      TERMUX_CODE_NO_SIGNUP_CAPS_FILE: path.join(dir, 'caps.json'),
    };
    const models = [
      {
        id: DS, label: 'DeepSeek V4.1 Flash Uncensored', provider: 'abliteratedai',
        providerLabel: 'AbliteratedAI public trial (no signup)', source: 'direct',
        free: true, tools: false, auth: 'none', noSignup: true,
        url: 'https://api.abliteratedai.io/v1/chat/completions',
      },
      {
        id: GLM_A, label: 'GLM-5.3 Flash Uncensored', provider: 'abliteratedai',
        providerLabel: 'AbliteratedAI public trial (no signup)', source: 'direct',
        free: true, tools: false, auth: 'none', noSignup: true,
        url: 'https://api.abliteratedai.io/v1/chat/completions',
      },
      {
        id: HORDE_GLM_STEAM_MODEL_ID, label: 'GLM Steam 320B (uncensored)', provider: 'horde',
        providerLabel: 'AI Horde', source: 'direct', free: true, tools: false,
        auth: 'horde', url: 'https://aihorde.net/api/v2/generate/text/async',
        eta: 2, queued: 0, workers: 1,
      },
    ];
    const tracker = {
      modelParked: (provider, id) => provider === 'abliteratedai' && id === DS,
      isBadModel: () => false,
      isQuotaBlocked: () => false,
      isCoolingDown: () => false,
    };
    const plan = autoUncensoredPlan(models, { env, tracker });
    assert.equal(plan.eligible.length, 3, 'the parked route is still eligible');
    assert.equal(plan.eligible[2].provider, 'abliteratedai');
    assert.equal(plan.eligible[2].modelId, DS, 'the parked route is chosen last');
    assert.equal(plan.eligible[2].parked, true);

    const allDown = autoUncensoredPlan(models, {
      env,
      tracker: { ...tracker, isQuotaBlocked: () => true },
    });
    assert.equal(allDown.eligible.length, 0, 'every route really down still reports all-out');
    assert.equal(allDown.attempts.length, 3);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('round17 item7: a staged phase survives a fake 60s slow route answer and completes', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-r17-phase-'));
  const realLog = console.log;
  const realDateNow = Date.now;
  console.log = () => {};
  try {
    const text = await fs.readFile(PROMPT, 'utf8');
    const ctx = await stageBigPrompt(text, root);
    ctx.phases = [{
      id: 'P1', title: 'Alpha', deliverables: ['hookwatch/alpha.json'], sections: [],
      do: 'Write hookwatch/alpha.json with real content.',
      firstAction: 'call write_file for hookwatch/alpha.json now.',
      verify: 'hookwatch/alpha.json is valid JSON',
    }];
    let fakeNow = 2_000_000;
    let calls = 0;
    const metrics = {};
    Date.now = () => fakeNow;
    const agent = {
      metrics, qualityGates: false, verify: { enabled: false }, autoContinue: false,
      maxSteps: 8, promptContext: ctx,
      now: () => fakeNow,
      timeouts: resolveTimeouts({}, {}, null, 300),
      buildBudgetMs: 600_000,
      deadlineMs: fakeNow + 10_000_000,
      toolRunner: (name, args, c) => runTool(name, args, { ...c, approve: async () => true }),
    };
    await turn(
      { id: 'x', provider: 'kilo', auth: 'none', label: 'x uncensored' },
      [{ role: 'system', content: 'sys' }, { role: 'user', content: text }],
      null, root,
      async () => {
        calls += 1;
        if (calls === 1) {
          fakeNow += 60_000; // the route answers after 60s (inside the new wall-clock cap)
          return toolReply('write_file', { path: 'hookwatch/alpha.json', content: '{"broken": ' + 'x'.repeat(80) + '\n' });
        }
        if (calls === 2) {
          return toolReply('write_file', { path: 'hookwatch/alpha.json', content: JSON.stringify({ ok: true, padding: 'x'.repeat(80) }) });
        }
        return plain('Done.');
      },
      {},
      agent,
    );
    assert.ok(calls >= 2, `phase kept going after the 60s answer (calls=${calls})`);
    const timing = (metrics.phaseTimings || []).find((t) => t.id === 'P1');
    assert.equal(timing?.status, 'passed', JSON.stringify(metrics.phaseFailures || []));
    assert.deepEqual((metrics.phaseFailures || []).map((f) => f.id), []);
  } finally {
    Date.now = realDateNow;
    console.log = realLog;
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('round17 item8: provider outage retries while a route can recover and finishes on the third attempt', () => {
  const failedMetrics = {
    stopReason: 'provider_error',
    remainingDeliverables: ['Create c.txt'],
    summaryFiles: [{ path: 'a.txt', action: 'created', lines: 1 }],
    retryWaitMs: 30_000,
  };
  let failedSlices = 0;
  let spent = 0;
  let decision = null;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    decision = autoContinueDecision(failedMetrics, {
      continuations: attempt - 1, failedSlices,
      providerOutageSpentMs: spent, providerOutageBudgetMs: 600_000,
    });
    assert.equal(decision.action, 'continue', `attempt ${attempt} keeps retrying inside the outage budget`);
    if (decision.failedSlice) failedSlices += 1;
    spent += Number(decision.providerBackoffMs) || 0;
  }
  const finished = autoContinueDecision(
    {
      stopReason: 'verified_answer',
      remainingDeliverables: [],
      summaryFiles: [{ path: 'c.txt', action: 'created', lines: 1 }],
      summaryChecks: [{ command: 'node --test', status: 'passed' }],
      verification: 'passed',
    },
    { continuations: 2, failedSlices, providerOutageSpentMs: spent, providerOutageBudgetMs: 600_000 },
  );
  assert.equal(finished.action, 'stop');
  assert.match(finished.reason, /everything done/i, 'third attempt finished the task');

  const noRecovery = autoContinueDecision(
    { ...failedMetrics, retryWaitMs: 900_000 },
    { continuations: 2, failedSlices: 2, providerOutageSpentMs: 0, providerOutageBudgetMs: 600_000 },
  );
  assert.equal(noRecovery.action, 'stop');
  assert.match(noRecovery.reason, /no provider route can recover.*\/resume/);
  assert.doesNotMatch(noRecovery.reason, /type continue/i);
});

test('round17 item9: the slow-fallback cap resets for a new auto-continue slice', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-r17-slow-'));
  try {
    const state = new SlowFallbackState({ file: path.join(dir, 'slow.json'), promptKey: 'slice-task' });
    const slow = { provider: 'ovh', id: 'slow-model' };
    state.noteCall(slow);
    state.noteCall(slow);
    state.noteCall(slow);
    assert.equal(state.canCall(slow), false, 'cap of 3 reached in the first slice');
    assert.equal(state.summary().capReached, true);
    assert.equal(typeof state.resetSlice, 'function');
    state.resetSlice();
    assert.equal(state.canCall(slow), true, 'a later slice can use the slow route again');
    assert.equal(state.summary().used, 0);
    assert.equal(state.summary().capReached, false);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

// Keep FailoverError imported for a clearer failure if item2 ever regresses to a chain error.
void FailoverError;
