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

// audit485 (484 top5, verified first):
// (1) Served modelSlug/modelKey/modelRef/modelLabel, bare
// fallback/substituted/redirected/downgraded flags and unknown
// bare-string lists passed a strict pin. Identity/flag lexicons
// expand, unknown arrays are identity claims; warnings and tool
// payload stay non-identity.
// (2) CC US-only/no-Canadian, floating/final-at-checkout, sample/
// cached/referenceOnly, roughly, rate-not-locked, geo/coming/
// waitlist claims verified exact and won best, including combined
// with an exact claim. Lexicon normalizes separators/entities.
// (3) Anchor remove/kill/drop/exclude/abandon/switch-away/migrate-
// off/get-rid/phase/sunset/deprecate, only/exclusively, final/
// locked/chosen, will-use, database:/our-database and lowercase
// no never extracted/superseded. Grammar supersedes targeted only.
// (4) Duplicate guest origin/via/route/upstream/gateway/endpoint
// rows and mdash/ndash/middot/minus entity spellings entered
// automatic plans; closed/retired/etc status, first-token/delay/
// lag/generation latency and negative booleans won the merge.
// Guest fields fold entity-safest; merge bounds safest.
// (5) Backend Inferway in auth/source counted depth 2; present-
// null backendId/etc minted fallback depth. Inferway markers
// canonicalise to one backend, present backend-alias claims are
// explicit (malformed/unknown/conflicting never counts), explicit
// entity spellings equal the fallback fold.
// Venice never burned (dead-local endpoint above).

const okReply = (text = 'answer', extra = {}) => ({
  text, toolCalls: [], assistantMessage: { role: 'assistant', content: text }, ...extra,
});
const M = (id, provider, auth = 'none') => ({
  id, provider, auth, free: true, source: 'direct', label: `${id} uncensored`,
});

test('485 served: modelSlug/Key/Ref/Label, flags, unknown bare lists strict-reject', async () => {
  const pinned = M('inferway/qwen4-35b-a3b-uncensored', 'inferway');
  const fallback = M('koboldcpp/RPBizkit-Gemma4-v2-26B-A4B', 'horde', 'horde');
  for (const extra of [
    { modelSlug: 'other/model' }, { modelKey: 'other/model' },
    { modelRef: 'other/model' }, { modelLabel: 'other/model' },
    { modelCode: 'other/model' }, { modelHandle: 'other/model' },
    { meta: { slug: 'other/model' } }, { identity: { key: 'other/model' } },
    { route: { ref: 'other/model' } }, { meta: { label: 'other/model' } },
    { fallback: true }, { substituted: true }, { redirected: true },
    { downgraded: true }, { isFallback: true }, { fellBack: true },
    { substitution: true }, { redirect: true }, { downgrade: true },
    { fallbackTo: 'other/model' }, { redirectedTo: 'other/model' },
    { downgradedTo: 'other/model' }, { substitutedWith: 'other/model' },
    { flags: ['fallback'] }, { flags: ['substituted'] },
    { flags: { redirected: true } }, { meta: { downgraded: true } },
    { unknownCarrier: ['other/model'] }, { unknownCarrier: ['other-model'] },
    { unknownCarrier: [{ slug: 'other/model' }] },
    { models: ['other/model'] }, { models: [{ slug: 'other/model' }] },
    { alternates: ['other/model'] },
    { unknownCarrier: { nested: ['other/model'] } },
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
    { modelSlug: pinned.id }, { fallback: false },
    { substituted: false }, { flags: ['streaming'] },
    { unknownCarrier: ['valid'] }]) {
    const fn = async () => okReply('pin answer', { servedModel: pinned.id, ...extra });
    const strict = await completeWithFailover([pinned, fallback],
      [{ role: 'user', content: 'hi' }], fn, new FailureTracker(),
      { pinFirst: pinned, pinStrict: true });
    assert.equal(strict.reply.text, 'pin answer', JSON.stringify(extra));
  }
});

test('485 CC: US-only/floating/sample/cached/reference/roughly/not-locked/geo/waitlist strip exact', () => {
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
    { note: 'US only' }, { note: 'U.S.-only' }, { note: 'United States only' },
    { note: 'no Canadian buyers' }, { note: 'not for Canadian residents' },
    { note: 'Canadians cannot buy' }, { meta: { usOnly: true } },
    { meta: { canada: false } }, { availableCountries: ['US'] },
    { regions: ['US'] }, { country: 'US' },
    { note: 'floating rate' }, { floating: true },
    { note: 'rate floats until checkout' },
    { note: 'final amount at checkout' },
    { note: 'checkout will confirm amount' },
    { note: 'sample quote' }, { sample: true },
    { note: 'cached quote' }, { cached: true },
    { note: 'reference only' }, { referenceOnly: true },
    { note: 'roughly 0.03' }, { roughly: true },
    { note: 'rate not locked' }, { note: 'rate-not-locked' },
    { rateLocked: false }, { locked: false }, { quoteLocked: false },
    { note: 'geo restricted' }, { geoFenced: true },
    { note: 'coming soon to Canada' }, { note: 'Canada coming soon' },
    { note: 'waitlist for Canada' }, { waitlist: true },
    { comingSoon: true },
    { note: 'exact estimate' }, { exact: true, estimate: true },
    { note: 'estim&#97;te only, exact' },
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
  assert.deepEqual(ccExactBlockerReasons(
    { ...base, availableCountries: ['Canada', 'US'], rateLocked: true }), []);
});

test('485 anchor: ban verbs, only/exclusively, final/locked/chosen, will/database/our, lowercase no', () => {
  const head = 'Must use Postgres for storage. Must use MySQL for analytics. '
    + 'Must use Redis for cache. Must use Mongo for docs. ';
  for (const correction of [
    'Remove Postgres', 'Kill Postgres', 'Drop Postgres',
    'Exclude Postgres', 'Abandon Postgres',
    'Switch away from Postgres', 'Migrate off Postgres',
    'Get rid of Postgres', 'Phase out Postgres', 'Sunset Postgres',
    'Deprecate Postgres', 'Postgres is deprecated',
    'Postgres is sunset', 'Use only SQLite', 'Only SQLite',
    'Exclusively SQLite', 'Use SQLite exclusively', 'SQLite only',
    'Final: SQLite', 'Locked: SQLite', 'Chosen: SQLite',
    'Final choice is SQLite', 'Locked in SQLite',
    'We will use SQLite', 'Database: SQLite',
    'Our database is SQLite', 'The database is SQLite',
    'no postgres', 'No postgres', 'no more postgres',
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
    'Remove Postgres/MySQL', 'Kill Postgres and MySQL',
    'Exclude Postgres, MySQL', 'no postgres/mysql',
  ]) {
    const constraints = extractConstraints(head + ban);
    assert.ok(!constraints.some((c) => /Must use Postgres/.test(c)), ban);
    assert.ok(!constraints.some((c) => /Must use MySQL/.test(c)),
      `${ban} drops MySQL too: ${JSON.stringify(constraints)}`);
    assert.ok(constraints.some((c) => /Must use Redis for cache/.test(c)),
      `${ban} keeps Redis: ${JSON.stringify(constraints)}`);
  }
  // 'no problem' is not a correction and drops nothing.
  const kept = extractConstraints(head + 'No problem');
  assert.ok(kept.some((c) => /Must use Postgres/.test(c)),
    `no problem keeps Postgres: ${JSON.stringify(kept)}`);
});

test('485 duplicate: guest route fields/entities, closed status, latency, negative booleans', () => {
  for (const spelling of ['venice&mdash;guest', 'venice&ndash;guest',
    'venice&middot;guest', 'venice&minus;guest', 'venice&horbar;guest',
    'venice&MDASH;guest', 'venice&lowline;guest']) {
    assert.equal(normalizeIdentityPart(spelling), 'venice-guest', spelling);
    assert.equal(isGuestModel({ provider: 'gateway', auth: spelling }), true, spelling);
  }
  for (const field of ['origin', 'via', 'route', 'upstream', 'gateway', 'endpoint']) {
    const row = { id: 'x', provider: 'gateway', auth: 'none', free: true,
      label: 'x uncensored', [field]: 'venice&mdash;guest' };
    assert.equal(isGuestModel(row), true, field);
    assert.equal(normalizeModelIdentity(row).auth, 'venice-guest', field);
    const plan = buildFailoverPlan([row,
      { id: 'y', provider: 'horde', auth: 'horde', free: true, label: 'y uncensored' }],
    new FailureTracker(), {});
    assert.ok(!plan.some((m) => m.id === 'x'), `${field} guest never automatic`);
    const merged = mergeDuplicateModelRows([
      { id: 'dup', provider: 'gateway', auth: 'none', free: true,
        label: 'x uncensored', supportsTools: true },
      { id: 'dup', provider: 'gateway', auth: 'none', free: true,
        label: 'x uncensored', [field]: 'Venice&ndash;Guest' },
    ]);
    assert.equal(merged.length, 1, field);
    assert.equal(isGuestModel(merged[0]), true, `${field} guest sibling wins`);
    assert.equal(merged[0].supportsTools, false, field);
  }
  for (const status of ['closed', 'retired', 'deprecated', 'sunset',
    'ended', 'terminated', 'discontinued', 'gone', 'removed',
    'expired', 'revoked', 'banned']) {
    const m = mergeDuplicateModelRows([
      { id: 'd', provider: 'horde', auth: 'horde', status: 'live' },
      { id: 'd', provider: 'horde', auth: 'horde', status },
    ]);
    assert.equal(m[0].status, status, `${status} beats live`);
  }
  for (const field of ['firstTokenMs', 'firstToken', 'delayMs', 'lagMs',
    'generationMs', 'timeToFirstTokenMs']) {
    const neg = mergeDuplicateModelRows([
      { id: 'd', provider: 'horde', auth: 'horde', [field]: -5 },
      { id: 'd', provider: 'horde', auth: 'horde', [field]: 100 },
    ]);
    assert.equal(neg[0][field], null, `negative ${field} bounds unknown`);
    const max = mergeDuplicateModelRows([
      { id: 'd', provider: 'horde', auth: 'horde', [field]: 10 },
      { id: 'd', provider: 'horde', auth: 'horde', [field]: 100 },
    ]);
    assert.equal(max[0][field], 100, `${field} worse-is-bigger takes max`);
  }
  for (const field of ['closed', 'retired', 'deprecated', 'sunset',
    'ended', 'terminated', 'expired', 'revoked', 'banned', 'isClosed']) {
    const m = mergeDuplicateModelRows([
      { id: 'd', provider: 'horde', auth: 'horde', [field]: false },
      { id: 'd', provider: 'horde', auth: 'horde', [field]: true },
    ]);
    assert.equal(m[0][field], true, `${field} OR-merges safest`);
  }
});

test('485 backend: Inferway auth/source one depth, null alias unknown, entity explicit = fallback', () => {
  assert.equal(distinctBackendCount([
    { provider: 'gateway', auth: 'inferway', id: 'a' },
    { provider: 'inferway', id: 'b' },
  ]), 1, 'Inferway auth marker is the one backend');
  assert.equal(distinctBackendCount([
    { provider: 'gateway', source: 'infer&#119;ay', id: 'a' },
    { provider: 'inferway', id: 'inferway/qwen3.8-27b-uncensored' },
  ]), 1, 'Inferway source/entity marker is the one backend');
  assert.equal(distinctBackendCount([
    { provider: 'gateway', endpoint: 'https://api.inferway.ai/v1', id: 'a' },
    { provider: 'inferway', id: 'b' },
  ]), 1, 'Inferway endpoint is the one backend');
  for (const field of ['backendId', 'backendKey', 'backendName',
    'backendRef', 'backendSlug', 'upstreamId']) {
    assert.equal(distinctBackendCount([
      { provider: 'gateway', id: 'a', [field]: null },
      { provider: 'gateway', id: 'a' },
    ]), 1, `present-null ${field} never mints depth`);
    assert.equal(backendKeyOf({ provider: 'gateway', id: 'a', [field]: null }), null, field);
    assert.equal(backendKeyOf({ provider: 'gateway', id: 'a', [field]: 'unknown' }), null, field);
    assert.equal(
      backendKeyOf({ provider: 'gateway', id: 'dup/model', [field]: 'gateway&colon;dup&lowbar;model' }),
      backendKeyOf({ provider: 'gateway', id: 'dup/model' }),
      `explicit entity ${field} equals fallback`);
  }
  assert.equal(
    backendKeyOf({ provider: 'gateway', id: 'x', backend: 'infer&#119;ay:qwen3.8-27b' }),
    backendKeyOf({ provider: 'inferway', id: 'y' }),
    'explicit entity Inferway backend canonicalises');
  assert.equal(distinctBackendCount([
    { provider: 'gateway', auth: 'inferway', id: 'a', backend: 'custom:backend' },
    { provider: 'inferway', id: 'b' },
  ]), 1, 'explicit contradicting Inferway marker is unknown, not depth');
  const merged = mergeDuplicateModelRows([
    { id: 'a', provider: 'gateway', auth: 'none', backendId: 'custom:backend' },
    { id: 'a', provider: 'gateway', auth: 'none' },
  ]);
  assert.equal(merged[0].backend, null, 'uncorroborated backendId bounds unknown');
  assert.equal(distinctBackendCount([...merged,
    { id: 'a', provider: 'gateway', auth: 'none', backendId: 'custom:backend' }]), 1);
});
