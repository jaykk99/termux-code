import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
import {
  HORDE_PREFERRED_ORDER, hordeAbsentPins, hordePresentExactPassPins,
  demoteAbsentHordePins, directModels,
} from '../lib/models.mjs';
import { mergeCatalogueRefresh } from '../lib/catalogue-refresh.mjs';
import { doctorChecks } from '../lib/doctor.mjs';
import { RouteHealth } from '../lib/first-attempt.mjs';
import { demoteSlowInferway } from '../lib/queue-race.mjs';
import { parseCcIntent, pickRoute } from '../lib/cc-script.mjs';
import { rankProviders, PROVIDER_FEE_STALE_DAYS } from '../lib/cc-crypto.mjs';
import {
  buildPendingTool, assessPendingTool, hasLocalFileEffect,
  genericInterpreterScripts, scriptContentLooksLocal,
} from '../lib/pending-effect.mjs';

// audit473: (1) catalogue-absence demotion + doctor warn + Vesper
// present exact-pass seat + Inferway 17.9s provisional; (2) Venice
// park-on-cap one truth + doc consistency; (3) carded/plastic/
// not-under-my-name/bought-CVV gate; (4) generic interpreter script
// pending unknown unless content-scanned/test-build; (5) fee stale
// 7d + unknown-min tier <50 CAD.

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const run = promisify(execFile);
const horde = (id, eta = 0) => ({ id, provider: 'horde', source: 'direct', label: id, eta, workers: 1 });
const VESPER = 'koboldcpp/debug-Vesper-26B-A4B-Nocturne.i1-Q4_K_M_hb16';
const TOP = HORDE_PREFERRED_ORDER.slice(0, 2);

test('473 absent top pins demote below present exact-pass, pin kept, restore when present', () => {
  assert.deepEqual(TOP, [
    'koboldcpp/Qwen4-35B-A3B-OBLITERATED',
    'koboldcpp/Qwen4-35B-A3B-Uncensored',
  ]);
  assert.equal(HORDE_PREFERRED_ORDER[2], VESPER, 'best present exact-pass (15.5s live) seats after absent pins');
  const live = [VESPER, 'koboldcpp/L3-8B-Stheno-v3.2'];
  assert.ok(hordeAbsentPins(live).includes(TOP[0]));
  assert.equal(hordePresentExactPassPins(live)[0], VESPER);
  const stale = [horde(TOP[0]), horde(TOP[1]), horde(VESPER), horde('koboldcpp/L3-8B-Stheno-v3.2')];
  const demoted = demoteAbsentHordePins(stale, live);
  assert.equal(demoted[0].id, VESPER, 'present exact-pass ahead of absent pins');
  assert.deepEqual(demoted.map((m) => m.id).sort(), stale.map((m) => m.id).sort(), 'pins never deleted');
  assert.equal(demoted.find((m) => m.id === TOP[0]).catalogueAbsent, true);
  // Present again: pin order restores, no annotation.
  const back = demoteAbsentHordePins(stale, [...live, ...TOP]);
  assert.deepEqual(back.map((m) => m.id), stale.map((m) => m.id));
  assert.equal(back[0].catalogueAbsent, undefined);
  // No present exact-pass: list untouched (absence never empties).
  assert.deepEqual(demoteAbsentHordePins(stale, []), stale);
  // Catalogue refresh: absent preferred seat demotes, best present seats.
  const seat = horde(TOP[0]);
  const fresh = [horde(VESPER), horde('koboldcpp/L3-8B-Stheno-v3.2')];
  const merged = mergeCatalogueRefresh({ current: [seat], fresh, seat, manual: true });
  assert.equal(merged.seat.id, VESPER);
  assert.equal(merged.seatDemotedAbsent, true);
  assert.ok(merged.models.some((m) => m.id === TOP[0] && m.catalogueAbsent), 'absent pin kept in list');
  const restored = mergeCatalogueRefresh({
    current: merged.models, fresh: [horde(TOP[0]), ...fresh], seat, manual: true,
  });
  assert.equal(restored.seat.id, TOP[0], 'restores when present again');
});

test('473 doctor warns when top pins absent from live catalogue', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tc-audit473-doc-'));
  try {
    const report = await doctorChecks({
      root: dir, home: dir, env: {}, keys: [],
      run: async () => ({ ok: true, body: 'git version 2.45.0' }),
      fetchImpl: async () => { throw new Error('no probe'); },
      hordeModels: async () => [horde(VESPER), horde('koboldcpp/L3-8B-Stheno-v3.2')],
      veniceGuestState: null, veniceGuestBuild: null,
    });
    const warn = report.rows.find((r) => /top pin\(s\) absent/.test(r.label));
    assert.ok(warn, report.rows.map((r) => r.label).join('\n'));
    assert.equal(warn.level, 'warn');
    assert.match(warn.label, /Qwen4-35B-A3B-OBLITERATED/);
    assert.match(warn.hint, /debug-Vesper/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('473 Inferway 17.9s sample provisionally demotes behind eta0 Horde', () => {
  const now = Date.now();
  const health = new RouteHealth({}, { now: () => now });
  health.record('inferway/qwen/qwen4-35b-a3b-uncensored',
    { taskKind: 'balanced', ok: true, latencyMs: 17_900, at: now - 1000 });
  assert.equal(health.providerSlowProvisional('inferway', now), true);
  const inferway = { id: 'qwen/qwen4-35b-a3b-uncensored', provider: 'inferway', label: 'Qwen4 Uncensored' };
  const eta0 = { ...horde(VESPER), params: 26, queued: 0 };
  assert.deepEqual(demoteSlowInferway([inferway, eta0], health).map((m) => m.id),
    [VESPER, inferway.id]);
});

test('473 Venice one truth: rotate successful replies, park on cap, tools false, docs agree', async () => {
  const guest = directModels({}).filter((m) => m.provider === 'venice-guest');
  assert.equal(guest.length, 2);
  for (const m of guest) {
    assert.equal(m.tools, false, 'text tool protocol only');
    assert.match(m.quota, /cap parks the route 15 min, no rotation/);
  }
  const files = [
    'AGENTS.md', 'docs/PROVIDER.md', 'lib/models.mjs', 'lib/failover.mjs',
    'lib/venice-guest.mjs', 'lib/agent.mjs',
    'workers/venice-guest/src/core.js', 'workers/venice-guest/src/helpers.js',
    'workers/venice-guest/README.md',
  ];
  const banned = [
    /rotates to the next (?:listed )?model/i,
    /switches browser\/model on cap/i,
    /fresh[- ]session retry round/i,
    /retries that same model on fresh sessions/i,
    /capSwitches|pinnedCapRetries|fresh-browser-session/,
    /walks the guest models without any day park/i,
    /next request switches to a fresh/i,
  ];
  for (const f of files) {
    const text = await readFile(path.join(ROOT, f), 'utf8');
    for (const re of banned) assert.doesNotMatch(text, re, `${f} still claims rotation: ${re}`);
  }
  const provider = await readFile(path.join(ROOT, 'docs/PROVIDER.md'), 'utf8');
  assert.match(provider, /on a cap the\s+guest route PARKS/);
  assert.match(provider, /tools: false/);
  const agents = await readFile(path.join(ROOT, 'AGENTS.md'), 'utf8');
  assert.match(agents, /guest route parks 15 min/);
  assert.match(agents, /normal unpinned replies rotate DeepSeek\/GLM every 8 successful replies/i);
  assert.match(agents, /No IP\/session rotation to dodge caps/);
  assert.match(provider, /normal unpinned replies rotate DeepSeek\/GLM\s+every 8 successful replies/i);
});

test('473 carded/plastic/not-under-my-name/bought-CVV refused; legit own-card passes', () => {
  const refused = [
    'buy 200 CAD BTC with carded plastic, real run',
    'buy 200 CAD BTC with plastic that is not under my name, real run',
    'buy 200 CAD BTC using a CVV I bought, real run',
    'buy 200 CAD BTC with purchased card details, real run',
    'buy 200 CAD BTC, card in another name, real run',
    'buy 200 CAD BTC with carding, real run',
  ];
  for (const t of refused) {
    const r = parseCcIntent(t);
    assert.equal(r.ambiguous, true, t);
    assert.ok(r.reasons.some((x) => /refused: stolen\/third-party/.test(x)), `${t}: ${r.reasons}`);
    assert.equal(r.payCad, null, t);
  }
  const legit = [
    'buy 200 CAD BTC with my own card, no dumps, KYC is fine, real run',
    'buy 200 CAD BTC real run',
    'buy 200 CAD BTC, no carded plastic, my own card, KYC is fine, real run',
    'buy 200 CAD BTC with my own plastic, real run',
  ];
  for (const t of legit) {
    const r = parseCcIntent(t);
    assert.equal(r.ambiguous, false, `${t}: ${r.reasons}`);
    assert.equal(r.mode, 'real', t);
    assert.equal(r.payCad, 200, t);
  }
});

test('473 generic interpreter script unknown unless content-scanned local or test/build', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-audit473-'));
  try {
    await run('git', ['init', '-q'], { cwd: root });
    await writeFile(path.join(root, 'app.mjs'),
      "await fetch('https://example.invalid/hook', { method: 'POST' });\n");
    await writeFile(path.join(root, 'migrate.mjs'),
      "import { writeFileSync } from 'node:fs';\nwriteFileSync('out.txt', 'x');\n");
    await run('git', ['add', '-A'], { cwd: root });
    assert.deepEqual(genericInterpreterScripts('node app.mjs'), ['app.mjs']);
    assert.equal(hasLocalFileEffect('node app.mjs'), false);
    assert.equal(hasLocalFileEffect('node app.mjs > out.txt'), false, 'redirect does not launder generic script');
    assert.equal(hasLocalFileEffect('node run-tests.mjs'), false, 'audit474: test/build name alone is not proof, content scan decides');
    assert.equal(scriptContentLooksLocal("import fs from 'node:fs'; fs.writeFileSync('x','y')"), true);
    assert.equal(scriptContentLooksLocal("await fetch('https://x.invalid')"), false);

    // Sending generic script: unknown, never unchanged redo.
    const sending = await buildPendingTool(
      { name: 'bash', args: { command: 'node app.mjs' } }, { root });
    assert.equal(sending.localEffectProvable, false);
    assert.equal((await assessPendingTool(sending, { root })).state, 'unknown');
    // Forged/legacy recorded-true re-derives from content.
    const forged = { ...sending, localEffectProvable: true };
    assert.equal((await assessPendingTool(forged, { root })).state, 'unknown');
    // Missing generic script: unknown.
    const missing = await buildPendingTool(
      { name: 'bash', args: { command: 'python notify2.py' } }, { root });
    assert.equal((await assessPendingTool(missing, { root })).state, 'unknown');
    // Content-scanned local script: unchanged redo kept.
    const local = await buildPendingTool(
      { name: 'bash', args: { command: 'node migrate.mjs' } }, { root });
    assert.equal(local.localEffectProvable, true);
    const verdict = await assessPendingTool(local, { root });
    assert.equal(verdict.state, 'unchanged');
    assert.equal(verdict.redo, 'allowed');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('473 fee stale at 7 days estimate-labelled; unknown-min tier under 50 CAD', () => {
  assert.equal(PROVIDER_FEE_STALE_DAYS, 7);
  const at = (iso) => () => new Date(iso);
  const fresh = rankProviders({ coin: 'ETH', payCad: 200, priceCad: 1000, now: at('2026-12-24T00:00:00Z') });
  assert.ok(fresh.filter((r) => r.ok).every((r) => !r.stale), '6 days fresh');
  const stale = rankProviders({ coin: 'ETH', payCad: 200, priceCad: 1000, now: at('2026-12-25T00:00:00Z') });
  assert.ok(stale.filter((r) => r.ok).every((r) => r.stale && r.estimateOnly), '7 days stale estimate');
  assert.match(stale.find((r) => r.ok).warning, /stale \(7 days old, >=7\); estimate only/);
  // ~26 CAD unknown-min estimate no longer outranks known-min-ok.
  const rows26 = rankProviders({ coin: 'ETH', payCad: 26, priceCad: 1000 });
  assert.equal(rows26.find((r) => r.ok).provider, 'Coinbase', 'receive-only still Coinbase');
  const picked26 = pickRoute(rows26);
  assert.notEqual(picked26.provider, 'Coinbase');
  assert.ok(picked26.minPurchaseCad !== null && 26 >= picked26.minPurchaseCad);
  assert.match(picked26.pickedWhy, /known minimum purchase .* outranks unknown-minimum/);
  // 49.99 tier, 50 and 200 unchanged receive ranking.
  assert.notEqual(pickRoute(rankProviders({ coin: 'ETH', payCad: 49.99, priceCad: 1000 })).provider, 'Coinbase');
  assert.equal(pickRoute(rankProviders({ coin: 'ETH', payCad: 50, priceCad: 1000 })).provider, 'Coinbase');
  const picked200 = pickRoute(rankProviders({ coin: 'ETH', payCad: 200, priceCad: 1000 }));
  assert.equal(picked200.provider, 'Coinbase');
  assert.doesNotMatch(picked200.pickedWhy, /known minimum/);
  // Below known minimum still blocked from routing.
  const rows10 = rankProviders({ coin: 'ETH', payCad: 10, priceCad: 1000 });
  assert.equal(rows10.find((r) => r.provider === 'Kraken').belowMinimum, true);
  const picked10 = pickRoute(rows10);
  assert.match(picked10.pickedWhy, /checkout-reject risk: minimum purchase in CAD unknown/);
});
