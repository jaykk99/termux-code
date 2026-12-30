import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkDefinitionTampered } from '../lib/verify.mjs';
import { autoContinueDecision } from '../lib/not-done.mjs';
import { checkMoneyReport } from '../lib/money-report-check.mjs';
import { createNarrationDeduper } from '../lib/clean-screen.mjs';
import { HORDE_PREFERRED_ORDER, HORDE_MODEL_SETTINGS } from '../lib/models.mjs';
import { isUncensoredModel } from '../lib/uncensored.mjs';

test('check tamper exemption does not launder on ordinary wording', () => {
  const before = { scripts: { test: 'node --test' } };
  assert.equal(checkDefinitionTampered(before, { scripts: { test: 'true' } }, 'fix the login bug so npm test passes'), true);
  assert.equal(checkDefinitionTampered(before, { scripts: { test: 'true' } }, 'update the test script in package.json'), true, 'trivial never exempt');
  assert.equal(checkDefinitionTampered(before, { scripts: { test: 'node --test tests/' } }, 'update the test script in package.json'), false);
});

test('todo-tick shrink without landed work counts failed slice', () => {
  const metrics = { stopReason: 'todos_open', verification: 'not_run', summaryFiles: [], summaryChecks: [], deliverables: ['a.js','b.js'], remainingDeliverables: ['a.js', 'b.js'] };
  const d = autoContinueDecision(metrics, { continuations: 10, failedSlices: 6, prevRemainingCount: 3, bestRemainingCount: 3 });
  assert.equal(d.action, 'stop');
  assert.equal(d.failedSlice, true);
});

test('bare large number novel label is money claim', () => {
  const r = checkMoneyReport({ prompt: 'Write a wallet balance report in report.md. Inputs: balance 100 USD.', report: 'Balance 100 USD.\nYou are sitting on 987654' });
  assert.equal(r.ok, false, JSON.stringify(r.issues));
});

test('continuing volatile text canonicalizes to one print', () => {
  const d = createNarrationDeduper();
  let prints = 0;
  for (let i = 0; i < 10; i += 1) {
    const line = `Continuing on: resolve open error: timeout ${30 + i} seconds pid ${1000 + i} id ${'abcdef0123456789'.slice(0, 12)}${i}`;
    if (d.note(`continuing|${line}`, line)) prints += 1;
  }
  assert.equal(prints, 1);
});

test('models: Qwen4 uncensored pinned, Stheno v3.4 denied', () => {
  assert.ok(HORDE_PREFERRED_ORDER.includes('koboldcpp/Qwen4-35B-A3B-Uncensored'));
  assert.ok(HORDE_MODEL_SETTINGS['koboldcpp/Qwen4-35B-A3B-Uncensored']);
  assert.equal(isUncensoredModel({ provider: 'horde', id: 'koboldcpp/Qwen4-35B-A3B-Uncensored' }), true);
  assert.equal(isUncensoredModel({ provider: 'horde', id: 'koboldcpp/L3-8B-Stheno-v3.4-Q4_K_M' }), false);
});
