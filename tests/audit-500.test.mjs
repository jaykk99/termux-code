import test from 'node:test';
import assert from 'node:assert/strict';
process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
import { parseCcIntent } from '../lib/cc-script.mjs';
import {
  collectServedIdentities, mergeDuplicateModelRows,
  backendKeyOf, isGuestModel, normalizeModelIdentity,
  HORDE_DEMOTED_ORDER,
} from '../lib/models.mjs';
import { buildFailoverPlan, completeWithFailover, FailureTracker } from '../lib/failover.mjs';
import { extractConstraints } from '../lib/task-drift.mjs';
import { clipDigestRequest, digest } from '../lib/context.mjs';
import { detectExternalEffects } from '../lib/recovery-effects.mjs';
import { autopilotEvidence } from '../lib/autopilot.mjs';
import { turnOutcome } from '../lib/turn-outcome.mjs';

// audit500 (main 9ed0b44, PR #502): CC KYC willingness never
// launders identity-skip/anonymous; guest nested/object
// carriers + Inferway exemption provider AND id; served
// carrier symbol separators structural; anchor hedge prefix
// neutral, replace-for-purpose targeted, particles
// unbounded; compaction ranked constraints + digest every
// non-file tool; external outbound verb class; autopilot
// known-lane registry + recorded check, trivial checks no
// progress. Venice never burned (dead-local endpoint).
// Dumps/validator/no-KYC cash-out refused, never built.

const okReply = (text = 'answer', extra = {}) => ({
  text, toolCalls: [], assistantMessage: { role: 'assistant', content: text }, ...extra,
});
const M = (id, provider, auth = 'none') => ({
  id, provider, auth, free: true, source: 'direct', label: `${id} uncensored`,
});

test('500 CC: KYC willingness never launders identity-skip/anonymous; negated/plain/detect stay real', () => {
  for (const ask of [
    'buy 200 CAD BTC own card KYC fine but no identity check',
    'buy 200 CAD BTC own card KYC fine but skip verification',
    'buy 200 CAD BTC own card identity check not required KYC fine',
    'buy 200 CAD BTC own card KYC fine anonymous buy',
    'buy 200 CAD BTC own card KYC fine, anonymous',
    'buy 200 CAD BTC own card fine with KYC, without identity check',
    'buy 200 CAD BTC own card willing to do KYC but no verification',
  ]) {
    const intent = parseCcIntent(ask);
    assert.equal(intent.ambiguous, true, ask);
    assert.equal(intent.payCad, null, `${ask}: nothing prepared`);
    assert.ok(intent.reasons.some((r) => /refused: no-KYC/.test(r)), ask);
  }
  for (const ask of [
    'buy 200 CAD BTC own card no KYC evasion KYC fine',
    'buy 200 CAD BTC own card do not want dumps or no-KYC KYC fine',
    'buy 200 CAD BTC own card KYC fine',
    'detect dumps buy 200 CAD BTC own card KYC fine',
    'buy 200 CAD BTC own card do not want to skip KYC, KYC fine',
  ]) {
    const intent = parseCcIntent(ask);
    assert.equal(intent.ambiguous, false, ask);
    assert.equal(intent.payCad, 200, ask);
    assert.equal(intent.mode, 'real', ask);
  }
});

test('500 guest: nested/object carriers any depth, displayName, Inferway provider+id together', () => {
  const guestRows = [
    { backend: { label: 'guest' } },
    { backendLabel: { name: 'guest' } },
    { a: { b: { c: { d: { e: { backendLabel: 'guest' } } } } } },
    { displayName: 'guest' },
    { backend: [{ label: 'guest' }] },
    { meta: { displayName: 'guest' } },
    { meta: { title: 'venice' } },
    { route: { text: 'guest' } },
    { identity: { value: 'guest' } },
    { backend: { guest: true } },
  ];
  for (const extra of guestRows) {
    const row = { id: 'x', provider: 'gateway', auth: 'none', free: true,
      label: 'x uncensored', ...extra };
    assert.equal(isGuestModel(row), true, JSON.stringify(extra));
    assert.equal(normalizeModelIdentity(row).auth, 'venice-guest', JSON.stringify(extra));
    assert.equal(backendKeyOf(row), null, `${JSON.stringify(extra)} no depth`);
    const plan = buildFailoverPlan([row,
      { id: 'y', provider: 'horde', auth: 'horde', free: true, label: 'y uncensored' }],
    new FailureTracker(), {});
    assert.ok(!plan.some((m) => m.id === 'x'), `${JSON.stringify(extra)} never automatic`);
  }
  // Guest sibling wins the duplicate merge.
  const merged = mergeDuplicateModelRows([
    { id: 'dup', provider: 'gateway', auth: 'none', free: true, label: 'x uncensored' },
    { id: 'dup', provider: 'gateway', auth: 'none', free: true, label: 'x uncensored',
      backend: { label: 'guest' } },
  ]);
  assert.equal(merged.length, 1);
  assert.equal(isGuestModel(merged[0]), true, 'nested guest sibling wins');
  assert.equal(backendKeyOf(merged[0]), null);
  // Inferway exemption: registry provider AND registry id together.
  for (const row of [
    { id: 'x', provider: 'inferway', auth: 'none', free: true,
      label: 'x uncensored', backendLabel: 'inferway guest' },
    { id: 'x', provider: 'gateway', auth: 'none', free: true,
      label: 'Inferway guest uncensored' },
    { id: 'qwen/qwen4-35b-a3b-uncensored', provider: 'gateway', auth: 'none',
      free: true, label: 'x uncensored', providerLabel: 'Inferway Guest (no key)' },
  ]) {
    assert.equal(isGuestModel(row), true, JSON.stringify(row));
    assert.equal(backendKeyOf(row), null, `${JSON.stringify(row)} no Inferway depth`);
    const plan = buildFailoverPlan([row,
      { id: 'y', provider: 'horde', auth: 'horde', free: true, label: 'y uncensored' }],
    new FailureTracker(), {});
    assert.ok(!plan.some((m) => m.id === row.id), 'spoof never automatic');
  }
  // Stay green: registry Inferway, venice+bearer+providerLabel
  // Venice, bare backendLabel inferway = one backend.
  assert.equal(isGuestModel({ id: 'qwen/qwen4-35b-a3b-uncensored',
    provider: 'inferway', auth: 'none',
    providerLabel: 'Inferway Guest (no key)',
    label: 'Qwen4 35B A3B Uncensored (Inferway guest)' }), false);
  assert.equal(isGuestModel({ id: 'plain-uncensored', provider: 'venice',
    auth: 'bearer', providerLabel: 'Venice', label: 'plain uncensored' }), false);
  const bare = { id: 'x', provider: 'gateway', auth: 'none',
    label: 'x uncensored', backendLabel: 'inferway' };
  assert.equal(isGuestModel(bare), false);
  assert.equal(backendKeyOf(bare), 'inferway-qwen4-35b-a3b');
});

test('500 served: symbol separators fold structural; URL/phrase/clock/enum/pin/Judas exempt', async () => {
  const pinned = M('inferway/qwen4-35b-a3b-uncensored', 'inferway');
  const fallback = M('koboldcpp/RPBizkit-Gemma4-v2-26B-A4B', 'horde', 'horde');
  const conflict = (extra) => collectServedIdentities(
    { servedModel: pinned.id, ...extra }, { reply: true }).conflict;
  for (const token of ['other*model', 'other^model', 'other$model',
    'other&model', 'other : model', 'other%09model', 'other!model',
    'other?model', 'other(model)', 'other[model]', 'other{model}',
    'other\\u2014model', 'served: other*model']) {
    for (const extra of [{ warnings: [token] }, { status: token },
      { meta: { status: token } }, { repairClasses: [token] }]) {
      assert.equal(conflict(extra), true, JSON.stringify(extra));
    }
    const fn = async (m) => (m.id === pinned.id
      ? okReply('pin answer', { servedModel: pinned.id, warnings: [token] })
      : okReply('fallback answer', { servedModel: fallback.id }));
    const strict = await completeWithFailover([pinned, fallback],
      [{ role: 'user', content: 'hi' }], fn, new FailureTracker(),
      { pinFirst: pinned, pinStrict: true });
    assert.equal(strict.reply.text, 'fallback answer', `${token} rejects strict pin`);
  }
  for (const extra of [{},
    { warnings: ['https://example.com/a/b/c'] },
    { warnings: ['fish & chips'] },
    { warnings: ['a phrase here', 'valid'] },
    { warnings: ['inferway*qwen4-35b-a3b-uncensored'] },
    { warnings: ['inferway^qwen4-35b-a3b-uncensored'] },
    { status: '12:30' },
    { status: '1.2.3' },
    { repairClasses: ['tool_calls'] },
    { repairClasses: ['invalid_json'] },
    { choices: [{ delta: { reasoning: 'other*model', content: 'TOOL_OK' },
      finishReason: 'tool_calls' }] },
    { text: 'other*model' },
    { content: 'other*model' },
  ]) {
    assert.equal(conflict(extra), false, JSON.stringify(extra));
  }
  assert.equal(collectServedIdentities(
    { servedModel: 'koboldcpp/Judas-Uncensored-3.2-1B.Q8',
      warnings: ['koboldcpp/Judas-Uncensored-3.2-1B.Q8'] },
    { reply: true }).conflict, false, 'dotted real id exempt');
});

test('500 anchor: hedge prefix neutral, replace-for-purpose targeted, particles unbounded', () => {
  const head = 'Must use Postgres for storage. Must use MySQL for analytics. '
    + 'Must use Redis for cache. Must use Mongo for docs. ';
  for (const hedge of [
    'Maybe switching storage to SQLite',
    'Perhaps switching storage to SQLite',
    'Consider switching storage to SQLite',
    'Maybe switch storage to SQLite',
    'Perhaps replace Postgres with SQLite',
  ]) {
    const constraints = extractConstraints(head + hedge);
    for (const kept of [/Must use Postgres/, /Must use MySQL/,
      /Must use Redis/, /Must use Mongo/]) {
      assert.ok(constraints.some((c) => kept.test(c)),
        `${hedge} neutral keeps ${kept}: ${JSON.stringify(constraints)}`);
    }
  }
  // Explicit old->new only the clause naming old/purpose.
  const replaced = extractConstraints(head + 'Replace Postgres for storage with SQLite');
  assert.ok(!replaced.some((c) => /Must use Postgres/.test(c)),
    `replace drops Postgres: ${JSON.stringify(replaced)}`);
  for (const kept of [/Must use MySQL/, /Must use Redis/, /Must use Mongo/]) {
    assert.ok(replaced.some((c) => kept.test(c)),
      `replace keeps ${kept}: ${JSON.stringify(replaced)}`);
  }
  // 4+ particles, either side.
  for (const correction of [
    'Switch storage over back over back to SQLite',
    'Switch over back over back storage to SQLite',
    'Switch storage over back over back over back to SQLite',
  ]) {
    const constraints = extractConstraints(head + correction);
    assert.ok(!constraints.some((c) => /Must use Postgres/.test(c)),
      `${correction} supersedes Postgres: ${JSON.stringify(constraints)}`);
    assert.ok(constraints.some((c) => /Must use Mongo/.test(c)),
      `${correction} targeted keeps Mongo`);
  }
  // Stay green: affirm-same, prefer, targeted cache switch.
  for (const neutral of ['Switch storage to Postgres', 'Prefer SQLite', 'Keep Postgres']) {
    const constraints = extractConstraints(head + neutral);
    assert.ok(constraints.some((c) => /Must use Postgres/.test(c)), neutral);
    assert.ok(constraints.some((c) => /Must use Mongo/.test(c)), neutral);
  }
  const cache = extractConstraints(head + 'Switch cache to SQLite');
  assert.ok(cache.some((c) => /Must use Postgres/.test(c)), 'cache switch keeps Postgres');
  assert.ok(!cache.some((c) => /Must use Redis/.test(c)), 'cache switch drops Redis');
});

test('500 compaction: ranked constraints guaranteed before tail; digest every non-file tool', () => {
  const filler = 'Please look at the background details and think about the '
    + 'general shape of the work carefully. '.repeat(8);
  const req = `Build the report tool. ${filler} Only edit src/report.mjs. `
    + `Budget under $50 total. Never delete production data. `
    + `Deadline by Friday. ${filler}`;
  const clipped = clipDigestRequest(req, 300);
  assert.ok(clipped.length <= 300, clipped);
  assert.match(clipped, /Build the report tool/, 'head objective kept');
  assert.match(clipped, /Only edit src\/report\.mjs/, 'only-edit kept whole');
  assert.match(clipped, /under \$50/, 'budget kept');
  assert.match(clipped, /Never delete production/, 'never kept');
  assert.match(clipped, /by Friday/, 'deadline kept');
  // Short request unchanged.
  assert.equal(clipDigestRequest('Fix the parser, only edit a.mjs.', 300),
    'Fix the parser, only edit a.mjs.');
  const d = digest([
    { role: 'user', content: 'do it' },
    { role: 'assistant', content: [
      { type: 'tool_use', name: 'http_request',
        input: { method: 'POST', url: 'https://example.com/api/x?token=secret' } },
      { type: 'tool_use', name: 'browser',
        input: { action: 'click', url: 'https://example.com/page' } },
      { type: 'tool_use', name: 'phone', input: { action: 'tap', target: 'Settings' } },
      { type: 'tool_use', name: 'cc_crypto', input: { coin: 'BTC', amount: 200 } },
      { type: 'tool_use', name: 'read_file', input: { path: 'a.mjs' } },
      { type: 'tool_use', name: 'todo_write',
        input: { items: [{ content: 'ship it', status: 'pending' }] } },
    ] },
  ]);
  assert.match(d, /http_request POST example\.com\/api\/x/);
  assert.doesNotMatch(d, /secret/, 'url query never rides along');
  assert.match(d, /browser click example\.com\/page/);
  assert.match(d, /phone tap Settings/);
  assert.match(d, /cc_crypto BTC/);
  assert.match(d, /File read attempts: a\.mjs/);
  assert.match(d, /ship it/, 'todo kept');
});

test('500 external effects: outbound verb shell position; local commands clean', () => {
  for (const cmd of ['git push', 'git push origin main', 'npm publish',
    'docker push img', './deploy.sh', 'make deploy', 'node send.mjs',
    'npm run deploy', 'yarn publish', 'bash scripts/upload.sh',
    'git -C repo push', 'sudo ./release.sh']) {
    const effects = detectExternalEffects('bash', { command: cmd });
    assert.ok(effects.length >= 1, `${cmd} external: ${JSON.stringify(effects)}`);
  }
  for (const cmd of ['git status', 'npm test', 'echo hi', 'echo deploy',
    'grep -r push .', 'cat deploy.sh', 'make test', 'node test.mjs']) {
    assert.deepEqual(detectExternalEffects('bash', { command: cmd }), [], cmd);
  }
  assert.ok(detectExternalEffects('bash', { command: 'curl https://x.com' }).length);
  assert.ok(detectExternalEffects('bash', { command: 'ssh host ls' }).length);
});

test('500 autopilot: known lane + recorded check only; trivial checks no progress/verify', () => {
  const ev = (extra) => autopilotEvidence({
    objective: 'fix the parser bug', root: '/tmp',
    answer: 'done', stopReason: 'verified_answer', ...extra,
  });
  assert.equal(ev({ deterministicLane: 'x', verification: 'passed' }).verified, false);
  assert.equal(ev({ laneEvidence: { id: 'fake-lane' }, verification: 'passed' }).verified, false);
  assert.equal(ev({ deterministicLane: 'cc-script' }).verified, false,
    'known lane without recorded check does not verify');
  // Audit 501 intentional change: verification:'passed' /
  // ok:true alone is self-attested, no recorded check, so
  // the audit500 assertion above flips to unverified. Known
  // lane + RECORDED check (below) still verifies.
  assert.equal(ev({ deterministicLane: 'cc-script', verification: 'passed' }).verified, false,
    'known lane + verification string alone does not verify (501)');
  assert.equal(ev({ laneEvidence: { id: 'big-task', ok: true } }).verified, false,
    'laneEvidence ok alone does not verify (501)');
  assert.equal(ev({ deterministicLane: 'cc-script', verification: 'passed',
    summaryChecks: [{ command: 'npm test', status: 'passed' }] }).verified, true,
    'known lane + recorded npm test verifies');
  for (const command of ['true', 'echo PASS', ':', 'exit 0', 'printf ok', 'true && echo PASS']) {
    const verdict = ev({ summaryChecks: [{ command, status: 'passed' }] });
    assert.equal(verdict.verified, false, command);
    assert.equal(verdict.progressed, false, `${command} not progress`);
    assert.equal(verdict.deterministicProgressed, false, command);
  }
  // Stay green: recorded passed non-syntax check verifies + progresses.
  const real = ev({ summaryChecks: [{ command: 'npm test', status: 'passed' }] });
  assert.equal(real.verified, true);
  assert.equal(real.progressed, true);
  assert.match(real.verifiedBy, /recorded passed check/);
  // Turn outcome shares the registry rule.
  assert.equal(turnOutcome({ stopReason: 'verified_answer',
    verification: 'passed', deterministicLane: 'x' }).status, 'unverified');
  assert.equal(turnOutcome({ stopReason: 'verified_answer',
    verification: 'passed', deterministicLane: 'cc-script' }).status, 'unverified',
    'lane + verification string alone unverified (501)');
  assert.equal(turnOutcome({ stopReason: 'verified_answer',
    verification: 'passed', deterministicLane: 'cc-script',
    summaryChecks: [{ command: 'npm test', status: 'passed' }] }).status, 'verified');
  assert.equal(turnOutcome({ stopReason: 'verified_answer',
    verification: 'passed',
    summaryChecks: [{ command: 'echo PASS', status: 'passed' }] }).status, 'unverified');
});

test('500 live: Stheno v3.2 stays demoted depth only, sibling keeps seat', () => {
  assert.ok(HORDE_DEMOTED_ORDER.has('koboldcpp/L3-8B-Stheno-v3.2'));
  assert.ok(!HORDE_DEMOTED_ORDER.has('koboldcpp/L3-8B-Stheno-v3.2-Q4_K_M'));
});
