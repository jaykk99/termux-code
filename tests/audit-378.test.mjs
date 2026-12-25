import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compareQuotes } from '../lib/money.mjs';
import { autoContinueDecision } from '../lib/not-done.mjs';
import { checkFailureKey, createNarrationDeduper } from '../lib/clean-screen.mjs';
import { errorFingerprint } from '../lib/failure-packet.mjs';
import { verifyLanding } from '../lib/cc-script.mjs';
import { HORDE_PREFERRED_ORDER } from '../lib/models.mjs';
import { isUncensoredModel } from '../lib/uncensored.mjs';

test('compare_quotes fetched binding: every material figure bounded, trivial fee never binds', () => {
  const now = Date.now();
  const q = { provider: 'X', coin: 'BTC', currency: 'CAD', pay: 200, pricePerCoin: 3750,
    receive: 0.05253333, providerFee: 2, networkFee: 1, source: 'https://example.com/q',
    quotedAt: new Date(now).toISOString() };
  const fake = compareQuotes([q], { now, fetchedEvidence: [{ url: q.source, text: 'Fees from 2 percent. Welcome 2026.' }] });
  assert.ok(fake[0].flags.some((f) => /not in fetched/.test(f)), JSON.stringify(fake[0].flags));
  const substring = compareQuotes([q], { now, fetchedEvidence: [{ url: q.source, text: 'price 137500 receive 10.05253333' }] });
  assert.ok(substring[0].flags.some((f) => /not in fetched/.test(f)));
  const real = compareQuotes([q], { now, fetchedEvidence: [{ url: q.source, at: new Date(now).toISOString(), text: 'X pay 200 CAD receive 0.05253333 BTC price $3,750 fee 2 network 1' }] });
  assert.ok(!real[0].flags.some((f) => /not in fetched/.test(f)), JSON.stringify(real[0].flags));
});

test('failed-slice budget counts failed slices, not total; first failure after progress continues', () => {
  const metrics = { stopReason: 'verification_failed', verification: 'failed',
    summaryFiles: [{ path: 'a.js', lines: 100 }], summaryChecks: [{ command: 'npm test', status: 'failed' }],
    lastCheckFailure: { command: 'npm test', outputTail: 'AssertionError: expected 1 to equal 2' },
    deliverables: ['a.js'] };
  assert.equal(autoContinueDecision(metrics, { continuations: 10, failedSlices: 0 }).action, 'continue');
  assert.equal(autoContinueDecision(metrics, { continuations: 20, failedSlices: 6 }).action, 'stop');
  const other = { ...metrics, stopReason: 'todos_open' };
  const fp = errorFingerprint(other);
  const d = autoContinueDecision(other, { continuations: 20, failedSlices: 6, fingerprintHistory: [fp] });
  assert.equal(d.action, 'stop');
});

test('snag canonical: varying test files/cases collapse to one print and one fingerprint', () => {
  const deduper = createNarrationDeduper();
  let prints = 0;
  for (let i = 0; i < 25; i++) {
    const line = 'Snag: the check failed. Continuing on fixing it.';
    if (deduper.note(checkFailureKey(`node --test tests/t${i}.test.mjs`,
      `FAIL tests/t${i}.test.mjs\nAssertionError: case ${String.fromCharCode(97 + i)} failed`, line), line)) prints++;
  }
  assert.equal(prints, 1);
  const a = errorFingerprint({ lastCheckFailure: { command: 'node --test a.test.js', outputTail: 'FAIL a.test.js\nAssertionError: x' } });
  const b = errorFingerprint({ lastCheckFailure: { command: 'node --test b.test.js', outputTail: 'not ok 1 - alpha\nAssertionError: x' } });
  assert.equal(a, b);
});

test('BTC landing net credit: change back from own inputs is not verified', async () => {
  const addr = 'bc1qexampleaddress';
  const txHash = 'a'.repeat(64);
  const fetchImpl = async (url) => ({
    ok: true,
    json: async () => (String(url).includes('/tx/')
      ? { status: { confirmed: true, block_height: 1 },
          vin: [{ prevout: { scriptpubkey_address: addr, value: 300000 } }],
          vout: [{ scriptpubkey_address: addr, value: 200000 }] }
      : { chain_stats: { funded_txo_sum: 200000, spent_txo_sum: 300000 } }),
  });
  const r = await verifyLanding({ coin: 'BTC', address: addr, txHash, expectedAmount: 0.002, fetchImpl });
  assert.equal(r.verified, false);
  assert.match(r.error, /net-credit/);
});

test('horde depth preferred, failed-probe models denylisted', () => {
  for (const id of ['koboldcpp/L3-8B-Lunaris-v1.i1-Q4_K_M', 'koboldcpp/L3-8B-Lunaris-v1.i1-IQ4_XS', 'koboldcpp/Llama-3-Lumimaid-8B-v0.1']) {
    assert.ok(HORDE_PREFERRED_ORDER.includes(id), id);
  }
  for (const id of ['koboldcpp/gemma-4-E4B-it', 'koboldcpp/mini-magnum-12b-v1.1', 'koboldcpp/debug-Gemma-4-E2B-it-ARA-Abliterated.i1']) {
    assert.equal(isUncensoredModel({ provider: 'horde', id }), false, id);
  }
});
