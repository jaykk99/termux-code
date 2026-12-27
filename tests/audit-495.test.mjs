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

// audit495 STRUCTURAL merge (main 78d54fe): positive-suffix
// capability laundering, descriptive-carrier model-shaped
// claims, CC positive-suffix/note laundering, colon-label
// anchors, guest-value duplicate/backend. Unknown is unproven,
// safest bound, careful exceptions explicit: Inferway reasoning
// fragments, RPBizkit textProtocol, quantized/distilled,
// domicile/KYC, bare prefer/task. Venice never burned.

const okReply = (text = 'answer', extra = {}) => ({
  text, toolCalls: [], assistantMessage: { role: 'assistant', content: text }, ...extra,
});
const M = (id, provider, auth = 'none') => ({
  id, provider, auth, free: true, source: 'direct', label: `${id} uncensored`,
});

test('495 served: positive-suffix laundering + unknown nonbool strict-reject; capability/careful honest', async () => {
  const pinned = M('inferway/qwen4-35b-a3b-uncensored', 'inferway');
  const fallback = M('koboldcpp/RPBizkit-Gemma4-v2-26B-A4B', 'horde', 'horde');
  const extras = [
    ...['paraphrasedVerified', 'cachedAvailable', 'zorpifiedReady',
      'zorpifiedLive', 'zorpifiedComplete', 'wobbledVerified',
      'summarizedAvailable', 'rephrasedReady', 'mangledLive',
      'launderedComplete', 'spoofedVerified', 'clonedAvailable',
      'hasBeenParaphrased', 'hasBeenZorpified', 'hasBeenCached',
    ].map((f) => ({ [f]: true })),
    // unknown flag in non-boolean dress
    { zorpified: 'yes' }, { zorpified: 1 }, { zorpified: ['yes'] },
    { paraphrased: 'yes' }, { wobbled: 1 }, { zorp: 1 },
    { zorp: ['x'] }, { meta: { zorpified: 'yes' } },
    { flags: ['paraphrasedVerified'] },
    // descriptive / carrier model-shaped exact token
    ...['brand', 'company', 'product', 'name', 'title', 'label',
      'description'].flatMap((f) => [{ [f]: 'other/model' },
      { meta: { [f]: 'other/model' } }]),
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
  for (const extra of [{}, { quantized: true }, { distilled: true },
    { textProtocol: true, repaired: true, repairClasses: ['valid'] },
    { choices: [{ delta: { reasoning: 'The user wants me to call',
      content: 'TOOL_OK' }, finishReason: 'tool_calls' }] },
    { supportsTools: true }, { canUseTools: true }, { toolCapable: true },
    { verified: true }, { available: true }, { ready: true },
    { live: true }, { complete: true }, { identityVerified: true },
    { label: 'other/model uncensored' },
    { description: 'a/b testing notes' },
    { brand: 'Acme' }, { company: 'Acme Inc' },
    { name: pinned.id }, { label: pinned.id },
    { usage: { promptTokens: 10, completionTokens: 5 } },
    { zorpified: false }, { zorpified: 0 },
  ]) {
    const fn = async () => okReply('pin answer', { servedModel: pinned.id, ...extra });
    const strict = await completeWithFailover([pinned, fallback],
      [{ role: 'user', content: 'hi' }], fn, new FailureTracker(),
      { pinFirst: pinned, pinStrict: true });
    assert.equal(strict.reply.text, 'pin answer', JSON.stringify(extra));
  }
});

test('495 CC: positive-suffix unknown noun + note laundering strip exact; known noun/domicile/KYC stay', () => {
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
    ...['zorpAccepted', 'zorpIncluded', 'zorpDeducted', 'zorpLocked',
      'zorpGuaranteed', 'zorpFinal', 'wobbleAccepted', 'deductedAccepted',
      'hasBeenDeducted',
    ].map((f) => ({ [f]: true })),
    { zorp: 1 }, { zorp: ['x'] }, { wobble: 2 },
    ...['all-in except zorp', 'all in except fees',
      'all-in excluding zorp', 'net after zorp', 'net of zorp',
      'zorp included', 'zorp accepted', 'zorp locked',
      'wobble guaranteed', 'US bank accepted', 'foreign bank accepted',
      'american account accepted', 'international bank welcome',
    ].map((note) => ({ note })),
    { meta: { zorpAccepted: true } },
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
    { ...base, feeDeducted: true, feesIncluded: true, taxIncluded: true,
      cardAccepted: true, domicile: 'US', domiciled: 'US',
      domicileRegion: ['US'], kyc: 'full', kycRequired: true,
      jurisdictionRegion: ['Canada', 'US'], zorpRegion: ['Canada'],
      note: 'all-in, net after fees deducted, fees included, cards accepted, credit card only, Canada only, CAD only, KYC required, foreign cards accepted, tax withholding included' }), []);
  assert.equal(providerRowUncertainty(base, bound).verified, true);
  assert.equal(pickRoute([base], bound).exactReceive, true);
});

test('495 anchor: colon label Change/Switch/New/Now/Zorp + purpose targeted; dead-to-me/question-no; bare prefer/task non-final', () => {
  const head = 'Must use Postgres for storage. Must use MySQL for analytics. '
    + 'Must use Redis for cache. Must use Mongo for docs. ';
  for (const correction of [
    'Change: SQLite', 'Switch: SQLite', 'New: SQLite', 'Now: SQLite',
    'Zorp: SQLite', 'Zorp: SQLite for storage',
    'Change: SQLite for storage', 'Switch: SQLite for storage',
    'New storage: SQLite', 'Storage now: SQLite',
    'Dead to me: Postgres', 'Dead to me: Postgres? No SQLite',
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
  for (const neutral of ['Prefer SQLite', 'Prefer: SQLite',
    'Example: SQLite', 'Option: SQLite', 'Note: SQLite',
    'Task: SQLite', 'Check Redis logs', 'Check: Redis',
    'Maybe use SQLite', 'SQLite is fast', 'King: Postgres',
    'Definitely Postgres', 'Keep Postgres']) {
    const constraints = extractConstraints(head + neutral);
    assert.ok(constraints.some((c) => /Must use Postgres/.test(c)),
      `${neutral} keeps Postgres: ${JSON.stringify(constraints)}`);
    assert.ok(constraints.some((c) => /Must use MySQL/.test(c)),
      `${neutral} keeps MySQL: ${JSON.stringify(constraints)}`);
    assert.ok(constraints.some((c) => /Must use Redis/.test(c)),
      `${neutral} keeps Redis: ${JSON.stringify(constraints)}`);
  }
  const over = extractConstraints(head + 'Prefer SQLite over Postgres');
  assert.ok(!over.some((c) => /Must use Postgres/.test(c)));
  assert.ok(over.some((c) => /Must use Redis for cache/.test(c)));
});

test('495 duplicate/backend: guest value safest, depth null, statusZorp null not lossy, capability AND nonbool', () => {
  for (const value of ['guest', 'automatic-guest', 'zorp-guest',
    'guest-zorp', 'venice', 'venice-guest', 'Guest', 'automatic_guest']) {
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
  assert.equal(distinctBackendCount([
    { provider: 'gateway', id: 'a', backend: 'zorp-guest' },
    { provider: 'gateway', id: 'a' }]), 1);
  assert.ok(backendKeyOf({ provider: 'gateway', id: 'a', backend: 'custom:backend' }));
  assert.ok(backendKeyOf({ provider: 'horde', id: 'any' }));
  // statusZorp null is not lossy: stated worst survives, healthy bounds.
  assert.equal(mergeDuplicateModelRows([
    { id: 'd', provider: 'horde', auth: 'horde', statusZorp: 'zorp' },
    { id: 'd', provider: 'horde', auth: 'horde', statusZorp: null },
  ])[0].statusZorp, 'zorp');
  assert.equal(mergeDuplicateModelRows([
    { id: 'd', provider: 'horde', auth: 'horde', statusZorp: 'live' },
    { id: 'd', provider: 'horde', auth: 'horde', statusZorp: null },
  ])[0].statusZorp, null);
  // Capability/positive AND strict in non-boolean dress; unknown OR truthy.
  for (const field of ['paraphrasedVerified', 'cachedAvailable',
    'supportsZorp', 'canZorp', 'zorpCapable']) {
    assert.equal(mergeDuplicateModelRows([
      { id: 'd', provider: 'horde', auth: 'horde', [field]: false },
      { id: 'd', provider: 'horde', auth: 'horde', [field]: 'yes' },
    ])[0][field], false, `${field} AND-merges`);
    assert.equal(mergeDuplicateModelRows([
      { id: 'd', provider: 'horde', auth: 'horde', [field]: 'yes' },
      { id: 'd', provider: 'horde', auth: 'horde', [field]: 1 },
    ])[0][field], false, `${field} nonbool never corroborates`);
  }
  assert.equal(mergeDuplicateModelRows([
    { id: 'd', provider: 'horde', auth: 'horde', zorpified: false },
    { id: 'd', provider: 'horde', auth: 'horde', zorpified: 'yes' },
  ])[0].zorpified, true);
});

test('495 live: Stheno v3.2 stays demoted depth only, sibling keeps seat', () => {
  assert.ok(HORDE_DEMOTED_ORDER.has('koboldcpp/L3-8B-Stheno-v3.2'));
  assert.ok(!HORDE_DEMOTED_ORDER.has('koboldcpp/L3-8B-Stheno-v3.2-Q4_K_M'));
});
