/**
 * Big builds (thousands of lines, many modules) and model-quality
 * routing: architecture-first guidance, per-module checkpoints that
 * resume instead of restarting, stub detection, per-file/route
 * reporting, and the stale-ranking fix (newest flagships ahead of
 * older big RP lineages on heavy work).
 */
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  detectBigBuild, bigBuildNote, BIG_BUILD_GUIDANCE,
  stubMarkers, stubWarning, bigBuildReport, bigBuildResumeNote,
  bigBuildPlan, bigBuildScaffold, moduleCheckpointState, MODULE_STEP_CEILING, bigBuildProgressLine,
} from '../lib/big-build.mjs';
import { classifyTaskRoute, modelTier, orderRoutes, isWeakRung } from '../lib/task-routing.mjs';
import {
  checkpointSnapshot, writeTaskCheckpoint, readTaskCheckpoint, recoveryInstruction,
} from '../lib/task-checkpoint.mjs';
import { taskSummaryLines } from '../lib/task-summary.mjs';
import { runTool } from '../lib/tools.mjs';
import { clearReads } from '../lib/edit-guard.mjs';
import { turn } from '../bin/termux-code.mjs';
import { stageBigPrompt } from '../lib/prompt-input.mjs';
import { readBuildState } from '../lib/build-state.mjs';
import { hordePrompt, TEXT_SYSTEM_PROMPT } from '../lib/agent.mjs';

const M = (id, provider, auth, extra = {}) => ({ id, provider, auth, label: `${id} uncensored`, ...extra });

describe('detectBigBuild', () => {
  it('explicit size and thousands-of-lines asks', () => {
    assert.equal(detectBigBuild('build an inventory app, 1000+ lines with tests').needed, true);
    assert.equal(detectBigBuild('build an inventory app, 1000+ lines with tests').targetLines, 1000);
    assert.equal(detectBigBuild('write thousands of lines across modules').needed, true);
    assert.equal(detectBigBuild('create a multi-module CLI').needed, true);
  });
  it('system builds with several feature areas (the inventory shape)', () => {
    const r = detectBigBuild('Build a full inventory manager app with a CLI, storage, search, reports and tests');
    assert.equal(r.needed, true, r.reason);
  });
  it('small work is not a big build', () => {
    assert.equal(detectBigBuild('fix the typo in README').needed, false);
    assert.equal(detectBigBuild('write a 50 lines script').needed, false);
    assert.equal(detectBigBuild('what is a closure?').needed, false);
    assert.equal(detectBigBuild('').needed, false);
  });
  it('the note carries architecture-first, per-module test, no-stub, resume rules', () => {
    const note = bigBuildNote('build a system, 2000 lines');
    assert.match(note, /\[Big build\]/);
    assert.match(note, /build order below IS the plan/);
    assert.match(note, /Batch independent writes in ONE reply/);
    assert.match(note, /2000 characters per chunk/);
    assert.match(note, /module by module/);
    assert.match(note, /verify ONCE per module/);
    assert.match(note, /No stubs/);
    assert.match(note, /Integration last/);
    assert.match(note, /resume at the next unfinished module/);
    assert.match(note, /never shrink/);
    assert.match(note, /Report per file/);
    assert.equal(bigBuildNote('fix a typo'), null);
    assert.ok(BIG_BUILD_GUIDANCE.includes('append_file'));
  });
});

describe('model quality ranking (stale-ranking audit)', () => {
  it('newest flagships tier 3, older big RP lineages cap at 2, weak RP at 1', () => {
    assert.equal(modelTier(M('dealignai-deepseek-v4.1-flash-uncensored-fp8:free', 'oneai', 'bearer')), 3);
    assert.equal(modelTier(M('glm-5-3-flash-uncensored', 'llm7', 'bearer')), 3);
    assert.equal(modelTier(M('orcarouter/Qwen3.8-27B-Uncensored-TEE', 'chutes', 'bearer')), 3);
    assert.equal(modelTier(M('nousresearch/hermes-4-405b', 'openrouter', 'bearer')), 2);
    assert.equal(modelTier(M('sao10k/l3.1-euryale-70b', 'openrouter', 'bearer')), 2);
    assert.equal(modelTier(M('anthracite-org/magnum-v4-72b', 'openrouter', 'bearer')), 2);
    assert.equal(modelTier(M('cognitivecomputations/dolphin-mistral-24b-venice-edition', 'openrouter', 'bearer')), 2);
    assert.equal(modelTier(M('gryphe/mythomax-l2-13b', 'openrouter', 'bearer')), 1);
    assert.equal(modelTier(M('koboldcpp/Rocinante-X-12B', 'horde', 'horde')), 1);
  });
  it('declared flagship metadata ranks tier 3 whatever the name; small named size stays small', () => {
    assert.equal(modelTier(M('some-live-id', 'kilo', 'none', { ctx: 1_000_000, tools: true, reasoning: ['high'] })), 3);
    assert.equal(modelTier(M('deepseek-v4-pro-qwen3.5-9b-uncensored-heretic', 'openuncensored', 'bearer', { ctx: 32768, tools: true, reasoning: ['high'] })), 1);
    assert.equal(modelTier(M('bro', 'bro', 'none')), 1);
  });
  it('heavy order seats flagships first; weak rungs are last resort', () => {
    const pool = [
      M('nousresearch/hermes-4-405b', 'openrouter', 'bearer', { tools: true }),
      M('koboldcpp/L3-8B-Stheno', 'horde', 'horde'),
      M('dealignai-deepseek-v4.1-flash-uncensored-fp8:free', 'oneai', 'bearer', { tools: true, ctx: 1_000_000 }),
      M('deepseek-v4-1-flash-uncensored', 'venice-guest', 'venice-guest', { tools: true }),
    ];
    const ordered = orderRoutes(pool, 'heavy').map((m) => m.id);
    assert.equal(ordered[0], 'dealignai-deepseek-v4.1-flash-uncensored-fp8:free');
    assert.equal(ordered.at(-1), 'deepseek-v4-1-flash-uncensored', 'venice-guest stays last resort');
    assert.ok(ordered.indexOf('koboldcpp/L3-8B-Stheno') > ordered.indexOf('nousresearch/hermes-4-405b'));
    assert.equal(isWeakRung(pool[1]), true);
    assert.equal(isWeakRung(pool[2]), false);
  });
  it('big builds classify heavy in every phase; trivial work stays fast', () => {
    assert.equal(classifyTaskRoute('Build an inventory manager app with CLI, storage, search, reports and tests, 1000+ lines').routeClass, 'heavy');
    assert.equal(classifyTaskRoute('research the best architecture for this system').routeClass, 'heavy');
    assert.equal(classifyTaskRoute('fix the syntax error in app.mjs').routeClass, 'fast');
  });
});

describe('stub detection and per-file reporting', () => {
  it('names stub markers, ignores clean code', () => {
    assert.deepEqual(stubMarkers('export const x = 1;\n'), []);
    assert.ok(stubMarkers('// TODO: implement\n').includes('TODO'));
    assert.ok(stubMarkers("throw new Error('not implemented')").length >= 1);
    assert.match(stubWarning('// FIXME later\n', 'src/a.mjs'), /Stub markers in src\/a\.mjs/);
    assert.equal(stubWarning('clean\n', 'src/a.mjs'), '');
  });
  it('report names every file, lines and total', () => {
    const report = bigBuildReport({
      'src/app.mjs': { path: 'src/app.mjs', lines: 420 },
      'src/store.mjs': { path: 'src/store.mjs', lines: 610 },
    });
    assert.match(report, /Lines: 1030 total across 2 files/);
    assert.match(report, /src\/store\.mjs 610/);
    assert.equal(bigBuildReport({}), '');
  });
  it('summary carries line totals and routes used', () => {
    const lines = taskSummaryLines({
      stopReason: 'model_answer', verification: 'passed',
      summaryFiles: [{ path: 'src/app.mjs', action: 'wrote', detail: '420 lines' }],
      summaryChecks: [{ command: 'npm test', status: 'passed' }],
      summaryPlan: [],
      bigBuild: { needed: true },
      fileLines: { 'src/app.mjs': { path: 'src/app.mjs', lines: 420 }, 'src/store.mjs': { path: 'src/store.mjs', lines: 610 } },
      routesUsed: [{ provider: 'oneai', id: 'deepseek-v4.1', steps: 9 }, { provider: 'horde', id: 'Qwen4-35B', steps: 2 }],
    });
    assert.ok(lines.some((l) => /Lines: 1030 total/.test(l)), lines.join('\n'));
    assert.ok(lines.some((l) => /Routes: oneai\/deepseek-v4\.1 ×9/.test(l)), lines.join('\n'));
  });
});

describe('per-module checkpoint and resume', () => {
  let root;
  beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-big-')); clearReads(); });
  afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

  it('modules round-trip through the checkpoint and the resume note names the next module', async () => {
    const record = checkpointSnapshot(
      { coding: true, changed: true },
      {
        prompt: 'build inventory app 1000 lines', stopReason: 'provider_error',
        plan: [
          { text: 'src/store.mjs storage module + tests', done: true },
          { text: 'src/app.mjs CLI module + tests', done: false },
        ],
        modules: { 'src/store.mjs': { path: 'src/store.mjs', lines: 610, chars: 20000 } },
      },
    );
    assert.deepEqual(record.modules, [{ path: 'src/store.mjs', lines: 610 }]);
    await writeTaskCheckpoint(root, record);
    const back = await readTaskCheckpoint(root);
    assert.deepEqual(back.modules, [{ path: 'src/store.mjs', lines: 610 }]);
    const note = recoveryInstruction(back);
    assert.match(note, /Modules already landed/);
    assert.match(note, /src\/store\.mjs \(610 lines\)/);
    assert.match(note, /Do not rewrite or restart them/);
    assert.match(note, /next unfinished module: src\/app\.mjs/);
    assert.match(bigBuildResumeNote(back.modules, []), /610 lines total/);
  });

  it('a write carrying a declared stub marker is blocked before landing', async () => {
    const ctx = { root, approve: async () => true, requireReads: true };
    const res = await runTool('write_file', { path: 'src/a.mjs', content: 'export function f() {\n  // TODO: implement\n}\n' }, ctx);
    assert.match(res, /write gate blocked src\/a\.mjs/);
    assert.match(res, /TODO: implement/);
    assert.throws(() => readFileSync(path.join(root, 'src/a.mjs'), 'utf8'));
  });

  it('scripted big-build turn checkpoints each landed module with lines', async () => {
    const moduleLines = (name, n) => Array.from({ length: n }, (_, i) => `export const ${name}${i} = ${i};`);
    const files = [
      ['src/store.mjs', moduleLines('s', 160)],
      ['src/app.mjs', moduleLines('a', 160)],
      ['tests/app.test.mjs', moduleLines('t', 80)],
    ];
    const chunks = [];
    for (const [file, lines] of files) {
      let cur = '';
      let first = true;
      for (const line of lines) {
        if (cur && cur.length + line.length + 1 > 1400) {
          chunks.push({ name: first ? 'write_file' : 'append_file', args: { path: file, content: cur } });
          first = false; cur = '';
        }
        cur += line + '\n';
      }
      if (cur) chunks.push({ name: first ? 'write_file' : 'append_file', args: { path: file, content: cur } });
    }
    const metrics = {};
    const seen = [];
    let step = 0;
    const model = { id: 'x', provider: 'kilo', auth: 'none', label: 'x uncensored' };
    const messages = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'Build a full inventory manager app with CLI, storage, search, reports and tests, 1000+ lines across modules: src/store.mjs, src/app.mjs, tests/app.test.mjs.' },
    ];
    const complete = async () => {
      for (const m of messages) if (typeof m.content === 'string' && m.content.includes('[Big build]')) seen.push(m.content);
      const call = chunks[step++];
      if (call) {
        return {
          text: '', toolCalls: [call],
          assistantMessage: { role: 'assistant', content: '' },
          responseRoute: { provider: 'oneai', id: 'deepseek-v4.1-flash-uncensored' },
        };
      }
      return { text: 'Inventory app complete across modules.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'Inventory app complete across modules.' } };
    };
    const realLog = console.log;
    const logs = [];
    console.log = (...args) => logs.push(args.join(' '));
    try {
      await turn(model, messages, null, root, complete, {}, {
        qualityGates: true, maxSteps: 60, autoContinue: false, verbose: true,
        verify: { enabled: false }, metrics,
        toolRunner: (name, args) => runTool(name, args, { root, approve: async () => true, requireReads: true }),
      });
    } finally {
      console.log = realLog;
    }
    assert.ok(seen.length >= 1, 'architecture-first note injected');
    assert.equal(metrics.bigBuild?.needed, true);
    assert.equal(metrics.fileLines['src/store.mjs'].lines, 160);
    assert.equal(metrics.fileLines['src/app.mjs'].lines, 160);
    assert.equal(metrics.fileLines['tests/app.test.mjs'].lines, 80);
    assert.ok(logs.some((l) => /\[big-build\] src\/store\.mjs · \d+ lines total · \d+s elapsed · checkpoint saved/.test(l)), logs.filter((l) => l.includes('big-build')).join('\n'));
    assert.ok(metrics.routesUsed?.some((r) => r.provider === 'oneai' && r.steps >= chunks.length));
    for (const [file, lines] of files) {
      const onDisk = await fs.readFile(path.join(root, file), 'utf8');
      assert.equal(onDisk, lines.join('\n') + '\n', file);
    }
  });
});

describe('big-build module plan (case 11)', () => {
  const CASE11 = 'Build a complete inventory management system, thousands of lines total, module by module, no stubs or placeholders. Modules, each at least 120 lines of real code: src/models.mjs (item, supplier, stock movement models with validation), src/store.mjs (JSON persistence, transactions, backup/restore), src/validation.mjs (field, barcode, quantity, price rules), src/csv.mjs (CSV import/export with quoting and error reporting), src/search.mjs (search, filter, sort, pagination), src/reports.mjs (low stock, valuation, movement history, supplier summary), src/pricing.mjs (markup, discount tiers, tax, currency rounding), src/cli.mjs (add/remove/adjust/search/list/low-stock/value/import/export/report commands with help). Tests per module: test/models.test.mjs, test/store.test.mjs, test/csv.test.mjs, test/search.test.mjs, test/reports.test.mjs, test/pricing.test.mjs, at least 5 node:test cases each. README.md with full usage. Write one module at a time, run its tests as it lands, then integration node --test at the end and fix until all pass. Target over 1000 lines total across code and tests.';

  it('orders code + paired tests module by module, README last', async () => {
    const { bigBuildPlan, moduleCheckpointState, bigBuildProgressLine } = await import('../lib/big-build.mjs');
    const plan = bigBuildPlan(CASE11);
    assert.equal(plan.minLines, 120);
    assert.equal(plan.modules.length, 8);
    assert.deepEqual(plan.order.slice(0, 4), [
      'src/models.mjs', 'test/models.test.mjs', 'src/store.mjs', 'test/store.test.mjs',
    ]);
    assert.equal(plan.order.at(-1), 'README.md', 'README last');
    assert.ok(plan.order.indexOf('src/cli.mjs') < plan.order.indexOf('README.md'));
    // Case 11 end state: models 34 lines, README 113, no tests.
    const state = moduleCheckpointState(plan, {
      linesOf: (f) => (f === 'src/models.mjs' ? 34 : f === 'README.md' ? 113 : null),
      exists: (f) => f === 'src/models.mjs' || f === 'README.md',
    });
    assert.equal(state.done, 0, 'no module landed under the minimum without its test');
    assert.equal(state.current.path, 'src/models.mjs');
    assert.match(bigBuildProgressLine(state),
      /0\/8 modules meet file checks \(not verified\) · 34 code lines · current src\/models\.mjs 34\/120 lines · test test\/models\.test\.mjs missing/);
  });

  it('reports skipped and unchecked modules without claiming verification', () => {
    const plan = bigBuildPlan('Build src/a.mjs, src/b.mjs and src/c.mjs. Tests: test/a.test.mjs.');
    const files = new Map([['src/a.mjs', 5], ['test/a.test.mjs', 1]]);
    const observed = { exists: (f) => files.has(f), linesOf: (f) => files.get(f) ?? null };
    const partial = bigBuildProgressLine(moduleCheckpointState(plan, {
      ...observed, salvaged: new Set(['src/b.mjs']),
    }));
    assert.match(partial, /1\/3 modules meet file checks \(not verified\)/);
    assert.match(partial, /1 skipped unfinished/);
    assert.match(partial, /current src\/c\.mjs/);
    const skipped = bigBuildProgressLine(moduleCheckpointState(plan, {
      salvaged: new Set(plan.modules.map((m) => m.path)),
    }));
    assert.match(skipped, /0\/3 modules meet file checks \(not verified\) · 0 code lines · 3 skipped unfinished/);
    assert.doesNotMatch(skipped, /all modules landed/);
  });

  it('holds README and later modules until the current module + test land', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-big-order-'));
    const metrics = {};
    const call = (name, args) => ({ text: '', toolCalls: [{ name, args }], assistantMessage: { role: 'assistant', content: '' } });
    const code = (name) => Array.from({ length: 6 }, (_, i) => `export const ${name}${i} = ${i};`).join('\n') + '\n';
    const testCode = "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('ok', () => assert.equal(1, 1));\n";
    const replies = [
      call('write_file', { path: 'README.md', content: '# early readme\n' }),
      call('write_file', { path: 'src/b.mjs', content: code('b') }),
      call('write_file', { path: 'src/a.mjs', content: code('a') }),
      call('write_file', { path: 'test/a.test.mjs', content: testCode }),
      call('write_file', { path: 'src/b.mjs', content: code('b') }),
      call('write_file', { path: 'test/b.test.mjs', content: testCode }),
      call('write_file', { path: 'README.md', content: '# usage\n' }),
      { text: 'Done.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'Done.' } },
    ];
    const logs = [];
    const realLog = console.log;
    console.log = (...args) => logs.push(args.join(' '));
    try {
      await turn(
        { id: 'fake', provider: 'fake', auth: 'none', free: true, label: 'fake' },
        [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Build a complete inventory system, thousands of lines total. Modules, each at least 5 lines of real code: src/a.mjs (a), src/b.mjs (b). Tests: test/a.test.mjs, test/b.test.mjs. README.md with usage.' }],
        null, root, async () => replies.shift() ?? { text: 'Done.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'Done.' } },
        {}, {
          metrics, qualityGates: true, verify: { enabled: false }, autoContinue: false,
          toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
        },
      );
      assert.deepEqual(metrics.bigBuildPlan, ['src/a.mjs', 'test/a.test.mjs', 'src/b.mjs', 'test/b.test.mjs', 'README.md']);
      assert.ok(logs.some((l) => /\[big-build\] Held README\.md; current module src\/a\.mjs/.test(l)), logs.join('\n'));
      assert.ok(logs.some((l) => /\[big-build\] Held src\/b\.mjs; current module src\/a\.mjs/.test(l)));
      assert.ok(logs.some((l) => /\[big-build\] \d\/2 modules meet file checks/.test(l)), 'progress narration by module/lines');
      assert.equal(await fs.readFile(path.join(root, 'README.md'), 'utf8'), '# usage\n');
      assert.ok((await fs.readFile(path.join(root, 'src/b.mjs'), 'utf8')).includes('export const b0'));
    } finally {
      console.log = realLog;
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('module step ceiling switches route and salvages the partial module', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-big-ceiling-'));
    const metrics = {};
    let escalations = 0;
    const call = (name, args) => ({ text: '', toolCalls: [{ name, args }], assistantMessage: { role: 'assistant', content: '' } });
    const replies = [
      call('write_file', { path: 'src/a.mjs', content: 'export const a = 1;\n' }),
      ...Array.from({ length: 14 }, () => call('todo_write', { items: [{ content: 'finish src/a.mjs', status: 'in_progress' }] })),
      { text: 'Stopped.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'Stopped.' } },
    ];
    const logs = [];
    const realLog = console.log;
    console.log = (...args) => logs.push(args.join(' '));
    try {
      await turn(
        { id: 'fake', provider: 'fake', auth: 'none', free: true, label: 'fake' },
        [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Build a complete inventory system, thousands of lines total. Modules, each at least 120 lines of real code: src/a.mjs (a), src/b.mjs (b). Tests: test/a.test.mjs, test/b.test.mjs. README.md with usage.' }],
        null, root, async () => replies.shift() ?? { text: 'Stopped.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'Stopped.' } },
        {}, {
          metrics, qualityGates: true, verify: { enabled: false }, autoContinue: false,
          escalateRoute: () => { escalations += 1; },
          toolRunner: (name, args, ctx) => runTool(name, args, {
            ...ctx, approve: async () => true,
            writeGate: { ...(ctx.writeGate || {}), allowSmallFor: (rel) => rel === 'src/a.mjs' },
          }),
        },
      );
      assert.ok(escalations >= 1, 'ceiling switches route');
      assert.ok(logs.some((l) => /Module ceiling: 5 steps on src\/a\.mjs/.test(l)), logs.filter((l) => l.includes('big-build')).join('\n'));
      assert.match(metrics.bigBuildProgress, /0\/2 modules meet file checks \(not verified\)/, 'skipped a without claiming it finished');
      assert.match(metrics.bigBuildProgress, /1 skipped unfinished/);
      assert.match(metrics.bigBuildProgress, /current src\/b\.mjs/, 'progress names next module');
      // Partial module salvaged on disk, not restarted or deleted.
      assert.equal(await fs.readFile(path.join(root, 'src/a.mjs'), 'utf8'), 'export const a = 1;\n');
    } finally {
      console.log = realLog;
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});

describe('big-task speed (2026-12-18)', () => {
  const PROMPT = 'Build a complete inventory system, thousands of lines total. Modules, each at least 120 lines of real code: src/models.mjs (models), src/store.mjs (store). Tests: test/models.test.mjs, test/store.test.mjs. README.md with usage.';
  it('near-miss module with a real test is landed, empty test is not', () => {
    const plan = bigBuildPlan(PROMPT);
    const lines = { 'src/models.mjs': 117, 'test/models.test.mjs': 40, 'src/store.mjs': 130, 'test/store.test.mjs': 0 };
    const state = moduleCheckpointState(plan, {
      linesOf: (f) => lines[f] ?? null,
      exists: (f) => f in lines,
    });
    assert.equal(state.modules[0].landed, true, '117/120 + real test lands, no top-up thrash');
    assert.equal(state.modules[1].landed, false, 'empty test file does not count present');
    assert.equal(state.current.path, 'src/store.mjs');
  });
  it('scaffold is dirs + package.json only, no code stubs', () => {
    const s = bigBuildScaffold(bigBuildPlan(PROMPT));
    assert.deepEqual(s.dirs.sort(), ['src', 'test']);
    assert.equal(s.packageJson.path, 'package.json');
    assert.match(s.packageJson.content, /"type": "module"/);
  });
  it('scaffold normalizes ./ paths, writes package.json for .js builds, and puts the plan on disk from step zero', () => {
    const plan = { order: ['index.html', 'bin/hookwatch.js', './hookwatch/RESEARCH.md', 'README.md'] };
    const s = bigBuildScaffold(plan);
    assert.deepEqual(s.dirs.sort(), ['bin', 'hookwatch']);
    assert.equal(s.packageJson.path, 'package.json');
    assert.equal(JSON.parse(s.packageJson.content).type, 'module');
    assert.equal(s.planFile.path, '.termux-code/build-plan.md');
    assert.match(s.planFile.content, /1\. index\.html \(first file\)/);
    assert.match(s.planFile.content, /hookwatch\/RESEARCH\.md/);
  });
  it('module ceiling is 6 steps, not 12', () => {
    assert.equal(MODULE_STEP_CEILING, 6);
  });
});

describe('big-build budgets from named target (281/229/148-line class)', () => {
  const PROMPT = 'Build a complete inventory system, 1000 lines total. Modules: src/models.mjs, src/store.mjs, src/cli.mjs, src/reports.mjs. Tests: test/models.test.mjs, test/store.test.mjs. README.md with usage.';
  it('plan distributes the target as per-module budgets', () => {
    const plan = bigBuildPlan(PROMPT);
    assert.equal(plan.targetLines, 1000);
    assert.equal(plan.modules.length, 4);
    for (const m of plan.modules) assert.ok(m.budgetLines >= 150, `${m.path} budget ${m.budgetLines}`);
    const models = plan.modules.find((m) => m.path === 'src/models.mjs');
    assert.ok(models.testBudgetLines >= 80, 'paired test has its own budget');
    const note = bigBuildNote(PROMPT);
    assert.match(note, /Module budgets: src\/models\.mjs ~\d+ lines \+ test\/models\.test\.mjs ~\d+/);
    assert.match(note, /Deliverables \(every one must exist/);
    assert.match(note, /README\.md/);
  });
  it('a stub module does not land; a budget-sized module does', () => {
    const plan = bigBuildPlan(PROMPT);
    const stub = moduleCheckpointState(plan, {
      linesOf: (f) => ({ 'src/models.mjs': 6, 'test/models.test.mjs': 13 }[f] ?? null),
      exists: (f) => ['src/models.mjs', 'test/models.test.mjs'].includes(f),
    });
    assert.equal(stub.modules[0].landed, false, '6-line module + 13-line test is not landed in a 1000-line build');
    assert.equal(stub.current.path, 'src/models.mjs');
    assert.match(bigBuildProgressLine(stub), /19\/1000 target lines/);
    const real = moduleCheckpointState(plan, {
      linesOf: (f) => ({ 'src/models.mjs': 180, 'test/models.test.mjs': 105 }[f] ?? null),
      exists: (f) => ['src/models.mjs', 'test/models.test.mjs'].includes(f),
    });
    assert.equal(real.modules[0].landed, true);
    assert.equal(real.current.path, 'src/store.mjs');
  });
  it('scaffold package.json carries a working test script', () => {
    const s = bigBuildScaffold(bigBuildPlan(PROMPT));
    assert.match(s.packageJson.content, /"test": "node --test"/);
    assert.deepEqual(JSON.parse(s.packageJson.content).scripts, { test: 'node --test' });
  });
  it('scaffold uses the exact package fields requested by prompt 06', () => {
    const s = bigBuildScaffold({ order: ['src/base64url.mjs', 'test/standards.test.mjs'] },
      'package.json must be valid JSON with exactly these fields in effect: name "standards-kit", version "1.0.0", private true, type "module", scripts {"test": "node --test test/standards.test.mjs"}.');
    assert.deepEqual(JSON.parse(s.packageJson.content), {
      name: 'standards-kit', version: '1.0.0', type: 'module', private: true,
      scripts: { test: 'node --test test/standards.test.mjs' },
    });
  });
});

describe('target parsing: per-module minimum is not the total', () => {
  it('case 11 shape reads 1000 total, not 120 each', () => {
    const r = detectBigBuild('Build an inventory system, thousands of lines total. Modules, each at least 120 lines of real code: src/a.mjs, src/b.mjs. Target over 1000 lines total across code and tests.');
    assert.equal(r.targetLines, 1000);
    assert.equal(detectBigBuild('Build a system, modules at least 120 lines each, thousands of lines').targetLines, null);
    assert.equal(detectBigBuild('build a system, 2000 lines').targetLines, 2000);
  });
});

describe('big-build start early, persist files across a failure, and resume from checkpoint', () => {
  it('writes the plan before the first model reply, persists the first landed file, and resumes the compact checkpoint without replaying the prompt', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-big-resume-flow-'));
    const realLog = console.log;
    console.log = () => {};
    try {
      const head = '# HookWatch build\n\nBuild a full system with CLI, HTTP server, storage, replay engine, tests and documentation, 1000+ lines total across code and tests.\n\nFiles: index.html, bin/hookwatch.js, hookwatch/RESEARCH.md, README.md\n\nCANARY_REQ_01: keep this marker.\n\n';
      const unit = '# Filler clause for the big-build early-plan and resume route test.\n';
      const need = 16_000 - head.length - 20;
      let fill = '';
      while (fill.length < need) fill += unit;
      fill = fill.slice(0, need);
      const mid = fill.indexOf('\n', Math.floor(need / 2));
      fill = (fill.slice(0, mid + 1) + '# RESUME-UNIQUE-MARKER\n' + fill.slice(mid + 1)).slice(0, need);
      const raw = head + fill + '\nEND-RESUME-TAIL\n';
      const ctx = await stageBigPrompt(raw, root);
      assert.ok(ctx && ctx.reference);
      const model = { id: 'fake', provider: 'fake', auth: 'none', free: true, label: 'fake' };

      let firstCall = 0;
      let sawEarlyPlan = null;
      let sawLandedAfterWrite = null;
      let promptsSeen = [];
      const firstMessages = [
        { role: 'system', content: 'sys' },
        { role: 'user', content: raw },
      ];
      const firstTurn = await turn(model, firstMessages, null, root, async () => {
        firstCall += 1;
        if (firstCall === 1) {
          // Plan exists on disk before the model produced anything.
          sawEarlyPlan = await readBuildState(root);
          ctx.ingested = true;
          const text = JSON.stringify(firstMessages);
          assert.match(text, /index\.html/);
          assert.match(text, /Write index\.html first|Durable file plan/);
          return {
            text: '', toolCalls: [{ name: 'write_file', args: { path: 'index.html', content: '<!doctype html>\n<html><body><main>HookWatch dashboard</main></body></html>\n' } }],
            assistantMessage: { role: 'assistant', content: '' },
            responseRoute: { provider: 'fake', id: 'fake' },
          };
        }
        // After the first write landed, its file set is durable before the next step.
        sawLandedAfterWrite = await readBuildState(root);
        throw new Error('provider route went away mid-task');
      }, { promptContext: ctx }, {
        maxSteps: 4, autoContinue: false, verify: { enabled: false }, metrics: {},
        toolRunner: (name, args) => runTool(name, args, { root, approve: async () => true, requireReads: false }),
      });
      assert.equal(firstTurn, null);
      assert.deepEqual(sawEarlyPlan?.plan, ['index.html', 'bin/hookwatch.js', 'hookwatch/RESEARCH.md', 'README.md']);
      assert.equal(sawEarlyPlan?.landed.length || 0, 0, 'plan is written early, before any model reply or file');
      assert.deepEqual(sawLandedAfterWrite?.landed.map((m) => m.path), ['index.html'], 'first real file persists immediately');
      assert.equal((await fs.readFile(path.join(root, 'index.html'), 'utf8')).includes('HookWatch dashboard'), true);
      const checkpoint = await readTaskCheckpoint(root);
      assert.ok(checkpoint?.changedFiles?.includes('index.html'), 'checkpoint carries the changed file');
      assert.ok(checkpoint?.modules?.some((m) => m.path === 'index.html'), 'checkpoint carries landed module lines');
      const firstWriteStep = checkpoint?.plan?.find((s) => /^Write\s+index\.html\b/i.test(String(s?.text || '')));
      assert.equal(firstWriteStep?.done, true, 'landing index.html marks its plan step done so resume points at the next file');
      assert.ok(checkpoint.plan.some((s) => !s.done && /^Write\s+bin\/hookwatch\.js\b/i.test(String(s?.text || ''))), 'next file stays open in the saved plan');

      // Resume: same prompt staged again is reused and already ingested.
      const ctx2 = await stageBigPrompt(raw, root);
      assert.equal(ctx2.reused, true, 'already staged prompt is not staged again');
      ctx2.ingested = true;
      promptsSeen = [];
      let secondCall = 0;
      let sawLandedPaths = [];
      const secondMessages = [
        { role: 'system', content: 'sys' },
        { role: 'user', content: raw },
      ];
      const secondTurn = await turn(model, secondMessages, null, root, async () => {
        secondCall += 1;
        if (secondCall === 1) {
          const text = JSON.stringify(secondMessages);
          assert.match(text, /Recovered task checkpoint|\[Build state\]/, 'resume carries the checkpoint/build-state note');
          assert.match(text, /index\.html/, 'resume names the landed file instead of starting from zero');
          assert.match(text, /Recorded plan: 1\/7 done/, 'resume plan counts the landed first file as done');
          assert.doesNotMatch(text, /Still open: Write index\.html|Next unfinished module: index\.html/, 'resume plan does not send the model back to the already-landed first file');
          assert.match(text, /Still open: Write bin\/hookwatch\.js/, 'resume plan points at the next unfinished file');
          const prompt = hordePrompt(secondMessages, 'P'.repeat(2_200), TEXT_SYSTEM_PROMPT, { bigPrompt: ctx2 });
          promptsSeen.push(prompt);
          assert.ok(prompt.length < 12_000, `resume prompt is compact (${prompt.length})`);
          assert.ok(prompt.includes(ctx2.path));
          assert.ok(!prompt.includes('[PINNED ORIGINAL REQUEST'), 'resume does not re-read the whole prompt');
          assert.ok(!prompt.includes('RESUME-UNIQUE-MARKER'), 'resume does not resend the prompt body');
          assert.match(prompt, /Files already on disk: index\.html|index\.html/);
          return {
            text: '', toolCalls: [{ name: 'write_file', args: { path: 'bin/hookwatch.js', content: 'export const hookwatchReady = true;\n' } }],
            assistantMessage: { role: 'assistant', content: '' },
            responseRoute: { provider: 'fake', id: 'fake' },
          };
        }
        const state = await readBuildState(root);
        sawLandedPaths = state?.landed?.map((m) => m.path) || [];
        throw new Error('stop after resume step');
      }, { promptContext: ctx2 }, {
        maxSteps: 4, autoContinue: false, verify: { enabled: false }, metrics: {},
        toolRunner: (name, args) => runTool(name, args, { root, approve: async () => true, requireReads: false }),
      });
      assert.equal(secondTurn, null);
      assert.deepEqual(sawLandedPaths.sort(), ['bin/hookwatch.js', 'index.html'], 'file set survives the route switch');
      assert.equal(await fs.readFile(path.join(root, 'index.html'), 'utf8'), '<!doctype html>\n<html><body><main>HookWatch dashboard</main></body></html>\n', 'resume did not restart or rewrite the landed file');
      assert.equal(await fs.readFile(path.join(root, 'bin/hookwatch.js'), 'utf8'), 'export const hookwatchReady = true;\n');
      assert.equal((await readBuildState(root))?.plan.length, 4, 'plan survives the route switch');
    } finally {
      console.log = realLog;
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});
