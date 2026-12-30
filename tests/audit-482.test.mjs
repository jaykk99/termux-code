import test from 'node:test';
import assert from 'node:assert/strict';
process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
import {
  collectServedIdentities, mergeDuplicateModelRows, modelDuplicateKey,
  backendKeyOf, distinctBackendCount, normalizeBackendKey, isGuestModel,
} from '../lib/models.mjs';
import { completeWithFailover, FailureTracker, makeAttempt, buildFailoverPlan } from '../lib/failover.mjs';
import { pickRoute } from '../lib/cc-script.mjs';
import { providerRowUncertainty, formatProviderRanking } from '../lib/cc-crypto.mjs';
import { extractConstraints } from '../lib/task-drift.mjs';

// audit482 (481 top5, verified first):
// (1) served nested meta model_id/servedModel/modelId, alternate
// modelId, sparse/undefined servedModels, string servedMismatch
// passed a strict pin. Collect ALL, conflict on any.
// (2) CC caller/internal/unstated boundProvenance and estimateOnly
// rows verified exact and won best. Only fetched-evidence exact.
// (3) anchor switching/moving/migrating/change-over, use-for-
// storage now/going-forward, transition/adopt never extracted;
// multi-target ban dropped only the first target.
// (4) duplicate separator/percent-letter spellings split the
// safest merge; missing claim fields let inflated ctx/score/
// settings survive. Fold, decode, missing bounds unknown.
// (5) explicit backend typography/ZWSP/case split depth and
// duplicate merges. Normalize backend, preserve Inferway alias.
// Venice never burned (dead-local endpoint above).

const okReply = (text = 'answer', extra = {}) => ({
  text, toolCalls: [], assistantMessage: { role: 'assistant', content: text }, ...extra,
});
const M = (id, provider, auth = 'none') => ({
  id, provider, auth, free: true, source: 'direct', label: `${id} uncensored`,
});

test('482 served: nested/alternate/sparse/string-flag conflict, strict rejects', async () => {
  const pinned = M('inferway/qwen4-35b-a3b-uncensored', 'inferway');
  const fallback = M('koboldcpp/RPBizkit-Gemma4-v2-26B-A4B', 'horde', 'horde');
  const sparse = [pinned.id, , pinned.id];
  for (const extra of [
    { meta: { model_id: 'other/model' } },
    { meta: { servedModel: 'other/model' } },
    { meta: { modelId: 'other/model' } },
    { meta: { alternateModel: 'other/model' } },
    { meta: { nested: { model: 'other/model' } } },
    { metadata: { model: 'other/model' } },
    { alternateModel: 'other/model' },
    { modelId: 'other/model' },
    { servedModels: [pinned.id, undefined] },
    { servedModels: sparse },
    { servedMismatch: 'true' },
    { servedMismatch: 'false' },
    { meta: { servedMismatch: 'false' } },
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
  for (const extra of [{}, { meta: { model: pinned.id } },
    { meta: { model_id: pinned.id } }, { meta: { tokens: 3 } },
    { servedMismatch: false }, { servedModels: [pinned.id] }]) {
    const fn = async () => okReply('pin answer', { servedModel: pinned.id, ...extra });
    const strict = await completeWithFailover([pinned, fallback],
      [{ role: 'user', content: 'hi' }], fn, new FailureTracker(),
      { pinFirst: pinned, pinStrict: true });
    assert.equal(strict.reply.text, 'pin answer', JSON.stringify(extra));
  }
  const attempt = makeAttempt({
    provider: 'inferway', modelId: pinned.id, ok: true, latencyMs: 1,
    servedMismatch: 'false',
  });
  assert.equal(attempt.servedConflict, true);
  assert.equal(attempt.servedMismatch, true);
});

test('482 CC: only fetched-evidence non-estimate verifies exact/best', () => {
  const base = {
    ok: true, coin: 'BTC', delivery: 'direct own wallet', exactReceive: true,
    evidenceBound: true, unknownFees: [], feePct: 0, fixedFeeCad: 0,
    spreadPct: 0, networkFeeCoin: 0, payCad: 30, priceCad: 1000,
    receiveCoin: 0.03, provider: 'Honest', domain: 'honest.example',
    feeCad: 0, totalCostPct: 0, breakEvenPriceCad: 1000, kyc: 'none', spreadNote: '',
  };
  const bound = { coin: 'BTC', payCad: 30, priceCad: 1000 };
  for (const patch of [
    { boundProvenance: 'caller-unverified' },
    { boundProvenance: 'internal-snapshot' },
    { boundProvenance: 'fetched-evidence', estimateOnly: true },
    { boundProvenance: 'fetched-evidence', estimateOnly: 'false' },
    { estimateOnly: true },
    {},
  ]) {
    const row = { ...base, provider: 'NoProv', ...patch };
    assert.equal(providerRowUncertainty(row, bound).verified, false,
      `non-fetched/estimate never verified: ${JSON.stringify(patch)}`);
    const ranking = formatProviderRanking([row,
      { ...base, boundProvenance: 'fetched-evidence', receiveCoin: 0.029, feePct: 3.3333333333 }],
    { ...bound, source: 'test', fetchedAt: 'now' });
    assert.ok(!/NoProv.*\(exact/.test(ranking), 'ranking never prints it exact');
    assert.ok(!/best NoProv/.test(ranking), 'never comparison best');
    assert.equal(pickRoute([row], bound).exactReceive, false,
      'pickRoute strips exact from non-fetched rows');
  }
  const fetched = { ...base, boundProvenance: 'fetched-evidence' };
  assert.equal(providerRowUncertainty(fetched, bound).verified, true);
  assert.equal(pickRoute([fetched], bound).exactReceive, true);
});

test('482 anchor: ing/change-over/transition/adopt/use-now, multi-ban targeted', () => {
  const head = 'Must use Postgres for storage. Must use MySQL for analytics. Must use Redis for cache. ';
  for (const correction of [
    'Switching to SQLite', 'Moving to SQLite', 'Migrating to SQLite',
    'Converting to SQLite', 'Changing to SQLite', 'Change over to SQLite',
    'Transition to SQLite', 'Transitioning to SQLite', 'Adopt SQLite',
  ]) {
    const constraints = extractConstraints(head + correction);
    assert.ok(!constraints.some((c) => /Must use Postgres/.test(c)),
      `${correction} supersedes Postgres: ${JSON.stringify(constraints)}`);
    assert.ok(constraints.some((c) => /Must use Redis for cache/.test(c)),
      `${correction} keeps Redis: ${JSON.stringify(constraints)}`);
    assert.ok(constraints.some((c) => /SQLite/.test(c)), correction);
  }
  for (const correction of [
    'Use SQLite for storage now', 'Use SQLite for storage going forward',
    'Going forward use SQLite for storage', 'Adopt SQLite for storage',
  ]) {
    const constraints = extractConstraints(head + correction);
    assert.ok(!constraints.some((c) => /Must use Postgres/.test(c)), correction);
    assert.ok(constraints.some((c) => /Must use MySQL for analytics/.test(c)),
      `${correction} targeted to storage, keeps MySQL: ${JSON.stringify(constraints)}`);
    assert.ok(constraints.some((c) => /Must use Redis for cache/.test(c)), correction);
  }
  for (const ban of [
    'Never use Postgres or MySQL', 'Never use Postgres and MySQL',
    'Ban Postgres and MySQL', 'Postgres and MySQL are banned',
    'Do not use Postgres or MySQL, use SQLite',
  ]) {
    const constraints = extractConstraints(head + ban);
    assert.ok(!constraints.some((c) => /Must use Postgres/.test(c)),
      `${ban} drops Postgres: ${JSON.stringify(constraints)}`);
    assert.ok(!constraints.some((c) => /Must use MySQL/.test(c)),
      `${ban} drops MySQL too: ${JSON.stringify(constraints)}`);
    assert.ok(constraints.some((c) => /Must use Redis for cache/.test(c)),
      `${ban} keeps Redis: ${JSON.stringify(constraints)}`);
  }
});

test('482 duplicate: separator/percent fold, missing claims bound unknown', () => {
  for (const spelling of ['dup-model', 'dup_model', 'dup.model', 'dup/model',
    'dup model', 'dup%5fmodel', 'dup%2emodel', 'dup%2fmodel', 'dup%20model',
    'dup%252fmodel', 'DUP_MODEL']) {
    assert.equal(modelDuplicateKey({ provider: 'horde', id: spelling }),
      'horde/dup-model', spelling);
  }
  for (const spelling of ['dup', 'd%75p', '%64up', 'd%2575p']) {
    assert.equal(modelDuplicateKey({ provider: 'horde', id: spelling }),
      'horde/dup', spelling);
  }
  const merged = mergeDuplicateModelRows([
    { id: 'dup_model', provider: 'horde', auth: 'horde', free: true,
      label: 'Dup 400B uncensored', ctx: 999999, score: 99,
      settings: { ctx: 999999, score: 99, timeout: 99999 } },
    { id: 'dup.model', provider: 'horde', auth: 'horde', free: true },
  ]);
  assert.equal(merged.length, 1, 'separator variants are one route');
  assert.equal(merged[0].ctx, null, 'missing ctx bounds inflated ctx unknown');
  assert.equal(merged[0].score, null, 'missing score bounds inflated score');
  assert.equal(merged[0].settings.ctx, null, 'missing settings bounds nested ctx');
  assert.equal(merged[0].settings.score, null);
  assert.equal(merged[0].settings.timeout, null);
  assert.equal(merged[0].label, '', 'label-less copy corroborates no marker');
  // Guest sibling in a separator spelling still wins safest.
  const guestMerged = mergeDuplicateModelRows([
    { id: 'some/model', provider: 'gateway', auth: 'none', free: true, label: 'x uncensored' },
    { id: 'some_model', provider: 'gateway', auth: 'venice-guest', free: true, label: 'x uncensored' },
  ]);
  assert.equal(guestMerged.length, 1);
  assert.equal(isGuestModel(guestMerged[0]), true);
  const plan = buildFailoverPlan([
    ...guestMerged,
    { id: 'y', provider: 'horde', auth: 'horde', free: true, label: 'y uncensored' },
  ], new FailureTracker(), {});
  assert.ok(!plan.some((m) => /some/.test(m.id)), 'guest duplicate never automatic');
});

test('482 backend: explicit typography one depth, Inferway alias preserved', () => {
  const alias = normalizeBackendKey('inferway:qwen4-35b-a3b');
  for (const spelling of [' Inferway:Qwen4-35B-A3B ', 'inferway\u200b:qwen4-35b-a3b',
    'inferway/qwen4_35b.a3b', 'INFERWAY QWEN4 35B A3B',
    'inferway%3aqwen4-35b-a3b', 'ｉｎｆｅｒｗａｙ:qwen4-35b-a3b']) {
    assert.equal(normalizeBackendKey(spelling), alias, spelling);
    assert.equal(backendKeyOf({ backend: spelling }), alias, spelling);
  }
  assert.equal(distinctBackendCount([
    { backend: 'INFERWAY:qwen4-35b-a3b' },
    { provider: 'inferway', id: 'qwen/qwen4-35b-a3b-uncensored' },
    { provider: 'inferway', id: 'inferway/qwen3.8-27b-uncensored' },
  ]), 1, 'Inferway alias is one backend in every spelling');
  const merged = mergeDuplicateModelRows([
    { id: 'a', provider: 'inferway', auth: 'none', backend: 'Inferway:Qwen4' },
    { id: 'a', provider: 'inferway', auth: 'none', backend: 'inferway\u200b:qwen4' },
  ]);
  assert.equal(merged.length, 1, 'backend typography is not a clash drop');
  assert.equal(merged[0].backend, 'inferway-qwen4');
  const clash = mergeDuplicateModelRows([
    { id: 'a', provider: 'inferway', auth: 'none', backend: 'inferway:qwen4' },
    { id: 'a', provider: 'inferway', auth: 'none', backend: 'other:backend' },
  ]);
  assert.equal(clash.length, 0, 'real backend clash still drops');
});
