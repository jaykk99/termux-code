/**
 * Finish line for massive plain-request builds:
 *  - deterministic build verification (target size, node --test, CLI + HTTP smoke)
 *  - auto finish after the generated suite lands (no extra model reply)
 *  - finish-stage provider outage: bounded retries, honest stop
 *  - wall-clock build budget: stop asking for model work, honest status
 *  - durable build-state: plan + landed modules resume at the next module
 */
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { turn } from '../bin/termux-code.mjs';
import { runTool } from '../lib/tools.mjs';
import { parseArgs, USAGE } from '../lib/cli-args.mjs';
import { featureHintForPrompt } from '../lib/app-gen/feature-schema.mjs';
import {
  parseBuildTargets, generatedSuitePresent, verifyGeneratedBuild,
} from '../lib/build-finish.mjs';
import {
  resolveBuildBudgetMs, buildBudgetLabel, BUILD_BUDGET_DEFAULT_MS,
} from '../lib/build-budget.mjs';
import {
  makeBuildState, mergeBuildState, writeBuildState, readBuildState,
  buildStateResumeNote, buildStateProgressLine, BUILD_STATE_PATH,
} from '../lib/build-state.mjs';
import { readTaskCheckpoint } from '../lib/task-checkpoint.mjs';
import { FailoverError } from '../lib/failover.mjs';

const MASSIVE_PROMPT = 'Build me a complete inventory and invoicing system for a small shop. It needs user login with roles, stock tracking, an HTTP API, a CLI, reports, CSV import and export, and exact money handling for invoices with line items, tax, discounts, payments and refunds. Use exact decimal/integer-cent math, never floats. Include tests and make it production-sized: at least 3000 lines across 20 or more modules.';
const model = { id: 'fake', provider: 'fake', auth: 'none', free: true, source: 'direct', label: 'fake' };
const plain = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
const call = (name, args = {}) => ({ text: '', toolCalls: [{ name, args }], assistantMessage: { role: 'assistant', content: '' } });

const GOOD_COLS = [
  { name: 'stock-items', singular: 'stockItem', fields: ['sku:string', 'name:string', 'category:string', 'quantity:integer', 'reorderLevel:integer', 'unitCostCents:integer', 'unitPriceCents:integer', 'taxRateBps:integer'] },
  { name: 'customers', singular: 'customer', fields: ['name:string', 'email:email', 'phone:phone:optional', 'address:string:optional', 'creditLimitCents:integer:optional'] },
  { name: 'invoices', singular: 'invoice', fields: ['number:string', 'customerId:string', 'status:enum:draft|issued|partial|paid|void', 'issueDate:date', 'dueDate:date', 'totalCents:integer'] },
];

const timeoutWalk = () => new FailoverError('All provider attempts failed.', [
  { ok: false, provider: 'horde', modelId: 'qwen', latencyMs: 180_000, error: 'Horde queue timeout after 180s' },
]);

async function captureLog(fn) {
  const lines = [];
  const realLog = console.log;
  console.log = (...args) => lines.push(args.join(' '));
  try { return { out: await fn(), lines }; } finally { console.log = realLog; }
}

async function generateSuite(dir) {
  const out = await runTool('app_spec', {
    action: 'author', app_name: 'invoice-app', title: 'Invoice App', collections: GOOD_COLS,
  }, { root: dir, specFeatures: featureHintForPrompt(MASSIVE_PROMPT), specTargetLines: 3000 });
  assert.match(out, /^Wrote app-spec\.json and expanded \d+ files/, out.slice(0, 200));
}

describe('build finish verification', () => {
  test('parseBuildTargets reads the line and module target from the plain request', () => {
    assert.deepEqual(parseBuildTargets(MASSIVE_PROMPT), { targetLines: 3000, minModules: 20, bigBuildNeeded: true });
    assert.deepEqual(parseBuildTargets('make a small script'), { targetLines: 0, minModules: 0, bigBuildNeeded: false });
  });

  test('a short app fails verification at the size gate; checks are not weakened', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-finish-size-'));
    try {
      await mkdir(path.join(root, 'src'), { recursive: true });
      await writeFile(path.join(root, 'app-spec.json'), JSON.stringify({ features: { suite: true }, app: { name: 'tiny' } }));
      for (const rel of ['src/api.mjs', 'src/api-handlers.mjs', 'src/cli-features.mjs', 'src/money.mjs', 'src/services.mjs', 'src/app.mjs', 'src/field-schemas.json', 'package.json']) {
        await writeFile(path.join(root, rel), rel === 'package.json' ? '{}\n' : 'export const x = 1;\n');
      }
      assert.equal(generatedSuitePresent(root), true);
      const result = await verifyGeneratedBuild({ root, prompt: MASSIVE_PROMPT });
      assert.equal(result.ok, false);
      assert.equal(result.stage, 'size');
      assert.match(result.error, /source line target missed/);
      assert.ok(result.stats.sourceLines < 3000);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  test('verification inside the budget reports stage budget instead of overshooting', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-finish-budget-'));
    try {
      await mkdir(path.join(root, 'src'), { recursive: true });
      await writeFile(path.join(root, 'app-spec.json'), JSON.stringify({ features: { suite: true }, app: { name: 'tiny' } }));
      for (const rel of ['src/api.mjs', 'src/api-handlers.mjs', 'src/cli-features.mjs', 'src/money.mjs', 'src/services.mjs', 'src/app.mjs', 'src/field-schemas.json', 'package.json']) {
        await writeFile(path.join(root, rel), rel === 'package.json' ? '{}\n' : 'export const x = 1;\n');
      }
      const result = await verifyGeneratedBuild({ root, prompt: '', deadlineMs: 100, now: () => 100 });
      assert.equal(result.ok, false);
      assert.equal(result.stage, 'budget');
      assert.equal(result.budget, true);
      assert.match(result.error, /wall-clock budget reached/i);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  test('generated app verifies tests + CLI/HTTP smoke and prints the exact values', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-finish-verify-'));
    try {
      await generateSuite(root);
      const result = await verifyGeneratedBuild({ root, prompt: MASSIVE_PROMPT });
      assert.equal(result.ok, true, `${result.stage}: ${result.error || ''}`);
      assert.equal(result.stage, 'verified');
      assert.ok(result.stats.modules.length >= 20, `modules ${result.stats.modules.length}`);
      assert.ok(result.stats.sourceLines >= 3000, `lines ${result.stats.sourceLines}`);
      assert.equal(result.tests.failed, 0);
      assert.ok(result.tests.passed >= 60, `tests ${result.tests.passed}`);
      assert.equal(result.smoke.http.invoice.totalCents, 22600);
      assert.equal(result.smoke.http.payment.balanceDisplay.includes('126.00'), true);
      assert.equal(result.smoke.http.integrityOk, true);
      assert.equal(result.smoke.http.auditOk, true);
      assert.equal(result.smoke.cli.stock.sku, 'WID-100');
      assert.equal(result.smoke.cli.csvHeader, 'id,sku,name,category,quantity,reorderLevel,unitCostCents,unitPriceCents,taxRateBps,active');
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});

describe('automatic verified finish without another model reply', () => {
  test('app_spec expansion verifies locally, marks todos + report + build state, and stops at 1 model call', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-finish-auto-'));
    const metrics = {};
    const todosSeen = [];
    let calls = 0;
    try {
      const messages = [{ role: 'system', content: 'sys' }, { role: 'user', content: MASSIVE_PROMPT }];
      const { out, lines } = await captureLog(() => turn(
        model, messages, null, root,
        async () => {
          calls += 1;
          // A second model reply would be a bug: the generated suite already passes.
          if (calls === 1) return call('app_spec', { action: 'author', app_name: 'invoice-app', title: 'Invoice App', collections: GOOD_COLS });
          return plain('SHOULD NOT BE CALLED');
        },
        {},
        {
          metrics, verbose: true, qualityGates: true, verify: { enabled: true },
          toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
          onTodos: (items) => todosSeen.push(items),
        },
      ));
      assert.equal(calls, 1, 'no extra model reply after passing verification');
      assert.match(out, /^Done\. Built Invoice App: \d+ modules, \d+ lines \(wc -l\); node --test passed \(\d+ tests, 0 failed\); smoke passed: stock WID-100/);
      assert.equal(metrics.stopReason, 'verified_answer');
      assert.equal(metrics.verification, 'passed');
      assert.equal(metrics.buildVerification?.ok, true);
      assert.deepEqual(metrics.summaryPlan.map((p) => p.done), metrics.summaryPlan.map(() => true));
      assert.ok(metrics.summaryPlan.length >= 4);
      assert.ok(todosSeen.at(-1).every((t) => t.status === 'completed'));
      assert.ok((metrics.summaryChecks || []).some((c) => c.command === 'node --test' && c.status === 'passed'));
      assert.ok((metrics.summaryChecks || []).some((c) => /build smoke CLI/.test(c.command) && c.status === 'passed'));
      assert.ok((metrics.summaryChecks || []).some((c) => /build smoke HTTP/.test(c.command) && c.status === 'passed'));

      const report = await readFile(path.join(root, '.termux-code/last-report.md'), 'utf8');
      assert.match(report, /## Build verification/);
      assert.match(report, /Tests: node --test — \d+ passed, 0 failed/);
      assert.match(report, /CLI smoke: stock WID-100 qty10 price10000 taxBps1300; invoice subtotal20000 tax2600 total22600/);
      assert.match(report, /\$126\.00 CAD/);
      assert.match(report, /HTTP smoke: invoice totals subtotal20000 tax2600 total22600/);
      assert.match(report, /Plan: \d+\/\d+ done/);
      assert.ok(out.includes('Report: .termux-code/last-report.md'));
      const state = JSON.parse(await readFile(path.join(root, BUILD_STATE_PATH), 'utf8'));
      assert.equal(state.phase, 'verified');
      assert.equal(state.next, null);
      assert.ok(state.plan.length >= 40);
      assert.equal(state.landed.length, state.plan.length);
      assert.equal(await readTaskCheckpoint(root), null, 'concluded turn clears the checkpoint');
      assert.ok(lines.some((l) => l.includes('[verify] Build verification')), lines.join('\n'));

      // A killed/re-run build with the generated suite already on disk resumes
      // from the durable state and finishes verified with zero model calls.
      const resumedMetrics = {};
      let resumedCalls = 0;
      const second = await captureLog(() => turn(
        model, [{ role: 'system', content: 'sys' }, { role: 'user', content: MASSIVE_PROMPT }], null, root,
        async () => { resumedCalls += 1; return plain('SHOULD NOT BE CALLED'); },
        {},
        {
          metrics: resumedMetrics, qualityGates: true, verify: { enabled: true },
          toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
        },
      ));
      assert.equal(resumedCalls, 0, 'resume verifies locally without asking the model');
      assert.match(second.out, /^Done\. Built Invoice App:/);
      assert.equal(resumedMetrics.stopReason, 'verified_answer');
      // No first-turn model call means no re-authoring of app-spec.json.
      assert.equal(JSON.parse(await readFile(path.join(root, 'app-spec.json'), 'utf8')).app.name, 'invoice-app');
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});

describe('finish-stage provider outage', () => {
  test('bounded retries only: 2 cycles / 45s / 10s cap, then honest stop with checkpoint facts', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-finish-outage-'));
    const metrics = {};
    const sleeps = [];
    let t = 0;
    let calls = 0;
    try {
      await mkdir(path.join(root, 'src'), { recursive: true });
      await writeFile(path.join(root, 'app-spec.json'), JSON.stringify({ app: { name: 'x', title: 'X' }, features: { suite: false } }));
      for (const rel of ['src/api.mjs', 'src/api-handlers.mjs', 'src/cli-features.mjs', 'src/money.mjs', 'src/services.mjs', 'src/app.mjs', 'src/field-schemas.json', 'package.json']) {
        await writeFile(path.join(root, rel), rel === 'package.json' ? '{}\n' : 'export const x = 1;\n');
      }
      // Suite signature must be valid for finish-stage detection.
      await writeFile(path.join(root, 'app-spec.json'), JSON.stringify({ app: { name: 'x', title: 'X' }, features: { suite: true } }));
      const { out, lines } = await captureLog(() => turn(
        model,
        [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Build me an app with tests; at least 500 lines across 8 modules.' }],
        null, root,
        async () => { calls += 1; throw timeoutWalk(); },
        {},
        {
          metrics, maxSteps: 6, autoContinue: false, verify: { enabled: false }, now: () => t,
          timeouts: { providerWaitMs: 300_000, outageWaitMs: 1_800_000, heartbeatMs: 5_000 },
          outageSleep: async (ms) => { sleeps.push(ms); t += ms + 20_000; },
          toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
        },
      ));
      assert.equal(out, null);
      assert.equal(calls, 3, 'initial call + two bounded finish-stage retries');
      assert.deepEqual(sleeps, [10_000, 10_000], 'finish-stage delay capped at 10s');
      assert.equal(metrics.finishStageOutage.cycle, 2);
      assert.equal(metrics.finishStageOutage.maxCycles, 2);
      assert.equal(metrics.finishStageOutage.budgetMs, 45_000);
      assert.match(metrics.finishStageOutage.reason, /finish-stage outage budget spent/);
      assert.ok((metrics.reportErrors || []).some((e) => /finish-stage provider outage.*bounded retries/i.test(e)));
      assert.equal(metrics.stopReason, 'provider_error');
      assert.ok(lines.some((l) => /Finish-stage outage/.test(l)), lines.join('\n'));
      const report = await readFile(path.join(root, '.termux-code/last-report.md'), 'utf8');
      assert.match(report, /## Not done yet/);
      assert.match(report, /finish-stage provider outage/i);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  test('createOutageSurvivor finishStage policy is bounded independently of the 30m budget', async () => {
    const { createOutageSurvivor, FINISH_OUTAGE_BUDGET_MS, FINISH_OUTAGE_MAX_CYCLES, FINISH_OUTAGE_MAX_DELAY_MS } = await import('../lib/outage.mjs');
    let t = 0;
    const s = createOutageSurvivor({ budgetMs: 1_800_000, now: () => t });
    const d1 = s.decision(timeoutWalk(), { eligible: true, finishStage: true });
    assert.deepEqual([d1.retry, d1.delayMs, d1.cycle, d1.maxCycles, d1.budgetMs, d1.finishStage],
      [true, FINISH_OUTAGE_MAX_DELAY_MS, 1, FINISH_OUTAGE_MAX_CYCLES, FINISH_OUTAGE_BUDGET_MS, true]);
    t += 35_000;
    const d2 = s.decision(timeoutWalk(), { eligible: true, finishStage: true });
    assert.deepEqual([d2.retry, d2.delayMs, d2.cycle], [true, FINISH_OUTAGE_MAX_DELAY_MS, 2]);
    t += 10_000;
    const d3 = s.decision(timeoutWalk(), { eligible: true, finishStage: true });
    assert.equal(d3.retry, false);
    assert.match(d3.reason, /finish-stage outage budget spent/);
  });
});

describe('wall-clock build budget', () => {
  test('resolution: explicit seconds > env > default for detected big builds; 0/empty means none', () => {
    assert.equal(resolveBuildBudgetMs({ bigBuild: false }), null);
    assert.equal(resolveBuildBudgetMs({ bigBuild: true }), BUILD_BUDGET_DEFAULT_MS);
    assert.equal(resolveBuildBudgetMs({ seconds: 90, bigBuild: true }), 90_000);
    assert.equal(resolveBuildBudgetMs({ env: { TERMUX_CODE_BUILD_BUDGET_MS: '60000' }, bigBuild: false }), 60_000);
    assert.equal(resolveBuildBudgetMs({ env: { TERMUX_CODE_BUILD_BUDGET_MS: '0' }, bigBuild: true }), BUILD_BUDGET_DEFAULT_MS);
    assert.equal(resolveBuildBudgetMs({ seconds: 0, env: { TERMUX_CODE_BUILD_BUDGET_MS: '' }, bigBuild: false }), null);
    assert.equal(buildBudgetLabel(420_000), '7m');
    assert.equal(buildBudgetLabel(45_000), '45s');
  });

  test('CLI flags --build-budget / --wall-budget parse seconds and validate the range', () => {
    assert.equal(parseArgs([]).buildBudget, null);
    assert.equal(parseArgs(['--build-budget', '90', 'build it']).buildBudget, 90);
    assert.equal(parseArgs(['--wall-budget', '120', 'build it']).buildBudget, 120);
    assert.equal(parseArgs(['--wall-budget=45']).buildBudget, 45);
    assert.match(parseArgs(['--build-budget', '0']).error, /--build-budget/);
    assert.match(parseArgs(['--wall-budget', 'nope']).error, /--wall-budget/);
    assert.match(USAGE, /--build-budget/);
    assert.match(USAGE, /--wall-budget/);
  });

  test('a reached wall-clock budget stops before asking the model and reports an honest status', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-budget-stop-'));
    const metrics = {};
    let calls = 0;
    try {
      const { out, lines } = await captureLog(() => turn(
        model,
        [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Build a script with tests; at least 600 lines across 8 modules.' }],
        null, root,
        async () => { calls += 1; return plain('SHOULD NOT BE CALLED'); },
        {},
        {
          metrics, maxSteps: 6, autoContinue: false, verify: { enabled: false },
          now: () => 10_000, deadlineMs: 5_000, buildBudgetMs: 420_000,
        },
      ));
      assert.match(out, /^Not finished: the 7m budget ended before verification\./);
      assert.equal(calls, 0, 'no model call after the budget is spent');
      assert.equal(metrics.stopReason, 'budget');
      assert.equal(metrics.wallBudgetReached, true);
      assert.ok(lines.some((l) => /Not finished: the 7m budget ended before verification\./.test(l)), lines.join('\n'));
      assert.ok(!lines.some((l) => /\[budget\]/.test(l)), 'budget stop is a plain line, not a raw tag');
      assert.match(metrics.unverified?.reason || '', /build wall-clock budget.*before the build was verified/i);
      assert.match(metrics.unverified?.nextStep || '', /type \/resume to pick up the saved build/);
      const report = await readFile(path.join(root, '.termux-code/last-report.md'), 'utf8');
      assert.match(report, /## Not done yet/);
      assert.match(report, /build wall-clock budget/i);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});

describe('durable build-state plan + landed modules', () => {
  test('roundtrip, merge, next-module selection and resume note', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-build-state-'));
    try {
      const state = makeBuildState({
        prompt: MASSIVE_PROMPT, targetLines: 3000, minModules: 20,
        plan: ['src/a.mjs', 'src/b.mjs', 'src/c.mjs'],
        landed: [{ path: 'src/a.mjs', lines: 40 }], phase: 'planned',
      });
      assert.equal(state.next, 'src/b.mjs');
      assert.ok(await writeBuildState(root, state));
      const read = await readBuildState(root);
      assert.equal(read.next, 'src/b.mjs');
      assert.equal(read.targetLines, 3000);
      assert.equal(read.minModules, 20);
      const merged = mergeBuildState(read, { landed: [...read.landed, { path: 'src/b.mjs', lines: 55 }] });
      assert.equal(merged.next, 'src/c.mjs');
      const note = buildStateResumeNote(merged);
      assert.match(note, /Durable file plan \(in build order\): src\/a\.mjs -> src\/b\.mjs -> src\/c\.mjs/);
      assert.match(note, /Next unfinished module: src\/c\.mjs/);
      assert.match(note, /Do not restart the build or rewrite landed modules/);
      assert.match(buildStateProgressLine(merged), /2\/3 module\(s\) landed \(95 lines\) · completion state: partial · next: src\/c\.mjs · phase: planned/);
      assert.ok(await readFile(path.join(root, BUILD_STATE_PATH), 'utf8'));
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  test('a resumed run loads the plan from disk, starts at the next module and records the new landed module', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-build-resume-'));
    const prompt = 'Extend the toolkit: add src/a.mjs, src/b.mjs, src/c.mjs with small pure helpers and tests; at least 500 lines across 8 modules.';
    let calls = 0;
    let sawNote = '';
    const messages = [{ role: 'system', content: 'sys' }, { role: 'user', content: prompt }];
    try {
      await mkdir(path.join(root, 'src'), { recursive: true });
      const aSource = Array.from({ length: 170 }, (_, i) => `export const a${i} = ${i};`).join('\n') + '\n';
      await writeFile(path.join(root, 'src/a.mjs'), aSource);
      await writeBuildState(root, makeBuildState({
        prompt, targetLines: 500, minModules: 8,
        plan: ['src/a.mjs', 'src/b.mjs', 'src/c.mjs', 'test/helpers.test.mjs'],
        landed: [{ path: 'src/a.mjs', lines: 170 }], phase: 'planned',
      }));
      const bSource = Array.from({ length: 170 }, (_, i) => `export const b${i} = ${i};`).join('\n') + '\n';
      const { lines } = await captureLog(() => turn(
        model, messages, null, root,
        async () => {
          calls += 1;
          if (calls === 1) {
            sawNote = messages.map((m) => String(m.content ?? '')).join('\n');
            return call('write_file', { path: 'src/b.mjs', content: bSource });
          }
          return plain('Added src/b.mjs.');
        },
        {},
        {
          metrics: {}, maxSteps: 2, autoContinue: false, verify: { enabled: false }, qualityGates: false,
          toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
        },
      ));
      assert.match(sawNote, /\[Build state\] Durable file plan \(in build order\): src\/a\.mjs -> src\/b\.mjs -> src\/c\.mjs -> test\/helpers\.test\.mjs/);
      assert.match(sawNote, /Landed modules \(1, 170 lines\): src\/a\.mjs \(170 lines\)/);
      assert.match(sawNote, /Next unfinished module: src\/b\.mjs/);
      assert.match(sawNote, /Do not restart the build or rewrite landed modules/);
      const state = await readBuildState(root);
      assert.equal(state.landed.some((m) => m.path === 'src/b.mjs'), true, 'new module recorded on disk');
      assert.equal(state.next, 'src/c.mjs', 'resume pointer advances to the next unfinished module');
      assert.ok(lines.some((l) => l.includes('[build-state] Resuming from durable build state')), lines.join('\n'));
      assert.match(await readFile(path.join(root, 'src/a.mjs'), 'utf8'), /export const a0 = 0;/, 'landed module left intact');
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
