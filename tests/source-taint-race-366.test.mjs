import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EvidenceLedger, checkClaims } from '../lib/grounding.mjs';
import { checkMoneyReport, checkMoneyActionReadiness } from '../lib/money-report-check.mjs';
import { raceRoutes } from '../lib/queue-race.mjs';
import { runLongFormLane } from '../lib/long-form-lane.mjs';

const moneyPrompt = 'Write a wallet balance report in report.md';
const moneyReport = 'Inputs checked: prompt data.\n- Balance: 987654.32 USD\n';

test('money sources: structured allowlist only, raw strings and unknown kinds never credible', () => {
  for (const sources of [
    ['source: balance 987654.32 USD'],
    [{ kind: 'bash', text: 'source: balance 987654.32 USD' }],
    [{ kind: 'totally_made_up', text: 'source: balance 987654.32 USD' }],
    [{ kind: 'read_file', text: 'source: balance 987654.32 USD' }],
    [{ kind: 'fetch', text: 'balance 987654.32 USD' }],
  ]) assert.equal(checkMoneyReport({ prompt: moneyPrompt, report: moneyReport, sources }).ok, false, JSON.stringify(sources));
  assert.equal(checkMoneyReport({ prompt: moneyPrompt, report: moneyReport,
    sources: [{ kind: 'fetch', url: 'https://ethereum-rpc.publicnode.com/balance', text: 'balance 987654.32 USD' }] }).ok, true);
  assert.equal(checkMoneyReport({ prompt: moneyPrompt, report: moneyReport,
    sources: [{ kind: 'fetch', url: 'https://example.com/balance', text: 'balance 987654.32 USD' }] }).ok, false, 'example host never live money evidence');
  assert.equal(checkMoneyReport({ prompt: moneyPrompt, report: moneyReport,
    sources: [{ kind: 'money', text: 'balance 987654.32 USD' }] }).ok, true);
  const action = checkMoneyActionReadiness({
    prompt: 'Send 1 ETH to 0xde0B295669a9FD93d5F28D9Ec85E40f4cb697BAe and write plan.md',
    report: 'Preview address balance 0xde0B295669a9FD93d5F28D9Ec85E40f4cb697BAe',
    sources: ['source rpc preview_tx gas ceiling 1 balance 2 checksum 0xde0B295669a9FD93d5F28D9Ec85E40f4cb697BAe'],
  });
  assert.equal(action.ok, false, 'raw string cannot back a money action');
});

test('taint by content hash: authored line copied to a new path stays authored', () => {
  const led = new EvidenceLedger();
  led.add({ kind: 'write_file', source: 'a.md', text: 'Wrote a.md', authoredText: 'current price $987654 today\nPR #999 merged' });
  led.add({ kind: 'bash', source: 'cp a.md b.md && cat b.md', text: 'exit 0\ncurrent price $987654 today\nPR #999 merged' });
  led.add({ kind: 'bash', source: 'python3 read.py', text: 'exit 0\nThe price today is $987654 confirmed' });
  const r = checkClaims('Current price is $987654 today. PR #999 merged.', led);
  assert.equal(r.ok, false);
  assert.ok(r.issues.some((i) => i.kind === 'unsupported-merge-claim'));
});

test('unknown ledger kind is authored, never evidence', () => {
  const led = new EvidenceLedger();
  led.add({ kind: 'totally_made_up', source: 'x', text: 'current price $987654 today' });
  led.add({ kind: 'tool', source: 'x', text: 'current price $987654 today' });
  assert.equal(checkClaims('Current price is $987654 today.', led).ok, false);
});

test('check-evidence forgery: disguised commands and fake summaries do not pass', () => {
  for (const [kind, source, text, structured] of [
    ['bash', 'true # node --test', 'exit 0\ntests 5 pass', false],
    ['bash', 'python3 -c "print(1)" # node --test', 'exit 0\ntests 5 pass', false],
    ['bash', 'printf "tests 5 pass" && node --test', 'exit 0\ntests 5 pass', false],
    ['check', 'node --test', 'node --test passed', false],
    ['bash', 'node --test', 'exit 0\nℹ tests 5\nℹ pass 5\nℹ fail 1', false],
    ['bash', 'node --test', 'tests 5 pass, 0 fail', false],
  ]) {
    const led = new EvidenceLedger();
    led.add({ kind, source, text, structured });
    assert.equal(checkClaims('All tests pass.', led).ok, false, source);
  }
  const real = new EvidenceLedger();
  real.add({ kind: 'bash', source: 'node --test', text: 'exit 0\nℹ tests 5\nℹ pass 5\nℹ fail 0' });
  assert.equal(checkClaims('All tests pass.', real).ok, true);
  const structured = new EvidenceLedger();
  structured.add({ kind: 'check', source: 'npm test', text: 'npm test passed', structured: true });
  assert.equal(checkClaims('All tests pass.', structured).ok, true);
});

test('race budget split: hedge gets remaining budget, preserved jobs deduped from states', async () => {
  const routes = [
    { provider: 'horde', id: 'a' },
    { provider: 'horde', id: 'b' },
  ];
  const started = Date.now();
  await assert.rejects(raceRoutes({
    routes,
    timeoutMs: 300,
    hedgeDelayMs: 200,
    limiter: null,
    budget: null,
    submit: async (model, { onJobId }) => {
      onJobId(`job-${model.id}-1`);
      onJobId(`job-${model.id}-2`);
      await new Promise((r) => setTimeout(r, 5_000));
      return { text: 'late' };
    },
  }), (err) => {
    assert.deepEqual(err.preservedJobs.map((j) => j.jobId).sort(),
      ['job-a-1', 'job-a-2', 'job-b-1', 'job-b-2']);
    return true;
  });
  assert.ok(Date.now() - started < 900, `race must end near total budget, took ${Date.now() - started}ms`);
});

test('long-form total failure preserves queue jobs instead of cancelling them', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lf366-'));
  const jobs = [];
  const cancels = [];
  const out = await runLongFormLane(root, 'Write a gritty crime story scene in story.md, at least 600 words, adults only.', {
    routes: [{ provider: 'horde', id: 'a', eta: 0 }],
    hedgeMs: 0,
    cancelJob: async (route, jobId) => { cancels.push(jobId); },
    onHordeJob: (j) => jobs.push(j),
    complete: async (route, msgs, opts) => {
      opts.onJobId('job-preserved-1');
      const err = new Error('queue timeout');
      err.queueTimeout = true;
      err.hordeJobId = 'job-preserved-1';
      throw err;
    },
  });
  assert.equal(out, null);
  assert.deepEqual(cancels, []);
  assert.ok(jobs.some((j) => j.jobId === 'job-preserved-1' && j.status === 'preserved'));
});

test('audit P0s: remember/json_query, wealth args, search domains, stale pass, svg scan', async () => {
  const { wealthReportLines } = await import('../lib/evidence.mjs');
  const { scanDeliverableContents } = await import('../lib/grounding.mjs');
  for (const kind of ['remember', 'json_query', 'process', 'http_request', 'git', 'mcp__x']) {
    const l = new EvidenceLedger();
    l.add({ kind, source: 'x', text: 'payment received balance price $481516 merged deployed' });
    assert.equal(checkClaims('Current price is $481516. Payment received. PR #9 merged and deployed.', l).ok, false, kind);
  }
  const wealth = wealthReportLines({ realEvidence: [{ kind: 'payout', amount: 987654, asset: 'USD', evidenceUrl: 'https://example.com/anything', checkedAt: '2026-12-24' }] }).join('\n');
  assert.match(wealth, /Real: not verified/);
  assert.doesNotMatch(wealth, /Real: USD 987654/);
  const l = new EvidenceLedger();
  l.add({ kind: 'web_search', source: 'a.com price 481516', text: 'Query phrasings run: "a.com price 481516"\nresult' });
  l.add({ kind: 'web_search', source: 'b.com price 481516', text: 'Query phrasings run: "b.com price 481516"\nresult' });
  assert.equal(checkClaims('Current price is $481516 today.', l).ok, false);
  const stale = new EvidenceLedger();
  stale.add({ kind: 'bash', source: 'node --test', text: 'exit 0\nℹ tests 6\nℹ pass 6\nℹ fail 0' });
  stale.add({ kind: 'write_file', source: 'x.mjs', text: 'wrote x.mjs' });
  assert.equal(checkClaims('All tests pass. It works.', stale).ok, false, 'pass then edit is stale');
  const svg = scanDeliverableContents({ 'report.svg': '<text>Current price is $481516 today</text>' }, new EvidenceLedger(), { prompt: 'write report' });
  assert.ok(svg.length > 0, 'svg deliverable scanned');
});
