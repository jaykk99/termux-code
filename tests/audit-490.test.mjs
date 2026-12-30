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

// audit490 (489 top5, verified first):
// (1) Served completed/fulfilled/delivered/returned/replied/
// written/created/authored/supplied/provided/dispatched/
// scheduled/managed/controlled/orchestrated/forwarded/relayed
// By, servedFrom/routedVia/answeredThrough, ambiguous delegate/
// replacement/broker/aggregator/hub/switch/router, and delegated/
// cachedResponse/precomputed/synthetic/simulated flags passed a
// strict pin. Strong any value, ambiguous carrier any /
// top-level model-shaped only.
// (2) CC allCosts/allCharges/totalCosts/costsDeducted/afterAll/
// post/netReceive/settled/exactAmount/quote/rate/firm/binding/
// grossToNet false, operating/sales region/locale and singular
// market/jurisdiction/territory/country/region/locale without
// Canada, miner/withdrawal/processing/service/convenience/gas
// fees-charges-may, no/declined cards, debit/bank-wire, amount
// less/varies, availability/liquidity, expires, not firm,
// reference, mid-market, outside Canada, non-Canadian verified
// exact and won best. Honest true stays exact.
// (3) Anchor X-it-is/lock/decide/from-here/is-the-one/is-it/
// that-done and say-no-to/decommission/done-with/no-more never
// extracted or superseded. Bare prefer is not a final word.
// (4) Duplicate guest delegate/representative/hub/lane/path/
// switch/loadBalancer/reverseProxy/frontend (+names) and
// brokered/aggregated/operated/channeled/routed/served/
// completed/fulfilled/supplied/provided By fields entered
// automatic plans; retrying/backoff/capacity/critical/alerting
// status and coldStart/warmup/startup/boot/spinup/tool/stream/
// chunk/encode/embedding/retrieval/search/function/provisioning/
// scaling/throttle/backoff/retry/switch/broker/aggregator/hub/
// node/worker/executor/operator/channel/lane/route/path latency
// won the merge. Guest safest.
// (5) Backend present-null item4 fields minted depth; broker/
// aggregator/hub/switch/router/node/worker/cluster/fleet/
// ensemble/collective/federation/syndicate/consortium/
// marketplace/exchange compounds/pool/backend words minted
// depth; Inferway in item4 fields counted depth 2. Unknown
// canonical, custom/horde/gateway-provider real.
// Venice never burned (dead-local endpoint above).

const okReply = (text = 'answer', extra = {}) => ({
  text, toolCalls: [], assistantMessage: { role: 'assistant', content: text }, ...extra,
});
const M = (id, provider, auth = 'none') => ({
  id, provider, auth, free: true, source: 'direct', label: `${id} uncensored`,
});

test('490 served: completed..relayed By, servedFrom/routedVia/answeredThrough, delegate/broker/hub/switch/router ambiguous, delegated/cachedResponse/precomputed/synthetic/simulated flags strict-reject', async () => {
  const pinned = M('inferway/qwen4-35b-a3b-uncensored', 'inferway');
  const fallback = M('koboldcpp/RPBizkit-Gemma4-v2-26B-A4B', 'horde', 'horde');
  const strong = ['completedBy', 'fulfilledBy', 'deliveredBy',
    'returnedBy', 'repliedBy', 'writtenBy', 'createdBy',
    'authoredBy', 'suppliedBy', 'providedBy', 'dispatchedBy',
    'scheduledBy', 'managedBy', 'controlledBy', 'orchestratedBy',
    'forwardedBy', 'relayedBy', 'servedFrom', 'routedVia',
    'answeredThrough', 'completedModel', 'deliveredModel'];
  const ambiguous = ['delegate', 'replacement', 'broker',
    'aggregator', 'hub', 'switch', 'router', 'delegateId',
    'replacementId', 'brokerId', 'aggregatorId', 'hubId',
    'switchId', 'routerId', 'delegateName', 'brokerName',
    'aggregatorName', 'hubName', 'switchName', 'routerName'];
  const extras = [
    ...strong.map((f) => ({ [f]: 'other' })),
    ...strong.map((f) => ({ [f]: 'other/model' })),
    ...ambiguous.map((f) => ({ [f]: 'other/model' })),
    ...ambiguous.map((f) => ({ meta: { [f]: 'other' } })),
    ...['delegated', 'cachedResponse', 'precomputed', 'synthetic',
      'simulated', 'isDelegated', 'isSynthetic', 'isSimulated',
      'usedCachedResponse', 'precomputedResponse'].map((f) => ({ [f]: true })),
    ...['delegated', 'cachedResponse', 'precomputed', 'synthetic',
      'simulated'].map((f) => ({ flags: [f] })),
    { flags: 'simulated,streaming' }, { flags: { delegated: true } },
    { meta: { synthetic: true } },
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
  for (const extra of [{}, { completedBy: pinned.id },
    { broker: 'broker-1' }, { hub: 'hub-1' }, { router: 'router-1' },
    { delegated: false }, { cachedResponse: false },
    { precomputed: false }, { synthetic: false },
    { simulated: false }, { flags: 'streaming,tools' }]) {
    const fn = async () => okReply('pin answer', { servedModel: pinned.id, ...extra });
    const strict = await completeWithFailover([pinned, fallback],
      [{ role: 'user', content: 'hi' }], fn, new FailureTracker(),
      { pinFirst: pinned, pinStrict: true });
    assert.equal(strict.reply.text, 'pin answer', JSON.stringify(extra));
  }
});

test('490 CC: allCosts/total/costsDeducted/afterAll/post/netReceive/settled/exact/firm/binding/grossToNet false, operating/sales/singular places, miner..gas may, cards/debit/wire, less/varies/liquidity/expires/not-firm/reference/mid-market/outside/non-Canadian strip exact; honest true stays', () => {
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
    ...['allCosts', 'allCharges', 'totalCosts', 'totalCharges',
      'costsDeducted', 'chargesDeducted', 'afterAll', 'afterAllCosts',
      'afterAllCharges', 'postCosts', 'postCharges', 'postFee',
      'postFees', 'netReceive', 'netReceived', 'settledAmount',
      'settledReceive', 'exactAmount', 'exactQuote', 'exactRate',
      'firmQuote', 'firmRate', 'firmPrice', 'bindingQuote',
      'bindingRate', 'bindingPrice', 'grossToNet', 'allCostsIncluded',
      'allChargesIncluded', 'totalDeducted', 'costsIncluded',
      'chargesIncluded'].map((f) => ({ [f]: false })),
    { operatingRegion: ['US'] }, { operatingRegions: ['UK'] },
    { salesRegion: ['US'] }, { salesRegions: ['EU'] },
    { locales: ['en-US'] }, { operatingLocales: ['US'] },
    { salesLocales: ['UK'] }, { locale: 'en-US' },
    { market: 'US' }, { market: ['UK'] }, { jurisdiction: 'US' },
    { territory: 'UK' }, { country: 'UK' }, { region: 'EU' },
    { operatingMarket: ['US'] }, { salesMarket: 'US' },
    { operatingJurisdiction: ['US'] }, { salesTerritory: ['UK'] },
    { country: 'United Kingdom' }, { region: 'United States' },
    ...['miner fee may apply', 'miner fees may apply',
      'withdrawal fee may apply', 'withdrawal charges extra',
      'processing fee may apply', 'processing charges not included',
      'service fee may apply', 'service charges extra',
      'convenience fee may apply', 'convenience charges on top',
      'gas fee may apply', 'gas charges payable separately',
      'miner fee not included', 'withdrawal fee separately',
      'no credit cards', 'credit cards declined',
      'cards declined', 'debit only', 'debit cards only',
      'bank wire only', 'wire transfer only',
      'amount may be less', 'receive less than shown',
      'less than the quoted amount', 'amount varies',
      'receive amount varies', 'availability may vary',
      'subject to availability', 'subject to liquidity',
      'liquidity may affect the amount', 'quote expires',
      'rate expires soon', 'expires at checkout',
      'not firm', 'quote is not firm', 'rate not firm',
      'reference rate', 'reference price only',
      'mid-market rate', 'mid market rate',
      'outside Canada only', 'for customers outside Canada',
      'non-Canadian customers only', 'non Canadian residents only',
    ].map((note) => ({ note })),
    { exact: true, note: 'miner fee may apply' },
    { meta: { deep: { allCosts: false } } },
    { meta: { a: { b: { operatingRegion: ['US'] } } } },
  ];
  for (const patch of patches) {
    const row = { ...base, provider: 'Blocked', ...patch };
    assert.ok(ccExactBlockerReasons(row).length, JSON.stringify(patch));
    assert.equal(providerRowUncertainty(row, bound).verified, false,
      `never verified: ${JSON.stringify(patch)}`);
    const ranking = formatProviderRanking([row,
      { ...base, receiveCoin: 0.029, feePct: 3.3333333333 }],
    { ...bound, source: 'test', fetchedAt: 'now' });
    assert.ok(!/Blocked \([^)]*\): receive \S+ BTC \(exact/.test(ranking), 'ranking never prints it exact');
    assert.ok(!/best Blocked/.test(ranking), 'never comparison best');
    assert.equal(pickRoute([row], bound).exactReceive, false,
      'pickRoute strips exact');
  }
  assert.equal(providerRowUncertainty(base, bound).verified, true);
  assert.equal(pickRoute([base], bound).exactReceive, true);
  assert.deepEqual(ccExactBlockerReasons(
    { ...base, allCosts: true, totalCosts: true,
      costsDeducted: true, netReceive: true, settledAmount: true,
      exactAmount: true, firmQuote: true, bindingQuote: true,
      grossToNet: true, operatingRegion: ['Canada', 'US'],
      salesRegion: ['Canada'], locales: ['en-CA', 'en-US'],
      locale: 'en-CA', market: 'Canada', jurisdiction: 'Canada',
      territory: 'Canada', country: 'Canada', region: 'Canada',
      note: 'all-in, serving Canada, cards accepted, miner fee included' }), []);
  assert.equal(providerRowUncertainty(
    { ...base, allCosts: true, firmQuote: true }, bound).verified, true);
});

test('490 anchor: it-is/lock/decide/from-here/is-the-one/is-it/that-done, say-no/decommission/done-with/no-more; bare prefer careful', () => {
  const head = 'Must use Postgres for storage. Must use MySQL for analytics. '
    + 'Must use Redis for cache. Must use Mongo for docs. ';
  for (const correction of [
    'SQLite it is', 'Lock in SQLite', 'Lock SQLite in',
    'Decide: SQLite', 'Decided SQLite', 'Decision made: SQLite',
    'From here SQLite', 'From here use SQLite',
    'From here on SQLite', 'SQLite is the one', 'SQLite is it',
    'That is done: SQLite', 'Done that: SQLite',
    'Say no to Postgres', 'Never say yes to Postgres',
    'Decommission Postgres', 'Postgres is decommissioned',
    'Done with Postgres', 'No more Postgres',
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
  for (const ban of ['Decommission Postgres and MySQL',
    'Done with Postgres/MySQL', 'Say no to Postgres and MySQL']) {
    const constraints = extractConstraints(head + ban);
    assert.ok(!constraints.some((c) => /Must use Postgres/.test(c)), ban);
    assert.ok(!constraints.some((c) => /Must use MySQL/.test(c)),
      `${ban} drops MySQL too: ${JSON.stringify(constraints)}`);
    assert.ok(constraints.some((c) => /Must use Redis for cache/.test(c)),
      `${ban} keeps Redis: ${JSON.stringify(constraints)}`);
  }
  const bare = extractConstraints(head + 'Prefer SQLite');
  assert.ok(bare.some((c) => /Must use Postgres/.test(c)),
    `bare prefer keeps Postgres: ${JSON.stringify(bare)}`);
  const over = extractConstraints(head + 'Prefer SQLite over Postgres');
  assert.ok(!over.some((c) => /Must use Postgres/.test(c)),
    `prefer over supersedes Postgres: ${JSON.stringify(over)}`);
  assert.ok(over.some((c) => /Must use Redis for cache/.test(c)));
});

const GUEST490 = ['delegate', 'representative', 'hub', 'lane',
  'path', 'switch', 'loadBalancer', 'reverseProxy', 'frontend',
  'delegateName', 'representativeName', 'hubName', 'laneName',
  'pathName', 'switchName', 'loadBalancerName', 'reverseProxyName',
  'frontendName', 'brokeredBy', 'aggregatedBy', 'operatedBy',
  'channeledBy', 'channelledBy', 'routedBy', 'servedBy',
  'completedBy', 'fulfilledBy', 'suppliedBy', 'providedBy',
  'deliveredBy', 'returnedBy', 'repliedBy', 'writtenBy',
  'createdBy', 'authoredBy', 'orchestratedBy', 'automatic'];

test('490 duplicate: guest delegate/representative/hub/lane/path/switch/loadBalancer/reverseProxy/frontend/By fields, status, latency stems', () => {
  for (const field of GUEST490) {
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
  for (const status of ['retrying', 'backoff', 'capacity',
    'critical', 'alerting', 'at capacity', 'capacity critical']) {
    const m = mergeDuplicateModelRows([
      { id: 'd', provider: 'horde', auth: 'horde', status: 'live' },
      { id: 'd', provider: 'horde', auth: 'horde', status },
    ]);
    assert.equal(m[0].status, status, `${status} beats live`);
  }
  const stems = ['coldStart', 'warmup', 'startup', 'boot',
    'spinup', 'tool', 'stream', 'chunk', 'encode', 'embedding',
    'retrieval', 'search', 'function', 'provisioning', 'scaling',
    'throttle', 'backoff', 'retry', 'switch', 'broker',
    'aggregator', 'hub', 'node', 'worker', 'executor', 'operator',
    'channel', 'lane', 'route', 'path'];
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
  for (const field of ['retrying', 'backoff', 'critical',
    'alerting', 'isRetrying', 'isBackoff', 'isCritical',
    'isAlerting']) {
    const m = mergeDuplicateModelRows([
      { id: 'd', provider: 'horde', auth: 'horde', [field]: false },
      { id: 'd', provider: 'horde', auth: 'horde', [field]: true },
    ]);
    assert.equal(m[0][field], true, `${field} OR-merges safest`);
  }
});

test('490 backend: present-null item4 fields unknown, mint words/compounds canonical, Inferway item4 one depth, custom/horde/gateway real', () => {
  for (const field of GUEST490) {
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
  for (const word of ['broker', 'aggregator', 'hub', 'switch',
    'router', 'node', 'worker', 'cluster', 'fleet', 'ensemble',
    'collective', 'federation', 'syndicate', 'consortium',
    'marketplace', 'exchange', 'broker-pool', 'aggregator-backend',
    'hub-pool', 'switch-router', 'router-pool', 'node-pool',
    'worker-cluster', 'cluster-pool', 'fleet-backend',
    'ensemble-pool', 'collective-backend', 'federation-pool',
    'syndicate-backend', 'consortium-pool', 'marketplace-backend',
    'exchange-pool', 'pool-broker', 'backend-hub',
    'brokerBackend', 'aggregatorPool', 'hubBackend',
    'switchPool', 'routerBackend', 'nodeBackend',
    'workerPool', 'clusterBackend', 'fleetPool']) {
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
  assert.ok(backendKeyOf({ provider: 'gateway', id: 'other' }),
    'gateway as a provider name stays a real route');
  assert.ok(backendKeyOf({ provider: 'broker', id: 'other' }),
    'broker as a provider name stays a real route');
});

test('490 live: Stheno v3.2 stays demoted depth only, sibling keeps seat', () => {
  assert.ok(HORDE_DEMOTED_ORDER.has('koboldcpp/L3-8B-Stheno-v3.2'));
  assert.ok(!HORDE_DEMOTED_ORDER.has('koboldcpp/L3-8B-Stheno-v3.2-Q4_K_M'));
});
