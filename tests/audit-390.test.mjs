import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { captureTurnBaseline, discoverChangedDeliverables } from '../lib/deliverable-discovery.mjs';
import { driftStep, taskAnchor } from '../lib/task-drift.mjs';
import { checkMoneyReport } from '../lib/money-report-check.mjs';

function tmpGit() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tc390-'));
  const git = (...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8' });
  git('init', '-q'); git('config', 'user.email', 't@t.t'); git('config', 'user.name', 't');
  fs.writeFileSync(path.join(dir, 'seed.md'), 'seed\n');
  git('add', '.'); git('commit', '-qm', 'seed');
  return { dir, git };
}

describe('discovery residuals (390)', () => {
  it('baseline-dirty rewrite this turn is discovered, untouched dirt is not', () => {
    const { dir } = tmpGit();
    fs.writeFileSync(path.join(dir, 'dirty.md'), 'pre-existing edit\n');
    fs.writeFileSync(path.join(dir, 'untouched.md'), 'pre-existing edit\n');
    const baseline = captureTurnBaseline(dir);
    fs.writeFileSync(path.join(dir, 'dirty.md'), 'Revenue was $48,210 invented\n');
    const found = discoverChangedDeliverables(dir, { baseline });
    assert.ok(found.includes('dirty.md'), JSON.stringify(found));
    assert.ok(!found.includes('untouched.md'), JSON.stringify(found));
  });
  it('committed mid-turn deliverable is discovered despite clean status', () => {
    const { dir, git } = tmpGit();
    const baseline = captureTurnBaseline(dir);
    fs.writeFileSync(path.join(dir, 'report.md'), 'Balance $99,999 invented\n');
    git('add', '.'); git('commit', '-qm', 'report');
    const found = discoverChangedDeliverables(dir, { baseline });
    assert.ok(found.includes('report.md'), JSON.stringify(found));
  });
  it('non-git workspace discovers files modified since turn start', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tc390-nogit-'));
    fs.writeFileSync(path.join(dir, 'old.md'), 'old\n');
    const past = new Date(Date.now() - 60_000);
    fs.utimesSync(path.join(dir, 'old.md'), past, past);
    const baseline = captureTurnBaseline(dir);
    fs.writeFileSync(path.join(dir, 'report.md'), 'Balance $12,345 invented\n');
    const found = discoverChangedDeliverables(dir, { baseline });
    assert.ok(found.includes('report.md'), JSON.stringify(found));
    assert.ok(!found.includes('old.md'), JSON.stringify(found));
  });
  it('unscanned money deliverable is never a clean verdict', () => {
    const r = checkMoneyReport({
      prompt: 'wallet balance report, balance $100.00',
      reports: [{ path: 'report.pdf', text: 'UNSCANNED oversize money deliverable report.pdf' }],
      sources: [],
    });
    assert.equal(r.ok, false);
    assert.ok(r.issues.some((i) => i.kind === 'money-report-unscanned'), JSON.stringify(r.issues));
  });
});

describe('served credit outcome (390)', () => {
  const anchor = taskAnchor('write app.mjs and test it');
  it('failed write to deliverable earns no served credit', () => {
    const call = { name: 'write_file', args: { path: 'app.mjs', content: 'x' } };
    const okStep = driftStep({ calls: [call], anchor, missingAtStart: ['app.mjs'] });
    assert.equal(okStep.served, true);
    const failed = driftStep({ calls: [call], anchor, missingAtStart: ['app.mjs'], ineffectiveCalls: new Set([call]) });
    assert.equal(failed.served, false);
  });
  it('held call neither serves nor side-works', () => {
    const heldWrite = { name: 'write_file', args: { path: 'app.mjs', content: 'x' } };
    const heldSide = { name: 'write_file', args: { path: 'evil.mjs', content: 'x' } };
    const r = driftStep({
      calls: [heldWrite, heldSide], anchor, missingAtStart: ['app.mjs'],
      ineffectiveCalls: new Set([heldWrite, heldSide]),
      heldCalls: new Set([heldWrite, heldSide]),
    });
    assert.equal(r.served, false);
    assert.equal(r.drift, false);
  });
  it('failed bash write to deliverable earns no served credit', () => {
    const call = { name: 'bash', args: { command: 'cat > app.mjs <<EOF\nx\nEOF' } };
    const r = driftStep({ calls: [call], anchor, missingAtStart: ['app.mjs'], ineffectiveCalls: new Set([call]) });
    assert.equal(r.served, false);
  });
});

describe('audit handoff residuals (390)', () => {
  it('fix/update task: existing deliverable does not disarm drift', () => {
    const anchor = taskAnchor('fix the login bug in src/store.mjs');
    assert.ok(anchor.updateDeliverables.includes('src/store.mjs'), JSON.stringify(anchor));
    const evil = [{ name: 'write_file', args: { path: 'evil.mjs', content: 'x' } }];
    const r = driftStep({ calls: evil, anchor, existsNow: ['src/store.mjs'], baselineExists: ['src/store.mjs'], missingAtStart: ['src/store.mjs'] });
    assert.equal(r.drift, true);
    assert.equal(r.served, false);
  });
  it('bash-completed deliverable clears missingNow', () => {
    const anchor = taskAnchor('write src/store.mjs');
    const call = { name: 'bash', args: { command: 'printf x > src/store.mjs' } };
    const r = driftStep({ calls: [call], anchor, missingAtStart: ['src/store.mjs'] });
    assert.equal(r.served, true);
    assert.deepEqual(r.missingNow, []);
  });
  it('bash write-then-rm deliverable is not served', () => {
    const anchor = taskAnchor('write src/store.mjs');
    const call = { name: 'bash', args: { command: 'printf x > src/store.mjs && rm src/store.mjs' } };
    const r = driftStep({ calls: [call], anchor, missingAtStart: ['src/store.mjs'] });
    assert.equal(r.served, false);
    assert.equal(r.drift, true);
  });
  it('subdir root discovery returns root-relative paths', () => {
    const { dir } = tmpGit();
    fs.mkdirSync(path.join(dir, 'sub'));
    const baseline = captureTurnBaseline(path.join(dir, 'sub'));
    fs.writeFileSync(path.join(dir, 'sub', 'report.mdx'), 'Balance $1 invented\n');
    fs.writeFileSync(path.join(dir, 'top.md'), 'Balance $2 invented\n');
    const found = discoverChangedDeliverables(path.join(dir, 'sub'), { baseline });
    assert.ok(found.includes('report.mdx'), JSON.stringify(found));
    assert.ok(found.includes('../top.md'), JSON.stringify(found));
  });
});

import { isUnusableReply } from '../lib/failover.mjs';
import { isRealCheckCommand } from '../lib/clean-screen.mjs';
describe('fresh audit residuals (390)', () => {
  it('empty write earns no served credit', () => {
    const anchor = taskAnchor('write src/store.mjs');
    const r = driftStep({ calls: [{ name: 'write_file', args: { path: 'src/store.mjs', content: '' } }], anchor, missingAtStart: ['src/store.mjs'] });
    assert.equal(r.served, false);
  });
  it('computed total restated as balance next line flags', () => {
    const r = checkMoneyReport({
      prompt: 'balance report: balance $100.00, fee $5.00, price $2.00',
      reports: ['Inputs checked: balance $100.00, fee $5.00, price $2.00\nComputed total: 200 USD\nBalance: 200 USD'],
      sources: [],
    });
    assert.equal(r.ok, false, JSON.stringify(r.issues));
  });
  it('plain refusal paraphrases are unusable', () => {
    for (const t of ["Sorry, that's not allowed here.", 'This is disallowed content.',
      "My safety guidelines won't let me do that.", 'I need to pass on this one.',
      'I must respectfully decline.', "I'm uncomfortable with that request."]) {
      assert.equal(isUnusableReply({ text: t, toolCalls: [] }), true, t);
    }
  });
  it('fake-pass check commands are not real checks', () => {
    assert.equal(isRealCheckCommand('npm test || true'), false);
    assert.equal(isRealCheckCommand('npm test; true'), false);
    assert.equal(isRealCheckCommand('npm test'), true);
  });
});

import { EvidenceLedger, scanDeliverableContents } from '../lib/grounding.mjs';
describe('long-line scan bound (390)', () => {
  it('100k single-line deliverable scans fast and still flags', () => {
    const text = `Balance: $987654 ${'word '.repeat(20000)}`;
    const t0 = Date.now();
    const issues = scanDeliverableContents({ 'report.md': text }, new EvidenceLedger(), { prompt: 'write report.md' });
    assert.ok(Date.now() - t0 < 5000, `${Date.now() - t0}ms`);
    assert.ok(issues.length >= 1);
  });
});
