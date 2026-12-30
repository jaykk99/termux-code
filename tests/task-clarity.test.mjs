import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSelfReview, taskVerdict, taskChecklistLines, buildTaskChecklist, liveTaskChecklistLines,
} from '../lib/not-done.mjs';
import { taskReportText } from '../lib/task-report.mjs';
import { statusPanelText } from '../bin/termux-code.mjs';

const VERIFIED = {
  stopReason: 'verified_answer',
  verification: 'passed',
  summaryPlan: [
    { text: 'write lib/total.mjs', done: true },
    { text: 'write tests/total.test.mjs', done: true },
    { text: 'run node --test', done: true },
  ],
  summaryFiles: [
    { path: 'lib/total.mjs', action: 'created', lines: 20 },
    { path: 'tests/total.test.mjs', action: 'created', lines: 30 },
  ],
  summaryChecks: [{ command: 'node --test tests/total.test.mjs', status: 'passed' }],
};

const UNFINISHED = {
  stopReason: 'unverified_changes',
  verification: 'not_run',
  summaryPlan: [
    { text: 'write lib/total.mjs', done: true },
    { text: 'write tests/total.test.mjs', done: false },
    { text: 'run node --test', done: false },
  ],
  summaryFiles: [{ path: 'lib/total.mjs', action: 'created', lines: 20 }],
  summaryChecks: [{ command: 'node --test tests/total.test.mjs', status: 'failed' }],
};

describe('clear completion verdict and short task list', () => {
  it('verified run ends with Done: all items verified', () => {
    const review = buildSelfReview(VERIFIED);
    assert.equal(review.verdict, 'Done: all items verified');
    assert.equal(review.verdictLine, 'Done: all items verified');
    assert.equal(taskVerdict(VERIFIED), 'Done: all items verified');
    assert.deepEqual(review.missing, []);
  });

  it('unfinished run ends with Not done: missing <list> and lists checks with pass/fail', () => {
    const verdict = taskVerdict(UNFINISHED);
    assert.match(verdict, /^Not done: missing /);
    assert.match(verdict, /write tests\/total\.test\.mjs/);
    assert.match(verdict, /run node --test/);
    const lines = taskChecklistLines(UNFINISHED);
    assert.ok(lines.some((l) => l.startsWith('Task list:') && l.includes('[done] write lib/total.mjs') && l.includes('[missing] write tests/total.test.mjs')));
    assert.ok(lines.some((l) => l.startsWith('Checks:') && l.includes('node --test tests/total.test.mjs failed')));
    assert.equal(lines.at(-1), verdict);
    const checklist = buildTaskChecklist(UNFINISHED);
    assert.ok(checklist.items.some((i) => i.item === 'write lib/total.mjs' && i.status === 'done'));
    assert.ok(checklist.items.some((i) => i.item === 'run node --test' && i.status === 'missing'));
  });

  it('live checklist marks done, in progress and missing items', () => {
    const lines = liveTaskChecklistLines([
      { content: 'write lib/total.mjs', status: 'completed' },
      { content: 'write tests/total.test.mjs', status: 'in_progress' },
      { content: 'run node --test', status: 'pending' },
    ], [{ command: 'node --test', status: 'passed' }]);
    assert.match(lines[0], /\[done\] write lib\/total\.mjs/);
    assert.match(lines[0], /\[in progress\] write tests\/total\.test\.mjs/);
    assert.match(lines[0], /\[missing\] run node --test/);
    assert.match(lines[1], /Checks: node --test passed/);
  });

  it('full report carries the exact verdict line', () => {
    assert.match(taskReportText(VERIFIED), /## Verdict\n\nDone: all items verified/);
    assert.match(taskReportText(UNFINISHED), /## Verdict\n\nNot done: missing /);
  });

  it('status panel shows the task list and check results', () => {
    const panel = statusPanelText({
      model: { id: 'x', provider: 'kilo', label: 'x' },
      permissionMode: 'auto-approve on',
      usage: { tokens: 100, window: 1000, ratio: 0.1 },
      todos: [],
      git: null,
      taskLines: taskChecklistLines(UNFINISHED),
      columns: 100,
    }).replaceAll(/\x1b\[[0-9;]*m/g, '');
    assert.match(panel, /Task list:/);
    assert.match(panel, /Checks: node --test tests\/total\.test\.mjs failed/);
    assert.match(panel, /Not done: missing /);
  });
});
