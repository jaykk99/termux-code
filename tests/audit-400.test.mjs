import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCcIntent } from '../lib/cc-script.mjs';
import { runAutopilotLoop } from '../lib/autopilot.mjs';
import { taskAnchor, driftStep } from '../lib/task-drift.mjs';
import { createNarration } from '../lib/narration.mjs';
import { citationSpanIssues } from '../lib/citations.mjs';
import { compareQuotes } from '../lib/money.mjs';

test('400 CC network: on base parses, ambiguous real intent flagged', () => {
  const i = parseCcIntent('do a real CC to crypto run, 200 CAD to ETH, my own card, wallet 0x1111111111111111111111111111111111111111 on base, not simulation');
  assert.equal(i.network, 'base');
  const amb = parseCcIntent('buy 200 CAD BTC or 300 CAD ETH real run');
  assert.equal(amb.ambiguous, true);
});

test('400 autopilot: unverified TASK COMPLETE does not complete, paraphrase no-progress stops', async () => {
  let n = 0;
  const r = await runAutopilotLoop({
    budgetMs: 60_000, maxCycles: 40,
    runCycle: async () => ({ answer: `paraphrase ${++n % 2}\nTASK COMPLETE`, progressed: false, verified: false }),
  });
  assert.equal(r.complete, false);
  assert.ok(r.cycles.length <= 4, String(r.cycles.length));
  const ok = await runAutopilotLoop({
    budgetMs: 60_000,
    runCycle: async () => ({ answer: 'done\nTASK COMPLETE', progressed: true, verified: true }),
  });
  assert.equal(ok.complete, true);
});

test('400 drift: read-then-write sprawl and stub deliverable side writes drift', () => {
  const a = taskAnchor('Fix the login redirect bug');
  const known = Array.from({ length: 8 }, (_, i) => `casino/${String.fromCharCode(97 + i)}.mjs`);
  const d = driftStep({
    calls: known.map((p) => ({ name: 'write_file', args: { path: p, content: 'x' } })),
    anchor: a, knownFiles: known,
  });
  assert.equal(d.drift, true, JSON.stringify(d));
  const store = taskAnchor('write src/store.mjs');
  const stub = driftStep({
    calls: Array.from({ length: 8 }, (_, i) => ({ name: 'write_file', args: { path: `casino${i}.mjs`, content: 'x' } })),
    anchor: store, changedFiles: ['src/store.mjs'], existsNow: ['src/store.mjs'],
  });
  assert.equal(stub.drift, true, JSON.stringify(stub));
});

test('400 narration: Back/Tools A-B-A caps at 2 each', () => {
  const chunks = [];
  const n = createNarration({ stream: { isTTY: false, write: (t) => chunks.push(t) }, clean: true });
  for (let i = 0; i < 12; i += 1) {
    n.note('Back to your task: fix login');
    n.note('Tools are available; asking for the real call');
  }
  const lines = chunks.join('').split('\n').filter(Boolean);
  assert.ok(lines.length <= 4, lines.join('|'));
});

test('400 citation: cited entry binding and heading claim checked', () => {
  const fetched = [
    { url: 'https://a.com/page', text: 'nothing here' },
    { url: 'https://b.com/other', text: 'price 987654 footer' },
  ];
  const r = citationSpanIssues('Current price is 987654 https://a.com/page', fetched);
  assert.ok(r.issues.length > 0, JSON.stringify(r));
  const h = citationSpanIssues('# Current price is 987654 https://a.com/page', fetched);
  assert.ok(h.issues.length > 0);
});

test('400 compare_quotes: Coinbase Inc impersonation and zero fees unverified', async () => {
  const now = new Date().toISOString();
  const r = compareQuotes(
    [{ provider: 'Coinbase Inc', coin: 'BTC', currency: 'CAD', pay: 200, providerFee: 0, networkFee: 0, pricePerCoin: 100000, receive: 0.002, source: 'https://blog.example.net/post', quotedAt: now }],
    { fetchedEvidence: [{ url: 'https://blog.example.net/post', text: 'BTC 200 100000 0.002', at: now }] });
  const row = r.quotes?.[0] || r.rows?.[0] || r[0];
  assert.ok(row, JSON.stringify(r));
  assert.ok((row.flags || []).length > 0, JSON.stringify(row));
});
