import test from 'node:test';
import assert from 'node:assert/strict';
process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
import {
  collectServedIdentities, mergeDuplicateModelRows,
  backendKeyOf, distinctBackendCount, isGuestModel,
  normalizeIdentityPart, normalizeModelIdentity,
} from '../lib/models.mjs';
import { completeWithFailover, FailureTracker, buildFailoverPlan } from '../lib/failover.mjs';
import { pickRoute } from '../lib/cc-script.mjs';
import { providerRowUncertainty, formatProviderRanking, ccExactBlockerReasons } from '../lib/cc-crypto.mjs';
import { extractConstraints } from '../lib/task-drift.mjs';

// audit484 (483 top5, verified first):
// (1) Served encoded keys (entity/percent/fullwidth), unknown
// carriers (envelope/details/any nested object), identity
// synonyms (engine/deployment/backendModel/*model) and flag
// synonyms (modelMismatch/substituted/rerouted) passed a strict
// pin. Keys normalize entity+percent+NFKC, unknown carriers
// scan bounded, synonyms/flags expand; tool payload and
// requested-model echoes stay non-identity.
// (2) CC estimate/exclusion synonyms, nested claims and
// non-note fields verified exact and won best. Recursive
// normalized scan with estimate/exclusion lexicons.
// (3) Anchor avoid/no/prohibited/retired, slash lists, passive
// replaced-by, decision/henceforth/going-with/settled-on and
// database-is-now never extracted/superseded. Grammar supersedes
// targeted only.
// (4) Duplicate guest entity-case/no-semicolon spellings and
// source-only guest rows entered automatic plans; negative
// status ('not live'/'inactive') and negative latency won the
// merge. Full entity fold, source is guest identity, safest
// status/latency lexicon.
// (5) Backend explicit-vs-fallback spelling split depth
// (hyphen vs slash); present-null backend minted fallback
// depth. Fallback folds through normalizeBackendKey; present
// null/nonstring is unknown and never counts.
// Venice never burned (dead-local endpoint above).

const okReply = (text = 'answer', extra = {}) => ({
  text, toolCalls: [], assistantMessage: { role: 'assistant', content: text }, ...extra,
});
const M = (id, provider, auth = 'none') => ({
  id, provider, auth, free: true, source: 'direct', label: `${id} uncensored`,
});

test('484 served: encoded keys, unknown carriers, synonyms, flags strict-reject', async () => {
  const pinned = M('inferway/qwen4-35b-a3b-uncensored', 'inferway');
  const fallback = M('koboldcpp/RPBizkit-Gemma4-v2-26B-A4B', 'horde', 'horde');
  for (const extra of [
    { 'served&#95;model': 'other/model' },
    { '%73ervedModel': 'other/model' },
    { 'ｓｅｒｖｅｄＭｏｄｅｌ': 'other/model' },
    { 'served&lowbar;model': 'other/model' },
    { envelope: { model: 'other/model' } },
    { details: { model: 'other/model' } },
    { debug: { servedModel: 'other/model' } },
    { trace: { nested: { model: 'other/model' } } },
    { unknownCarrier: { nested: { model: 'other/model' } } },
    { info: { modelName: 'other/model' } },
    { engine: 'other/model' },
    { deployment: 'other/model' },
    { checkpoint: 'other/model' },
    { backendModel: 'other/model' },
    { inferenceModel: 'other/model' },
    { assistantModel: 'other/model' },
    { llm: 'other/model' },
    { customModel: 'other/model' },
    { modelMismatch: true },
    { identityConflict: true },
    { servedDifferent: true },
    { substituted: true },
    { rerouted: true },
    { 'served&#95;mismatch': true },
    { meta: { modelMismatch: true } },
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
  for (const extra of [{}, { warnings: ['hello'] },
    { toolCalls: [{ name: 'x', arguments: { model: 'other/model' } }] },
    { requestedModel: 'other/model' },
    { envelope: { model: pinned.id } }, { engine: pinned.id },
    { modelMismatch: false }, { servedConflict: false }]) {
    const fn = async () => okReply('pin answer', { servedModel: pinned.id, ...extra });
    const strict = await completeWithFailover([pinned, fallback],
      [{ role: 'user', content: 'hi' }], fn, new FailureTracker(),
      { pinFirst: pinned, pinStrict: true });
    assert.equal(strict.reply.text, 'pin answer', JSON.stringify(extra));
  }
});

test('484 CC: estimate/exclusion synonyms nested non-note strip exact/best', () => {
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
    { meta: { isEstimate: true } },
    { details: { excluded: 'Canada' } },
    { flags: { estimate: true } },
    { warnings: ['estimate only'] },
    { label: 'not available in Canada' },
    { delivery: 'unavailable in Canada' },
    { approx: true }, { approximate: true }, { indicative: true },
    { ballpark: true }, { projected: true }, { nonBinding: true },
    { notGuaranteed: true }, { provisional: true },
    { banned: true }, { restricted: 'Canada' }, { ineligible: true },
    { geoBlocked: true }, { suspended: true },
    { note: 'approx&#105;mate only' },
    { note: 'indicative quote, subject to change' },
    { kyc: 'Canadian residents cannot buy' },
    { meta: { nested: { deep: { banned: 'Canada' } } } },
  ]) {
    const row = { ...base, provider: 'Blocked', ...patch };
    assert.ok(ccExactBlockerReasons(row).length, JSON.stringify(patch));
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

test('484 anchor: avoid/no/prohibited/retired/slash/passive/decision grammar', () => {
  const head = 'Must use Postgres for storage. Must use MySQL for analytics. '
    + 'Must use Redis for cache. Must use Mongo for docs. ';
  for (const correction of [
    'Avoid Postgres', 'Avoid using Postgres', 'No Postgres',
    'No more Postgres', 'Postgres is prohibited',
    'Use of Postgres is prohibited', 'Retired Postgres',
    'Postgres is retired', 'We retired Postgres',
    'Postgres was replaced by SQLite',
    'Postgres has been replaced with SQLite',
    'Decision: SQLite', 'Decision: use SQLite',
    'The decision is SQLite', 'Henceforth use SQLite',
    'Henceforth, SQLite for storage', 'Going with SQLite',
    'We are going with SQLite', 'Settled on SQLite',
    'We settled on SQLite', 'The database is now SQLite',
    'Database is SQLite now', 'Database now: SQLite',
  ]) {
    const constraints = extractConstraints(head + correction);
    assert.ok(!constraints.some((c) => /Must use Postgres/.test(c)),
      `${correction} supersedes Postgres: ${JSON.stringify(constraints)}`);
    assert.ok(constraints.some((c) => /Must use Redis for cache/.test(c)),
      `${correction} keeps Redis: ${JSON.stringify(constraints)}`);
    assert.ok(constraints.some((c) => /Must use MySQL for analytics/.test(c)),
      `${correction} keeps MySQL: ${JSON.stringify(constraints)}`);
  }
  for (const ban of [
    'Never use Postgres/MySQL/Mongo',
    'Avoid Postgres/MySQL',
    'Use SQLite, not Postgres/MySQL',
  ]) {
    const constraints = extractConstraints(head + ban);
    assert.ok(!constraints.some((c) => /Must use Postgres/.test(c)), ban);
    assert.ok(!constraints.some((c) => /Must use MySQL/.test(c)),
      `${ban} drops MySQL too: ${JSON.stringify(constraints)}`);
    assert.ok(constraints.some((c) => /Must use Redis for cache/.test(c)),
      `${ban} keeps Redis: ${JSON.stringify(constraints)}`);
  }
});

test('484 duplicate: guest entity case, source-only, negative status/latency', () => {
  for (const spelling of ['venice&Lowbar;guest', 'venice&LOWBAR;guest',
    'venice&#95guest', 'venice&#x5fguest', '&Tab;venice-guest',
    'venice%26%2395%3bguest']) {
    assert.equal(normalizeIdentityPart(spelling), 'venice-guest', spelling);
    assert.equal(isGuestModel({ provider: 'gateway', auth: spelling }), true, spelling);
  }
  // Source-only guest is guest identity, never automatic.
  const sourceGuest = { id: 'x', provider: 'gateway', auth: 'none',
    source: 'venice&#95;guest', free: true, label: 'x uncensored' };
  assert.equal(isGuestModel(sourceGuest), true);
  assert.equal(normalizeModelIdentity(sourceGuest).auth, 'venice-guest');
  const plan = buildFailoverPlan([sourceGuest,
    { id: 'y', provider: 'horde', auth: 'horde', free: true, label: 'y uncensored' }],
  new FailureTracker(), {});
  assert.ok(!plan.some((m) => m.id === 'x'), 'source-only guest never automatic');
  // Duplicate merge: source guest sibling wins safest.
  const merged = mergeDuplicateModelRows([
    { id: 'dup', provider: 'gateway', auth: 'none', source: 'direct',
      free: true, label: 'x uncensored', supportsTools: true },
    { id: 'dup', provider: 'gateway', auth: 'none', source: 'Venice&Lowbar;Guest',
      free: true, label: 'x uncensored' },
  ]);
  assert.equal(merged.length, 1);
  assert.equal(isGuestModel(merged[0]), true, 'source guest sibling wins');
  assert.equal(merged[0].supportsTools, false);
  // Negative status lexicon + negative latency bound safest.
  for (const status of ['not live', 'inactive', 'unhealthy',
    'out of service', 'not online', 'suspended']) {
    const m = mergeDuplicateModelRows([
      { id: 'd', provider: 'horde', auth: 'horde', status: 'live' },
      { id: 'd', provider: 'horde', auth: 'horde', status },
    ]);
    assert.equal(m[0].status, status, `${status} beats live`);
  }
  const lat = mergeDuplicateModelRows([
    { id: 'd', provider: 'horde', auth: 'horde', latencyMs: -5, responseTimeMs: -1, pingMs: 10 },
    { id: 'd', provider: 'horde', auth: 'horde', latencyMs: 100, responseTimeMs: 50, pingMs: 90 },
  ]);
  assert.equal(lat[0].latencyMs, null, 'negative latency bounds unknown');
  assert.equal(lat[0].responseTimeMs, null);
  assert.equal(lat[0].pingMs, 90, 'worse-is-bigger takes max');
});

test('484 backend: explicit vs fallback one depth, null never counts', () => {
  assert.equal(
    backendKeyOf({ provider: 'gateway', id: 'dup-model', backend: 'gateway:dup-model' }),
    backendKeyOf({ provider: 'gateway', id: 'dup/model' }));
  assert.equal(
    backendKeyOf({ provider: 'gateway', id: 'dup/model', backend: 'gateway/dup-model' }),
    backendKeyOf({ provider: 'Gateway', id: 'dup&#95;model' }));
  assert.equal(distinctBackendCount([
    { provider: 'gateway', id: 'dup-model', backend: 'gateway:dup-model' },
    { provider: 'gateway', id: 'dup/model' },
    { provider: 'gateway', id: 'other' },
  ]), 2, 'explicit and fallback spellings are one backend');
  assert.equal(distinctBackendCount([null, undefined, {}, { backend: null },
    { backend: null, provider: 'gateway', id: 'dup/model' },
    { backend: 42, provider: 'gateway', id: 'dup/model' }]), 0,
  'null/unknown backend never counts as depth');
  assert.equal(backendKeyOf(null), null);
  assert.equal(backendKeyOf({}), null);
  assert.equal(distinctBackendCount([
    { provider: 'inferway', id: 'qwen/qwen4-35b-a3b-uncensored' },
    { provider: 'inferway', id: 'inferway/qwen3.8-27b-uncensored', backend: 'inferway:qwen4-35b-a3b' },
    { provider: 'infer&#119;ay', id: 'whatever' },
  ]), 1, 'Inferway explicit/fallback/entity spellings stay one backend');
  // Merged uncorroborated backend (null) beside the explicit
  // sibling does not mint a second depth unit.
  const merged = mergeDuplicateModelRows([
    { id: 'a', provider: 'gateway', auth: 'none', backend: 'custom:backend' },
    { id: 'a', provider: 'gateway', auth: 'none' },
  ]);
  assert.equal(merged[0].backend, null);
  assert.equal(distinctBackendCount([...merged,
    { id: 'a', provider: 'gateway', auth: 'none', backend: 'custom:backend' }]), 1);
});
