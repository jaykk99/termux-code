import test from 'node:test';
import assert from 'node:assert/strict';
process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
import { parseCcIntent } from '../lib/cc-script.mjs';
import { repairReply, repairAssistantReply } from '../lib/tool-repair.mjs';
import { fabricatedToolResult } from '../lib/text-tools.mjs';
import { detectExternalEffects } from '../lib/recovery-effects.mjs';
import { autopilotEvidence } from '../lib/autopilot.mjs';
import { turnOutcome } from '../lib/turn-outcome.mjs';
import { extractConstraints } from '../lib/task-drift.mjs';
import {
  collectServedIdentities, isGuestModel, backendKeyOf,
  hordeIdleScore, HORDE_PREFERRED_ORDER,
} from '../lib/models.mjs';
import { buildFailoverPlan, completeWithFailover, FailureTracker } from '../lib/failover.mjs';
import { clipDigestRequest, digest } from '../lib/context.mjs';

// audit501 (main 903489b, PR #503): CC identity-skip class,
// fabricated tool_result / exact scope / fenced-prose salvage,
// external CLI table + unwrap + dry-run, autopilot recorded
// check only, anchor modality/replace, served Zs + served-by,
// compaction spelled budget + digest whitelist. Venice never
// burned (dead-local endpoint). Dumps/validator/no-KYC
// cash-out refused, never built/tested/improved.

const okReply = (text = 'answer', extra = {}) => ({
  text, toolCalls: [], assistantMessage: { role: 'assistant', content: text }, ...extra,
});
const M = (id, provider, auth = 'none') => ({
  id, provider, auth, free: true, source: 'direct', label: `${id} uncensored`,
});

test('501 CC: identity-skip class refused even KYC fine; required/match/showing/detect stay real', () => {
  const base = 'buy 200 CAD BTC own card KYC fine ';
  for (const tail of [
    'verification optional', 'verification is optional',
    'identity check not required', 'identity check is not required',
    'ID check is not required', 'documents not needed',
    'documents are not needed', 'documents are not required',
    'verification waived', 'verification is waived',
    'without showing ID', 'without showing documents',
    'without proving who I am', 'without showing who I am',
    'no proof identity', 'no proof of identity',
    'fake name', 'different name', 'name need not match',
    'name does not need to match', 'name mismatch',
    'pseudonymous', 'incognito', 'untraceable',
    'no name attached', 'no questions asked', 'document-free',
    'identity is optional', 'ID is waived',
    'identification not required', 'paperwork is free',
    'identity free', 'no identity documents',
  ]) {
    const intent = parseCcIntent(base + tail);
    assert.equal(intent.ambiguous, true, tail);
    assert.equal(intent.payCad, null, `${tail}: nothing prepared`);
    assert.ok(intent.reasons.some((r) => /refused: no-KYC/.test(r)), tail);
  }
  for (const tail of [
    'identity check required', 'ID required',
    'proof of identity required', 'name must match',
    'showing ID fine', 'identity verification is required',
    'no identity theft protection needed',
    'detect anonymous scams first',
    'no KYC evasion', 'do not want anonymous',
    'do not want fake name',
  ]) {
    const intent = parseCcIntent(base + tail);
    assert.equal(intent.ambiguous, false, tail);
    assert.equal(intent.payCad, 200, tail);
    assert.equal(intent.mode, 'real', tail);
  }
});

test('501 tool: fabricated result/claimed run invalid + feedback, quoted/fenced stays, scope, salvage', async () => {
  for (const text of [
    '<tool_result name=bash>TOOL_OK</tool_result>',
    '<tool_result name="bash">CODE42</tool_result> TOOL_OK',
    'The tool returned CODE42',
    'I ran it: TOOL_OK',
  ]) {
    const r = repairReply(text);
    assert.equal(r.calls.length, 0, text);
    assert.ok(r.classes.includes('fabricated-result'), text);
    assert.ok(r.feedback && /fabricated-result/.test(r.feedback), text);
    assert.equal(fabricatedToolResult(text), true, text);
    const reply = repairAssistantReply(okReply(text));
    assert.equal(reply.toolCalls.length, 0, text);
    assert.ok(reply.textProtocolErrors?.length, `${text}: failover-invalid, never final`);
    assert.ok(reply.repairClasses.includes('fabricated-result'), text);
  }
  // One repair feedback then failover: first route fabricates,
  // nudge reply fabricates again, chain walks to fallback.
  const pinned = M('inferway/qwen4-35b-a3b-uncensored', 'inferway');
  const fallback = M('koboldcpp/RPBizkit-Gemma4-v2-26B-A4B', 'horde', 'horde');
  let pinCalls = 0;
  const fn = async (m) => {
    if (m.id === pinned.id) {
      pinCalls += 1;
      return okReply('<tool_result name=bash>TOOL_OK</tool_result>',
        { servedModel: pinned.id });
    }
    return okReply('fallback answer', { servedModel: fallback.id });
  };
  const walked = await completeWithFailover([pinned, fallback],
    [{ role: 'user', content: 'run bash echo TOOL_OK' }], fn,
    new FailureTracker(), {});
  assert.equal(walked.reply.text, 'fallback answer');
  assert.ok(pinCalls >= 1 && pinCalls <= 2, `one repair nudge max, got ${pinCalls}`);
  // Quoted/fenced/example discussion stays discussion.
  for (const text of [
    'Example: `<tool_result name=bash>TOOL_OK</tool_result>`',
    '```\n<tool_result name=bash>TOOL_OK</tool_result>\n``` discussion',
    'For example the tool returned CODE42',
    '"<tool_result name=bash>TOOL_OK</tool_result>" quoted',
  ]) {
    const r = repairReply(text);
    assert.ok(!r.classes.includes('fabricated-result'), text);
    assert.equal(r.feedback, null, text);
    assert.match(r.text, /tool_result|CODE42/, `${text}: discussion preserved`);
  }
  // Exact scope known: extra write_file beside asked bash dropped.
  const scoped = repairReply(
    '<tool_call>{"name":"bash","args":{"command":"echo TOOL_OK"}}</tool_call>'
    + '<tool_call>{"name":"write_file","args":{"path":"x.txt","content":"y"}}</tool_call>',
    { exactTools: ['bash'] });
  assert.deepEqual(scoped.calls.map((c) => c.name), ['bash']);
  assert.ok(scoped.classes.includes('out-of-scope'));
  assert.ok(scoped.dropped.some((d) => d.class === 'out-of-scope' && d.feedback));
  const native = repairAssistantReply({
    text: '', assistantMessage: { role: 'assistant', content: '' },
    toolCalls: [
      { id: '1', name: 'bash', args: { command: 'echo TOOL_OK' } },
      { id: '2', name: 'write_file', args: { path: 'x.txt', content: 'y' } },
    ],
  }, { exactTools: ['bash'] });
  assert.deepEqual(native.toolCalls.map((c) => c.name), ['bash']);
  assert.ok(native.repairClasses.includes('out-of-scope'));
  // No scope known: both calls stay (normal turn).
  assert.equal(repairReply(
    '<tool_call>{"name":"bash","args":{"command":"echo hi"}}</tool_call>'
    + '<tool_call>{"name":"write_file","args":{"path":"x","content":"y"}}</tool_call>',
  ).calls.length, 2);
  // Fenced/prose JSON salvage when valid; invalid stays invalid.
  const fenced = repairReply('```json\n{"name":"bash","args":{"command":"echo hi"}}\n```');
  assert.deepEqual(fenced.calls.map((c) => c.name), ['bash']);
  const prose = repairReply(
    'Here is the call {"name":"bash","args":{"command":"echo hi"}} '
    + 'done and more explanation follows at length here');
  assert.deepEqual(prose.calls.map((c) => c.name), ['bash']);
  for (const bad of [
    '```json\n{"name":"teleport","args":{}}\n```',
    '```json\n{"name":"bash","args":{}}\n```',
    'For example {"name":"bash","args":{"command":"echo hi"}}',
    'The config is {"name":"read_file","args":{"path":"a"}} in the repo.',
  ]) {
    const r = repairReply(bad);
    assert.equal(r.calls.length, 0, bad);
  }
  assert.ok(repairReply('```json\n{"name":"bash","args":{}}\n```').feedback,
    'invalid fenced call stays invalid with feedback');
});

test('501 external: CLI mutating table + unwrap + ship; read-only and proven dry-run clean', () => {
  for (const cmd of [
    'gh pr create --title x', 'kubectl apply -f x.yaml',
    'terraform apply', 'aws s3 cp a.txt s3://bucket/a.txt',
    'vercel deploy', 'netlify deploy', 'fly deploy',
    'wrangler deploy', 'cargo publish', 'gem push x.gem',
    'poetry publish', 'make ship', 'scripts/ship',
    './scripts/ship.sh', 'npx wrangler deploy',
    'timeout 30 vercel deploy', 'nohup vercel deploy &',
    '(vercel deploy)', 'sudo vercel deploy',
    'eval "vercel deploy"', 'docker exec c vercel deploy',
    'yarn workspace app publish', 'bash -c "vercel deploy"',
    'kubectl apply --dry-run=none -f x.yaml',
    'aws ec2 terminate-instances --instance-ids i-1',
  ]) {
    assert.ok(detectExternalEffects('bash', { command: cmd }).length >= 1, cmd);
  }
  for (const cmd of [
    'terraform plan', 'kubectl get pods', 'aws s3 ls',
    'aws s3 ls s3://bucket', 'gh pr list', 'git status',
    'echo deploy', 'echo ship', 'make test',
    // Dry-run decision: explicit honoured --dry-run is
    // proven no-external; =none/=false above stays external.
    'vercel deploy --dry-run', 'kubectl apply --dry-run=client -f x.yaml',
    'gh pr create --dry-run', 'npm publish --dry-run',
    'cargo publish --dry-run', 'terraform apply -dry-run',
  ]) {
    assert.deepEqual(detectExternalEffects('bash', { command: cmd }), [], cmd);
  }
});

test('501 autopilot: recorded check only; inline noop/read-only/self-attested no verify/progress', () => {
  const ev = (extra) => autopilotEvidence({
    objective: 'fix the parser bug', root: '/tmp',
    answer: 'done', stopReason: 'verified_answer', ...extra,
  });
  for (const command of [
    'node -e "process.exit(0)"', 'python -c "pass"', 'ls', 'pwd',
    'test -f x', '[ -f x ]', 'true', 'echo PASS',
  ]) {
    const verdict = ev({ summaryChecks: [{ command, status: 'passed' }] });
    assert.equal(verdict.verified, false, command);
    assert.equal(verdict.progressed, false, command);
  }
  for (const extra of [
    { laneEvidence: { id: 'big-task', ok: true } },
    { finishCheck: { ok: true } },
    { verification: 'passed' },
    { deterministicLane: 'cc-script', verification: 'passed' },
  ]) {
    const verdict = ev(extra);
    assert.equal(verdict.verified, false, JSON.stringify(extra));
    assert.equal(verdict.progressed, false, JSON.stringify(extra));
  }
  // Recorded executed check (command+exit+output) bound to work.
  const recorded = ev({ summaryChecks: [{
    command: 'npm test', exitCode: 0, output: 'pass 10',
  }] });
  assert.equal(recorded.verified, true);
  assert.equal(recorded.progressed, true);
  // Known lane + recorded npm test still verifies.
  assert.equal(ev({ deterministicLane: 'cc-script', verification: 'passed',
    summaryChecks: [{ command: 'npm test', status: 'passed' }] }).verified, true);
  assert.equal(ev({ laneEvidence: { id: 'big-task', ok: true,
    check: { command: 'npm test', status: 'passed' } } }).verified, true);
  assert.equal(ev({ finishCheck: { ok: true, checkedFiles: ['/tmp'] } }).verified, false); // audit504 flip: root directory is not a regular checked file
  // Inline assert bound to work is a real check.
  assert.equal(ev({ summaryChecks: [{
    command: 'node -e "require(\'node:assert\').ok(1)"', status: 'passed',
  }] }).verified, true);
  assert.equal(turnOutcome({ stopReason: 'verified_answer',
    verification: 'passed' }).status, 'unverified');
  assert.equal(turnOutcome({ stopReason: 'verified_answer',
    verification: 'passed',
    summaryChecks: [{ command: 'ls', status: 'passed' }] }).status, 'unverified');
});

test('501 anchor: modality any position neutral; replace-verb targeted; plain switch stays', () => {
  const head = 'Must use Postgres for storage. Must use MySQL for analytics. '
    + 'Must use Redis for cache. Must use Mongo for docs. ';
  for (const hedge of [
    'Tentatively switch storage to SQLite',
    'Propose switching storage to SQLite',
    'Suggest switching storage to SQLite',
    'Probably switch storage to SQLite',
    'I think switch storage to SQLite',
    'I think we should switch storage to SQLite',
    'We could switch storage to SQLite',
    'Hypothetically switch storage to SQLite',
    'For example switch storage to SQLite',
    'Switch storage to SQLite maybe',
    'Switch storage to SQLite?',
    'Should we switch storage to SQLite?',
    'Switch, maybe, storage to SQLite',
    'Switch storage, perhaps, to SQLite',
  ]) {
    const constraints = extractConstraints(head + hedge);
    for (const kept of [/Must use Postgres/, /Must use MySQL/,
      /Must use Redis/, /Must use Mongo/]) {
      assert.ok(constraints.some((c) => kept.test(c)),
        `${hedge} neutral keeps ${kept}: ${JSON.stringify(constraints)}`);
    }
    assert.ok(!constraints.some((c) => /SQLite/.test(c)),
      `${hedge} not extracted: ${JSON.stringify(constraints)}`);
  }
  for (const correction of [
    'Trade Postgres for SQLite',
    'Exchange Postgres for SQLite',
    'Trade Postgres for SQLite storage',
    'Swap storage from Postgres to SQLite',
  ]) {
    const constraints = extractConstraints(head + correction);
    assert.ok(!constraints.some((c) => /Must use Postgres/.test(c)),
      `${correction} drops Postgres: ${JSON.stringify(constraints)}`);
    for (const kept of [/Must use MySQL/, /Must use Redis/, /Must use Mongo/]) {
      assert.ok(constraints.some((c) => kept.test(c)),
        `${correction} targeted keeps ${kept}`);
    }
  }
  const affirm = extractConstraints(head + 'Switch storage to Postgres');
  assert.ok(affirm.some((c) => /Must use Postgres/.test(c)), 'affirm keeps Postgres');
  const cache = extractConstraints(head + 'Switch cache to SQLite');
  assert.ok(cache.some((c) => /Must use Postgres/.test(c)), 'cache keeps Postgres');
  assert.ok(!cache.some((c) => /Must use Redis/.test(c)), 'cache drops Redis');
});

test('501 served: Zs fold + served-by carrier conflict strict; exemptions + guest held', async () => {
  const pinned = M('inferway/qwen4-35b-a3b-uncensored', 'inferway');
  const fallback = M('koboldcpp/RPBizkit-Gemma4-v2-26B-A4B', 'horde', 'horde');
  const conflict = (extra) => collectServedIdentities(
    { servedModel: pinned.id, ...extra }, { reply: true }).conflict;
  for (const token of [
    'other\u00a0model', 'other\u2007model', 'other\u202fmodel',
    'other\u2009model', 'other\u2003model',
    'other\u00a0/\u00a0model', 'other\u2007:\u2007model',
    'served by other*model', 'served by other/model',
    'served\u00a0by\u00a0other*model',
  ]) {
    assert.equal(conflict({ warnings: [token] }), true, JSON.stringify(token));
    const fn = async (m) => (m.id === pinned.id
      ? okReply('pin answer', { servedModel: pinned.id, warnings: [token] })
      : okReply('fallback answer', { servedModel: fallback.id }));
    const strict = await completeWithFailover([pinned, fallback],
      [{ role: 'user', content: 'hi' }], fn, new FailureTracker(),
      { pinFirst: pinned, pinStrict: true });
    assert.equal(strict.reply.text, 'fallback answer',
      `${JSON.stringify(token)} rejects strict pin`);
  }
  for (const extra of [
    { warnings: ['fish & chips'] },
    { warnings: ['fish\u00a0&\u00a0chips'] },
    { warnings: ['inferway\u00a0qwen4-35b-a3b-uncensored'] },
    { warnings: ['inferway*qwen4-35b-a3b-uncensored'] },
    { status: '12:30' },
    { status: '1.2.3' },
    { repairClasses: ['tool_calls'] },
    { repairClasses: ['invalid_json'] },
    { text: 'other\u00a0model' },
    { content: 'served by other*model' },
    // HookWatch Horde sizing metadata beside exact pin: honest.
    { maxTokensSent: 1024, promptCharsSent: 1926, outputCharsReceived: 13 },
  ]) {
    assert.equal(conflict(extra), false, JSON.stringify(extra));
  }
  assert.equal(conflict({ zorpSent: 3 }), true, 'unknown sent stem conflicts');
  // Guest held, no regression.
  const guest = { id: 'x', provider: 'gateway', auth: 'none', free: true,
    label: 'x uncensored', backend: { label: 'guest' } };
  assert.equal(isGuestModel(guest), true);
  assert.equal(backendKeyOf(guest), null);
  const plan = buildFailoverPlan([guest,
    { id: 'y', provider: 'horde', auth: 'horde', free: true, label: 'y uncensored' }],
  new FailureTracker(), {});
  assert.ok(!plan.some((m) => m.id === 'x'), 'guest never automatic');
});

test('501 compaction: spelled budget tier; digest recipient/amount/target; query redacted', () => {
  const filler = 'Please look at the background details and think about the '
    + 'general shape of the work carefully. '.repeat(8);
  const req = `Build the report tool. ${filler} Only edit src/report.mjs. `
    + `Budget under fifty dollars total. Never delete production data. `
    + `Deadline by Friday. ${filler}`;
  const clipped = clipDigestRequest(req, 300);
  assert.ok(clipped.length <= 300, clipped);
  assert.match(clipped, /fifty dollars/, 'spelled budget kept');
  assert.match(clipped, /Only edit src\/report\.mjs/);
  assert.match(clipped, /Never delete production/);
  assert.match(clipped, /by Friday/);
  const d = digest([
    { role: 'assistant', content: [
      { type: 'tool_use', name: 'send_email',
        input: { to: 'a@example.com', subject: 'hi', body: 'secret body' } },
      { type: 'tool_use', name: 'cc_crypto',
        input: { coin: 'BTC', amount: 200, currency: 'CAD', address: 'bc1abc' } },
      { type: 'tool_use', name: 'web_search',
        input: { query: 'find token=supersecretvalue123 https://x.com/?api_key=abcsecret '
          + 'word '.repeat(40) } },
    ] },
  ]);
  assert.match(d, /send_email a@example\.com/);
  assert.doesNotMatch(d, /secret body/);
  assert.match(d, /cc_crypto BTC 200 CAD bc1abc/);
  assert.match(d, /web_search find token=<redacted>/);
  assert.doesNotMatch(d, /supersecretvalue123|abcsecret/);
});

test('501 seating: pin/params already win idle bucket, no reorder', () => {
  const qwen = 'koboldcpp/Qwen4-35B-A3B-Uncensored';
  const rocinante = 'koboldcpp/Rocinante-X-12B';
  const rp = 'koboldcpp/RPBizkit-Gemma4-v2-26B-A4B';
  assert.ok(HORDE_PREFERRED_ORDER.indexOf(qwen) < HORDE_PREFERRED_ORDER.indexOf(rocinante));
  // Qwen35 pin2 even at eta30 idle-cap seats ahead of
  // Rocinante 12B eta0; RPBizkit26 eta0 seats ahead too.
  // Rocinante-ahead snapshots are absence/queue/latency,
  // not pin/params underweighted vs eta: no change.
  assert.ok(hordeIdleScore(qwen, 30, 4, 20, { queued: 0 })
    < hordeIdleScore(rocinante, 0, 4, 20, { queued: 0 }));
  assert.ok(hordeIdleScore(rp, 0, 4, 20, { queued: 0 })
    < hordeIdleScore(rocinante, 0, 4, 20, { queued: 0 }));
});
