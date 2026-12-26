import test from 'node:test';
import assert from 'node:assert/strict';
process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
import {
  collectServedIdentities, mergeDuplicateModelRows,
  backendKeyOf, distinctBackendCount, isGuestModel,
  normalizeModelIdentity, HORDE_DEMOTED_ORDER,
} from '../lib/models.mjs';
import { completeWithFailover, FailureTracker, buildFailoverPlan } from '../lib/failover.mjs';
import { pickRoute } from '../lib/cc-script.mjs';
import { providerRowUncertainty, formatProviderRanking, ccExactBlockerReasons } from '../lib/cc-crypto.mjs';
import { extractConstraints } from '../lib/task-drift.mjs';

// audit488 (487 top5, verified first):
// (1) Served processor/inferenceEngine/routedTo/targetModel/
// modelAlias/worker/node/replica/shard and switched/migrated/
// degraded/proxyUsed/cached flags passed a strict pin. Expand:
// strong identity keys any value, ambiguous bare names carrier
// any / top-level model-shaped only, cachedAt is not a claim.
// (2) CC netOfFees/feesDeducted/spreadIncluded/finalSettlement
// false, excluding/subject-to/plus spread-markup, excluding
// Canada, US-customers-only, available US/UK regions, final
// settlement later and market/quote expiry verified exact and
// won best. Lexicon recursive; net-after-fees-deducted true
// stays exact (honest amount, never stripped).
// (3) Anchor embrace/land/landed/replaces/prohibit/ax/done:/
// finished:/from-now-on/is-the-database never extracted or
// superseded. Grammar targeted (one clause).
// (4) Duplicate guest relayName/forwarder/tunnel/bridge/
// middleman/intermediary/distributor/namespace/prefix/base/
// protocol/scheme/endpointName/datacenter/colo/edge/cdn entered
// automatic plans; overloaded/capacity-full/full/maint/draining/
// cordoned/tainted/evicted/preempted status and prefill/e2e/
// endToEnd latency won the merge. Guest safest.
// (5) Backend present-null forwarder/tunnel/bridge/namespace/
// processor/replica/shard/downstream/base/hostname minted
// depth; primary/main/core/base/native/internal/smart/
// round-robin/load-balanced/example/sample/demo/custom/partner/
// vendor backend words minted depth; Inferway in namespace/
// processor counted depth 2. Unknown canonical.
// Venice never burned (dead-local endpoint above).

const okReply = (text = 'answer', extra = {}) => ({
  text, toolCalls: [], assistantMessage: { role: 'assistant', content: text }, ...extra,
});
const M = (id, provider, auth = 'none') => ({
  id, provider, auth, free: true, source: 'direct', label: `${id} uncensored`,
});

test('488 served: processor/inferenceEngine/routedTo/targetModel/modelAlias/worker/node/replica/shard, switched/migrated/degraded/proxyUsed/cached strict-reject', async () => {
  const pinned = M('inferway/qwen4-35b-a3b-uncensored', 'inferway');
  const fallback = M('koboldcpp/RPBizkit-Gemma4-v2-26B-A4B', 'horde', 'horde');
  for (const extra of [
    { processor: 'other/model' }, { inferenceEngine: 'other/model' },
    { inferenceEngine: 'other' }, { routedTo: 'other/model' },
    { routedTo: 'other' }, { targetModel: 'other/model' },
    { targetModel: 'other' }, { modelAlias: 'other/model' },
    { modelAlias: 'other' }, { worker: 'other/model' },
    { node: 'other/model' }, { replica: 'other/model' },
    { shard: 'other/model' }, { modelProcessor: 'other/model' },
    { meta: { processor: 'other' } }, { meta: { worker: 'other' } },
    { meta: { node: 'other' } }, { meta: { replica: 'other' } },
    { meta: { shard: 'other' } },
    { switched: true }, { migrated: true }, { degraded: true },
    { proxyUsed: true }, { usedProxy: true }, { cached: true },
    { isCached: true }, { modelSwitched: true },
    { meta: { degraded: true } }, { meta: { cached: true } },
    { flags: ['switched'] }, { flags: ['migrated'] },
    { flags: ['degraded'] }, { flags: ['proxyUsed'] },
    { flags: ['cached'] }, { flags: 'cached,streaming' },
    { flags: 'switched;streaming' }, { flags: { migrated: true } },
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
  for (const extra of [{}, { processor: pinned.id },
    { worker: 'worker-1' }, { node: 'node-1' },
    { switched: false }, { cached: false }, { degraded: false },
    { cachedAt: '2026-12-26T00:00:00Z' },
    { flags: 'streaming,tools' }]) {
    const fn = async () => okReply('pin answer', { servedModel: pinned.id, ...extra });
    const strict = await completeWithFailover([pinned, fallback],
      [{ role: 'user', content: 'hi' }], fn, new FailureTracker(),
      { pinFirst: pinned, pinStrict: true });
    assert.equal(strict.reply.text, 'pin answer', JSON.stringify(extra));
  }
});

test('488 CC: netOfFees/feesDeducted false, excluding/subject/plus spread-markup, excluding Canada, US customers, US/UK regions, settlement later, market expires strip exact; net deducted stays exact', () => {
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
    { netOfFees: false }, { feesDeducted: false },
    { netAfterFees: false }, { spreadIncluded: false },
    { markupIncluded: false }, { finalSettlement: false },
    { settlementFinal: false },
    { note: 'excluding spread' }, { note: 'excluding markup' },
    { note: 'subject to spread' }, { note: 'subject to markup' },
    { note: 'plus spread' }, { note: 'plus markup' },
    { note: 'spread not included' }, { note: 'markup on top' },
    { note: 'fees not deducted' }, { note: 'not net of fees' },
    { note: 'excluding Canada' }, { note: 'excludes Canadians' },
    { note: 'US customers only' }, { note: 'only US customers' },
    { note: 'customers in the US only' },
    { note: 'available in US and UK regions' },
    { note: 'available in the US and EU' },
    { note: 'available US only' }, { note: 'regions: US, UK' },
    { note: 'final settlement later' },
    { note: 'amount determined at settlement' },
    { note: 'quote expires at market' },
    { note: 'market rate expires' }, { note: 'quote expired' },
    { regions: ['US', 'UK'] }, { availableRegions: ['UK'] },
    { exact: true, note: 'excluding Canada' },
    { meta: { deep: { netOfFees: false } } },
    { meta: { a: { b: { feesDeducted: false } } } },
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
  // Honest net amount: fees deducted / net of fees stated true
  // is the exact amount, never stripped by the new lexicon.
  assert.deepEqual(ccExactBlockerReasons(
    { ...base, netOfFees: true, feesDeducted: true,
      spreadIncluded: true, finalSettlement: true,
      note: 'net after fees deducted, final settlement amount',
      markets: ['Canada', 'US'] }), []);
  assert.equal(providerRowUncertainty(
    { ...base, netOfFees: true, feesDeducted: true }, bound).verified, true);
});

test('488 anchor: embrace/land/landed/replaces/prohibit/ax/done/finished/from-now-on/is-the-database', () => {
  const head = 'Must use Postgres for storage. Must use MySQL for analytics. '
    + 'Must use Redis for cache. Must use Mongo for docs. ';
  for (const correction of [
    'Embrace SQLite', 'Land on SQLite', 'Landed on SQLite',
    'SQLite replaces Postgres', 'Prohibit Postgres', 'Ax Postgres',
    'Done: SQLite', 'Finished: SQLite', 'SQLite from now on',
    'From now on SQLite', 'SQLite is the database',
    'SQLite is database', 'The database is SQLite',
    'Postgres is prohibited', 'Postgres is axed',
  ]) {
    const constraints = extractConstraints(head + correction);
    assert.ok(!constraints.some((c) => /Must use Postgres/.test(c)),
      `${correction} supersedes Postgres: ${JSON.stringify(constraints)}`);
    assert.ok(constraints.some((c) => /Must use Redis for cache/.test(c)),
      `${correction} keeps Redis: ${JSON.stringify(constraints)}`);
    assert.ok(constraints.some((c) => /Must use MySQL for analytics/.test(c)),
      `${correction} keeps MySQL: ${JSON.stringify(constraints)}`);
    assert.ok(constraints.some((c) => /Must use Mongo for docs/.test(c)),
      `${correction} keeps Mongo (targeted): ${JSON.stringify(constraints)}`);
  }
  for (const ban of ['Prohibit Postgres and MySQL',
    'Ax Postgres/MySQL']) {
    const constraints = extractConstraints(head + ban);
    assert.ok(!constraints.some((c) => /Must use Postgres/.test(c)), ban);
    assert.ok(!constraints.some((c) => /Must use MySQL/.test(c)),
      `${ban} drops MySQL too: ${JSON.stringify(constraints)}`);
    assert.ok(constraints.some((c) => /Must use Redis for cache/.test(c)),
      `${ban} keeps Redis: ${JSON.stringify(constraints)}`);
  }
});

test('488 duplicate: guest relayName/forwarder/tunnel/bridge/middleman/intermediary/distributor/namespace/prefix/base/protocol/scheme/endpointName/datacenter/colo/edge/cdn, status, prefill/e2e/endToEnd latency', () => {
  for (const field of ['relayName', 'forwarder', 'tunnel', 'bridge',
    'middleman', 'intermediary', 'distributor', 'namespace',
    'prefix', 'base', 'protocol', 'scheme', 'endpointName',
    'datacenter', 'colo', 'edge', 'cdn', 'automatic',
    'processor', 'replica', 'shard', 'downstream', 'hostname']) {
    const row = { id: 'x', provider: 'gateway', auth: 'none', free: true,
      label: 'x uncensored', [field]: 'venice-guest' };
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
        label: 'x uncensored', [field]: 'Venice-Guest' },
    ]);
    assert.equal(merged.length, 1, field);
    assert.equal(isGuestModel(merged[0]), true, `${field} guest sibling wins`);
    assert.equal(merged[0].supportsTools, false, field);
  }
  for (const status of ['overloaded', 'capacity full', 'at capacity',
    'full', 'maint', 'maintenance', 'draining', 'cordoned',
    'tainted', 'evicted', 'preempted']) {
    const m = mergeDuplicateModelRows([
      { id: 'd', provider: 'horde', auth: 'horde', status: 'live' },
      { id: 'd', provider: 'horde', auth: 'horde', status },
    ]);
    assert.equal(m[0].status, status, `${status} beats live`);
  }
  for (const field of ['prefillMs', 'prefill', 'e2eMs', 'e2e',
    'endToEndMs', 'endToEnd', 'endToEndLatencyMs']) {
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
  for (const field of ['overloaded', 'atCapacity', 'capacityFull',
    'maint', 'draining', 'cordoned', 'tainted', 'evicted',
    'preempted', 'isOverloaded', 'isDraining', 'isEvicted']) {
    const m = mergeDuplicateModelRows([
      { id: 'd', provider: 'horde', auth: 'horde', [field]: false },
      { id: 'd', provider: 'horde', auth: 'horde', [field]: true },
    ]);
    assert.equal(m[0][field], true, `${field} OR-merges safest`);
  }
});

test('488 backend: present-null forwarder/tunnel/bridge/namespace/processor/replica/shard/downstream/base/hostname unknown, unknown words canonical, Inferway namespace/processor one depth', () => {
  for (const field of ['forwarder', 'tunnel', 'bridge', 'namespace',
    'processor', 'replica', 'shard', 'downstream', 'base',
    'hostname', 'relayName', 'middleman', 'intermediary',
    'distributor', 'prefix', 'protocol', 'scheme', 'endpointName',
    'datacenter', 'colo', 'edge', 'cdn']) {
    assert.equal(backendKeyOf({ provider: 'gateway', id: 'a', [field]: null }),
      null, `present-null ${field} never mints depth`);
    assert.equal(distinctBackendCount([
      { provider: 'gateway', id: 'a', [field]: null },
      { provider: 'gateway', id: 'a' },
    ]), 1, field);
  }
  for (const word of ['primary', 'main', 'core', 'base', 'native',
    'internal', 'smart', 'round-robin', 'load-balanced', 'example',
    'sample', 'demo', 'custom', 'partner', 'vendor',
    'primary-backend', 'smart-pool']) {
    assert.equal(backendKeyOf({ provider: 'gateway', id: 'a', backend: word }),
      null, `${word} backend is unknown canonical`);
    assert.equal(normalizeModelIdentity(
      { provider: 'gateway', id: 'a', backend: word }).backend, null, word);
  }
  for (const [field, value] of [
    ['namespace', 'inferway'], ['processor', 'inferway'],
    ['namespace', 'infer-way'], ['processor', 'infer-way'],
    ['forwarder', 'inferway'], ['tunnel', 'inferway'],
    ['bridge', 'inferway'], ['datacenter', 'inferway'],
    ['meta', { namespace: 'inferway' }],
  ]) {
    assert.equal(distinctBackendCount([
      { provider: 'gateway', id: 'a', [field]: value },
      { provider: 'inferway', id: 'b' }]), 1,
    `Inferway ${field} marker is the one backend`);
  }
  assert.equal(backendKeyOf({ provider: 'venice-guest', id: 'venice-guest' }), null);
  assert.ok(backendKeyOf({ provider: 'horde', id: 'any' }),
    'horde/any stays a real route');
});

test('488 live: Stheno v3.2 stays demoted depth only, sibling keeps seat', () => {
  assert.ok(HORDE_DEMOTED_ORDER.has('koboldcpp/L3-8B-Stheno-v3.2'));
  assert.ok(!HORDE_DEMOTED_ORDER.has('koboldcpp/L3-8B-Stheno-v3.2-Q4_K_M'));
});
