import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, symlink, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
import { collectServedIdentities, mergeDuplicateModelRows, modelDuplicateKey, normalizeModelId, isGuestModel } from '../lib/models.mjs';
import { completeWithFailover, FailureTracker, makeAttempt, buildFailoverPlan } from '../lib/failover.mjs';
import { pickRoute } from '../lib/cc-script.mjs';
import { providerRowUncertainty, formatProviderRanking, rowMatchesBoundQuote, rankProviders } from '../lib/cc-crypto.mjs';
import { commandLocalScan } from '../lib/pending-effect.mjs';
import { extractConstraints } from '../lib/task-drift.mjs';

// audit481 (480 top5, verified first):
// (1) pending link/.. lexically cancelled to the workspace while
// the kernel lands in the parent of link's target; mv dest
// followFinal=false moved INTO a dest symlink dir outside.
// (2) served null/malformed fields ignored: hordeWorker:null,
// servedModels:null, servedConflict:'true', meta:'other' beside
// servedModel=pin passed a strict pin.
// (3) CC row missing pay/price inherited the bound amounts and
// verified exact in the ranking.
// (4) anchor 'Use X now' / migrate / move / convert / switch-back
// never extracted; unnamed/named corrections collaterally
// dropped an unrelated Redis cache clause.
// (5) duplicate id NFKC/format/ZWSP spellings split the safest
// merge, inflated copy kept its own seat.
// Venice never burned (dead-local endpoint above).

const okReply = (text = 'answer', extra = {}) => ({
  text, toolCalls: [], assistantMessage: { role: 'assistant', content: text }, ...extra,
});
const M = (id, provider, auth = 'none') => ({
  id, provider, auth, free: true, source: 'direct', label: `${id} uncensored`,
});

test('481 pending: link/.. segment-wise, mv dest follows, sources local', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-audit481-'));
  const outside = await mkdtemp(path.join(os.tmpdir(), 'tc-audit481-out-'));
  try {
    await mkdir(path.join(root, 'sub'));
    await writeFile(path.join(root, 'x.txt'), 'x');
    await writeFile(path.join(root, 'check.mjs'), 'export const x = 1;\n');
    await symlink(outside, path.join(root, 'link'));
    await symlink(outside, path.join(root, 'destlink'));
    await symlink(path.join(root, 'sub'), path.join(root, 'inlink'));
    await symlink(path.join(outside, 'nope.txt'), path.join(root, 'brokenlink'));
    for (const cmd of [
      'echo hi > link/../evil.txt',
      'cp x.txt link/../evil.txt',
      'mv x.txt link/../evil.txt',
      'mv x.txt destlink',
      'mv x.txt destlink/',
      'ln x.txt destlink',
      'cd link/.. && echo hi > evil.txt',
      'echo hi > brokenlink',
      'cp x.txt brokenlink',
      'node link/../check.mjs',
      'find link/.. -delete',
      'cp x.txt -t link/..',
    ]) {
      assert.equal((await commandLocalScan(cmd, root)).ok, false, cmd);
    }
    for (const cmd of [
      'rm link',
      'mv link renamed',
      'echo hi > inlink/out.txt',
      'echo hi > inlink/../out.txt',
      'cp x.txt sub/../copy.txt',
      'mv x.txt inlink',
      'node inlink/../check.mjs',
      'echo hi > out.txt',
    ]) {
      assert.equal((await commandLocalScan(cmd, root)).ok, true, cmd);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test('481 served: present malformed identity fields conflict, strict rejects', async () => {
  const pinned = M('inferway/qwen4-35b-a3b-uncensored', 'inferway');
  const fallback = M('koboldcpp/RPBizkit-Gemma4-v2-26B-A4B', 'horde', 'horde');
  for (const extra of [
    { hordeWorker: null }, { guestModel: null }, { served_model: null },
    { modelName: null }, { model_name: null }, { model_id: null },
    { servedModels: null }, { servedModels: [pinned.id, null] },
    { servedConflict: 'true' }, { servedConflict: 'false' },
    { servedConflict: 1 }, { servedConflict: null },
    { meta: 'other/model' }, { meta: pinned.id }, { meta: null }, { meta: 42 },
  ]) {
    assert.equal(collectServedIdentities(
      { servedModel: pinned.id, ...extra }, { reply: true }).conflict, true,
    JSON.stringify(extra));
    const fn = async (m) => (m.id === pinned.id
      ? okReply('pin answer', { servedModel: pinned.id, ...extra })
      : okReply('fallback answer', { servedModel: fallback.id }));
    const strict = await completeWithFailover([pinned, fallback],
      [{ role: 'user', content: 'hi' }], fn, new FailureTracker(),
      { pinFirst: pinned, pinStrict: true });
    assert.equal(strict.reply.text, 'fallback answer',
      `reply ${JSON.stringify(extra)} must reject strict pin`);
  }
  // Agreeing / absent / boolean-false shapes still pass.
  for (const extra of [{}, { meta: { model: pinned.id } }, { meta: { tokens: 3 } },
    { servedConflict: false }, { servedModels: [pinned.id] }]) {
    const fn = async () => okReply('pin answer', { servedModel: pinned.id, ...extra });
    const strict = await completeWithFailover([pinned, fallback],
      [{ role: 'user', content: 'hi' }], fn, new FailureTracker(),
      { pinFirst: pinned, pinStrict: true });
    assert.equal(strict.reply.text, 'pin answer', JSON.stringify(extra));
  }
  // makeAttempt: a valid param never hides a malformed reply field.
  const attempt = makeAttempt({
    provider: 'inferway', modelId: pinned.id, ok: true, latencyMs: 1,
    hordeWorker: pinned.id,
    reply: okReply('x', { servedModel: pinned.id, hordeWorker: null }),
  });
  assert.equal(attempt.servedConflict, true);
});

test('481 CC: missing pay/price never inherits bound / exact / best', () => {
  const base = {
    ok: true, coin: 'BTC', delivery: 'direct own wallet', exactReceive: true,
    evidenceBound: true, boundProvenance: 'fetched-evidence', unknownFees: [], feePct: 0, fixedFeeCad: 0,
    spreadPct: 0, networkFeeCoin: 0, payCad: 30, priceCad: 1000,
    receiveCoin: 0.03, provider: 'Honest', domain: 'honest.example',
    feeCad: 0, totalCostPct: 0, breakEvenPriceCad: 1000, kyc: 'none', spreadNote: '',
  };
  const bound = { coin: 'BTC', payCad: 30, priceCad: 1000 };
  for (const patch of [{ payCad: undefined }, { priceCad: undefined },
    { payCad: null }, { priceCad: null }, { payCad: '30' }, { priceCad: '1000' }]) {
    const row = { ...base, provider: 'NoAmt', ...patch };
    assert.equal(rowMatchesBoundQuote(row, bound), false, JSON.stringify(patch));
    assert.equal(providerRowUncertainty(row, bound).verified, false,
      `missing amount never verified: ${JSON.stringify(patch)}`);
    const ranking = formatProviderRanking([row, base],
      { ...bound, source: 'test', fetchedAt: 'now' });
    assert.ok(!/NoAmt.*\(exact/.test(ranking), 'ranking never prints amountless row exact');
    assert.ok(!/best NoAmt/.test(ranking), 'amountless row never comparison best');
    assert.equal(pickRoute([row, base], bound).provider, 'Honest');
    assert.equal(pickRoute([row], bound), null,
      'amountless row alone never routes under a bound quote');
  }
  assert.equal(providerRowUncertainty(base, bound).verified, true,
    'row stating own pay+price still verifies');
  // Internal rows state both amounts and carry bound provenance.
  const internal = rankProviders({ coin: 'BTC', payCad: 200, priceCad: 100000,
    now: () => new Date('2026-12-24T00:00:00Z') });
  for (const row of internal.filter((r) => r.ok)) {
    assert.equal(row.payCad, 200);
    assert.equal(row.priceCad, 100000);
    assert.equal(row.boundProvenance, 'internal-snapshot');
  }
  assert.ok(pickRoute(internal, { coin: 'BTC', payCad: 200, priceCad: 100000 }),
    'internal bound rows still route');
});

test('481 anchor: use-now/migrate/move/convert/switch-back, targeted only', () => {
  for (const correction of [
    'Use SQLite now', 'Now use SQLite', 'Migrate to SQLite', 'Move to SQLite',
    'Convert to SQLite', 'Switch back to SQLite', 'Switch to SQLite',
    'Replace Postgres with SQLite', 'Never use Postgres, use SQLite',
    'Do not use Postgres, use SQLite', 'Switch to SQLite for storage',
    'Migrate from Postgres to SQLite', 'Move Postgres to SQLite',
    'Convert Postgres to SQLite', 'Never use Postgres', 'Postgres is banned',
  ]) {
    const constraints = extractConstraints(
      `Must use Postgres for storage. Must use Redis for cache. ${correction}`);
    assert.ok(!constraints.some((c) => /Must use Postgres/.test(c)),
      `${correction} supersedes Postgres: ${JSON.stringify(constraints)}`);
    assert.ok(constraints.some((c) => /Must use Redis for cache/.test(c)),
      `${correction} keeps Redis (no collateral): ${JSON.stringify(constraints)}`);
  }
  const single = extractConstraints('Must use Postgres for storage. Switch to SQLite');
  assert.ok(single.some((c) => /SQLite/.test(c)));
  assert.ok(!single.some((c) => /Must use Postgres/.test(c)));
  assert.ok(extractConstraints('Must use Postgres for storage. Do not delete prod')
    .some((c) => /Must use Postgres/.test(c)), 'bare do-not ban is not a correction');
});

test('481 duplicate: NFKC/format/ZWSP id spellings merge safest', () => {
  const merged = mergeDuplicateModelRows([
    { id: 'ＤＵＰ', provider: 'horde', auth: 'horde', free: true, label: 'Dup 400B uncensored', params: 400, score: 99 },
    { id: 'du\u200bp', provider: 'horde', auth: 'horde', free: true, label: 'Dup 8B uncensored', params: 8, score: 10 },
  ]);
  assert.equal(merged.length, 1, 'typography variants are one route');
  assert.equal(merged[0].id, 'DUP', 'merged id normalized');
  assert.equal(merged[0].params, 8, 'duplicate safest params');
  assert.equal(merged[0].score, 10, 'duplicate safest score');
  for (const spelling of ['dup', 'DUP', 'ＤＵＰ', 'du\u200bp', 'du\u00adp',
    'dup\ufeff', 'du\u202ep', ' dup ']) {
    assert.equal(modelDuplicateKey({ provider: 'horde', id: spelling }), 'horde/dup', spelling);
    assert.equal(normalizeModelId(spelling).toLowerCase(), 'dup', spelling);
  }
  // Guest/disabled sibling in a typography spelling still wins safest.
  const guestMerged = mergeDuplicateModelRows([
    { id: 'some/model', provider: 'gateway', auth: 'none', free: true, label: 'x uncensored' },
    { id: 'some\u200b/model', provider: 'gateway', auth: 'venice-guest', free: true, label: 'x uncensored' },
  ]);
  assert.equal(guestMerged.length, 1);
  assert.equal(isGuestModel(guestMerged[0]), true, 'guest sibling cannot split by ZWSP');
  const plan = buildFailoverPlan([
    ...guestMerged,
    { id: 'y', provider: 'horde', auth: 'horde', free: true, label: 'y uncensored' },
  ], new FailureTracker(), {});
  assert.ok(!plan.some((m) => m.id === 'some/model'), 'guest duplicate never automatic');
});
