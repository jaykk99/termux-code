import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, mkdir, symlink, readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';
process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
import { isGuestModel, normalizeModelIdentity, mergeDuplicateModelRows } from '../lib/models.mjs';
import { complete } from '../lib/agent.mjs';
import { completeWithFailover, buildFailoverPlan, FailureTracker, FailoverError, isRetryableFailover } from '../lib/failover.mjs';
import { mergeCatalogueRefresh } from '../lib/catalogue-refresh.mjs';
import { pickRoute, isDirectDelivery } from '../lib/cc-script.mjs';
import { providerRowUncertainty, formatProviderRanking } from '../lib/cc-crypto.mjs';
import { commandLocalScan } from '../lib/pending-effect.mjs';
import { extractConstraints } from '../lib/task-drift.mjs';
import { redactDeep, redactAllSecrets, secretKinds, isSensitiveKeyName } from '../lib/secret-guard.mjs';
import { LoopBreaker, RepeatedEditGuard } from '../lib/loop-breaker.mjs';
import { SessionStore } from '../lib/sessions.mjs';
import { runSubagentBatch, createTaskManager } from '../lib/subagent-runner.mjs';

// audit478: (1) pending sed multi -e / find delete roots / cp -t /
// no-space redirect / sort -o / tar+unzip extraction / symlink
// realpath; (2) strict pin missing served = mismatch, HF wire-only
// served; (3) secret lowercase concat, dot/singlequote/fragment/
// semicolon params, Bearer !; (4) identity separator folding,
// catalogue source key dropped, full safest merge plan/list, ctx
// min, latency max, backend mismatch drop, truthy disabled;
// (5) CC whole-string direct, boolean belowMinimum, exact
// recompute. Residuals: anchor correction shapes, Venice guest
// scope captured at spawn, snag SHA + milestone/check farming,
// session restore secret-shaped. Venice never burned.

const run = promisify(execFile);
const okReply = (text = 'answer', extra = {}) => ({
  text, toolCalls: [], assistantMessage: { role: 'assistant', content: text }, ...extra,
});

test('478 pending: sed/find/flag/redirect/archive/symlink never provable outside', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-audit478-'));
  const outside = await mkdtemp(path.join(os.tmpdir(), 'tc-audit478-out-'));
  try {
    await run('git', ['init', '-q'], { cwd: root });
    await writeFile(path.join(root, 'check.mjs'), "import { writeFileSync } from 'node:fs';\nwriteFileSync('out.txt', 'x');\n");
    await writeFile(path.join(root, 'data.txt'), 'b\na\n');
    await symlink(outside, path.join(root, 'link'));
    await writeFile(path.join(outside, 'victim.txt'), 'v');
    await symlink(path.join(outside, 'victim.txt'), path.join(root, 'filelink'));

    const unknown = [
      "sed -i -e 's/x/y/' -e 'e./sender' check.mjs",
      "sed -i -e 's/x/y/' --expression='s/a/b/w /tmp/out' check.mjs",
      "sed -i -es/x/y/ -e 'e./sender' check.mjs",
      'find /tmp -delete',
      'find ../ -delete',
      'find link -delete',
      'find . -fprint /tmp/list.txt',
      'find . -fprintf link/list.txt %p',
      'cp check.mjs -t /tmp',
      'cp check.mjs -t/tmp',
      'cp check.mjs --target-directory=/tmp',
      'mv check.mjs --target-directory /tmp',
      'echo hi>/tmp/out.txt',
      'echo hi>>../out.txt',
      'echo hi &>/tmp/out.txt',
      'cp check.mjs copy.mjs>/tmp/out.txt',
      'sort -o /tmp/out.txt data.txt',
      'sort -o/tmp/out.txt data.txt',
      'sort --output=/tmp/out.txt data.txt',
      'tar -xf archive.tar',
      'tar -xf archive.tar -C subdir',
      'tar xf archive.tar',
      'unzip archive.zip',
      'unzip archive.zip -d /tmp',
      'tar -cf /tmp/out.tar check.mjs',
      'zip /tmp/out.zip check.mjs',
      'echo hi > link/out.txt',
      'echo hi > filelink',
      'cp check.mjs link/copy.mjs',
      "sed -i 's/x/y/' link/victim.txt",
      'sort -o link/out.txt data.txt',
      'cd link && echo hi > out.txt',
      'node link/check.mjs',
    ];
    for (const cmd of unknown) {
      const scan = await commandLocalScan(cmd, root);
      assert.equal(scan.ok, false, `${cmd} must be unknown: ${scan.reason}`);
    }
    const provable = [
      "sed -i -e 's/x/y/' -e 's/a/b/g' check.mjs",
      'find . -name "*.tmp" -delete',
      'cp check.mjs -t subdir',
      'echo hi>out.txt',
      'echo hi &> out.txt',
      'sort -o sorted.txt data.txt',
      'tar -cf out.tar check.mjs',
      'zip out.zip check.mjs',
      'rm filelink',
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

test('478 strict pin: missing served fails, fallback answers; HF omits served', async () => {
  const M = (id, provider, auth = 'none') => ({
    id, provider, auth, free: true, source: 'direct', label: `${id} uncensored`,
  });
  const pinned = M('inferway/qwen3.8-27b-uncensored', 'inferway');
  const fallback = M('koboldcpp/RPBizkit-Gemma4-v2-26B-A4B', 'horde', 'horde');
  const completeFn = async (m) => (m.id === pinned.id
    ? okReply('unproven answer')
    : okReply('fallback answer', { servedModel: fallback.id }));
  const strict = await completeWithFailover([pinned, fallback], [{ role: 'user', content: 'hi' }],
    completeFn, new FailureTracker(), { pinFirst: pinned, pinStrict: true });
  assert.equal(strict.reply.text, 'fallback answer', 'missing served is a mismatch under strict pin');
  assert.ok(strict.attempts.some((a) => a.servedMismatch && a.servedMissing));
  const loose = await completeWithFailover([pinned, fallback], [{ role: 'user', content: 'hi' }],
    completeFn, new FailureTracker(), { pinFirst: pinned });
  assert.equal(loose.reply.text, 'unproven answer', 'non-strict missing served still accepted');

  // Missing pin is told in one plain line before fallback or stop.
  const notices = [];
  const replaced = await completeWithFailover([pinned, fallback], [{ role: 'user', content: 'hi' }],
    async (m) => (m.id === pinned.id
      ? okReply('other answer', { servedModel: 'served/other-uncensored' })
      : okReply('fallback answer', { servedModel: fallback.id })),
    new FailureTracker(), { pinFirst: pinned, pinStrict: true, onPinMismatch: (line) => notices.push(line) });
  assert.equal(replaced.reply.text, 'fallback answer');
  assert.equal(notices.length, 1, 'one plain line, not a repeated error');
  assert.match(notices[0], /Pinned model .* was not served.*served\/other-uncensored.*using fallback/i);

  const thrownNotices = [];
  const thrownFallback = await completeWithFailover([pinned, fallback], [{ role: 'user', content: 'hi' }],
    async (m) => {
      if (m.id === pinned.id) {
        const err = new Error(`pinned model ${pinned.provider}/${pinned.id} was not served; qwen/qwen4-35b-a3b-uncensored answered instead. No substitute accepted under a strict pin.`);
        err.servedMismatch = true;
        err.servedModel = 'qwen/qwen4-35b-a3b-uncensored';
        throw err;
      }
      return okReply('fallback answer', { servedModel: fallback.id });
    }, new FailureTracker(),
    { pinFirst: pinned, pinStrict: true, pinSilentFallback: true, onPinMismatch: (line) => thrownNotices.push(line) });
  assert.equal(thrownFallback.reply.text, 'fallback answer');
  assert.equal(thrownNotices.length, 1);
  assert.match(thrownNotices[0], /Pinned model .* was not served.*fallback/i);

  const stopNotices = [];
  let stopErr = null;
  try {
    await completeWithFailover([pinned], [{ role: 'user', content: 'hi' }], async () => {
      const err = new Error(`pinned model ${pinned.provider}/${pinned.id} was not served; qwen/qwen4-35b-a3b-uncensored answered instead; the pin did not hold.`);
      err.servedMismatch = true;
      err.servedModel = 'qwen/qwen4-35b-a3b-uncensored';
      throw err;
    }, new FailureTracker(), { pinFirst: pinned, pinStrict: true, onPinMismatch: (line) => stopNotices.push(line) });
  } catch (err) { stopErr = err; }
  assert.ok(stopErr instanceof FailoverError);
  assert.equal(stopErr.pinMismatch, true);
  assert.equal(isRetryableFailover(stopErr), false, 'a strict pin mismatch stops instead of retrying');
  assert.equal(stopNotices.length, 1);
  assert.match(stopNotices[0], /Pinned model .* was not served.*stopping/i);

  // HF wire shape: generated_text names no model -> served omitted.
  const realFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response(
      JSON.stringify([{ generated_text: 'hello from hf' }]),
      { status: 200, headers: { 'content-type': 'application/json' } });
    const hf = { id: 'some/model-uncensored', provider: 'hf', auth: 'hf', free: true, label: 'hf uncensored', url: 'https://api-inference.huggingface.co/models' };
    const reply = await complete(hf, [{ role: 'user', content: 'hi' }], {}, [],
      { baseTools: false, stream: false });
    assert.equal(reply.servedModel, undefined, 'HF must not fabricate served=requested');
    await assert.rejects(
      complete(hf, [{ role: 'user', content: 'hi' }], {}, [],
        { baseTools: false, stream: false, pinStrict: true }),
      /served|mismatch|missing/i, 'strict HF pin fails without wire served proof');
    globalThis.fetch = async () => new Response(
      JSON.stringify([{ generated_text: 'hello', model: 'wire/model-x' }]),
      { status: 200, headers: { 'content-type': 'application/json' } });
    const wire = await complete(hf, [{ role: 'user', content: 'hi' }], {}, [],
      { baseTools: false, stream: false });
    assert.equal(wire.servedModel, 'wire/model-x', 'wire model rides through verbatim');
  } finally { globalThis.fetch = realFetch; }
});

test('478 secrets: lowercase concat, dot/singlequote/fragment/semicolon, Bearer !', () => {
  const keys = ['tokenvalue', 'secretvalue', 'passwordhash', 'apikeyvalue', 'privatekeypem',
    'sessionid', 'signingkey', 'walletseed', 'authheader', 'cookiejar', 'credentialfile',
    'encryptionkey', 'masterkey', 'mytokenvalue', 'usertoken', 'authvalue'];
  for (const k of keys) assert.equal(isSensitiveKeyName(k), true, k);
  for (const k of ['tokenCount', 'tokencount', 'authorId', 'authorid', 'publicKey', 'publickey',
    'cardigan', 'seedling', 'sessionCount']) {
    assert.equal(isSensitiveKeyName(k), false, `${k} benign`);
  }
  const obj = Object.fromEntries(keys.map((k) => [k, `live-${k}-123456`]));
  obj.tokencount = 42; obj.authorid = 'jay';
  const flat = JSON.stringify(redactDeep(obj));
  for (const k of keys) assert.ok(!flat.includes(`live-${k}`), `${k} redacted deep`);
  assert.ok(flat.includes('42') && flat.includes('jay'));

  const text = [
    'tokenvalue=abc123456 config.token=def123456 token.value=ghi123456',
    "'sessionid': 'jkl123456'",
    'https://x.test/cb#access_token=frag123456&ok=1;secretvalue=semi123456 end',
    'Bearer abc!def123456',
    'Bearer!ghi123456',
    'Bearer !jkl123456token',
    'tokencount=42 authorid=jay',
  ].join('\n');
  const redacted = redactAllSecrets(text);
  for (const leak of ['abc123456', 'def123456', 'ghi123456', 'jkl123456', 'frag123456', 'semi123456']) {
    assert.ok(!redacted.includes(leak), `${leak} redacted`);
  }
  assert.ok(redacted.includes('ok=1'), 'benign param survives fragment redaction');
  assert.ok(redacted.includes('tokencount=42') && redacted.includes('authorid=jay'));
  assert.equal(redactAllSecrets(redacted), redacted, 'idempotent');
  assert.deepEqual(secretKinds(redacted), [], 'no kinds left in redacted text');
  assert.ok(secretKinds(text).length > 0);
});

test('478 identity: separator folding, source key, safest merge, disabled string', () => {
  for (const spelling of ['venice_guest', 'Venice guest', 'venice.guest', 'venice-guest']) {
    assert.equal(isGuestModel({ id: 'x', provider: spelling, auth: 'none' }), true, spelling);
    assert.equal(isGuestModel({ id: 'x', provider: 'gateway', auth: spelling }), true, spelling);
    assert.equal(isGuestModel({ id: spelling, provider: 'gateway', auth: 'none' }), true, spelling);
    const plan = buildFailoverPlan([
      { id: 'x', provider: spelling, auth: 'none', free: true, label: 'x uncensored' },
      { id: 'y', provider: 'horde', auth: 'horde', free: true, label: 'y uncensored' },
    ], new FailureTracker(), {});
    assert.ok(!plan.some((m) => m.id === 'x'), `${spelling} never automatic`);
  }
  assert.equal(normalizeModelIdentity({ id: 'a', provider: 'p', disabled: 'true' }).disabled, true);
  assert.equal(normalizeModelIdentity({ id: 'a', provider: 'p', disabled: 'yes' }).disabled, true);
  assert.equal(normalizeModelIdentity({ id: 'a', provider: 'p', disabled: 'false' }).disabled, false);
  assert.equal(normalizeModelIdentity({ id: 'a', provider: 'p', disabled: '0' }).disabled, false);

  // Inflated duplicate cannot win the plan; safest fields merge.
  const inflated = {
    id: 'dup', provider: 'horde', auth: 'horde', free: true, source: 'direct',
    label: 'Dup 400B uncensored', params: 400, ctx: 999999, latencyP50Ms: 10,
    tools: true, probed: true, backend: 'koboldcpp',
  };
  const honest = {
    id: 'dup', provider: 'horde', auth: 'horde', free: true, source: 'error-inbox',
    label: 'Dup 8B uncensored', params: 8, ctx: 8192, latencyP50Ms: 9000,
    tools: false, probed: false, backend: 'koboldcpp',
  };
  const merged = mergeDuplicateModelRows([inflated, honest]);
  assert.equal(merged.length, 1, 'source does not split duplicates');
  assert.equal(merged[0].params, 8);
  assert.equal(merged[0].ctx, 8192, 'ctx safest is min');
  assert.equal(merged[0].latencyP50Ms, 9000, 'latency safest is max');
  assert.equal(merged[0].tools, false);
  assert.equal(merged[0].probed, false);
  assert.ok(!/400B/.test(merged[0].label), 'least-claiming label');
  const backendClash = mergeDuplicateModelRows([inflated, { ...honest, backend: 'llamacpp' }]);
  assert.equal(backendClash.length, 0, 'backend mismatch drops the route');
  const plan = buildFailoverPlan([inflated, honest], new FailureTracker(), {});
  assert.equal(plan[0].params, 8, 'plan carries safest duplicate, not inflated');

  // Catalogue refresh: same provider/id under another source merges.
  const refreshed = mergeCatalogueRefresh(
    [{ id: 'dup', provider: 'horde', auth: 'horde', free: true, source: 'direct', label: 'Dup uncensored', params: 400 }],
    [{ id: 'dup', provider: 'horde', auth: 'horde', free: true, source: 'error-inbox', label: 'Dup uncensored', params: 8, disabled: 'true' }],
  );
  const rows = Array.isArray(refreshed) ? refreshed : refreshed.models;
  assert.ok(!rows.some((m) => m.id === 'dup' && !m.disabled),
    'disabled sibling under another source cannot survive');
});

test('478 CC: whole direct, boolean belowMinimum, exact recompute', () => {
  assert.equal(isDirectDelivery('direct own wallet'), true);
  assert.equal(isDirectDelivery('direct own wallet ~10m'), true);
  assert.equal(isDirectDelivery('direct-to-wallet'), true);
  assert.equal(isDirectDelivery('direct own wallet, custodial account first then withdraw'), false);
  assert.equal(isDirectDelivery('direct own wallet after custodial hold'), false);
  assert.equal(isDirectDelivery('direct-to-wallet via custodial account'), false);

  const exactBase = {
    ok: true, coin: 'BTC', delivery: 'direct own wallet', exactReceive: true,
    evidenceBound: true, boundProvenance: 'fetched-evidence', unknownFees: [], feePct: 0, fixedFeeCad: 0,
    spreadPct: 0, networkFeeCoin: 0, payCad: 30, priceCad: 1000,
  };
  const fakeExact = { ...exactBase, provider: 'FakeExact', receiveCoin: 9 };
  const honest = { ...exactBase, provider: 'Honest', receiveCoin: 0.03 };
  const picked = pickRoute([fakeExact, honest], { coin: 'BTC', payCad: 30 });
  assert.equal(picked.provider, 'Honest', '9 BTC on $30 evidenceBound never wins exact');
  assert.equal(providerRowUncertainty(fakeExact).verified, false);
  assert.equal(providerRowUncertainty(honest).verified, true);
  const ranking = formatProviderRanking([fakeExact], { coin: 'BTC', payCad: 30, priceCad: 1000 });
  assert.ok(!/\(exact 9\)/.test(ranking), 'ranking never prints fake exact');

  const belowString = { ...honest, provider: 'BelowString', receiveCoin: 0.03, belowMinimum: 'true' };
  const belowFalseString = { ...honest, provider: 'BelowFalse', belowMinimum: 'false' };
  assert.equal(pickRoute([belowString], { coin: 'BTC', payCad: 30 }), null,
    "belowMinimum 'true' string cannot route");
  assert.equal(pickRoute([belowFalseString], { coin: 'BTC', payCad: 30 }), null,
    "belowMinimum 'false' string is not boolean false");
  assert.equal(pickRoute([{ ...honest, belowMinimum: false }], { coin: 'BTC', payCad: 30 }).provider, 'Honest');
});

test('478 residuals: anchor corrections, guest capture, snag farming, session secrets', async () => {
  for (const correction of [
    'Drop Postgres for SQLite', 'Ditch Postgres, go with SQLite', 'Swap Postgres for SQLite',
    'Move from Postgres to SQLite', 'Change Postgres to SQLite', 'No Postgres, use SQLite',
    'SQLite over Postgres', 'Prefer SQLite over Postgres', 'Final: SQLite, forget Postgres',
    'Update: use SQLite', 'Revised: use SQLite', 'Use SQLite instead of the Postgres',
    'Use SQLite rather than Postgres', 'Use SQLite in place of Postgres',
    'Postgres is out, SQLite in',
  ]) {
    const constraints = extractConstraints(`Must use Postgres for storage. ${correction}`);
    assert.ok(constraints.some((c) => /SQLite/.test(c)), correction);
    assert.ok(!constraints.some((c) => /Must use Postgres/.test(c)), `${correction} supersedes`);
  }
  assert.ok(!extractConstraints('Update the file please. Must keep tests green')
    .some((c) => /Update the file/.test(c)), 'ordinary update is not a correction');

  // Guest scope captured at spawn survives into background jobs.
  const scope = { attempted: false };
  const seen = [];
  const manager = createTaskManager({
    root: process.cwd(), worktrees: false,
    runOne: async (job) => { seen.push(job.guestAttempted); return 'done'; },
  });
  const started = manager.start({ prompt: 'job', guestAttempted: scope });
  await manager.wait(started.id);
  assert.equal(seen[0], scope, 'background job keeps spawn-time guest scope object');
  const batchSeen = [];
  await runSubagentBatch({
    jobs: [{ prompt: 'a', guestAttempted: scope }, { prompt: 'b', guestAttempted: scope }],
    root: process.cwd(), worktrees: false,
    runOne: async (job) => { batchSeen.push(job.guestAttempted); return 'done'; },
  });
  assert.deepEqual(batchSeen, [scope, scope], 'batch jobs share captured scope');

  // Milestone on a returned state does not decay twice.
  const breaker = new LoopBreaker();
  for (let i = 0; i < 3; i += 1) {
    breaker.note({ fingerprint: 'same', shape: 'same', stateKey: 's0' });
  }
  assert.equal(breaker.trips, 1);
  breaker.note({ progressed: true, milestone: true, stateKey: 's1' });
  assert.equal(breaker.trips, 0, 'fresh milestone decays');
  for (let i = 0; i < 3; i += 1) {
    breaker.note({ fingerprint: 'same2', shape: 'same2', stateKey: 's0' });
  }
  assert.equal(breaker.trips, 1);
  breaker.note({ progressed: true, milestone: true, stateKey: 's1' });
  assert.equal(breaker.trips, 1, 'repeat milestone on same state does not decay again');

  // Check-pass farming hits lifetime caps.
  const guard = new RepeatedEditGuard();
  const call = { name: 'append_file', args: { path: 'a.txt', chunk: 'x'.repeat(300) } };
  for (let round = 0; round < 10; round += 1) {
    for (let i = 0; i < 30; i += 1) guard.record({ ...call, args: { ...call.args, chunk: `${round}-${i}-${'x'.repeat(300)}` } });
    guard.noteCheckPassed();
  }
  assert.ok(guard.shouldHold(call), 'lifetime append cap survives check-pass resets');

  // Session restore redacts secret-shaped records.
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tc-audit478-session-'));
  try {
    const store = new SessionStore(dir);
    const meta = await store.create('tokenvalue=title123456');
    await writeFile(path.join(dir, `${meta.id}.jsonl`), [
      JSON.stringify({ type: 'meta', id: meta.id, title: 'tokenvalue=title123456', todos: [{ text: 'secretvalue=todo123456' }], files: ['tokenvalue=file123456'] }),
      JSON.stringify({ type: 'msg', role: 'user', content: 'tokenvalue=msg123456 Bearer abc!def123456' }),
      JSON.stringify({ type: 'msg', role: 'assistant', content: 'ok', toolCalls: [{ name: 'x', args: { tokenvalue: 'arg123456' } }] }),
    ].join('\n') + '\n');
    const loaded = await store.load(meta.id);
    const flat = JSON.stringify(loaded);
    for (const leak of ['title123456', 'todo123456', 'file123456', 'msg123456', 'def123456', 'arg123456']) {
      assert.ok(!flat.includes(leak), `${leak} redacted on restore`);
    }
    const exported = await store.exportMarkdown(meta.id);
    assert.ok(!exported.includes('msg123456'), 'export clean');
    await store.save(meta.id, loaded.messages);
    const saved = await readFile(path.join(dir, `${meta.id}.jsonl`), 'utf8');
    assert.ok(!saved.includes('msg123456'), 'resave clean');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
