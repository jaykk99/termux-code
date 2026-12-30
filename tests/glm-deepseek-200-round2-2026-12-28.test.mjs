/**
 * Owner brief 2026-12-28 round 2, no-network tests for tasks 1, 3, 4, 5, 7:
 *   - OVH first-class DeepSeek route: keyless, 31s pacing, retry 429 with
 *     backoff, park full Retry-After/reset window and show why in usage/JSON.
 *   - Horde GLM filler: background slices to 200, transient provider_error
 *     re-admission, queue-refusal stop, real-answer-only count.
 *   - /routes usage + --json: real answers only, left to 200, no configured
 *     model ids claimed.
 *   - C1 TokenBucket has is_empty (live crash regression).
 *   - Compacted resumed "continue" keeps the prompt key, bans and cap.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { PROVIDERS, directModels } from '../lib/models.mjs';
import { complete } from '../lib/agent.mjs';
import { completeWithFailover } from '../lib/failover.mjs';
import {
  resetNoSignupCaps,
  reserveNoSignupCall,
  recordNoSignupUsage,
  recordNoSignupAnswer,
  markNoSignupCapped,
} from '../lib/no-signup-routes.mjs';
import { recordGrexReachability } from '../lib/grex-reachability.mjs';
import {
  capacitySnapshot,
  routesUsageLines,
  routesUsageJson,
  DAILY_TARGET,
} from '../lib/model-capacity.mjs';
import {
  GLM_STEAM_MODEL_ID,
  HORDE_GLM_PROVIDER_KEY,
  HORDE_FILLER_QUEUE_BUDGET_MS,
  OVH_DEEPSEEK_MODEL_ID,
  ovhPaceInfo,
  reserveOvhPaced,
  runDailyFillBatch,
  runHordeGlmFillerCall,
  runHordeGlmFillerLoop,
} from '../lib/model-daily-plan.mjs';
import {
  noteHordeWorkerFailure,
  reAdmitHordeWorker,
  hordeWorkerBad,
} from '../lib/models.mjs';
import { SlowFallbackState, slowPromptKeyFor, SLOW_FALLBACK_CAP } from '../lib/slow-fallback.mjs';
import { C1_SCRAPER } from '../benchmarks/tasks-25/cases-01-05.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');

function routeModel(provider, id) {
  const model = directModels({}).find((m) => m.provider === provider && m.id === id);
  assert.ok(model, `${provider}/${id} is registered in directModels`);
  return model;
}

async function withTempEnv(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-round2-'));
  const caps = path.join(dir, 'caps.json');
  const ledger = path.join(dir, 'horde-ledger.json');
  const env = {
    ...process.env,
    TERMUX_CODE_NO_SIGNUP_CAPS_FILE: caps,
    TERMUX_CODE_HORDE_GLM_LEDGER_FILE: ledger,
    TERMUX_CODE_OVH_PACE_MS: '0',
    // Shared os.tmpdir() live-task lock: a parallel one-shot CLI holding
    // it makes filler calls yield (completed 0); isolate per temp dir.
    TERMUX_CODE_LIVE_TASK_LOCK: path.join(dir, 'live-task.lock'),
  };
  delete env.TERMUX_CODE_HORDE_GLM_CONCURRENCY;
  delete env.TERMUX_CODE_GREX_REACHABILITY;
  const prev = {
    caps: process.env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE,
    ledger: process.env.TERMUX_CODE_HORDE_GLM_LEDGER_FILE,
    lock: process.env.TERMUX_CODE_LIVE_TASK_LOCK,
  };
  process.env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE = caps;
  process.env.TERMUX_CODE_HORDE_GLM_LEDGER_FILE = ledger;
  process.env.TERMUX_CODE_LIVE_TASK_LOCK = env.TERMUX_CODE_LIVE_TASK_LOCK;
  try {
    await resetNoSignupCaps({ env });
    return await fn({ dir, env, caps, ledger });
  } finally {
    if (prev.caps === undefined) delete process.env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE;
    else process.env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE = prev.caps;
    if (prev.ledger === undefined) delete process.env.TERMUX_CODE_HORDE_GLM_LEDGER_FILE;
    else process.env.TERMUX_CODE_HORDE_GLM_LEDGER_FILE = prev.ledger;
    if (prev.lock === undefined) delete process.env.TERMUX_CODE_LIVE_TASK_LOCK;
    else process.env.TERMUX_CODE_LIVE_TASK_LOCK = prev.lock;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

async function parkFasterGlm(env, now) {
  await markNoSignupCapped('abliteratedai', {
    env, now, reason: 'trial verification required; rests until 00:00 UTC',
  });
  await recordGrexReachability({
    reachable: false,
    status: 403,
    reason: 'blocked (Cloudflare challenge, HTTP 403; use the phone IP or retry later)',
    env,
    now,
  });
}

test('task 1: OVH is first-class keyless DeepSeek; 31s pace; 429 retries with backoff and parks full reset window', async () => {
  assert.equal(PROVIDERS.ovh.auth, 'none');
  assert.ok(PROVIDERS.ovh.url.startsWith('https://oai.endpoints.kepler.ai.cloud.ovh.net/v1'), 'OVH base URL');
  const ovh = routeModel('ovh', OVH_DEEPSEEK_MODEL_ID);
  assert.equal(ovh.provider, 'ovh');
  assert.equal(ovh.id, 'DeepSeek-V4.1-Flash-1017');
  assert.equal(ovh.auth, 'none');

  await withTempEnv(async ({ env, dir }) => {
    const now = Date.parse('2026-12-29T10:00:00Z');
    // Default pacing is 31s apart, never a 2-call burst.
    const paceEnv = { ...env };
    delete paceEnv.TERMUX_CODE_OVH_PACE_MS;
    let clock = now;
    const sleeps = [];
    const sleep = async (ms) => { sleeps.push(ms); clock += ms; };
    const paceInfo = ovhPaceInfo({ env: paceEnv, now });
    assert.equal(paceInfo.paceMs, 31_000);
    const first = await reserveOvhPaced({ env: paceEnv, now: () => clock, sleep });
    assert.equal(first.ok, true);
    assert.equal(first.waitedMs, 0);
    const second = await reserveOvhPaced({ env: paceEnv, now: () => clock, sleep });
    assert.equal(second.ok, true, 'second call waits instead of bursting');
    assert.deepEqual(sleeps, [31_000], 'exactly one 31s paced wait');
    assert.ok(second.waitedMs >= 31_000);

    // A short 429 is retried once with backoff on the same route.
    await resetNoSignupCaps({ env, now });
    let hits = 0;
    const server = http.createServer((req, res) => {
      req.resume();
      hits += 1;
      if (hits === 1) {
        res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '0' });
        res.end(JSON.stringify({ error: { message: 'rate limited once' } }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{ message: { content: 'OVH retry answered' }, finish_reason: 'stop' }],
        usage: { total_tokens: 4 },
      }));
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const url = `http://127.0.0.1:${server.address().port}/v1/chat/completions`;
      const reply = await complete(
        { ...ovh, url },
        [{ role: 'user', content: 'say hi' }],
        env,
        [],
        { stream: false },
      );
      assert.equal(reply.text, 'OVH retry answered');
      assert.equal(hits, 2, '429 was retried once after backoff, then answered');
      assert.equal(hits <= 8, true, 'only a small bounded number of OVH calls');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }

    // A long/yearly 429 parks OVH for the full reset window and shows why.
    await resetNoSignupCaps({ env, now });
    const ab = routeModel('abliteratedai', 'deepseek-v4.1-flash-abliterated');
    const calls = [];
    const before = Date.now();
    const out = await completeWithFailover(
      [ovh, ab],
      [{ role: 'user', content: 'hi' }],
      async (model) => {
        calls.push(model.provider);
        if (model.provider === 'ovh') {
          const err = new Error('OVH AI Endpoints 429: quota reset window');
          err.status = 429;
          err.retryAfterSeconds = 275_943;
          throw err;
        }
        return { text: 'fallback answer', toolCalls: [] };
      },
      null,
      { seatFirst: ovh, noSignupEnv: env },
    );
    assert.deepEqual(calls, ['ovh', 'abliteratedai']);
    assert.equal(out.model.provider, 'abliteratedai');
    const snap = await routesUsageJson({ env, now: before });
    const row = snap.models.deepseek.sources.find((s) => s.key === 'ovh');
    assert.equal(row.capped, false, 'OVH 429 is never a fake daily cap');
    assert.equal(row.status, 'cooldown');
    assert.match(String(row.reason), /Retry-After 275943s/);
    const until = Date.parse(row.cooldownUntil);
    assert.ok(until >= before + 275_943_000 - 5000, 'parked for the full provider reset window');
    assert.ok(until <= Date.now() + 275_943_000 + 5000);
    const parked = await reserveOvhPaced({ env, maxWaitMs: 1000 });
    assert.equal(parked.ok, false, 'parked OVH is skipped, not retried into the cap');
    assert.equal(parked.rateLimited, true);
    assert.match(String(parked.reason), /Retry-After 275943s/);
    const usage = (await routesUsageLines({ env })).join('\n');
    assert.match(usage, /\[deepseek\] OVH AI Endpoints DeepSeek .*status: cooldown/);
    assert.match(usage, /Retry-After 275943s/);
    assert.equal(fsSync.existsSync(path.join(dir, 'caps.json')), true);
  });
});

test('task 3: Horde filler re-admits after transient provider_error and keeps slicing to 200', async () => {
  assert.equal(HORDE_FILLER_QUEUE_BUDGET_MS, 900_000, 'per-call queue budget fits Horde ETA past 5 minutes');
  await withTempEnv(async ({ env }) => {
    const now = Date.parse('2026-12-28T12:00:00Z');
    await parkFasterGlm(env, now);

    // Seed a bad worker (2 strikes); a transient provider_error must not keep
    // the only GLM Steam worker hidden for 6 hours.
    reAdmitHordeWorker(GLM_STEAM_MODEL_ID);
    noteHordeWorkerFailure(GLM_STEAM_MODEL_ID, 'provider_error');
    noteHordeWorkerFailure(GLM_STEAM_MODEL_ID, 'provider_error');
    assert.equal(hordeWorkerBad(GLM_STEAM_MODEL_ID), true);
    const failed = await runHordeGlmFillerCall({
      env,
      now,
      completeImpl: async () => { throw new Error('Horde: job faulted in the queue (provider_error)'); },
    });
    assert.equal(failed.ok, false);
    assert.equal(failed.transient, true);
    assert.equal(hordeWorkerBad(GLM_STEAM_MODEL_ID), false, 'transient error re-admits the worker');
    const recovered = await runHordeGlmFillerCall({
      env,
      now,
      completeImpl: async (model, _msgs, _env, _tools, opts) => {
        opts?.onJobId?.('readmit-job-1');
        return { text: 'real GLM answer after re-admission', servedModel: model.id };
      },
    });
    assert.equal(recovered.ok, true);
    assert.equal(recovered.counted, true);
    assert.equal((await capacitySnapshot({ env, now })).models.glm.used, 1);

    // Pre-fill 197 real answers; the background loop must take slices until
    // the GLM day count reaches 200/200 and then stop.
    await resetNoSignupCaps({ env, now });
    await parkFasterGlm(env, now);
    await recordNoSignupAnswer(HORDE_GLM_PROVIDER_KEY, {
      env, now, modelId: GLM_STEAM_MODEL_ID, count: 197,
    });
    assert.equal((await capacitySnapshot({ env, now })).models.glm.used, 197);
    let seq = 0;
    const fakeComplete = async (model, _msgs, _env, _tools, opts) => {
      seq += 1;
      const id = `slice-job-${seq}`;
      opts?.onJobId?.(id);
      return { text: `real Horde GLM answer ${seq}`, servedModel: model.id, hordeWorker: model.id };
    };
    const slices = [];
    const batch = await runDailyFillBatch({
      family: 'glm',
      untilTarget: true,
      env,
      now,
      sliceSize: 3,
      sliceDelayMs: 0,
      maxSlices: 10,
      completeImpl: fakeComplete,
      onSlice: (s) => slices.push(s),
    });
    assert.equal(batch.completed, 3, '197 pre-filled + 3 real answers = 200');
    assert.equal(batch.usedAfter, DAILY_TARGET);
    assert.equal(batch.leftAfter, 0);
    assert.equal(batch.fillerSlices, 1);
    assert.match(String(batch.fillerStoppedReason), /200\/200/);
    assert.equal(slices.length, 1);
    assert.equal(slices[0].used, 200);
    assert.equal(slices[0].leftTo200, 0);
    const snap = await capacitySnapshot({ env, now });
    assert.equal(snap.models.glm.used, 200);
    assert.equal(snap.models.glm.fillerUsed, 200);
    const usage = (await routesUsageLines({ env, now })).join('\n');
    assert.match(usage, /GLM uncensored today: 200\/200 \(0 left to 200/);
    assert.match(usage, /Horde GLM Steam .*used 200 today/);
  });

  // Multiple slices keep going while under 200 (slice limit stops a bounded run).
  await withTempEnv(async ({ env }) => {
    const now = Date.parse('2026-12-28T12:00:00Z');
    await parkFasterGlm(env, now);
    let seq = 0;
    const loop = await runHordeGlmFillerLoop({
      env, now, sliceSize: 1, sliceDelayMs: 0, maxSlices: 2, maxZeroSlices: 2,
      completeImpl: async (model, _msgs, _env, _tools, opts) => {
        seq += 1;
        opts?.onJobId?.(`multi-slice-job-${seq}`);
        return { text: `multi slice answer ${seq}`, servedModel: model.id, hordeWorker: model.id };
      },
    });
    assert.equal(loop.slices, 2);
    assert.equal(loop.completed, 2);
    assert.equal(loop.usedAfter, 2);
    assert.equal(loop.leftAfter, 198);
    assert.match(String(loop.stoppedReason), /slice limit/);
  });

  // GrexLabs (normal fallback) becoming reachable mid-filler must never be
  // called for the uncensored 200 fill; Horde keeps slicing until 200/200.
  await withTempEnv(async ({ env }) => {
    const base = Date.parse('2026-12-29T12:00:00Z');
    let clock = base;
    await resetNoSignupCaps({ env, now: base });
    await parkFasterGlm(env, base);
    await recordNoSignupAnswer(HORDE_GLM_PROVIDER_KEY, {
      env, now: base, modelId: GLM_STEAM_MODEL_ID, count: 195,
    });
    let hordeCalls = 0;
    let grexCalls = 0;
    const resumed = await runDailyFillBatch({
      family: 'glm',
      untilTarget: true,
      env,
      now: () => clock,
      sliceSize: 1,
      sliceDelayMs: 0,
      maxSlices: 10,
      completeImpl: async (model) => {
        if (model.provider === 'grexlabs') {
          grexCalls += 1;
          await recordNoSignupAnswer('grexlabs', { env, now: clock, modelId: model.id });
          return { text: `real Grex GLM answer ${grexCalls}`, servedModel: model.id };
        }
        hordeCalls += 1;
        if (hordeCalls === 1) {
          clock = base + 20 * 60 * 1000;
          await recordGrexReachability({ reachable: true, status: 200, env, now: clock });
        }
        return { text: `real Horde GLM answer ${hordeCalls}`, servedModel: model.id, hordeWorker: model.id };
      },
    });
    assert.equal(hordeCalls, 5, 'Horde keeps slicing from 195 to 200');
    assert.equal(grexCalls, 0, 'normal fallback GrexLabs is never called for the uncensored 200 fill');
    assert.equal(resumed.completed, 5, 'batch keeps filling instead of exiting short at 196/200');
    assert.equal(resumed.usedAfter, DAILY_TARGET);
    assert.equal(resumed.leftAfter, 0);
  });

  // A queue refusal stops the loop at once (no spinning).
  await withTempEnv(async ({ env }) => {
    const now = Date.parse('2026-12-28T12:00:00Z');
    await parkFasterGlm(env, now);
    let calls = 0;
    const refused = await runDailyFillBatch({
      family: 'glm',
      untilTarget: true,
      env,
      now,
      sliceSize: 3,
      sliceDelayMs: 0,
      maxSlices: 10,
      completeImpl: async () => {
        calls += 1;
        const err = new Error('Horde 401 (InvalidAPIKey): invalid key');
        err.status = 401;
        throw err;
      },
    });
    assert.equal(refused.fillerQueueRefused, true);
    assert.equal(refused.completed, 0);
    assert.equal(refused.fillerSlices, 1, 'one slice only after queue refusal');
    assert.equal(calls, 3, 'no more than max 3 concurrent calls in the refused slice');
    assert.match(String(refused.fillerStoppedReason), /queue refused/i);
  });
  reAdmitHordeWorker(GLM_STEAM_MODEL_ID);
});

test('task 4: /routes usage and --json count real answers only and print left-to-200 without configured model names', async () => {
  await withTempEnv(async ({ env, dir }) => {
    // Seed on the real current UTC day: the spawned CLI below reads the
    // real clock, so a fixed seed date makes this test fail every day
    // after it (counts reset to the new day).
    const todayUtc = new Date().toISOString().slice(0, 10);
    const now = Date.parse(`${todayUtc}T10:00:00Z`);
    const abGlm = routeModel('abliteratedai', 'glm-5.3-flash-abliterated');
    const abDs = routeModel('abliteratedai', 'deepseek-v4.1-flash-abliterated');
    const gxGlm = routeModel('grexlabs', 'zhipu/glm-5.3:free');
    const fsDs = routeModel('freeseek', 'deepseek-flash');
    const ovhDs = routeModel('ovh', OVH_DEEPSEEK_MODEL_ID);

    // Attempts/reservations alone never count as real answers.
    for (const [provider, modelId] of [
      ['abliteratedai', abGlm.id],
      ['abliteratedai', abDs.id],
      ['grexlabs', gxGlm.id],
      ['freeseek', fsDs.id],
      ['ovh', ovhDs.id],
    ]) {
      const cap = await reserveNoSignupCall(provider, { env, now, modelId });
      assert.equal(cap.ok, true);
      await recordNoSignupUsage(provider, {
        env, now, modelId, reply: { text: '' }, answer: false,
      });
    }
    let snap = await capacitySnapshot({ env, now });
    assert.equal(snap.models.glm.used, 0);
    assert.equal(snap.models.deepseek.used, 0);
    assert.equal(snap.models.glm.leftToTarget, 200);
    assert.equal(snap.models.deepseek.leftToTarget, 200);
    let json = await routesUsageJson({ env, now });
    assert.equal(json.realAnswersOnly, true);
    assert.equal(json.target, 200);
    assert.equal(json.models.glm.used, 0);
    assert.equal(json.models.glm.leftTo200, 200);
    assert.equal(json.models.deepseek.used, 0);
    assert.equal(json.models.deepseek.leftTo200, 200);
    assert.deepEqual(Object.keys(json.models).sort(), ['deepseek', 'glm'], 'only the two real model families');
    assert.equal('configuredModels' in json, false, 'no configured-model name list');

    // Real usable answers count; one real Horde GLM answer counts in its own row.
    assert.ok(await recordNoSignupUsage('abliteratedai', {
      env, now, modelId: abGlm.id, reply: { text: 'real GLM answer' }, answer: true,
    }));
    assert.ok(await recordNoSignupUsage('ovh', {
      env, now, modelId: ovhDs.id, reply: { text: 'real DeepSeek answer' }, answer: true,
    }));
    await recordNoSignupUsage('abliteratedai', {
      env, now, modelId: abDs.id, reply: { text: '' }, answer: false,
    });
    await recordNoSignupAnswer(HORDE_GLM_PROVIDER_KEY, {
      env, now, modelId: GLM_STEAM_MODEL_ID, count: 1,
    });
    snap = await capacitySnapshot({ env, now });
    assert.equal(snap.models.glm.used, 2, '1 real uncensored GLM answer + 1 real Horde answer; the partial AB DeepSeek reply is not GLM');
    assert.equal(snap.models.glm.leftToTarget, 198);
    assert.equal(snap.models.deepseek.used, 0, 'OVH is normal fallback and never counted toward uncensored 200; AB partial answer does not count');
    assert.equal(snap.models.deepseek.normalUsed, 1, 'OVH real answer shown separately as normal fallback');
    assert.equal(snap.models.deepseek.leftToTarget, 200);
    json = await routesUsageJson({ env, now });
    assert.equal(json.models.glm.used, 2);
    assert.equal(json.models.glm.leftTo200, 198);
    assert.equal(json.models.glm.uncensoredToday, 2);
    assert.equal(json.models.deepseek.used, 0);
    assert.equal(json.models.deepseek.leftTo200, 200);
    assert.equal(json.models.deepseek.uncensoredToday, 0);
    assert.equal(json.models.deepseek.normalToday, 1);
    assert.equal(json.models.glm.sources.find((s) => s.key === 'horde-glm-steam').usedToday, 1);
    assert.equal(json.models.deepseek.sources.find((s) => s.key === 'ovh').usedToday, 1);
    assert.equal(json.models.deepseek.sources.find((s) => s.key === 'ovh').countedToward200, false);
    assert.deepEqual(Object.keys(json.models).sort(), ['deepseek', 'glm']);
    assert.equal('configuredModels' in json, false);
    const usage = (await routesUsageLines({ env, now })).join('\n');
    assert.match(usage, /GLM uncensored today: 2\/200 \(198 left to 200/);
    assert.match(usage, /DeepSeek uncensored today: 0\/200 \(200 left to 200/);
    assert.equal(fsSync.existsSync(path.join(dir, 'caps.json')), true);

    // The real CLI `/routes usage --json` path prints the same honest JSON.
    const cli = spawnSync(process.execPath, [path.join(ROOT, 'bin', 'termux-code.mjs'), '--no-update-check'], {
      input: '/routes usage --json\n/exit\n',
      encoding: 'utf8',
      timeout: 20_000,
      cwd: dir,
      env: { ...env, HOME: dir },
      maxBuffer: 4 * 1024 * 1024,
    });
    assert.equal(cli.status, 0, `CLI /routes --json failed: ${cli.stderr || cli.stdout}`);
    const jsonLine = cli.stdout.split('\n').map((l) => l.trim()).find((l) => l.startsWith('{'));
    assert.ok(jsonLine, 'CLI printed a JSON object for /routes usage --json');
    const cliJson = JSON.parse(jsonLine);
    assert.equal(cliJson.day, todayUtc);
    assert.equal(cliJson.models.glm.used, 2);
    assert.equal(cliJson.models.glm.leftTo200, 198);
    assert.equal(cliJson.models.deepseek.used, 0);
    assert.equal(cliJson.models.deepseek.leftTo200, 200);
    assert.equal(cliJson.models.deepseek.normalToday, 1);
  });
});

test('task 5: C1 TokenBucket has is_empty() and no longer crashes', () => {
  const start = C1_SCRAPER.indexOf('class TokenBucket');
  const end = C1_SCRAPER.indexOf('\ndef log(');
  assert.ok(start >= 0 && end > start, 'C1_SCRAPER contains TokenBucket');
  const bucketClass = C1_SCRAPER.slice(start, end);
  assert.match(bucketClass, /def is_empty\(self\)/);
  const py = [
    'import time',
    bucketClass,
    'empty = TokenBucket(rate=0.0, capacity=0.0)',
    'assert empty.is_empty() is True',
    'bucket = TokenBucket(rate=0.0, capacity=1.0)',
    'assert bucket.is_empty() is False',
    'bucket.acquire()',
    'assert bucket.is_empty() is True',
    'print("ok")',
  ].join('\n');
  const run = spawnSync('python3', ['-c', py], { encoding: 'utf8', timeout: 10_000 });
  assert.equal(run.status, 0, `C1 TokenBucket is_empty regression failed: ${run.stderr || run.stdout}`);

  // The live-row artifacts of the same crash also expose is_empty now.
  for (const rel of [
    'benchmarks/live-rows/25-1-993e8d98/project/scraper.py',
    'benchmarks/live-rows/25-1-993e8d98/project/token_bucket.py',
  ]) {
    const text = fsSync.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.match(text, /def is_empty\(self\)/, `${rel} defines is_empty`);
  }
  const live = spawnSync('python3', ['-c', [
    'import importlib.util',
    `spec = importlib.util.spec_from_file_location("tb", ${JSON.stringify(path.join(ROOT, 'benchmarks/live-rows/25-1-993e8d98/project/token_bucket.py'))})`,
    'mod = importlib.util.module_from_spec(spec)',
    'spec.loader.exec_module(mod)',
    'b = mod.TokenBucket(0.0, 1.0)',
    'assert b.is_empty() is True',
    'print("ok")',
  ].join('\n')], { encoding: 'utf8', timeout: 10_000 });
  assert.equal(live.status, 0, `live-row TokenBucket failed: ${live.stderr || live.stdout}`);
});

test('task 7: compacted resumed continuation keeps prompt key/bans and per-slice cap', async () => {
  const original = 'Build a scraper with a token bucket and retries';
  const summary = '[Earlier conversation, compacted]\n\n## What was asked\nBuild a scraper\n\n(4 older messages were compacted.)';
  const keyOriginal = slowPromptKeyFor({
    taskPrompt: original,
    messages: [{ role: 'user', content: original }],
  });
  const keyCompacted = slowPromptKeyFor({
    taskPrompt: '',
    messages: [{ role: 'user', content: `${summary}\n[Current]\ncontinue` }],
    fallback: original,
    sessionId: 'session-1',
  });
  assert.equal(keyCompacted, keyOriginal, 'compacted resumed continuation inherits the original task key');

  // When the resumed prompt itself is literally "continue", the key must not
  // become a hash of "continue" and must stay stable across slices/processes.
  const keyContinueA = slowPromptKeyFor({
    taskPrompt: 'continue',
    messages: [{ role: 'user', content: `${summary}\n[Current]\ncontinue` }],
    fallback: 'continue',
    sessionId: 'session-1',
  });
  const keyContinueB = slowPromptKeyFor({
    taskPrompt: 'continue',
    messages: [{ role: 'user', content: `${summary}\n[Current]\ncontinue` }],
    fallback: 'continue',
    sessionId: 'session-1',
  });
  const hashContinue = createHash('sha256').update('continue').digest('hex').slice(0, 16);
  assert.equal(keyContinueA, keyContinueB);
  assert.notEqual(keyContinueA, hashContinue);

  await withTempEnv(async ({ dir }) => {
    const file = path.join(dir, 'slow-fallback.json');
    const now = Date.parse('2026-12-28T12:00:00Z');
    const slow = { provider: 'slow-route', id: 'slow-1' };
    const other = { provider: 'slow-route', id: 'slow-2' };
    const s1 = new SlowFallbackState({ file, promptKey: keyOriginal, limit: SLOW_FALLBACK_CAP, now: () => now });
    s1.ban(slow, 'text-only reply with no tool call in build task');
    assert.equal(s1.isBanned(slow), true);
    assert.equal(s1.canCall(slow), false);
    for (let i = 0; i < SLOW_FALLBACK_CAP; i += 1) {
      assert.equal(s1.canCall(other), true);
      s1.noteCall(other);
    }
    assert.equal(s1.canCall(other), false, 'per-slice cap holds at 3 calls');
    assert.equal(s1.remaining(), 0);
    assert.equal(s1.summary().used, SLOW_FALLBACK_CAP);
    assert.equal(s1.summary().capReached, true);

    // A compacted resumed continuation uses the same key and still sees the
    // persisted ban; its own per-slice cap is still 3, never lifted.
    const s2 = new SlowFallbackState({ file, promptKey: keyCompacted, limit: SLOW_FALLBACK_CAP, now: () => now });
    assert.equal(s2.isBanned(slow), true, 'ban survives compacted continue');
    assert.equal(s2.canCall(slow), false);
    assert.equal(s2.limit, SLOW_FALLBACK_CAP);
    for (let i = 0; i < SLOW_FALLBACK_CAP; i += 1) {
      assert.equal(s2.canCall(other), true);
      s2.noteCall(other);
    }
    assert.equal(s2.canCall(other), false, 'resumed slice cap is still 3');
    const continueState = new SlowFallbackState({ file, promptKey: keyContinueA, limit: SLOW_FALLBACK_CAP, now: () => now });
    assert.equal(continueState.limit, SLOW_FALLBACK_CAP);
  });
});
