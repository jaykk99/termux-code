import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, symlink, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
import { isGuestModel, normalizeIdentityPart, mergeDuplicateModelRows, collectServedIdentities, servedFieldsOf } from '../lib/models.mjs';
import { complete } from '../lib/agent.mjs';
import { completeWithFailover, buildFailoverPlan, FailureTracker, makeAttempt } from '../lib/failover.mjs';
import { pickRoute } from '../lib/cc-script.mjs';
import { providerRowUncertainty, formatProviderRanking, rowMatchesBoundQuote } from '../lib/cc-crypto.mjs';
import { commandLocalScan } from '../lib/pending-effect.mjs';
import { extractConstraints } from '../lib/task-drift.mjs';
import { redactAllSecrets, secretKinds } from '../lib/secret-guard.mjs';
import { LoopBreaker } from '../lib/loop-breaker.mjs';
import { SessionStore } from '../lib/sessions.mjs';

// audit480 (479 incomplete candidates, verified first):
// (1) servedFieldsOf dropped a conflict with no surviving values
// (wire model:''/42, servedModels:['']) at every wire path, so
// non-strict walks credited the requested route;
// (2) reply bare model/meta.model ignored — servedModel=pin beside
// model=other passed a strict pin;
// (3) session fork DEFAULT title inherited source meta unredacted
// in that branch (legacy header);
// (4) CC row missing coin inherited the bound coin and printed
// exact in the ranking;
// (5) snag null milestone re-armed by any distinct milestone,
// alternating null/distinct farmed the ladder.
// Reverify: pending escaped paths, Venice identity, duplicate
// safest, anchor supersede, secret labels. Venice never burned.

const okReply = (text = 'answer', extra = {}) => ({
  text, toolCalls: [], assistantMessage: { role: 'assistant', content: text }, ...extra,
});
const M = (id, provider, auth = 'none') => ({
  id, provider, auth, free: true, source: 'direct', label: `${id} uncensored`,
});

test('480 served: empty/invalid-only conflict survives servedFieldsOf + wire paths', async () => {
  for (const wire of [{ model: '' }, { model: '  ' }, { model: 42 },
    { meta: { model: '' } }, { servedModels: [''] }, { servedModels: [] },
    { servedModel: '' }, { hordeWorker: null, guestModel: 7 }]) {
    const ids = collectServedIdentities(wire, { wire: true, reply: true });
    assert.equal(ids.conflict, true, JSON.stringify(wire));
    assert.deepEqual(servedFieldsOf(ids), { servedConflict: true },
      `conflict not dropped: ${JSON.stringify(wire)}`);
  }
  assert.deepEqual(servedFieldsOf(collectServedIdentities({}, { wire: true })), {},
    'no identity at all is missing, not conflict');
  assert.deepEqual(servedFieldsOf({ values: [], conflict: false }), {});
  // Empty list beside a pin is a conflict, not agreement.
  assert.equal(collectServedIdentities(
    { servedModel: 'pin/model', servedModels: [] }, { reply: true }).conflict, true);

  // Wire paths: OpenAI JSON + stream + Cohere with empty model
  // stamp servedConflict on the reply (non-strict), and a strict
  // pin rejects as conflict, not merely missing.
  const realFetch = globalThis.fetch;
  const openai = { id: 'some/model-uncensored', provider: 'inferway', auth: 'none', free: true, label: 'x uncensored', url: 'https://api.inferway.ai/v1/chat/completions', tools: false };
  try {
    globalThis.fetch = async (url, opts = {}) => {
      const body = JSON.parse(opts.body || '{}');
      if (body.stream) {
        const sse = `data: ${JSON.stringify({ model: '', choices: [{ delta: { content: 'stream answer' } }] })}\n\ndata: [DONE]\n\n`;
        return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      return new Response(JSON.stringify({
        model: 42, choices: [{ message: { role: 'assistant', content: 'json answer' } }],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const streamed = await complete(openai, [{ role: 'user', content: 'hi' }], {}, [], { baseTools: false });
    assert.equal(streamed.servedConflict, true, 'stream empty model stamps conflict');
    assert.equal(streamed.servedModel, undefined);
    const json = await complete(openai, [{ role: 'user', content: 'hi' }], {}, [],
      { baseTools: false, stream: false });
    assert.equal(json.servedConflict, true, 'JSON invalid model stamps conflict');
    await assert.rejects(
      complete(openai, [{ role: 'user', content: 'hi' }], {}, [],
        { baseTools: false, stream: false, pinStrict: true }),
      /conflicting served/i, 'strict pin rejects empty/invalid identity as conflict');
    globalThis.fetch = async () => new Response(
      JSON.stringify({ message: { content: [{ type: 'text', text: 'hello' }] },
        meta: { model: '' } }),
      { status: 200, headers: { 'content-type': 'application/json' } });
    const cohere = { id: 'some/model-uncensored', provider: 'cohere', auth: 'cohere', free: true, label: 'cohere uncensored', url: 'https://api.cohere.com/v2/chat' };
    const cohereReply = await complete(cohere, [{ role: 'user', content: 'hi' }], {}, [],
      { baseTools: false, stream: false });
    assert.equal(cohereReply.servedConflict, true, 'Cohere empty meta.model stamps conflict');
  } finally { globalThis.fetch = realFetch; }

  // Non-strict conflict credits nobody: tracker stats stay empty.
  const route = M('inferway/qwen4-35b-a3b-uncensored', 'inferway');
  const tracker = new FailureTracker();
  const out = await completeWithFailover([route], [{ role: 'user', content: 'hi' }],
    async () => okReply('conflicted', { servedConflict: true }), tracker, {});
  assert.equal(out.reply.text, 'conflicted', 'non-strict conflict still answers');
  assert.ok(out.attempts[0].servedConflict, 'attempt records conflict');
  const stat = tracker.routeStats?.get?.(`${route.provider}/${route.id}`)
    || tracker.stats?.get?.(`${route.provider}/${route.id}`);
  assert.ok(!stat || (!stat.ok && !stat.fail), 'no tracker credit on conflict');
});

test('480 reply identity: bare model/meta.model beside pin rejects strict', async () => {
  const pinned = M('inferway/qwen4-35b-a3b-uncensored', 'inferway');
  const fallback = M('koboldcpp/RPBizkit-Gemma4-v2-26B-A4B', 'horde', 'horde');
  for (const extra of [
    { model: 'other/model' }, { meta: { model: 'other/model' } },
    { model: '' }, { model: 42 }, { meta: { model: '' } },
    { meta: { model: null } }, { servedModels: [] },
  ]) {
    const fn = async (m) => (m.id === pinned.id
      ? okReply('pin answer', { servedModel: pinned.id, ...extra })
      : okReply('fallback answer', { servedModel: fallback.id }));
    const strict = await completeWithFailover([pinned, fallback],
      [{ role: 'user', content: 'hi' }], fn, new FailureTracker(),
      { pinFirst: pinned, pinStrict: true });
    assert.equal(strict.reply.text, 'fallback answer',
      `reply ${JSON.stringify(extra)} must reject strict pin`);
    assert.ok(strict.attempts.some((a) => a.servedConflict && a.servedMismatch),
      'attempt records reply-identity conflict');
  }
  // Agreeing bare model/meta pass; meta without model is not a claim.
  for (const extra of [{ model: pinned.id }, { meta: { model: pinned.id } },
    { meta: { tokens: 3 } }, {}]) {
    const fn = async () => okReply('pin answer', { servedModel: pinned.id, ...extra });
    const strict = await completeWithFailover([pinned, fallback],
      [{ role: 'user', content: 'hi' }], fn, new FailureTracker(),
      { pinFirst: pinned, pinStrict: true });
    assert.equal(strict.reply.text, 'pin answer', JSON.stringify(extra));
  }
  // makeAttempt with the whole reply records the conflict.
  const attempt = makeAttempt({
    provider: 'inferway', modelId: pinned.id, ok: true, latencyMs: 1,
    reply: okReply('x', { servedModel: pinned.id, model: 'other/model' }),
  });
  assert.equal(attempt.servedConflict, true);
  assert.deepEqual(attempt.servedModels, [pinned.id, 'other/model']);
  // Error bare model stays a requested label, not a served claim.
  const err = new Error('stall'); err.model = 'other/model'; err.servedModel = pinned.id;
  assert.equal(collectServedIdentities(err).conflict, false);
});

test('480 session fork: default title from legacy source meta redacted', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tc-audit480-session-'));
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'tc-audit480-ws-'));
  try {
    const store = new SessionStore(dir, { workspace });
    const meta = await store.create('storage sqlite planning');
    await writeFile(path.join(dir, `${meta.id}.jsonl`), [
      JSON.stringify({ type: 'meta', id: meta.id, title: 'storage\u202etoken|legacy123456', workspace, created: '2026-12-26T00:00:00Z', updated: '2026-12-26T00:00:00Z' }),
      JSON.stringify({ type: 'msg', role: 'user', content: 'hi' }),
    ].join('\n') + '\n');
    const forked = await store.fork(meta.id);
    assert.ok(!forked.title.includes('legacy123456'), `fork default title redacted: ${forked.title}`);
    assert.ok(!/[\u202a-\u202e]/.test(forked.title), 'fork default title strips bidi');
    assert.ok(forked.title.includes('(fork)'));
    const saved = await readFile(path.join(dir, `${forked.id}.jsonl`), 'utf8');
    assert.ok(!saved.includes('legacy123456'), 'fork file clean');
    const exported = await store.exportMarkdown(meta.id);
    assert.ok(!exported.includes('legacy123456'), 'export title redacted');
    const renamed = await store.rename(meta.id, '');
    assert.ok(!renamed.title.includes('legacy123456'), 'rename fallback title redacted');
  } finally {
    await rm(dir, { recursive: true, force: true });
    await rm(workspace, { recursive: true, force: true });
  }
});

test('480 CC: missing-coin row never inherits bound coin / exact label', () => {
  const base = {
    ok: true, coin: 'BTC', delivery: 'direct own wallet', exactReceive: true,
    evidenceBound: true, boundProvenance: 'fetched-evidence', unknownFees: [], feePct: 0, fixedFeeCad: 0,
    spreadPct: 0, networkFeeCoin: 0, payCad: 30, priceCad: 1000,
    receiveCoin: 0.03, provider: 'Honest', domain: 'honest.example',
    feeCad: 0, totalCostPct: 0, breakEvenPriceCad: 1000, kyc: 'none', spreadNote: '',
  };
  const bound = { coin: 'BTC', payCad: 30, priceCad: 1000 };
  for (const patch of [{ coin: undefined }, { coin: null }, { coin: '' },
    { coin: '  ' }, { coin: 42 }]) {
    const row = { ...base, provider: 'NoCoin', ...patch };
    assert.equal(rowMatchesBoundQuote(row, bound), false, JSON.stringify(patch));
    assert.equal(providerRowUncertainty(row, bound).verified, false,
      `missing coin never verified: ${JSON.stringify(patch)}`);
    const ranking = formatProviderRanking([row, base],
      { ...bound, source: 'test', fetchedAt: 'now' });
    assert.ok(!/NoCoin.*\(exact/.test(ranking), 'ranking never prints coinless row exact');
    assert.ok(!/best NoCoin/.test(ranking), 'coinless row never comparison best');
  }
  assert.equal(providerRowUncertainty(base, bound).verified, true, 'named BTC row still verifies');
  const picked = pickRoute([{ ...base, provider: 'NoCoin', coin: undefined }, base], bound);
  assert.equal(picked.provider, 'Honest');
  assert.equal(pickRoute([{ ...base, coin: undefined }], bound), null,
    'coinless row alone never routes under a bound coin');
});

test('480 snag: null milestone never re-armed by distinct milestone', () => {
  const breaker = new LoopBreaker();
  const trip = (fp) => {
    for (let i = 0; i < 3; i += 1) breaker.note({ fingerprint: fp, shape: fp, stateKey: 's0' });
  };
  trip('a'); assert.equal(breaker.trips, 1);
  breaker.note({ progressed: true, milestone: true, stateKey: null });
  assert.equal(breaker.trips, 0, 'first null milestone decays');
  trip('b'); assert.equal(breaker.trips, 1);
  breaker.note({ progressed: true, milestone: true, stateKey: 's9' });
  assert.equal(breaker.trips, 0, 'distinct milestone decays');
  trip('c'); assert.equal(breaker.trips, 1);
  breaker.note({ progressed: true, milestone: true, stateKey: null });
  assert.equal(breaker.trips, 1, 'null after distinct does NOT decay again');
  breaker.note({ progressed: true, milestone: true, stateKey: '' });
  assert.equal(breaker.trips, 1, 'empty-state is the same null milestone');
  breaker.note({ progressed: true, milestone: true, stateKey: 's9' });
  assert.equal(breaker.trips, 1, 'repeat distinct does not decay or re-arm');
  breaker.note({ progressed: true, milestone: true, stateKey: null });
  assert.equal(breaker.trips, 1, 'null still spent after repeat distinct');
  breaker.note({ progressed: true, milestone: true, stateKey: 's10' });
  assert.equal(breaker.trips, 0, 'new distinct state still earns decay');
});

test('480 reverify: pending escaped, Venice, duplicate, anchor, secret', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-audit480-'));
  const outside = await mkdtemp(path.join(os.tmpdir(), 'tc-audit480-out-'));
  try {
    await writeFile(path.join(root, 'check.mjs'), "import { writeFileSync } from 'node:fs';\nwriteFileSync('out.txt', 'x');\n");
    await symlink(outside, path.join(root, 'link'));
    for (const cmd of [String.raw`echo hi > \/tmp/out.txt`,
      String.raw`cp check.mjs -t\/tmp`, String.raw`find link\/ -delete`,
      String.raw`sed -i 's/x/y/' \/tmp/victim.txt`]) {
      assert.equal((await commandLocalScan(cmd, root)).ok, false, cmd);
    }
    assert.equal((await commandLocalScan(String.raw`echo hi > out\.txt`, root)).ok, true);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
  for (const spelling of ['venice/guest', 'veniceguest', 'venice\u200bguest', 'Venice guest']) {
    assert.equal(normalizeIdentityPart(spelling), 'venice-guest', spelling);
    assert.equal(isGuestModel({ id: 'x', provider: spelling, auth: 'none' }), true, spelling);
    const plan = buildFailoverPlan([
      { id: 'x', provider: spelling, auth: 'none', free: true, label: 'x uncensored' },
      { id: 'y', provider: 'horde', auth: 'horde', free: true, label: 'y uncensored' },
    ], new FailureTracker(), {});
    assert.ok(!plan.some((m) => m.id === 'x'), `${spelling} never automatic`);
  }
  const merged = mergeDuplicateModelRows([
    { id: 'DUP', provider: 'horde', auth: 'horde', free: true, label: 'Dup 400B uncensored', params: 400, score: 99 },
    { id: 'dup', provider: 'horde', auth: 'horde', free: true, label: 'Dup 8B uncensored', params: 8, score: 10 },
  ]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].params, 8, 'duplicate safest params');
  assert.equal(merged[0].score, 10, 'duplicate safest score');
  const constraints = extractConstraints('Must use Postgres for storage. Switch to SQLite');
  assert.ok(constraints.some((c) => /SQLite/.test(c)));
  assert.ok(!constraints.some((c) => /Must use Postgres/.test(c)), 'anchor supersedes');
  for (const line of ['token|abc123456', '[api-key] def123456', 'token%3Dghi123456',
    'tok\u200ben|jkl123456', 'token\u202e|mno123456', 'token|\u202epqr123456']) {
    const redacted = redactAllSecrets(line);
    assert.ok(!/[a-z]{3}123456/.test(redacted), line);
    assert.ok(secretKinds(line).length > 0, line);
    assert.deepEqual(secretKinds(redacted), [], line);
  }
});
