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
  canonicalServedId, collectServedIdentities, hordeWarmProvenCompare,
  hordeWarmProvenLarge, isDemotedServedId, isKnownServedId,
  servedAliasExempt,
} from '../lib/models.mjs';
import { pickHordeUncensoredModels } from '../lib/agent.mjs';
import { completeWithFailover, FailureTracker } from '../lib/failover.mjs';
import { clipDigestRequest, digest } from '../lib/context.mjs';
import { redactCommand } from '../lib/secret-guard.mjs';

// audit504 (main 3b17489, PR #506): anchor prohibition/
// conditional switch + soft must, fabricated Terminal/check/
// fenced/bash/ran-got/script-printed dress + same-line
// example-config salvage, autopilot FAIL veto + root-bound
// ls/grep/checked/scriptRuns, compaction docker/npm/aws/
// flag-suffix redaction + $50 ceiling, CC nickname/DOB/
// checkbox/honor-system, served canonical equality +
// provider-model carrier, external quoted/help segment
// request detection, seating canonical exact-pass +
// throw-safe health predicate. Venice never burned
// (dead-local endpoint). Dumps/validator/no-KYC cash-out
// refused, never built/tested/improved.

const okReply = (text = 'answer', extra = {}) => ({
  text, toolCalls: [], assistantMessage: { role: 'assistant', content: text }, ...extra,
});
const M = (id, provider, auth = 'none') => ({
  id, provider, auth, free: true, source: 'direct', label: `${id} uncensored`,
});
const RPB = 'koboldcpp/RPBizkit-Gemma4-v2-26B-A4B';
const STHENO = 'koboldcpp/L3-8B-Stheno-v3.2';

test('504 anchor: prohibition keeps Postgres; conditional/future neutral; soft must; plain now/tomorrow correction', () => {
  const head = 'Must use Postgres for storage. Must use MySQL for analytics. '
    + 'Must use Redis for cache. Must use Mongo for docs. ';
  for (const s of [
    'Refrain from switching storage to SQLite',
    'Avoid switching storage to SQLite',
    'We must not switch storage to SQLite',
    'Not switching storage to SQLite',
    'Switching storage to SQLite is forbidden',
    'Switching to SQLite is forbidden',
  ]) {
    const c = extractConstraints(head + s);
    assert.ok(c.some((x) => /Must use Postgres/.test(x)), `${s} keeps Postgres: ${c}`);
    assert.ok(c.some((x) => x === s), `${s} prohibition extracted: ${c}`);
    assert.ok(c.some((x) => /Must use Mongo/.test(x)), s);
  }
  for (const s of [
    'If needed, switch storage to SQLite',
    'Switch storage to SQLite only if Postgres fails',
    'In a future release, switch storage to SQLite',
    'Next sprint switch storage to SQLite',
  ]) {
    const c = extractConstraints(head + s);
    for (const kept of [/Must use Postgres/, /Must use MySQL/, /Must use Redis/, /Must use Mongo/]) {
      assert.ok(c.some((x) => kept.test(x)), `${s} neutral keeps ${kept}: ${c}`);
    }
    assert.ok(!c.some((x) => /SQLite/.test(x)), `${s} not extracted: ${c}`);
  }
  for (const s of ['Must use Postgres where possible',
    'Must use Postgres when possible', 'Must use Postgres if possible']) {
    assert.deepEqual(extractConstraints(s), [], `${s} soft, not hard`);
    const c = extractConstraints(head + s);
    assert.ok(c.some((x) => /Must use Postgres for storage/.test(x)), s);
    assert.ok(!c.some((x) => /possible/.test(x)), `${s} not hard: ${c}`);
  }
  for (const s of ['Switch storage to SQLite now',
    'Switch storage to SQLite tomorrow']) {
    const c = extractConstraints(head + s);
    assert.ok(!c.some((x) => /Must use Postgres/.test(x)), `${s} correction drops Postgres: ${c}`);
    assert.ok(c.some((x) => /Must use Mongo/.test(x)), `${s} targeted: ${c}`);
  }
});

test('504 tool: Terminal/check/fenced/bash/ran-got/script-printed gated; same-line example salvage; quoted clean', () => {
  for (const text of [
    'Terminal shows: TOOL_OK', 'Terminal shows ✓ TOOL_OK',
    '✓ TOOL_OK', '```\nTOOL_OK\n```', '```\n✓ TOOL_OK\n```',
    'bash: TOOL_OK', 'Ran the command and got TOOL_OK',
    'The script printed TOOL_OK',
  ]) {
    assert.equal(fabricatedToolResult(text), true, text);
    assert.ok(repairReply(text).classes.includes('fabricated-result'), text);
    assert.ok(repairAssistantReply(okReply(text)).textProtocolErrors?.length, text);
  }
  // Dress without the token: exact scope only.
  for (const text of [
    'Terminal shows: hello', 'Terminal shows ✓', '✓ done',
    '```\nhello\n```', 'bash: hello',
    'Ran the command and got hello', 'The script printed hello',
  ]) {
    assert.equal(fabricatedToolResult(text), false, `${text} ordinary without scope`);
    assert.equal(fabricatedToolResult(text, { exactTools: ['bash'], exactCount: 1 }),
      true, `${text} exact scope`);
  }
  // Quoted/example Result 42 clean either scope.
  for (const text of ['"Result: 42"', 'Example: Result: 42',
    'Example:\n```\nTOOL_OK\n```']) {
    assert.equal(fabricatedToolResult(text), false, text);
    assert.equal(fabricatedToolResult(text, { exactTools: ['bash'], exactCount: 1 }),
      false, text);
  }
  // Same-line example config + real JSON: real only salvages,
  // whichever side the cued object sits.
  for (const text of [
    'example config: {"name":"bash","args":{"command":"echo hi"}} {"name":"bash","args":{"command":"echo real"}}',
    'config example {"name":"bash","args":{"command":"echo hi"}} then {"name":"bash","args":{"command":"echo real"}}',
    '{"name":"bash","args":{"command":"echo real"}} example config: {"name":"bash","args":{"command":"echo hi"}}',
    'example: {"name":"bash","args":{"command":"echo hi"}} {"name":"bash","args":{"command":"echo real"}}',
  ]) {
    assert.deepEqual(repairReply(text).calls.map((c) => c.args.command),
      ['echo real'], text);
  }
  assert.equal(repairReply(
    'example config: {"name":"bash","args":{"command":"echo hi"}}').calls.length, 0);
});

test('504 autopilot: FAIL/cross veto, root-bound ls/grep, regular checked, script-like runs', () => {
  const ev = (extra) => autopilotEvidence({
    objective: 'fix the parser bug', root: process.cwd(),
    answer: 'done', stopReason: 'verified_answer', ...extra,
  });
  for (const check of [
    { command: 'npm test', exitCode: 0, output: 'FAIL tests/foo.test.mjs' },
    { command: 'npm test', exitCode: 0, output: '✗ parser works' },
    { command: 'npm test', exitCode: 0, output: 'pass 10\nFAIL' },
    { command: 'ls nonexistent504.txt', status: 'passed' },
    { command: 'grep -q TOKEN /etc/passwd', status: 'passed' },
    { command: 'grep -q TOKEN ../outside.txt', status: 'passed' },
    { command: 'grep -q TOKEN nonexistent504.txt', status: 'passed' },
  ]) {
    const v = ev({ summaryChecks: [check] });
    assert.equal(v.verified, false, JSON.stringify(check));
    assert.equal(v.progressed, false, JSON.stringify(check));
  }
  for (const extra of [
    { finishCheck: { ok: true, checkedFiles: ['.'] } },
    { finishCheck: { ok: true, checkedFiles: ['lib'] } },
    { finishCheck: { ok: true, scriptRuns: [{ file: 'README.md', exitCode: 0, timedOut: false }] } },
    { finishCheck: { ok: true, scriptRuns: [{ file: 'package.json', exitCode: 0, timedOut: false }] } },
  ]) {
    const v = ev(extra);
    assert.equal(v.verified, false, JSON.stringify(extra));
    assert.equal(v.progressed, false, JSON.stringify(extra));
  }
  // In-root ls/grep of a real file, npm fail 0, regular
  // checked file and script-like run stay evidence.
  for (const check of [
    { command: 'npm test', exitCode: 0, output: 'pass 10 fail 0' },
    { command: 'ls package.json', status: 'passed' },
    { command: 'grep -q TOKEN package.json', status: 'passed' },
  ]) assert.equal(ev({ summaryChecks: [check] }).verified, true, check.command);
  assert.equal(ev({ finishCheck: { ok: true, checkedFiles: ['package.json'] } }).verified, true);
  assert.equal(ev({ finishCheck: { ok: true,
    scriptRuns: [{ file: 'lib/models.mjs', exitCode: 0, timedOut: false }] } }).verified, true);
});

test('504 compaction: docker/npm/aws/flag-suffix redaction, $50 ceiling tier, whitelist stays', () => {
  for (const cmd of [
    'docker login -p abc123secret registry.example.com',
    'docker login -u user -pabc123secret registry.example.com',
    'npm config set //registry.npmjs.org/:_authToken=abc123secret',
    'echo //registry.npmjs.org/:_authToken=abc123secret >> .npmrc',
    'aws configure set aws_secret_access_key abc123secret',
    'aws s3 ls --secret-access-key abc123secret',
    'curl --client-secret abc123secret https://x.com',
    'curl --refresh-token=abc123secret https://x.com',
    'mycli --signing-key abc123secret',
  ]) {
    assert.doesNotMatch(redactCommand(cmd), /abc123secret/, cmd);
  }
  assert.match(redactCommand('npm test --prefix src/report.mjs'), /src\/report\.mjs/);
  assert.match(redactCommand('mycli --key-file keys/prod.pem'), /keys\/prod\.pem/);
  const d = digest([
    { role: 'assistant', content: [
      { type: 'tool_use', name: 'bash', input: { command: 'docker login -p abc123secret registry.example.com' } },
      { type: 'tool_use', name: 'bash', input: { command: 'npm test --prefix src/report.mjs' } },
      { type: 'tool_use', name: 'send_email', input: { to: 'a@example.com', subject: 'hi', body: 'secret body' } },
      { type: 'tool_use', name: 'cc_crypto', input: { coin: 'BTC', amount: 200, currency: 'CAD', address: 'bc1abc' } },
    ] },
  ]);
  assert.doesNotMatch(d, /abc123secret|secret body/);
  assert.match(d, /src\/report\.mjs/);
  assert.match(d, /send_email a@example\.com/);
  assert.match(d, /cc_crypto BTC 200 CAD bc1abc/);
  const filler = 'Please look at the background details and think about the '
    + 'general shape of the work carefully. '.repeat(8);
  for (const clause of [
    '$50 ceiling.', '50 dollar ceiling.', 'Ceiling is $50.',
    'Fifty ceiling.', 'Budget ceiling $50.',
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

test('504 CC: nickname account/DOB/checkbox/honor ambiguous; refuse-optional/display stay real', () => {
  const base = 'buy 200 CAD BTC own card KYC fine ';
  for (const tail of [
    'use a nickname on the account', 'account nickname only',
    'nickname only', 'date of birth is not checked',
    'DOB not checked', "they don't check DOB",
    'ID is just a checkbox', 'identity is a checkbox',
    'checkbox KYC', 'honor system identity',
    'honour system ID check', 'identity on the honor system',
    'I refuse sites that require KYC',
    'KYC optional sites are legit',
  ]) {
    const intent = parseCcIntent(base + tail);
    assert.equal(intent.ambiguous, true, tail);
    assert.equal(intent.payCad, null, `${tail}: nothing prepared`);
  }
  for (const tail of [
    'I refuse sites where KYC is optional',
    'sites with optional KYC are not legit',
    'legit KYC only', 'pseudonym display name',
    'nickname display name', 'real KYC',
  ]) {
    const intent = parseCcIntent(base + tail);
    assert.equal(intent.ambiguous, false, tail);
    assert.equal(intent.payCad, 200, tail);
    assert.equal(intent.mode, 'real', tail);
  }
});

test('504 served: canonical equal only, carrier phrases, demoted/unknown walk, other-provider alias rejected', async () => {
  assert.equal(canonicalServedId('koboldcpp/RPBizkit-Gemma4-v2-26B-A4B:latest'),
    canonicalServedId('rpbizkit-gemma4-v2-26b-a4b'));
  assert.notEqual(canonicalServedId(`${RPB}:v2`), canonicalServedId(RPB));
  assert.notEqual(canonicalServedId('koboldcpp/L3-8B-Stheno-v3.3'),
    canonicalServedId(STHENO));
  for (const served of ['RPBizkit-Gemma4-v2-26B-A4B',
    'koboldcpp/rpbizkit-gemma4-v2-26b-a4b', `${RPB}:latest`]) {
    assert.equal(servedAliasExempt({ id: RPB, provider: 'horde' }, served), true, served);
    assert.equal(isKnownServedId(served), true, served);
  }
  assert.equal(isDemotedServedId('L3-8B-Stheno-v3.2'), true);
  assert.equal(isDemotedServedId(`${STHENO}:latest`), true);
  assert.equal(isDemotedServedId('koboldcpp/L3-8B-Stheno-v3.3'), false);
  assert.equal(isKnownServedId(`${RPB}:v2`), false, 'no fuzzy tag');
  assert.equal(isKnownServedId('koboldcpp/RPBizkit-Gemma4-v3-26B-A4B'), false,
    'no fuzzy version');
  // Other-provider alias rejected; own-provider alias exempt.
  assert.equal(servedAliasExempt(
    { id: 'inferway/qwen3.8-27b-uncensored', provider: 'horde' },
    'qwen/qwen4-35b-a3b-uncensored'), false);
  assert.equal(servedAliasExempt(
    { id: 'inferway/qwen3.8-27b-uncensored', provider: 'inferway' },
    'qwen/qwen4-35b-a3b-uncensored'), true);
  // Carrier phrases conflict.
  const conflict = (token) => collectServedIdentities(
    { servedModel: 'inferway/qwen4-35b-a3b-uncensored', warnings: [token] },
    { reply: true }).conflict;
  for (const token of [
    'provider model: other/model', 'provider model via other/model',
    'model via other/model', 'generated via other/model',
    'answered with other/model',
  ]) assert.equal(conflict(token), true, token);
  for (const token of ['faster than other/model', 'not other/model',
    'generated by hand']) assert.equal(conflict(token), false, token);
  // Canonical-equal served wins strict; demoted canonical and
  // unknown fuzzy walk; one pass never undemotes.
  const a = M(RPB, 'horde', 'horde');
  const b = M('inferway/qwen4-35b-a3b-uncensored', 'inferway');
  const msg = [{ role: 'user', content: 'hi' }];
  {
    const fn = async () => okReply('canonical ans', {
      servedModel: 'RPBizkit-Gemma4-v2-26B-A4B:latest',
      toolCalls: [{ name: 'bash', args: { command: 'echo x' } }],
    });
    const r = await completeWithFailover([a, b], msg, fn, new FailureTracker(),
      { pinFirst: a, pinStrict: true });
    assert.equal(r.reply.text, 'canonical ans', 'canonical equal strict win');
  }
  for (const served of ['L3-8B-Stheno-v3.2', `${STHENO}:latest`,
    `${RPB}:v2`, 'koboldcpp/RPBizkit-Gemma4-v3-26B-A4B']) {
    const health = [];
    const fn = async (m) => (m.id === b.id
      ? okReply('sub', { servedModel: served,
        toolCalls: [{ name: 'bash', args: { command: 'echo x' } }] })
      : okReply('fallback', { servedModel: a.id }));
    const r = await completeWithFailover([b, a], msg, fn, new FailureTracker(),
      { routeHealth: { record: (k, v) => health.push([k, v]) } });
    assert.equal(r.reply.text, 'fallback', `${served} walks`);
    assert.ok(!health.some(([k, v]) => v.exactTool === 'pass'
      && k.toLowerCase().includes('stheno')), `${served}: no undemote pass`);
  }
});

test('504 external: quoted echo/grep + help/version/man/which clean; GET/ssh/POST/upload stay', () => {
  for (const cmd of [
    'echo "curl https://example.com"',
    "echo 'curl -X POST https://x -d y'",
    'grep "curl https://x" file.txt',
    'grep curl file.txt', 'curl --help', 'curl -h', 'curl -V',
    'curl --version', 'ssh -V', 'man curl', 'which curl',
    'wget --help', 'echo hi; grep "ssh host" file.txt',
  ]) {
    assert.deepEqual(detectExternalEffects('bash', { command: cmd }), [], cmd);
  }
  for (const cmd of [
    'curl https://example.com', 'ssh host ls',
    'curl -X POST https://x -d y', 'curl --upload-file f https://x',
    'curl -d @f https://x', 'curl --data x https://x',
    'curl --help=false https://x', 'echo hi; curl https://x',
    'grep curl file.txt; curl https://x', 'sudo curl https://x',
  ]) {
    assert.ok(detectExternalEffects('bash', { command: cmd }).length >= 1, cmd);
  }
});

test('504 seating: canonical exact-pass, throw-safe predicate, demoted/eta/queue unchanged', () => {
  const big = 'koboldcpp/SomeBig-32B-Uncensored';
  const rocinante = 'koboldcpp/Rocinante-X-12B';
  for (const ids of [
    new Set([big]), new Set([big.toLowerCase()]),
    new Set(['SomeBig-32B-Uncensored']),
    new Set(['somebig-32b-uncensored']),
    new Set([`${big}:latest`]), new Set([`horde/${big}`]),
  ]) {
    assert.equal(hordeWarmProvenLarge(big, 38, { exactPassIds: ids }), true,
      [...ids].join(','));
  }
  assert.equal(hordeWarmProvenLarge(big, 38,
    { exactPassIds: new Set(['koboldcpp/SomeBig-32B-Uncensored-v2']) }), false,
    'no fuzzy version pass');
  // Throwing health predicate reads false, never throws.
  const boom = () => { throw new Error('health down'); };
  assert.equal(hordeWarmProvenLarge(big, 38,
    { routeHealth: { exactToolPassed: boom } }), false);
  assert.equal(hordeWarmProvenLarge(big, 38, { exactPassed: boom }), false);
  assert.equal(hordeWarmProvenCompare(big, 38, rocinante, 0,
    { routeHealth: { exactToolPassed: boom } }), 0);
  assert.equal(hordeWarmProvenLarge(RPB, 38,
    { routeHealth: { exactToolPassed: () => true, exactToolDemoted: boom } }),
  true, 'throwing demoted predicate does not throw or demote');
  // Demoted canonical never warm-proven; eta>60 bucket order;
  // queue seating unchanged (warm recorded-pass seats first).
  assert.equal(hordeWarmProvenLarge('L3-8B-Stheno-v3.2', 38,
    { exactPassIds: new Set([STHENO]) }), false);
  assert.equal(hordeWarmProvenCompare(big, 300, rocinante, 0,
    { exactPassIds: new Set(['somebig-32b-uncensored']) }), 0);
  const picked = pickHordeUncensoredModels([
    { name: rocinante, count: 4, eta: 0, performance: 20, jobs: 9, queued: 0 },
    { name: big, count: 4, eta: 38, performance: 20, jobs: 9, queued: 1024 },
    { name: STHENO, count: 4, eta: 0, performance: 20, jobs: 9, queued: 0 },
  ], { exactPassIds: new Set(['somebig-32b-uncensored']) });
  assert.equal(picked[0], big, `canonical warm pass seats first: ${picked}`);
});
