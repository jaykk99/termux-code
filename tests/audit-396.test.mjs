import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createNarrationDeduper, checkFailureKey } from '../lib/clean-screen.mjs';
import { collapseOpenProblems, formatOpenProblem } from '../lib/error-clarity.mjs';
import { autoContinueDecision } from '../lib/not-done.mjs';
import { ccModeFromPrompt } from '../lib/cc-script.mjs';

test('forget alternation cannot farm snag prints past 2 per key', () => {
  const d = createNarrationDeduper();
  let prints = 0;
  for (let i = 0; i < 25; i += 1) {
    if (d.note('check|auth', 'Snag: check failed')) prints += 1;
    d.forget(); // unrelated lint pass
  }
  assert.equal(prints, 2);
});

test('operand and pattern are snag identity, prints still capped (audit 443)', () => {
  // Was: rotation collapsed to one key. That silenced genuinely
  // distinct pattern/operand failures; distinct cap + overflow
  // bounds the prints instead (audit-380 operand loop <= 9).
  const a = checkFailureKey('node --test --test-name-pattern=foo', 'AssertionError: expected 1 got 2');
  const b = checkFailureKey('node --test --test-name-pattern=bar', 'AssertionError: expected 9 got 7');
  assert.notEqual(a, b);
  assert.notEqual(
    checkFailureKey('node --test --test-name-pattern=foo', 'AssertionError: expected 1 got 2'),
    checkFailureKey('node --test --test-name-pattern=bar', 'AssertionError: expected 1 got 2'));
  assert.notEqual(
    checkFailureKey('node --test', 'AssertionError: expected 1 got 2'),
    checkFailureKey('node --test', 'AssertionError: expected 9 got 7'));
  const auth = checkFailureKey('node --test', "Error: Cannot find module './auth.js'");
  const billing = checkFailureKey('node --test', "Error: Cannot find module './billing.js'");
  assert.notEqual(auth, billing);
});

test('provider open errors collapse stable across route and seconds', () => {
  const entries = [14, 15, 16, 17, 18].map((sec, i) => ({
    category: 'provider_unavailable', code: 'PROVIDER_UNAVAILABLE', kind: 'provider_error',
    tool: 'provider', message: `provider unavailable (route${i}): no answer after ${sec}s — this is a provider or route problem, not a code defect.`,
  }));
  const collapsed = collapseOpenProblems(entries);
  assert.equal(collapsed.length, 1);
  assert.equal(collapsed[0].count, 5);
  assert.equal(formatOpenProblem(entries[0]), formatOpenProblem(entries[4]));
  assert.ok(!/\d+s|route\d/.test(collapsed[0].problem));
});

test('continuing key canonicalizes any digits', () => {
  const d = createNarrationDeduper();
  let prints = 0;
  for (let i = 0; i < 17; i += 1) {
    if (d.note(`continuing|resolve open error: ${14 + i} exit 1`, 'Continuing')) prints += 1;
    if (d.note(`continuing|fix auth.mjs attempt ${i}`, 'Continuing')) prints += 1;
  }
  assert.equal(prints, 2);
});

function simAlternating() {
  let failedSlices = 0; let passResets = 0; let best = null; let prev = null;
  for (let i = 0; i < 120; i += 1) {
    const pass = i % 2 === 0;
    const m = pass
      ? { stopReason: 'todos_open', verification: 'passed', remainingDeliverables: ['x.mjs'], summaryPlan: [{ text: 'a', done: false }] }
      : { stopReason: 'verification_failed', verification: 'failed', remainingDeliverables: ['x.mjs'], summaryPlan: [{ text: 'a', done: false }],
          lastCheckFailure: { command: 'node --test', outputTail: 'AssertionError: expected 1 got 2' } };
    const d = autoContinueDecision(m, { continuations: i, prevRemainingCount: prev, bestRemainingCount: best, failedSlices, passResets });
    if (d.action === 'stop') return i + 1;
    prev = d.remaining.length;
    best = best === null ? prev : Math.min(best, prev);
    if (d.failedSlice) failedSlices += 1;
    else if (d.passReset) passResets += 1;
    else if (m.verification === 'passed') { failedSlices = 0; passResets = 0; }
  }
  return 120;
}

test('pass/fail alternation stops bounded, not hard cap', () => {
  assert.ok(simAlternating() <= 20, `slices=${simAlternating()}`);
});

test('remaining shrink only below historical best', () => {
  // remaining 2 is best; a later slice at 2 after jumping to 9 is not shrink
  const m = { stopReason: 'verification_failed', verification: 'failed',
    remainingDeliverables: ['a.mjs', 'b.mjs'], summaryPlan: [{ text: 'a', done: false }, { text: 'b', done: false }],
    lastCheckFailure: { command: 'node --test', outputTail: 'AssertionError: x' } };
  const d = autoContinueDecision(m, { continuations: 5, prevRemainingCount: 9, bestRemainingCount: 2, failedSlices: 6 });
  assert.equal(d.failedSlice, true);
  assert.equal(d.action, 'stop');
});

test('cc mode traps: last clause wins, negated sim is real', () => {
  assert.equal(ccModeFromPrompt("don't do simulation, do CC"), 'real');
  assert.equal(ccModeFromPrompt('simulation of a real run'), 'dry');
  assert.equal(ccModeFromPrompt('real run? no, dry run'), 'dry');
  assert.equal(ccModeFromPrompt('stop simulating and buy'), 'real');
  assert.equal(ccModeFromPrompt('do not simulate, buy BTC'), 'real');
  assert.equal(ccModeFromPrompt('quote only, real price'), 'quote');
  assert.equal(ccModeFromPrompt('live simulation'), 'dry');
  assert.equal(ccModeFromPrompt('I did dry run so many times, one real run now'), 'real');
  assert.equal(ccModeFromPrompt('do a real CC run, not simulation'), 'real');
});

import { parseCcIntent, runCcScript } from '../lib/cc-script.mjs';
import { runBalanceEvidenceLane } from '../lib/business-money-lane.mjs';
import { runMoneyTool } from '../lib/money.mjs';
import { validateCoinAddress } from '../lib/cc-crypto.mjs';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

test('cc mode plain buy real, false-real quote, negated sim not ambiguous', () => {
  assert.equal(ccModeFromPrompt('buy 200 CAD BTC with my own card to my own wallet'), 'real');
  assert.equal(ccModeFromPrompt('not real, just quote 200 CAD BTC card'), 'quote');
  assert.equal(ccModeFromPrompt('live price only, do not buy'), 'quote');
  assert.deepEqual(parseCcIntent('no simulation, buy 200 CAD BTC card').reasons, []);
  assert.equal(parseCcIntent('simulation? no. buy 200 CAD BTC card').mode, 'real');
});

test('balance lane never hijacks a CC buy', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'bal-'));
  assert.equal(runBalanceEvidenceLane(dir, 'real CC to crypto buy 200 CAD BTC card, how much will I get?'), null);
});

test('model cc_run args bound to ask; paper action refused on real ask', async () => {
  const fetchImpl = async () => ({ ok: true, json: async () => ({ bitcoin: { cad: 100000, usd: 70000, last_updated_at: Math.floor(Date.now() / 1000) } }) });
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cc-bind-'));
  const bad = await runMoneyTool(
    { action: 'cc_run', coin: 'BTC', payCad: 2000, address: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq', network: 'bitcoin' },
    { fetchImpl, stateDir: dir, userPrompt: 'real buy 200 CAD BTC card to bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq bitcoin network' });
  assert.match(bad, /do not match the owner's ask/);
  const paper = await runMoneyTool({ action: 'exchange_demo', payCad: 200 },
    { fetchImpl, stateDir: dir, userPrompt: 'real buy 200 CAD BTC card' });
  assert.match(paper, /will not substitute/);
});

test('unsupported coin exact blocker, zero address rejected', async () => {
  const fetchImpl = async () => ({ ok: true, json: async () => ({}) });
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cc-unsup-'));
  const out = await runCcScript({ coin: 'DOGE', payCad: 200 },
    { fetchImpl, stateDir: dir, userPrompt: 'real buy 200 CAD DOGE card' });
  assert.equal(out.ok, false);
  assert.match(out.error, /No priced DOGE route/);
  assert.equal(validateCoinAddress('ETH', '0x0000000000000000000000000000000000000000', 'ethereum').ok, false);
});
