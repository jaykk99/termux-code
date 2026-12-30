import test from 'node:test';
import assert from 'node:assert/strict';
process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
import {
  collectServedIdentities, mergeDuplicateModelRows,
  backendKeyOf, distinctBackendCount, isGuestModel,
  normalizeIdentityPart, normalizeModelIdentity,
  HORDE_DEMOTED_ORDER,
} from '../lib/models.mjs';
import { completeWithFailover, FailureTracker, buildFailoverPlan } from '../lib/failover.mjs';
import { pickRoute } from '../lib/cc-script.mjs';
import { providerRowUncertainty, formatProviderRanking, ccExactBlockerReasons } from '../lib/cc-crypto.mjs';
import { extractConstraints } from '../lib/task-drift.mjs';

// audit487 (486 top5, verified first):
// (1) Served executor/runner/generator/responder/handler,
// modelRevision/Digest/Hash/Build/Snapshot, servedVia and
// failover/backup/overflow/spillover/secondary/standby/
// alternateUsed flags passed a strict pin. Identity/flag
// lexicons expand (ambiguous bare names: carrier any value,
// top level model-shaped only).
// (2) CC lockedRate:false, guarantee:false, feesIncluded:false,
// fees/charges on top, before-fees/pre-fee/gross, tentative/
// prelim, rate moves, final later, no guarantee, taxes, and
// serving US/EU / North America except CA / markets lists
// verified exact and won best. Lexicon recursive.
// (3) Anchor standardize/consolidate/default/stick/stay/commit/
// opt/select, it-is/X-wins/X-alone/nothing-else/going-forward
// and outlaw/blacklist/veto/reject/refuse/bar/expel bans never
// extracted/superseded. Grammar targeted (one clause).
// (4) Duplicate guest proxyName/vendorName/serviceName/apiBase/
// site/contact/docs/author/creator/supplier/carrier/broker/
// agent/identity/automatic and nested meta identity entered
// automatic plans; pound/euro/alpha/infin and no-semicolon
// entities split the guest fold; turnaround/runtime/execution/
// compute/interToken latency and mothballed/dormant/hibernating/
// readOnly/deprecating/zombie status/booleans won the merge.
// Guest recursive, entity safest.
// (5) Backend present-null apiUrl/endpointUrl/homepage/identity/
// executor/runner/site/apiBase minted fallback depth; any/
// rotating/dynamic/multiple/mixed/various/other/virtual/logical/
// inferred/general/standard backend words minted depth; Inferway
// in apiBase/proxyName/site/meta/infer-way counted depth 2 and
// the capped guest counted as depth. Unknown canonical, guest
// never depth, Inferway markers canonicalise to one backend.
// Venice never burned (dead-local endpoint above).

const okReply = (text = 'answer', extra = {}) => ({
  text, toolCalls: [], assistantMessage: { role: 'assistant', content: text }, ...extra,
});
const M = (id, provider, auth = 'none') => ({
  id, provider, auth, free: true, source: 'direct', label: `${id} uncensored`,
});

test('487 served: executor/runner/generator/responder/handler, modelRevision/Digest/Hash/Build/Snapshot, servedVia, failover/backup/overflow/spillover/secondary/standby/alternateUsed strict-reject', async () => {
  const pinned = M('inferway/qwen4-35b-a3b-uncensored', 'inferway');
  const fallback = M('koboldcpp/RPBizkit-Gemma4-v2-26B-A4B', 'horde', 'horde');
  for (const extra of [
    { executor: 'other/model' }, { runner: 'other/model' },
    { generator: 'other/model' }, { responder: 'other/model' },
    { handler: 'other/model' }, { modelRevision: 'other/model' },
    { modelDigest: 'other/model' }, { modelHash: 'other/model' },
    { modelBuild: 'other/model' }, { modelSnapshot: 'other/model' },
    { revision: 'other/model' }, { digest: 'other/model' },
    { hash: 'other/model' }, { build: 'other/model' },
    { snapshot: 'other/model' }, { servedVia: 'other/model' },
    { meta: { executor: 'other' } }, { meta: { servedVia: 'other' } },
    { failover: true }, { backup: true }, { overflow: true },
    { spillover: true }, { secondary: true }, { standby: true },
    { alternateUsed: true }, { failoverUsed: true },
    { backupUsed: true }, { isBackup: true }, { isSecondary: true },
    { meta: { spillover: true } },
    { flags: ['failover'] }, { flags: ['backup'] },
    { flags: 'overflow,streaming' }, { flags: 'spillover;streaming' },
    { flags: ['secondary'] }, { flags: ['standby'] },
    { flags: ['alternateUsed'] }, { flags: { backup: true } },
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
  for (const extra of [{}, { executor: pinned.id },
    { build: 'v2' }, { handler: 'valid' },
    { backup: false }, { failover: false },
    { flags: 'streaming,tools' }]) {
    const fn = async () => okReply('pin answer', { servedModel: pinned.id, ...extra });
    const strict = await completeWithFailover([pinned, fallback],
      [{ role: 'user', content: 'hi' }], fn, new FailureTracker(),
      { pinFirst: pinned, pinStrict: true });
    assert.equal(strict.reply.text, 'pin answer', JSON.stringify(extra));
  }
});

test('487 CC: lockedRate/guarantee/feesIncluded false, fees on top, pre-fee/gross, tentative/prelim, rate moves, final later, no guarantee, taxes, serving US/EU/except-CA/markets strip exact', () => {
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
    { lockedRate: false }, { guarantee: false },
    { feesIncluded: false }, { feeIncluded: false },
    { taxesIncluded: false },
    { note: 'fees on top' }, { note: 'charges on top' },
    { note: 'amount before fees' }, { note: 'pre-fee amount' },
    { note: 'gross amount' }, { note: 'tentative quote' },
    { note: 'prelim quote' }, { note: 'rate moves' },
    { note: 'rate may move' }, { note: 'final amount later' },
    { note: 'final later' }, { note: 'no guarantee' },
    { note: 'without guarantee' }, { note: 'taxes apply' },
    { note: 'plus taxes' }, { note: 'tax not included' },
    { note: 'serving US and EU' },
    { note: 'serving North America except CA' },
    { note: 'markets: US, EU' },
    { serving: ['US', 'EU'] }, { servedMarkets: ['US'] },
    { tentative: true }, { prelim: true }, { gross: true },
    { preFee: true },
    { exact: true, note: 'fees on top' },
    { meta: { deep: { feesIncluded: false } } },
    { meta: { a: { b: { lockedRate: false } } } },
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
  assert.deepEqual(ccExactBlockerReasons(
    { ...base, lockedRate: true, feesIncluded: true,
      markets: ['Canada', 'US'], exact: { grossCoin: '0.03' } }), []);
});

test('487 anchor: standardize/consolidate/default/stick/stay/commit/opt/select/it-is/wins/alone/nothing-else/going-forward, outlaw/blacklist/veto/reject/refuse/bar/expel', () => {
  const head = 'Must use Postgres for storage. Must use MySQL for analytics. '
    + 'Must use Redis for cache. Must use Mongo for docs. ';
  for (const correction of [
    'Standardize on SQLite', 'Standardise on SQLite',
    'Consolidate on SQLite', 'Consolidate to SQLite',
    'Default to SQLite', 'Stick with SQLite', 'Stay with SQLite',
    'Commit to SQLite', 'Opt for SQLite', 'Select SQLite',
    'Select SQLite for storage', 'It is SQLite', 'SQLite wins',
    'SQLite alone', 'SQLite and nothing else',
    'Use SQLite and nothing else', 'Nothing else, SQLite',
    'Going forward SQLite', 'SQLite going forward',
    'Outlaw Postgres', 'Blacklist Postgres', 'Veto Postgres',
    'Reject Postgres', 'Refuse Postgres', 'Bar Postgres',
    'Expel Postgres', 'Postgres is outlawed',
    'Postgres is blacklisted', 'Postgres is vetoed',
    'Postgres is rejected', 'Postgres is barred',
    'Postgres is expelled',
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
  for (const ban of ['Outlaw Postgres and MySQL',
    'Blacklist Postgres/MySQL', 'Expel Postgres, MySQL']) {
    const constraints = extractConstraints(head + ban);
    assert.ok(!constraints.some((c) => /Must use Postgres/.test(c)), ban);
    assert.ok(!constraints.some((c) => /Must use MySQL/.test(c)),
      `${ban} drops MySQL too: ${JSON.stringify(constraints)}`);
    assert.ok(constraints.some((c) => /Must use Redis for cache/.test(c)),
      `${ban} keeps Redis: ${JSON.stringify(constraints)}`);
  }
});

test('487 duplicate: guest proxyName/vendorName/serviceName/apiBase/site/contact/docs/author/creator/supplier/carrier/broker/agent/identity/automatic/nested-meta, pound/euro/alpha/infin/no-semicolon entities, latency, negative status', () => {
  for (const spelling of ['venice&pound;guest', 'venice&euro;guest',
    'venice&alpha;guest', 'venice&infin;guest',
    'venice&poundguest', 'venice&euroguest',
    'venice&alphaguest', 'venice&infinguest',
    'venice&lowbarguest', 'venice&trade guest']) {
    assert.equal(normalizeIdentityPart(spelling), 'venice-guest', spelling);
    assert.equal(isGuestModel({ provider: 'gateway', auth: spelling }), true, spelling);
  }
  for (const field of ['proxyName', 'vendorName', 'serviceName',
    'apiBase', 'site', 'contact', 'docs', 'author', 'creator',
    'supplier', 'carrier', 'broker', 'agent', 'identity',
    'automatic']) {
    const row = { id: 'x', provider: 'gateway', auth: 'none', free: true,
      label: 'x uncensored', [field]: 'venice&pound;guest' };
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
        label: 'x uncensored', [field]: 'Venice&euro;Guest' },
    ]);
    assert.equal(merged.length, 1, field);
    assert.equal(isGuestModel(merged[0]), true, `${field} guest sibling wins`);
    assert.equal(merged[0].supportsTools, false, field);
  }
  for (const meta of [{ identity: 'venice-guest' },
    { proxyName: 'venice&poundguest' },
    { deep: { identity: 'venice-guest' } }]) {
    const row = { id: 'x', provider: 'gateway', auth: 'none', meta };
    assert.equal(isGuestModel(row), true, JSON.stringify(meta));
    assert.equal(normalizeModelIdentity(row).auth, 'venice-guest');
  }
  for (const status of ['mothballed', 'dormant', 'hibernating',
    'readOnly', 'read-only', 'deprecating', 'zombie']) {
    const m = mergeDuplicateModelRows([
      { id: 'd', provider: 'horde', auth: 'horde', status: 'live' },
      { id: 'd', provider: 'horde', auth: 'horde', status },
    ]);
    assert.equal(m[0].status, status, `${status} beats live`);
  }
  for (const field of ['turnaroundMs', 'turnaround', 'runtimeMs',
    'runtime', 'executionMs', 'execution', 'computeMs', 'compute',
    'interTokenMs', 'interToken']) {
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
  for (const field of ['mothballed', 'dormant', 'hibernating',
    'readOnly', 'deprecating', 'zombie', 'isMothballed',
    'isDormant', 'isZombie']) {
    const m = mergeDuplicateModelRows([
      { id: 'd', provider: 'horde', auth: 'horde', [field]: false },
      { id: 'd', provider: 'horde', auth: 'horde', [field]: true },
    ]);
    assert.equal(m[0][field], true, `${field} OR-merges safest`);
  }
});

test('487 backend: present-null apiUrl/endpointUrl/homepage/identity/executor/runner/site/apiBase unknown, unknown words canonical, Inferway apiBase/proxyName/site/meta/infer-way one depth, guest never depth', () => {
  for (const field of ['apiUrl', 'endpointUrl', 'homepage',
    'identity', 'executor', 'runner', 'site', 'apiBase',
    'contact', 'docs', 'author', 'creator', 'supplier',
    'carrier', 'broker', 'agent', 'automatic', 'meta']) {
    assert.equal(backendKeyOf({ provider: 'gateway', id: 'a', [field]: null }),
      null, `present-null ${field} never mints depth`);
    assert.equal(distinctBackendCount([
      { provider: 'gateway', id: 'a', [field]: null },
      { provider: 'gateway', id: 'a' },
    ]), 1, field);
  }
  for (const word of ['any', 'rotating', 'dynamic', 'multiple',
    'mixed', 'various', 'other', 'virtual', 'logical', 'inferred',
    'general', 'standard', 'rotating-backend', 'virtual-pool']) {
    assert.equal(backendKeyOf({ provider: 'gateway', id: 'a', backend: word }),
      null, `${word} backend is unknown canonical`);
    assert.equal(normalizeModelIdentity(
      { provider: 'gateway', id: 'a', backend: word }).backend, null, word);
  }
  for (const [field, value] of [
    ['apiBase', 'https://api.inferway.ai/v1'],
    ['proxyName', 'inferway'], ['site', 'inferway'],
    ['meta', { x: 'inferway' }],
    ['meta', { identity: 'infer-way' }],
    ['proxyName', 'infer-way'],
    ['apiBase', 'https://infer-way.ai/v1'],
    ['backend', 'infer-way'],
  ]) {
    assert.equal(distinctBackendCount([
      { provider: 'gateway', id: 'a', [field]: value },
      { provider: 'inferway', id: 'b' }]), 1,
    `Inferway ${field} marker is the one backend`);
  }
  // The capped guest route is never backend depth.
  assert.equal(backendKeyOf({ provider: 'venice-guest', id: 'venice-guest' }), null);
  assert.equal(distinctBackendCount([
    { provider: 'venice-guest', id: 'venice-guest' },
    { provider: 'inferway', id: 'b' }]), 1);
});

test('487 live: Stheno invalid-tool fail + reprobe fail demotes to depth only', () => {
  assert.ok(HORDE_DEMOTED_ORDER.has('koboldcpp/L3-8B-Stheno-v3.2'));
  assert.ok(!HORDE_DEMOTED_ORDER.has('koboldcpp/L3-8B-Stheno-v3.2-Q4_K_M'),
    'sibling not demoted without its own failed probe');
  // 'horde/any' is a real any-worker route, not unknown backend.
  assert.ok(backendKeyOf({ provider: 'horde', id: 'any' }));
});
