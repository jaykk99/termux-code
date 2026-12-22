import test from 'node:test';
import assert from 'node:assert/strict';
import {
  recordSummaryFile,
  recordSummaryCheck,
  staleSummaryChecks,
  taskSummaryLines,
  taskSummaryTitle,
} from '../lib/task-summary.mjs';

test('summary names created and edited files, checks and the result', () => {
  const files = [];
  recordSummaryFile(files, 'hello.js', 'created', '3 lines');
  recordSummaryFile(files, 'src/app.mjs', 'edited');
  const checks = [];
  recordSummaryCheck(checks, 'node hello.test.js', 'passed');
  const lines = taskSummaryLines({
    stopReason: 'verified_answer',
    verification: 'passed',
    summaryFiles: files,
    summaryChecks: checks,
    summaryPlan: [{ text: 'write it', done: true }, { text: 'test it', done: true }],
  });
  const text = lines.join('\n');
  assert.match(text, /Done: project checks passed/);
  assert.match(text, /Created: hello\.js \(3 lines\)/);
  assert.match(text, /Edited: src\/app\.mjs/);
  assert.match(text, /Checks: node hello\.test\.js passed/);
  assert.match(text, /Plan: 2\/2 done/);
  assert.equal(taskSummaryTitle({ stopReason: 'verified_answer', verification: 'passed' }), 'summary');
});

test('a file created then edited this turn still reads as created', () => {
  const files = [];
  recordSummaryFile(files, 'a.js', 'created');
  recordSummaryFile(files, 'a.js', 'edited');
  recordSummaryFile(files, 'a.js', 'wrote', '9 lines');
  assert.equal(files.length, 1);
  assert.equal(files[0].action, 'created');
  assert.equal(files[0].detail, '9 lines');
  recordSummaryFile(files, 'a.js', 'deleted');
  assert.equal(files[0].action, 'deleted');
});

test('latest check result wins and failed checks are named', () => {
  const checks = [];
  recordSummaryCheck(checks, 'npm test', 'failed');
  recordSummaryCheck(checks, 'npm test', 'passed');
  recordSummaryCheck(checks, 'npm run lint', 'failed');
  const lines = taskSummaryLines({
    stopReason: 'unverified_changes',
    verification: 'failed',
    summaryFiles: [{ path: 'a.js', action: 'edited', detail: '' }],
    summaryChecks: checks,
  });
  const text = lines.join('\n');
  assert.match(text, /Check pending:/);
  assert.match(text, /Checks: npm test passed · npm run lint failed/);
});

test('blocked ending says what got done, what remains, and the exact next step', () => {
  const lines = taskSummaryLines({
    stopReason: 'provider_wait_limit',
    verification: 'not_run',
    summaryFiles: [{ path: 'http.js', action: 'edited', detail: '' }],
    summaryChecks: [{ command: 'node http.test.js', status: 'failed' }],
    summaryPlan: [
      { text: 'fix the server', done: true },
      { text: 'make POST /upper pass', done: false },
    ],
  });
  const text = lines.join('\n');
  assert.match(text, /Stopped: provider wait limit reached/);
  assert.match(text, /Edited: http\.js/);
  assert.match(text, /Checks: node http\.test\.js failed/);
  assert.match(text, /Plan: 1\/2 done · still open: make POST \/upper pass/);
  // Exact, never vague: the check, why it does not count, the next step.
  assert.match(text, /Check pending — check: node http\.test\.js\. Why: it ran and failed/);
  assert.match(text, /Next: fix what it reports, then rerun: node http\.test\.js/);
  assert.doesNotMatch(text, /Task is not verified\./);
  assert.equal(taskSummaryTitle({ stopReason: 'provider_wait_limit' }), 'paused work');
});

test('provider-dead ending with no work still reports where things stand', () => {
  const lines = taskSummaryLines({ stopReason: 'provider_error', verification: 'not_run' });
  const text = lines.join('\n');
  assert.match(text, /Stopped: model provider failed/);
  assert.match(text, /No files changed\./);
  assert.match(text, /Check pending — check: no check ran\. Why: every provider route failed/);
  assert.match(text, /Next: wait for a provider to answer, then resume/);
  assert.doesNotMatch(text, /say "continue"/i);
  assert.doesNotMatch(text, /Task is not verified\./);
});

test('plain chat answer with no work prints no summary', () => {
  assert.deepEqual(taskSummaryLines({ stopReason: 'model_answer' }), []);
  assert.deepEqual(taskSummaryLines({ stopReason: 'awaiting_design_input' }), []);
});

test('changed files with no check say so and name the verify command', () => {
  const lines = taskSummaryLines({
    stopReason: 'unverified_changes',
    verification: 'not_run',
    summaryFiles: [{ path: 'a.js', action: 'wrote', detail: '12 lines' }],
  }, { verifyCommand: 'npm test' });
  const text = lines.join('\n');
  assert.match(text, /Wrote: a\.js \(12 lines\)/);
  assert.match(text, /Checks: none run — verify with: npm test/);
});

test('long file lists are capped for a phone terminal', () => {
  const files = Array.from({ length: 9 }, (_, i) => ({ path: `f${i}.js`, action: 'edited', detail: '' }));
  const lines = taskSummaryLines({
    stopReason: 'verified_answer',
    verification: 'passed',
    summaryFiles: files,
  });
  assert.match(lines.join('\n'), /Edited: f0\.js, f1\.js, f2\.js, f3\.js, f4\.js, f5\.js \(\+3 more\)/);
});

test('a later edit marks passed summary checks stale, failures stay failed', () => {
  const checks = [];
  recordSummaryCheck(checks, 'npm test', 'passed');
  recordSummaryCheck(checks, 'npm run lint', 'failed');
  staleSummaryChecks(checks);
  assert.deepEqual(checks, [
    { command: 'npm test', status: 'stale' },
    { command: 'npm run lint', status: 'failed' },
  ]);
  const lines = taskSummaryLines({
    stopReason: 'unverified_steps',
    verification: 'stale',
    summaryFiles: [{ path: 'a.js', action: 'edited', detail: '' }],
    summaryChecks: checks,
    summaryPlan: [],
  });
  assert.ok(lines.some((l) => /npm test check pending/.test(l)), lines.join(' | '));
  assert.ok(!lines.some((l) => /npm test passed/.test(l)), lines.join(' | '));
});

test('verified finish with unticked plan items names them as not ticked, not still open', () => {
  // Live 2026-12-15/16: a run whose tests passed printed "Done" over
  // "Plan: 0/3 done · still open", contradicting itself. The unticked
  // items stay named (a dropped part must stay visible) but the label
  // says the check passed and the model never updated its list.
  const lines = taskSummaryLines({
    stopReason: 'verified_answer',
    verification: 'passed',
    summaryFiles: [{ path: 'api.test.js', action: 'created', detail: '' }],
    summaryChecks: [{ command: 'node api.test.js', status: 'passed' }],
    summaryPlan: [
      { text: 'Create api.test.js', done: false },
      { text: 'Run the tests', done: false },
    ],
  });
  const text = lines.join('\n');
  assert.match(text, /Plan: 0\/2 done · not ticked \(check passed\): Create api\.test\.js; Run the tests/);
  assert.doesNotMatch(text, /still open/);
});

test('summary states the search gap plainly with backends tried', () => {
  const lines = taskSummaryLines({
    stopReason: 'verified_answer',
    verification: 'passed',
    summaryFiles: [{ path: 'research.md', action: 'created', detail: '' }],
    summaryChecks: [],
    searchGap: { query: 'latest widget release', tried: ['DuckDuckGo', 'Bing', 'text reader'] },
  });
  assert.match(lines.join('\n'), /Search unavailable for "latest widget release" \(tried DuckDuckGo, Bing, text reader\); no sources were retrieved\./);
});

test('unverified ending names exact check, reason, next step and recorded side work', () => {
  const lines = taskSummaryLines({
    stopReason: 'local_check_stale',
    verification: 'stale',
    summaryFiles: [{ path: 'src/store.mjs', action: 'wrote', detail: '' }],
    summaryChecks: [{ command: 'node --test', status: 'stale' }],
    unverified: {
      check: 'node --test',
      reason: 'the check passed before the last edit and has not rerun yet',
      nextStep: 'rerun node --test against the final state',
    },
    drift: { reanchors: 2, sideWork: [{ what: 'fs_utils.mjs', why: 'not a deliverable' }] },
  });
  const text = lines.join('\n');
  assert.match(text, /Check pending — check: node --test\. Why: it passed, then an edit landed after it/);
  assert.match(text, /Next: rerun it on the final files: node --test/);
  assert.match(text, /Side work recorded \(not part of the task\): fs_utils\.mjs · re-anchored 2x/);
  assert.doesNotMatch(text, /not verified/i);
});
