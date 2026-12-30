/**
 * Round 26 regression tests: bounded finish repair and configurable budgets.
 * Each case fails on the round 25 base (026bc46) where there was no repair
 * helper/integration and keyless runs had no 900s run budget or --run-budget.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { turn, budgetStopPlainLine } from '../bin/termux-code.mjs';
import { runTool } from '../lib/tools.mjs';
import { completionState } from '../lib/completion-state.mjs';
import { readTaskCheckpoint } from '../lib/task-checkpoint.mjs';
import { runFinishRepairPhase, repairWriteTargets } from '../lib/finish-repair.mjs';
import { resolveBuildBudgetMs, KEYLESS_RUN_BUDGET_DEFAULT_MS } from '../lib/build-budget.mjs';
import { parseArgs, USAGE } from '../lib/cli-args.mjs';

const call = (name, args) => ({ text: '', toolCalls: [{ name, args }], assistantMessage: { role: 'assistant', content: '' } });
const plain = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });

async function makeBrokenProject() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'r26-repair-'));
  await fs.mkdir(path.join(root, 'src'), { recursive: true });
  await fs.mkdir(path.join(root, 'tests'), { recursive: true });
  await fs.writeFile(path.join(root, 'package.json'), JSON.stringify({ type: 'module', scripts: { test: 'node --test' } }));
  await fs.writeFile(path.join(root, 'src/calc.mjs'), 'export function add(a,b){ if (a === 2) return 5; return 0; }\n');
  await fs.writeFile(
    path.join(root, 'tests/calc.test.js'),
    "import test from 'node:test'; import assert from 'node:assert/strict'; import { add } from '../src/calc.mjs'; test('add adds', () => { assert.equal(add(2,3),5); assert.equal(add(4,5),9); });\n",
  );
  return root;
}

async function withTempHome(fn) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'r26-home-'));
  await fs.mkdir(path.join(home, '.termux-code'), { recursive: true });
  const old = process.env.HOME;
  process.env.HOME = home;
  try { return await fn(home); } finally {
    if (old === undefined) delete process.env.HOME; else process.env.HOME = old;
    await fs.rm(home, { recursive: true, force: true }).catch(() => {});
  }
}

test('round26 repair: one targeted edit fixes the first failing test and ends done/verified', { timeout: 30_000 }, async () => {
  await withTempHome(async () => {
    const root = await makeBrokenProject();
    try {
      const replies = [
        call('read_file', { path: 'src/calc.mjs' }),
        plain('Done.'),
        call('write_file', { path: 'src/calc.mjs', content: 'export function add(a,b){ return a+b; }\n' }),
      ];
      let i = 0;
      const metrics = {};
      const model = { id: 'fake', provider: 'fake', auth: 'none', free: true, label: 'fake' };
      const answer = await turn(model, [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'Run the tests and make them pass.' },
      ], null, root, async () => replies[i++] ?? plain('done'), {}, {
        metrics, qualityGates: true, autoContinue: false, maxSteps: 6,
        verify: { enabled: true, command: 'node --test' },
        toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
      });
      const state = completionState(metrics).state;
      assert.equal(state, 'verified', JSON.stringify({ state, metrics: { stop: metrics.stopReason, unverified: metrics.unverified, repair: metrics.repairPhase } }));
      assert.equal(metrics.stopReason, 'verified_answer');
      assert.equal(metrics.verification, 'passed');
      assert.equal(metrics.repairPhase?.ok, true);
      assert.equal(metrics.repairPhase?.attempts, 1);
      assert.equal(metrics.repairPhase?.testFile, 'tests/calc.test.js');
      assert.equal(metrics.repairPhase?.sourceFile, 'src/calc.mjs');
      assert.equal(metrics.repairSteps, 1);
      assert.ok(metrics.stepsSpent >= 3, `repair step counted in step budget: ${metrics.stepsSpent}`);
      assert.match(String(answer), /Done/);
      assert.match(await fs.readFile(path.join(root, 'src/calc.mjs'), 'utf8'), /a\s*\+\s*b/);
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  });
});

test('round26 repair: spent budget ends partial with failing test name and resumable checkpoint', { timeout: 30_000 }, async () => {
  await withTempHome(async () => {
    const root = await makeBrokenProject();
    try {
      const wrong = call('write_file', { path: 'src/calc.mjs', content: 'export function add(a,b){ return 0; }\n' });
      const replies = [call('read_file', { path: 'src/calc.mjs' }), plain('Done.'), wrong, wrong, wrong];
      let i = 0;
      const metrics = {};
      const model = { id: 'fake', provider: 'fake', auth: 'none', free: true, label: 'fake' };
      await turn(model, [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'Run the tests and make them pass.' },
      ], null, root, async () => replies[i++] ?? plain('done'), {}, {
        metrics, qualityGates: true, autoContinue: false, maxSteps: 6,
        verify: { enabled: true, command: 'node --test' },
        toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
      });
      assert.ok(['repair_budget_exhausted', 'local_check_failed', 'unverified_changes', 'max_turns'].includes(metrics.stopReason), metrics.stopReason);
      assert.equal(metrics.verification, 'failed');
      assert.equal(metrics.repairPhase?.ok, false);
      assert.equal(metrics.repairPhase?.attempts, 3);
      assert.match(metrics.unverified?.reason || '', /repair budget spent.*failing test: add adds/i);
      assert.match(metrics.unverified?.nextStep || '', /resume/i);
      assert.equal(completionState(metrics).state, 'partial');
      assert.ok((await fs.stat(path.join(root, 'src/calc.mjs'))).isFile(), 'workspace kept');
      const saved = await readTaskCheckpoint(root);
      assert.equal(saved?.stopReason, metrics.stopReason);
      assert.equal(saved?.completionState, 'partial');
      assert.match(saved?.unverified?.reason || '', /failing test: add adds/i);
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  });
});

test('round26 repair: refuses a write outside the workspace and passes exact failure/test/source to the model', { timeout: 30_000 }, async () => {
  const root = await makeBrokenProject();
  const outside = path.join(path.dirname(root), `${path.basename(root)}-escape.txt`);
  try {
    assert.equal(repairWriteTargets(call('write_file', { path: '../escape.txt', content: 'x' }), root).ok, false);
    assert.equal(repairWriteTargets(call('write_file', { path: '/tmp/escape.txt', content: 'x' }), root).ok, false);
    const prompts = [];
    const blocked = await runFinishRepairPhase({
      root, command: 'node --test', budget: 2,
      agent: {}, metrics: {},
      toolRunner: runTool,
      completeFn: async (meta) => {
        prompts.push(meta);
        return call('write_file', { path: '../escape.txt', content: 'x' });
      },
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.blockedOutside, true);
    assert.match(blocked.reason, /outside the workspace/i);
    assert.equal(prompts.length, 1, 'blocked outside write returns without retrying outside');
    await assert.rejects(fs.stat(outside));

    // The repair prompt carries the exact failure, test file and file under test.
    const seenPrompts = [];
    const msgLog = [];
    const res = await runFinishRepairPhase({
      root, command: 'node --test', budget: 1,
      agent: {}, metrics: {}, messages: msgLog, toolRunner: runTool,
      completeFn: async () => {
        // Capture the repair prompt pushed just before each model call.
        seenPrompts.push(msgLog.at(-1)?.content || '');
        return call('write_file', { path: 'src/calc.mjs', content: 'export function add(a,b){ return a+b; }\n' });
      },
    });
    assert.equal(res.ok, true);
    assert.equal(res.attempts, 1);
    assert.match(seenPrompts[0], /add adds/);
    assert.match(seenPrompts[0], /tests\/calc\.test\.js/);
    assert.match(seenPrompts[0], /src\/calc\.mjs/);
    assert.match(seenPrompts[0], /Exact failure output/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(outside, { force: true }).catch(() => {});
  }
});

test('round26 budget: keyless default sized to leave room inside timeout 960 and --run-budget alias', () => {
  assert.equal(KEYLESS_RUN_BUDGET_DEFAULT_MS, 780_000);
  assert.equal(resolveBuildBudgetMs({ keyless: true, env: {} }), 780_000);
  assert.ok(KEYLESS_RUN_BUDGET_DEFAULT_MS < 960_000 - 60_000, 'keyless default leaves room before a 960s outer timeout');
  assert.equal(resolveBuildBudgetMs({ keyless: false, bigBuild: true, env: {} }), 420_000);
  assert.equal(resolveBuildBudgetMs({ keyless: true, seconds: 45, env: {} }), 45_000);
  assert.equal(resolveBuildBudgetMs({ keyless: true, ms: 1234, env: {} }), 1234);
  const parsed = parseArgs(['--run-budget', '90', 'build it']);
  assert.ok(!parsed.error, parsed.error || '');
  assert.equal(parsed.buildBudget, 90);
  assert.match(USAGE, /--run-budget/);
  assert.match(USAGE, /780s for keyless/);
  assert.match(USAGE, /--budget-ms/);
});

test('round26 budget stop: prints step, disk files, last test result and exact resume line, keeping workspace', { timeout: 20_000 }, async () => {
  const line = budgetStopPlainLine({
    metrics: {
      buildBudgetMs: 900_000,
      currentStep: 7, stepBudget: 40,
      summaryFiles: [{ path: 'a.mjs', lines: 20 }],
      summaryChecks: [{ command: 'node --test', status: 'failed' }],
      unverified: { check: 'node --test', reason: 'failing test: add adds' },
    },
    agent: { buildBudgetMs: 900_000, oneShot: true, sessionId: 'sess-r26' },
    resumePath: 'termux-code --resume sess-r26 -p "continue"',
  });
  assert.match(line, /^Not finished: the .*budget ended before verification\./);
  assert.match(line, /Files written: a\.mjs \(20 lines\)/);
  assert.match(line, /Step: 7\/40/);
  assert.match(line, /Last test: node --test failed/);
  assert.match(line, /next: termux-code --resume sess-r26 -p "continue"/);

  await withTempHome(async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'r26-budget-'));
    try {
      await fs.writeFile(path.join(root, 'a.mjs'), 'export const a = 1;\n');
      const metrics = {};
      let calls = 0;
      const model = { id: 'fake', provider: 'fake', auth: 'none', free: true, label: 'fake' };
      const out = await turn(model, [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'Make the workspace ready.' },
      ], null, root, async () => { calls += 1; return plain('SHOULD NOT RUN'); }, {}, {
        metrics, maxSteps: 8, autoContinue: false, verify: { enabled: false },
        deadlineMs: 0, now: () => 1000,
      });
      assert.equal(calls, 0, 'budget stops before asking the model');
      assert.equal(metrics.stopReason, 'budget');
      assert.match(String(out), /^Not finished: /);
      assert.match(String(out), /next: /);
      assert.ok((await fs.stat(path.join(root, 'a.mjs'))).isFile(), 'workspace kept after budget stop');
      const saved = await readTaskCheckpoint(root);
      assert.equal(saved?.stopReason, 'budget');
    } finally { await fs.rm(root, { recursive: true, force: true }); }
  });
});
