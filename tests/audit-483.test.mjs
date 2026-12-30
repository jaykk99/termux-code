import test from 'node:test';
import assert from 'node:assert/strict';
process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
import {
  collectServedIdentities, mergeDuplicateModelRows, modelDuplicateKey,
  backendKeyOf, distinctBackendCount, normalizeBackendKey, isGuestModel,
  normalizeIdentityPart,
} from '../lib/models.mjs';
import { completeWithFailover, FailureTracker, buildFailoverPlan } from '../lib/failover.mjs';
import { pickRoute } from '../lib/cc-script.mjs';
import { providerRowUncertainty, formatProviderRanking, ccExactBlockerReasons } from '../lib/cc-crypto.mjs';
import { extractConstraints } from '../lib/task-drift.mjs';

// audit483 (482 top5, verified first):
// (1) served arrays/carriers/spellings/deep nesting passed a strict
// pin. Collect all, bounded, overflow conflicts; used/upstream/
// provider/worker model, modelID, served_models count.
// (2) CC fetched-exact rows with negated/unavailable/Canada-no-
// longer-offers claims and isEstimate/estimated/quoteType estimate
// spellings verified exact. Negation/exclusion/estimate strips.
// (3) anchor moved/migrated/use-from-now-on never extracted;
// 3-target comma ban and replace-two dropped only some targets.
// Past/from-now/multi all extract and supersede targeted.
// (4) duplicate @ # comma fraction-slash HTML-entity separators
// split the safest merge (guest evade); supportsTools/
// context_length/paramsB/status/state and unlisted claims survived
// a bare duplicate. Fold nonalnum+entity, bound unlisted.
// (5) backend @/entity spellings split depth; missing/nonstring
// backend merged order-dependently. Same fold, bound, drop.
// Venice never burned (dead-local endpoint above).

const okReply = (text = 'answer', extra = {}) => ({
  text, toolCalls: [], assistantMessage: { role: 'assistant', content: text }, ...extra,
});
const M = (id, provider, auth = 'none') => ({
  id, provider, auth, free: true, source: 'direct', label: `${id} uncensored`,
});

test('483 served: arrays/carriers/spellings/deep conflict, strict rejects', async () => {
  const pinned = M('inferway/qwen4-35b-a3b-uncensored', 'inferway');
  const fallback = M('koboldcpp/RPBizkit-Gemma4-v2-26B-A4B', 'horde', 'horde');
  const deep = (n, v) => (n === 0 ? v : { meta: deep(n - 1, v) });
  for (const extra of [
    { meta: [{ model: 'other/model' }] },
    { meta: { choices: [{ model: 'other/model' }] } },
    { data: { model: 'other/model' } },
    { response: { model: 'other/model' } },
    { result: { servedModel: 'other/model' } },
    { payload: [{ model: 'other/model' }] },
    { usage: { model: 'other/model' } },
    { choices: [{ model: 'other/model' }] },
    { usedModel: 'other/model' },
    { upstreamModel: 'other/model' },
    { providerModel: 'other/model' },
    { workerModel: 'other/model' },
    { modelID: 'other/model' },
    { served_models: ['other/model'] },
    { served_models: 'other/model' },
    { ServedModel: 'other/model' },
    { 'served-model': 'other/model' },
    { SERVED_MODEL: 'other/model' },
    { servedModels: [{ model: 'other/model' }] },
    { servedModel: { id: 'other/model' } },
    deep(6, { model: 'other/model' }),
    deep(20, { model: pinned.id }), // overflow past the bound conflicts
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
  for (const extra of [{}, { meta: [{ model: pinned.id }] },
    { data: { model: pinned.id } }, { provider: 'inferway' },
    { usage: { prompt_tokens: 3 } }, { choices: [{ message: { content: 'x' } }] },
    deep(6, { model: pinned.id })]) {
    const fn = async () => okReply('pin answer', { servedModel: pinned.id, ...extra });
    const strict = await completeWithFailover([pinned, fallback],
      [{ role: 'user', content: 'hi' }], fn, new FailureTracker(),
      { pinFirst: pinned, pinStrict: true });
    assert.equal(strict.reply.text, 'pin answer', JSON.stringify(extra));
  }
});

test('483 CC: negation/exclusion/estimate spellings strip fetched exact', () => {
  const base = {
    ok: true, coin: 'BTC', delivery: 'direct own wallet', exactReceive: true,
    evidenceBound: true, unknownFees: [], feePct: 0, fixedFeeCad: 0,
    spreadPct: 0, networkFeeCoin: 0, payCad: 30, priceCad: 1000,
    receiveCoin: 0.03, provider: 'Honest', domain: 'honest.example',
    feeCad: 0, totalCostPct: 0, breakEvenPriceCad: 1000, kyc: 'none',
    spreadNote: '', boundProvenance: 'fetched-evidence',
  };
  const bound = { coin: 'BTC', payCad: 30, priceCad: 1000 };
  for (const patch of [
    { isEstimate: true }, { estimated: true }, { estimate: true },
    { quoteType: 'estimate' }, { quote_type: 'estimated' },
    { isEstimate: 'false' }, { estimated: 'true' },
    { estimateOnly: false, isEstimate: true },
    { boundProvenance: 'not-fetched-evidence' },
    { boundProvenance: 'fetched-evidence-unavailable' },
    { provenanceNote: 'not fetched, snapshot only' },
    { fetched: false }, { evidenceFetched: false },
    { spreadNote: 'not available in Canada' },
    { spreadNote: 'no longer offers BTC in Canada' },
    { note: 'Canada: unavailable' },
    { availability: 'unavailable' }, { available: false },
    { availableInCanada: false }, { canadaAvailable: false },
    { excluded: true }, { exclusion: 'Canada' },
  ]) {
    const row = { ...base, provider: 'Blocked', ...patch };
    assert.ok(ccExactBlockerReasons(row).length
      || row.boundProvenance !== 'fetched-evidence', JSON.stringify(patch));
    assert.equal(providerRowUncertainty(row, bound).verified, false,
      `never verified: ${JSON.stringify(patch)}`);
    const ranking = formatProviderRanking([row,
      { ...base, receiveCoin: 0.029, feePct: 3.3333333333 }],
    { ...bound, source: 'test', fetchedAt: 'now' });
    assert.ok(!/Blocked.*\(exact/.test(ranking), 'ranking never prints it exact');
    assert.ok(!/best Blocked/.test(ranking), 'never comparison best');
    assert.equal(pickRoute([row], bound).exactReceive, false,
      'pickRoute strips exact');
  }
  assert.equal(providerRowUncertainty(base, bound).verified, true);
  assert.equal(pickRoute([base], bound).exactReceive, true);
  assert.deepEqual(ccExactBlockerReasons(base), []);
});

test('483 anchor: past/from-now-on extract, 3-ban and replace-two targeted', () => {
  const head = 'Must use Postgres for storage. Must use MySQL for analytics. '
    + 'Must use Redis for cache. Must use Mongo for docs. ';
  for (const correction of [
    'Moved to SQLite', 'Migrated to SQLite', 'Switched to SQLite',
    'Converted to SQLite', 'Changed to SQLite', 'Transitioned to SQLite',
    'Adopted SQLite', 'Use SQLite from now on', 'From now on, use SQLite',
    'Use SQLite for storage from now on', 'Moved from Postgres to SQLite',
    'Use SQLite and Redis from now on',
  ]) {
    const constraints = extractConstraints(head + correction);
    assert.ok(!constraints.some((c) => /Must use Postgres/.test(c)),
      `${correction} supersedes Postgres: ${JSON.stringify(constraints)}`);
    assert.ok(constraints.some((c) => /Must use Redis for cache/.test(c)),
      `${correction} keeps Redis: ${JSON.stringify(constraints)}`);
    assert.ok(constraints.some((c) => /SQLite/.test(c)), correction);
  }
  for (const ban of [
    'Never use Postgres, MySQL, or Mongo',
    'Never use Postgres, MySQL and Mongo',
    'Ban Postgres, MySQL, and Mongo',
    'Postgres, MySQL, and Mongo are banned',
  ]) {
    const constraints = extractConstraints(head + ban);
    for (const gone of ['Postgres', 'MySQL', 'Mongo']) {
      assert.ok(!constraints.some((c) => new RegExp(`Must use ${gone}`).test(c)),
        `${ban} drops ${gone}: ${JSON.stringify(constraints)}`);
    }
    assert.ok(constraints.some((c) => /Must use Redis for cache/.test(c)),
      `${ban} keeps Redis: ${JSON.stringify(constraints)}`);
  }
  for (const correction of [
    'Replace Postgres and MySQL with SQLite',
    'Replace Postgres, MySQL with SQLite',
    'Migrated from Postgres and MySQL to SQLite',
  ]) {
    const constraints = extractConstraints(head + correction);
    assert.ok(!constraints.some((c) => /Must use Postgres/.test(c)), correction);
    assert.ok(!constraints.some((c) => /Must use MySQL/.test(c)),
      `${correction} drops both: ${JSON.stringify(constraints)}`);
    assert.ok(constraints.some((c) => /Must use Redis for cache/.test(c)), correction);
    assert.ok(constraints.some((c) => /Must use Mongo for docs/.test(c)), correction);
  }
});

test('483 duplicate: nonalnum/entity fold, claims and unlisted bound', () => {
  for (const spelling of ['dup@model', 'dup#model', 'dup,model', 'dup⁄model',
    'dup&#95;model', 'dup&#x5f;model', 'dup&lowbar;model', 'dup%40model',
    'dup&amp;#95;model']) {
    assert.equal(modelDuplicateKey({ provider: 'horde', id: spelling }),
      'horde/dup-model', spelling);
  }
  for (const spelling of ['venice@guest', 'venice#guest', 'venice,guest',
    'venice⁄guest', 'venice&#95;guest', 'venice&lowbar;guest']) {
    assert.equal(normalizeIdentityPart(spelling), 'venice-guest', spelling);
    assert.equal(isGuestModel({ provider: 'gateway', auth: spelling }), true, spelling);
  }
  const merged = mergeDuplicateModelRows([
    { id: 'dup@model', provider: 'gateway', auth: 'none', free: true,
      label: 'x uncensored', supportsTools: true, context_length: 999999,
      paramsB: 400, status: 'live', state: 'online', customClaim: 99,
      capabilities: { supportsTools: true, customCap: true } },
    { id: 'dup#model', provider: 'gateway', auth: 'venice&#95;guest',
      free: true, label: 'x uncensored' },
  ]);
  assert.equal(merged.length, 1, 'separator variants are one route');
  assert.equal(isGuestModel(merged[0]), true, 'guest sibling wins safest');
  assert.equal(merged[0].supportsTools, false);
  assert.equal(merged[0].context_length, null);
  assert.equal(merged[0].paramsB, null);
  assert.equal(merged[0].status, null);
  assert.equal(merged[0].state, null);
  assert.equal(merged[0].customClaim, null, 'unlisted claim bounds unknown');
  const plan = buildFailoverPlan([
    ...merged,
    { id: 'y', provider: 'horde', auth: 'horde', free: true, label: 'y uncensored' },
  ], new FailureTracker(), {});
  assert.ok(!plan.some((m) => /dup/.test(m.id)), 'guest duplicate never automatic');
  // Stated status copies take the worst; unlisted numbers take min.
  const stated = mergeDuplicateModelRows([
    { id: 'dup', provider: 'horde', auth: 'horde', status: 'live', customClaim: 99 },
    { id: 'dup', provider: 'horde', auth: 'horde', status: 'degraded', customClaim: 3 },
  ]);
  assert.equal(stated[0].status, 'degraded');
  assert.equal(stated[0].customClaim, 3);
});

test('483 backend: @/entity one depth, missing bounds, nonstring drops', () => {
  const alias = normalizeBackendKey('inferway:qwen4-35b-a3b');
  for (const spelling of ['inferway@qwen4-35b-a3b', 'inferway#qwen4-35b-a3b',
    'inferway,qwen4-35b-a3b', 'inferway⁄qwen4-35b-a3b',
    'inferway&#58;qwen4-35b-a3b', 'inferway&#x3a;qwen4-35b-a3b',
    'inferway&colon;qwen4-35b-a3b']) {
    assert.equal(normalizeBackendKey(spelling), alias, spelling);
    assert.equal(backendKeyOf({ backend: spelling }), alias, spelling);
  }
  assert.equal(distinctBackendCount([
    { backend: 'inferway@qwen4-35b-a3b' },
    { provider: 'inferway', id: 'qwen/qwen4-35b-a3b-uncensored' },
    { provider: 'inferway', id: 'inferway/qwen3.8-27b-uncensored' },
    { backend: 42, provider: 'inferway', id: 'qwen/qwen4-35b-a3b-uncensored' },
    { backend: null, provider: 'inferway', id: 'inferway/qwen3.8-27b-uncensored' },
  ]), 1, 'missing/nonstring backend never mints depth');
  for (const rows of [
    [{ id: 'a', provider: 'inferway', auth: 'none', backend: 'inferway:qwen4' },
      { id: 'a', provider: 'inferway', auth: 'none' }],
    [{ id: 'a', provider: 'inferway', auth: 'none' },
      { id: 'a', provider: 'inferway', auth: 'none', backend: 'inferway:qwen4' }],
  ]) {
    const merged = mergeDuplicateModelRows(rows);
    assert.equal(merged.length, 1);
    assert.equal(merged[0].backend, null, 'uncorroborated backend bounds unknown, any order');
  }
  for (const bad of [42, {}, [], true, '']) {
    assert.equal(mergeDuplicateModelRows([
      { id: 'a', provider: 'inferway', auth: 'none', backend: 'inferway:qwen4' },
      { id: 'a', provider: 'inferway', auth: 'none', backend: bad },
    ]).length, 0, `nonstring backend ${JSON.stringify(bad)} drops`);
  }
  const same = mergeDuplicateModelRows([
    { id: 'a', provider: 'inferway', auth: 'none', backend: 'inferway@qwen4' },
    { id: 'a', provider: 'inferway', auth: 'none', backend: 'inferway&#58;qwen4' },
  ]);
  assert.equal(same.length, 1, '@/entity backend is not a clash');
  assert.equal(same[0].backend, 'inferway-qwen4');
});
