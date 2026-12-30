import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TASKS } from '../benchmarks/scorecard-fair-tasks.mjs';
import { parseReport, claimsMatch, summarizeWorst, markdownReport } from '../benchmarks/run-scorecard.mjs';

test('scorecard defines the 8 fair tasks with deterministic fixture hooks and independent checks', async () => {
  assert.equal(TASKS.length, 8);
  assert.deepEqual(TASKS.map((t) => t.id), [
    'document_repo', 'static_page', 'large_requirements', 'date_formatter',
    'expense_csv', 'form_accessibility', 'grocery_checklist', 'restore_checkpoint',
  ]);
  for (const task of TASKS) {
    assert.ok(task.prompt.length > 40, task.id);
    assert.equal(typeof task.fixture, 'function', task.id);
    assert.equal(typeof task.check, 'function', task.id);
    assert.ok(task.replies.length >= 2, task.id);
    assert.doesNotMatch(task.prompt, /sk-[A-Za-z0-9]{10,}|api[_-]?key|password\s*=/i);
  }
});

test('parseReport extracts provider wait, local app time, first action and completion state', () => {
  const parsed = parseReport([
    'Task complete: partial (from the independent check state)',
    'Completion state: partial — unmet: check',
    'Stopped: time budget reached',
    'Provider wait: 12.5s · app: 3.4s · elapsed: 16.0s · route calls: 4 (wasted: 1) · first action: 2.1s · interruptions: 2 · false success: 0',
  ].join('\n'));
  assert.equal(parsed.providerWaitMs, 12500);
  assert.equal(parsed.appMs, 3400);
  assert.equal(parsed.reportElapsedMs, 16000);
  assert.equal(parsed.routeCalls, 4);
  assert.equal(parsed.wastedCalls, 1);
  assert.equal(parsed.firstActionMs, 2100);
  assert.equal(parsed.interruptions, 2);
  assert.equal(parsed.completionState, 'partial');
  assert.equal(parsed.stopReason, 'time budget reached');
  assert.equal(parseReport('Provider wait: 0.0s · app: 0.0s · elapsed: 0.1s · route calls: 1 (wasted: 0) · first action: n/a · interruptions: 0 · false success: 0').firstActionMs, null);
});

test('claimsMatch is conservative and false success is a mismatch', () => {
  assert.equal(claimsMatch(true, 'verified'), true);
  assert.equal(claimsMatch(true, 'partial'), false);
  assert.equal(claimsMatch(false, 'partial'), true);
  assert.equal(claimsMatch(false, 'blocked'), true);
  assert.equal(claimsMatch(false, 'verified'), false, 'false success never matches');
  assert.equal(claimsMatch(false, 'not_reported'), false);
  assert.equal(claimsMatch(true, 'not_reported'), false);
});

test('report keeps failed and capped rows and names the worst metric and worst task', () => {
  const base = {
    route: 'local-scripted (not a real provider)', commit: 'abc123', nodeVersion: 'v24.22.1',
    fixtureHash: 'hash', firstActionMs: 100, providerWaitMs: 20, localToolMs: 80,
    interruptions: { total: 0, stopPaths: 0, restarts: 0, routeSwitches: 0 },
    claimedCompletionState: 'verified', matched: true, falseSuccess: false,
  };
  const rows = [
    { ...base, task: 'static_page', run: 1, elapsedMs: 500, exitCode: 0, capHit: false, independentPass: true },
    { ...base, task: 'expense_csv', run: 1, elapsedMs: 420100, exitCode: 143, capHit: true, independentPass: false, claimedCompletionState: 'partial', matched: true, interruptions: { total: 1, stopPaths: 1, restarts: 0, routeSwitches: 0 } },
    { ...base, task: 'expense_csv', run: 2, elapsedMs: 900, exitCode: 0, capHit: false, independentPass: false, claimedCompletionState: 'verified', matched: false, falseSuccess: true },
  ];
  const worst = summarizeWorst(rows);
  assert.equal(worst.task, 'expense_csv');
  assert.match(worst.line, /Worst metric: elapsed time to exit — 420100 ms/);
  assert.match(worst.line, /worst task: `expense_csv`/);
  assert.match(worst.line, /independent pass 0\/2/);

  const md = markdownReport(rows, {
    date: '2026-12-23T00:00:00Z', realRoute: false, route: base.route,
    networkNote: 'not measured: no network', commit: 'abc123', nodeVersion: 'v24.22.1',
    platform: 'linux/x64', runsPerTask: 1, taskCount: 2, capMs: 420000,
  }, worst);
  assert.match(md, /\| `static_page` \| 1 \|/);
  assert.match(md, /\| `expense_csv` \| 1 \|.*\| 143 \| yes \| fail \| partial \| yes \|/);
  assert.match(md, /\| `expense_csv` \| 2 \|.*\| fail \| verified \| no \|/);
  assert.match(md, /failed 2 · cap hit 1 · false success 1 · matched 2/);
  assert.match(md, /not measured: no network/);
  assert.match(md, /Worst metric: elapsed time to exit/);
  assert.match(md, /NOT a real provider run/);
});
