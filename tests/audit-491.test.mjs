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

// audit491 (490 top5, verified first):
// (1) Served inferred/computed/rendered/emitted/output/
// responded/drafted/composed/synthesized/sampled/decoded/spoken/
// narrated/formulated/crafted/penned/typed/printed/echoed/
// transmitted/broadcast/published/issued/released By, served/
// answered/completed/routed Under, inferred/computed Via,
// answered/completed/generated/inferred From, ambiguous
// intermediary/middleman/goBetween/envoy/emissary/conduit/channel/
// gateway/relay/forwarder/dispatcher/scheduler/manager/controller/
// orchestrator/supervisor/coordinator/facilitator/mediator/arbiter/
// proxyNode/upstream/downstream/origin/source/host/serving/
// inference/node, and canned/templated/prerecorded/fabricated/
// emulated/mocked/stubbed/placeholder/offline/batched/filtered/
// censored/redacted/sanitized/moderated flags passed a strict pin.
// Strong any value, ambiguous carrier any / top-level model-shaped
// only. Careful: quantized/distilled/truncated stay honest.
// (2) CC everyCost/grandTotal/bottomLine/netNet/takeHome/payout/
// credited/delivered/received/youReceive/youGet/fullyLoaded/true/
// real/effective/actual/confirmed/promised and payout/credit/
// delivery/settlement exact false, availability/valid/offered/
// sold/distributed places without Canada, credited-differ/network/
// conversion charges, ACH/SEPA/Interac only, rate refresh, final
// depends on chain, deduction/holdback/reserve withheld, reduced,
// partial fill, dust rounded, inventory/supplies verified exact
// and won best. Careful weaker domiciled/based/licensed/regulated/
// billing/residence/home/origin/incorporated/headquartered US and
// honest true/Canada stay exact.
// (3) Anchor final-answer/end-of-discussion/no-debate/settles-it/
// my-pick/case-closed/done-deal/sealed/full-stop/bet-on/all-in/
// no-turning-back/henceforth and banned/forbidden/never-again/
// goodbye/kick/boot/door/history/bury/cut never extracted or
// superseded. Bare prefer is not a final word (targeted only).
// (4) Duplicate guest emissary/supervisor/coordinator/facilitator/
// mediator/arbiter/proxy/host/serving/inference/node (+names),
// By/Under/Via/From fields, automaticGuest/guestRoute/Lane/
// Channel/Path/Relay/Gateway entered automatic plans; waiting/
// stalled/hung/unresponsive/flapping status and timing/limit/
// token/admission/render/emit latency won the merge; throttled/
// saturated/queued/stalled/queueFull/unresponsive booleans OR.
// Guest safest.
// (5) Backend present-null item4 fields minted depth; intermediary/
// middleman/goBetween/envoy/emissary/conduit/channel/forwarder/
// dispatcher/scheduler/manager/controller/orchestrator/supervisor/
// coordinator/facilitator/mediator/arbiter/source/hostNode/
// cooperative/alliance/coalition/guild/cartel/ring/mesh/grid/
// swarm/hive/colony/farm/clearinghouse/switchboard/bureau/agency/
// desk/board/registry/directory/catalog/index/repository/reserve/
// bank/vault/mart/bazaar compounds/pool/backend words minted
// depth; Inferway in inferredBy counted depth 1. Unknown
// canonical, custom:backend/horde-any real, gateway/emissary as a
// provider name stays a real route.
// Venice never burned (dead-local endpoint above).

const okReply = (text = 'answer', extra = {}) => ({
  text, toolCalls: [], assistantMessage: { role: 'assistant', content: text }, ...extra,
});
const M = (id, provider, auth = 'none') => ({
  id, provider, auth, free: true, source: 'direct', label: `${id} uncensored`,
});

test('491 served: inferred..released By, Under/Via/From, intermediary..node ambiguous, canned..moderated flags strict-reject; quantized/distilled/truncated careful', async () => {
  const pinned = M('inferway/qwen4-35b-a3b-uncensored', 'inferway');
  const fallback = M('koboldcpp/RPBizkit-Gemma4-v2-26B-A4B', 'horde', 'horde');
  const strong = ['inferredBy', 'computedBy', 'renderedBy',
    'emittedBy', 'outputBy', 'respondedBy', 'draftedBy',
    'composedBy', 'synthesizedBy', 'sampledBy', 'decodedBy',
    'spokenBy', 'narratedBy', 'formulatedBy', 'craftedBy',
    'pennedBy', 'typedBy', 'printedBy', 'echoedBy',
    'transmittedBy', 'broadcastBy', 'publishedBy', 'issuedBy',
    'releasedBy', 'servedUnder', 'answeredUnder', 'completedUnder',
    'routedUnder', 'inferredVia', 'computedVia', 'answeredFrom',
    'completedFrom', 'generatedFrom', 'inferredFrom'];
  const ambiguous = ['intermediary', 'middleman', 'goBetween',
    'envoy', 'emissary', 'conduit', 'channel', 'gateway', 'relay',
    'forwarder', 'dispatcher', 'scheduler', 'manager', 'controller',
    'orchestrator', 'supervisor', 'coordinator', 'facilitator',
    'mediator', 'arbiter', 'proxyNode', 'upstream', 'downstream',
    'origin', 'source', 'host', 'serving', 'inference', 'node',
    'intermediaryId', 'emissaryId', 'channelId', 'gatewayId',
    'supervisorId', 'arbiterId', 'proxyNodeId', 'sourceId', 'nodeId',
    'intermediaryName', 'emissaryName', 'channelName', 'gatewayName',
    'supervisorName', 'arbiterName', 'proxyNodeName', 'sourceName',
    'servingName', 'inferenceName'];
  const flags = ['canned', 'templated', 'prerecorded', 'fabricated',
    'emulated', 'mocked', 'stubbed', 'placeholder', 'offline',
    'batched', 'filtered', 'censored', 'redacted', 'sanitized',
    'moderated'];
  const extras = [
    ...strong.map((f) => ({ [f]: 'other' })),
    ...strong.map((f) => ({ [f]: 'other/model' })),
    ...ambiguous.map((f) => ({ [f]: 'other/model' })),
    ...ambiguous.map((f) => ({ meta: { [f]: 'other' } })),
    ...flags.map((f) => ({ [f]: true })),
    ...flags.map((f) => ({ [`is${f[0].toUpperCase()}${f.slice(1)}`]: true })),
    ...flags.map((f) => ({ flags: [f] })),
    { flags: 'censored,streaming' }, { flags: { canned: true } },
    { meta: { moderated: true } },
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
  for (const extra of [{}, { inferredBy: pinned.id },
    { intermediary: 'relay-1' }, { channel: 'channel-1' },
    { gateway: 'gateway-1' }, { host: 'host-1' },
    ...flags.map((f) => ({ [f]: false })),
    { quantized: true }, { distilled: true }, { truncated: true },
    { flags: 'streaming,tools,quantized' }]) {
    const fn = async () => okReply('pin answer', { servedModel: pinned.id, ...extra });
    const strict = await completeWithFailover([pinned, fallback],
      [{ role: 'user', content: 'hi' }], fn, new FailureTracker(),
      { pinFirst: pinned, pinStrict: true });
    assert.equal(strict.reply.text, 'pin answer', JSON.stringify(extra));
  }
});

test('491 CC: everyCost..promised/payout-exact false, availability/valid/offered/sold/distributed places, credited/network/conversion/ACH/SEPA/Interac/refresh/chain/withheld/reduced/partial/dust/inventory notes strip exact; weaker places + honest true stay', () => {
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
    ...['everyCost', 'everyCosts', 'grandTotal', 'bottomLine',
      'netNet', 'takeHome', 'takeHomeAmount', 'payout',
      'payoutAmount', 'credited', 'creditedAmount', 'delivered',
      'deliveredAmount', 'received', 'receivedAmount', 'youReceive',
      'youGet', 'fullyLoaded', 'fullyLoadedCost', 'trueAmount',
      'trueCost', 'realAmount', 'realReceive', 'effectiveAmount',
      'effectiveRate', 'actualAmount', 'actualReceive',
      'confirmedAmount', 'confirmedRate', 'promisedAmount',
      'promisedReceive', 'payoutExact', 'creditExact',
      'deliveryExact', 'settlementExact', 'exactPayout',
      'exactSettlement'].map((f) => ({ [f]: false })),
    { availabilityRegion: ['US'] }, { availabilityRegions: ['UK'] },
    { validRegion: ['US'] }, { validRegions: ['EU'] },
    { offeredRegion: ['US'] }, { soldRegion: ['UK'] },
    { distributedRegion: ['US'] }, { validIn: 'US' },
    { offeredIn: ['UK'] }, { soldIn: 'EU' },
    { distributedIn: ['US'] }, { availabilityCountry: 'UK' },
    { offeredCountries: ['US', 'UK'] },
    ...['credited amount may differ', 'credited amount differs',
      'network charges extra', 'network charges not included',
      'conversion charges extra', 'conversion charges not included',
      'ACH only', 'ACH transfers only', 'SEPA only',
      'Interac only', 'only Interac', 'rate may refresh',
      'rate refreshes at checkout', 'final amount depends on chain',
      'final depends on the chain', 'deduction withheld',
      'deductions withheld', 'holdback may apply',
      'reserve withheld', 'amount may be reduced',
      'receive may be reduced', 'partial fill possible',
      'fill may be partial', 'minimum dust applies',
      'dust may be rounded', 'subject to inventory',
      'subject to supplies', 'while supplies last',
    ].map((note) => ({ note })),
    { exact: true, note: 'holdback may apply' },
    { meta: { deep: { everyCost: false } } },
    { meta: { a: { b: { availabilityRegion: ['US'] } } } },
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
  // Careful weaker places: company domicile/billing/licence in the
  // US is not a sales-region exclusion; honest true stays exact.
  assert.deepEqual(ccExactBlockerReasons(
    { ...base, everyCost: true, grandTotal: true, bottomLine: true,
      netNet: true, takeHome: true, payout: true, credited: true,
      youReceive: true, fullyLoaded: true, trueAmount: true,
      actualAmount: true, confirmedAmount: true,
      availabilityRegion: ['Canada', 'US'], validIn: 'Canada',
      offeredIn: ['Canada'], domiciled: 'US', based: 'US',
      licensed: 'US', licensedRegions: ['US'], regulated: 'US',
      billingCountry: 'US', billingRegion: 'US',
      residenceCountry: 'US', homeCountry: 'US', originCountry: 'US',
      incorporated: 'US', headquartered: 'US',
      note: 'all-in, serving Canada, cards accepted, network fee included, conversion included, credited exactly, no holdback, full fill' }), []);
  assert.equal(providerRowUncertainty(
    { ...base, domiciled: 'US', headquartered: 'US' }, bound).verified, true);
});

test('491 anchor: final-answer/discussion/debate/settles/pick/case-closed/deal/sealed/full-stop/bet/all-in/turning/henceforth, banned/forbidden/never-again/goodbye/kick/boot/door/history/bury/cut; bare prefer careful', () => {
  const head = 'Must use Postgres for storage. Must use MySQL for analytics. '
    + 'Must use Redis for cache. Must use Mongo for docs. ';
  for (const correction of [
    'Final answer: SQLite', 'Final answer is SQLite',
    'End of discussion: SQLite', 'SQLite, end of discussion',
    'No debate: SQLite', 'SQLite, no debate',
    'That settles it: SQLite', 'SQLite settles it',
    'My pick is SQLite', 'Pick is SQLite',
    'Case closed: SQLite', 'SQLite, case closed',
    'Done deal: SQLite', 'Sealed: SQLite', 'SQLite is sealed',
    'Full stop: SQLite', 'SQLite, full stop',
    'Bet on SQLite', 'Betting on SQLite', 'All in on SQLite',
    'No turning back: SQLite', 'SQLite, no turning back',
    'Henceforth SQLite', 'Henceforth use SQLite',
    'Banned: Postgres', 'Postgres banned',
    'Forbidden: Postgres', 'Postgres forbidden',
    'Never again Postgres', 'Postgres never again',
    'Goodbye Postgres', 'Say goodbye to Postgres',
    'Kick Postgres out', 'Boot Postgres', 'Boot Postgres out',
    'Show Postgres the door', 'Postgres is history',
    'Bury Postgres', 'Cut Postgres',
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
  for (const ban of ['Banned: Postgres and MySQL',
    'Goodbye Postgres/MySQL', 'Never again Postgres and MySQL']) {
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

const GUEST491 = ['emissary', 'supervisor', 'coordinator',
  'facilitator', 'mediator', 'arbiter', 'proxy', 'host', 'serving',
  'inference', 'node', 'emissaryName', 'supervisorName',
  'coordinatorName', 'facilitatorName', 'mediatorName',
  'arbiterName', 'proxyName', 'hostName', 'servingName',
  'inferenceName', 'nodeName', 'inferredBy', 'computedBy',
  'renderedBy', 'emittedBy', 'outputBy', 'respondedBy', 'draftedBy',
  'composedBy', 'synthesizedBy', 'sampledBy', 'decodedBy',
  'spokenBy', 'narratedBy', 'formulatedBy', 'craftedBy', 'pennedBy',
  'typedBy', 'printedBy', 'echoedBy', 'transmittedBy',
  'broadcastBy', 'publishedBy', 'issuedBy', 'releasedBy',
  'servedUnder', 'answeredUnder', 'completedUnder', 'routedUnder',
  'inferredVia', 'computedVia', 'answeredFrom', 'completedFrom',
  'generatedFrom', 'inferredFrom', 'automaticGuest', 'guestRoute',
  'guestLane', 'guestChannel', 'guestPath', 'guestRelay',
  'guestGateway', 'automatic'];

test('491 duplicate: guest emissary/supervisor/coordinator/facilitator/mediator/arbiter/proxy/host/serving/inference/node names, By/Under/Via/From, automaticGuest/guestRoute..Gateway, status, latency, bool', () => {
  for (const field of GUEST491) {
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
  for (const status of ['waiting', 'stalled', 'hung',
    'unresponsive', 'flapping']) {
    const m = mergeDuplicateModelRows([
      { id: 'd', provider: 'horde', auth: 'horde', status: 'live' },
      { id: 'd', provider: 'horde', auth: 'horde', status },
    ]);
    assert.equal(m[0].status, status, `${status} beats live`);
  }
  for (const stem of ['timing', 'limit', 'token', 'admission',
    'render', 'emit']) {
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
  for (const field of ['throttled', 'saturated', 'queued',
    'stalled', 'queueFull', 'unresponsive', 'isThrottled',
    'isSaturated', 'isQueued', 'isStalled', 'isQueueFull',
    'isUnresponsive']) {
    const m = mergeDuplicateModelRows([
      { id: 'd', provider: 'horde', auth: 'horde', [field]: false },
      { id: 'd', provider: 'horde', auth: 'horde', [field]: true },
    ]);
    assert.equal(m[0][field], true, `${field} OR-merges safest`);
  }
});

test('491 backend: present-null item4 fields unknown, mint words/compounds canonical, Inferway inferredBy one depth, custom/horde/gateway/emissary-provider real', () => {
  for (const field of GUEST491) {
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
  const words = ['intermediary', 'middleman', 'goBetween', 'envoy',
    'emissary', 'conduit', 'channel', 'forwarder', 'dispatcher',
    'scheduler', 'manager', 'controller', 'orchestrator',
    'supervisor', 'coordinator', 'facilitator', 'mediator',
    'arbiter', 'source', 'hostNode', 'cooperative', 'alliance',
    'coalition', 'guild', 'cartel', 'ring', 'mesh', 'grid',
    'swarm', 'hive', 'colony', 'farm', 'clearinghouse',
    'switchboard', 'bureau', 'agency', 'desk', 'board', 'registry',
    'directory', 'catalog', 'index', 'repository', 'reserve',
    'bank', 'vault', 'mart', 'bazaar'];
  for (const word of [...words,
    ...words.flatMap((w) => [`${w}-pool`, `${w}-backend`,
      `pool-${w}`, `backend-${w}`, `${w}Pool`, `${w}Backend`])]) {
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
  assert.ok(backendKeyOf({ provider: 'emissary', id: 'other' }),
    'emissary as a provider name stays a real route');
});

test('491 live: Stheno v3.2 stays demoted depth only, sibling keeps seat', () => {
  assert.ok(HORDE_DEMOTED_ORDER.has('koboldcpp/L3-8B-Stheno-v3.2'));
  assert.ok(!HORDE_DEMOTED_ORDER.has('koboldcpp/L3-8B-Stheno-v3.2-Q4_K_M'));
});
