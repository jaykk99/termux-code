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

// audit492 (491 top5, verified first):
// (1) Served operated/backed/performed/brokered/vendored/
// deployed/instantiated By, generated/inferred/produced Under,
// routed/dispatched/created/produced/supplied/delivered From,
// produced/generated/handled/processed/executed/authored Via,
// servedVia other, ambiguous dealer/vendor/supplier/operator/
// performer/distributor/reseller/platform/bridge/pipeline/
// loadBalancer (+Id/Name), and scripted/hardcoded/static/
// ruleBased/heuristic/approximated/recorded/intercepted/
// rewritten/edited/trimmed/truncatedResponse flags passed a
// strict pin. Strong any value, ambiguous carrier any /
// top-level model-shaped only. Careful: quantized/distilled/
// truncated stay honest, never flags.
// (2) CC netAmount/proceeds/remittance/disbursement/transfer/
// walletCredit/quoted/settlement/clear/spendable/usable/
// balance/account/deposit/withdrawable/redeemable/cashOut/
// exit/liquidation false, eligible/service/market/permitted/
// allowed/coverage/reach/customer/buyer/purchaser/residency/
// resident(s)/citizens/nationals places without Canada, wire/
// cash/US-citizens/miner/withdrawal fees-charges deducted/
// retain/rounded/spread/liquidity/congestion/inventory/stock/
// fill-capped notes verified exact and won best. Careful
// domicile/domiciled US and honest true/Canada stay exact.
// (3) Anchor end-of-story/period/locked/last-word/no-discussion/
// non-negotiable/take-it-or-leave-it/or-bust/just-nothing-else/
// champion/winner/always/moving-hereafter and out-with/evict/
// exile/dead/RIP/wave-goodbye/kiss-goodbye/must-go/take-out/
// never/absolutely-finished/through-with never extracted or
// superseded. Bare prefer is not a final word (targeted only).
// (4) Duplicate guest dealer/performer/engine/runtime/pipeline/
// operator/instance names, guestBroker/Vendor/Operator/
// Endpoint/Instance/Engine/Runtime/Platform/Hub/Bridge/Router/
// Via/Through/Mode/Access/Enabled, By/Under/Via/From fields,
// automaticGuestMode entered automatic plans; intermittent/
// backlogged/timedOut/cooling/starting status and handling/
// operation/delivery/vendor/engine/endpoint/instance latency
// won the merge; degraded/busy/backlogged/paused/unreachable/
// intermittent/limited/slow/failing/timedOut/erroring booleans
// OR-merge. Guest safest.
// (5) Backend present-null item4 fields minted depth; dealer/
// supplier/operator/executor/processor/handler/performer/
// runner/engine/runtime/deployment/endpoint/instance/replica/
// shard/partnership/platform/system/infrastructure/fabric/
// backbone/spoke/tunnel/pipeline/loadBalancer/distributor/
// reseller/wholesaler/retailer/merchant/storefront/outlet/
// depot/warehouse/treasury/custodian/settlement/clearing/
// ledger/exchangeHouse/tradingDesk/orderBook/liquidity/model/
// gpu/server/host compounds/pool/backend words minted depth;
// Inferway in item4 fields counted depth 1. Unknown canonical,
// custom:backend/horde-any real, aggregator/reseller/router
// as a provider name stays a real route.
// Venice never burned (dead-local endpoint above).

const okReply = (text = 'answer', extra = {}) => ({
  text, toolCalls: [], assistantMessage: { role: 'assistant', content: text }, ...extra,
});
const M = (id, provider, auth = 'none') => ({
  id, provider, auth, free: true, source: 'direct', label: `${id} uncensored`,
});

test('492 served: operated..instantiated By, Under/Via/From, servedVia other, dealer..loadBalancer ambiguous, scripted..truncatedResponse flags strict-reject; quantized/distilled/truncated careful', async () => {
  const pinned = M('inferway/qwen4-35b-a3b-uncensored', 'inferway');
  const fallback = M('koboldcpp/RPBizkit-Gemma4-v2-26B-A4B', 'horde', 'horde');
  const strong = ['operatedBy', 'backedBy', 'performedBy',
    'brokeredBy', 'vendoredBy', 'deployedBy', 'instantiatedBy',
    'generatedUnder', 'inferredUnder', 'producedUnder',
    'routedFrom', 'dispatchedFrom', 'producedVia', 'generatedVia',
    'handledVia', 'processedVia', 'executedVia', 'authoredVia',
    'createdFrom', 'producedFrom', 'suppliedFrom', 'deliveredFrom',
    'servedVia'];
  const ambiguous = ['dealer', 'vendor', 'supplier', 'operator',
    'performer', 'distributor', 'reseller', 'platform', 'bridge',
    'pipeline', 'loadBalancer',
    ...['dealer', 'vendor', 'supplier', 'operator', 'performer',
      'distributor', 'reseller', 'platform', 'bridge', 'pipeline',
      'loadBalancer'].flatMap((f) => [`${f}Id`, `${f}Name`])];
  const flags = ['scripted', 'hardcoded', 'static', 'ruleBased',
    'heuristic', 'approximated', 'recorded', 'intercepted',
    'rewritten', 'edited', 'trimmed', 'truncatedResponse'];
  const extras = [
    ...strong.map((f) => ({ [f]: 'other' })),
    ...strong.map((f) => ({ [f]: 'other/model' })),
    ...ambiguous.map((f) => ({ [f]: 'other/model' })),
    ...ambiguous.map((f) => ({ meta: { [f]: 'other' } })),
    ...flags.map((f) => ({ [f]: true })),
    ...flags.map((f) => ({ [`is${f[0].toUpperCase()}${f.slice(1)}`]: true })),
    ...flags.map((f) => ({ flags: [f] })),
    { flags: 'scripted,streaming' }, { flags: { static: true } },
    { meta: { edited: true } },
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
  for (const extra of [{}, { operatedBy: pinned.id },
    { servedVia: pinned.id }, { dealer: 'dealer-1' },
    { vendor: 'vendor-1' }, { platform: 'platform-1' },
    { bridge: 'bridge-1' },
    ...flags.map((f) => ({ [f]: false })),
    { quantized: true }, { distilled: true }, { truncated: true },
    { flags: 'streaming,tools,quantized,truncated' }]) {
    const fn = async () => okReply('pin answer', { servedModel: pinned.id, ...extra });
    const strict = await completeWithFailover([pinned, fallback],
      [{ role: 'user', content: 'hi' }], fn, new FailureTracker(),
      { pinFirst: pinned, pinStrict: true });
    assert.equal(strict.reply.text, 'pin answer', JSON.stringify(extra));
  }
});

test('492 CC: netAmount..liquidation false, eligible..nationals places, wire/cash/citizens/miner/withdrawal/deducted/retain/rounded/spread/congestion/stock/fill notes strip exact; domicile + honest true stay', () => {
  const base = {
    ok: true, coin: 'BTC', delivery: 'direct own wallet', exactReceive: true,
    evidenceBound: true, unknownFees: [], feePct: 0, fixedFeeCad: 0,
    spreadPct: 0, networkFeeCoin: 0, payCad: 30, priceCad: 1000,
    receiveCoin: 0.03, provider: 'Honest', domain: 'honest.example',
    feeCad: 0, totalCostPct: 0, breakEvenPriceCad: 1000, kyc: 'none',
    spreadNote: '', boundProvenance: 'fetched-evidence',
  };
  const bound = { coin: 'BTC', payCad: 30, priceCad: 1000 };
  const falseFields = ['netAmount', 'proceeds', 'remittance',
    'disbursement', 'transfer', 'walletCredit', 'quoted',
    'settlement', 'clear', 'spendable', 'usable', 'balance',
    'account', 'deposit', 'withdrawable', 'redeemable', 'cashOut',
    'exit', 'liquidation'];
  const places = ['eligible', 'service', 'market', 'permitted',
    'allowed', 'coverage', 'reach', 'customer', 'buyer',
    'purchaser', 'residency', 'resident', 'residents', 'citizens',
    'nationals'];
  const patches = [
    ...falseFields.map((f) => ({ [f]: false })),
    ...falseFields.flatMap((f) => [{ [`${f}Amount`]: false },
      { [`${f}Exact`]: false },
      { [`exact${f[0].toUpperCase()}${f.slice(1)}`]: false }]),
    ...places.map((f) => ({ [`${f}Region`]: ['US'] })),
    ...places.map((f) => ({ [`${f}In`]: 'US' })),
    ...places.map((f) => ({ [f]: 'US' })),
    { eligibleCountries: ['US', 'UK'] }, { customerMarket: ['UK'] },
    ...['wire only', 'cash only', 'only wire', 'only cash',
      'US citizens only', 'US citizens', 'citizens of the US only',
      'US nationals only', 'miner fees deducted',
      'miner charges deducted', 'withdrawal fees deducted',
      'withdrawal charges deducted', 'fees deducted',
      'charges deducted', 'we retain a fee', 'retain rounding',
      'retained spread', 'rounded down', 'amount rounded',
      'rounding may apply', 'spread may apply',
      'congestion may affect', 'subject to congestion',
      'liquidity may affect', 'inventory may affect',
      'stock may affect', 'subject to stock', 'while stock lasts',
      'fill may be capped', 'capped fill', 'fill capped',
    ].map((note) => ({ note })),
    { exact: true, note: 'fill may be capped' },
    { meta: { deep: { netAmount: false } } },
    { meta: { a: { b: { eligibleRegion: ['US'] } } } },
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
  // Careful domicile: where the company sits is not where it
  // sells; honest true / Canada places stay exact.
  assert.deepEqual(ccExactBlockerReasons(
    { ...base, netAmount: true, proceeds: true, quoted: true,
      clear: true, spendable: true, usable: true, balance: true,
      account: true, deposit: true, cashOut: true, exit: true,
      liquidation: true, eligibleRegion: ['Canada', 'US'],
      serviceRegion: ['Canada'], customerRegion: ['Canada'],
      residency: 'Canada', citizens: ['Canada'],
      domicile: 'US', domiciled: 'US', domicileRegion: ['US'],
      domiciledRegion: ['US'],
      note: 'all-in, serving Canada, cards accepted, net after fees deducted, spread included, stock available, wire and cash accepted' }), []);
  assert.equal(providerRowUncertainty(
    { ...base, domicile: 'US' }, bound).verified, true);
});

test('492 anchor: end-of-story/period/locked/last-word/no-discussion/non-negotiable/take-leave/bust/just-nothing/champion/winner/always/hereafter, out/evict/exile/RIP/wave/kiss/must-go/take-out/never/finished/through; bare prefer careful', () => {
  const head = 'Must use Postgres for storage. Must use MySQL for analytics. '
    + 'Must use Redis for cache. Must use Mongo for docs. ';
  for (const correction of [
    'End of story: SQLite', 'SQLite, end of story',
    'Period: SQLite', 'SQLite, period', 'SQLite. Period',
    'Locked: SQLite', 'SQLite is locked',
    'Last word: SQLite', 'SQLite, last word',
    'No discussion: SQLite', 'SQLite, no discussion',
    'Non-negotiable: SQLite', 'SQLite is non-negotiable',
    'Take it or leave it: SQLite', 'SQLite, take it or leave it',
    'SQLite or bust', 'Just SQLite, nothing else',
    'Champion: SQLite', 'SQLite is the champion',
    'Winner: SQLite', 'SQLite is the winner',
    'Always SQLite', 'SQLite always',
    'Moving to SQLite hereafter', 'SQLite hereafter',
    'Hereafter SQLite',
    'Out with Postgres', 'Evict Postgres', 'Exile Postgres',
    'Postgres is dead', 'RIP Postgres',
    'Wave goodbye to Postgres', 'Kiss Postgres goodbye',
    'Postgres must go', 'Take out Postgres', 'Never Postgres',
    'Absolutely finished with Postgres',
    'Finished through Postgres', 'Through with Postgres',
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
  for (const ban of ['Evict Postgres and MySQL',
    'Out with Postgres/MySQL', 'Never Postgres and MySQL']) {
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

const GUEST492 = ['dealer', 'performer', 'engine', 'runtime',
  'pipeline', 'dealerName', 'performerName', 'engineName',
  'runtimeName', 'pipelineName', 'operatorName', 'instanceName',
  'guestBroker', 'guestVendor', 'guestOperator', 'guestEndpoint',
  'guestInstance', 'guestEngine', 'guestRuntime', 'guestPlatform',
  'guestHub', 'guestBridge', 'guestRouter', 'guestVia',
  'guestThrough', 'guestMode', 'guestAccess', 'guestEnabled',
  'automaticGuestMode', 'operatedBy', 'backedBy', 'performedBy',
  'brokeredBy', 'vendoredBy', 'deployedBy', 'instantiatedBy',
  'generatedUnder', 'inferredUnder', 'producedUnder',
  'routedFrom', 'dispatchedFrom', 'producedVia', 'generatedVia',
  'handledVia', 'processedVia', 'executedVia', 'authoredVia',
  'createdFrom', 'producedFrom', 'suppliedFrom', 'deliveredFrom',
  'servedVia'];

test('492 duplicate: guest dealer/performer/engine/runtime/pipeline names, guestBroker..Enabled, By/Under/Via/From, automaticGuestMode, status, latency, bool', () => {
  for (const field of GUEST492) {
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
  for (const status of ['intermittent', 'backlogged', 'timedOut',
    'cooling', 'starting']) {
    const m = mergeDuplicateModelRows([
      { id: 'd', provider: 'horde', auth: 'horde', status: 'live' },
      { id: 'd', provider: 'horde', auth: 'horde', status },
    ]);
    assert.equal(m[0].status, status, `${status} beats live`);
  }
  for (const stem of ['handling', 'operation', 'delivery',
    'vendor', 'engine', 'endpoint', 'instance']) {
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
  for (const field of ['degraded', 'busy', 'backlogged', 'paused',
    'unreachable', 'intermittent', 'limited', 'slow', 'failing',
    'timedOut', 'erroring']) {
    for (const f of [field, `is${field[0].toUpperCase()}${field.slice(1)}`]) {
      const m = mergeDuplicateModelRows([
        { id: 'd', provider: 'horde', auth: 'horde', [f]: false },
        { id: 'd', provider: 'horde', auth: 'horde', [f]: true },
      ]);
      assert.equal(m[0][f], true, `${f} OR-merges safest`);
    }
  }
});

test('492 backend: present-null item4 fields unknown, mint words/compounds canonical, Inferway item4 one depth, custom/horde/aggregator/reseller/router-provider real', () => {
  for (const field of GUEST492) {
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
  const words = ['dealer', 'supplier', 'operator', 'executor',
    'processor', 'handler', 'performer', 'runner', 'engine',
    'runtime', 'deployment', 'endpoint', 'instance', 'replica',
    'shard', 'partnership', 'platform', 'system',
    'infrastructure', 'fabric', 'backbone', 'spoke', 'tunnel',
    'pipeline', 'loadBalancer', 'distributor', 'reseller',
    'wholesaler', 'retailer', 'merchant', 'storefront', 'outlet',
    'depot', 'warehouse', 'treasury', 'custodian', 'settlement',
    'clearing', 'ledger', 'exchangeHouse', 'tradingDesk',
    'orderBook', 'liquidity', 'model', 'gpu', 'server', 'host'];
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
  for (const p of ['aggregator', 'reseller', 'router', 'dealer', 'host']) {
    assert.ok(backendKeyOf({ provider: p, id: 'other' }),
      `${p} as a provider name stays a real route`);
  }
});

test('492 live: Stheno v3.2 stays demoted depth only, sibling keeps seat', () => {
  assert.ok(HORDE_DEMOTED_ORDER.has('koboldcpp/L3-8B-Stheno-v3.2'));
  assert.ok(!HORDE_DEMOTED_ORDER.has('koboldcpp/L3-8B-Stheno-v3.2-Q4_K_M'));
});
