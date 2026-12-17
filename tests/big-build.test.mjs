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
} from '../lib/big-build.mjs';
import { classifyTaskRoute, modelTier, orderRoutes, isWeakRung } from '../lib/task-routing.mjs';
import {
  checkpointSnapshot, writeTaskCheckpoint, readTaskCheckpoint, recoveryInstruction,
} from '../lib/task-checkpoint.mjs';
import { taskSummaryLines } from '../lib/task-summary.mjs';
import { runTool } from '../lib/tools.mjs';
import { clearReads } from '../lib/edit-guard.mjs';
import { turn } from '../bin/termux-code.mjs';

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
    assert.match(note, /file plan/);
    assert.match(note, /module by module/);
    assert.match(note, /its own real tests before starting the next module/);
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

  it('a write carrying a stub marker is warned in the tool result', async () => {
    const ctx = { root, approve: async () => true, requireReads: true };
    const res = await runTool('write_file', { path: 'src/a.mjs', content: 'export function f() {\n  // TODO: implement\n}\n' }, ctx);
    assert.match(res, /Stub markers in src\/a\.mjs \(TODO\)/);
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
      { role: 'user', content: 'Build a full inventory manager app with CLI, storage, search, reports and tests, 1000+ lines across modules.' },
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
        qualityGates: true, maxSteps: 60, autoContinue: false,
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
    assert.ok(logs.some((l) => /\[big-build\] src\/store\.mjs · \d+ lines total · checkpoint saved/.test(l)), logs.filter((l) => l.includes('big-build')).join('\n'));
    assert.ok(metrics.routesUsed?.some((r) => r.provider === 'oneai' && r.steps >= chunks.length));
    for (const [file, lines] of files) {
      const onDisk = await fs.readFile(path.join(root, file), 'utf8');
      assert.equal(onDisk, lines.join('\n') + '\n', file);
    }
  });
});
