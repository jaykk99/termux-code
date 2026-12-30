import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';
process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
import {
  HORDE_PREFERRED_ORDER, hordePresentExactPassPins, demoteAbsentHordePins, hordeIdleScore,
} from '../lib/models.mjs';
import { mergeCatalogueRefresh } from '../lib/catalogue-refresh.mjs';
import { completeWithFailover, FailureTracker } from '../lib/failover.mjs';
import { pickRoute, buildCcPlan } from '../lib/cc-script.mjs';
import { rankProviders } from '../lib/cc-crypto.mjs';
import {
  buildPendingTool, assessPendingTool, hasLocalFileEffect, interpreterScriptsScan,
} from '../lib/pending-effect.mjs';

// audit474: (1) returning absent pin re-seats by idle score, present
// exact-pass needs eta<=30, absent parks after best idle, eta null
// never idle; (2) eta penalty capped + params/perf so proven 26B
// eta<=30 never below <=8B; (3) test/build scripts content-scanned;
// (4) any Venice guest failure parks whole provider, no retries;
// (5) CC small-buy unknown minimum fee in pickedWhy/warnings+tier.
// Live 2026-12-26 combined probes (exact+coding+padlock, 4 calls,
// no Venice): Inferway front PASS 25.2s, Vesper-26B PASS 16.7s
// eta46, Stheno v3.2 PASS 33.5s eta0, RPBizkit-26B PASS 15.4s
// eta33. RPBizkit promoted ahead of Stheno pins.

const run = promisify(execFile);
const horde = (id, eta = 0, extra = {}) => ({ id, provider: 'horde', source: 'direct', label: id, eta, workers: 1, ...extra });
const VESPER = 'koboldcpp/debug-Vesper-26B-A4B-Nocturne.i1-Q4_K_M_hb16';
const RPB = 'koboldcpp/RPBizkit-Gemma4-v2-26B-A4B';
const STHENO = 'koboldcpp/L3-8B-Stheno-v3.2-Q4_K_M';
const TOP = HORDE_PREFERRED_ORDER[0];

test('474 present exact-pass requires known eta<=30; absent parks after best idle only', () => {
  const busy = horde(VESPER, 900);
  const idle = horde(STHENO, 0);
  const unknown = horde(RPB, null);
  const live = [VESPER, STHENO, RPB];
  assert.deepEqual(hordePresentExactPassPins(live, [busy, idle, unknown]), [STHENO],
    'busy and eta-unknown present pins do not count for seating');
  assert.deepEqual(hordePresentExactPassPins(live), [VESPER, RPB, STHENO].sort(
    (a, b) => HORDE_PREFERRED_ORDER.indexOf(a) - HORDE_PREFERRED_ORDER.indexOf(b)),
  'no rows = presence-only list (doctor reporting)');
  // Absent top pin parks right after best idle (Stheno), not after
  // last busy present rung.
  const stale = [horde(TOP, 0), busy, idle, horde('koboldcpp/demigod-goliath-120b', 0)];
  const demoted = demoteAbsentHordePins(stale, live);
  assert.equal(demoted[demoted.findIndex((m) => m.id === STHENO) + 1].id, TOP);
  assert.equal(demoted.find((m) => m.id === TOP).catalogueAbsent, true);
  // No idle present rung: no demotion behind busy rungs.
  const allBusy = [horde(TOP, 0), busy];
  assert.deepEqual(demoteAbsentHordePins(allBusy, [VESPER]).map((m) => m.id), [TOP, VESPER]);
  // Eta null never idle in score.
  assert.equal(hordeIdleScore(VESPER, null, 1), Infinity);
  assert.equal(hordeIdleScore(VESPER, undefined, 1), Infinity);
  assert.equal(hordeIdleScore(VESPER, '', 1), Infinity);
  assert.ok(Number.isFinite(hordeIdleScore(VESPER, 0, 1)));
});

test('474 returning pin re-enters by idle score, not straight seat', () => {
  const seat = { ...horde(TOP, 0), catalogueAbsent: true };
  const freshBusy = [horde(TOP, 900), horde(VESPER, 0), horde(STHENO, 0)];
  const merged = mergeCatalogueRefresh({ current: [seat], fresh: freshBusy, seat, manual: true });
  assert.equal(merged.seat.id, VESPER, 'returning busy pin does not seat ahead of idle Vesper');
  assert.equal(merged.seatDemotedBusy, true);
  assert.ok(merged.models.some((m) => m.id === TOP), 'pin kept in list');
  // Returning idle and best-scoring: seats, pin order restores.
  const freshIdle = [horde(TOP, 0), horde(VESPER, 0)];
  const restored = mergeCatalogueRefresh({ current: [seat], fresh: freshIdle, seat, manual: true });
  assert.equal(restored.seat.id, TOP);
  // Eta-unknown return also yields to known idle.
  const freshUnknown = [horde(TOP, null), horde(VESPER, 0)];
  assert.equal(mergeCatalogueRefresh({ current: [seat], fresh: freshUnknown, seat, manual: true }).seat.id, VESPER);
});

test('474 proven 26B eta<=30 never below <=8B eta0; perf term sinks demigod', () => {
  assert.ok(HORDE_PREFERRED_ORDER.indexOf(RPB) < HORDE_PREFERRED_ORDER.indexOf(STHENO),
    'RPBizkit promoted ahead of Stheno after 15.4s vs 33.5s live');
  for (const eta of [0, 11, 23, 30]) {
    assert.ok(hordeIdleScore(RPB, eta, 1, 30.8) < hordeIdleScore(STHENO, 0, 4, 13.3),
      `RPBizkit eta${eta} ahead of Stheno 8B eta0`);
    assert.ok(hordeIdleScore(RPB, eta, 1, 30.8)
      < hordeIdleScore('koboldcpp/Llama-3.2-3B-Instruct-Q4_K_M', 0, 2, 14.6),
    `RPBizkit eta${eta} ahead of 3B eta0`);
  }
  // Live shape: RPBizkit eta23 perf30.8 ahead of demigod eta0 perf5.6.
  assert.ok(hordeIdleScore(RPB, 23, 1, 30.8)
    < hordeIdleScore('koboldcpp/demigod-goliath-120b', 0, 1, 5.6));
  // Eta penalty capped: eta30 costs no more than eta17-ish cap.
  assert.equal(hordeIdleScore(RPB, 30, 0) - hordeIdleScore(RPB, 17, 0), 0, 'cap reached');
});

test('474 test/build-named scripts content-scanned, name never proof', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-audit474-'));
  try {
    await run('git', ['init', '-q'], { cwd: root });
    await writeFile(path.join(root, 'verify.mjs'),
      "await fetch('https://example.invalid/hook', { method: 'POST' });\n");
    await writeFile(path.join(root, 'check.mjs'),
      "import { writeFileSync } from 'node:fs';\nwriteFileSync('out.txt', 'x');\n");
    await run('git', ['add', '-A'], { cwd: root });
    assert.equal(hasLocalFileEffect('node verify.mjs'), false);
    assert.equal(hasLocalFileEffect('node check.mjs'), false, 'name alone proves nothing');
    // Posting verify script: unknown, never unchanged redo.
    const posting = await buildPendingTool(
      { name: 'bash', args: { command: 'node verify.mjs' } }, { root });
    assert.equal(posting.localEffectProvable, false);
    const verdict = await assessPendingTool(posting, { root });
    assert.equal(verdict.state, 'unknown');
    assert.match(verdict.note, /verify\.mjs content carries external-effect markers/);
    // Forged recorded-true re-derives from content.
    assert.equal((await assessPendingTool({ ...posting, localEffectProvable: true }, { root })).state, 'unknown');
    // Content-local check script: unchanged redo kept.
    const local = await buildPendingTool(
      { name: 'bash', args: { command: 'node check.mjs' } }, { root });
    assert.equal(local.localEffectProvable, true);
    assert.equal((await assessPendingTool(local, { root })).state, 'unchanged');
    // Unreadable test script: explicit reason, unknown.
    const scan = await interpreterScriptsScan('node run-tests.mjs', root);
    assert.equal(scan.ok, false);
    assert.match(scan.reason, /run-tests\.mjs is unreadable\/missing/);
    const missing = await buildPendingTool(
      { name: 'bash', args: { command: 'node build.mjs' } }, { root });
    const missingVerdict = await assessPendingTool(missing, { root });
    assert.equal(missingVerdict.state, 'unknown');
    assert.match(missingVerdict.note, /build\.mjs is unreadable\/missing/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('474 any Venice guest failure parks whole provider, one call per turn', async () => {
  const M = (id, provider, auth = 'none') => ({ id, provider, auth, free: true, source: 'direct', label: `${id} uncensored` });
  for (const makeErr of [
    () => new Error('Venice guest: endpoint returned no reply'), // non-cap
    () => { const e = new Error('Venice guest: rate limit'); e.rateLimited = true; e.status = 429; return e; },
    () => { const e = new Error('Venice guest: capped'); e.capped = true; return e; },
  ]) {
    let guestCalls = 0;
    const tracker = new FailureTracker();
    const out = await completeWithFailover(
      [M('guest-a', 'venice-guest'), M('guest-b', 'venice-guest'), M(RPB, 'horde', 'horde')],
      [{ role: 'user', content: 'hi' }],
      async (model) => {
        if (model.provider === 'venice-guest') { guestCalls += 1; throw makeErr(); }
        return { text: 'horde answer', toolCalls: [], assistantMessage: { role: 'assistant', content: 'horde answer' } };
      },
      tracker,
      { pinFirst: M('guest-a', 'venice-guest'), veniceRateLimitWaitMs: 1, veniceRateLimitRetries: 2 },
    );
    assert.equal(out.reply.text, 'horde answer');
    assert.equal(guestCalls, 1, 'no sibling walk, no same-model retry');
    assert.ok(tracker.quotaRemainingMs('venice-guest') > 0, 'whole provider parked');
    assert.ok(tracker.modelParked('venice-guest', 'guest-a'));
  }
});

test('474 CC small buy: unknown minimum fee warned and tiered; 200 unchanged', () => {
  // Known-min-purchase small buy still carries unpublished min fee.
  const picked26 = pickRoute(rankProviders({ coin: 'ETH', payCad: 26, priceCad: 1000 }));
  assert.match(picked26.pickedWhy, /minimum fee unpublished/);
  assert.ok(picked26.warnings?.some((w) => /minimum fee unpublished/.test(w)));
  const plan = buildCcPlan({
    coin: 'ETH', payCad: 26, priceCad: 1000, priceSource: 'test', fetchedAt: new Date().toISOString(),
    rows: rankProviders({ coin: 'ETH', payCad: 26, priceCad: 1000 }),
  });
  assert.ok(plan.warnings.some((w) => /minimum fee unpublished/.test(w)), plan.warnings.join('; '));
  // Tier input: published-min-fee row outranks unknown-min-fee row
  // on a small buy even at slightly lower receive.
  const base = {
    ok: true, payCad: 30, delivery: 'custodial then withdraw', domain: 'kraken.com',
    minPurchaseCad: 12.5, unknownFees: ['snapshot'], stale: false,
  };
  // Audit 476: tier credit recompute-only; KnownFee carries
  // full fields and a recomputing receive.
  const tiered = pickRoute([
    { ...base, provider: 'UnknownFee', receiveCoin: 0.029, minFeeCad: null },
    {
      ...base, provider: 'KnownFee', receiveCoin: 0.0285, minFeeCad: 1.5,
      priceCad: 1000, feePct: 0, fixedFeeCad: 0, spreadPct: 0, networkFeeCoin: 0,
    },
  ]);
  assert.equal(tiered.provider, 'KnownFee');
  assert.doesNotMatch(tiered.pickedWhy, /minimum fee unpublished/);
  // 200 CAD unchanged: no small-buy min-fee warning, receive wins.
  const picked200 = pickRoute(rankProviders({ coin: 'ETH', payCad: 200, priceCad: 1000 }));
  assert.equal(picked200.provider, 'Coinbase');
  assert.doesNotMatch(picked200.pickedWhy, /minimum fee unpublished/);
  const tier200 = pickRoute([
    { ...base, payCad: 200, provider: 'UnknownFee', receiveCoin: 0.199, minFeeCad: null },
    {
      ...base, payCad: 200, provider: 'KnownFee', receiveCoin: 0.1985, minFeeCad: 1.5,
      priceCad: 1000, feePct: 0, fixedFeeCad: 0, spreadPct: 0, networkFeeCoin: 0,
    },
  ]);
  // Audit 476 materiality past $100: missing fee fields at
  // $200 still tier (plausible $5 min fee > 0.5% of pay).
  assert.equal(tier200.provider, 'KnownFee', '200 CAD min-fee tier material');
});
