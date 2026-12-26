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

// audit486 (485 top5, verified first):
// (1) Served modelIdentifier/modelUuid/modelFingerprint/
// modelVariant, workerId/deploymentName/checkpointId, unknown-map
// primary, comma flag strings and capacityFallback passed a strict
// pin. Identity/flag lexicons expand, flag strings split, bare
// ambiguous names count in a carrier or model-shaped at top level.
// (2) CC variable/may-change/plus-fees, US-residents/worldwide-
// except-Canada/jurisdictions/territories, guaranteed-final-false,
// dynamic/stale/example/slippage claims verified exact and won
// best, including nested and beside an exact claim. Lexicon
// recursive.
// (3) Anchor only-use/exclusively-use dropped the WRONG (nearest)
// clause, use-only-nothing dropped one too; banish/eliminate/
// purge/disable/block/forbid, pick/choose, our-database-solely,
// solely/just/we-use never extracted/superseded. Final-use grammar
// targeted: one same-category/purpose clause, nothing drops
// nothing.
// (4) Duplicate guest label/name/baseUrl/proxy/backend/vendor etc.
// rows entered automatic plans; eol/legacy/unsupported/frozen
// status, firstByte/ttfb/service/decode/p95/avg latency and
// negative booleans won the merge; trade/micro/zwsp entity
// spellings split the guest fold. Guest fields entity-safest.
// (5) Backend present-null identifier/uuid/handle/upstream/route/
// gateway/endpoint/host/deployment/worker minted fallback depth;
// Inferway in url/baseUrl/host/channel/transport/vendor/proxy/
// platform counted depth 2; tbd/pending/shared/pooled/auto/
// placeholder backend words minted depth. Unknown canonical.
// Venice never burned (dead-local endpoint above).

const okReply = (text = 'answer', extra = {}) => ({
  text, toolCalls: [], assistantMessage: { role: 'assistant', content: text }, ...extra,
});
const M = (id, provider, auth = 'none') => ({
  id, provider, auth, free: true, source: 'direct', label: `${id} uncensored`,
});

test('486 served: identifier/uuid/fingerprint/variant/worker/deployment/checkpoint, map primary, comma flags, capacityFallback strict-reject', async () => {
  const pinned = M('inferway/qwen4-35b-a3b-uncensored', 'inferway');
  const fallback = M('koboldcpp/RPBizkit-Gemma4-v2-26B-A4B', 'horde', 'horde');
  for (const extra of [
    { modelIdentifier: 'other/model' }, { modelUuid: 'other/model' },
    { modelUUID: 'other/model' }, { modelFingerprint: 'other/model' },
    { modelVariant: 'other/model' }, { workerId: 'other/model' },
    { deploymentName: 'other/model' }, { checkpointId: 'other/model' },
    { checkpointName: 'other/model' }, { uuid: 'other/model' },
    { identifier: 'other/model' }, { fingerprint: 'other/model' },
    { variant: 'other/model' }, { primary: 'other/model' },
    { unknown: { primary: 'other/model' } },
    { unknownCarrier: { primary: 'other/model' } },
    { meta: { primary: 'other/model' } },
    { meta: { modelIdentifier: 'other/model' } },
    { flags: 'fallback,streaming' }, { flags: 'streaming, fallback' },
    { flags: ['fallback,streaming'] }, { flags: 'fallback;streaming' },
    { flags: 'fallback|streaming' }, { flag: 'fallback,streaming' },
    { capacityFallback: true }, { meta: { capacityFallback: true } },
    { flags: ['capacityFallback'] }, { flags: 'capacity-fallback' },
    { overflowFallback: true }, { fallbackCapacity: true },
    { flags: { capacityFallback: true } },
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
  // Live 486: internal tool-repair metadata is not served identity
  // (the reply is still unusable for tool reasons, separately).
  assert.equal(collectServedIdentities({ servedModel: pinned.id,
    repairClasses: ['invalid-json'],
    textProtocolErrors: ['<function=bash><parameter=command>echo TOOL_OK'],
  }, { reply: true }).conflict, false);
  for (const extra of [{}, { warnings: ['hello'] },
    { toolCalls: [{ name: 'x', arguments: { model: 'other/model' } }] },
    { requestedModel: 'other/model' },
    { modelIdentifier: pinned.id }, { capacityFallback: false },
    { flags: 'streaming,tools' }, { variant: 'q4' },
    { unknownCarrier: ['valid'] }]) {
    const fn = async () => okReply('pin answer', { servedModel: pinned.id, ...extra });
    const strict = await completeWithFailover([pinned, fallback],
      [{ role: 'user', content: 'hi' }], fn, new FailureTracker(),
      { pinFirst: pinned, pinStrict: true });
    assert.equal(strict.reply.text, 'pin answer', JSON.stringify(extra));
  }
});

test('486 CC: variable/plus-fees/US-residents/except-Canada/final-false/dynamic/stale/example/slippage strip exact', () => {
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
    { note: 'variable amount' }, { note: 'amount may change' },
    { note: 'receive amount may vary' }, { variableAmount: true },
    { note: 'plus fees' }, { note: 'fees extra' },
    { note: 'additional fees apply' }, { note: 'fees not included' },
    { plusFees: true },
    { note: 'US residents only' }, { note: 'only US residents' },
    { note: 'worldwide except Canada' },
    { note: 'available worldwide except Canada' },
    { note: 'all jurisdictions except Canada' },
    { note: 'everywhere except Canada' },
    { note: 'global except Canadian jurisdictions' },
    { jurisdictions: ['US', 'EU'] }, { territories: ['US'] },
    { residency: 'US' },
    { note: 'Canadian territories excluded' },
    { guaranteedFinal: false }, { finalGuaranteed: false },
    { guaranteed: false }, { final: false }, { isFinal: false },
    { note: 'guaranteed final: false' },
    { note: 'dynamic rate' }, { dynamic: true },
    { note: 'stale quote' }, { staleQuote: true },
    { note: 'example only' }, { example: true },
    { note: 'slippage may apply' }, { slippage: true },
    { note: 'exact, plus fees' }, { exact: true, note: 'plus fees' },
    { meta: { deep: { note: 'plus fees' } } },
    { meta: { a: { b: { c: { dynamic: true } } } } },
    { meta: { a: { b: { guaranteedFinal: false } } } },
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
    { ...base, jurisdictions: ['Canada', 'US'], territories: ['Canada'] }), []);
});

test('486 anchor: only/exclusively-use targeted, use-only-nothing, ban verbs, pick/choose/solely/just/we-use', () => {
  const head = 'Must use Postgres for storage. Must use MySQL for analytics. '
    + 'Must use Redis for cache. Must use Mongo for docs. ';
  for (const correction of [
    'Only use SQLite', 'Exclusively use SQLite', 'Use exclusively SQLite',
    'Only use SQLite for storage',
    'Banish Postgres', 'Eliminate Postgres', 'Purge Postgres',
    'Disable Postgres', 'Block Postgres', 'Forbid Postgres',
    'Postgres is blocked', 'Postgres is disabled',
    'Postgres is forbidden',
    'Pick SQLite', 'Choose SQLite', 'Pick SQLite for storage',
    'Choose SQLite as database',
    'Our database solely is SQLite', 'Our database is solely SQLite',
    'Solely SQLite', 'Just use SQLite', 'We use SQLite',
    'We solely use SQLite', 'We just use SQLite',
    'Use SQLite solely', 'SQLite solely',
  ]) {
    const constraints = extractConstraints(head + correction);
    assert.ok(!constraints.some((c) => /Must use Postgres/.test(c)),
      `${correction} supersedes Postgres: ${JSON.stringify(constraints)}`);
    assert.ok(constraints.some((c) => /Must use Redis for cache/.test(c)),
      `${correction} keeps Redis: ${JSON.stringify(constraints)}`);
    assert.ok(constraints.some((c) => /Must use MySQL for analytics/.test(c)),
      `${correction} keeps MySQL: ${JSON.stringify(constraints)}`);
    assert.ok(constraints.some((c) => /Must use Mongo for docs/.test(c)),
      `${correction} keeps Mongo (targeted, not nearest): ${JSON.stringify(constraints)}`);
  }
  for (const ban of [
    'Banish Postgres and MySQL', 'Eliminate Postgres/MySQL',
    'Purge Postgres, MySQL',
  ]) {
    const constraints = extractConstraints(head + ban);
    assert.ok(!constraints.some((c) => /Must use Postgres/.test(c)), ban);
    assert.ok(!constraints.some((c) => /Must use MySQL/.test(c)),
      `${ban} drops MySQL too: ${JSON.stringify(constraints)}`);
    assert.ok(constraints.some((c) => /Must use Redis for cache/.test(c)),
      `${ban} keeps Redis: ${JSON.stringify(constraints)}`);
  }
  // 'use only nothing' / 'only nothing' is no final use: drops nothing.
  for (const nothing of ['Use only nothing', 'Only nothing']) {
    const kept = extractConstraints(head + nothing);
    assert.ok(kept.some((c) => /Must use Postgres/.test(c)),
      `${nothing} keeps Postgres: ${JSON.stringify(kept)}`);
    assert.ok(kept.some((c) => /Must use Mongo for docs/.test(c)),
      `${nothing} keeps Mongo: ${JSON.stringify(kept)}`);
  }
});

test('486 duplicate: guest label/name/baseUrl/proxy/backend/vendor etc, eol status, latency, negative booleans, entities', () => {
  for (const spelling of ['venice&trade;guest', 'venice&micro;guest',
    'venice&zwsp;guest', 'venice&ZeroWidthSpace;guest',
    'venice\u200bguest']) {
    assert.equal(normalizeIdentityPart(spelling), 'venice-guest', spelling);
    assert.equal(isGuestModel({ provider: 'gateway', auth: spelling }), true, spelling);
  }
  for (const field of ['label', 'name', 'baseUrl', 'proxy', 'backend',
    'vendor', 'displayName', 'title', 'description', 'providerName',
    'service', 'platform', 'network', 'relay', 'mirror', 'hostName',
    'domain', 'website', 'originUrl', 'apiUrl', 'endpointUrl',
    'server', 'node', 'cluster', 'account', 'owner', 'operator',
    'brand', 'organization', 'org', 'company']) {
    const row = { id: 'x', provider: 'gateway', auth: 'none', free: true,
      label: 'x uncensored', [field]: 'venice&trade;guest' };
    if (field === 'label') row.label = 'venice-guest uncensored';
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
        label: 'x uncensored', [field]: 'Venice&micro;Guest' },
    ]);
    assert.equal(merged.length, 1, field);
    assert.equal(isGuestModel(merged[0]), true, `${field} guest sibling wins`);
    assert.equal(merged[0].supportsTools, false, field);
  }
  for (const status of ['eol', 'end-of-life', 'legacy', 'unsupported', 'frozen']) {
    const m = mergeDuplicateModelRows([
      { id: 'd', provider: 'horde', auth: 'horde', status: 'live' },
      { id: 'd', provider: 'horde', auth: 'horde', status },
    ]);
    assert.equal(m[0].status, status, `${status} beats live`);
  }
  for (const field of ['firstByteMs', 'firstByte', 'ttfbMs', 'ttfb',
    'serviceMs', 'decodeMs', 'p95Ms', 'p95', 'avgMs', 'meanMs',
    'medianMs', 'p99Ms', 'totalMs', 'wallMs']) {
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
  for (const field of ['eol', 'legacy', 'unsupported', 'frozen',
    'isEol', 'isLegacy', 'isUnsupported', 'isFrozen', 'endOfLife']) {
    const m = mergeDuplicateModelRows([
      { id: 'd', provider: 'horde', auth: 'horde', [field]: false },
      { id: 'd', provider: 'horde', auth: 'horde', [field]: true },
    ]);
    assert.equal(m[0][field], true, `${field} OR-merges safest`);
  }
});

test('486 backend: present-null identity fields unknown, Inferway url/baseUrl/host/channel/etc one depth, unknown words canonical', () => {
  for (const field of ['identifier', 'uuid', 'handle', 'upstream',
    'route', 'gateway', 'endpoint', 'host', 'deployment', 'worker',
    'backendIdentifier', 'backendUuid', 'backendHandle',
    'upstreamRoute', 'gatewayId', 'endpointId', 'hostId',
    'deploymentId', 'workerId', 'routeId', 'channel', 'transport',
    'vendor', 'proxy', 'platform', 'url', 'baseUrl', 'service',
    'node']) {
    assert.equal(backendKeyOf({ provider: 'gateway', id: 'a', [field]: null }),
      null, `present-null ${field} never mints depth`);
    assert.equal(distinctBackendCount([
      { provider: 'gateway', id: 'a', [field]: null },
      { provider: 'gateway', id: 'a' },
    ]), 1, field);
  }
  for (const field of ['url', 'baseUrl', 'host', 'channel', 'transport',
    'vendor', 'proxy', 'platform', 'service', 'node', 'name', 'label',
    'domain', 'website', 'server', 'relay', 'mirror', 'network',
    'account', 'owner', 'operator', 'brand', 'company', 'org']) {
    const row = { provider: 'gateway', id: 'a',
      [field]: ['url', 'baseUrl', 'host', 'domain', 'website'].includes(field)
        ? 'https://api.inferway.ai/v1' : 'inferway' };
    assert.equal(distinctBackendCount([row,
      { provider: 'inferway', id: 'b' }]), 1,
    `Inferway ${field} marker is the one backend`);
  }
  for (const word of ['tbd', 'pending', 'shared', 'pooled', 'auto',
    'placeholder', 'automatic', 'unspecified']) {
    assert.equal(backendKeyOf({ provider: 'gateway', id: 'a', backend: word }),
      null, `${word} backend is unknown canonical`);
    assert.equal(normalizeModelIdentity(
      { provider: 'gateway', id: 'a', backend: word }).backend, null, word);
  }
  // Explicit entity spelling still equals the fallback fold.
  assert.equal(
    backendKeyOf({ provider: 'gateway', id: 'dup/model', backend: 'gateway&colon;dup&lowbar;model' }),
    backendKeyOf({ provider: 'gateway', id: 'dup/model' }));
});
