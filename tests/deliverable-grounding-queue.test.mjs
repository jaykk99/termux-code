import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EvidenceLedger, scanDeliverableContents } from '../lib/grounding.mjs';
import { runLongFormLane, hedgeDelayForRoutes } from '../lib/long-form-lane.mjs';
import { discoverTestCommand, workspacePreflight } from '../lib/workspace-preflight.mjs';

test('deliverable scan catches invented price/url/function in report file', () => {
  const issues = scanDeliverableContents(
    { 'report.md': 'The current price is $4,821 today.\nSee https://fake-api.example-xyz.com/v9 for fetchUserById.\n' },
    new EvidenceLedger(), { prompt: 'Write a research report in report.md' });
  assert.ok(issues.length >= 2, JSON.stringify(issues));
  assert.ok(issues.every((i) => i.path === 'report.md'));
});

test('deliverable scan: fiction exempt, design entity-skip, evidenced claim passes', () => {
  assert.deepEqual(scanDeliverableContents(
    { 'story.md': 'She paid $9,999 in the year 2099 at https://nowhere.example-xyz.com.\n' },
    new EvidenceLedger(), { prompt: 'Write a story in story.md' }), []);
  const design = scanDeliverableContents(
    { 'design.md': 'Add `parseInvoiceTotal` in lib/billing.mjs.\n' },
    new EvidenceLedger(), { prompt: 'Write a design doc in design.md' });
  assert.ok(!design.some((i) => /^invented-/.test(i.kind)), JSON.stringify(design));
  const ledger = new EvidenceLedger();
  ledger.add({ kind: 'money_price', source: 'price tool', text: 'price $200 today' });
  ledger.add({ kind: 'money_price', source: 'second tool', text: 'price $200' });
  const ok = scanDeliverableContents(
    { 'report.md': 'The current price is $200 today.\n' }, ledger,
    { prompt: 'Write a research report in report.md' });
  assert.deepEqual(ok, []);
});

test('hedge delay adapts to first route eta', () => {
  assert.equal(hedgeDelayForRoutes([{ eta: 120 }]), 0);
  assert.equal(hedgeDelayForRoutes([{ eta: 45 }]), 5_000);
  assert.equal(hedgeDelayForRoutes([{ eta: 5 }]), 20_000);
  assert.equal(hedgeDelayForRoutes([{}]), 15_000);
});

test('hedged loser is cancelled server-side with its job id', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lf-cancel-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cancelled = [];
  const prose = Array.from({ length: 220 }, (_, i) => `grit${'abcdefghij'[i%10]}${'klmnopqrst'[Math.floor(i/10)%10]}${'uvwxyzabcd'[Math.floor(i/100)%10]}`).join(' ');
  const out = await runLongFormLane(root, 'Write a story of at least 200 words in story.md', {
    routes: [{ id: 'slow', provider: 'horde' }, { id: 'fast', provider: 'horde' }],
    hedgeMs: 0,
    cancelJob: async (route, jobId) => { cancelled.push([route.id, jobId]); },
    complete: async (route, msgs, opts) => {
      opts.onJobId(`job-${route.id}`);
      if (route.id === 'slow') {
        await new Promise((res, rej) => {
          opts.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), {})), { once: true });
          setTimeout(res, 5_000).unref?.();
        });
        return { text: prose };
      }
      return { text: prose };
    },
  });
  assert.ok(out?.complete, JSON.stringify(out));
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(cancelled, [['slow', 'job-slow']]);
});

test('factual long-form deliverable with invented claim ships labelled, not complete', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lf-ground-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const prose = ('The current price is $4,821 today and revenue doubled. ' +
    Array.from({ length: 220 }, (_, i) => `detail${'abcdefghij'[i%10]}${'klmnopqrst'[Math.floor(i/10)%10]}${'uvwxyzabcd'[Math.floor(i/100)%10]}`).join(' '));
  const out = await runLongFormLane(root, 'Write an explanation of at least 200 words in explain.md', {
    routes: [{ id: 'a', provider: 'horde' }],
    complete: async () => ({ text: prose }),
  });
  assert.equal(out.complete, false);
  assert.ok(out.groundingIssues.length >= 1);
  assert.match(fs.readFileSync(path.join(root, 'explain.md'), 'utf8'), /unverified/);
  assert.match(out.answer, /unverified/);
});

test('preflight never runs bare node --test over nested temp dirs', (t) => {
  assert.equal(discoverTestCommand('/tmp', ['tc-bench/a.test.mjs', 'deep/nested/b.test.mjs']), null);
  assert.equal(discoverTestCommand('/tmp', ['tests/a.test.mjs']), 'node --test tests/a.test.mjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'preflight-polluted-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (let i = 0; i < 60; i++) {
    fs.mkdirSync(path.join(root, `bench-${i}`), { recursive: true });
    fs.writeFileSync(path.join(root, `bench-${i}`, 'x.test.mjs'), "import {test} from 'node:test'; test('x', async () => { await new Promise(r => setTimeout(r, 5000)); });\n");
    fs.writeFileSync(path.join(root, `bench-${i}`, 'x.mjs'), 'export const x = 1;\n');
  }
  const started = Date.now();
  const pre = workspacePreflight(root, { prompt: 'Fix the repository code' });
  assert.ok(Date.now() - started < 10_000, 'preflight must not execute nested temp tests');
  assert.equal(pre.testCommand, null);
});
