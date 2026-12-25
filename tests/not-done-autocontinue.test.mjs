/**
 * Done / Not done yet / Next + auto-continue (J 2026-12-17):
 * "it doesn't say what it hasn't done. and needs to continue on."
 * Scripted task finishes 2 of 4 deliverables, auto-continues in the
 * same session without "continue" being typed, completes the rest,
 * final report Done=all Not done=none. Blocked case lists the exact
 * blocker and does not continue.
 */
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { turn } from '../bin/termux-code.mjs';
import { runTool } from '../lib/tools.mjs';
import { buildDoneNotDone, autoContinueDecision, autoContinueMessage, buildSelfReview, doneNotDoneLines } from '../lib/not-done.mjs';
import { taskReportText } from '../lib/task-report.mjs';

const fakeModel = { id: 'x', provider: 'kilo', auth: 'none', label: 'x uncensored' };
const plain = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
const call = (name, args) => ({ text: '', toolCalls: [{ name, args }], assistantMessage: { role: 'assistant', content: '' } });
async function captureLog(fn) {
  const lines = [];
  const real = console.log;
  console.log = (...a) => lines.push(a.join(' '));
  try { return { out: await fn(), lines }; } finally { console.log = real; }
}

describe('done / not done yet / next', () => {
  it('not done lists every remaining item with reason; empty only when verified', () => {
    const partial = buildDoneNotDone({
      stopReason: 'todos_open',
      summaryPlan: [
        { text: 'Create a.txt', done: true },
        { text: 'Create c.txt', done: false },
      ],
      summaryFiles: [{ path: 'a.txt', action: 'created', lines: 1 }],
      summaryChecks: [{ command: 'node --test', status: 'failed' }],
      remainingDeliverables: ['Create c.txt', 'Create d.txt'],
    });
    assert.ok(partial.done.some((d) => d.includes('a.txt')));
    assert.deepEqual(partial.notDone.map((e) => e.item),
      ['Create c.txt', 'Create d.txt', 'check: node --test']);
    assert.match(partial.next, /continue with: Create c\.txt/);

    const verified = buildDoneNotDone({
      stopReason: 'verified_answer', verification: 'passed',
      summaryFiles: [{ path: 'a.txt', action: 'created', lines: 1 }],
      summaryChecks: [{ command: 'node --test', status: 'passed' }],
    });
    assert.equal(verified.notDone.length, 0);
    assert.match(verified.next, /complete and verified/);

    // Unverified stop with nothing recorded still names a gap.
    const vague = buildDoneNotDone({ stopReason: 'step_budget' });
    assert.equal(vague.notDone.length, 1);
  });

  it('report always carries the three explicit sections', () => {
    const text = taskReportText({
      stopReason: 'todos_open', reportPrompt: 'create a.txt and c.txt',
      summaryFiles: [{ path: 'a.txt', action: 'created', lines: 1 }],
      remainingDeliverables: ['Create c.txt'],
      reportSteps: [{ tool: 'write_file', target: 'a.txt', ok: true, result: 'ok' }],
    });
    assert.match(text, /## Done\n\n- created a\.txt/);
    assert.match(text, /## Not done yet\n\n- Create c\.txt — /);
    assert.match(text, /## Next\n\ncontinue with: Create c\.txt/);
    // audit448: verified_answer alone is partial; paired with a
    // recorded passed check it concludes verified.
    assert.ok(!doneNotDoneLines({ stopReason: 'verified_answer', verification: 'passed' })
      .some((l) => l.includes('None. Everything asked for is done and verified.')));
    assert.ok(doneNotDoneLines({
      stopReason: 'verified_answer', verification: 'passed',
      summaryChecks: [{ command: 'node --test', status: 'passed' }],
    }).some((l) => l.includes('None. Everything asked for is done and verified.')));
  });

  it('provider failure is recoverable: switch route and continue in the same run', () => {
    const metrics = {
      stopReason: 'provider_error',
      remainingDeliverables: ['Create c.txt'],
      summaryFiles: [{ path: 'a.txt', action: 'created', lines: 1 }],
    };
    const decision = autoContinueDecision(metrics, {});
    assert.equal(decision.action, 'continue');
    assert.equal(decision.escalate, true);
    assert.match(decision.reason, /provider route failed/);
    const { notDone, next } = buildDoneNotDone(metrics);
    assert.equal(notDone[0].item, 'Create c.txt');
    assert.match(next, /^continue with: /);
    const cancelled = autoContinueDecision({ ...metrics, stopReason: 'cancelled' }, {});
    assert.equal(cancelled.action, 'stop');
    assert.match(cancelled.reason, /genuine blocker: you stopped/);
  });

  it('stall before the old 45s point is not a blocker: self-review keeps the run going', () => {
    const metrics = {
      stopReason: 'provider_error',
      remainingDeliverables: ['Create c.txt'],
      summaryFiles: [{ path: 'a.txt', action: 'created', lines: 1 }],
      lastStall: { route: 'horde/aphrodite/TheDrummer/Skyfall-31B-v4.2', waitMs: 45_100 },
    };
    const decision = autoContinueDecision(metrics, {});
    assert.equal(decision.action, 'continue');
    const { notDone, next, blocker } = buildDoneNotDone(metrics);
    assert.equal(blocker, null);
    assert.ok(notDone.some((e) => /continue the stalled step/.test(e.item) && /Skyfall-31B/.test(e.item)));
    assert.match(next, /^continue with: /);
    assert.doesNotMatch(next, /blocked:/);
    // A provider failure without stall evidence now switches route and continues.
    assert.equal(autoContinueDecision({ stopReason: 'provider_error', lastStall: null }, {}).action, 'continue');
  });

  it('cap + progress: no progress escalates route/strategy and keeps going to the hard ceiling', () => {
    const metrics = { stopReason: 'todos_open', remainingDeliverables: ['Create c.txt'], toolResults: 3 };
    const first = autoContinueDecision(metrics, { continuations: 0 });
    assert.equal(first.action, 'continue');
    assert.equal(first.target, 'Create c.txt');
    const escalate = autoContinueDecision(metrics, {
      continuations: 1, lastSignature: first.signature, escalated: false,
    });
    assert.equal(escalate.action, 'continue');
    assert.equal(escalate.escalate, true);
    const again = autoContinueDecision(metrics, {
      continuations: 2, lastSignature: first.signature, escalated: true,
    });
    assert.equal(again.action, 'continue');
    assert.equal(again.escalate, true);
    assert.match(again.reason, /keeps continuing|escalating/);
    const capContinue = autoContinueDecision(metrics, { continuations: 60 });
    assert.equal(capContinue.action, 'continue');
    const hardStop = autoContinueDecision(metrics, { continuations: 120, lastSignature: first.signature });
    assert.equal(hardStop.action, 'stop');
    assert.match(hardStop.reason, /hard cap reached \(120\)/);
    assert.deepEqual(hardStop.remaining, ['Create c.txt']);
  });
});

describe('per-model settings and health', () => {
  it('every default model gets its own context, timeout, retries, tool repair and health', async () => {
    const { modelSettingsFor, hordeModelHealth, hordeWorkerBad, noteHordeWorkerFailure, clearHordeWorkerMemory } = await import('../lib/models.mjs');
    clearHordeWorkerMemory();
    const smallId = 'koboldcpp/gemma-4-E4B-it-ultra-uncensored-heretic.i1-IQ4_XS';
    const bigId = 'Qwen/Qwen4-35B-A3B';
    const small = modelSettingsFor({ provider: 'horde', id: smallId });
    const big = modelSettingsFor({ provider: 'horde', id: bigId });
    const free = modelSettingsFor({ provider: 'freeai', id: 'free-ai' });
    assert.equal(small.contextTokens, 2048);
    assert.equal(small.maxTokens, 512);
    assert.equal(small.retries, 2);
    assert.equal(small.toolRepair, 3);
    assert.equal(big.contextTokens, 4096);
    assert.equal(big.timeoutMs, 300_000);
    assert.equal(free.contextTokens, 32_000);
    assert.equal(small.health.status, 'ok');
    assert.notEqual(small, big, 'each model has its own settings object');
    noteHordeWorkerFailure(bigId, 'empty generation');
    assert.equal(hordeModelHealth(bigId).status, 'degraded');
    assert.equal(hordeWorkerBad(bigId), false);
    noteHordeWorkerFailure(bigId, 'empty generation');
    assert.equal(hordeModelHealth(bigId).status, 'bad');
    assert.equal(hordeWorkerBad(bigId), true);
    clearHordeWorkerMemory();
  });
});

describe('self-review loop', () => {
  it('task half done: names done and missing parts and continues in the same run', () => {
    const metrics = {
      stopReason: 'todos_open',
      summaryPlan: [
        { text: 'write the handler', done: true },
        { text: 'wire the route', done: true },
        { text: 'update the README', done: true },
        { text: 'the tests', done: false },
        { text: 'the curl smoke', done: false },
      ],
    };
    const review = buildSelfReview(metrics, { originalPrompt: 'add the endpoint with tests and a curl smoke' });
    assert.equal(review.line, 'Checked: 3 of 5 done, still missing the tests and the curl smoke');
    assert.deepEqual(review.missing, ['the tests', 'the curl smoke']);
    const decision = autoContinueDecision(metrics, {});
    assert.equal(decision.action, 'continue');
    assert.equal(decision.target, 'the tests');
    const message = autoContinueMessage(decision, 'add the endpoint with tests and a curl smoke');
    assert.match(message, /1\. Re-read the original task: add the endpoint/);
    assert.match(message, /2\. Done: /);
    assert.match(message, /3\. Still missing or unverified: the tests; the curl smoke/);
    assert.match(message, /4\. Continue now with: the tests/);
    assert.doesNotMatch(message, /say ["']?continue/i);
  });

  it('task with a failing test: keeps the check as missing and continues to repair', () => {
    const metrics = {
      stopReason: 'local_check_failed',
      summaryChecks: [{ command: 'node --test tests/sum.test.mjs', status: 'failed' }],
      summaryFiles: [{ path: 'sum.mjs', action: 'created', lines: 4 }],
      summaryPlan: [],
    };
    const review = buildSelfReview(metrics);
    assert.match(review.line, /^Checked: 1 of 2 done, still missing check: node --test tests\/sum\.test\.mjs/);
    const decision = autoContinueDecision(metrics, {});
    assert.equal(decision.action, 'continue');
    assert.match(decision.target, /node --test/);
  });

  it('task with a missing file: continues when the model only answers done', () => {
    const metrics = {
      stopReason: 'model_answer',
      deliverables: ['a.txt', 'b.txt'],
      summaryFiles: [{ path: 'a.txt', action: 'created', lines: 1 }],
      taskGoal: 'Create a.txt and b.txt',
      reportPrompt: 'Create a.txt and b.txt',
    };
    const review = buildSelfReview(metrics, { originalPrompt: 'Create a.txt and b.txt' });
    assert.equal(review.line, 'Checked: 1 of 2 done, still missing b.txt');
    assert.equal(review.missing[0], 'b.txt');
    const decision = autoContinueDecision(metrics, {});
    assert.equal(decision.action, 'continue');
    assert.equal(decision.target, 'b.txt');
  });

  it('complete task: self-review reports complete and stops', () => {
    const metrics = {
      stopReason: 'verified_answer', verification: 'passed',
      summaryFiles: [{ path: 'a.txt', action: 'created', lines: 1 }],
      summaryChecks: [{ command: 'node --test', status: 'passed' }],
      deliverables: ['a.txt'],
    };
    const review = buildSelfReview(metrics, { originalPrompt: 'Create a.txt and pass the check' });
    assert.equal(review.line, 'Checked: 2 of 2 done, task complete and verified');
    assert.equal(review.missing.length, 0);
    assert.match(review.steps[3], /^4\. Stop/);
    const decision = autoContinueDecision(metrics, {});
    assert.equal(decision.action, 'stop');
    assert.match(decision.reason, /everything done and verified/);
  });
});

describe('auto-continue scripted turn', () => {
  it('2 of 4 deliverables first turn auto-continues and completes the rest', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-autocont-'));
    const metrics = {};
    const items = (doneCount) => ['a.txt', 'b.txt', 'c.txt', 'd.txt'].map((f, i) => ({
      content: `Create ${f}`, status: i < doneCount ? 'completed' : 'pending',
    }));
    const replies = [
      call('todo_write', { items: items(0) }),
      call('write_file', { path: 'a.txt', content: 'hello a\n' }),
      call('write_file', { path: 'b.txt', content: 'hello b\n' }),
      call('todo_write', { items: items(2) }),
      plain('Done so far.'),
      plain('Done so far.'),
      plain('Done so far.'),
      // Auto-continue turn (no "continue" typed by the user):
      call('write_file', { path: 'c.txt', content: 'hello c\n' }),
      call('write_file', { path: 'd.txt', content: 'hello d\n' }),
      call('todo_write', { items: items(4) }),
      call('bash', { command: 'ls a.txt b.txt c.txt d.txt' }),
      plain('All four files created.'),
    ];
    try {
      const messages = [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'Create a.txt, b.txt, c.txt and d.txt, each containing a hello line.' },
      ];
      const { out, lines } = await captureLog(() => turn(
        fakeModel, messages, null, root,
        async () => replies.shift() ?? plain('All four files created.'),
        {},
        {
          maxSteps: 12, metrics, verify: { enabled: true, command: 'ls a.txt b.txt c.txt d.txt' }, qualityGates: true,
          toolRunner: (name, args, ctx) => runTool(name, args, { ...ctx, approve: async () => true }),
        },
      ));
      assert.ok(lines.some((l) => l.includes('Not done yet — continuing with: Create c.txt')),
        lines.join('\n'));
      assert.ok(lines.some((l) => /Checked: \d+ of \d+ done, still missing .*Create c\.txt/.test(l)),
        lines.join('\n'));
      assert.ok(metrics.autoContinuations >= 1, `autoContinuations=${metrics.autoContinuations}`);
      for (const f of ['a.txt', 'b.txt', 'c.txt', 'd.txt']) {
        assert.match(await readFile(path.join(root, f), 'utf8'), /hello/);
      }
      assert.ok(out, 'turn concluded with an answer');
      const report = await readFile(path.join(root, '.termux-code/last-report.md'), 'utf8');
      assert.match(report, /## Done/);
      for (const f of ['a.txt', 'b.txt', 'c.txt', 'd.txt']) assert.ok(report.includes(f), f);
      assert.match(report, /## Not done yet\n\n- None\. Everything asked for is done and verified\./);
      assert.match(report, /## Next/);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
