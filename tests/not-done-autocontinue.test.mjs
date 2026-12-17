/**
 * Done / Not done yet / Next + auto-continue (J 2026-12-17):
 * "it doesn't say what it hasn't done. and needs to continue on."
 * Scripted task finishes 2 of 4 deliverables, auto-continues in the
 * same session without "continue" being typed, completes the rest,
 * final report Done=all Not done=none. Blocked case lists the exact
 * blocker and does not continue.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { turn } from '../bin/termux-code.mjs';
import { runTool } from '../lib/tools.mjs';
import { buildDoneNotDone, autoContinueDecision, doneNotDoneLines } from '../lib/not-done.mjs';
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
    assert.ok(doneNotDoneLines({ stopReason: 'verified_answer', verification: 'passed' })
      .some((l) => l.includes('None. Everything asked for is done and verified.')));
  });

  it('blocked case: exact blocker, no auto-continue', () => {
    const metrics = {
      stopReason: 'provider_error',
      remainingDeliverables: ['Create c.txt'],
      summaryFiles: [{ path: 'a.txt', action: 'created', lines: 1 }],
    };
    const decision = autoContinueDecision(metrics, {});
    assert.equal(decision.action, 'stop');
    assert.match(decision.reason, /genuine blocker: every provider route failed/);
    const { notDone, next } = buildDoneNotDone(metrics);
    assert.equal(notDone[0].item, 'Create c.txt');
    assert.match(next, /blocked: every provider route failed/);
  });

  it('cap + progress: no progress escalates once, then stops honestly', () => {
    const metrics = { stopReason: 'todos_open', remainingDeliverables: ['Create c.txt'], toolResults: 3 };
    const first = autoContinueDecision(metrics, { continuations: 0 });
    assert.equal(first.action, 'continue');
    assert.equal(first.target, 'Create c.txt');
    const escalate = autoContinueDecision(metrics, {
      continuations: 1, lastSignature: first.signature, escalated: false,
    });
    assert.equal(escalate.action, 'continue');
    assert.equal(escalate.escalate, true);
    const stop = autoContinueDecision(metrics, {
      continuations: 2, lastSignature: first.signature, escalated: true,
    });
    assert.equal(stop.action, 'stop');
    assert.match(stop.reason, /no measurable progress/);
    assert.equal(autoContinueDecision(metrics, { continuations: 6 }).action, 'stop');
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
