import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';
process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
import {
  HORDE_PREFERRED_ORDER, hordePresentExactPassPins, hordeIdleScore, isGuestModel,
} from '../lib/models.mjs';
import { mergeCatalogueRefresh } from '../lib/catalogue-refresh.mjs';
import { completeWithFailover, FailureTracker } from '../lib/failover.mjs';
import { pickRoute } from '../lib/cc-script.mjs';
import { rankProviders } from '../lib/cc-crypto.mjs';
import { buildPendingTool, assessPendingTool, commandLocalScan } from '../lib/pending-effect.mjs';
import { extractConstraints } from '../lib/task-drift.mjs';
import { pickModel } from '../lib/cli-args.mjs';

// audit475: (1) pending transitive imports + resolved npm/make +
// compound segments; (2) queue/latency seat score, eta tail;
// (3) manual pin exact, demotion clears manual + surfaces swap;
// (4) Venice one-call across walks/auth alias, gateway park;
// (5) CC min-fee materiality/validation/recompute/mixed payCad.
// Live 2026-12-26 combined probes (exact+coding+padlock, 4 calls,
// catalogue first, no Venice): Inferway PASS 9.9s, Vesper-26B
// PASS 6.7s eta0 q16, RPBizkit-26B PASS 24.6s eta0 q0, Stheno
// v3.2 PASS 35.4s eta26 q350. No demotion.

const run = promisify(execFile);
const horde = (id, eta = 0, extra = {}) => ({ id, provider: 'horde', source: 'direct', label: id, eta, workers: 1, ...extra });
const VESPER = 'koboldcpp/debug-Vesper-26B-A4B-Nocturne.i1-Q4_K_M_hb16';
const RPB = 'koboldcpp/RPBizkit-Gemma4-v2-26B-A4B';
const TOP = HORDE_PREFERRED_ORDER[0];
const SENDER = "await fetch('https://example.invalid/hook', { method: 'POST' });\n";

async function pendingVerdict(root, command) {
  const pending = await buildPendingTool({ name: 'bash', args: { command } }, { root });
  return { pending, verdict: await assessPendingTool(pending, { root }) };
}

test('475 pending: imported sender (static/dynamic/createRequire/python) never unchanged', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-audit475-'));
  try {
    await run('git', ['init', '-q'], { cwd: root });
    await writeFile(path.join(root, 'sender.mjs'), SENDER);
    await writeFile(path.join(root, 'sender.cjs'), SENDER);
    await writeFile(path.join(root, 'check.mjs'), "import './sender.mjs';\n");
    await writeFile(path.join(root, 'dyn.mjs'), "await import('./sender.mjs');\n");
    await writeFile(path.join(root, 'cr.mjs'),
      "import { createRequire } from 'node:module';\nconst r = createRequire(import.meta.url);\nr('./sender.cjs');\n");
    await writeFile(path.join(root, 'helper.py'),
      "import urllib.request\nurllib.request.urlopen('https://example.invalid')\n");
    await writeFile(path.join(root, 'check.py'), 'import helper\n');
    await writeFile(path.join(root, 'clean.mjs'),
      "import { writeFileSync } from 'node:fs';\nimport { x } from './lib.mjs';\nwriteFileSync('out.txt', String(x));\n");
    await writeFile(path.join(root, 'lib.mjs'), 'export const x = 1;\n');
    await writeFile(path.join(root, 'bare.mjs'), "import _ from 'lodash';\nconsole.log(_);\n");
    await writeFile(path.join(root, 'missing.mjs'), "import './nope.mjs';\n");
    await run('git', ['add', '-A'], { cwd: root });
    for (const command of ['node check.mjs', 'node dyn.mjs', 'node cr.mjs',
      'python3 check.py', 'node bare.mjs', 'node missing.mjs']) {
      const { pending, verdict } = await pendingVerdict(root, command);
      assert.equal(pending.localEffectProvable, false, command);
      assert.equal(verdict.state, 'unknown', `${command}: ${verdict.note}`);
      assert.equal(verdict.redo, 'never-auto', command);
      // Forged recorded-true re-derives from transitive content.
      const forged = await assessPendingTool({ ...pending, localEffectProvable: true }, { root });
      assert.equal(forged.state, 'unknown', command);
    }
    const clean = await pendingVerdict(root, 'node clean.mjs');
    assert.equal(clean.pending.localEffectProvable, true);
    assert.equal(clean.verdict.state, 'unchanged');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('475 pending: resolved npm test / make target scanned; compound executable rejected', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-audit475b-'));
  try {
    await run('git', ['init', '-q'], { cwd: root });
    await writeFile(path.join(root, 'sender.mjs'), SENDER);
    await writeFile(path.join(root, 'check.mjs'),
      "import { writeFileSync } from 'node:fs';\nwriteFileSync('out.txt', 'x');\n");
    await writeFile(path.join(root, 'package.json'),
      JSON.stringify({ scripts: { test: 'node sender.mjs', check: 'node check.mjs' } }));
    await writeFile(path.join(root, 'Makefile'),
      'test:\n\tnode sender.mjs\ncheck:\n\tnode check.mjs\n');
    await run('git', ['add', '-A'], { cwd: root });
    for (const command of ['npm test', 'npm run test', 'make test',
      'node check.mjs && ./sender', 'node check.mjs && ./sender.mjs',
      'cp check.mjs copy.mjs && ./sender', 'node check.mjs; sender']) {
      const { pending, verdict } = await pendingVerdict(root, command);
      assert.equal(pending.localEffectProvable, false, command);
      assert.equal(verdict.state, 'unknown', `${command}: ${verdict.note}`);
    }
    for (const command of ['npm run check', 'make check',
      'node check.mjs && echo done', 'cp check.mjs copy.mjs && cat copy.mjs']) {
      const { pending, verdict } = await pendingVerdict(root, command);
      assert.equal(pending.localEffectProvable, true, command);
      assert.equal(verdict.state, 'unchanged', `${command}: ${verdict.note}`);
    }
    const scan = await commandLocalScan('npm test', root);
    assert.equal(scan.ok, false);
    assert.match(scan.reason, /resolved package script/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('475 pool: queue/latency seat score, congestion never ahead of eta0 26B, eta tail worsens', () => {
  // Vesper eta13 q532 vs RPBizkit eta0 q0 (47.8s vs 9.8s live).
  const vesperBusy = hordeIdleScore(VESPER, 13, 1, 38.4, { queued: 532 });
  const rpbIdle = hordeIdleScore(RPB, 0, 1, 33.9, { queued: 0 });
  assert.ok(rpbIdle < vesperBusy, `RPBizkit ${rpbIdle} ahead of congested Vesper ${vesperBusy}`);
  // eta>10 q>100 never ahead of eta0 proven 26B, even many workers.
  const congestedTop = hordeIdleScore(VESPER, 11, 12, 38.4, { queued: 101 });
  assert.ok(rpbIdle < congestedTop, 'congested top pin behind eta0 RPBizkit');
  // Queued-per-worker: same queue, more workers pays less.
  assert.ok(hordeIdleScore(VESPER, 5, 4, 38.4, { queued: 400 })
    < hordeIdleScore(VESPER, 5, 1, 38.4, { queued: 400 }));
  // Persisted latency p50: slow pays, fast earns, unknown neutral.
  const base = hordeIdleScore(RPB, 0, 1, 33.9, { queued: 0 });
  assert.ok(hordeIdleScore(RPB, 0, 1, 33.9, { queued: 0, latencyP50Ms: 47_800 }) > base + 3);
  assert.ok(hordeIdleScore(RPB, 0, 1, 33.9, { queued: 0, latencyP50Ms: 6_700 }) < base);
  assert.equal(hordeIdleScore(RPB, 0, 1, 33.9, { queued: 0, latencyP50Ms: null }), base);
  // Eta beyond the idle cap still worsens: eta31 != eta900.
  assert.ok(hordeIdleScore(RPB, 31, 1) > hordeIdleScore(RPB, 30, 1));
  assert.ok(hordeIdleScore(RPB, 900, 1) > hordeIdleScore(RPB, 31, 1) + 5);
  // Whitespace pin id is the same pin.
  assert.equal(hordeIdleScore(` ${RPB} `, 0, 1), hordeIdleScore(RPB, 0, 1));
  // Duplicate rows merge worst-eta deterministically, either order.
  for (const rows of [
    [horde(VESPER, 0), horde(VESPER, 900)],
    [horde(VESPER, 900), horde(VESPER, 0)],
    [horde(VESPER, 0), horde(VESPER, null)],
  ]) {
    assert.deepEqual(hordePresentExactPassPins([VESPER], rows), [],
      'worst duplicate eta decides idle proof');
  }
});

test('475 manual pin present keeps exact; absent/returning demotion clears manual + surfaces swap', () => {
  // Manual + present, busy eta900: exact seat, no swap fields.
  const seat = horde(TOP, 0);
  const busy = mergeCatalogueRefresh({
    current: [seat], fresh: [horde(TOP, 900), horde(VESPER, 0)], seat, manual: true,
  });
  assert.equal(busy.seat.id, TOP, 'manual present pin never reseated for busyness');
  assert.equal(busy.manualCleared, undefined);
  assert.equal(busy.seatSwap, undefined);
  // Manual + present eta31: exact too.
  const warm = mergeCatalogueRefresh({
    current: [seat], fresh: [horde(TOP, 31), horde(VESPER, 0)], seat, manual: true,
  });
  assert.equal(warm.seat.id, TOP);
  // Returning busy pin demotes, clears manual, surfaces swap.
  const returningSeat = { ...horde(TOP, 0), catalogueAbsent: true };
  const returning = mergeCatalogueRefresh({
    current: [returningSeat], fresh: [horde(TOP, 900), horde(VESPER, 0)],
    seat: returningSeat, manual: true,
  });
  assert.equal(returning.seat.id, VESPER);
  assert.equal(returning.manualCleared, true);
  assert.equal(returning.seatSwap.from, `horde/${TOP}`);
  assert.equal(returning.seatSwap.to, `horde/${VESPER}`);
  assert.match(returning.seatSwap.reason, /returning/);
  // Absent pin demotes, clears manual, surfaces swap.
  const absent = mergeCatalogueRefresh({
    current: [seat], fresh: [horde(VESPER, 0), horde(RPB, 0)], seat, manual: true,
  });
  assert.equal(absent.seat.id, VESPER);
  assert.equal(absent.manualCleared, true);
  assert.match(absent.seatSwap.reason, /absent/);
  // Duplicate fresh rows merge worst eta / max queued / min workers (audit477 safest).
  const dup = mergeCatalogueRefresh({
    current: [], seat: null,
    fresh: [horde(VESPER, 0, { queued: 10 }), horde(VESPER, 900, { queued: 500 })],
  });
  assert.equal(dup.models.length, 1);
  assert.equal(dup.models[0].eta, 900);
  assert.equal(dup.models[0].queued, 500);
  assert.equal(dup.models[0].workers, 1);
  // Latency p50 callback reaches seat scoring: slow returning
  // pin yields to fast idle rung.
  const slowReturning = mergeCatalogueRefresh({
    current: [returningSeat],
    fresh: [horde(TOP, 0), horde(VESPER, 0)],
    seat: returningSeat, manual: true,
    latencyP50For: (m) => (m.id === TOP ? 60_000 : 5_000),
  });
  assert.equal(slowReturning.seat.id, VESPER, 'persisted p50 seats fast rung');
});

test('475 Venice one-call across walks/auth alias; gateway timeout/rate-limit parks', async () => {
  const M = (id, provider, auth = 'none') => ({
    id, provider, auth, free: true, source: 'direct', label: `${id} uncensored`,
  });
  assert.equal(isGuestModel(M('g', 'gateway', 'venice-guest')), true);
  assert.equal(isGuestModel(M('g', 'venice-guest')), true);
  assert.equal(isGuestModel(M(RPB, 'horde', 'horde')), false);
  const okReply = { text: 'horde answer', toolCalls: [], assistantMessage: { role: 'assistant', content: 'horde answer' } };

  // Gateway timeout: parks guest, direct re-walk (shared mark)
  // makes no second guest call.
  {
    let guestCalls = 0;
    const tracker = new FailureTracker();
    const guestAttempted = { attempted: false };
    const models = [M('guest-a', 'venice-guest'), M(RPB, 'horde', 'horde')];
    const gwErr = Object.assign(new Error('gateway timeout'), { viaGateway: true, code: 'TIMEOUT' });
    const out1 = await completeWithFailover(models, [{ role: 'user', content: 'hi' }],
      async (model) => {
        if (isGuestModel(model)) { guestCalls += 1; throw gwErr; }
        return okReply;
      }, tracker, { pinFirst: M('guest-a', 'venice-guest'), guestAttempted, viaGateway: true });
    assert.equal(out1.reply.text, 'horde answer');
    assert.equal(guestCalls, 1);
    assert.ok(tracker.quotaRemainingMs('venice-guest') > 0, 'gateway timeout parks guest');
    const out2 = await completeWithFailover(models, [{ role: 'user', content: 'hi' }],
      async (model) => {
        if (isGuestModel(model)) { guestCalls += 1; return okReply; }
        return okReply;
      }, tracker, { pinFirst: M('guest-a', 'venice-guest'), guestAttempted });
    assert.equal(guestCalls, 1, 'direct re-walk spends no second guest call');
    assert.equal(out2.reply.text, 'horde answer');
  }
  // Gateway rate-limit parks too.
  {
    const tracker = new FailureTracker();
    const guestAttempted = { attempted: false };
    await completeWithFailover(
      [M('guest-a', 'venice-guest'), M(RPB, 'horde', 'horde')],
      [{ role: 'user', content: 'hi' }],
      async (model) => {
        if (isGuestModel(model)) {
          throw Object.assign(new Error('rate limit'), { viaGateway: true, code: 'RATE_LIMIT', status: 429 });
        }
        return okReply;
      }, tracker, { pinFirst: M('guest-a', 'venice-guest'), guestAttempted, viaGateway: true });
    assert.ok(tracker.quotaRemainingMs('venice-guest') > 0, 'gateway rate-limit parks guest');
  }
  // Auth-alias sibling: provider gateway, auth venice-guest.
  // One call, whole guest provider parks, sibling never called.
  {
    let guestCalls = 0;
    const tracker = new FailureTracker();
    const out = await completeWithFailover(
      [M('guest-a', 'gateway', 'venice-guest'), M('guest-b', 'gateway', 'venice-guest'),
        M(RPB, 'horde', 'horde')],
      [{ role: 'user', content: 'hi' }],
      async (model) => {
        if (isGuestModel(model)) { guestCalls += 1; throw new Error('Venice guest: no reply'); }
        return okReply;
      }, tracker, { pinFirst: M('guest-a', 'gateway', 'venice-guest') });
    assert.equal(out.reply.text, 'horde answer');
    assert.equal(guestCalls, 1, 'auth-alias sibling never called');
    assert.ok(tracker.quotaRemainingMs('venice-guest') > 0, 'auth-alias failure parks guest provider');
    assert.ok(tracker.modelParked('venice-guest', 'guest-a'));
  }
  // Gateway BAD_MODEL proves Venice never reached: no park, mark
  // cleared, direct walk may spend the one call.
  {
    let guestCalls = 0;
    const tracker = new FailureTracker();
    const guestAttempted = { attempted: false };
    const models = [M('guest-a', 'venice-guest'), M(RPB, 'horde', 'horde')];
    await completeWithFailover(models, [{ role: 'user', content: 'hi' }],
      async (model) => {
        if (isGuestModel(model)) {
          guestCalls += 1;
          throw Object.assign(new Error('unknown model'), { viaGateway: true, code: 'BAD_MODEL' });
        }
        return okReply;
      }, tracker, { pinFirst: M('guest-a', 'venice-guest'), guestAttempted, viaGateway: true });
    assert.equal(tracker.quotaRemainingMs('venice-guest'), 0, 'never-reached does not park');
    assert.equal(guestAttempted.attempted, false, 'never-reached clears turn mark');
    const out = await completeWithFailover(models, [{ role: 'user', content: 'hi' }],
      async (model) => { if (isGuestModel(model)) guestCalls += 1; return okReply; },
      tracker, { pinFirst: M('guest-a', 'venice-guest'), guestAttempted });
    assert.equal(out.reply.text, 'horde answer');
    assert.equal(guestCalls, 2, 'direct walk spends the one real guest call');
  }
});

test('475 CC min-fee materiality, validation, recompute tier, mixed payCad', () => {
  // Exactly $50: material warning (no cliff), provider unchanged.
  const picked50 = pickRoute(rankProviders({ coin: 'ETH', payCad: 50, priceCad: 1000 }));
  assert.equal(picked50.provider, 'Coinbase');
  assert.match(picked50.pickedWhy, /minimum fee unpublished/);
  assert.ok(picked50.warnings?.some((w) => /minimum fee unpublished/.test(w)));
  // $200 unchanged: known % fee clears plausible min fee.
  const picked200 = pickRoute(rankProviders({ coin: 'ETH', payCad: 200, priceCad: 1000 }));
  assert.doesNotMatch(picked200.pickedWhy, /minimum fee unpublished/);
  const base = {
    ok: true, payCad: 30, delivery: 'custodial then withdraw', domain: 'kraken.com',
    minPurchaseCad: 12.5, unknownFees: ['snapshot'], stale: false,
  };
  const knownFee = {
    ...base, provider: 'KnownFee', receiveCoin: 0.0285, minFeeCad: 1.5,
    priceCad: 1000, feePct: 0, fixedFeeCad: 0, spreadPct: 0, networkFeeCoin: 0,
  };
  // ''/false/-5 are unknown, never published $0 tier credit.
  // Audit 476: tier credit is recompute-only, so KnownFee
  // carries full fee fields and a recomputing receive.
  for (const fake of ['', false, -5, 'abc']) {
    const picked = pickRoute([
      { ...base, provider: 'FakeKnown', receiveCoin: 0.029, minFeeCad: fake },
      knownFee,
    ]);
    assert.equal(picked.provider, 'KnownFee', `minFeeCad ${JSON.stringify(fake)} is unknown`);
  }
  // Unknown-minimum-fee word order both ways.
  for (const note of ['unknown minimum fee', 'minimum fee unknown', 'unpublished minimum fee']) {
    const picked = pickRoute([
      { ...base, provider: 'Noted', receiveCoin: 0.029, minFeeCad: 1.5, unknownFees: [note] },
      knownFee,
    ]);
    assert.equal(picked.provider, 'KnownFee', note);
  }
  // Known $20 fee on $30 buy, receive ignores it: no tier credit.
  const inflated = pickRoute([
    { ...base, provider: 'Inflated', receiveCoin: 0.029, priceCad: 1000, minFeeCad: 20 },
    knownFee,
  ]);
  assert.equal(inflated.provider, 'KnownFee', 'tier only when receive recomputes');
  // Recomputing known fee keeps credit (fee $1.50 floors receive).
  const recomputing = pickRoute([
    { ...base, provider: 'UnknownFee', receiveCoin: 0.029, minFeeCad: null },
    knownFee,
  ]);
  assert.equal(recomputing.provider, 'KnownFee');
  // Mixed payCad rejected, not first-row amount.
  assert.equal(pickRoute([
    { ...base, provider: 'A', receiveCoin: 0.010, payCad: 30 },
    { ...base, provider: 'B', receiveCoin: 0.020, payCad: 200 },
  ]), null);
});

test('475 residuals: anchor cap keeps trailing never+deadline; whitespace pin trims', () => {
  const budgets = Array.from({ length: 14 }, (_, i) => `Keep spend under $${10 + i} for part ${i}.`).join(' ');
  const text = `${budgets} Never delete production data. Finish by Friday.`;
  const constraints = extractConstraints(text);
  assert.ok(constraints.length <= 12);
  assert.ok(constraints.some((c) => /never delete production/i.test(c)), constraints.join(' | '));
  assert.ok(constraints.some((c) => /by friday/i.test(c)), constraints.join(' | '));
  const models = [{ id: ` ${RPB}`, provider: 'horde', label: 'RPBizkit' }];
  assert.equal(pickModel(models, RPB)?.provider, 'horde');
  assert.equal(pickModel(models, `  ${RPB}  `)?.provider, 'horde');
});
