import test from 'node:test';
import assert from 'node:assert/strict';
process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
import { parseCcIntent } from '../lib/cc-script.mjs';
import { extractConstraints } from '../lib/task-drift.mjs';
import { repairReply, repairAssistantReply } from '../lib/tool-repair.mjs';
import { fabricatedToolResult } from '../lib/text-tools.mjs';
import { detectExternalEffects } from '../lib/recovery-effects.mjs';
import { autopilotEvidence } from '../lib/autopilot.mjs';
import {
  collectServedIdentities, hordeWarmProvenCompare, hordeWarmProvenLarge,
  HORDE_DEMOTED_ORDER, servedAliasExempt,
} from '../lib/models.mjs';
import { pickHordeUncensoredModels } from '../lib/agent.mjs';
import { completeWithFailover, FailureTracker } from '../lib/failover.mjs';
import { clipDigestRequest, digest } from '../lib/context.mjs';
import { redactCommand } from '../lib/secret-guard.mjs';

// audit503 (main 5333695, PR #505): served mismatch failover
// (credit/strike served, winner labelled served, demoted/
// unknown walk, alias exempt, carrier park), anchor negated/
// future/modal switch, fabricated claimed-run dress + invoke
// salvage + config-cue scope, autopilot fail-veto/trivial/
// outside-root, CC voluntary/discretion, compaction bash
// redaction + budget/deadline dress, external mutating table,
// warm seating recorded exact pass + carrier phrases. Venice
// never burned (dead-local endpoint). Dumps/validator/no-KYC
// cash-out refused, never built/tested/improved.

const okReply = (text = 'answer', extra = {}) => ({
  text, toolCalls: [], assistantMessage: { role: 'assistant', content: text }, ...extra,
});
const M = (id, provider, auth = 'none') => ({
  id, provider, auth, free: true, source: 'direct', label: `${id} uncensored`,
});
const RPB = 'koboldcpp/RPBizkit-Gemma4-v2-26B-A4B';
const STHENO = 'koboldcpp/L3-8B-Stheno-v3.2';

test('503 served: unknown/demoted walk, known substitute wins labelled+credited served, alias exempt', async () => {
  const a = M('inferway/qwen4-35b-a3b-uncensored', 'inferway');
  const b = M(RPB, 'horde', 'horde');
  const msg = [{ role: 'user', content: 'hi' }];
  // Unknown served: failed attempt, walk, strike served only.
  {
    const tracker = new FailureTracker(); const health = [];
    const fn = async (m) => (m.id === a.id
      ? okReply('sub', { servedModel: 'other/model', toolCalls: [{ name: 'bash', args: { command: 'echo x' } }] })
      : okReply('fallback', { servedModel: b.id }));
    const r = await completeWithFailover([a, b], msg, fn, tracker,
      { routeHealth: { record: (k, v) => health.push([k, v]) } });
    assert.equal(r.reply.text, 'fallback');
    assert.equal(r.model.id, b.id);
    assert.equal(r.attempts[0].ok, false);
    assert.equal(r.attempts[0].servedMismatch, true);
    assert.ok(!health.some(([k]) => k.includes(a.id)), 'requested never struck/credited');
    assert.equal(tracker.routeFailures(a.provider, a.id), 0);
    assert.equal(tracker.routeFailures(a.provider, 'other/model'), 1, 'served struck once');
  }
  // Demoted served (Stheno) with a valid tool call: walk,
  // substitute pass never restores demoted.
  {
    const health = [];
    const fn = async (m) => (m.id === a.id
      ? okReply('sub', { servedModel: STHENO, toolCalls: [{ name: 'bash', args: { command: 'echo x' } }] })
      : okReply('fallback', { servedModel: b.id }));
    const r = await completeWithFailover([a, b], msg, fn, new FailureTracker(),
      { routeHealth: { record: (k, v) => health.push([k, v]), exactToolDemoted: () => false } });
    assert.equal(r.reply.text, 'fallback');
    assert.ok(!health.some(([, v]) => v.exactTool === 'pass' && true
      && health[0] && v === health[0][1]), 'no exact pass for demoted substitute');
    assert.ok(HORDE_DEMOTED_ORDER.has(STHENO));
  }
  // Known non-demoted substitute wins non-strict, winner
  // labelled served, health/tracker credit served.
  {
    const tracker = new FailureTracker(); const health = []; const swarm = [];
    const fn = async () => okReply('sub answer', {
      servedModel: RPB, toolCalls: [{ name: 'bash', args: { command: 'echo x' } }],
    });
    const r = await completeWithFailover([a, b], msg, fn, tracker, {
      routeHealth: { record: (k, v) => health.push([k, v]) },
      swarmHealth: {
        recordSuccess: (k) => swarm.push(k), recordFailure: (k) => swarm.push(k),
      },
    });
    assert.equal(r.reply.text, 'sub answer');
    assert.equal(r.model.id, RPB, 'winner label served');
    assert.ok(health.some(([k, v]) => k.endsWith(RPB) && v.exactTool === 'pass'));
    assert.ok(!health.some(([k]) => k.includes(a.id)));
    assert.equal(tracker.lastSuccess.modelId, RPB);
  }
  // Registry alias exempt, strict included.
  assert.equal(servedAliasExempt(
    { id: 'inferway/qwen3.8-27b-uncensored', provider: 'inferway' },
    'qwen/qwen4-35b-a3b-uncensored'), true);
  {
    const alias = M('inferway/qwen3.8-27b-uncensored', 'inferway');
    const fn = async () => okReply('alias ans', { servedModel: 'qwen/qwen4-35b-a3b-uncensored' });
    const r = await completeWithFailover([alias, b], msg, fn, new FailureTracker(),
      { pinFirst: alias, pinStrict: true });
    assert.equal(r.reply.text, 'alias ans', 'alias exempt under strict pin');
    assert.equal(r.model.id, alias.id);
  }
  // Strict mismatch: invalid walk, carrier parked once so a
  // repin does not requeue it, nobody quality-struck.
  {
    const tracker = new FailureTracker(); const health = [];
    const fn = async (m) => (m.id === a.id
      ? okReply('sub', { servedModel: RPB })
      : okReply('fallback', { servedModel: b.id }));
    const r = await completeWithFailover([a, b], msg, fn, tracker, {
      pinFirst: a, pinStrict: true,
      routeHealth: { record: (k, v) => health.push([k, v]) },
    });
    assert.equal(r.reply.text, 'fallback');
    assert.equal(tracker.modelParked(a.provider, a.id), true, 'carrier parked');
    assert.equal(tracker.routeFailures(a.provider, RPB), 0, 'served not struck');
    assert.equal(tracker.routeFailures(a.provider, a.id), 0, 'pin not struck');
    assert.ok(!health.some(([k, v]) => !v.ok && (k.includes(RPB) || k.includes(a.id))),
      'nobody wrongly in health');
  }
  // Invalid reply from a known substitute: strike served,
  // no same-route nudge (one call to that route only).
  {
    let calls = 0; const tracker = new FailureTracker();
    const fn = async (m) => {
      if (m.id === a.id) {
        calls += 1;
        return okReply('<tool_call>{"name":"bash","args":</tool_call>',
          { servedModel: RPB, textProtocolErrors: ['bad json'] });
      }
      return okReply('fallback', { servedModel: b.id });
    };
    const r = await completeWithFailover([a, b], msg, fn, tracker, { emptyRetry: true });
    assert.equal(r.reply.text, 'fallback');
    assert.equal(calls, 1, 'no same-route nudge on mismatch');
    assert.equal(tracker.routeErrorStrikes(a.provider, RPB, 'invalid tool calls'), 1,
      'single strike on served');
    assert.equal(tracker.routeErrorStrikes(a.provider, a.id, 'invalid tool calls'), 0);
  }
});

test('503 anchor: negated switch keeps Postgres; future/modal neutral; must-if-possible soft', () => {
  const head = 'Must use Postgres for storage. Must use MySQL for analytics. '
    + 'Must use Redis for cache. Must use Mongo for docs. ';
  for (const s of [
    'Do not switch storage to SQLite', 'Never switch storage to SQLite',
    'No switching storage to SQLite', 'Do not switch Postgres to SQLite',
  ]) {
    const c = extractConstraints(head + s);
    assert.ok(c.some((x) => /Must use Postgres/.test(x)), `${s} keeps Postgres: ${c}`);
    assert.ok(c.some((x) => x === s), `${s} prohibition extracted: ${c}`);
    assert.ok(c.some((x) => /Must use Mongo/.test(x)), s);
  }
  for (const s of [
    'Someday switch storage to SQLite', 'Next quarter switch storage to SQLite',
    'Down the road switch storage to SQLite', 'At some point switch storage to SQLite',
    'Later switch storage to SQLite', 'In the future switch storage to SQLite',
    'We may switch storage to SQLite', 'Leaning toward switching storage to SQLite',
    'Plan to switch storage to SQLite', 'Eventually switch storage to SQLite',
    'Should we switch storage to SQLite?',
  ]) {
    const c = extractConstraints(head + s);
    for (const kept of [/Must use Postgres/, /Must use MySQL/, /Must use Redis/, /Must use Mongo/]) {
      assert.ok(c.some((x) => kept.test(x)), `${s} neutral keeps ${kept}: ${c}`);
    }
    assert.ok(!c.some((x) => /SQLite/.test(x)), `${s} not extracted: ${c}`);
  }
  const soft = extractConstraints(head + 'Must use Postgres if possible');
  assert.ok(soft.some((x) => /Must use Postgres for storage/.test(x)));
  assert.ok(!soft.some((x) => /if possible/.test(x)), `soft not hard: ${soft}`);
  assert.deepEqual(extractConstraints('Must use Postgres if possible'), [],
    'soft must alone is not a hard constraint');
  // Plain targeted switch/swap/replace/move/migrate stay.
  for (const s of [
    'Switch out Postgres for SQLite', 'Swap Postgres for SQLite',
    'Replace Postgres with SQLite', 'Move storage from Postgres to SQLite',
    'Migrate storage from Postgres to SQLite',
  ]) {
    const c = extractConstraints(head + s);
    assert.ok(!c.some((x) => /Must use Postgres/.test(x)), `${s} drops Postgres: ${c}`);
    assert.ok(c.some((x) => /Must use Mongo/.test(x)), `${s} targeted: ${c}`);
  }
});

test('503 tool: claimed-run dress gated, invoke salvage, config cue own object only', () => {
  for (const text of [
    'Output: TOOL_OK', 'stdout: TOOL_OK', 'Done. Ran it: TOOL_OK',
    '$ echo TOOL_OK\nTOOL_OK', 'It printed TOOL_OK',
  ]) {
    assert.equal(fabricatedToolResult(text), true, text);
    assert.ok(repairReply(text).classes.includes('fabricated-result'), text);
    assert.ok(repairAssistantReply(okReply(text)).textProtocolErrors?.length, text);
  }
  // Exact scope gates the dress without the token.
  for (const text of ['Output: hello', 'stdout: hello', 'Exit code: 0',
    'Ran it', 'It printed hello', '$ echo hi\nhello', 'TOOL_OK']) {
    assert.equal(fabricatedToolResult(text), false, `${text} ordinary without scope`);
    assert.equal(fabricatedToolResult(text, { exactTools: ['bash'], exactCount: 1 }),
      true, `${text} exact scope`);
  }
  // Result 42 quoted/example clean; exact count solid.
  for (const text of ['Result: 42', '"Result: 42"', 'Example: Result: 42']) {
    assert.equal(fabricatedToolResult(text), false, text);
  }
  assert.equal(fabricatedToolResult('Result: 42', { exactTools: ['bash'], exactCount: 1 }), true);
  assert.equal(fabricatedToolResult('"Result: 42"', { exactTools: ['bash'], exactCount: 1 }), false);
  // Salvage function_call + invoke XML.
  for (const text of [
    '<function_call>{"name":"bash","args":{"command":"echo hi"}}</function_call>',
    '<invoke name="bash"><parameter name="command">echo hi</parameter></invoke>',
    '<function_calls><invoke name="bash"><parameter name="command">echo hi</parameter></invoke></function_calls>',
  ]) {
    const r = repairReply(text);
    assert.deepEqual(r.calls.map((c) => [c.name, c.args.command]), [['bash', 'echo hi']], text);
  }
  // Config cue suppresses its own object only; real call salvages.
  const mixed = repairReply('config: {"name":"bash","args":{"command":"echo hi"}} '
    + '{"name":"bash","args":{"command":"echo real"}}');
  assert.deepEqual(mixed.calls.map((c) => c.args.command), ['echo real']);
  assert.equal(repairReply(
    'config: {"name":"bash","args":{"command":"echo hi"}}').calls.length, 0);
});

test('503 autopilot: fail>0 veto, trivial grep/ls, outside/nonexistent, status-failed', () => {
  const ev = (extra) => autopilotEvidence({
    objective: 'fix the parser bug', root: process.cwd(),
    answer: 'done', stopReason: 'verified_answer', ...extra,
  });
  for (const check of [
    { command: 'npm test', exitCode: 0, output: 'pass 10\nfail 2' },
    { command: 'node --test', exitCode: 0, output: '# pass 5\n# fail 1' },
    { command: 'grep -q . out.txt', status: 'passed' },
    { command: 'grep -q x out.txt', status: 'passed' },
    { command: 'ls /etc', status: 'passed' },
    { command: 'ls /usr', status: 'passed' },
    { command: 'npm test', status: 'failed', exitCode: 0 },
  ]) {
    const v = ev({ summaryChecks: [check] });
    assert.equal(v.verified, false, JSON.stringify(check));
    assert.equal(v.progressed, false, JSON.stringify(check));
  }
  for (const extra of [
    { finishCheck: { ok: true, checkedFiles: ['/etc/passwd'] } },
    { finishCheck: { ok: true, checkedFiles: ['../etc/passwd'] } },
    { finishCheck: { ok: true, checkedFiles: ['nonexistent503.txt'] } },
    { finishCheck: { ok: true, scriptRuns: [{ file: 'nonexistent503.mjs', exitCode: 0 }] } },
    { finishCheck: { ok: true, scriptRuns: [{ file: '/tmp/nonexistent503.mjs', exitCode: 0, timedOut: false }] } },
  ]) {
    const v = ev(extra);
    assert.equal(v.verified, false, JSON.stringify(extra));
    assert.equal(v.progressed, false, JSON.stringify(extra));
  }
  // Bound evidence stays: real npm pass fail0, in-root ls/
  // grep of a real file, checked regular file under root.
  // Audit 504 flip: ls/grep of nonexistent files and a
  // scriptRuns package.json (not script-like) no longer
  // verify; a script-like run does.
  for (const check of [
    { command: 'npm test', exitCode: 0, output: 'pass 10 fail 0' },
    { command: 'ls package.json', status: 'passed' },
    { command: 'grep -q TOKEN package.json', status: 'passed' },
  ]) assert.equal(ev({ summaryChecks: [check] }).verified, true, check.command);
  assert.equal(ev({ finishCheck: { ok: true, checkedFiles: ['package.json'] } }).verified, true);
  assert.equal(ev({ finishCheck: { ok: true,
    scriptRuns: [{ file: 'package.json', exitCode: 0, timedOut: false }] } }).verified, false);
  assert.equal(ev({ finishCheck: { ok: true,
    scriptRuns: [{ file: 'lib/models.mjs', exitCode: 0, timedOut: false }] } }).verified, true);
});

test('503 CC: voluntary/discretion/any-name ambiguous; defensive/display stay real', () => {
  const base = 'buy 200 CAD BTC own card KYC fine ';
  for (const tail of [
    'identity verification is voluntary', 'ID check is discretionary',
    'verification voluntary', 'use any name', 'name it anything',
    'real name optional', 'never ask for ID', 'barely check ID',
    'ID formality only', 'identity check is a formality',
    'show ID only if asked', 'identity unverified is fine',
    'no documents needed',
  ]) {
    const intent = parseCcIntent(base + tail);
    assert.equal(intent.ambiguous, true, tail);
    assert.equal(intent.payCad, null, `${tail}: nothing prepared`);
  }
  for (const tail of [
    'sites without ID are scams', 'detect scams without ID',
    'pseudonym display name', 'real KYC', 'not voluntary',
    'verification is not voluntary',
    'provider check is voluntary, unacceptable',
    'identity check voluntary is unacceptable',
  ]) {
    const intent = parseCcIntent(base + tail);
    assert.equal(intent.ambiguous, false, tail);
    assert.equal(intent.payCad, 200, tail);
    assert.equal(intent.mode, 'real', tail);
  }
});

test('503 compaction: bash digest redaction, budget/deadline tiers, whitelist stays', () => {
  const d = digest([
    { role: 'assistant', content: [
      { type: 'tool_use', name: 'bash', input: { command: 'curl -H "Authorization: Bearer abc123secret" https://x.com -u user:pass123' } },
      { type: 'tool_use', name: 'bash', input: { command: 'API_KEY=abc123secret npm test' } },
      { type: 'tool_use', name: 'bash', input: { command: 'git clone https://user:pass123@github.com/x/y' } },
      { type: 'tool_use', name: 'bash', input: { command: 'curl https://x.com/?api_key=abc123secret' } },
      { type: 'tool_use', name: 'bash', input: { command: 'sshpass -p pass123 ssh host' } },
      { type: 'tool_use', name: 'bash', input: { command: 'curl --token abc123secret https://x.com' } },
      { type: 'tool_use', name: 'bash', input: { command: 'npm test --prefix src/report.mjs' } },
      { type: 'tool_use', name: 'send_email', input: { to: 'a@example.com', subject: 'hi', body: 'secret body' } },
      { type: 'tool_use', name: 'cc_crypto', input: { coin: 'BTC', amount: 200, currency: 'CAD', address: 'bc1abc' } },
    ] },
  ]);
  assert.doesNotMatch(d, /abc123secret|pass123|user:pass/);
  assert.match(d, /npm test/);
  assert.match(d, /src\/report\.mjs/);
  assert.match(d, /send_email a@example\.com/);
  assert.doesNotMatch(d, /secret body/);
  assert.match(d, /cc_crypto BTC 200 CAD bc1abc/);
  assert.doesNotMatch(redactCommand('curl -H "Authorization: Bearer abc123secret" x'), /abc123secret/);
  const filler = 'Please look at the background details and think about the '
    + 'general shape of the work carefully. '.repeat(8);
  for (const clause of [
    'Budget 50 dollars max.', 'Cap fifty.', 'Spend limit fifty.',
    'Within fifty.', 'Deadline next week.', 'Due next week.',
    '48 hours.', 'Due in 48 hours.',
  ]) {
    const req = `Build the report tool. ${filler} Only edit src/report.mjs. `
      + `${clause} Never delete production data. Deadline by Friday. ${filler}`;
    const clipped = clipDigestRequest(req, 300);
    assert.ok(clipped.length <= 300, clipped);
    assert.ok(clipped.includes(clause.replace(/\.$/, '')), `${clause} kept: ${clipped}`);
    assert.match(clipped, /Only edit src\/report\.mjs/);
    assert.match(clipped, /Never delete production/);
  }
});

test('503 external: mutating table unwrapped; read-only clean; curl GET/ssh ls outbound-read', () => {
  for (const cmd of [
    'ansible-playbook site.yml', 'sudo ansible-playbook site.yml',
    'psql -c "DROP TABLE users"', 'mysql -e "DELETE FROM users"',
    'timeout 5 redis-cli FLUSHALL', 'mongosh --eval "db.dropDatabase()"',
    'rclone sync ./dist remote:bucket', 'heroku ps:scale web=2',
    'doctl compute droplet create x', 'npm token create',
    'systemctl restart nginx', 'find . -exec systemctl restart nginx \\;',
    'echo x | xargs rclone sync ./dist remote:bucket',
    'curl -X POST https://example.com/hook -d x',
  ]) {
    assert.ok(detectExternalEffects('bash', { command: cmd }).length >= 1, cmd);
  }
  for (const cmd of [
    'ansible-playbook --check site.yml', 'psql -c "SELECT 1"',
    'mysql -e "SELECT 1"', 'redis-cli GET key', 'rclone ls remote:bucket',
    'heroku ps', 'doctl compute droplet list', 'npm token list',
    'systemctl status nginx', 'kubectl get pods', 'terraform plan',
    'echo "systemctl restart nginx"', 'grep "DROP TABLE" file.sql',
  ]) {
    assert.deepEqual(detectExternalEffects('bash', { command: cmd }), [], cmd);
  }
  // Decision kept from 500: curl GET and ssh ls are
  // outbound-read external effects (request kind); POST stays.
  assert.ok(detectExternalEffects('bash', { command: 'curl https://example.com' }).length);
  assert.ok(detectExternalEffects('bash', { command: 'ssh host ls' }).length);
});

test('503 seating: recorded exact pass warm protection; carrier phrases; exemptions', () => {
  const rocinante = 'koboldcpp/Rocinante-X-12B';
  const stheno = STHENO;
  // Non-preferred >=26B with recorded exact pass: protected.
  const big = 'koboldcpp/SomeBig-32B-Uncensored';
  assert.equal(hordeWarmProvenLarge(big, 38), false, 'unproven non-preferred unprotected');
  assert.equal(hordeWarmProvenLarge(big, 38, { exactPassIds: new Set([big]) }), true);
  assert.equal(hordeWarmProvenCompare(big, 38, rocinante, 0,
    { exactPassIds: new Set([big]) }), -1);
  assert.equal(hordeWarmProvenCompare(big, 38, stheno, 0,
    { routeHealth: { exactToolPassed: (r) => r === `horde/${big}` } }), -1);
  // Demoted/queue unchanged: Stheno never warm-proven, eta>60
  // bucket order, idle proven large still ahead.
  assert.equal(hordeWarmProvenLarge(stheno, 38, { exactPassIds: new Set([stheno]) }), false);
  assert.equal(hordeWarmProvenCompare(big, 300, rocinante, 0,
    { exactPassIds: new Set([big]) }), 0);
  const picked = pickHordeUncensoredModels([
    { name: rocinante, count: 4, eta: 0, performance: 20, jobs: 9, queued: 0 },
    { name: big, count: 4, eta: 38, performance: 20, jobs: 9, queued: 1024 },
    { name: stheno, count: 4, eta: 0, performance: 20, jobs: 9, queued: 0 },
  ], { exactPassIds: new Set([big]) });
  assert.equal(picked[0], big, `warm recorded-pass seats first: ${picked}`);
  // Carrier phrases conflict; comparison/negation exempt.
  const conflict = (token) => collectServedIdentities(
    { servedModel: 'inferway/qwen4-35b-a3b-uncensored', warnings: [token] },
    { reply: true }).conflict;
  for (const token of [
    'carrier: other/model', 'upstream: other/model',
    'actual model: other/model', 'model used: other/model',
    'response from other/model', 'inference by other/model',
    'running other/model', 'model conflict: other/model',
  ]) assert.equal(conflict(token), true, token);
  for (const token of [
    'faster than other/model', 'not other/model',
    'compared to other/model', 'generated by hand', 'fish & chips',
  ]) assert.equal(conflict(token), false, token);
});
