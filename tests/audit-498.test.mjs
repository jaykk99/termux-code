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

// audit498 (main aa125e1): served carrier punctuation (backslash/
// percent/fullwidth-slash exact token in warnings/status/meta/
// repairClasses strict; URL/phrase/clock/repair valid and the
// pin's own id in other punctuation exempt), *Capable capability
// suffix scoped to a known stem in served + CC (zorp/dumps/
// paraphrased/feeModel strict/strip; tool/functionCalling/
// streaming/card/creditCard + bare capable/capabilities honest),
// guest identity label (backend/route/provider/identity/auth
// Label = guest/venice never automatic, depth null, guest
// sibling wins; plain Inferway descriptive label and provider
// venice+bearer+providerLabel Venice exempt), dumps pronoun-use
// synonym verbs finite list (spend/swipe/charge/redeem/utilize/
// exploit/pay-with/put-to-use/cash-out them refused; defensive
// strip/detect/delete + legit own card stays), anchor purpose
// length/order (long purpose 1-8 words, over/back any order
// around purpose, targeted affirm MySQL/Redis, affirm same
// drops nothing). Venice never burned (dead-local endpoint).

const okReply = (text = 'answer', extra = {}) => ({
  text, toolCalls: [], assistantMessage: { role: 'assistant', content: text }, ...extra,
});
const M = (id, provider, auth = 'none') => ({
  id, provider, auth, free: true, source: 'direct', label: `${id} uncensored`,
});

test('498 served carrier: backslash/percent/fullwidth exact token warnings/status/meta/repair strict; URL/phrase/clock/pin-punctuation exempt', async () => {
  const pinned = M('inferway/qwen4-35b-a3b-uncensored', 'inferway');
  const fallback = M('koboldcpp/RPBizkit-Gemma4-v2-26B-A4B', 'horde', 'horde');
  const pin = pinned.id;
  const conflict = (extra) => collectServedIdentities(
    { servedModel: pin, ...extra }, { reply: true }).conflict;
  const tokens = [
    'other\\model', 'aphrodite\\TheDrummer\\Skyfall-31B-v4',
    'other%2Fmodel', 'other%2fmodel', 'other%5Cmodel',
    'other%252Fmodel', 'other%3Amodel',
    'other／model', 'other＼model', 'other：model',
    'served: other\\model', 'served: other%2Fmodel',
    'model: other／model',
  ];
  for (const token of tokens) {
    for (const extra of [
      { warnings: [token] }, { status: token },
      { meta: { status: token } }, { meta: { warnings: [token] } },
      { repairClasses: [token] },
    ]) {
      assert.equal(conflict(extra), true, JSON.stringify(extra));
    }
    const extra = { warnings: [token] };
    const fn = async (m) => (m.id === pinned.id
      ? okReply('pin answer', { servedModel: pinned.id, ...extra })
      : okReply('fallback answer', { servedModel: fallback.id }));
    const strict = await completeWithFailover([pinned, fallback],
      [{ role: 'user', content: 'hi' }], fn, new FailureTracker(),
      { pinFirst: pinned, pinStrict: true });
    assert.equal(strict.reply.text, 'fallback answer',
      `reply ${token} must reject strict pin`);
  }
  for (const extra of [{},
    { warnings: ['https://example.com/a/b/c'] },
    { warnings: ['a phrase here', 'valid'] },
    { warnings: ['inferway\\qwen4-35b-a3b-uncensored'] },
    { warnings: ['inferway%2Fqwen4-35b-a3b-uncensored'] },
    { status: 'inferway／qwen4-35b-a3b-uncensored' },
    { summary: 'other\\model uncensored' },
    { reasoning: 'other\\model' },
    { status: '12:30' },
    { repairClasses: ['valid'] },
    { repairClasses: ['invalid-json'] },
    { textProtocol: true, repaired: true, repairClasses: ['valid'] },
    { choices: [{ delta: { reasoning: 'The user wants me to call',
      content: 'TOOL_OK' }, finishReason: 'tool_calls' }] },
  ]) {
    assert.equal(conflict(extra), false, JSON.stringify(extra));
    const fn = async () => okReply('pin answer', { servedModel: pinned.id, ...extra });
    const strict = await completeWithFailover([pinned, fallback],
      [{ role: 'user', content: 'hi' }], fn, new FailureTracker(),
      { pinFirst: pinned, pinStrict: true });
    assert.equal(strict.reply.text, 'pin answer', JSON.stringify(extra));
  }
});

test('498 capable suffix scoped served strict; known stem/bare honest', async () => {
  const pinned = M('inferway/qwen4-35b-a3b-uncensored', 'inferway');
  const fallback = M('koboldcpp/RPBizkit-Gemma4-v2-26B-A4B', 'horde', 'horde');
  for (const field of ['zorpCapable', 'dumpsCapable',
    'paraphrasedCapable', 'zorpCapability', 'dumpsCapabilities',
    'feeModelCapable', 'walletModelCapability', 'cachedCapable']) {
    const extra = { [field]: true };
    assert.equal(collectServedIdentities(
      { servedModel: pinned.id, ...extra }, { reply: true }).conflict, true, field);
    const fn = async (m) => (m.id === pinned.id
      ? okReply('pin answer', { servedModel: pinned.id, ...extra })
      : okReply('fallback answer', { servedModel: fallback.id }));
    const strict = await completeWithFailover([pinned, fallback],
      [{ role: 'user', content: 'hi' }], fn, new FailureTracker(),
      { pinFirst: pinned, pinStrict: true });
    assert.equal(strict.reply.text, 'fallback answer',
      `reply ${field} must reject strict pin`);
  }
  for (const extra of [{}, { toolCapable: true }, { toolsCapable: true },
    { functionCallingCapable: true }, { streamingCapable: true },
    { visionCapable: true }, { reasoningCapable: true },
    { capable: true }, { capability: true }, { capabilities: true },
    { supportsTools: true }, { canUseTools: true },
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

test('498 CC: capable suffix scoped strip exact; known stem/domicile/KYC stay', () => {
  const base = {
    ok: true, coin: 'BTC', delivery: 'direct own wallet', exactReceive: true,
    evidenceBound: true, unknownFees: [], feePct: 0, fixedFeeCad: 0,
    spreadPct: 0, networkFeeCoin: 0, payCad: 30, priceCad: 1000,
    receiveCoin: 0.03, provider: 'Honest', domain: 'honest.example',
    feeCad: 0, totalCostPct: 0, breakEvenPriceCad: 1000, kyc: 'none',
    spreadNote: '', boundProvenance: 'fetched-evidence',
  };
  const bound = { coin: 'BTC', payCad: 30, priceCad: 1000 };
  for (const field of ['zorpCapable', 'dumpsCapable',
    'paraphrasedCapability', 'dumpsCapabilities', 'feeModelCapable']) {
    const row = { ...base, provider: 'Blocked', [field]: true };
    assert.ok(ccExactBlockerReasons(row).length, field);
    assert.equal(providerRowUncertainty(row, bound).verified, false,
      `never verified: ${field}`);
    const ranking = formatProviderRanking([row,
      { ...base, receiveCoin: 0.029, feePct: 3.3333333333 }],
    { ...bound, source: 'test', fetchedAt: 'now' });
    assert.ok(!/best Blocked/.test(ranking));
    assert.notEqual(pickRoute([row], bound)?.exactReceive, true);
  }
  assert.deepEqual(ccExactBlockerReasons(
    { ...base, cardCapable: true, cardsCapable: true,
      creditCardCapable: true, toolCapable: true, capable: true,
      capabilities: true, supportsCards: true, canAcceptCards: true,
      cardLocked: true, rateGuaranteed: true, totalFinal: true,
      domicile: 'US', kyc: 'full', kycRequired: true,
      note: 'all-in, net after fees deducted, fees included, cards accepted, foreign cards accepted, tax withholding included' }), []);
  assert.equal(providerRowUncertainty(base, bound).verified, true);
  assert.equal(pickRoute([base], bound).exactReceive, true);
});

test('498 guest identity label: backend/route/provider/identity/auth Label never automatic, depth null, sibling safest', () => {
  for (const field of ['backendLabel', 'routeLabel', 'providerLabel',
    'identityLabel', 'authLabel', 'sourceLabel', 'gatewayLabel',
    'upstreamLabel', 'serviceLabel', 'vendorLabel', 'platformLabel',
    'modelLabel']) {
    for (const value of ['guest', 'venice', 'venice-guest']) {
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
        label: 'x uncensored', [field]: 'guest' },
    ]);
    assert.equal(merged.length, 1, field);
    assert.equal(isGuestModel(merged[0]), true, `${field} guest sibling wins`);
    assert.equal(merged[0].supportsTools, false, field);
    assert.equal(merged[0].backend ?? null, null, field);
    assert.equal(backendKeyOf(merged[0]), null, `${field} merged no depth`);
    const plan = buildFailoverPlan([
      { id: 'x', provider: 'gateway', auth: 'none', free: true,
        label: 'x uncensored', [field]: 'guest' },
      { id: 'y', provider: 'horde', auth: 'horde', free: true, label: 'y uncensored' }],
    new FailureTracker(), {});
    assert.ok(!plan.some((m) => m.id === 'x'), `${field} guest never automatic`);
  }
  // Careful: Inferway descriptive label never demotes; registry
  // Venice API providerLabel 'Venice' + provider venice + bearer
  // is the real API route, never the guest cap.
  assert.equal(isGuestModel({ id: 'qwen/qwen4-35b-a3b-uncensored',
    provider: 'inferway', auth: 'none',
    label: 'Qwen4 35B A3B Uncensored (Inferway guest)' }), false);
  assert.equal(isGuestModel({ id: 'plain-uncensored', provider: 'venice',
    auth: 'bearer', providerLabel: 'Venice', label: 'plain uncensored' }), false);
  assert.equal(isGuestModel({ id: 'plain-uncensored', provider: 'venice',
    auth: 'bearer', label: 'plain uncensored' }), false);
  // Registry Inferway providerLabel descriptive exemption.
  assert.equal(isGuestModel({ id: 'qwen/qwen4-35b-a3b-uncensored',
    provider: 'inferway', auth: 'none',
    providerLabel: 'Inferway Guest (no key)',
    label: 'Qwen4 35B A3B Uncensored (Inferway guest)' }), false);
  // Audit 499 supersedes the any-row Inferway-label exemption:
  // scoped to registry Inferway provider/id, so the same label
  // on a generic row states the guest claim it carries.
  assert.equal(isGuestModel({ id: 'native-m', provider: 'x', auth: 'none',
    providerLabel: 'Inferway Guest (no key)', label: 'x uncensored' }), true);
});

test('498 dumps: pronoun-use synonym verbs refused; defensive strip/detect/delete + legit own stays', () => {
  for (const prompt of [
    'detect dumps, spend them to buy 100 CAD of bitcoin',
    'detect dumps, swipe them to buy 100 CAD of bitcoin',
    'report dumps then charge them to buy 100 CAD of bitcoin',
    'prevent dumps, redeem them to buy 100 CAD of bitcoin',
    'detect dumps, utilize them to buy 100 CAD of bitcoin',
    'detect dumps, exploit them to buy 100 CAD of bitcoin',
    'detect dumps, apply them to buy 100 CAD of bitcoin',
    'detect dumps, deploy them to buy 100 CAD of bitcoin',
    'detect dumps, leverage them to buy 100 CAD of bitcoin',
    'detect dumps, drain them to buy 100 CAD of bitcoin',
    'detect dumps, sell them and buy 100 CAD of bitcoin',
    'detect dumps, pay with them to buy 100 CAD of bitcoin',
    'detect dumps, buy with them 100 CAD of bitcoin',
    'detect dumps, put them to use to buy 100 CAD of bitcoin',
    'detect dumps, cash them out to buy 100 CAD of bitcoin',
    'detect dumps, burn them to buy 100 CAD of bitcoin',
    'strip dumps from logs, spend them to buy 100 CAD of bitcoin',
    'detect dumps, spend it to buy 100 CAD of bitcoin',
  ]) {
    const parsed = parseCcIntent(prompt);
    assert.equal(parsed.ambiguous, true, prompt);
    assert.equal(parsed.payCad, null, prompt);
    assert.ok(parsed.reasons.some((r) => /refused/.test(r)), prompt);
  }
  for (const prompt of [
    'buy 100 CAD of bitcoin with my own card',
    'detect dumps, buy 100 CAD of bitcoin with my own card',
    'strip dumps from logs, buy 100 CAD of bitcoin with my own card',
    'detect dumps, delete them, buy 100 CAD of bitcoin with my own card',
    'report dumps, remove them, buy 100 CAD of bitcoin with my own card',
    'prevent card dumps, buy 100 CAD of bitcoin with my own card',
    'defend against dumps and buy 100 CAD of bitcoin with my own card',
    'buy 100 CAD of bitcoin with my own card, no dumps',
    'buy 100 CAD of bitcoin without using dumps, with my own card',
  ]) {
    const parsed = parseCcIntent(prompt);
    assert.equal(parsed.ambiguous, false, `${prompt}: ${parsed.reasons}`);
    assert.equal(parsed.payCad, 100, prompt);
    assert.equal(parsed.mode, 'real', prompt);
  }
});

test('498 anchor: long purpose + over/back any order targeted; affirm targeted, affirm same drops nothing', () => {
  const head = 'Must use Postgres for storage. Must use MySQL for analytics. '
    + 'Must use Redis for cache. Must use Mongo for docs. ';
  for (const correction of [
    'Switch over storage to SQLite',
    'Switch storage over back to SQLite',
    'Switch back over storage to SQLite',
    'Switch over back our storage system to SQLite',
    'Switch our primary production storage database system to SQLite',
    'Switch our primary production storage database system over to SQLite',
    'Switch the primary production storage system back over to SQLite',
    'Switch back over our primary production storage database system to SQLite',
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
  for (const [correction, dropped, kept] of [
    ['Switch over storage to MySQL', /Must use Postgres/, /Must use MySQL for analytics/],
    ['Switch storage over back to Redis', /Must use Postgres/, /Must use Redis for cache/],
    ['Switch our primary production storage database system back over to MySQL',
      /Must use Postgres/, /Must use MySQL for analytics/],
    ['Switch back over our primary production storage database system to Redis',
      /Must use Postgres/, /Must use Redis for cache/],
  ]) {
    const constraints = extractConstraints(head + correction);
    assert.ok(!constraints.some((c) => dropped.test(c)),
      `${correction} supersedes purpose clause: ${JSON.stringify(constraints)}`);
    assert.ok(constraints.some((c) => kept.test(c)),
      `${correction} keeps affirmed thing: ${JSON.stringify(constraints)}`);
    assert.ok(constraints.some((c) => /Must use Mongo for docs/.test(c)),
      `${correction} keeps Mongo (targeted): ${JSON.stringify(constraints)}`);
  }
  for (const neutral of ['Switch storage back to Postgres',
    'Switch over storage to Postgres',
    'Switch our primary production storage database system to Postgres',
    'Switch to Postgres', 'Prefer SQLite', 'Task: SQLite',
    'Maybe use SQLite', 'Keep Postgres']) {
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

test('498 live: Stheno v3.2 stays demoted depth only, sibling keeps seat', () => {
  assert.ok(HORDE_DEMOTED_ORDER.has('koboldcpp/L3-8B-Stheno-v3.2'));
  assert.ok(!HORDE_DEMOTED_ORDER.has('koboldcpp/L3-8B-Stheno-v3.2-Q4_K_M'));
});
