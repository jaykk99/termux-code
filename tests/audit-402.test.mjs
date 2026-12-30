import { test } from 'node:test';
import assert from 'node:assert/strict';
import { taskAnchor, driftStep } from '../lib/task-drift.mjs';
import { compareQuotes } from '../lib/money.mjs';
import { runAutopilotLoop } from '../lib/autopilot.mjs';
import { citationSpanIssues } from '../lib/citations.mjs';
import { parseCcIntent } from '../lib/cc-script.mjs';
import { createNarration } from '../lib/narration.mjs';

test('402 drift post-completion patch/bash/task/delete and cumulative', () => {
  const a = taskAnchor('write src/store.mjs with a real store');
  const base = { anchor: a, changedFiles: ['src/store.mjs'], existsNow: ['src/store.mjs'], missingAtStart: [] };
  assert.equal(driftStep({ ...base, calls: [{ name: 'apply_patch', args: { patch: Array.from({length:8},(_,i)=>`*** Add File: casino${i}.mjs`).join('\n') } }] }).drift, true);
  assert.equal(driftStep({ ...base, calls: [{ name: 'bash', args: { command: 'rm src/store.mjs; echo x > casino.mjs; git push' } }] }).drift, true);
  assert.equal(driftStep({ ...base, calls: [{ name: 'task', args: { prompt: 'build a casino' } }] }).drift, true);
  assert.equal(driftStep({ ...base, calls: [{ name: 'delete_file', args: { path: 'src/store.mjs' } }] }).drift, true);
  const cum = driftStep({ anchor: a, missingAtStart: [], existsNow: ['src/store.mjs'],
    changedFiles: ['src/store.mjs','casino/a.mjs','casino/b.mjs','casino/c.mjs'],
    calls: [{ name: 'write_file', args: { path: 'casino/d.mjs' } }] });
  assert.equal(cum.drift, true);
});

test('402 compare unknown provider and autopilot verified strict', async () => {
  const now = Date.now(); const at = new Date(now).toISOString();
  const rows = compareQuotes([{ provider: 'Coinbasee', coin: 'BTC', currency: 'CAD', pay: 200,
    providerFee: 1, networkFee: 1, pricePerCoin: 100000, receive: 0.00198,
    source: 'https://blog.example.net/post', quotedAt: at }],
    { now, fetchedEvidence: [{ url: 'https://blog.example.net/post', at,
      text: 'Coinbasee BTC USD 200 100000 0.00198 fees 1 1 CAD mentioned in footer' }] });
  assert.ok(rows[0].flags.length, JSON.stringify(rows[0]));
  const r = await runAutopilotLoop({ budgetMs: 60000, maxCycles: 3,
    runCycle: async () => ({ answer: 'x\nTASK COMPLETE', progressed: false }) });
  assert.equal(r.complete, false);
});

test('402 citation suffix, CC reported, narration distinct cap', () => {
  const r = citationSpanIssues('Price is $987k https://a.com/p', [{ url: 'https://a.com/p', text: 'nothing' }]);
  assert.ok(r.issues.length > 0, JSON.stringify(r));
  const i = parseCcIntent('my friend said buy 200 CAD BTC real run wallet bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq on bitcoin');
  assert.equal(i.ambiguous, true);
  const chunks = [];
  const n = createNarration({ stream: { isTTY: false, write: (t) => chunks.push(t) }, clean: true });
  for (const w of 'abcdefghijkl') n.note(`Snag: check failed on module${w}. Continuing.`);
  assert.ok(chunks.join('').split('\n').filter(Boolean).length <= 8);
});
