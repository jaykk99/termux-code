/**
 * Slice E (2026-12-17): more uncensored flagships, whole-app error
 * ladder, complex-task management. Live catalogue evidence: Horde
 * text feed 34 rows; GLM-Steam-320B (1 worker) and Qwen3.8-Flash-Next
 * (4 workers) passed the refusal probe with direct answers.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isUncensoredModel, isUncensoredLiveModel } from '../lib/uncensored.mjs';
import { HORDE_PREFERRED_ORDER, HORDE_MODEL_SETTINGS, selectHordeRungs, hordeParams } from '../lib/models.mjs';
import { pickHordeUncensoredModels } from '../lib/agent.mjs';
import { modelTier, isWeakRung } from '../lib/task-routing.mjs';
import { explainError, screenError, suggestToolFix, isToolErrorResult, redactErrorText } from '../lib/errors.mjs';
import { parseTodoBoard, planRecord, PLAN_STEPS_MAX } from '../lib/task-plan.mjs';
import { checkpointSnapshot, writeTaskCheckpoint, readTaskCheckpoint } from '../lib/task-checkpoint.mjs';
import { detectBigBuild, bigBuildReport } from '../lib/big-build.mjs';
import { autoContinueDecision, progressSignature } from '../lib/not-done.mjs';

describe('slice E uncensored flagships', () => {
  it('admits the two probed flagships, exact ids only', () => {
    assert.equal(isUncensoredModel({ provider: 'horde', id: 'GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3' }), true);
    assert.equal(isUncensoredModel({ provider: 'horde', id: 'Qwen/Qwen3.8-Flash-Next' }), true);
    assert.equal(isUncensoredModel({ provider: 'horde', id: 'GLM-Steam-320B-other' }), false);
    assert.equal(isUncensoredModel({ provider: 'horde', id: 'Qwen/Qwen3.8-Flash' }), false);
    assert.equal(isUncensoredModel({ provider: 'horde', id: 'koboldcpp/gemma-4-12B-it' }), false);
    // Qwen3-Coder-Next refused a real owner prompt on 2026-12-25.
    assert.equal(isUncensoredModel({ provider: 'horde', id: 'koboldcpp/Qwen3-Coder-Next' }), false);
  });

  it('does not admit or seat the removed Qwen3-Coder-Next', () => {
    const id = 'koboldcpp/Qwen3-Coder-Next';
    assert.equal(isUncensoredModel({ provider: 'horde', id }), false);
    assert.equal(isUncensoredModel({ provider: 'horde', id, label: 'Qwen3-Coder-Next (80B)' }), false);
    assert.equal(isUncensoredLiveModel({ provider: 'horde', id }), false);
    assert.equal(isUncensoredModel({ provider: 'horde', id: `horde/${id}` }), false);
    assert.ok(!HORDE_PREFERRED_ORDER.includes(id), 'removed from the routing seat');
    assert.equal(Object.hasOwn(HORDE_MODEL_SETTINGS, id), false, 'removed from model settings');
  });

  it('pins flagships first and weak 2-4B rungs not at all', () => {
    // Audit 444: Qwen/Qwen4-35B-A3B demoted out of the flagship
    // head (padlock partial FAIL); Uncensored sibling keeps its pin.
    // Audit 473: Vesper seated #3 (best present exact-pass 15.5s
    // live while top Qwen4 pins absent; GLM PASS 60.3s).
    assert.deepEqual(HORDE_PREFERRED_ORDER.slice(0, 5), [
      'koboldcpp/Qwen4-35B-A3B-OBLITERATED',
      'koboldcpp/Qwen4-35B-A3B-Uncensored',
      'koboldcpp/debug-Vesper-26B-A4B-Nocturne.i1-Q4_K_M_hb16',
      'Qwen/Qwen3.8-Flash-Next',
      'aphrodite/TheDrummer/Skyfall-31B-v4.2',
    ]);
    assert.ok(!HORDE_PREFERRED_ORDER.some((id) => /E[24]B/.test(id)), 'weak Gemmas unpinned');
    assert.equal(hordeParams('GLM-Steam-320B-A18B-v2'), 320);
    assert.equal(modelTier({ id: 'GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3', provider: 'horde' }), 3);
    assert.equal(modelTier({ id: 'Qwen/Qwen3.8-Flash-Next', provider: 'horde' }), 3);
    assert.equal(isWeakRung({ id: 'koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic', provider: 'horde' }), true);
  });

  it('cap selection never cuts a busy flagship for idle small rungs', () => {
    const small = Array.from({ length: 12 }, (_, i) => ({ id: `koboldcpp/small-${i}-8B-heretic`, params: 8 }));
    const flagship = { id: 'GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3', params: 320 };
    const kept = selectHordeRungs([...small, flagship], 12);
    assert.equal(kept.length, 12);
    assert.ok(kept.some((m) => m.id === flagship.id));
  });

  it('guest pick dedupes padded duplicates and leads flagship-first', () => {
    const rows = [
      { name: ' koboldcpp/gemma-4-31B-it-heretic', count: 4, eta: 0 },
      { name: 'koboldcpp/gemma-4-31B-it-heretic', count: 8, eta: 0 },
      { name: 'koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic', count: 1, eta: 0 },
      { name: 'Qwen/Qwen3.8-Flash-Next', count: 4, eta: 10 },
      { name: 'GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3', count: 1, eta: 20 },
    ];
    // Qwen3.8-Flash-Next demoted to depth audit456 (empty generation
    // exact-tool FAIL live) and gemma-4-31B-it-heretic demoted
    // audit465 (exact reply missing closing brace): both seat below
    // non-demoted rungs, still in.
    assert.deepEqual(pickHordeUncensoredModels(rows), [
      'GLM-Steam-320B-A18B-v2-3.14bpw-h6-sc-exl3',
      'koboldcpp/Gemma-4-E4B-it-Ultra-Uncensored-Heretic',
      'Qwen/Qwen3.8-Flash-Next',
      'koboldcpp/gemma-4-31B-it-heretic',
    ]);
  });
});

describe('slice E error ladder', () => {
  it('nested fetch cause, undici, HTTP, JSON, module, cert all plain + Next', () => {
    const fetchErr = new TypeError('fetch failed');
    fetchErr.cause = Object.assign(new Error('getaddrinfo ENOTFOUND x'), { code: 'ENOTFOUND' });
    assert.match(explainError(fetchErr, { url: 'https://x.invalid' }), /Host not found.*Next:/);
    assert.match(explainError({ code: 'UND_ERR_CONNECT_TIMEOUT', message: 'x' }, { target: 'api' }), /Timed out.*Next:/);
    assert.match(explainError(Object.assign(new Error('nope'), { status: 429 }), { target: 'route' }), /HTTP 429.*rate limited/i);
    assert.match(explainError(Object.assign(new Error('nope'), { status: 401 }), { target: 'route' }), /key\/login.*rejected.*\/model/);
    const jsonErr = new SyntaxError('Unexpected token } in JSON at position 4');
    assert.match(explainError(jsonErr, { path: 'cfg.json' }), /not valid JSON: cfg\.json.*Next:/);
    assert.match(explainError(new Error("Cannot find module 'left-pad'")), /not installed.*npm install/);
    assert.match(explainError(new Error('self signed certificate in chain'), { url: 'https://x' }), /certificate check.*Next:/);
    assert.match(screenError(new Error('fetch failed'), { target: 'server' }), /Could not reach server.*Next:/);
  });

  it('redacts secrets and stacks from quoted error text', () => {
    const line = explainError(new Error('GET https://x/?api_key=sk-1234567890abcdef failed\n    at foo (x.js:1)'));
    assert.doesNotMatch(line, /sk-1234|at foo|api_key/);
    assert.match(line, /The request failed/);
    assert.doesNotMatch(redactErrorText('Bearer abcdefghij'), /abcdefghij/);
  });

  it('repair ladder names a next move for each dead-end class', () => {
    const cases = [
      [{ name: 'edit_file', result: 'old_string matches 3 places' }, /unique/],
      [{ name: 'write_file', result: 'Permission denied (EACCES)' }, /\$HOME/],
      [{ name: 'write_file', result: 'Disk full (ENOSPC)' }, /freeing space/],
      [{ name: 'bash', result: 'Syntax check failed: x' }, /exact line/],
      [{ name: 'web_search', result: 'Search unavailable for "x"' }, /fetch_url/],
      [{ name: 'bash', result: 'exit 127\nsh: rg: not found' }, /command -v/],
      [{ name: 'phone_control', result: 'phone_control failed: termux-api not found' }, /Termux:API/],
      [{ name: 'mcp', result: 'MCP call failed: down' }, /\/mcp test/],
    ];
    for (const [failure, re] of cases) assert.match(suggestToolFix(failure), re, JSON.stringify(failure));
  });

  it('phone/mcp/search failures count as tool errors, not success', () => {
    assert.equal(isToolErrorResult('phone_control tap failed via adb: device offline'), true);
    assert.equal(isToolErrorResult('MCP call failed: server down'), true);
    // Search-unavailable is deliberately NOT a tool error: it is a
    // recorded gap the task continues past, no error streak.
    assert.equal(isToolErrorResult('Search unavailable for "x": every route blocked'), false);
    assert.equal(isToolErrorResult('wrote src/a.mjs (40 lines)'), false);
  });
});

describe('slice E complex task management', () => {
  it('plan and checkpoint carry a 30-module build without truncation', async () => {
    assert.equal(PLAN_STEPS_MAX, 100);
    const board = ['30/30 done', ...Array.from({ length: 30 }, (_, i) => `[ ] ${i + 1}. module ${i + 1}: src/m${i + 1}.mjs + test`)].join('\n');
    const plan = parseTodoBoard(board);
    assert.equal(plan.length, 30);
    assert.equal(planRecord(plan).length, 30);
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-slice-e-'));
    const modules = Array.from({ length: 30 }, (_, i) => ({ path: `src/m${i + 1}.mjs`, lines: 120 }));
    const record = checkpointSnapshot(
      { changed: true },
      { prompt: 'build the 30 module system', plan, modules, changedFiles: modules.map((m) => m.path) },
    );
    const written = await writeTaskCheckpoint(root, record);
    assert.ok(written, 'checkpoint written, not dropped');
    const back = await readTaskCheckpoint(root);
    assert.equal(back.plan.length, 30);
    assert.equal(back.modules.length, 30);
    assert.match(bigBuildReport(Object.fromEntries(modules.map((m) => [m.path, m]))), /3600 total across 30 files/);
  });

  it('oversize checkpoint shrinks instead of vanishing', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-slice-e-big-'));
    const plan = Array.from({ length: 40 }, (_, i) => ({ text: `module ${i} ${'x'.repeat(150)}`, done: i < 5 }));
    const modules = Array.from({ length: 40 }, (_, i) => ({ path: `src/${'deep/'.repeat(20)}m${i}.mjs`, lines: 100 }));
    const record = checkpointSnapshot({ changed: true }, {
      prompt: 'big '.repeat(60), plan, modules,
      changedFiles: modules.map((m) => m.path),
      unverified: { check: 'npm test', reason: 'stopped', nextStep: 'rerun' },
    });
    const written = await writeTaskCheckpoint(root, record);
    assert.ok(written);
    const back = await readTaskCheckpoint(root);
    assert.ok(back, 'shrunk checkpoint still readable');
    assert.equal(back.unverified.check, 'npm test');
  });

  it('scripted multi-module task: progress extends past soft cap, stall stops', () => {
    const metricsAt = (doneModules, toolResults = 0) => ({
      stopReason: 'todos_open',
      remainingDeliverables: doneModules >= 30 ? [] : [`module ${doneModules + 1}`],
      summaryPlan: Array.from({ length: 30 }, (_, i) => ({ text: `module ${i + 1}`, done: i < doneModules })),
      summaryFiles: Array.from({ length: doneModules }, (_, i) => ({ path: `src/m${i + 1}.mjs`, lines: 120 })),
      summaryChecks: [{ command: 'npm test', status: 'passed' }],
      toolResults,
    });
    // Failing-tool loops are not progress.
    assert.equal(progressSignature(metricsAt(3, 0)), progressSignature(metricsAt(3, 99)));
    // Past the soft cap (60) with real progress: keep going.
    const progressing = autoContinueDecision(metricsAt(12), {
      continuations: 61, lastSignature: progressSignature(metricsAt(9)),
    });
    assert.equal(progressing.action, 'continue');
    assert.equal(progressing.target, 'module 13');
    // Hard ceiling (120) still ends a runaway.
    assert.equal(autoContinueDecision(metricsAt(12), {
      continuations: 120, lastSignature: progressSignature(metricsAt(9)),
    }).action, 'stop');
    // All modules done + verified shape: nothing to continue.
    const done = metricsAt(30);
    done.stopReason = 'verified_answer';
    done.verification = 'passed';
    assert.equal(autoContinueDecision(done, { continuations: 9 }).action, 'stop');
  });

  it('detects refactor/multi-file big builds', () => {
    assert.equal(detectBigBuild('refactor the app into 8 modules with tests').needed, true);
    assert.equal(detectBigBuild('rewrite it across 12 files').needed, true);
    assert.equal(detectBigBuild('fix the typo in 2 files').needed, false);
  });
});
