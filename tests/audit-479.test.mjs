import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, symlink, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
import { isGuestModel, normalizeIdentityPart, mergeDuplicateModelRows, collectServedIdentities } from '../lib/models.mjs';
import { complete } from '../lib/agent.mjs';
import { completeWithFailover, buildFailoverPlan, FailureTracker, makeAttempt } from '../lib/failover.mjs';
import { pickRoute } from '../lib/cc-script.mjs';
import { providerRowUncertainty, formatProviderRanking } from '../lib/cc-crypto.mjs';
import { commandLocalScan } from '../lib/pending-effect.mjs';
import { extractConstraints } from '../lib/task-drift.mjs';
import { redactAllSecrets, secretKinds } from '../lib/secret-guard.mjs';
import { LoopBreaker } from '../lib/loop-breaker.mjs';
import { SessionStore } from '../lib/sessions.mjs';

// audit479: (1) pending backslash-escaped paths (\/tmp) unescaped
// in tokens/containment/redirects/mutators/flags/find/sed;
// (2) Venice identity slash/backslash/plus/colon/concat/unicode-
// hyphen/ZWSP never automatic, duplicate id case merges, safest
// merge context/maxTokens/score/rank/priority/health/speed/
// quality/capabilities/timeout/retries; (3) strict served
// conflicting identities reject, all present must agree;
// (4) CC bound-quote coin/pay/price agreement (SOL row in BTC
// ranking), unknownFees string + hex/string strict types;
// (5) anchor switch/correction/actually/never/banned/do-not,
// SQLite not Postgres, arrow, scrap/new-plan/from-now supersede.
// Residuals: secret space/is/bracket/pipe/encoded labels,
// session create/related/rename titles, snag null-state
// milestone. Venice never burned (dead-local endpoint).

const okReply = (text = 'answer', extra = {}) => ({
  text, toolCalls: [], assistantMessage: { role: 'assistant', content: text }, ...extra,
});

test('479 pending: backslash-escaped paths never provable outside', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-audit479-'));
  const outside = await mkdtemp(path.join(os.tmpdir(), 'tc-audit479-out-'));
  try {
    await writeFile(path.join(root, 'check.mjs'),
      "import { writeFileSync } from 'node:fs';\nwriteFileSync('out.txt', 'x');\n");
    await writeFile(path.join(root, 'data.txt'), 'b\na\n');
    await symlink(outside, path.join(root, 'link'));
    const unknown = [
      String.raw`echo hi > \/tmp/out.txt`,
      String.raw`echo hi>\/tmp/out.txt`,
      String.raw`echo hi &> \/tmp/out.txt`,
      String.raw`echo hi > \../out.txt`,
      String.raw`cp check.mjs \/tmp/copy.mjs`,
      String.raw`\cp check.mjs \/tmp/copy.mjs`,
      String.raw`mv check.mjs \/tmp/copy.mjs`,
      String.raw`cp check.mjs -t\/tmp`,
      String.raw`cp check.mjs -t \/tmp`,
      String.raw`cp check.mjs --target-directory=\/tmp`,
      String.raw`sort -o\/tmp/out.txt data.txt`,
      String.raw`sort --output=\/tmp/out.txt data.txt`,
      String.raw`find \/tmp -delete`,
      String.raw`find . -fprint \/tmp/list.txt`,
      String.raw`find link\/ -delete`,
      String.raw`sed -i 's/x/y/' \/tmp/victim.txt`,
      String.raw`sed -i -e 's/x/y/' \/tmp/victim.txt`,
      String.raw`echo hi > link\/out.txt`,
      String.raw`cd \/tmp && echo hi > out.txt`,
      String.raw`cd link\/ && echo hi > out.txt`,
      String.raw`node \/tmp/check.mjs`,
      String.raw`cat < \/dev\/tcp\/example.com\/80 && echo hi > out.txt`,
      String.raw`tar -cf \/tmp/out.tar check.mjs`,
      String.raw`zip \/tmp/out.zip check.mjs`,
      String.raw`tee \/tmp/out.txt < data.txt`,
      String.raw`dd if=data.txt of=\/tmp/out.txt`,
      String.raw`find . \-exec rm {} \;`,
    ];
    for (const cmd of unknown) {
      const scan = await commandLocalScan(cmd, root);
      assert.equal(scan.ok, false, `${cmd} must be unknown: ${scan.reason}`);
    }
    const provable = [
      String.raw`echo hi > out\.txt`,
      String.raw`\cp check.mjs copy\.mjs`,
      String.raw`sort -o sorted\.txt data.txt`,
      String.raw`find \. -name "*.tmp" -delete`,
      String.raw`sed -i 's/x/y/' check\.mjs`,
      String.raw`node check\.mjs`,
      String.raw`echo hi > my\ file.txt`,
      'echo hi>out.txt',
    ];
    for (const cmd of provable) {
      const scan = await commandLocalScan(cmd, root);
      assert.equal(scan.ok, true, `${cmd} stays provable: ${scan.reason}`);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test('479 identity: Venice separator/concat/unicode/ZWSP, dup case, safest all fields', () => {
  const spellings = ['venice/guest', 'venice\\guest', 'venice+guest', 'venice:guest',
    'venice|guest', 'veniceguest', 'VeniceGuest', 'venice\u2010guest', 'venice\u2014guest',
    'venice\u200bguest', 'venice\ufeffguest', 'venice%2dguest', 'venice_guest', 'Venice guest'];
  for (const spelling of spellings) {
    assert.equal(normalizeIdentityPart(spelling), 'venice-guest', spelling);
    assert.equal(isGuestModel({ id: 'x', provider: spelling, auth: 'none' }), true, spelling);
    assert.equal(isGuestModel({ id: 'x', provider: 'gateway', auth: spelling }), true, spelling);
    assert.equal(isGuestModel({ id: spelling, provider: 'gateway', auth: 'none' }), true, spelling);
    const plan = buildFailoverPlan([
      { id: 'x', provider: spelling, auth: 'none', free: true, label: 'x uncensored' },
      { id: 'y', provider: 'horde', auth: 'horde', free: true, label: 'y uncensored' },
    ], new FailureTracker(), {});
    assert.ok(!plan.some((m) => m.id === 'x'), `${spelling} never automatic`);
  }

  const inflated = {
    id: 'DUP', provider: 'horde', auth: 'horde', free: true, source: 'direct',
    label: 'Dup 400B uncensored', params: 400, ctx: 999999, context: 999999,
    contextTokens: 999999, maxTokens: 99999, score: 99, rank: 1, priority: 1,
    health: { status: 'ok', strikes: 0, score: 99 }, speed: 999, quality: 99,
    capabilities: ['tools', 'vision', 'images'], timeoutMs: 999999, timeout: 9999,
    retries: 9, tools: true, verified: true, latencyP50Ms: 10,
    settings: { contextTokens: 999999, maxTokens: 99999, timeoutMs: 999999, retries: 9, health: { status: 'ok', strikes: 0 } },
  };
  const honest = {
    id: 'dup', provider: 'horde', auth: 'horde', free: true, source: 'error-inbox',
    label: 'Dup 8B uncensored', params: 8, ctx: 8192, context: 8192,
    contextTokens: 8192, maxTokens: 512, score: 10, rank: 9, priority: 9,
    health: { status: 'degraded', strikes: 3, score: 10 }, speed: 10, quality: 10,
    capabilities: ['tools'], timeoutMs: 1000, timeout: 100, retries: 1,
    tools: false, verified: false, latencyP50Ms: 9000,
    settings: { contextTokens: 8192, maxTokens: 512, timeoutMs: 1000, retries: 1, health: { status: 'bad', strikes: 5 } },
  };
  const merged = mergeDuplicateModelRows([inflated, honest]);
  assert.equal(merged.length, 1, 'duplicate id case is one route');
  const m = merged[0];
  assert.equal(m.params, 8);
  assert.equal(m.ctx, 8192);
  assert.equal(m.context, 8192);
  assert.equal(m.contextTokens, 8192);
  assert.equal(m.maxTokens, 512);
  assert.equal(m.score, 10);
  assert.equal(m.rank, 9, 'rank safest is worst');
  assert.equal(m.priority, 9, 'priority safest is worst');
  assert.equal(m.health.status, 'degraded');
  assert.equal(m.health.strikes, 3);
  assert.equal(m.health.score, 10);
  assert.equal(m.speed, 10);
  assert.equal(m.quality, 10);
  assert.deepEqual(m.capabilities, ['tools'], 'capabilities intersect');
  assert.equal(m.timeoutMs, 1000);
  assert.equal(m.timeout, 100);
  assert.equal(m.retries, 1);
  assert.equal(m.tools, false);
  assert.equal(m.verified, false);
  assert.equal(m.latencyP50Ms, 9000);
  assert.equal(m.settings.contextTokens, 8192);
  assert.equal(m.settings.maxTokens, 512);
  assert.equal(m.settings.timeoutMs, 1000);
  assert.equal(m.settings.retries, 1);
  assert.equal(m.settings.health.status, 'bad');
  assert.equal(m.settings.health.strikes, 5);
  const plan = buildFailoverPlan([inflated, honest], new FailureTracker(), {});
  assert.equal(plan.length, 1);
  assert.equal(plan[0].params, 8, 'plan carries safest duplicate');
  assert.equal(plan[0].score, 10);
});

test('479 strict served: conflicting identities reject, all present agree', async () => {
  const M = (id, provider, auth = 'none') => ({
    id, provider, auth, free: true, source: 'direct', label: `${id} uncensored`,
  });
  const pinned = M('inferway/qwen4-35b-a3b-uncensored', 'inferway');
  const fallback = M('koboldcpp/RPBizkit-Gemma4-v2-26B-A4B', 'horde', 'horde');
  const conflicts = [
    { servedModel: pinned.id, hordeWorker: 'other/model' },
    { servedModel: pinned.id, guestModel: 'other/model' },
    { servedModel: 'other/model', hordeWorker: pinned.id },
    { servedModel: pinned.id, servedModels: [pinned.id, 'other/model'] },
    { servedModel: pinned.id, servedConflict: true },
    { servedModel: pinned.id, hordeWorker: 42 },
  ];
  for (const extra of conflicts) {
    const completeFn = async (m) => (m.id === pinned.id
      ? okReply('conflicted answer', extra)
      : okReply('fallback answer', { servedModel: fallback.id }));
    const strict = await completeWithFailover([pinned, fallback], [{ role: 'user', content: 'hi' }],
      completeFn, new FailureTracker(), { pinFirst: pinned, pinStrict: true });
    assert.equal(strict.reply.text, 'fallback answer', `conflict ${JSON.stringify(extra)} must reject`);
    assert.ok(strict.attempts.some((a) => a.servedMismatch && a.servedConflict),
      'attempt records the conflict');
  }
  // Agreeing identities pass.
  const agreeFn = async () => okReply('pin answer',
    { servedModel: pinned.id, hordeWorker: pinned.id, guestModel: pinned.id });
  const agree = await completeWithFailover([pinned, fallback], [{ role: 'user', content: 'hi' }],
    agreeFn, new FailureTracker(), { pinFirst: pinned, pinStrict: true });
  assert.equal(agree.reply.text, 'pin answer');
  assert.deepEqual(collectServedIdentities({ servedModel: 'a', hordeWorker: 'b' }).values, ['a', 'b']);
  assert.equal(collectServedIdentities({ servedModel: 'a', hordeWorker: 'a' }).conflict, false);
  const attempt = makeAttempt({
    provider: 'horde', modelId: pinned.id, ok: false, latencyMs: 1,
    error: new Error('x'), servedModel: pinned.id, hordeWorker: 'other/model',
  });
  assert.equal(attempt.servedConflict, true);
  assert.deepEqual(attempt.servedModels, [pinned.id, 'other/model']);

  // Wire conflict: Cohere model vs meta.model, HF model vs model_id.
  const realFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response(
      JSON.stringify({ message: { content: [{ type: 'text', text: 'hello' }] },
        model: 'some/model-uncensored', meta: { model: 'other/model' } }),
      { status: 200, headers: { 'content-type': 'application/json' } });
    const cohere = { id: 'some/model-uncensored', provider: 'cohere', auth: 'cohere', free: true, label: 'cohere uncensored', url: 'https://api.cohere.com/v2/chat' };
    await assert.rejects(
      complete(cohere, [{ role: 'user', content: 'hi' }], {}, [],
        { baseTools: false, stream: false, pinStrict: true }),
      /conflicting served/i, 'wire model/meta conflict rejects strict pin');
    globalThis.fetch = async () => new Response(
      JSON.stringify([{ generated_text: 'hello', model: 'some/model-uncensored', model_id: 'other/model' }]),
      { status: 200, headers: { 'content-type': 'application/json' } });
    const hf = { id: 'some/model-uncensored', provider: 'hf', auth: 'hf', free: true, label: 'hf uncensored', url: 'https://api-inference.huggingface.co/models' };
    await assert.rejects(
      complete(hf, [{ role: 'user', content: 'hi' }], {}, [],
        { baseTools: false, stream: false, pinStrict: true }),
      /conflicting served/i, 'HF model/model_id conflict rejects strict pin');
  } finally { globalThis.fetch = realFetch; }
});

test('479 CC: bound quote mismatch, unknownFees string, hex/string types', () => {
  const base = {
    ok: true, coin: 'BTC', delivery: 'direct own wallet', exactReceive: true,
    evidenceBound: true, boundProvenance: 'fetched-evidence', unknownFees: [], feePct: 0, fixedFeeCad: 0,
    spreadPct: 0, networkFeeCoin: 0, payCad: 30, priceCad: 1000,
    receiveCoin: 0.03, provider: 'Honest', domain: 'honest.example',
  };
  const sol = { ...base, provider: 'SolRow', coin: 'SOL', priceCad: 3000, receiveCoin: 0.01 };
  const bound = { coin: 'BTC', payCad: 30, priceCad: 1000 };
  assert.equal(providerRowUncertainty(base, bound).verified, true);
  assert.equal(providerRowUncertainty(sol, bound).verified, false,
    'SOL 3000 row in 30 BTC ranking never verified exact');
  assert.equal(providerRowUncertainty({ ...base, payCad: 3000, receiveCoin: 3 }, bound).verified, false,
    'pay mismatch never verified');
  assert.equal(providerRowUncertainty({ ...base, priceCad: 3000, receiveCoin: 0.01 }, bound).verified, false,
    'price mismatch never verified');
  assert.equal(providerRowUncertainty({ ...base, unknownFees: 'network fee unknown' }, bound).verified, false,
    'unknownFees string is not an empty list');
  assert.equal(providerRowUncertainty({ ...base, unknownFees: [42] }, bound).verified, false);
  for (const patch of [{ feePct: '0x0' }, { feePct: '0' }, { receiveCoin: '0.03' },
    { payCad: '30' }, { priceCad: '0x3e8' }, { networkFeeCoin: false }, { minFeeCad: '0' }]) {
    assert.equal(providerRowUncertainty({ ...base, ...patch }, bound).verified, false,
      `strict types: ${JSON.stringify(patch)}`);
  }
  const picked = pickRoute([sol, base], bound);
  assert.equal(picked.provider, 'Honest');
  assert.equal(picked.exactReceive, true);
  assert.equal(pickRoute([sol], bound), null, 'bound-mismatched row alone never routes');
  const hexPicked = pickRoute([{ ...base, provider: 'HexFee', feePct: '0x0' }], bound);
  assert.ok(!hexPicked || hexPicked.exactReceive !== true, 'hex fee never exact');
  const ranking = formatProviderRanking([sol, base], { ...bound, source: 'test', fetchedAt: 'now' });
  assert.ok(!/SolRow.*\(exact/.test(ranking), 'ranking never prints SOL row exact in BTC');
  assert.ok(/Honest.*\(exact 0\.03\)/.test(ranking));
  assert.ok(!/best SolRow/.test(ranking));
});

test('479 anchor: switch/correction/actually/never/banned/do-not/arrow/scrap/from-now supersede', () => {
  for (const correction of [
    'Switch to SQLite', 'Switching to SQLite', 'Correction: use SQLite',
    'Correction: SQLite', 'Actually use SQLite', 'Actually, use SQLite',
    'Never use Postgres, use SQLite', 'Postgres is banned, use SQLite',
    'Do not use Postgres, use SQLite', "Don't use Postgres, use SQLite",
    'SQLite not Postgres', 'SQLite, not Postgres', 'Postgres -> SQLite',
    'Postgres → SQLite', 'Scrap Postgres, new plan: SQLite',
    'New plan: use SQLite', 'New plan: SQLite', 'From now on use SQLite',
    'From now use SQLite', 'From now on, we use SQLite',
  ]) {
    const constraints = extractConstraints(`Must use Postgres for storage. ${correction}`);
    assert.ok(constraints.some((c) => /SQLite/.test(c)), correction);
    assert.ok(!constraints.some((c) => /Must use Postgres/.test(c)),
      `${correction} supersedes: ${JSON.stringify(constraints)}`);
  }
  for (const ban of ['Never use Postgres', 'Postgres is banned', 'Scrap Postgres',
    'Do not use Postgres']) {
    const constraints = extractConstraints(`Must use Postgres for storage. ${ban}`);
    assert.ok(!constraints.some((c) => /Must use Postgres/.test(c)),
      `${ban} supersedes must-use`);
  }
  assert.ok(extractConstraints('Must use Postgres for storage. Do not delete prod')
    .some((c) => /Must use Postgres/.test(c)), 'bare do-not ban is not a correction');
  assert.ok(!extractConstraints('Update the file please. Must keep tests green')
    .some((c) => /Update the file/.test(c)), 'ordinary update is not a correction');
});

test('479 residuals: secret labels, session titles, snag null milestone', async () => {
  const lines = [
    'token value: abc123456', 'api key: def123456', 'access token is ghi123456',
    'token is jkl123456', 'secret key mno123456', 'token pqr123456',
    '[token] stu123456', '[api-key] vwx123456', '(secret) yza123456',
    'token|bcd123456', 'token | efg123456', 'token||hij123456',
    'token%3Dklm123456', 'access_token%3dnop123456', 'token&#61;qrs123456',
    'https://x.test/cb?token%3Dtuv123456&ok=1',
  ];
  for (const line of lines) {
    const redacted = redactAllSecrets(line);
    assert.ok(!/[a-z]{3}123456/.test(redacted), `${line} redacted: ${redacted}`);
    assert.ok(secretKinds(line).length > 0, `${line} has kinds`);
    assert.deepEqual(secretKinds(redacted), [], `${line} clean after`);
    assert.equal(redactAllSecrets(redacted), redacted, 'idempotent');
  }
  assert.ok(redactAllSecrets('https://x.test/cb?token%3Dtuv123456&ok=1').includes('ok=1'));
  assert.equal(redactAllSecrets('token count is 42'), 'token count is 42');
  assert.equal(redactAllSecrets('token is expired'), 'token is expired');
  assert.equal(redactAllSecrets('author id: jay123456'), 'author id: jay123456');

  // Session create/related/rename titles redact in return values.
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tc-audit479-session-'));
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'tc-audit479-ws-'));
  try {
    const store = new SessionStore(dir, { workspace });
    const meta = await store.create('token value: title123456 storage sqlite');
    assert.ok(!meta.title.includes('title123456'), 'create title redacted in return');
    const renamed = await store.rename(meta.id, 'api key: rename123456 storage sqlite');
    assert.ok(!renamed.title.includes('rename123456'), 'rename title redacted in return');
    // Crafted legacy header with secret title + related topic words.
    const legacy = await store.create('storage sqlite planning');
    await writeFile(path.join(dir, `${legacy.id}.jsonl`), [
      JSON.stringify({ type: 'meta', id: legacy.id, title: 'storage sqlite token|legacy123456', workspace, created: '2026-12-26T00:00:00Z', updated: '2026-12-26T00:00:00Z' }),
      JSON.stringify({ type: 'msg', role: 'user', content: 'hi' }),
    ].join('\n') + '\n');
    const related = await store.related('storage sqlite planning', workspace, meta.id);
    assert.ok(related.length >= 1, 'related finds topic session');
    assert.ok(!JSON.stringify(related).includes('legacy123456'),
      'related title redacted');
    const forked = await store.fork(meta.id, 'token%3Dfork123456');
    assert.ok(!forked.title.includes('fork123456'), 'fork title redacted in return');
    const saved = await readFile(path.join(dir, `${meta.id}.jsonl`), 'utf8');
    assert.ok(!saved.includes('title123456') && !saved.includes('rename123456'));
  } finally {
    await rm(dir, { recursive: true, force: true });
    await rm(workspace, { recursive: true, force: true });
  }

  // Null-state milestone decays once, not every lap.
  const breaker = new LoopBreaker();
  const trip = (fp) => {
    for (let i = 0; i < 3; i += 1) breaker.note({ fingerprint: fp, shape: fp, stateKey: 's0' });
  };
  trip('a');
  assert.equal(breaker.trips, 1);
  breaker.note({ progressed: true, milestone: true, stateKey: null });
  assert.equal(breaker.trips, 0, 'first null milestone decays');
  trip('b');
  assert.equal(breaker.trips, 1);
  breaker.note({ progressed: true, milestone: true });
  assert.equal(breaker.trips, 1, 'repeat null milestone does not decay again');
  breaker.note({ progressed: true, milestone: true, stateKey: '' });
  assert.equal(breaker.trips, 1, 'empty-state milestone is null-state');
  breaker.note({ progressed: true, milestone: true, stateKey: 's9' });
  assert.equal(breaker.trips, 0, 'distinct-state milestone decays');
});
