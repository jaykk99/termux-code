/**
 * Long task lists finish in one run: 46 or 60 steps are never truncated,
 * spent time slices become fresh slices while progress is made, stuck runs
 * stop on the no-progress rule, and hard slice/wall ceilings end runaways.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { turn } from '../bin/termux-code.mjs';
import { runTool } from '../lib/tools.mjs';
import {
  autoContinueDecision, autoContinueLimits, MAX_AUTO_CONTINUATIONS, MAX_AUTO_CONTINUATIONS_HARD,
} from '../lib/not-done.mjs';
import {
  parseTodoBoard, planRecord, countTodoBoardSteps, PLAN_STEPS_MAX,
} from '../lib/task-plan.mjs';
import { validateTodos, todosToPlan, TODO_LIMIT } from '../lib/todo.mjs';
import {
  checkpointSnapshot, writeTaskCheckpoint, readTaskCheckpoint, recoveryInstruction,
} from '../lib/task-checkpoint.mjs';
import { taskReportText } from '../lib/task-report.mjs';

const model = { id: 'x', provider: 'kilo', auth: 'none', label: 'x uncensored' };
const plain = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
const call = (name, args) => ({ text: '', toolCalls: [{ name, args }], assistantMessage: { role: 'assistant', content: '' } });
async function captureLog(fn) {
  const lines = [];
  const real = console.log;
  console.log = (...a) => lines.push(a.join(' '));
  try { return { out: await fn(), lines }; } finally { console.log = real; }
}
const todoItems = (count, doneCount) => Array.from({ length: count }, (_, i) => ({
  content: `Work item ${i + 1}`,
  status: i < doneCount ? 'completed' : 'pending',
}));

describe('long-run auto-continue', () => {
  it('a 46-step plan with 46 unfinished items auto-continues until all 46 are done with no user message', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-long-46-'));
    let clock = 0;
    let planned = false;
    let stepDone = 0;
    let wroteSummary = false;
    const metrics = {};
    const agent = {
      now: () => clock,
      deadlineMs: 1000,
      buildBudgetMs: 0,
      qualityGates: true,
      maxSteps: 8,
      verify: { enabled: true, command: 'node --test' },
      verifyRunner: async () => 'exit 0\n# pass 1\n# fail 0',
      metrics,
      checkpoint: async () => {},
      toolRunner: async (name, args, ctx) => {
        const result = await runTool(name, args, { ...ctx, approve: async () => true });
        if (name === 'todo_write') {
          const completed = (args?.items || []).filter((item) => item?.status === 'completed').length;
          if (completed < 46) clock += 2000;
        }
        return result;
      },
    };
    let calls = 0;
    const complete = async () => {
      calls += 1;
      if (!planned) { planned = true; stepDone = 0; return call('todo_write', { items: todoItems(46, 0) }); }
      if (stepDone < 46) { stepDone += 1; return { text: '', toolCalls: [
        { name: 'write_file', args: { path: `step-${stepDone}.txt`, content: `step ${stepDone} done\n` } },
        { name: 'todo_write', args: { items: todoItems(46, stepDone) } },
      ], assistantMessage: { role: 'assistant', content: '' } }; }
      if (!wroteSummary) {
        wroteSummary = true;
        return call('write_file', { path: 'summary.txt', content: '46 steps done\n' });
      }
      return plain('All 46 steps are done and checked.');
    };
    try {
      const messages = [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'Fix the documentation in 46 small steps, one for each item in the list.' },
      ];
      const { out, lines } = await captureLog(() => turn(model, messages, null, root, complete, {}, agent));
      assert.ok(out, lines.slice(-80).join('\n'));
      assert.equal(metrics.autoContinuations, 46, `continuations=${metrics.autoContinuations}`);
      assert.equal(metrics.summaryPlan.length, 46, 'all 46 plan steps kept');
      assert.ok(metrics.summaryPlan.every((step) => step.done), 'every one of the 46 steps is done');
      assert.ok(calls >= 49, `expected the scripted model to run every step (${calls} calls)`);
      assert.ok(messages.some((m) => String(m.content || '').includes('Fix the documentation in 46 small steps, one for each item in the list.')),
        'original prompt survives in the thread or its compacted summary');
      assert.ok(messages.filter((m) => m.role === 'user' && /^Continue — \[Auto-continue\]/.test(String(m.content))).length >= 1,
        'internal continuation messages were sent, not owner continue prompts');
      assert.ok(!messages.some((m) => m.role === 'user' && /^(?:please\s+)?continue[.!?]*$/i.test(String(m.content).trim())));
      assert.ok(lines.some((l) => /\[auto-continue\].*auto-continue 46\/60/.test(l)), lines.slice(-80).join('\n'));
      assert.ok(!lines.some((l) => /Stopping after 1 continuation/.test(l)), 'the old one-continuation stop is gone');
      const report = await readFile(path.join(root, '.termux-code/last-report.md'), 'utf8');
      assert.match(report, /Plan: 46\/46 done/);
      assert.match(report, /Run limits: at most 121 time slices and 2h00m \(7200000 ms\) total wall time; auto-continue cap 60, hard ceiling 120; used 47 slice\(s\)/);
      assert.match(report, /## Not done yet\n\n- None\. Everything asked for is done and verified\./);
      assert.ok(!/type ["']?continue/i.test(report), 'the run never asks the owner to type continue');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('a slow provider crosses a time-slice boundary and keeps going in a fresh slice', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-long-slow-'));
    let clock = 0;
    let calls = 0;
    const agent = {
      now: () => clock,
      deadlineMs: 1000,
      buildBudgetMs: 0,
      qualityGates: true,
      maxSteps: 8,
      verify: { enabled: true, command: 'node --test' },
      verifyRunner: async () => 'exit 0\n# pass 1\n# fail 0',
      metrics: {},
      checkpoint: async () => {},
      toolRunner: async (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
    };
    const complete = async () => {
      calls += 1;
      if (calls === 1) return call('write_file', { path: 'a.mjs', content: 'export const a = 1;\n' });
      if (calls === 2) { clock += 1500; return plain('A slow reply crossed the slice deadline.'); }
      if (calls === 3) return call('write_file', { path: 'b.mjs', content: 'export const b = 2;\n' });
      return plain('Both modules are written and checked.');
    };
    try {
      const { out, lines } = await captureLog(() => turn(
        model,
        [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Create a.mjs and b.mjs as ES modules.' }],
        null, root, complete, {}, agent,
      ));
      assert.ok(out, lines.join('\n'));
      assert.ok(calls >= 4, `slow provider crossed the boundary and continued (${calls} calls)`);
      assert.ok(agent.metrics.autoContinuations >= 1, `autoContinuations=${agent.metrics.autoContinuations}`);
      assert.equal(agent.metrics.stopReason, 'verified_answer', lines.join('\n'));
      assert.equal(agent.deadlineMs, 2500, 'fresh slice has the same 1000ms length from the boundary clock');
      assert.ok(lines.some((l) => /\[budget\].*time slice ended/.test(l)), lines.join('\n'));
      assert.ok(lines.some((l) => /\[auto-continue\].*auto-continue 1\/60/.test(l)), lines.join('\n'));
      assert.match(await readFile(path.join(root, 'a.mjs'), 'utf8'), /export const a/);
      assert.match(await readFile(path.join(root, 'b.mjs'), 'utf8'), /export const b/);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('a stuck run escalates route and strategy and keeps going to the hard ceiling', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-long-stuck-'));
    await writeFile(path.join(root, 'a.txt'), 'same content\n');
    let clock = 0;
    let calls = 0;
    let escalations = 0;
    const agent = {
      now: () => clock,
      deadlineMs: 1_000_000,
      buildBudgetMs: 0,
      maxAutoContinuations: 3,
      maxAutoContinuationsHard: 3,
      qualityGates: true,
      maxSteps: 8,
      verify: { enabled: false },
      metrics: {},
      checkpoint: async () => {},
      escalateRoute: () => { escalations += 1; },
      toolRunner: async (name, args, ctx) => {
        const result = await runTool(name, args, { ...ctx, approve: async () => true });
        if (name === 'bash') clock += 2000;
        return result;
      },
    };
    try {
      const { out, lines } = await captureLog(() => turn(
        model,
        [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Create a.txt and b.txt.' }],
        null, root,
        async () => { calls += 1; return call('read_file', { path: 'a.txt' }); },
        {}, agent,
      ));
      assert.match(out, /^I am stuck: two steps added no new file content/, lines.join('\n'));
      assert.equal(agent.metrics.stopReason, 'stuck_no_new_content');
      assert.ok(calls >= 2 && calls <= 10, `stuck guard stops early (${calls} model calls)`);
      assert.ok(lines.some((l) => /Routes tried:/.test(l)), lines.join('\n'));
      assert.ok(lines.some((l) => /Files written:/.test(l)), lines.join('\n'));
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('hard ceiling on total slices ends a progressing runaway run and names the limit in the report', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-long-slices-'));
    let clock = 0;
    let planned = false;
    let stepDone = 0;
    let calls = 0;
    const agent = {
      now: () => clock,
      deadlineMs: 1000,
      buildBudgetMs: 0,
      maxAutoContinuationSlices: 3,
      qualityGates: true,
      maxSteps: 8,
      verify: { enabled: false },
      metrics: {},
      checkpoint: async () => {},
      toolRunner: async (name, args, ctx) => {
        const result = await runTool(name, args, { ...ctx, approve: async () => true });
        if (name === 'todo_write') {
          const completed = (args?.items || []).filter((item) => item?.status === 'completed').length;
          if (completed < 10) clock += 2000;
        }
        return result;
      },
    };
    const complete = async () => {
      calls += 1;
      if (!planned) { planned = true; stepDone = 0; return call('todo_write', { items: todoItems(10, 0) }); }
      if (stepDone < 10) { stepDone += 1; return call('todo_write', { items: todoItems(10, stepDone) }); }
      return plain('Still working.');
    };
    try {
      const { out, lines } = await captureLog(() => turn(
        model,
        [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Create 10 text files and work through the list.' }],
        null, root, complete, {}, agent,
      ));
      assert.match(out, /^Not finished:/, lines.join('\n'));
      assert.equal(calls, 3, 'initial slice plus two continuations, then the ceiling stops it');
      assert.equal(agent.metrics.autoContinuations, 2);
      assert.ok(lines.some((l) => /Still left: .+\. I saved the work; type \/resume to pick it up\./.test(l)), lines.join('\n'));
      const report = await readFile(path.join(root, '.termux-code/last-report.md'), 'utf8');
      assert.match(report, /Run limits: at most 3 time slices and 2h00m \(7200000 ms\) total wall time/);
      assert.match(report, /stopped: hard ceiling on total time slices reached \(3 slices\)/);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('hard ceiling on total wall time ends a progressing runaway run and names the limit in the report', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-long-wall-'));
    let clock = 0;
    let calls = 0;
    const agent = {
      now: () => clock,
      deadlineMs: 1000,
      buildBudgetMs: 0,
      maxTotalRunMs: 2500,
      qualityGates: true,
      maxSteps: 2,
      verify: { enabled: false },
      metrics: {},
      checkpoint: async () => {},
      toolRunner: async (name, args, ctx) => {
        const result = await runTool(name, args, { ...ctx, approve: async () => true });
        if (name === 'write_file') clock += 2000;
        return result;
      },
    };
    const complete = async () => {
      calls += 1;
      if (calls === 1) return call('write_file', { path: 'a.mjs', content: 'export const a = 1;\n' });
      if (calls === 2) return call('write_file', { path: 'b.mjs', content: 'export const b = 2;\n' });
      return plain('More work still coming.');
    };
    try {
      const { out, lines } = await captureLog(() => turn(
        model,
        [{ role: 'system', content: 'sys' }, { role: 'user', content: 'Create a.mjs and b.mjs and more files.' }],
        null, root, complete, {}, agent,
      ));
      assert.match(out, /^Not finished:/, lines.join('\n'));
      assert.equal(calls, 2, `one fresh slice then the total wall ceiling stops it\n${lines.join('\n')}`);
      assert.equal(agent.metrics.autoContinuations, 1);
      assert.equal(agent.deadlineMs, 2500, 'fresh slice is capped by the remaining total wall time');
      assert.ok(lines.some((l) => /Still left: .+\. I saved the work; type \/resume to pick it up\./.test(l)), lines.join('\n'));
      assert.match(await readFile(path.join(root, 'b.mjs'), 'utf8'), /export const b/);
      const report = await readFile(path.join(root, '.termux-code/last-report.md'), 'utf8');
      assert.match(report, /Run limits: at most 121 time slices and 2s \(2500 ms\) total wall time/);
      assert.match(report, /stopped: hard ceiling on total wall time reached \(2s = 2500 ms\)/);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('a 60-step plan keeps every step in the board, checkpoint and resume; over-cap plans are named in the report', async () => {
    assert.equal(PLAN_STEPS_MAX, 100);
    assert.equal(TODO_LIMIT, PLAN_STEPS_MAX);
    const plan = Array.from({ length: 60 }, (_, i) => ({
      text: `step ${i + 1}: deliver item ${i + 1}`, done: false,
    }));
    const board = `0/60 done\n${plan.map((s, i) => `[ ] ${i + 1}. ${s.text}`).join('\n')}`;
    assert.equal(countTodoBoardSteps(board), 60);
    const parsed = parseTodoBoard(board);
    assert.equal(parsed.length, 60);
    assert.equal(planRecord(parsed).length, 60);
    assert.equal(planRecord(parsed)[59].text, 'step 60: deliver item 60');
    const parsedItems = validateTodos(plan.map((s) => ({ content: s.text, status: 'pending' })));
    assert.equal(parsedItems.ok, true);
    assert.equal(parsedItems.items.length, 60);
    assert.equal(todosToPlan(parsedItems.items).length, 60);
    assert.equal(validateTodos(Array.from({ length: 101 }, (_, i) => `step ${i + 1}`)).ok, false);

    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-long-plan-'));
    try {
      const written = await writeTaskCheckpoint(root, checkpointSnapshot(
        { coding: true, changed: true },
        { prompt: 'Work through all 60 steps in order.', sessionId: 'plan60', plan },
      ));
      assert.ok(written);
      const back = await readTaskCheckpoint(root, 'plan60');
      assert.equal(back.plan.length, 60);
      assert.equal(back.plan[59].text, 'step 60: deliver item 60');
      const note = recoveryInstruction(back);
      assert.match(note, /Recorded plan: 0\/60 done/);
      for (const step of plan) assert.ok(note.includes(step.text), `resume note keeps ${step.text}`);

      const logs = [];
      const realLog = console.log;
      console.log = (...a) => logs.push(a.join(' '));
      const messages = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'continue' }];
      const metrics = {};
      try {
        await turn(
          model, messages, null, root,
          async () => plain('Resumed the 60-step plan.'),
          {},
          {
            sessionId: 'plan60', metrics, autoContinue: false, verify: { enabled: false },
            checkpoint: async () => {}, toolRunner: async () => 'Inspected.',
          },
        );
      } finally { console.log = realLog; }
      assert.equal(metrics.summaryPlan.length, 60, 'resume restores all 60 steps');
      assert.ok(metrics.summaryPlan.every((s, i) => s.text === plan[i].text));
      const joined = logs.join('\n');
      assert.match(joined, /resuming plan/);
      assert.ok(joined.includes('step 60: deliver item 60'), 'resume board shows step 60');
      assert.ok(messages.some((m) => m.role === 'user' && String(m.content).includes('step 60: deliver item 60')),
        'resume instruction names step 60');

      const longBoard = `0/120 done\n${Array.from({ length: 120 }, (_, i) => `[ ] ${i + 1}. over cap step ${i + 1}`).join('\n')}`;
      assert.equal(countTodoBoardSteps(longBoard), 120);
      assert.equal(parseTodoBoard(longBoard).length, 100);
      const report = taskReportText({
        stopReason: 'todos_open',
        reportPrompt: 'do 120 steps',
        summaryPlan: planRecord(parseTodoBoard(longBoard)),
        planTruncated: { kept: 100, total: 120 },
      });
      assert.match(report, /Plan truncated: showing 100 of 120 steps; 20 step\(s\) over the shared plan cap were not recorded/);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('env limits are settable and real failed checks stay genuine blockers', () => {
    const saved = {
      max: process.env.TERMUX_CODE_MAX_CONTINUATIONS,
      hard: process.env.TERMUX_CODE_MAX_CONTINUATIONS_HARD,
    };
    try {
      delete process.env.TERMUX_CODE_MAX_CONTINUATIONS;
      delete process.env.TERMUX_CODE_MAX_CONTINUATIONS_HARD;
      assert.deepEqual(autoContinueLimits({ env: process.env }), {
        cap: MAX_AUTO_CONTINUATIONS, hardCap: MAX_AUTO_CONTINUATIONS_HARD,
      });
      assert.equal(MAX_AUTO_CONTINUATIONS, 60);
      assert.equal(MAX_AUTO_CONTINUATIONS_HARD, 120);
      process.env.TERMUX_CODE_MAX_CONTINUATIONS = '7';
      assert.deepEqual(autoContinueLimits({ env: process.env }), { cap: 7, hardCap: 7 });
      process.env.TERMUX_CODE_MAX_CONTINUATIONS_HARD = '11';
      assert.deepEqual(autoContinueLimits({ env: process.env }), { cap: 7, hardCap: 11 });
    } finally {
      if (saved.max === undefined) delete process.env.TERMUX_CODE_MAX_CONTINUATIONS;
      else process.env.TERMUX_CODE_MAX_CONTINUATIONS = saved.max;
      if (saved.hard === undefined) delete process.env.TERMUX_CODE_MAX_CONTINUATIONS_HARD;
      else process.env.TERMUX_CODE_MAX_CONTINUATIONS_HARD = saved.hard;
    }
    const failed = autoContinueDecision({
      stopReason: 'verification_failed',
      verification: 'failed',
      summaryChecks: [{ command: 'node --test', status: 'failed' }],
      summaryFiles: [{ path: 'a.mjs', action: 'wrote', lines: 4 }],
    }, {});
    assert.equal(failed.action, 'continue');
    assert.equal(failed.escalate, true);
    const missingProvider = autoContinueDecision({ stopReason: 'provider_error', summaryFiles: [] }, {});
    assert.equal(missingProvider.action, 'continue');
    assert.equal(missingProvider.escalate, true);
  });
});
