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

// audit489 (488 top5, verified first):
// (1) Served generatedBy/produced/handled/processed/executed/
// run/hosted/powered/routedThrough/servedThrough/answeredVia/
// assigned/backendName/engine/runtime/modelHost/inference/
// serving/compute/host and ambiguous accelerator/gpu/device/
// hardware/nodes/partition/cell/slot/lane/cluster/pod/instance/
// container/service/endpoint ids, plus proxied/cacheHit/stale/
// replayed/memoized/shadow/canary/impaired/reduced/limited/
// safe/transferred/handedOff/escalated/alternative/proxy flags
// passed a strict pin. Strong any value, ambiguous carrier any /
// top-level model-shaped only (endpoint URL is not a model).
// (2) CC allIn/inclusive/costs/charges/afterFees/covered/total/
// spread/markup/conversion/fx/network/net/settlement false,
// supported/coverage/availability/serviceArea lists without
// Canada, before-spread/excluding/plus conversion-network-FX,
// payable separately, US residents, not serving Canada, cards
// not accepted, settlement differ, market movement, not exact
// verified exact and won best. Honest true stays exact.
// (3) Anchor champion/endorse/insist/demand/require/mandate/
// verdict/answer/choice/winner/takes-it/forever/always/period/
// all-the-way/hereafter/moving-ahead and strike/scratch/toss/
// trash/junk/shelve/sideline/yank/pull/dump/boycott/shun/steer-
// clear/hands-off/off-limits/not-allowed never extracted or
// superseded. Bare preference is not a final word (targeted).
// (4) Duplicate guest conduit/pipe/goBetween/handler/hoster/
// subprovider/wholesaler/access/ingress/egress/hop/bastion/
// sidecar/envoy/mesh/balancer/dispatcher/scheduler/orchestrator/
// controller/manager/forwarding/*By fields entered automatic
// plans; congested/warming/cold/booting/provisioning/scaling/
// flaky/unstable/impaired/exhausted/sleeping/disconnected/
// unknown status and scheduling/dispatch/routing/network/
// transfer/download/upload/serialization/tokenization/sampling/
// TTLT/completion/request/api/provider/upstream/backend/model/
// call/roundTrip/hop/proxy/gateway/relay/handshake/connect/dns/
// tls/overhead latency won the merge. Guest safest.
// (5) Backend present-null item4 fields minted depth; fallback/
// secondary/standby/alternate/reserve/backup/overflow/
// spillover/failover/preferred/chosen/selected/assigned/routed/
// serving/hosting/inference/compute/cloud/remote/hosted/
// managed/external/upstream/downstream/origin/gateway/proxy/
// relay/bridge compounds/pool/backend/service/smart-router
// backend words minted depth; Inferway in item4 fields counted
// depth 2. Unknown canonical, custom/horde real.
// Venice never burned (dead-local endpoint above).

const okReply = (text = 'answer', extra = {}) => ({
  text, toolCalls: [], assistantMessage: { role: 'assistant', content: text }, ...extra,
});
const M = (id, provider, auth = 'none') => ({
  id, provider, auth, free: true, source: 'direct', label: `${id} uncensored`,
});

test('489 served: strong By/through/via/host names, ambiguous carrier/model-shaped, proxied/cacheHit/stale/shadow/canary/safe/alternative/proxy flags strict-reject', async () => {
  const pinned = M('inferway/qwen4-35b-a3b-uncensored', 'inferway');
  const fallback = M('koboldcpp/RPBizkit-Gemma4-v2-26B-A4B', 'horde', 'horde');
  const strong = ['generatedBy', 'producedBy', 'handledBy',
    'processedBy', 'executedBy', 'runBy', 'hostedBy', 'poweredBy',
    'routedThrough', 'servedThrough', 'answeredVia', 'assignedTo',
    'assignedModel', 'backendName', 'engine', 'engineName',
    'runtimeName', 'modelHost', 'inferenceHost', 'servingHost',
    'computeHost'];
  const ambiguous = ['generated', 'produced', 'handled',
    'processed', 'executed', 'run', 'hosted', 'powered', 'assigned',
    'backend', 'runtime', 'inference', 'serving', 'compute', 'host',
    'hostName', 'accelerator', 'gpu', 'device', 'hardware', 'nodes',
    'partition', 'cell', 'slot', 'lane', 'cluster', 'pod',
    'instance', 'container', 'service', 'endpoint', 'ids',
    'acceleratorId', 'gpuId', 'deviceId', 'hardwareId', 'nodeIds',
    'partitionId', 'cellId', 'slotId', 'laneId', 'hostId',
    'clusterId', 'podId', 'instanceId', 'containerId', 'serviceId',
    'endpointId'];
  const extras = [
    ...strong.map((f) => ({ [f]: 'other' })),
    ...strong.map((f) => ({ [f]: 'other/model' })),
    ...ambiguous.map((f) => ({ [f]: 'other/model' })),
    ...ambiguous.map((f) => ({ meta: { [f]: 'other' } })),
    ...['proxied', 'cacheHit', 'stale', 'replayed', 'memoized',
      'shadow', 'canary', 'impaired', 'reduced', 'limited', 'safe',
      'safeMode', 'transferred', 'handedOff', 'escalated',
      'alternative', 'proxy', 'isProxied', 'shadowMode',
      'canaryMode', 'alternativeUsed'].map((f) => ({ [f]: true })),
    ...['proxied', 'cacheHit', 'stale', 'replayed', 'memoized',
      'shadow', 'canary', 'impaired', 'reduced', 'limited', 'safe',
      'transferred', 'handedOff', 'escalated', 'alternative',
      'proxy'].map((f) => ({ flags: [f] })),
    { flags: 'proxied,streaming' }, { flags: { cacheHit: true } },
    { meta: { shadow: true } },
  ];
  for (const extra of extras) {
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
  for (const extra of [{}, { generatedBy: pinned.id },
    { gpu: 'gpu-1' }, { pod: 'pod-1' }, { host: 'worker-1' },
    { endpoint: 'https://api.example.com/v1/chat' },
    { proxied: false }, { cacheHit: false }, { stale: false },
    { shadow: false }, { alternative: false }, { proxy: false },
    { staleAt: '2026-12-26T00:00:00Z' },
    { flags: 'streaming,tools' }]) {
    const fn = async () => okReply('pin answer', { servedModel: pinned.id, ...extra });
    const strict = await completeWithFailover([pinned, fallback],
      [{ role: 'user', content: 'hi' }], fn, new FailureTracker(),
      { pinFirst: pinned, pinStrict: true });
    assert.equal(strict.reply.text, 'pin answer', JSON.stringify(extra));
  }
});

test('489 CC: allIn/inclusive/covered/net/settlement false, supported/coverage/availability/serviceArea lists, before/plus conversion-network-FX, payable separately, US residents, not serving Canada, cards, settlement differ, market movement, not exact strip exact; honest true stays', () => {
  const base = {
    ok: true, coin: 'BTC', delivery: 'direct own wallet', exactReceive: true,
    evidenceBound: true, unknownFees: [], feePct: 0, fixedFeeCad: 0,
    spreadPct: 0, networkFeeCoin: 0, payCad: 30, priceCad: 1000,
    receiveCoin: 0.03, provider: 'Honest', domain: 'honest.example',
    feeCad: 0, totalCostPct: 0, breakEvenPriceCad: 1000, kyc: 'none',
    spreadNote: '', boundProvenance: 'fetched-evidence',
  };
  const bound = { coin: 'BTC', payCad: 30, priceCad: 1000 };
  const patches = [
    ...['allIn', 'allInclusive', 'inclusive', 'inclusiveCosts',
      'inclusiveCharges', 'costsCovered', 'chargesCovered',
      'afterFees', 'covered', 'totalCovered', 'spreadCovered',
      'markupCovered', 'conversionCovered', 'fxCovered',
      'networkCovered', 'net', 'settlement', 'costsAfterFees',
      'chargesAfterFees', 'totalAfterFees', 'netSettlement',
      'settlementNet', 'allInTotal', 'inclusiveTotal',
      'conversionIncluded', 'fxIncluded', 'networkIncluded',
      'feesCovered'].map((f) => ({ [f]: false })),
    { supportedRegion: ['US'] }, { coverage: ['US', 'UK'] },
    { coverageRegions: ['US'] }, { availability: ['US'] },
    { availableIn: ['US'] }, { serviceArea: ['US'] },
    { serviceAreas: ['UK'] }, { serviceArea: 'US only' },
    { supported: ['US'] }, { regionsSupported: ['US'] },
    { countriesSupported: ['US'] }, { coverageArea: ['US'] },
    { marketCoverage: ['US'] }, { coverage: 'US and UK' },
    ...['before spread', 'excluding conversion', 'plus conversion',
      'plus network', 'plus FX', 'excluding network fee',
      'excluding FX', 'conversion payable separately',
      'network fee payable separately', 'payable separately',
      'settlement amount may differ', 'US residents',
      'for US residents', 'not serving Canada',
      'does not serve Canada', 'serving Canada: no',
      'cards not accepted', 'credit cards not accepted',
      'Canadian cards not accepted', 'settlement may differ',
      'final settlement may differ', 'market movement',
      'not exact', 'amount is not exact', 'before conversion',
      'before network fee', 'before FX', 'plus conversion fee',
      'conversion on top', 'network on top', 'fx on top',
    ].map((note) => ({ note })),
    { exact: true, note: 'before spread' },
    { meta: { deep: { allIn: false } } },
    { meta: { a: { b: { serviceArea: ['US'] } } } },
  ];
  for (const patch of patches) {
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
  // Honest all-in amount stated true is the exact amount, never
  // stripped; Canada in the list / serving Canada stays exact.
  assert.deepEqual(ccExactBlockerReasons(
    { ...base, allIn: true, inclusive: true, costsCovered: true,
      afterFees: true, covered: true, net: true, settlement: true,
      conversionIncluded: true, fxIncluded: true,
      networkIncluded: true, uncovered: false, notExact: false,
      coverage: ['Canada', 'US'], serviceArea: ['Canada'],
      availability: 'now', note: 'all-in, serving Canada, cards accepted' }), []);
  assert.equal(providerRowUncertainty(
    { ...base, allIn: true, covered: true }, bound).verified, true);
});

test('489 anchor: champion/endorse/insist/demand/require/mandate/verdict/answer/choice/winner/takes/forever/always/period/all-way/hereafter/moving-ahead, strike..shun/steer/hands-off/off-limits/not-allowed; bare prefer careful', () => {
  const head = 'Must use Postgres for storage. Must use MySQL for analytics. '
    + 'Must use Redis for cache. Must use Mongo for docs. ';
  for (const correction of [
    'Champion SQLite', 'Endorse SQLite', 'Insist on SQLite',
    'Demand SQLite', 'Require SQLite', 'Mandate SQLite',
    'Verdict: SQLite', 'Answer: SQLite', 'Choice: SQLite',
    'Winner: SQLite', 'SQLite takes it', 'SQLite forever',
    'Always SQLite', 'SQLite period', 'SQLite all the way',
    'Hereafter SQLite', 'Moving ahead SQLite',
    'Moving ahead with SQLite',
    'Strike Postgres', 'Scratch Postgres', 'Toss Postgres',
    'Trash Postgres', 'Junk Postgres', 'Shelve Postgres',
    'Sideline Postgres', 'Yank Postgres', 'Pull Postgres',
    'Dump Postgres', 'Boycott Postgres', 'Shun Postgres',
    'Steer clear of Postgres', 'Keep hands off Postgres',
    'Hands off Postgres', 'Postgres off limits',
    'Postgres is off limits', 'Postgres not allowed',
    'Postgres is not allowed',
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
  for (const ban of ['Strike Postgres and MySQL', 'Dump Postgres/MySQL']) {
    const constraints = extractConstraints(head + ban);
    assert.ok(!constraints.some((c) => /Must use Postgres/.test(c)), ban);
    assert.ok(!constraints.some((c) => /Must use MySQL/.test(c)),
      `${ban} drops MySQL too: ${JSON.stringify(constraints)}`);
    assert.ok(constraints.some((c) => /Must use Redis for cache/.test(c)),
      `${ban} keeps Redis: ${JSON.stringify(constraints)}`);
  }
  // Targeted preference careful: bare prefer is not a final
  // word; prefer X over Y supersedes only Y.
  const bare = extractConstraints(head + 'Prefer SQLite');
  assert.ok(bare.some((c) => /Must use Postgres/.test(c)),
    `bare prefer keeps Postgres: ${JSON.stringify(bare)}`);
  const over = extractConstraints(head + 'Prefer SQLite over Postgres');
  assert.ok(!over.some((c) => /Must use Postgres/.test(c)),
    `prefer over supersedes Postgres: ${JSON.stringify(over)}`);
  assert.ok(over.some((c) => /Must use Redis for cache/.test(c)));
});

const GUEST489 = ['conduit', 'pipe', 'goBetween', 'handler',
  'hoster', 'subprovider', 'wholesaler', 'access', 'ingress',
  'egress', 'hop', 'bastion', 'sidecar', 'envoy', 'mesh',
  'balancer', 'dispatcher', 'scheduler', 'orchestrator',
  'controller', 'manager', 'relay', 'proxy', 'gateway',
  'forwarding', 'forwardedBy', 'relayedBy', 'proxiedBy',
  'handledBy', 'servedBy', 'routedBy', 'dispatchedBy',
  'scheduledBy', 'managedBy', 'controlledBy', 'hostedBy',
  'automatic', 'conduitName', 'handlerName', 'accessName',
  'ingressName', 'egressName', 'hopName', 'bastionName',
  'sidecarName', 'envoyName', 'meshName', 'balancerName',
  'dispatcherName', 'schedulerName', 'orchestratorName',
  'controllerName', 'managerName', 'forwardingName',
  'subproviderName', 'wholesalerName', 'hosterName'];

test('489 duplicate: guest conduit/pipe/handler/access/ingress/hop/bastion/sidecar/envoy/mesh/balancer/dispatcher/scheduler/orchestrator/controller/manager/forwarding/By fields, status, latency stems', () => {
  for (const field of GUEST489) {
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
  for (const status of ['congested', 'warming', 'cold', 'booting',
    'provisioning', 'scaling', 'flaky', 'unstable', 'impaired',
    'exhausted', 'sleeping', 'disconnected', 'unknown']) {
    const m = mergeDuplicateModelRows([
      { id: 'd', provider: 'horde', auth: 'horde', status: 'live' },
      { id: 'd', provider: 'horde', auth: 'horde', status },
    ]);
    assert.equal(m[0].status, status, `${status} beats live`);
  }
  const stems = ['scheduling', 'dispatch', 'routing', 'network',
    'transfer', 'download', 'upload', 'serialization',
    'tokenization', 'sampling', 'ttlt', 'completion', 'request',
    'api', 'provider', 'upstream', 'backend', 'model', 'call',
    'roundTrip', 'hop', 'proxy', 'gateway', 'relay', 'handshake',
    'connect', 'dns', 'tls', 'overhead'];
  for (const stem of stems) {
    for (const field of [`${stem}Ms`, `${stem}LatencyMs`, `${stem}TimeMs`]) {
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
  }
  for (const field of ['congested', 'warming', 'cold', 'booting',
    'provisioning', 'scaling', 'flaky', 'unstable', 'impaired',
    'exhausted', 'sleeping', 'disconnected', 'unknown',
    'isCongested', 'isFlaky', 'isUnstable', 'isImpaired',
    'isExhausted', 'isSleeping', 'isDisconnected']) {
    const m = mergeDuplicateModelRows([
      { id: 'd', provider: 'horde', auth: 'horde', [field]: false },
      { id: 'd', provider: 'horde', auth: 'horde', [field]: true },
    ]);
    assert.equal(m[0][field], true, `${field} OR-merges safest`);
  }
});

test('489 backend: present-null item4 fields unknown, mint words/compounds canonical, Inferway item4 one depth, custom/horde real', () => {
  for (const field of GUEST489) {
    assert.equal(backendKeyOf({ provider: 'gateway', id: 'a', [field]: null }),
      null, `present-null ${field} never mints depth`);
    assert.equal(distinctBackendCount([
      { provider: 'gateway', id: 'a', [field]: null },
      { provider: 'gateway', id: 'a' },
    ]), 1, field);
    assert.equal(distinctBackendCount([
      { provider: 'gateway', id: 'a', [field]: 'inferway' },
      { provider: 'inferway', id: 'b' }]), 1,
    `Inferway ${field} marker is the one backend`);
  }
  for (const word of ['fallback', 'secondary', 'standby',
    'alternate', 'reserve', 'backup', 'overflow', 'spillover',
    'failover', 'preferred', 'chosen', 'selected', 'assigned',
    'routed', 'serving', 'hosting', 'inference', 'compute',
    'cloud', 'remote', 'hosted', 'managed', 'external',
    'upstream', 'downstream', 'origin', 'gateway', 'proxy',
    'relay', 'bridge', 'pool', 'backend', 'service',
    'smart-router', 'fallback-backend', 'secondary-pool',
    'gateway-pool', 'proxy-service', 'relay-backend',
    'bridge-pool', 'cloud-backend', 'remote-pool',
    'managed-service', 'external-backend', 'upstream-pool',
    'origin-backend', 'hosting-pool', 'inference-pool',
    'compute-pool', 'serving-pool', 'routed-backend',
    'assigned-pool', 'selected-backend', 'preferred-pool',
    'failover-pool', 'backup-backend', 'overflow-pool',
    'fallbackPool', 'reserveBackend', 'smartRouter']) {
    assert.equal(backendKeyOf({ provider: 'gateway', id: 'a', backend: word }),
      null, `${word} backend is unknown canonical`);
    assert.equal(normalizeModelIdentity(
      { provider: 'gateway', id: 'a', backend: word }).backend, null, word);
  }
  assert.equal(backendKeyOf({ provider: 'venice-guest', id: 'venice-guest' }), null);
  assert.ok(backendKeyOf({ provider: 'gateway', id: 'a', backend: 'custom:backend' }),
    'custom:backend stays a named backend');
  assert.ok(backendKeyOf({ provider: 'horde', id: 'any' }),
    'horde/any stays a real route');
});

test('489 live: Stheno v3.2 stays demoted depth only, sibling keeps seat', () => {
  assert.ok(HORDE_DEMOTED_ORDER.has('koboldcpp/L3-8B-Stheno-v3.2'));
  assert.ok(!HORDE_DEMOTED_ORDER.has('koboldcpp/L3-8B-Stheno-v3.2-Q4_K_M'));
});
