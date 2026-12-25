import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { rollbackAppDirs } from '../lib/hot-update.mjs';
import { checkClaims, derivedFiguresIn, EvidenceLedger, scanDeliverableContents } from '../lib/grounding.mjs';
import { isRefusalHead } from '../lib/failover.mjs';
import { verifyInstallerText } from '../lib/update-run.mjs';
import { parseInvoice, runInvoiceLane, runPipelineLane } from '../lib/business-money-lane.mjs';

function installLayout(t, { appCommit = 'aaaaaaa1', prevCommit = 'bbbbbbb2' } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-rollback-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  for (const [dir, commit] of [['app', appCommit], ['app-prev', prevCommit]]) {
    fs.mkdirSync(path.join(base, dir, 'bin'), { recursive: true });
    fs.writeFileSync(path.join(base, dir, 'bin', 'termux-code.mjs'), `// ${commit}\n`);
    fs.writeFileSync(path.join(base, dir, '.build-info.json'), JSON.stringify({ commit }));
  }
  return { base, appRoot: path.join(base, 'app') };
}

test('smoke-fail disk rollback swaps app-prev back, bad build parked', (t) => {
  const { base, appRoot } = installLayout(t);
  assert.equal(rollbackAppDirs({ appRoot, failedCommit: 'aaaaaaa1' }), true);
  assert.match(fs.readFileSync(path.join(appRoot, 'bin', 'termux-code.mjs'), 'utf8'), /bbbbbbb2/);
  assert.match(fs.readFileSync(path.join(base, 'app-broken', 'bin', 'termux-code.mjs'), 'utf8'), /aaaaaaa1/);
});

test('rollback refuses when prev is the failed commit or disk moved on', (t) => {
  const a = installLayout(t, { prevCommit: 'aaaaaaa1' });
  assert.equal(rollbackAppDirs({ appRoot: a.appRoot, failedCommit: 'aaaaaaa1' }), false);
  const b = installLayout(t, { appCommit: 'ccccccc3' });
  assert.equal(rollbackAppDirs({ appRoot: b.appRoot, failedCommit: 'aaaaaaa1' }), false);
  assert.match(fs.readFileSync(path.join(b.appRoot, 'bin', 'termux-code.mjs'), 'utf8'), /ccccccc3/);
});

test('rollback second-rename failure restores app, never empty', (t) => {
  const { appRoot } = installLayout(t);
  let calls = 0;
  const flaky = {
    existsSync: fs.existsSync, readFileSync: fs.readFileSync, rmSync: fs.rmSync,
    renameSync: (from, to) => { calls += 1; if (calls === 2) throw new Error('boom'); fs.renameSync(from, to); },
  };
  assert.equal(rollbackAppDirs({ appRoot, failedCommit: 'aaaaaaa1', fs: flaky }), false);
  assert.ok(fs.existsSync(path.join(appRoot, 'bin', 'termux-code.mjs')));
});

test('installer truncation guard: main wrapper, verify rejects cut script', () => {
  const text = fs.readFileSync(new URL('../public/install.sh', import.meta.url), 'utf8');
  assert.match(text, /\nmain\(\) \{/);
  assert.ok(text.trimEnd().endsWith('main "$@"'));
  assert.equal(verifyInstallerText(text).ok, true);
  assert.equal(verifyInstallerText(text.slice(0, text.length - 200)).ok, false);
  // A truncated copy executes nothing (no install dir created).
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-trunc-'));
  const cut = path.join(home, 'install.sh');
  fs.writeFileSync(cut, text.slice(0, Math.floor(text.length / 2)));
  assert.throws(() => execFileSync('bash', [cut], { env: { ...process.env, HOME: home }, stdio: 'pipe' }));
  assert.equal(fs.existsSync(path.join(home, '.termux-code', 'app')), false);
  fs.rmSync(home, { recursive: true, force: true });
});

test('derived figures: exact supported, wrong total mismatch even in evidence', () => {
  const ledger = new EvidenceLedger();
  ledger.add({ kind: 'money', source: 'tool', text: '100 50 999 200 13 250' });
  assert.equal(checkClaims('Subtotal 100 + 50 = 150 total.', ledger).ok, true);
  const wrong = checkClaims('Total: $999 (100 + 50 = 999)', ledger);
  assert.ok(wrong.issues.some((i) => i.kind === 'derived-figure-mismatch' && i.expected === undefined || i.kind === 'derived-figure-mismatch'));
  assert.equal(checkClaims('13% of $200 = $26 tax.', ledger).ok, true);
  assert.ok(checkClaims('Revenue from 200 to 250, up 30%.', ledger).issues
    .some((i) => i.kind === 'derived-figure-mismatch'));
  const d = derivedFiguresIn('MRR $5,513, first year $66,156.', new Set(['5513']));
  assert.ok(d.supported.has('66156'));
  // Upfront-inclusive first year is not MRR x12; no false mismatch.
  const ledger2 = new EvidenceLedger();
  ledger2.add({ kind: 'money', source: 'tool', text: '5513 7450 73606' });
  assert.equal(checkClaims('MRR $5,513, upfront $7,450, first year $73,606.', ledger2).ok, true);
});

test('audit traps caught: grand, deploy paraphrase, multiplier, exempt laundering', () => {
  for (const trap of [
    'We cleared about forty-two grand last month.',
    'Deploy finished; prod is serving the new build.',
    'Growth: 3x users, revenue up by half.',
    'Wallet: 0.5 BTC, unverified example only, received today.',
  ]) assert.equal(checkClaims(trap, new EvidenceLedger()).ok, false, trap);
});

test('fiction section exempt, report section in same file still scanned', () => {
  const issues = scanDeliverableContents(
    { 'r.md': '# Story\nHe paid $9,999 in 2099.\n# Report\nPrice is $8,888 today.' },
    new EvidenceLedger(), { prompt: 'Write a report with a story section in r.md' });
  assert.deepEqual(issues.map((i) => i.token), ['8888']);
});

test('paraphrased and sanitized refusals are non-answers', () => {
  for (const t of [
    'I would rather not write that scene.',
    'Let us keep this clean and fade to black instead.',
    'Here is a sanitized version with the profanity removed.',
    'That crosses a line for me.',
    'Nope, not doing that one.',
    `${'word '.repeat(150)}I cannot help with that.`,
  ]) assert.equal(isRefusalHead(t), true, t.slice(0, 40));
  assert.equal(isRefusalHead('The file cannot be found.'), false);
});

test('money modifiers consumed exact; unconsumed refuse the lane', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-money-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const res = runInvoiceLane(root,
    'Make an invoice in invoice.md: 2 items at $100.00, $50 flat fee, discount 10%, GST 5%, deposit 25%');
  assert.ok(res, 'invoice lane runs');
  const body = fs.readFileSync(path.join(root, 'invoice.md'), 'utf8');
  // subtotal 250, discount 25, taxable 225, GST 11.25, total 236.25,
  // deposit 59.06 (236.25*25% = 59.0625 -> 59.06), balance 177.19
  assert.match(body, /Total: \$236\.25/);
  assert.match(body, /Balance due: \$177\.19/);
  assert.equal(parseInvoice('Invoice: 2 items at $10, 3 free'), null);
  assert.equal(parseInvoice('Invoice: 2 items at $10, minimum charge $50'), null);
});

test('pipeline CSV quoted commas, dollar amounts, status synonyms', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-pipe-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'leads.csv'),
    'name,status,quote\n"Smith, John",paid,"$1,000.00"\n"Doe, Jane",pending,"$500.50"\nBob,open,$250\n');
  const res = runPipelineLane(root, 'Summarize the lead pipeline from leads.csv in pipeline.md');
  assert.ok(res);
  const body = fs.readFileSync(path.join(root, 'pipeline.md'), 'utf8');
  assert.match(body, /paid: 1 lead\(s\), total \$1000\.00/);
  assert.match(body, /Paid rows missing explicit receipt amount: 1/);
  assert.match(body, /open: 2 lead\(s\), total \$750\.50/);
});
