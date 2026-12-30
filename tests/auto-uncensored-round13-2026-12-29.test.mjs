/**
 * Round 13: the `auto` model picks only the three uncensored routes
 * (AbliteratedAI DeepSeek/GLM and AI Horde GLM Steam), fails over between
 * them, never touches a normal route, and reports every uncensored route and
 * reason when all are out.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { GET as modelsGET } from '../app/api/models/route.js';
import { POST as chatPOST } from '../app/api/chat/route.js';
import { resolveModel, directModels, clearHordeWorkerMemory } from '../lib/models.mjs';
import { buildFailoverPlan, completeWithFailover, FailoverError, chainFailureLines } from '../lib/failover.mjs';
import { markNoSignupCapped } from '../lib/no-signup-routes.mjs';
import { capacitySnapshotSync } from '../lib/model-capacity.mjs';
import { issueGatewayToken } from '../lib/auth.mjs';
import { parseArgs } from '../lib/cli-args.mjs';
import { modelsListRows, modelsListJson } from '../bin/termux-code.mjs';
import {
  HORDE_GLM_STEAM_MODEL_ID,
  AUTO_UNCENSORED_LABEL,
  defaultModelRows,
  allModelRows,
  isAutoUncensoredModel,
  isAutoUncensoredPin,
} from '../lib/only-two-models.mjs';
import {
  autoUncensoredPlan,
  autoUncensoredAllOutLines,
} from '../lib/auto-uncensored.mjs';

const BASE = 'https://gateway.test';
const DS = 'deepseek-v4.1-flash-abliterated';
const GLM = 'glm-5.3-flash-abliterated';
const CANONICAL_KEYS = [
  `abliteratedai/${DS}`,
  `abliteratedai/${GLM}`,
  `horde/${HORDE_GLM_STEAM_MODEL_ID}`,
];
const realFetch = globalThis.fetch;

async function withTempEnv(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-auto-uncensored-'));
  const caps = path.join(dir, 'caps.json');
  const env = { ...process.env, HOME: dir, TERMUX_CODE_NO_SIGNUP_CAPS_FILE: caps };
  delete env.TERMUX_CODE_HORDE_GLM_LEDGER_FILE;
  delete env.TERMUX_CODE_GREX_REACHABILITY;
  delete env.TERMUX_CODE_OVH_PACE_MS;
  const saved = {
    caps: process.env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE,
    home: process.env.HOME,
    secret: process.env.GATEWAY_TOKEN_SECRET,
    session: process.env.SESSION_SECRET,
    owner: process.env.OWNER_GITHUB_LOGIN,
    store: process.env.GATEWAY_TOKEN_STORE,
    audit: process.env.AUDIT_LOG_PATH,
  };
  process.env.HOME = dir;
  process.env.TERMUX_CODE_NO_SIGNUP_CAPS_FILE = caps;
  process.env.GATEWAY_TOKEN_SECRET = 'auto-uncensored-secret';
  process.env.SESSION_SECRET = 'auto-uncensored-session';
  process.env.OWNER_GITHUB_LOGIN = 'jaykk99';
  process.env.GATEWAY_TOKEN_STORE = path.join(dir, 'tokens.json');
  process.env.AUDIT_LOG_PATH = path.join(dir, 'audit.log');
  try {
    return await fn({ dir, env, caps });
  } finally {
    for (const [key, value] of [
      ['TERMUX_CODE_NO_SIGNUP_CAPS_FILE', saved.caps],
      ['HOME', saved.home],
      ['GATEWAY_TOKEN_SECRET', saved.secret],
      ['SESSION_SECRET', saved.session],
      ['OWNER_GITHUB_LOGIN', saved.owner],
      ['GATEWAY_TOKEN_STORE', saved.store],
      ['AUDIT_LOG_PATH', saved.audit],
    ]) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    globalThis.fetch = realFetch;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

function canonicalModels() {
  return [
    {
      id: DS, label: 'DeepSeek V4.1 Flash Uncensored', provider: 'abliteratedai',
      providerLabel: 'AbliteratedAI public trial (no signup)', source: 'direct',
      free: true, tools: false, auth: 'none', noSignup: true,
      url: 'https://api.abliteratedai.io/v1/chat/completions',
    },
    {
      id: GLM, label: 'GLM-5.3 Flash Uncensored', provider: 'abliteratedai',
      providerLabel: 'AbliteratedAI public trial (no signup)', source: 'direct',
      free: true, tools: false, auth: 'none', noSignup: true,
      url: 'https://api.abliteratedai.io/v1/chat/completions',
    },
    {
      id: HORDE_GLM_STEAM_MODEL_ID, label: 'GLM Steam 320B (uncensored)', provider: 'horde',
      providerLabel: 'AI Horde', source: 'direct', free: true, tools: false,
      auth: 'horde', url: 'https://aihorde.net/api/v2/generate/text/async',
      eta: 2, queued: 0, workers: 1,
    },
  ];
}

function normalModels() {
  return [
    {
      id: 'zhipu/glm-5.3:free', label: 'GrexLabs GLM', provider: 'grexlabs',
      providerLabel: 'GrexLabs', source: 'direct', free: true, tools: false,
      auth: 'none', noSignup: true, url: 'https://grexlabs.in/api/v1/chat/completions',
    },
    {
      id: 'DeepSeek-V4.1-Flash-1017', label: 'OVH DeepSeek', provider: 'ovh',
      providerLabel: 'OVH AI Endpoints', source: 'direct', free: true, tools: false,
      auth: 'none', noSignup: true, url: 'https://endpoints.ai.cloud.ovh.net/v1/chat/completions',
    },
    {
      id: 'deepseek-flash', label: 'freeseek DeepSeek', provider: 'freeseek',
      providerLabel: 'freeseek', source: 'direct', free: true, tools: false,
      auth: 'none', noSignup: true, url: 'https://api.freeseek.ai/v1/chat/completions',
    },
  ];
}

test('auto row is listed after the two uncensored rows and is pickable as auto', async () => {
  await withTempEnv(async ({ env }) => {
    clearHordeWorkerMemory();
    const full = directModels(env);
    const rows = modelsListRows(full, { env });
    assert.equal(rows.length, 3);
    assert.deepEqual(rows.map((m) => m.label), [
      'DeepSeek V4.1 Flash (uncensored)',
      'GLM 5.3 Flash (uncensored)',
      AUTO_UNCENSORED_LABEL,
    ]);
    assert.ok(allModelRows(full, { env }).some((m) => m.id === 'venice-two'));
    assert.equal(rows[2].id, 'auto');
    assert.equal(rows[2].provider, 'auto');
    assert.equal(rows[2].autoUncensored, true);
    assert.match(rows[2].usage, /3 uncensored routes/);
    assert.deepEqual(rows[2].sources.map((s) => s.route), CANONICAL_KEYS);
    for (const source of rows[2].sources) {
      assert.ok(!['grexlabs', 'ovh', 'freeseek', 'vireonix', 'venice-guest'].includes(source.provider));
    }
    const def = defaultModelRows(full, { env });
    assert.deepEqual(def.map((m) => m.id), [DS, GLM, 'auto']);

    const all = modelsListRows(full, { env, all: true });
    assert.ok(all.length > 3);
    assert.ok(all.some((m) => m.id === 'venice-two'), 'venice-two stays in /models all');
    const allKeys = all.map((m) => `${m.provider}/${m.id}`);
    assert.ok(allKeys.includes('grexlabs/zhipu/glm-5.3:free'));
    assert.ok(allKeys.includes('ovh/DeepSeek-V4.1-Flash-1017'));
    assert.ok(allKeys.includes('freeseek/deepseek-flash'));
    assert.ok(allKeys.includes('auto/auto'));
    const json = await modelsListJson(full, { env });
    assert.equal(json.scope, 'complete');
    assert.equal(json.count, full.length);

    assert.equal(parseArgs(['--model', 'auto']).model, 'auto');
    assert.equal(isAutoUncensoredPin('auto'), true);
    assert.equal(isAutoUncensoredPin('Auto (uncensored only)'), true);
    assert.equal(isAutoUncensoredPin('FLM auto (host-chosen)'), false);
    assert.equal(isAutoUncensoredModel({ id: 'auto', provider: 'auto', source: 'auto' }), true);
    assert.equal(isAutoUncensoredModel({ id: 'auto', provider: 'vireonix', source: 'direct' }), false);
    assert.equal(isAutoUncensoredModel({ id: 'auto', provider: 'flm', source: 'direct' }), false);
  });
});

test('/api/models default shows auto; resolveModel accepts auto and still rejects unknown ids', async () => {
  await withTempEnv(async ({ env }) => {
    clearHordeWorkerMemory();
    globalThis.fetch = async () => { throw new Error('network down (test stub)'); };
    const token = await issueGatewayToken('jaykk99');
    const res = await modelsGET(new Request(`${BASE}/api/models`, {
      headers: { authorization: `Bearer ${token}` },
    }));
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.count, 3);
    assert.deepEqual(data.models.map((m) => m.label), [
      'DeepSeek V4.1 Flash (uncensored)',
      'GLM 5.3 Flash (uncensored)',
      AUTO_UNCENSORED_LABEL,
    ]);
    assert.equal(data.models[2].id, 'auto');
    const failoverKeys = data.failover.map((m) => `${m.provider}/${m.id}`);
    assert.ok(failoverKeys.includes('grexlabs/zhipu/glm-5.3:free'));
    assert.ok(!failoverKeys.includes('auto/auto'));
    const plan = buildFailoverPlan([...data.models, ...data.failover], null);
    assert.ok(!plan.some((m) => m.provider === 'auto' && m.id === 'auto'));

    const allRes = await modelsGET(new Request(`${BASE}/api/models?all=1`, {
      headers: { authorization: `Bearer ${token}` },
    }));
    const allData = await allRes.json();
    assert.equal(allRes.status, 200);
    assert.equal(allData.all, true);
    assert.ok(allData.models.some((m) => m.provider === 'auto' && m.id === 'auto'));
    assert.ok(allData.models.some((m) => `${m.provider}/${m.id}` === 'grexlabs/zhipu/glm-5.3:free'));

    const auto = await resolveModel('auto', env);
    assert.equal(auto?.id, 'auto');
    assert.equal(auto?.provider, 'auto');
    assert.equal(auto?.autoUncensored, true);
    const autoObj = await resolveModel({ id: 'auto', provider: 'auto', source: 'auto' }, env);
    assert.equal(autoObj?.autoUncensored, true);
    assert.equal(await resolveModel('not-a-real-model-id', env), null);
    assert.equal(await resolveModel({ id: 'auto', provider: 'grexlabs', source: 'direct' }, env), null);

    const bad = await chatPOST(new Request(`${BASE}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ model: 'not-a-real-model-id', messages: [{ role: 'user', content: 'hi' }] }),
    }));
    assert.equal(bad.status, 400);
    assert.equal((await bad.json()).error?.code, 'BAD_MODEL');
  });
});

test('auto planner picks only canonical uncensored routes, honours caps and low latency/queue', async () => {
  await withTempEnv(async ({ env }) => {
    clearHordeWorkerMemory();
    const all = [...canonicalModels(), ...normalModels()];
    const healthy = autoUncensoredPlan(all, { env });
    assert.deepEqual(healthy.eligible.map((r) => r.key), CANONICAL_KEYS);
    assert.equal(healthy.eligible[0].key, CANONICAL_KEYS[0]);
    for (const row of healthy.eligible) {
      assert.ok(CANONICAL_KEYS.includes(row.key));
      assert.ok(!['grexlabs', 'ovh', 'freeseek'].includes(row.provider));
    }

    const fastHorde = canonicalModels().map((m) => m.provider === 'horde' ? { ...m, eta: 0, queued: 0 } : m);
    const lowLatency = autoUncensoredPlan([...fastHorde, ...normalModels()], {
      env,
      routeHealth: { latencyP50Ms: (key) => (key.startsWith('abliteratedai/') ? 45_000 : null) },
    });
    assert.equal(lowLatency.eligible[0].key, CANONICAL_KEYS[2]);

    await markNoSignupCapped('abliteratedai', {
      reason: 'free uncensored pool is out for now; returns at 00:00 UTC',
      env,
    });
    const capped = autoUncensoredPlan(all, { env });
    assert.deepEqual(capped.eligible.map((r) => r.key), [CANONICAL_KEYS[2]]);
    const outKeys = capped.attempts.map((a) => a.key);
    assert.deepEqual(outKeys.sort(), [CANONICAL_KEYS[0], CANONICAL_KEYS[1]].sort());
    for (const attempt of capped.attempts) {
      assert.match(attempt.reason, /cap|00:00 UTC/i);
    }
  });
});

test('auto fails over only between uncensored routes and never calls normal routes when all fail', async () => {
  await withTempEnv(async ({ env }) => {
    clearHordeWorkerMemory();
    const autoOrder = canonicalModels();
    const allModels = [...autoOrder, ...normalModels()];
    const messages = [{ role: 'user', content: 'say hi' }];

    const seen = [];
    const result = await completeWithFailover(
      allModels,
      messages,
      async (model) => {
        seen.push(`${model.provider}/${model.id}`);
        if (model.provider === 'abliteratedai' && model.id === DS) {
          const err = new Error('HTTP 403 forbidden');
          err.status = 403;
          throw err;
        }
        return { text: 'auto answered from GLM' };
      },
      null,
      {
        autoUncensored: true,
        autoOrder,
        noSignupEnv: env,
        maxAttempts: 10,
        transientRetries: 0,
        emptyRetry: 0,
        retryBaseMs: 1,
        maxRetryDelayMs: 1,
      },
    );
    assert.equal(result.reply?.text, 'auto answered from GLM');
    assert.equal(result.model?.provider, 'abliteratedai');
    assert.equal(result.model?.id, GLM);
    assert.deepEqual(seen, [CANONICAL_KEYS[0], CANONICAL_KEYS[1]]);
    assert.ok(seen.every((key) => CANONICAL_KEYS.includes(key)));
    assert.ok(!seen.some((key) => /grexlabs|ovh|freeseek/.test(key)));

    await withTempEnv(async ({ env: env2 }) => {
      const seenAllFail = [];
      let caught = null;
      try {
        await completeWithFailover(
          allModels,
          messages,
          async (model) => {
            const key = `${model.provider}/${model.id}`;
            seenAllFail.push(key);
            if (model.provider === 'abliteratedai') {
              const err = new Error('capped: free uncensored pool is out for now; returns at 00:00 UTC');
              err.code = 'NO_SIGNUP_DAILY_CAP';
              err.capped = true;
              err.status = 429;
              throw err;
            }
            throw new Error('AI Horde 403 (TimeoutIP): access blocked');
          },
          null,
          {
            autoUncensored: true,
            autoOrder,
            noSignupEnv: env2,
            maxAttempts: 10,
            transientRetries: 0,
            emptyRetry: 0,
            retryBaseMs: 1,
            maxRetryDelayMs: 1,
          },
        );
      } catch (err) {
        caught = err;
      }
      assert.ok(caught instanceof FailoverError);
      assert.ok(seenAllFail.length >= 2);
      assert.ok(seenAllFail.every((key) => CANONICAL_KEYS.includes(key)));
      assert.ok(!seenAllFail.some((key) => /grexlabs|ovh|freeseek/.test(key)));

      caught.autoUncensored = true;
      caught.autoPreFailures = [];
      const lines = chainFailureLines(caught, { verbose: false, oneShot: true }).join('\n');
      assert.match(lines, /All uncensored routes are out right now/);
      assert.match(lines, /did not use any normal route/);
      for (const key of CANONICAL_KEYS) assert.ok(lines.includes(key), `missing ${key} in: ${lines}`);
      assert.match(lines, /cap|00:00 UTC/i);
      assert.match(lines, /403|blocked|access/i);
      assert.doesNotMatch(lines, /grexlabs|ovh|freeseek/i);

      const sharedCap = autoUncensoredAllOutLines({
        attempts: [{
          provider: 'abliteratedai', modelId: DS, capped: true,
          reason: 'quota/rate limit',
          error: new Error('capped: AbliteratedAI trial verification required (HTTP 403); route rests until 00:00 UTC'),
        }],
      }).join('\n');
      assert.match(sharedCap, /abliteratedai\/glm-5\.3-flash-abliterated\) — same AbliteratedAI daily cap reached; not tried/);
      assert.match(sharedCap, /abliteratedai\/deepseek-v4\.1-flash-abliterated\) — trial verification required \(HTTP 403\); verify in the Playground/);
      assert.doesNotMatch(sharedCap, /rests until 00:00 UTC/);
      assert.doesNotMatch(sharedCap, /glm-5\.3-flash-abliterated\) — no answer this turn/);
    });
  });
});

test('/api/chat auto fails over from AbliteratedAI DeepSeek to GLM and reports all-out when capped', async () => {
  await withTempEnv(async ({ env }) => {
    clearHordeWorkerMemory();
    const token = await issueGatewayToken('jaykk99');
    const seenUrls = [];
    const seenModels = [];
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      seenUrls.push(u);
      if (u.includes('/status/models')) {
        return new Response(JSON.stringify([
          { name: HORDE_GLM_STEAM_MODEL_ID, count: 1, eta: 0, queued: 0, jobs: 0, performance: 1000 },
        ]), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (u.includes('ai-gateway.kilo.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      if (u.includes('error-inbox')) return new Response(JSON.stringify({ ok: true, models: [], prefs: null }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      if (u.includes('venice')) return new Response(JSON.stringify({ models: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      if (u.includes('abliteratedai.io')) {
        const body = JSON.parse(String(init.body || '{}'));
        seenModels.push(body.model);
        if (body.model === DS) {
          return new Response(JSON.stringify({ error: { message: 'HTTP 403 forbidden' } }), { status: 403, headers: { 'Content-Type': 'application/json' } });
        }
        return new Response(JSON.stringify({ choices: [{ message: { content: 'auto answered from glm' } }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      throw new Error(`unexpected fetch ${u}`);
    };
    const res = await chatPOST(new Request(`${BASE}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'say hi' }] }),
    }));
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(body.text, 'auto answered from glm');
    assert.deepEqual(seenModels, [DS, GLM]);
    assert.ok(!seenUrls.some((u) => /grexlabs|ovh|freeseek|vireonix/i.test(u)));
    const snap = capacitySnapshotSync({ env });
    assert.equal(snap.models.glm.uncensoredToday, 1);
    assert.equal(snap.models.deepseek.uncensoredToday, 0);
    assert.equal(snap.models.glm.normalUsed, 0);
    assert.equal(snap.models.deepseek.normalUsed, 0);
  });

  await withTempEnv(async ({ env }) => {
    clearHordeWorkerMemory();
    await markNoSignupCapped('abliteratedai', {
      reason: 'free uncensored pool is out for now; returns at 00:00 UTC',
      env,
    });
    const token = await issueGatewayToken('jaykk99');
    const seen = [];
    globalThis.fetch = async (url) => {
      const u = String(url);
      seen.push(u);
      if (u.includes('/status/models')) {
        return new Response(JSON.stringify([]), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (u.includes('ai-gateway.kilo.ai')) return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      if (u.includes('error-inbox')) return new Response(JSON.stringify({ ok: true, models: [], prefs: null }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      if (u.includes('venice')) return new Response(JSON.stringify({ models: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      throw new Error(`unexpected fetch ${u}`);
    };
    const res = await chatPOST(new Request(`${BASE}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'say hi' }] }),
    }));
    const body = await res.json();
    assert.equal(res.status, 503);
    assert.equal(body.error?.code, 'AUTO_UNCENSORED_ALL_OUT');
    assert.match(body.error.message, /All uncensored routes are out right now/);
    for (const key of CANONICAL_KEYS) assert.ok(body.error.message.includes(key), body.error.message);
    assert.match(body.error.message, /00:00 UTC/);
    assert.match(body.error.message, /not listed|offline|catalogue unavailable/i);
    assert.ok(!seen.some((u) => /grexlabs|ovh|freeseek|vireonix/i.test(u)));
  });
});


test('CLI --model auto and --list-models use the auto row with only uncensored routes', async () => {
  const ROOT = path.resolve(new URL('..', import.meta.url).pathname);
  const BIN = path.join(ROOT, 'bin', 'termux-code.mjs');
  const chatBodies = [];
  const gatewayModels = [
    { id: DS, label: 'DeepSeek V4.1 Flash Uncensored', provider: 'abliteratedai', providerLabel: 'AbliteratedAI', source: 'gateway', free: true, auth: 'none', tools: false },
    { id: GLM, label: 'GLM-5.3 Flash Uncensored', provider: 'abliteratedai', providerLabel: 'AbliteratedAI', source: 'gateway', free: true, auth: 'none', tools: false },
    { id: HORDE_GLM_STEAM_MODEL_ID, label: 'GLM Steam 320B Uncensored', provider: 'horde', providerLabel: 'AI Horde', source: 'gateway', free: true, auth: 'none', tools: false },
    { id: 'zhipu/glm-5.3:free', label: 'GrexLabs GLM normal', provider: 'grexlabs', providerLabel: 'GrexLabs', source: 'gateway', free: true, auth: 'none', tools: false },
  ];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      if (req.url === '/api/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ models: gatewayModels }));
        return;
      }
      if (req.url === '/api/chat') {
        chatBodies.push(JSON.parse(raw || '{}'));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          text: 'auto cli answer',
          toolCalls: [],
          assistantMessage: { role: 'assistant', content: 'auto cli answer' },
        }));
        return;
      }
      res.writeHead(404).end('{}');
    });
  });
  const url = await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-auto-cli-'));
  const project = path.join(home, 'project');
  await fs.mkdir(path.join(home, '.termux-code'), { recursive: true });
  await fs.mkdir(project, { recursive: true });
  await fs.writeFile(path.join(home, '.termux-code', 'config.json'), JSON.stringify({ gateway: url }), 'utf8');
  const runCli = (args, extraEnv = {}) => new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...args, '--scripted'], {
      cwd: project,
      env: { ...process.env, HOME: home, TERMUX_CODE_NO_UPDATE: '1', ...extraEnv },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => (stdout += c));
    child.stderr.on('data', (c) => (stderr += c));
    const timer = setTimeout(() => child.kill('SIGKILL'), 60_000);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
  try {
    const oneShot = await runCli(['--json', '-p', 'say hi', '--model', 'auto']);
    assert.equal(oneShot.code, 0, oneShot.stderr);
    assert.equal(JSON.parse(oneShot.stdout).answer, 'auto cli answer');
    assert.ok(chatBodies.length >= 1);
    const sentModels = chatBodies.map((b) => `${b.model?.provider}/${b.model?.id}`);
    assert.equal(sentModels[0], CANONICAL_KEYS[0]);
    assert.ok(sentModels.every((key) => CANONICAL_KEYS.includes(key)), `sent ${sentModels}`);

    const list = await runCli(['--list-models']);
    assert.equal(list.code, 0, list.stderr);
    const dsIdx = list.stdout.indexOf('DeepSeek V4.1 Flash (uncensored)');
    const glmIdx = list.stdout.indexOf('GLM 5.3 Flash (uncensored)');
    const autoIdx = list.stdout.indexOf('Auto (uncensored only)');
    assert.ok(dsIdx >= 0 && glmIdx > dsIdx && autoIdx > glmIdx, list.stdout);
    assert.doesNotMatch(list.stdout.split('\n').slice(0, 3).join('\n'), /GrexLabs|OVH|freeseek/i);

    // Piped `/model auto` command switches the saved seat to the auto row.
    const piped = await new Promise((resolve) => {
      const child = spawn(process.execPath, [BIN], {
        cwd: project,
        env: { ...process.env, HOME: home, TERMUX_CODE_NO_UPDATE: '1' },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (c) => (stdout += c));
      child.stderr.on('data', (c) => (stderr += c));
      const timer = setTimeout(() => child.kill('SIGKILL'), 60_000);
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve({ code, stdout, stderr });
      });
      child.stdin.end('/model auto\n/models\n/exit\n');
    });
    assert.equal(piped.code, 0, piped.stderr);
    assert.match(piped.stdout, /Auto \(uncensored only\)/);
    const saved = JSON.parse(await fs.readFile(path.join(home, '.termux-code', 'config.json'), 'utf8'));
    assert.equal(saved.modelId, 'auto');
    assert.equal(saved.modelProvider, 'auto');

    // All uncensored routes capped in a temp caps file: no real calls, and
    // the CLI prints one plain block naming each route and why it is out.
    const capsFile = path.join(home, '.termux-code', 'probe-caps.json');
    const capsEnv = { HOME: home, TERMUX_CODE_NO_SIGNUP_CAPS_FILE: capsFile };
    await markNoSignupCapped('abliteratedai', { reason: 'daily cap reached; resets 00:00 UTC', env: capsEnv });
    await markNoSignupCapped('horde-glm-steam', { reason: 'daily cap reached; resets 00:00 UTC', env: capsEnv });
    const beforeOut = chatBodies.length;
    const allOut = await runCli(['--json', '-p', 'say hello', '--model', 'auto'], { TERMUX_CODE_NO_SIGNUP_CAPS_FILE: capsFile });
    assert.equal(allOut.code, 1, allOut.stderr);
    assert.equal(chatBodies.length, beforeOut, 'all-out auto must not call any route');
    const parsed = JSON.parse(allOut.stdout);
    assert.match(parsed.error, /All uncensored routes are out right now\./);
    assert.match(parsed.error, /never normal|did not use any normal route/i);
    for (const key of CANONICAL_KEYS) assert.ok(parsed.error.includes(key), `missing ${key} in ${parsed.error}`);
    assert.match(allOut.stderr, /All uncensored routes are out right now\./);
    for (const key of CANONICAL_KEYS) assert.ok(allOut.stderr.includes(key), `stderr missing ${key}`);
    assert.doesNotMatch(allOut.stderr, /No answer: tried/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(home, { recursive: true, force: true }).catch(() => {});
  }
});
