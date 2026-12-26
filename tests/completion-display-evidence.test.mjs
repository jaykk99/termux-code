import test from 'node:test';
import assert from 'node:assert/strict';
import { planLines, taskReport } from '../lib/task-plan.mjs';
import { taskSummaryLines } from '../lib/task-summary.mjs';

const steps = [{ text: 'Write file', done: true }, { text: 'Run local check', done: true }];
test('fully marked plan is not proof of execution', () => {
  const text = planLines(steps).join('\n');
  assert.match(text, /2\/2 steps marked done/);
  assert.match(text, /execution is not verified by this list/);
  assert.doesNotMatch(text, /plan complete/);
});
test('changed files without a check remain marked, not verified', () => {
  const text = taskReport({ changed: ['app.js'], plan: steps, verification: 'not_run', command: 'npm test' }).join('\n');
  assert.match(text, /checks not run/);
  assert.match(text, /plan 2\/2 marked done \(files changed; execution not verified\)/);
});
test('summary distinguishes written files from execution evidence', () => {
  const text = taskSummaryLines({ stopReason: 'step_budget', verification: 'not_run', summaryFiles: [{ path: 'app.js', action: 'written' }], summaryChecks: [], summaryPlan: steps }).join('\n');
  assert.match(text, /Plan: 2\/2 marked done \(task execution not verified\)/);
  assert.doesNotMatch(text, /Plan: 2\/2 done/);
});
test('a no-work claim remains explicit', () => {
  assert.match(taskReport({ changed: [], plan: steps, verification: 'not_run' }).join('\n'), /no work observed, not counted as done/);
});
