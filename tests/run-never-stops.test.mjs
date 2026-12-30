/**
 * Run-never-stops slice: auto-continue never stops half-done for "continue",
 * prompt-first planning pins deliverables, tool recovery teaches the real
 * error, and every run scans its own errors into errors.json / errors.log.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  GENUINE_BLOCKERS, autoContinueDecision, autoContinueMessage, buildDoneNotDone,
  buildSelfReview, autoContinueNarration,
} from '../lib/not-done.mjs';
import { parsePromptDeliverables, promptPlan, pinnedChecklist } from '../lib/task-plan.mjs';
import { buildThinkingNotes, renderThinkingNotes, thinkingNotesPrompt } from '../lib/thinking-system.mjs';
import { beforeWriteReminder, verifyEachItemReminder, retryDifferentApproach, toolFailureGuidance, PLAN_FIRST_NUDGE } from '../lib/turn-quality.mjs';
import { withTaskAnchor, taskAnchor } from '../lib/task-drift.mjs';
import { runtimePlanning } from '../lib/runtime-planning.mjs';
import {
  scanErrorSignals, createRunErrorLog, formatRunErrorSummary, plainErrorLine,
} from '../lib/run-errors.mjs';

describe('Job 1: a run never stops half-done waiting for continue', () => {
  it('(a) prose "still not done" model_answer with no extracted deliverables continues with the prose list', () => {
    const originalPrompt = 'Build the little task list app in one run: a working page, a README, and a smoke check.';
    const metrics = {
      stopReason: 'model_answer',
      summaryFiles: [{ path: 'index.html', action: 'created', lines: 40 }],
      summaryChecks: [{ command: 'node --test', status: 'passed' }],
      deliverables: [],
      finalReply: 'I wrote index.html. Still not done: README.md and the smoke check.',
    };
    const dn = buildDoneNotDone(metrics, { originalPrompt });
    assert.ok(dn.notDone.length >= 2, JSON.stringify(dn.notDone));
    assert.ok(dn.notDone.some((e) => /README\.md/i.test(e.item)));
    assert.ok(dn.notDone.some((e) => /smoke check/i.test(e.item)));
    assert.doesNotMatch(dn.next, /nothing — task complete/);
    const decision = autoContinueDecision(metrics, { continuations: 0, originalPrompt });
    assert.equal(decision.action, 'continue');
    assert.ok(decision.remaining.some((i) => /README\.md/i.test(i)));
    const message = autoContinueMessage(decision, originalPrompt);
    assert.match(message, /Still missing or unverified: .*README\.md/);
    assert.match(message, /before each write, re-read the pinned deliverable list/i);
    assert.match(message, /before claiming done, verify every item against the original prompt text/i);
    assert.doesNotMatch(message, /say ["']?continue/i);
  });

  it('(a2) prompt bullets with no named files are extracted and keep the run going when unaccounted', () => {
    const prompt = 'Do all of this:\n- build a calculator page\n- add a README with usage\n- run a smoke check';
    const metrics = {
      stopReason: 'model_answer',
      summaryFiles: [{ path: 'index.html', action: 'created', lines: 20 }],
      finalReply: 'I built the calculator page.',
    };
    const decision = autoContinueDecision(metrics, { continuations: 0, originalPrompt: prompt });
    assert.equal(decision.action, 'continue');
    assert.ok(decision.remaining.some((i) => /README with usage/i.test(i)));
    assert.ok(decision.remaining.some((i) => /smoke check/i.test(i)));
  });

  it('(b) provider wait/error, task_blocked and verification_failed continue and escalate instead of blocking', () => {
    for (const stopReason of ['provider_wait_limit', 'provider_error', 'task_blocked', 'verification_failed']) {
      assert.equal(GENUINE_BLOCKERS[stopReason], undefined, stopReason);
      const d = autoContinueDecision({
        stopReason,
        verification: 'failed',
        remainingDeliverables: ['part two'],
        unverified: { check: 'node --test', reason: 'check failed', nextStep: 'fix it' },
      }, { continuations: 0 });
      assert.equal(d.action, 'continue', stopReason);
      assert.equal(d.escalate, true, stopReason);
      assert.ok(d.remaining.includes('part two'));
      assert.match(d.reason, /retrying|continuing|changing approach/i, stopReason);
    }
    for (const stopReason of ['awaiting_design_input', 'awaiting_brand_brief', 'cancelled']) {
      const d = autoContinueDecision({ stopReason, remainingDeliverables: ['part two'] }, {});
      assert.equal(d.action, 'stop', stopReason);
      assert.match(d.reason, /genuine blocker/, stopReason);
    }
  });

  it('(c) an incomplete "Not done yet" stop continues instead of ending the turn', () => {
    const d = autoContinueDecision({
      stopReason: 'todos_open',
      summaryPlan: [{ text: 'part one', done: true }, { text: 'part two', done: false }],
      remainingDeliverables: ['part two'],
    }, { continuations: 0 });
    assert.equal(d.action, 'continue');
    assert.equal(d.target, 'part two');
    assert.equal(autoContinueNarration(d), 'Not done yet — continuing with: part two');
  });

  it('(d) no-progress escalates route/strategy and keeps going up to the hard ceiling, then names what is left', () => {
    const metrics = { stopReason: 'todos_open', remainingDeliverables: ['Create c.txt'], toolResults: 3 };
    const first = autoContinueDecision(metrics, { continuations: 0 });
    const escalated = autoContinueDecision(metrics, {
      continuations: 1, lastSignature: first.signature, escalated: true,
    });
    assert.equal(escalated.action, 'continue');
    assert.equal(escalated.escalate, true);
    assert.match(escalated.reason, /escalating route and changing strategy/i);
    const pastSoftCap = autoContinueDecision(metrics, { continuations: 60 });
    assert.equal(pastSoftCap.action, 'continue');
    const atHardCap = autoContinueDecision(metrics, { continuations: 120 });
    assert.equal(atHardCap.action, 'stop');
    assert.deepEqual(atHardCap.remaining, ['Create c.txt']);
    assert.match(atHardCap.reason, /hard cap reached \(120\)/);
  });

  it('verified with an open error is not complete; open errors keep the run going', () => {
    const metrics = {
      stopReason: 'verified_answer', verification: 'passed',
      summaryFiles: [{ path: 'a.txt', action: 'created', lines: 1 }],
      summaryChecks: [{ command: 'node --test', status: 'passed' }],
      runErrors: { total: 1, fixed: 0, unresolved: 1, harmless: 0, open: [{ message: 'exit 1: test failed' }] },
    };
    const dn = buildDoneNotDone(metrics);
    assert.ok(dn.notDone.some((e) => /resolve open error/i.test(e.item)));
    const d = autoContinueDecision(metrics, {});
    assert.equal(d.action, 'continue');
  });

  it('(c2) passing check with open todos stays Not done and keeps the run going', () => {
    const metrics = {
      stopReason: 'verified_answer', verification: 'passed',
      summaryPlan: [
        { text: 'Run check.test.mjs', done: false },
        { text: 'Create alpha.txt', done: false },
      ],
      summaryFiles: [{ path: 'alpha.txt', action: 'created', lines: 1 }],
      summaryChecks: [{ command: 'node --test check.test.mjs', status: 'passed' }],
      deliverables: ['alpha.txt'],
    };
    const review = buildSelfReview(metrics, { originalPrompt: 'Create alpha.txt and run node --test check.test.mjs' });
    assert.deepEqual(review.missing, ['Run check.test.mjs', 'Create alpha.txt']);
    assert.match(review.verdict, /Not done/i);
    assert.equal(autoContinueDecision(metrics, {}).action, 'continue');
  });

  it('ceiling/checkpoint rule has a plain remaining list in the self review', () => {
    const review = buildSelfReview({
      stopReason: 'todos_open',
      summaryPlan: [{ text: 'part one', done: true }, { text: 'part two', done: false }],
      remainingDeliverables: ['part two'],
    }, { originalPrompt: 'do part one and part two' });
    assert.match(review.line, /still missing part two/);
    assert.equal(review.steps[3], '4. Carry on in this run with: part two');
  });
});

describe('Job 2: plan first, pin the checklist, verify each item', () => {
  it('parses bullets, numbered lists, and inline numbered deliverables plus checks', () => {
    assert.deepEqual(parsePromptDeliverables('Do these:\n- write a.txt\n- run node --test'), ['write a.txt', 'run node --test']);
    assert.deepEqual(parsePromptDeliverables('1. build the page\n2. add tests\n3. write README'), ['build the page', 'add tests', 'write README']);
    assert.deepEqual(parsePromptDeliverables('Create a CLI, add tests, write a README'), ['Create a CLI', 'add tests', 'write a README']);
    const plan = promptPlan('Create app.js and run node --test tests/app.test.mjs');
    assert.ok(plan.deliverables.length >= 1);
    assert.ok(plan.checks.some((c) => c.startsWith('node --test')));
    const rows = pinnedChecklist('- build the page\n- write README', { done: ['write README'] });
    assert.deepEqual(rows.map((r) => r.done), [false, true]);
  });

  it('thinking notes pin deliverables, order and a before-write plus before-done reminder', () => {
    const prompt = 'Do all of this:\n- build the page\n- add tests\n- write README\nRun node --test';
    const notes = buildThinkingNotes({ prompt });
    assert.deepEqual(notes.deliverables.slice(0, 3), ['build the page', 'add tests', 'write README']);
    const md = renderThinkingNotes(notes);
    assert.match(md, /## Deliverables \(pinned checklist\)/);
    assert.match(md, /- \[ \] build the page/);
    assert.match(md, /Before each write, re-read this deliverable list/);
    const block = thinkingNotesPrompt(notes);
    assert.match(block, /Pinned deliverables/);
    assert.match(block, /re-read before every write/);
  });

  it('task anchor, write guard and finish guard all repeat the prompt-first rules', () => {
    const anchor = taskAnchor('Create a.txt and b.txt. Run node --test.');
    const system = withTaskAnchor('base', anchor, { doneFiles: ['a.txt'], openPlan: 'Create b.txt' });
    assert.match(system, /Before every write, re-read the Deliverables/);
    assert.match(system, /If the same tool call fails twice/);
    assert.match(beforeWriteReminder({ path: 'b.txt', deliverables: ['Create a.txt', 'Create b.txt'] }), /Exact target path: b\.txt/);
    assert.match(beforeWriteReminder({ path: 'b.txt', deliverables: ['Create b.txt'] }), /Create b\.txt/);
    assert.match(verifyEachItemReminder(['Create a.txt', 'Create b.txt']), /verify each prompt item/i);
    assert.match(PLAN_FIRST_NUDGE, /plan first from the original prompt/i);
    assert.match(PLAN_FIRST_NUDGE, /deliverables/i);
    const local = runtimePlanning({ prompt: 'fix this local repo project', mode: 'adaptive', effort: 'fast', changedFiles: 1 });
    assert.match(local.note, /Before every write, re-read the pinned deliverable list/);
  });
});

describe('Job 3: clean tool calls and commands', () => {
  it('failed commands carry exit code and real error text; retry guidance says do not repeat', () => {
    const result = 'exit 2\nunknown flag: --asset\nTry --help';
    const guidance = toolFailureGuidance({ name: 'bash', args: { command: 'tool --asset' }, result });
    assert.match(guidance, /Wrong option --asset/);
    assert.match(guidance, /--help/);
    const retry = retryDifferentApproach({ name: 'bash', args: { command: 'tool --asset' }, result }, { attempt: 2 });
    assert.match(retry, /unknown flag: --asset/);
    assert.match(retry, /Remove or replace --asset|Most likely fix/);
    assert.match(retry, /Do not claim success and do not repeat the same call/);
    assert.match(retryDifferentApproach({ name: 'bash', result }, { attempt: 3 }), /Do not repeat any approach that already failed/);
  });

  it('scanner catches malformed tool calls, guard repairs, missing commands, syntax errors and failed tests', () => {
    const kinds = (input) => scanErrorSignals(input).map((s) => s.kind);
    assert.deepEqual(kinds({ name: 'write_file', args: { path: 'a' }, ok: false, result: 'INVALID_ARGS: write_file: content required', held: true }), ['malformed_tool_call']);
    assert.deepEqual(kinds({ name: 'write_file', args: { path: 'a' }, ok: false, result: 'REPEAT_ERROR: same failing call', held: true }), ['malformed_tool_call']);
    assert.deepEqual(kinds({ name: 'bash', args: { command: 'nope' }, ok: false, result: 'exit 127\nsh: nope: command not found' }), ['not_found']);
    assert.deepEqual(kinds({ name: 'bash', args: { command: 'node x.js' }, ok: false, result: 'exit 1\nSyntaxError: Unexpected token' }), ['syntax_error']);
    assert.deepEqual(kinds({ name: 'run_tests', args: {}, ok: false, result: 'exit 1\nnot ok 1 - adds\nAssertionError: test failed' }), ['test_failed']);
    assert.deepEqual(kinds({ name: 'read_file', args: { path: 'a' }, ok: true, result: 'Warning: deprecated option' }), ['warning']);
    assert.equal(scanErrorSignals({ name: 'bash', args: {}, ok: true, result: 'exit 0\nall good' }).length, 0);
    // Successful write diffs commonly contain ENOENT / error handling code.
    const wroteCode = scanErrorSignals({
      name: 'write_file', args: { path: 'hookwatch/server.mjs' }, ok: true,
      result: 'Wrote 4 lines (80 characters) to hookwatch/server.mjs.\n\nDiff:\n--- /dev/null\n+++ b/hookwatch/server.mjs\n+try { await fs.readFile(p); } catch (e) {\n+  if (e.code === \'ENOENT\') return [];\n+}\n',
    });
    assert.deepEqual(wroteCode, [], 'diff code with ENOENT must not become an open APP_PATH_ERROR');
    const incomplete = scanErrorSignals({
      name: 'write_file', args: { path: 'hookwatch/server.mjs' }, ok: true,
      result: 'Wrote 12 lines (400 characters) to hookwatch/server.mjs.\nLooks incomplete (1 unclosed \'(\').\n',
    });
    assert.equal(incomplete.length, 1);
    assert.equal(incomplete[0].harmless, true);
    assert.equal(incomplete[0].kind, 'warning');
  });
});

describe('Job 4: every run scans its own errors', () => {
  it('collects errors, classifies fixed-by-retry / unresolved / harmless, writes JSON and log, plain summary', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-run-errors-'));
    try {
      const log = createRunErrorLog({ root, runId: 'test-run-1' });
      // Failed command, then a successful retry with the same command key: fixed by retry.
      log.observeToolCall({ name: 'bash', args: { command: 'npm test' }, ok: false, result: 'exit 1\nnot ok 1 - adds\nAssertionError: test failed' });
      log.observeToolCall({ name: 'bash', args: { command: 'npm test' }, ok: true, result: 'exit 0\n# pass 2\n# fail 0' });
      // Provider error, then a reply on another route: fixed by retry.
      log.observeProvider(new Error('all routes failed'));
      log.recover('provider');
      // Failed write with no retry: unresolved.
      log.observeToolCall({ name: 'write_file', args: { path: 'missing/dir/a.txt' }, ok: false, result: 'Error: ENOENT: no such file or directory' });
      // Guard repair / malformed call, then valid call with the same target: fixed by retry.
      log.observeToolCall({ name: 'edit_file', args: { path: 'a.txt' }, ok: false, held: true, result: 'INVALID_ARGS: edit_file: old_string missing' });
      log.observeToolCall({ name: 'edit_file', args: { path: 'a.txt' }, ok: true, result: 'Edited a.txt' });
      // Harmless warning.
      log.observeToolCall({ name: 'bash', args: { command: 'echo ok' }, ok: true, result: 'exit 0\nWarning: deprecated flag' });
      const summary = await log.write();
      assert.equal(summary.total, 5);
      assert.equal(summary.fixed, 3);
      assert.equal(summary.unresolved, 1);
      assert.equal(summary.harmless, 1);
      assert.ok(summary.open.some((e) => e.tool === 'write_file' && /app error in write_file|path not found|write failed/i.test(e.message)));
      const json = JSON.parse(await readFile(path.join(root, '.termux-code/runs/test-run-1/errors.json'), 'utf8'));
      assert.equal(json.runId, 'test-run-1');
      assert.equal(json.summary.total, 5);
      assert.equal(json.errors.filter((e) => e.status === 'fixed_by_retry').length, 3);
      assert.equal(json.errors.filter((e) => e.status === 'unresolved').length, 1);
      assert.equal(json.errors.filter((e) => e.status === 'harmless_warning').length, 1);
      const logText = await readFile(path.join(root, '.termux-code/logs/errors.log'), 'utf8');
      assert.match(logText, /\[run-errors test-run-1\] fixed_by_retry (?:command_failed|test_failed)/);
      assert.match(logText, /unresolved (?:write_failed|not_found) write_file\/write_file/);
      assert.ok(json.errors.some((e) => /ENOENT|no such file/i.test(e.message)), 'raw detail stays in errors.json');
      const text = formatRunErrorSummary(summary);
      assert.match(text, /Error scan: 5 errors found · 3 fixed by retry · 1 open · 1 harmless warning\./);
      assert.match(text, /Fixed by retry:/);
      assert.match(text, /Still open:/);
      // Plain summary never carries stack frames, raw error text or provider bodies.
      assert.doesNotMatch(text, /^\s*at\s+/m);
      assert.doesNotMatch(text, /ENOENT|no such file/i);
      const plain = plainErrorLine('Error: boom\n    at foo (/tmp/x.mjs:1:1)\n    at bar', 'failed');
      assert.equal(plain, 'Error: boom');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('run report includes the error scan counts plus fixed and open items', async () => {
    const { taskReportText } = await import('../lib/task-report.mjs');
    const report = taskReportText({
      stopReason: 'model_answer',
      reportPrompt: 'do two things',
      runErrors: {
        total: 2, fixed: 1, unresolved: 1, harmless: 0,
        fixedMessages: ['exit 1: failed first try'],
        openMessages: [{ message: 'exit 1: write still failing' }],
        open: [{ message: 'exit 1: write still failing' }],
      },
    });
    assert.match(report, /Error scan: 2 errors found · 1 fixed by retry · 1 open · 0 harmless warnings\./);
    assert.match(report, /fixed by retry: exit 1: failed first try/);
    assert.match(report, /still open: exit 1: write still failing/);
  });

  it('a later successful edit on the same file recovers an earlier failed write', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'tc-run-errors-recover-'));
    try {
      const log = createRunErrorLog({ root, runId: 'recover-run' });
      log.observeToolCall({ name: 'write_file', args: { path: 'greeting.txt' }, ok: false, result: 'Error: greeting.txt has not been read' });
      log.observeToolCall({ name: 'multi_edit', args: { path: 'greeting.txt' }, ok: true, result: 'Edited greeting.txt' });
      const summary = await log.write();
      assert.equal(summary.fixed, 1, 'the later edit fixes the failed write on the same target');
      assert.equal(summary.unresolved, 0);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
