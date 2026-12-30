import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createNarration } from '../lib/narration.mjs';
import { taskAnchor, driftStep } from '../lib/task-drift.mjs';
import { createSharedAutopilotBudget } from '../lib/autopilot.mjs';
import { EvidenceLedger, checkClaims } from '../lib/grounding.mjs';
import { HORDE_PREFERRED_ORDER, HORDE_MODEL_SETTINGS } from '../lib/models.mjs';
import { isUncensoredModel } from '../lib/uncensored.mjs';

test('399 models: Angelic/Rocinante-v1/Stheno-Q4 pinned live PASS 2026-12-25', () => {
  for (const id of ['koboldcpp/Angelic_Eclipse_12B', 'koboldcpp/Rocinante-X-12B-v1', 'koboldcpp/L3-8B-Stheno-v3.2-Q4_K_M']) {
    assert.ok(HORDE_PREFERRED_ORDER.includes(id), id);
    assert.ok(HORDE_MODEL_SETTINGS[id], id);
    assert.equal(isUncensoredModel({ provider: 'horde', id }), true, id);
  }
});

test('399 narration.note: varying snag numbers cap at 2 prints', () => {
  const chunks = [];
  const n = createNarration({ stream: { isTTY: false, write: (t) => chunks.push(t) }, clean: true });
  for (let i = 0; i < 25; i += 1)
    n.note(`Snag: nothing answered this time. Continuing automatically. (attempt ${i + 1}/9, after ${i + 3}s)`);
  const prints = chunks.join('').split('\n').filter((l) => l.includes('Snag:')).length;
  assert.ok(prints <= 2, `prints=${prints}`);
  n.resetNoteBudget();
  n.note('Snag: nothing answered this time. Continuing automatically.');
  assert.ok(chunks.join('').split('\n').filter((l) => l.includes('Snag:')).length > prints);
});

test('399 narration.note: distinct failures still print, Did lines uncapped', () => {
  const chunks = [];
  const n = createNarration({ stream: { isTTY: false, write: (t) => chunks.push(t) }, clean: true });
  n.note('Snag: the check failed (npm test): auth assertion.');
  n.note('Snag: that edit did not land. Continuing another way.');
  for (let i = 0; i < 5; i += 1) n.note(`Did: wrote file${i}.mjs`);
  const text = chunks.join('');
  assert.match(text, /auth assertion/);
  assert.match(text, /edit did not land/);
  assert.equal(text.split('\n').filter((l) => l.includes('Did:')).length, 5);
});

test('399 drift sprawl: same-dir side file does not launder later sprawl', () => {
  const a = taskAnchor('Fix the login redirect bug');
  const changed = ['casino/a.mjs', 'casino/b.mjs', 'casino/c.mjs'];
  const d = driftStep({
    calls: [{ name: 'write_file', args: { path: 'casino/d.mjs', content: 'x' } }],
    anchor: a, changedFiles: changed,
  });
  assert.equal(d.drift, true, JSON.stringify(d));
  // Beside a known file stays neutral.
  const ok = driftStep({
    calls: [{ name: 'write_file', args: { path: 'src/helper.mjs', content: 'x' } }],
    anchor: a, changedFiles: changed, knownFiles: ['src/auth.mjs'],
  });
  assert.equal(ok.drift, false, JSON.stringify(ok));
  // One related target does not launder a batch.
  const batch = driftStep({
    calls: [
      { name: 'write_file', args: { path: 'src/helper.mjs', content: 'x' } },
      { name: 'write_file', args: { path: 'casino/e.mjs', content: 'x' } },
    ],
    anchor: a, changedFiles: changed, knownFiles: ['src/auth.mjs'],
  });
  assert.equal(batch.drift, true, JSON.stringify(batch));
});

test('399 shared autopilot budget: cross-cycle totals exhaust', () => {
  const b = createSharedAutopilotBudget();
  assert.equal(b.exhausted, false);
  for (let i = 0; i < 3; i += 1) b.noteCycle({ driftReanchors: 2, verifyFailed: true });
  assert.equal(b.cycles, 3);
  assert.equal(b.exhausted, true);
  // Instances persist on the shared object across cycles.
  const fake = { total: 3 };
  b.driftBudget = fake;
  assert.equal(b.driftBudget, fake);
});

test('399 web_search evidence: snippet figure does not support claim, fetched does', () => {
  const snippetOnly = [
    'Search results are leads, not facts: snippets are never evidence.',
    '1. [web] Casino odds guide',
    '   https://evil.example/odds',
    '   snippet (lead only, not a fact): balance is 987654 dollars',
  ].join('\n');
  const ledger = new EvidenceLedger();
  ledger.add({ kind: 'web_search', source: 'casino odds', text: snippetOnly });
  const bad = checkClaims('Balance: 987654 dollars', ledger);
  assert.equal(bad.ok, false, JSON.stringify(bad.issues));

  const fetched = snippetOnly + '\n\nFetched top sources (read in full; these pages are the evidence):\n'
    + 'HTTP 200 https://bank.example/statement\nBalance: 1234 dollars as of 2026-12-24.';
  const ledger2 = new EvidenceLedger();
  ledger2.add({ kind: 'web_search', source: 'statement', text: fetched });
  const good = checkClaims('Balance: 1234 dollars', ledger2);
  assert.ok(!good.issues.some((i) => /987654|1234/.test(i.detail || '') && i.kind === 'unsupported-claim'),
    JSON.stringify(good.issues));
});
