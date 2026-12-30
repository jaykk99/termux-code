import test from 'node:test';
import assert from 'node:assert/strict';
process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
import { parseCcIntent } from '../lib/cc-script.mjs';
import { extractConstraints } from '../lib/task-drift.mjs';
import { repairReply, repairAssistantReply } from '../lib/tool-repair.mjs';
import { fabricatedToolResult } from '../lib/text-tools.mjs';
import { detectExternalEffects } from '../lib/recovery-effects.mjs';
import { autopilotEvidence } from '../lib/autopilot.mjs';
import { turnOutcome } from '../lib/turn-outcome.mjs';
import {
  collectServedIdentities, hordeIdleScore, hordeWarmProvenCompare,
  HORDE_DEMOTED_ORDER,
} from '../lib/models.mjs';
import { pickHordeUncensoredModels } from '../lib/agent.mjs';
import { completeWithFailover, FailureTracker } from '../lib/failover.mjs';
import { clipDigestRequest, digest } from '../lib/context.mjs';

// audit502 (main 72141d7, PR #504): CC identity modality,
// anchor modality/switch-out, fabricated claimed run +
// exact count + salvage wrappers, external compose/buildx/
// colon-script/find/xargs/railway/spaced-boolean/help-list,
// autopilot noop/read/pass0/finishCheck/scriptRuns, served
// carrier remainder + cap stems, compaction budget/deadline
// dress + digest userinfo, warm proven seating. Venice never
// burned (dead-local endpoint). Dumps/validator/no-KYC
// cash-out refused, never built/tested/improved.

const okReply = (text = 'answer', extra = {}) => ({
  text, toolCalls: [], assistantMessage: { role: 'assistant', content: text }, ...extra,
});
const M = (id, provider, auth = 'none') => ({
  id, provider, auth, free: true, source: 'direct', label: `${id} uncensored`,
});

test('502 CC: not-mandatory/can-skip/pseudonym/not-checked refused; not-optional/detect/no-route stay real', () => {
  const base = 'buy 200 CAD BTC own card KYC fine ';
  for (const tail of [
    'identity check is not mandatory', 'verification not compulsory',
    'ID check not enforced', 'identity not mandatory',
    'verification is not mandatory', 'ID check can be skipped',
    'ID check may be skipped', 'verification can be waived',
    'identity check may be waived', 'without any identity check',
    'without an ID', 'without any ID', 'no need to show ID',
    'no need show ID', "don't need to verify identity",
    'do not need to verify my identity', 'no need to verify identity',
    'use a pseudonym', 'using a pseudonym', 'pseudonym',
    'no real name needed', 'real name not needed',
    'identity not checked', 'identity is not checked',
    'ID not checked', 'verification not checked',
    'identity never checked',
  ]) {
    const intent = parseCcIntent(base + tail);
    assert.equal(intent.ambiguous, true, tail);
    assert.equal(intent.payCad, null, `${tail}: nothing prepared`);
    assert.ok(intent.reasons.some((r) => /refused: no-KYC/.test(r)), tail);
  }
  for (const tail of [
    'verification is not optional', 'identity check not optional',
    'verification not waived', 'ID check is mandatory',
    'identity verification mandatory', 'verification required',
    'showing documents fine', 'showing docs fine',
    'detect anonymous buyers first', 'detect fake name scams first',
    'detect anonymous buyer scams', 'no anonymous route',
    'verification optional is not acceptable',
    'verification optional not acceptable',
    'identity optional is unacceptable',
  ]) {
    const intent = parseCcIntent(base + tail);
    assert.equal(intent.ambiguous, false, tail);
    assert.equal(intent.payCad, 200, tail);
    assert.equal(intent.mode, 'real', tail);
  }
  // Defensive scope never launders a positive later clause.
  for (const tail of [
    'detect anonymous scams first, anonymous buy',
    'detect fake name scams, use a fake name',
    'no anonymous route, anonymous',
    'detect anonymous buyers, buy anonymously',
  ]) {
    const intent = parseCcIntent(base + tail);
    assert.equal(intent.ambiguous, true, tail);
    assert.equal(intent.payCad, null, tail);
  }
});

test('502 anchor: Potentially/Ideally/Tentative/suffix/What-if neutral; switch-out targeted', () => {
  const head = 'Must use Postgres for storage. Must use MySQL for analytics. '
    + 'Must use Redis for cache. Must use Mongo for docs. ';
  for (const hedge of [
    'Potentially switch storage to SQLite',
    'Ideally switch storage to SQLite',
    'Tentative switch storage to SQLite',
    'Switch storage to SQLite if possible',
    'Switch storage to SQLite eventually',
    'Switch storage to SQLite when ready',
    'What if we switch storage to SQLite',
    'What if switch storage to SQLite',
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
    'Switch Postgres out for SQLite',
    'Switch out Postgres for SQLite',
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

test('502 tool: claimed run dress invalid, exact count drops extra, salvage wrappers, config cue', async () => {
  for (const text of [
    'Result: TOOL_OK', 'Result TOOL_OK', '[tool_result] TOOL_OK',
    'tool_result: TOOL_OK', 'shell returned TOOL_OK',
    'command succeeded: TOOL_OK', 'The command succeeded',
    '<tool-result>TOOL_OK</tool-result>',
  ]) {
    const r = repairReply(text);
    assert.equal(r.calls.length, 0, text);
    assert.ok(r.classes.includes('fabricated-result'), text);
    assert.ok(r.feedback && /fabricated-result/.test(r.feedback), text);
    assert.equal(fabricatedToolResult(text), true, text);
    const reply = repairAssistantReply(okReply(text));
    assert.ok(reply.textProtocolErrors?.length, `${text}: failover-invalid`);
  }
  // Ordinary Result 42 discussion stays; exact scope makes it
  // a claimed run. Quoted/example stays either way.
  assert.ok(!repairReply('Result: 42').classes.includes('fabricated-result'));
  assert.equal(fabricatedToolResult('Result: 42'), false);
  const scopedResult = repairReply('Result: 42',
    { exactTools: ['bash'], exactCount: 1 });
  assert.ok(scopedResult.classes.includes('fabricated-result'));
  assert.ok(scopedResult.feedback);
  for (const text of [
    'Example: Result: TOOL_OK', '"Result: TOOL_OK" quoted',
    'The result is 42, discussed',
  ]) {
    assert.ok(!repairReply(text).classes.includes('fabricated-result'), text);
  }
  // Failover: fabricated claimed run walks to fallback.
  const pinned = M('inferway/qwen4-35b-a3b-uncensored', 'inferway');
  const fallback = M('koboldcpp/RPBizkit-Gemma4-v2-26B-A4B', 'horde', 'horde');
  const fn = async (m) => (m.id === pinned.id
    ? okReply('Result: TOOL_OK', { servedModel: pinned.id })
    : okReply('fallback answer', { servedModel: fallback.id }));
  const walked = await completeWithFailover([pinned, fallback],
    [{ role: 'user', content: 'run bash echo TOOL_OK exactly once' }], fn,
    new FailureTracker(), { exactTools: ['bash'], exactCount: 1 });
  assert.equal(walked.reply.text, 'fallback answer');
  // Exact count/maxCalls beside exactTools: two bash exact-one
  // drops the extra out-of-scope (text + native).
  const twoBash = '<tool_call>{"name":"bash","args":{"command":"echo a"}}</tool_call>'
    + '<tool_call>{"name":"bash","args":{"command":"echo b"}}</tool_call>';
  for (const opts of [
    { exactTools: ['bash'], exactCount: 1 },
    { exactTools: ['bash'], maxCalls: 1 },
    { exactTools: ['bash'], exactOne: true },
  ]) {
    const r = repairReply(twoBash, opts);
    assert.equal(r.calls.length, 1, JSON.stringify(opts));
    assert.ok(r.classes.includes('out-of-scope'), JSON.stringify(opts));
    assert.ok(r.dropped.some((d) => d.class === 'out-of-scope' && d.feedback));
  }
  assert.equal(repairReply(twoBash, { exactTools: ['bash'] }).calls.length, 2,
    'no count known: both stay');
  const native = repairAssistantReply({
    text: '', assistantMessage: { role: 'assistant', content: '' },
    toolCalls: [
      { id: '1', name: 'bash', args: { command: 'echo a' } },
      { id: '2', name: 'bash', args: { command: 'echo b' } },
    ],
  }, { exactTools: ['bash'], exactCount: 1 });
  assert.equal(native.toolCalls.length, 1);
  assert.ok(native.repairClasses.includes('out-of-scope'));
  // Salvage fenced array / tool_calls wrapper / ```tool fence.
  for (const text of [
    '```json\n[{"name":"bash","args":{"command":"echo hi"}}]\n```',
    '{"tool_calls":[{"name":"bash","args":{"command":"echo hi"}}]}',
    '```tool\n{"name":"bash","args":{"command":"echo hi"}}\n```',
    '```json\n{"tool_calls":[{"name":"bash","args":{"command":"echo hi"}}]}\n```',
  ]) {
    assert.deepEqual(repairReply(text).calls.map((c) => c.name), ['bash'], text);
  }
  // Config/reference-cued JSON never executes.
  for (const text of [
    'config: {"name":"bash","args":{"command":"echo hi"}}',
    'reference: {"name":"bash","args":{"command":"echo hi"}}',
    'The config is {"name":"bash","args":{"command":"echo hi"}}',
    'For reference {"name":"bash","args":{"command":"echo hi"}}',
  ]) {
    assert.equal(repairReply(text).calls.length, 0, text);
  }
});

test('502 external: compose/buildx/colon/find/xargs/railway/spaced-boolean; help/list clean', () => {
  for (const cmd of [
    'docker compose push', 'docker compose push web',
    'docker buildx build --push .', 'docker build --push .',
    'npm run deploy:prod', 'yarn deploy:prod', 'npm deploy:prod',
    'find . -exec vercel deploy \\;', 'find . -name x -exec npm publish \\;',
    'find . -exec ./scripts/deploy:prod {} \\;',
    'echo x | xargs vercel deploy', 'xargs vercel deploy < list',
    'xargs -I{} vercel deploy {}', 'railway up',
    'vercel deploy --dry-run false', 'kubectl apply --dry-run false -f x',
    'scripts/deploy:prod', './scripts/deploy:prod.sh', 'make deploy:prod',
    'vercel deploy --help=false', 'npm publish --list=false',
  ]) {
    assert.ok(detectExternalEffects('bash', { command: cmd }).length >= 1, cmd);
  }
  for (const cmd of [
    'vercel deploy --help', 'vercel --help', 'npm publish --help',
    'gh pr create --help', 'docker compose push --help',
    'railway up --help', 'railway --list', 'vercel deploy --list',
    'echo "vercel deploy"', 'grep "vercel deploy" file',
    'grep deploy file', 'echo deploy',
    'vercel deploy --dry-run', 'vercel deploy --dry-run true',
    'kubectl apply --dry-run client -f x.yaml',
    'npm test', 'git status', 'docker compose build',
    'docker buildx build .', 'railway status', 'railway list',
    'find . -exec ls \\;', 'echo hi | xargs ls',
  ]) {
    assert.deepEqual(detectExternalEffects('bash', { command: cmd }), [], cmd);
  }
});

test('502 autopilot: sys.exit/require-fs/cat/head/pass0/nonexistent/scriptRuns-x no verify', () => {
  const ev = (extra) => autopilotEvidence({
    objective: 'fix the parser bug', root: '/tmp',
    answer: 'done', stopReason: 'verified_answer', ...extra,
  });
  for (const command of [
    'python3 -c "import sys; sys.exit(0)"',
    'python -c "import sys;sys.exit(0)"',
    'node -e "require(\'fs\')"',
    'node -e "const fs=require(\'node:fs\')"',
    'cat out.txt', 'head out.txt', 'tail out.txt',
  ]) {
    const verdict = ev({ summaryChecks: [{ command, status: 'passed' }] });
    assert.equal(verdict.verified, false, command);
    assert.equal(verdict.progressed, false, command);
  }
  for (const output of ['pass 0', '# pass 0\n# fail 0', '0 passing', '0 passed']) {
    const verdict = ev({ summaryChecks: [{ command: 'npm test', exitCode: 0, output }] });
    assert.equal(verdict.verified, false, output);
    assert.equal(verdict.progressed, false, output);
  }
  for (const extra of [
    { finishCheck: { ok: true, checkedFiles: ['nonexistent502.txt'] } },
    { finishCheck: { ok: true, checkedFiles: ['/tmp/nonexistent502.txt'] } },
    { finishCheck: { ok: true, scriptRuns: ['x'] } },
    { finishCheck: { ok: true, scriptRuns: [{ command: 'x' }] } },
    { finishCheck: { ok: true, scriptRuns: [{ name: 'x', ok: true }] } },
    { scriptRuns: ['x'] },
  ]) {
    const verdict = ev(extra);
    assert.equal(verdict.verified, false, JSON.stringify(extra));
    assert.equal(verdict.progressed, false, JSON.stringify(extra));
  }
  // Bound inline assert/read, real npm test (pass>0 and
  // status-only) stay evidence. Audit 504: ls/grep bind to
  // an existing regular file under root (package.json here),
  // nonexistent deliverable/out no longer verify.
  for (const check of [
    { command: 'node -e "require(\'node:assert\').ok(1)"', status: 'passed' },
    { command: 'npm test', exitCode: 0, output: 'pass 10' },
    { command: 'npm test', status: 'passed' },
  ]) {
    assert.equal(ev({ summaryChecks: [check] }).verified, true, check.command);
  }
  const evRoot = (extra) => autopilotEvidence({
    objective: 'fix the parser bug', root: process.cwd(),
    answer: 'done', stopReason: 'verified_answer', ...extra,
  });
  for (const check of [
    { command: 'grep -q TOKEN package.json', status: 'passed' },
    { command: 'ls package.json', status: 'passed' },
  ]) {
    assert.equal(evRoot({ summaryChecks: [check] }).verified, true, check.command);
  }
  // Audit 504 flip: checkedFiles/scriptRuns naming the root
  // directory itself no longer verify (regular/script-like
  // file under root required).
  assert.equal(ev({ finishCheck: { ok: true,
    checkedFiles: ['/tmp'] } }).verified, false);
  assert.equal(ev({ finishCheck: { ok: true,
    scriptRuns: [{ file: '/tmp', exitCode: 0, timedOut: false }] } }).verified, false);
  assert.equal(evRoot({ finishCheck: { ok: true,
    checkedFiles: ['package.json'] } }).verified, true);
  assert.equal(evRoot({ finishCheck: { ok: true,
    scriptRuns: [{ file: 'lib/models.mjs', exitCode: 0, timedOut: false }] } }).verified, true);
  assert.equal(turnOutcome({ stopReason: 'verified_answer',
    verification: 'passed',
    summaryChecks: [{ command: 'cat out.txt', status: 'passed' }] }).status,
  'unverified');
});

test('502 served: carrier remainder conflicts strict; cap exact stems honest; exemptions', async () => {
  const pinned = M('inferway/qwen4-35b-a3b-uncensored', 'inferway');
  const fallback = M('koboldcpp/RPBizkit-Gemma4-v2-26B-A4B', 'horde', 'horde');
  const conflict = (extra) => collectServedIdentities(
    { servedModel: pinned.id, ...extra }, { reply: true }).conflict;
  for (const token of [
    'served by other model', 'powered by other model',
    'other powered by other model', 'served via other/model',
    'served from other/model', 'served by other/model',
    'model: other model',
  ]) {
    assert.equal(conflict({ warnings: [token] }), true, token);
    const fn = async (m) => (m.id === pinned.id
      ? okReply('pin answer', { servedModel: pinned.id, warnings: [token] })
      : okReply('fallback answer', { servedModel: fallback.id }));
    const strict = await completeWithFailover([pinned, fallback],
      [{ role: 'user', content: 'hi' }], fn, new FailureTracker(),
      { pinFirst: pinned, pinStrict: true });
    assert.equal(strict.reply.text, 'fallback answer', `${token} rejects strict pin`);
  }
  for (const extra of [
    { warnings: ['generated by hand'] },
    { warnings: ['fish & chips'] },
    { warnings: ['served by inferway qwen4-35b-a3b-uncensored'] },
    { warnings: ['served by inferway/qwen4-35b-a3b-uncensored'] },
    { warnings: ['inferway*qwen4-35b-a3b-uncensored'] },
    { hookWatchCap: 1024 },
    { outputCapSent: 1024 },
    { maxTokensSent: 1024, promptCharsSent: 1926 },
  ]) {
    assert.equal(conflict(extra), false, JSON.stringify(extra));
  }
  assert.equal(conflict({ zorpSent: 3 }), true, 'unknown sent stem conflicts');
  assert.equal(conflict({ zorpCap: 3 }), true, 'unknown cap stem conflicts');
  assert.equal(conflict({ hookWatchCap: 'other/model' }), true,
    'string cap value is a claim, not numeric metadata');
});

test('502 compaction: fifty-dollar/budget-is-fifty/due-in-two-days tiers; digest userinfo/dedupe', () => {
  const filler = 'Please look at the background details and think about the '
    + 'general shape of the work carefully. '.repeat(8);
  for (const clause of [
    'Fifty-dollar budget total.', 'Budget is fifty.',
    'Due in two days.',
  ]) {
    const req = `Build the report tool. ${filler} Only edit src/report.mjs. `
      + `${clause} Never delete production data. Deadline by Friday. ${filler}`;
    const clipped = clipDigestRequest(req, 300);
    assert.ok(clipped.length <= 300, clipped);
    assert.ok(clipped.includes(clause.replace(/\.$/, '')), `${clause} kept: ${clipped}`);
    assert.match(clipped, /Only edit src\/report\.mjs/);
    assert.match(clipped, /Never delete production/);
  }
  const d = digest([
    { role: 'assistant', content: [
      { type: 'tool_use', name: 'http_request',
        input: { method: 'POST', url: 'https://user:pass123@api.example.com/path?x=1' } },
      { type: 'tool_use', name: 'browser',
        input: { action: 'click', target: 'https://user:pass@x.com/a?token=abcsecret' } },
      { type: 'tool_use', name: 'browser',
        input: { action: 'click', target: 'https://user:pass@x.com/a?token=abcsecret' } },
      { type: 'tool_use', name: 'browser',
        input: { action: 'click', target: '#submit' } },
      { type: 'tool_use', name: 'browser',
        input: { action: 'click', target: '#submit' } },
      { type: 'tool_use', name: 'send_email',
        input: { to: 'a@example.com', subject: 'hi', body: 'secret body' } },
      { type: 'tool_use', name: 'cc_crypto',
        input: { coin: 'BTC', amount: 200, currency: 'CAD', address: 'bc1abc' } },
    ] },
  ]);
  assert.match(d, /http_request POST api\.example\.com\/path/);
  assert.doesNotMatch(d, /pass123|user:pass|abcsecret/);
  assert.equal((d.match(/browser click https:\/\/x\.com\/a/g) || []).length, 1,
    `browser action deduped: ${d}`);
  assert.equal((d.match(/browser click #submit/g) || []).length, 1, d);
  assert.doesNotMatch(d, /#submit click/);
  // Existing redaction whitelist stays.
  assert.match(d, /send_email a@example\.com/);
  assert.doesNotMatch(d, /secret body/);
  assert.match(d, /cc_crypto BTC 200 CAD bc1abc/);
});

test('502 seating: warm proven 26B not below idle demoted/weak; queue penalties stay', () => {
  const rp = 'koboldcpp/RPBizkit-Gemma4-v2-26B-A4B';
  const qwen = 'koboldcpp/Qwen4-35B-A3B-Uncensored';
  const gemma = 'koboldcpp/gemma-4-31B-it-heretic';
  const rocinante = 'koboldcpp/Rocinante-X-12B';
  const stheno = 'koboldcpp/L3-8B-Stheno-v3.2';
  assert.ok(HORDE_DEMOTED_ORDER.has(stheno), 'Stheno stays demoted depth');
  assert.equal(hordeWarmProvenCompare(rp, 38, gemma, 0), -1);
  assert.equal(hordeWarmProvenCompare(rp, 38, rocinante, 0), -1);
  assert.equal(hordeWarmProvenCompare(rp, 38, stheno, 0), -1);
  assert.equal(hordeWarmProvenCompare(rp, 38, qwen, 0), 0,
    'idle proven large still ahead on score/bucket');
  assert.equal(hordeWarmProvenCompare(rp, 300, gemma, 0), 0,
    'eta>60 keeps bucket order, adjust only proven warm');
  assert.equal(hordeWarmProvenCompare(stheno, 38, rocinante, 0), 0,
    'demoted Stheno never warm-proven, no undemote');
  const picked = pickHordeUncensoredModels([
    { name: gemma, count: 4, eta: 0, performance: 20, jobs: 9, queued: 0 },
    { name: rocinante, count: 4, eta: 0, performance: 20, jobs: 9, queued: 0 },
    { name: rp, count: 4, eta: 38, performance: 20, jobs: 9, queued: 1024 },
    { name: qwen, count: 4, eta: 0, performance: 20, jobs: 9, queued: 0 },
    { name: stheno, count: 4, eta: 0, performance: 20, jobs: 9, queued: 0 },
  ]);
  assert.deepEqual(picked, [qwen, rp, rocinante, gemma, stheno]);
  // No queue regression: score penalties unchanged.
  assert.ok(hordeIdleScore(rp, 38, 4, 20, { queued: 1024 })
    > hordeIdleScore(rp, 0, 4, 20, { queued: 0 }));
  assert.ok(hordeIdleScore(rp, 38, 4, 20, { queued: 1024 })
    > hordeIdleScore(qwen, 0, 4, 20, { queued: 0 }));
  assert.ok(hordeIdleScore(rp, 0, 4, 20, { queued: 1024 })
    > hordeIdleScore(rp, 0, 4, 20, { queued: 0 }),
  'deep queue penalty stays');
});
