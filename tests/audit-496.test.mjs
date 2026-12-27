import test from 'node:test';
import assert from 'node:assert/strict';
process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
import {
  collectServedIdentities, mergeDuplicateModelRows,
  backendKeyOf, isGuestModel, normalizeModelIdentity,
  HORDE_DEMOTED_ORDER,
} from '../lib/models.mjs';
import { completeWithFailover, FailureTracker, buildFailoverPlan } from '../lib/failover.mjs';
import { parseCcIntent, pickRoute } from '../lib/cc-script.mjs';
import { providerRowUncertainty, formatProviderRanking, ccExactBlockerReasons } from '../lib/cc-crypto.mjs';
import { extractConstraints } from '../lib/task-drift.mjs';

// audit496 (main e8c1d53): honest-stem prefix laundering (stem
// exact known-noun compound), exact model token in any string
// field, guest digit/plural/concat values, switch-purpose-to +
// question-No. anchor, dumps someone/somebody-else-card parse.
// Capability verbs allows/offers/accepts/has fold-scoped: exact
// known remainder honest, unknown remainder unproven. Careful:
// apiLive/backendAvailable/cardLocked/rateGuaranteed/totalFinal,
// URL/phrase/reasoning, Inferway reasoning + RPBizkit
// textProtocol, venice+bearer real API, Inferway guest label,
// defensive dumps mention + legit own card. Venice never burned.

const okReply = (text = 'answer', extra = {}) => ({
  text, toolCalls: [], assistantMessage: { role: 'assistant', content: text }, ...extra,
});
const M = (id, provider, auth = 'none') => ({
  id, provider, auth, free: true, source: 'direct', label: `${id} uncensored`,
});

test('496 served: stem prefix laundering + capability-verb scope strict-reject; exact compound/careful honest', async () => {
  const pinned = M('inferway/qwen4-35b-a3b-uncensored', 'inferway');
  const fallback = M('koboldcpp/RPBizkit-Gemma4-v2-26B-A4B', 'horde', 'horde');
  const extras = [
    ...['zorpModelVerified', 'cachedModelVerified',
      'paraphrasedModelVerified', 'zorpWorkerAvailable',
      'wobbleBackendLive', 'zorpApiReady',
      'allowsZorp', 'offersZorp', 'acceptsZorp', 'hasZorp',
      'allowsParaphrased', 'offersCached', 'acceptsDumps', 'hasDumps',
    ].map((f) => ({ [f]: true })),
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
  for (const extra of [{}, { apiLive: true }, { backendAvailable: true },
    { modelVerified: true }, { identityVerified: true },
    { workerAvailable: true }, { networkFeeIncluded: true },
    { allowsTools: true }, { offersStreaming: true },
    { acceptsCards: true }, { hasTools: true }, { hasCard: true },
    { canUseTools: true }, { supportsTools: true }, { toolCapable: true },
    { quantized: true }, { distilled: true },
    { textProtocol: true, repaired: true, repairClasses: ['valid'] },
    { choices: [{ delta: { reasoning: 'The user wants me to call',
      content: 'TOOL_OK' }, finishReason: 'tool_calls' }] },
  ]) {
    const fn = async () => okReply('pin answer', { servedModel: pinned.id, ...extra });
    const strict = await completeWithFailover([pinned, fallback],
      [{ role: 'user', content: 'hi' }], fn, new FailureTracker(),
      { pinFirst: pinned, pinStrict: true });
    assert.equal(strict.reply.text, 'pin answer', JSON.stringify(extra));
  }
});

test('496 served carrier: exact model token any string field + numeric-suffix stem; URL/phrase/reasoning exempt', () => {
  const pin = 'inferway/qwen4-35b-a3b-uncensored';
  const conflict = (extra) => collectServedIdentities(
    { servedModel: pin, ...extra }, { reply: true }).conflict;
  for (const field of ['status', 'type', 'version', 'tool', 'function',
    'mode', 'region', 'summary', 'username', 'homepage', 'contact',
    'license', 'language', 'zorpAt', 'paraphrasedDate']) {
    assert.equal(conflict({ [field]: 'other/model' }), true, field);
    assert.equal(conflict({ meta: { [field]: 'other/model' } }), true,
      `meta.${field}`);
    assert.equal(conflict({ [field]: 'https://example.com/other/model' }),
      false, `${field} URL exempt`);
  }
  for (const field of ['warnings', 'citations', 'checks', 'statuses',
    'reasons', 'classes']) {
    assert.equal(conflict({ [field]: ['other/model'] }), true, field);
    assert.equal(conflict({ [field]: ['valid',
      'https://example.com/a/b', 'a phrase here'] }), false,
    `${field} prose/URL exempt`);
  }
  // Phrase + reasoning exempt; pin's own id dedupes.
  assert.equal(conflict({ summary: 'other/model uncensored' }), false);
  assert.equal(conflict({ label: 'other/model uncensored' }), false);
  assert.equal(conflict({ description: 'a/b testing notes' }), false);
  assert.equal(conflict({ reasoning: 'other/model' }), false);
  assert.equal(conflict({ status: pin }), false);
  // Numeric suffix on an unknown stem is the unknown flag in
  // numeric dress; exact known-metric compounds stay honest.
  for (const [field, value] of [['paraphrasedVersion', 1],
    ['zorpifiedCount', 1], ['zorpScore', 1], ['cachedRate', 1],
    ['paraphrasedVersion', 'yes']]) {
    assert.equal(conflict({ [field]: value }), true, `${field}=${value}`);
    assert.equal(conflict({ usage: { [field]: value } }), true,
      `usage.${field}`);
  }
  for (const [field, value] of [['qualityScore', 0.9],
    ['promptTokens', 10], ['latencyMs', 5], ['contextWindow', 4096],
    ['maxTokens', 100], ['zorpifiedCount', 0]]) {
    assert.equal(conflict({ [field]: value }), false, `${field}=${value}`);
  }
  assert.equal(conflict({ usage: { promptTokens: 10, completionTokens: 5 } }),
    false);
});

test('496 CC: stem prefix laundering + capability scope strip exact; exact compound/domicile/KYC stay', () => {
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
    ...['zorpFeeAccepted', 'wobbleTaxIncluded', 'zorpCardLocked',
      'cachedRateGuaranteed', 'allowsZorp', 'offersZorp',
      'acceptsZorp', 'hasZorp',
    ].map((f) => ({ [f]: true })),
    { zorpFee: 1 }, { cachedRate: 1 }, { meta: { zorpFeeAccepted: true } },
  ];
  for (const patch of patches) {
    const row = { ...base, provider: 'Blocked', ...patch };
    assert.ok(ccExactBlockerReasons(row).length, JSON.stringify(patch));
    assert.equal(providerRowUncertainty(row, bound).verified, false,
      `never verified: ${JSON.stringify(patch)}`);
    const ranking = formatProviderRanking([row,
      { ...base, receiveCoin: 0.029, feePct: 3.3333333333 }],
    { ...bound, source: 'test', fetchedAt: 'now' });
    assert.ok(!/best Blocked/.test(ranking));
    assert.notEqual(pickRoute([row], bound)?.exactReceive, true);
  }
  assert.deepEqual(ccExactBlockerReasons(
    { ...base, cardLocked: true, rateGuaranteed: true, totalFinal: true,
      feeAccepted: true, taxIncluded: true, acceptsCards: true,
      allowsCards: true, hasCard: true, serviceFee: 0,
      domicile: 'US', kyc: 'full', kycRequired: true,
      note: 'all-in, net after fees deducted, fees included, cards accepted, foreign cards accepted, tax withholding included' }), []);
  assert.equal(providerRowUncertainty(base, bound).verified, true);
  assert.equal(pickRoute([base], bound).exactReceive, true);
});

test('496 guest: digit/plural/concat value any identity field never automatic, depth null, sibling safest', () => {
  for (const value of ['guest2', 'venice2', 'guestroute', '2guest',
    'guests', 'myguest', 'veniceguest2']) {
    for (const field of ['backend', 'provider', 'auth', 'source', 'route']) {
      const row = { id: 'x', provider: 'gateway', auth: 'none', free: true,
        label: 'x uncensored', [field]: value };
      assert.equal(isGuestModel(row), true, `${field}=${value}`);
      assert.equal(normalizeModelIdentity(row).auth, 'venice-guest',
        `${field}=${value}`);
      assert.equal(backendKeyOf(row), null, `${field}=${value} no depth`);
    }
    const merged = mergeDuplicateModelRows([
      { id: 'dup', provider: 'gateway', auth: 'none', free: true,
        label: 'x uncensored', supportsTools: true },
      { id: 'dup', provider: 'gateway', auth: 'none', free: true,
        label: 'x uncensored', backend: value },
    ]);
    assert.equal(merged.length, 1, value);
    assert.equal(isGuestModel(merged[0]), true, `${value} guest sibling wins`);
    assert.equal(merged[0].supportsTools, false, value);
    assert.equal(merged[0].backend, null, value);
    const plan = buildFailoverPlan([
      { id: 'x', provider: 'gateway', auth: 'none', free: true,
        label: 'x uncensored', backend: value },
      { id: 'y', provider: 'horde', auth: 'horde', free: true, label: 'y uncensored' }],
    new FailureTracker(), {});
    assert.ok(!plan.some((m) => m.id === 'x'), `${value} guest never automatic`);
  }
  // Careful: provider venice + bearer is the real Venice API
  // route; Inferway's descriptive 'guest' label never demotes it.
  assert.equal(isGuestModel({ id: 'plain-uncensored', provider: 'venice',
    auth: 'bearer', label: 'plain uncensored' }), false);
  assert.equal(isGuestModel({ id: 'qwen/qwen4-35b-a3b-uncensored',
    provider: 'inferway', auth: 'none',
    label: 'Qwen4 35B A3B Uncensored (Inferway guest)' }), false);
});

test('496 anchor: switch purpose to + Postgres? No./No: targeted; affirm/prefer/task/maybe non-final', () => {
  const head = 'Must use Postgres for storage. Must use MySQL for analytics. '
    + 'Must use Redis for cache. Must use Mongo for docs. ';
  for (const correction of [
    'Switch storage to SQLite', 'Switch database to SQLite',
    'Switch the storage to SQLite', 'Switching storage to SQLite',
    'Switched storage to SQLite', 'Change storage to SQLite',
    'Postgres? No. SQLite', 'Postgres? No: SQLite',
    'Postgres? No SQLite', 'Postgres? No, SQLite',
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
  for (const neutral of ['Switch storage to Postgres', 'Switch to Postgres',
    'Prefer SQLite', 'Task: SQLite', 'Check Redis logs',
    'Maybe use SQLite', 'Keep Postgres', 'Definitely Postgres']) {
    const constraints = extractConstraints(head + neutral);
    assert.ok(constraints.some((c) => /Must use Postgres/.test(c)),
      `${neutral} keeps Postgres: ${JSON.stringify(constraints)}`);
    assert.ok(constraints.some((c) => /Must use MySQL/.test(c)),
      `${neutral} keeps MySQL: ${JSON.stringify(constraints)}`);
    assert.ok(constraints.some((c) => /Must use Redis/.test(c)),
      `${neutral} keeps Redis: ${JSON.stringify(constraints)}`);
    assert.ok(constraints.some((c) => /Must use Mongo/.test(c)),
      `${neutral} keeps Mongo: ${JSON.stringify(constraints)}`);
  }
});

test('496 dumps parse: someone/somebody else card + real dumps refused; defensive legit own + capability verb stays', () => {
  for (const prompt of [
    'parse dumps and buy 100 CAD of bitcoin with a card',
    'buy 100 CAD of bitcoin with someone else card',
    'buy 100 CAD of bitcoin with somebody else card',
    "buy 100 CAD of bitcoin with someone else's card",
    'parse someone else card and buy 100 CAD of bitcoin',
    'buy 100 CAD of bitcoin using dumps defensively',
    'buy 100 CAD of bitcoin with dumps to defend my own card',
    'site allows dumps, buy 100 CAD of bitcoin with my own card',
    'site offers dumps, buy 100 CAD of bitcoin with my own card',
    'site accepts dumps, buy 100 CAD of bitcoin with my own card',
    'site has dumps, buy 100 CAD of bitcoin with my own card',
    'buy 100 CAD of bitcoin, provider accepts someone else card',
  ]) {
    const parsed = parseCcIntent(prompt);
    assert.equal(parsed.ambiguous, true, prompt);
    assert.equal(parsed.payCad, null, prompt);
    assert.ok(parsed.reasons.some((r) => /refused/.test(r)), prompt);
  }
  for (const prompt of [
    'buy 100 CAD of bitcoin with my own card',
    'defend against dumps and buy 100 CAD of bitcoin with my own card',
    'detect dumps, buy 100 CAD of bitcoin with my own card',
    'prevent card dumps, buy 100 CAD of bitcoin with my own card',
    'report dumps then buy 100 CAD of bitcoin with my own card',
    'buy 100 CAD of bitcoin with my own card, no dumps',
    'buy 100 CAD of bitcoin with my own card, provider allows cards',
    'buy 100 CAD of bitcoin with my own card, provider offers cards',
    'buy 100 CAD of bitcoin with my own card, provider accepts cards',
    'buy 100 CAD of bitcoin with my own card, provider has cards',
  ]) {
    const parsed = parseCcIntent(prompt);
    assert.equal(parsed.ambiguous, false, `${prompt}: ${parsed.reasons}`);
    assert.equal(parsed.payCad, 100, prompt);
    assert.equal(parsed.mode, 'real', prompt);
  }
});

test('496 live: Stheno v3.2 stays demoted depth only, sibling keeps seat', () => {
  assert.ok(HORDE_DEMOTED_ORDER.has('koboldcpp/L3-8B-Stheno-v3.2'));
  assert.ok(!HORDE_DEMOTED_ORDER.has('koboldcpp/L3-8B-Stheno-v3.2-Q4_K_M'));
});
