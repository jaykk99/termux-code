import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createNarrationDeduper } from '../lib/clean-screen.mjs';
import { autoContinueDecision } from '../lib/not-done.mjs';

test('nothing-answered + continuing pair prints once in 17 slices', () => {
  const d = createNarrationDeduper();
  let pairs = 0;
  for (let i = 0; i < 17; i += 1) {
    const snag = d.note('provider-nothing-answered',
      '  Snag: nothing answered this time. Retrying on another model automatically.');
    const cont = d.note(`continuing|resolve open error: ${14 + i} exit 1`,
      `  Continuing on: resolve open error: ${14 + i} exit 1...`);
    if (snag || cont) pairs += 1;
    d.forget(); // passing check re-arm must not resurrect provider snag
  }
  assert.equal(pairs, 1);
});

test('provider failure slices bounded honest partial', () => {
  let failed = 0; let slices = 0; let stopped = false;
  for (let i = 0; i < 20; i += 1) {
    const m = { stopReason: 'provider_error', verification: 'not_run',
      remainingDeliverables: ['x.mjs'], summaryPlan: [{ text: 'a', done: false }] };
    const d = autoContinueDecision(m, { prevRemainingCount: 2, failedSlices: failed, continuations: i });
    slices += 1;
    if (d.action === 'stop') { stopped = true; break; }
    if (d.failedSlice) failed += 1;
  }
  assert.equal(stopped, true);
  assert.ok(slices <= 7, `slices=${slices}`);
});
