import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { complete } from '../lib/agent.mjs';
import { completeWithFailover } from '../lib/failover.mjs';
import { runRoutePrecheck, addReservedTrialRoutes } from '../lib/route-precheck.mjs';
import { gateRoutePriority } from '../lib/slices.mjs';
import { noSignupCapsSnapshot } from '../lib/no-signup-routes.mjs';
import { buildSlicePlan, applySliceRunConclusion } from '../lib/slices.mjs';
import { completionState } from '../lib/completion-state.mjs';
import { taskReportText } from '../lib/task-report.mjs';

const DS = 'deepseek-v4.1-flash-abliterated';
const GLM = 'glm-5.3-flash-abliterated';

async function withTempEnv(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-r38-lease-'));
  const caps = path.join(dir, 'caps.json');
  const env = {
    ...process.env,
    HOME: dir,
    TERMUX_CODE_NO_SIGNUP_CAPS_FILE: caps,
    NO_PROXY: '127.0.0.1',
    no_proxy: '127.0.0.1',
  };
  const saved = {
    caps: process.env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE,
    home: process.env.HOME,
  };
  process.env.HOME = dir;
  process.env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE = caps;
  try {
    return await fn({ dir, env, caps });
  } finally {
    if (saved.caps === undefined) delete process.env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE;
    else process.env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE = saved.caps;
    if (saved.home === undefined) delete process.env.HOME;
    else process.env.HOME = saved.home;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

async function withStubServer(handler) {
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch { /* keep empty */ }
      handler({ req, res, body, raw });
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const close = () => new Promise((resolve) => server.close(resolve));
  return { server, base, close };
}

function abliteratedModel(id, url) {
  return {
    id,
    label: `${id} Uncensored`,
    provider: 'abliteratedai',
    providerLabel: 'AbliteratedAI public trial (no signup)',
    source: 'direct',
    free: true,
    tools: false,
    auth: 'none',
    noSignup: true,
    url,
  };
}

test('round38: short-body 403 capped route gets exactly one request across gate, step, repair, finish, report and side calls', async () => {
  await withTempEnv(async ({ env }) => {
    let requests = 0;
    const { base, close } = await withStubServer(({ res }) => {
      requests += 1;
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { type: 'trial_verification_required', message: 'trial verification required' } }));
    });
    try {
      const model = abliteratedModel(DS, `${base}/v1/chat/completions`);
      const gate = await runRoutePrecheck([model], async (m) => complete(m, [
        { role: 'user', content: 'write a tiny function' },
      ], env, [], { stream: false, maxTokens: 32 }), { perRouteMs: 200 });
      assert.equal(gate.ok, false);
      assert.equal(requests, 1, 'the gate probe is the route lease: one request only');
      const snap = (await noSignupCapsSnapshot({ env })).find((r) => r.provider === 'abliteratedai');
      assert.equal(snap.capped, true, 'short-body trial 403 marks the route capped for the run');

      // Step, repair, finish, report and side calls all share the same lease.
      for (const role of ['step', 'repair', 'finish', 'report', 'side']) {
        await assert.rejects(
          complete(model, [{ role: 'user', content: `${role} call` }], env, [], { stream: false }),
          (err) => err?.capped === true || err?.code === 'NO_SIGNUP_DAILY_CAP',
          `${role} call must fail locally from the cap file`,
        );
      }
      await assert.rejects(
        completeWithFailover(
          [model],
          [{ role: 'user', content: 'repair through failover' }],
          async (m, msgs) => complete(m, msgs, env, [], { stream: false }),
          null,
          { noSignupEnv: env, maxAttempts: 3, transientRetries: 0, emptyRetry: 0, retryBaseMs: 1, maxRetryDelayMs: 1 },
        ),
      );
      assert.equal(requests, 1, 'no repair, finish, report, side or failover call reached the capped route');
    } finally {
      await close();
    }
  });
});

test('round38: a capped (trial-budget) 403 body also gets one request then rests for the run', async () => {
  await withTempEnv(async ({ env }) => {
    let requests = 0;
    const { base, close } = await withStubServer(({ res }) => {
      requests += 1;
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Your trial budget has been exhausted' }));
    });
    try {
      const model = abliteratedModel(GLM, `${base}/v1/chat/completions`);
      await assert.rejects(complete(model, [{ role: 'user', content: 'hello' }], env, [], { stream: false }));
      for (let i = 0; i < 4; i += 1) {
        await assert.rejects(complete(model, [{ role: 'user', content: `again ${i}` }], env, [], { stream: false }));
      }
      assert.equal(requests, 1);
      const snap = (await noSignupCapsSnapshot({ env })).find((r) => r.provider === 'abliteratedai');
      assert.equal(snap.capped, true);
    } finally {
      await close();
    }
  });
});

test('round38 p5 shape: every slice counted and test passed is verified, exits-ready and reports this run not stale repair', async () => {
  const prompt = 'Build a working Node ESM URL shortener service using only Node built-ins. Only create these four files: package.json, src/shortener.mjs, tests/shortener.test.js, README.md. '
    + 'Put all logic in src/shortener.mjs exporting validateUrl, LinkStore, Shortener, createHandler and runCli with deterministic collision retry using random codes from node:crypto. '
    + 'tests/shortener.test.js must use node:test and node:assert/strict with exactly 4 tests for validateUrl, Shortener, createHandler and runCli; use global fetch and close the server in finally. '
    + 'Write package.json first, then src/shortener.mjs, tests/shortener.test.js and README.md exactly once each, run node --test, fix failures and finish with a short answer listing files, wc -l counts and the test summary.';
  const plan = buildSlicePlan(prompt);
  assert.ok(plan, 'p5 prompt plans a slice');
  const finalFiles = {
    'package.json': '{\n  "name": "shortener",\n  "type": "module"\n}\n',
    'src/shortener.mjs': 'export function validateUrl(u) { return /^https?:\\/\\//.test(u); }\nexport class LinkStore {}\nexport class Shortener {}\nexport function createHandler() {}\nexport function runCli() {}\n',
    'tests/shortener.test.js': "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('one', () => assert.ok(true));\ntest('two', () => assert.ok(true));\ntest('three', () => assert.ok(true));\ntest('four', () => assert.ok(true));\n",
    'README.md': '# URL shortener\n\nUsage: node src/shortener.mjs\n',
  };
  const lastTest = { tests: 4, pass: 4, fail: 0, ok: true };
  const results = [{
    index: 1, total: 1, title: 'shortener', counted: true, lines: 12,
    files: ['package.json', 'src/shortener.mjs', 'tests/shortener.test.js', 'README.md'],
    repairs: [{ step: 1, file: 'tests/shortener.test.js', line: 2, kind: 'assertion', result: 'passed' }],
    test: lastTest, testLabel: 'passed (4 tests)',
  }];
  // Polluted metrics from the nested repair turn in round 37's p5 run.
  const metrics = {
    root: os.tmpdir(),
    reportPrompt: 'REPAIR STEP 1 of 3 — TOP INSTRUCTION: Fix the failing assertion in tests/shortener.test.js:2:3 first',
    stopReason: 'open_errors',
    verification: 'not_run',
    summaryPrinted: true,
    unverified: { check: 'tests/shortener.test.js', reason: 'tests/shortener.test.js is missing', nextStep: 'write it' },
    summaryFiles: [],
    summaryChecks: [],
    completionCalls: 29,
    toolResults: 12,
    sliceResults: results,
  };
  const out = applySliceRunConclusion(metrics, {
    prompt, plan, results, finalDef: [], finalFiles, lastTest,
  });
  assert.equal(out.allCounted, true);
  assert.equal(metrics.stopReason, 'verified_answer', 'the counted run concludes verified, not open_errors');
  assert.equal(metrics.verification, 'passed');
  assert.equal(metrics.reportPrompt, prompt, 'the report keeps the whole run prompt');
  assert.equal(metrics.unverified, undefined, 'the stale repair deficiency is gone');
  assert.match(out.answer, /^Done\b/);
  assert.match(out.answer, /Counted lines|Slices|shortener/);
  const cs = completionState(metrics);
  assert.equal(cs.state, 'verified', `expected verified, got ${cs.state}: ${JSON.stringify(cs.unmet)}`);
  assert.notEqual(metrics.finishCheck?.ok, false);
  const report = taskReportText(metrics, { root: metrics.root });
  assert.match(report, /^Goal: .*URL shortener/m);
  assert.doesNotMatch(report, /REPAIR STEP 1 of 3/);
});

test('round38: AbliteratedAI trial models are reserved for the real slice, not spent on gate probes', async () => {
  let probes = 0;
  const fast = { provider: 'flm', id: 'auto', tools: true };
  const ds = abliteratedModel(DS, 'http://127.0.0.1:9/unused');
  const probed = await runRoutePrecheck([fast], async () => {
    probes += 1;
    return { text: 'DONE', toolCalls: [
      { name: 'write_file', args: { path: '.termux-code/gate-probe.mjs', content: 'export const probe = () => 1;\n' } },
      { name: 'edit_file', args: { path: '.termux-code/gate-probe.mjs', old_string: '=> 1', new_string: '=> 2' } },
      { name: 'run_tests', args: { command: 'node --test .termux-code/gate-probe.mjs' } },
    ] };
  }, { perRouteMs: 100, prefer: gateRoutePriority });
  assert.equal(probes, 1, 'only the non-trial route is probed');
  const out = addReservedTrialRoutes(probed, [ds], { prefer: gateRoutePriority, blocked: new Set() });
  assert.equal(out.ok, true);
  assert.deepEqual(out.passers.map((r) => r.name), [`abliteratedai/${DS}`, 'flm/auto']);
  assert.equal(out.routes.find((r) => r.name === `abliteratedai/${DS}`).sentinel, false, 'no sentinel was claimed for a reserved route');
  const blocked = addReservedTrialRoutes(probed, [ds], { prefer: gateRoutePriority, blocked: new Set(['abliteratedai']) });
  assert.deepEqual(blocked.passers.map((r) => r.name), ['flm/auto'], 'a provider capped in the shared caps file is not reserved');
  assert.equal(probes, 1, 'reserving a trial route sends no request');
});
