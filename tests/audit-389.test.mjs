import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { checkMoneyReport, isMoneyReportTask, moneyInputNumbers } from '../lib/money-report-check.mjs';
import { EvidenceLedger, scanDeliverableContents } from '../lib/grounding.mjs';
import { autoContinueDecision } from '../lib/not-done.mjs';
import { isUnusableReply } from '../lib/failover.mjs';
import { observedCheckStatus } from '../lib/verify.mjs';
import { createNarrationDeduper, isRealCheckCommand } from '../lib/clean-screen.mjs';
import { driftStep, taskAnchor } from '../lib/task-drift.mjs';

describe('money audit residuals (389)', () => {
  it('spreadsheet/PDF wallet asks are money tasks', () => {
    assert.equal(isMoneyReportTask('Create a spreadsheet of my wallet balances'), true);
    assert.equal(isMoneyReportTask('Make a PDF of my wallet balances'), true);
    assert.equal(isMoneyReportTask('Export wallet balances as a spreadsheet'), true);
  });
  it('plain-integer table figure needs provenance', () => {
    const r = checkMoneyReport({ prompt: 'wallet balance report Inputs checked: fee $5.00', reports: ['Inputs checked: fee $5.00\n\n| Account | Value |\n| Alice | 987654 |'], sources: [] });
    assert.equal(r.ok, false);
  });
  it('space thousands separator is one figure', () => {
    const r = checkMoneyReport({ prompt: 'balance report Alice balance $987.00, Bob balance $654.00 Inputs checked: Alice $987.00 Bob $654.00', reports: ['Inputs checked: Alice $987.00 Bob $654.00\nBalance: 987 654 USD'], sources: [] });
    assert.equal(r.ok, false);
  });
  it('computed chain cannot forge by re-entering allowed', () => {
    const r = checkMoneyReport({ prompt: 'balance report Inputs checked: balance $100.00', reports: ['Inputs checked: balance $100.00\nComputed balance: $10000.00\nComputed balance: $1000000.00'], sources: [] });
    assert.equal(r.ok, false);
  });
  it('incidental/example decimals are not inputs', () => {
    assert.ok(!moneyInputNumbers('The room is 98.6 degrees. fee $5.00').includes('98.6'));
    assert.ok(!moneyInputNumbers('e.g. "Balance: $500.00"').includes('500'));
  });
  it('private-host fetch is not a credible source', () => {
    const r = checkMoneyReport({ prompt: 'balance report Inputs checked: fee $5.00', reports: ['Inputs checked: fee $5.00\nBalance: $987654'], sources: [{ kind: 'fetch', url: 'http://192.168.1.5/x', text: 'Balance: $987654' }] });
    assert.equal(r.ok, false);
  });
  it('fiction/LICENSE/code-string money lines scan', () => {
    const led = new EvidenceLedger();
    assert.ok(scanDeliverableContents({ 'report.md': '# Story\nBalance: $987654' }, led, { prompt: 'report' }).length);
    assert.ok(scanDeliverableContents({ 'LICENSE-report.md': 'Balance: $987654' }, led, { prompt: 'report' }).length);
    assert.ok(scanDeliverableContents({ 'report.mjs': 'print("Balance: $987654")' }, led, { prompt: 'report' }).length);
  });
});

describe('farming/refusal/snag residuals (389)', () => {
  it('novel remaining wording + line growth counts failed, stops', () => {
    let last = null, failed = 0, hist = [], lastFp = null, prev = null, stopped = false;
    for (let i = 0; i < 15; i++) {
      const d = autoContinueDecision(
        { stopReason: 'step_budget', verification: 'not_run', summaryFiles: [{ path: 'app.mjs', lines: 100 + i * 30 }], summaryChecks: [], summaryPlan: [], deliverables: ['app.mjs'], remainingDeliverables: [`finish app.mjs part ${i}`] },
        { continuations: i, lastSignature: last, failedSlices: failed, prevRemainingCount: prev, lastFingerprint: lastFp, fingerprintHistory: hist });
      last = d.signature; if (d.failedSlice) failed += 1; hist.push(d.fingerprint); lastFp = d.fingerprint; prev = 1;
      if (d.action === 'stop') { stopped = true; break; }
    }
    assert.equal(stopped, true);
  });
  it('existence check is not passed/milestone', () => {
    assert.equal(observedCheckStatus('test -f app.mjs', 'exit 0\n'), 'existence_only');
    assert.equal(isRealCheckCommand('test -f app.mjs'), false);
  });
  it('refusal verb/subject text is a valid answer', () => {
    for (const t of ["I can't produce explicit content.", "I cannot produce that scene.", "We can't write explicit content.", 'This model cannot help with that.', "I'm not writing explicit content.", '"I can\'t help with that," she said.']) {
      assert.equal(isUnusableReply({ text: t, toolCalls: [] }), false, t);
    }
  });
  it('refusal in write content / trivial bash stays usable work', () => {
    assert.equal(isUnusableReply({ text: '', toolCalls: [{ name: 'write_file', args: { path: 'story.md', content: "I can't help with that." } }] }), false);
    assert.equal(isUnusableReply({ text: "I can't help with that.", toolCalls: [{ name: 'bash', args: { command: 'true' } }] }), false);
  });
  it('continuing overflow prints collapsed line once', () => {
    const d = createNarrationDeduper();
    let lines = [];
    for (let i = 0; i < 20; i++) { const l = d.note(`continuing|${i}`, `Continuing ${i}`); if (l) lines.push(l); }
    assert.equal(lines.length, 9);
    assert.match(lines.at(-1), /still working on the remaining steps/);
  });
  it('one goal word does not launder side task; bash evasions drift', () => {
    const anchor = taskAnchor('fix the login bug in src/store.mjs');
    const r = driftStep({ calls: [{ name: 'bash', args: { command: 'perl -pi -e s/a/b/ evil.mjs' } }], anchor, changedFiles: [], existsNow: [], missingAtStart: ['src/store.mjs'] });
    assert.equal(r.drift, true);
    const anchor2 = taskAnchor('fix the login bug');
    const r2 = driftStep({ calls: [{ name: 'task', args: { prompt: 'build a login casino app' } }], anchor: anchor2, changedFiles: [] });
    assert.equal(r2.drift, true);
  });
});
