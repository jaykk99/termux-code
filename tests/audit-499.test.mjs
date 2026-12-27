import test from 'node:test';
import assert from 'node:assert/strict';
process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
import {
  collectServedIdentities, mergeDuplicateModelRows,
  backendKeyOf, isGuestModel, normalizeModelIdentity,
  HORDE_DEMOTED_ORDER,
} from '../lib/models.mjs';
import { completeWithFailover, FailureTracker, buildFailoverPlan } from '../lib/failover.mjs';
import { extractConstraints } from '../lib/task-drift.mjs';

// audit499 (main 892d29b, PR #501): served carrier punctuation
// (pipe/dot/@/#/~/underscore/semicolon/comma/plus/equals and
// percent forms, duplicate/leading/trailing/spaced slashes,
// unicode solidus, legacy %u exact token strict; URL/phrase/
// clock/version/repair-finish enums and the pin's own id in
// other punctuation exempt), served carrier fields (exact
// token as details/info/route/provider/trace/debug/output/
// completion/generation value strict; message/text/content/
// reasoning payload and output phrase exempt), guest label
// compound/prefixed/descriptive stems (any *Label = guest,
// plain Inferway label and venice+bearer+providerLabel Venice
// exempt), Inferway-label exemption scoped to registry
// Inferway provider/id (generic-row spoof is guest, venice-
// guest beside an Inferway label stays guest), anchor purpose
// 1-12 words / particles 0-3 at every site (9-word purpose,
// 3 particles; prefer/task/maybe/keep/affirm-same neutral).
// Venice never burned (dead-local endpoint).

const okReply = (text = 'answer', extra = {}) => ({
  text, toolCalls: [], assistantMessage: { role: 'assistant', content: text }, ...extra,
});
const M = (id, provider, auth = 'none') => ({
  id, provider, auth, free: true, source: 'direct', label: `${id} uncensored`,
});

test('499 served carrier punctuation: fold separators/spaced slashes strict; URL/phrase/clock/enum/pin-punctuation exempt', async () => {
  const pinned = M('inferway/qwen4-35b-a3b-uncensored', 'inferway');
  const fallback = M('koboldcpp/RPBizkit-Gemma4-v2-26B-A4B', 'horde', 'horde');
  const conflict = (extra) => collectServedIdentities(
    { servedModel: pinned.id, ...extra }, { reply: true }).conflict;
  const tokens = [
    'other|model', 'other.model', 'other@model', 'other#model',
    'other~model', 'other_model', 'other;model', 'other,model',
    'other+model', 'other=model', 'other%7Cmodel', 'other%40model',
    'other%23model', 'other%2Emodel', 'other//model',
    '/other/model', 'other/model/', 'other /model',
    'other/ model', 'other / model', 'other\u29f6model',
    'other%u2215model', 'other\\model', 'other%2Fmodel',
    'served: other / model', 'aphrodite/TheDrummer/Skyfall-31B-v4.2',
  ];
  for (const token of tokens) {
    for (const extra of [
      { warnings: [token] }, { status: token },
      { meta: { status: token } }, { repairClasses: [token] },
    ]) {
      assert.equal(conflict(extra), true, JSON.stringify(extra));
    }
    const fn = async (m) => (m.id === pinned.id
      ? okReply('pin answer', { servedModel: pinned.id, warnings: [token] })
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
    { warnings: ['inferway|qwen4-35b-a3b-uncensored'] },
    { warnings: ['inferway.qwen4-35b-a3b-uncensored'] },
    { warnings: ['inferway_qwen4-35b-a3b-uncensored'] },
    { warnings: ['inferway//qwen4-35b-a3b-uncensored'] },
    { status: '/inferway/qwen4-35b-a3b-uncensored' },
    { status: 'inferway / qwen4-35b-a3b-uncensored' },
    { summary: 'other|model uncensored' },
    { reasoning: 'other|model' },
    { status: '12:30' },
    { status: '12:30pm' },
    { status: '1.2.3' },
    { repairClasses: ['valid'] },
    { repairClasses: ['invalid-json'] },
    { repairClasses: ['invalid_json'] },
    { textProtocol: true, repaired: true, repairClasses: ['valid'] },
    { choices: [{ delta: { reasoning: 'The user wants me to call',
      content: 'TOOL_OK' }, finishReason: 'tool_calls' }] },
    // Dotted segment punctuation inside a real served id is
    // identity spelling, never folded into another identity.
    { warnings: ['koboldcpp/Judas-Uncensored-3.2-1B.Q8'] },
  ]) {
    if (extra.warnings?.[0]?.includes('Judas')) {
      assert.equal(collectServedIdentities(
        { servedModel: 'koboldcpp/Judas-Uncensored-3.2-1B.Q8', ...extra },
        { reply: true }).conflict, false, JSON.stringify(extra));
      continue;
    }
    assert.equal(conflict(extra), false, JSON.stringify(extra));
    const fn = async () => okReply('pin answer', { servedModel: pinned.id, ...extra });
    const strict = await completeWithFailover([pinned, fallback],
      [{ role: 'user', content: 'hi' }], fn, new FailureTracker(),
      { pinFirst: pinned, pinStrict: true });
    assert.equal(strict.reply.text, 'pin answer', JSON.stringify(extra));
  }
});

test('499 served carrier fields: exact token in structural carrier strict; payload/phrase exempt', async () => {
  const pinned = M('inferway/qwen4-35b-a3b-uncensored', 'inferway');
  const fallback = M('koboldcpp/RPBizkit-Gemma4-v2-26B-A4B', 'horde', 'horde');
  const conflict = (extra) => collectServedIdentities(
    { servedModel: pinned.id, ...extra }, { reply: true }).conflict;
  for (const field of ['details', 'info', 'route', 'provider',
    'trace', 'debug', 'output', 'completion', 'generation',
    'usage', 'envelope', 'context', 'host', 'backend', 'upstream',
    'routing', 'provenance', 'serving', 'runtime', 'outputs']) {
    assert.equal(conflict({ [field]: 'other/model' }), true, field);
    assert.equal(conflict({ [field]: 'other|model' }), true, `${field} punctuation`);
    const fn = async (m) => (m.id === pinned.id
      ? okReply('pin answer', { servedModel: pinned.id, [field]: 'other/model' })
      : okReply('fallback answer', { servedModel: fallback.id }));
    const strict = await completeWithFailover([pinned, fallback],
      [{ role: 'user', content: 'hi' }], fn, new FailureTracker(),
      { pinFirst: pinned, pinStrict: true });
    assert.equal(strict.reply.text, 'fallback answer',
      `reply ${field} must reject strict pin`);
  }
  for (const extra of [{},
    { message: 'other/model' },
    { text: 'other/model' },
    { content: 'other/model' },
    { reasoning: 'other/model' },
    { output: 'hello world, a/b testing' },
    { completion: 'TOOL_OK' },
    { generation: 'a phrase here' },
    { output: pinned.id },
    { provider: 'inferway' },
    { route: 'inferway' },
  ]) {
    assert.equal(conflict(extra), false, JSON.stringify(extra));
    const fn = async () => okReply('pin answer', { servedModel: pinned.id, ...extra });
    const strict = await completeWithFailover([pinned, fallback],
      [{ role: 'user', content: 'hi' }], fn, new FailureTracker(),
      { pinFirst: pinned, pinStrict: true });
    assert.equal(strict.reply.text, extra.text ?? 'pin answer',
      JSON.stringify(extra));
  }
});

test('499 guest label stems: any *Label = guest never automatic, depth null, sibling safest', () => {
  for (const field of ['backendNameLabel', 'xbackendLabel',
    'theBackendLabel', 'myBackendLabel', 'displayLabel',
    'nameLabel', 'titleLabel', 'textLabel', 'valueLabel',
    'infoLabel', 'detailLabel', 'descriptionLabel', 'descLabel',
    'backendLabel', 'routeLabel', 'providerLabel']) {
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
    assert.equal(backendKeyOf(merged[0]), null, `${field} merged no depth`);
    const plan = buildFailoverPlan([
      { id: 'x', provider: 'gateway', auth: 'none', free: true,
        label: 'x uncensored', [field]: 'guest' },
      { id: 'y', provider: 'horde', auth: 'horde', free: true, label: 'y uncensored' }],
    new FailureTracker(), {});
    assert.ok(!plan.some((m) => m.id === 'x'), `${field} guest never automatic`);
  }
  // Careful: plain Inferway descriptive label never demotes;
  // provider venice + bearer + providerLabel Venice is the
  // real Venice API route.
  assert.equal(isGuestModel({ id: 'qwen/qwen4-35b-a3b-uncensored',
    provider: 'inferway', auth: 'none',
    label: 'Qwen4 35B A3B Uncensored (Inferway guest)' }), false);
  assert.equal(isGuestModel({ id: 'plain-uncensored', provider: 'venice',
    auth: 'bearer', providerLabel: 'Venice', label: 'plain uncensored' }), false);
});

test('499 Inferway label exemption scoped to registry provider/id; spoof and venice-guest beside it stay guest', () => {
  for (const value of ['inferway guest', 'Inferway Guest (no key)']) {
    const row = { id: 'x', provider: 'gateway', auth: 'none', free: true,
      label: 'x uncensored', backendLabel: value };
    assert.equal(isGuestModel(row), true, `generic spoof ${value}`);
    assert.equal(backendKeyOf(row), null, `generic spoof ${value} no depth`);
    const plan = buildFailoverPlan([row,
      { id: 'y', provider: 'horde', auth: 'horde', free: true, label: 'y uncensored' }],
    new FailureTracker(), {});
    assert.ok(!plan.some((m) => m.id === 'x'), `spoof ${value} never automatic`);
  }
  // Registry Inferway provider and registry id keep the exemption.
  assert.equal(isGuestModel({ id: 'qwen/qwen4-35b-a3b-uncensored',
    provider: 'inferway', auth: 'none',
    providerLabel: 'Inferway Guest (no key)',
    label: 'Qwen4 35B A3B Uncensored (Inferway guest)' }), false);
  assert.equal(isGuestModel({ id: 'inferway/qwen3.8-27b-uncensored',
    provider: 'inferway', auth: 'none',
    providerLabel: 'Inferway Guest (no key)',
    label: 'Qwen3.8 27B Uncensored (Inferway guest, Qwen4 backend)' }), false);
  // Audit 500: exemption needs registry provider AND id
  // together; a registry id on a gateway row is guest.
  assert.equal(isGuestModel({ id: 'qwen/qwen4-35b-a3b-uncensored',
    provider: 'gateway', auth: 'none',
    providerLabel: 'Inferway Guest (no key)', label: 'x uncensored' }), true);
  // A bare Inferway label states no guest claim; it collapses
  // to the one Inferway backend, never extra depth.
  const bare = { id: 'x', provider: 'gateway', auth: 'none',
    label: 'x uncensored', backendLabel: 'inferway' };
  assert.equal(isGuestModel(bare), false);
  assert.equal(backendKeyOf(bare), 'inferway-qwen4-35b-a3b');
  // venice-guest identity beside an Inferway label stays guest.
  for (const extra of [{ provider: 'venice-guest' },
    { auth: 'venice-guest' }, { backend: 'venice-guest' }]) {
    assert.equal(isGuestModel({ id: 'x', provider: 'gateway', auth: 'none',
      label: 'x uncensored', backendLabel: 'Inferway Guest (no key)',
      ...extra }), true, JSON.stringify(extra));
  }
});

test('499 anchor: 9-word purpose and 3 particles targeted; affirm targeted, neutral/affirm-same keep', () => {
  const head = 'Must use Postgres for storage. Must use MySQL for analytics. '
    + 'Must use Redis for cache. Must use Mongo for docs. ';
  for (const correction of [
    'Switch our very primary production storage database system platform layer stack to SQLite',
    'Switch storage over back over to SQLite',
    'Switch over back over storage to SQLite',
    'Switch storage back over back to SQLite',
    'Switch our very primary production storage database system platform layer stack over back over to SQLite',
    'Switch over back over our very primary production storage database system platform layer stack to SQLite',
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
  for (const [correction, kept] of [
    ['Switch our very primary production storage database system platform layer stack to MySQL',
      /Must use MySQL for analytics/],
    ['Switch storage over back over to Redis', /Must use Redis for cache/],
  ]) {
    const constraints = extractConstraints(head + correction);
    assert.ok(!constraints.some((c) => /Must use Postgres/.test(c)),
      `${correction} supersedes purpose clause: ${JSON.stringify(constraints)}`);
    assert.ok(constraints.some((c) => kept.test(c)),
      `${correction} keeps affirmed thing: ${JSON.stringify(constraints)}`);
    assert.ok(constraints.some((c) => /Must use Mongo for docs/.test(c)),
      `${correction} keeps Mongo (targeted): ${JSON.stringify(constraints)}`);
  }
  for (const neutral of [
    'Switch our very primary production storage database system platform layer stack to Postgres',
    'Switch storage over back over to Postgres',
    'Prefer SQLite', 'Task: SQLite', 'Maybe use SQLite', 'Keep Postgres',
  ]) {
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

test('499 live: Stheno v3.2 stays demoted depth only, sibling keeps seat', () => {
  assert.ok(HORDE_DEMOTED_ORDER.has('koboldcpp/L3-8B-Stheno-v3.2'));
  assert.ok(!HORDE_DEMOTED_ORDER.has('koboldcpp/L3-8B-Stheno-v3.2-Q4_K_M'));
});
