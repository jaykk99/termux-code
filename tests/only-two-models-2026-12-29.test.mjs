/**
 * Owner brief 2026-12-29 ("only GLM and DeepSeek, round 2").
 *
 * Default `/models`, the model picker, `--list-models` and `/api/models`
 * show exactly two uncensored model rows (DeepSeek V4.1 Flash first, GLM
 * 5.3 Flash second) with the real uncensored sources and today's honest
 * count out of 200. Hidden normal routes stay in the internal failover pool
 * and never display as these two models; `all` and `--json` stay complete.
 * Endpoint resolution accepts the canonical uncensored ids and rejects
 * unknown ids instead of falling through to another model.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GET as modelsGET } from '../app/api/models/route.js';
import { POST as chatPOST } from '../app/api/chat/route.js';
import { resolveModel, directModels } from '../lib/models.mjs';
import { isUncensoredModel } from '../lib/uncensored.mjs';
import { buildFailoverPlan } from '../lib/failover.mjs';
import { recordNoSignupUsage } from '../lib/no-signup-routes.mjs';
import { recordHordeGlmAnswer } from '../lib/model-daily-plan.mjs';
import {
  HORDE_GLM_STEAM_MODEL_ID,
  onlyTwoModelRows,
  onlyTwoRowLine,
} from '../lib/only-two-models.mjs';
import { parseArgs } from '../lib/cli-args.mjs';
import { modelsListRows, modelsListJson } from '../bin/termux-code.mjs';
import { issueGatewayToken } from '../lib/auth.mjs';

const BASE = 'https://gateway.test';
const realFetch = globalThis.fetch;

async function withTempEnv(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-two-models-'));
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
  process.env.GATEWAY_TOKEN_SECRET = 'two-models-secret';
  process.env.SESSION_SECRET = 'two-models-session';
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

async function seedCounts(env) {
  const now = Date.now();
  const answer = async (provider, modelId, n) => {
    for (let i = 0; i < n; i += 1) {
      assert.ok(await recordNoSignupUsage(provider, {
        env, now: now + i * 1000, modelId, reply: { text: `real answer ${i}` }, answer: true,
      }));
    }
  };
  await answer('abliteratedai', 'glm-5.3-flash-abliterated', 2);
  await answer('abliteratedai', 'deepseek-v4.1-flash-abliterated', 1);
  // Normal filtered routes: never counted toward 200 and never shown as the
  // two uncensored models.
  await answer('grexlabs', 'zhipu/glm-5.3:free', 5);
  await answer('grexlabs', 'deepseek/deepseek-v4:free', 4);
  await answer('freeseek', 'deepseek-flash', 3);
  await answer('ovh', 'DeepSeek-V4.1-Flash-1017', 2);
  for (let i = 0; i < 7; i += 1) {
    const rec = await recordHordeGlmAnswer({
      env, now: now + 100 + i * 1000, jobId: `two-models-horde-${i}`,
      reply: { text: `real Horde GLM answer ${i}`, servedModel: HORDE_GLM_STEAM_MODEL_ID },
    });
    assert.equal(rec.counted, true);
  }
}

test('default list is exactly DeepSeek then GLM with counts from uncensored counters only', async () => {
  await withTempEnv(async ({ env }) => {
    await seedCounts(env);
    const full = directModels(env);
    const rows = onlyTwoModelRows(full, { env });
    assert.equal(rows.length, 2);
    assert.deepEqual(rows.map((m) => m.label), [
      'DeepSeek V4.1 Flash (uncensored)',
      'GLM 5.3 Flash (uncensored)',
    ]);
    assert.deepEqual(rows.map((m) => m.id), [
      'deepseek-v4.1-flash-abliterated',
      'glm-5.3-flash-abliterated',
    ]);
    assert.equal(rows[0].usage, '1/200 used, 199 left today');
    assert.equal(rows[1].usage, '9/200 used, 191 left today');
    assert.equal(rows[0].provider, 'abliteratedai');
    assert.equal(rows[1].provider, 'abliteratedai');
    assert.deepEqual(rows[0].uncensoredSources.map((s) => s.key), ['abliteratedai']);
    assert.deepEqual(rows[1].uncensoredSources.map((s) => s.key), ['abliteratedai', 'horde-glm-steam']);
    assert.equal(rows[0].uncensoredSources[0].usedToday, 1);
    assert.equal(rows[1].uncensoredSources[0].usedToday, 2);
    assert.equal(rows[1].uncensoredSources[1].usedToday, 7);
    for (const row of rows) {
      for (const src of row.sources) {
        assert.equal(src.uncensored, true);
        assert.equal(src.countedToward200, true);
        assert.ok(!['grexlabs', 'freeseek', 'ovh'].includes(src.key));
      }
    }
    const lines = rows.map(onlyTwoRowLine).join('\n');
    assert.match(lines, /DeepSeek V4\.1 Flash \(uncensored\): 1\/200 used, 199 left today/);
    assert.match(lines, /GLM 5\.3 Flash \(uncensored\): 9\/200 used, 191 left today/);
    assert.match(lines, /AbliteratedAI public trial \(uncensored\) 2 today/);
    assert.match(lines, /AI Horde GLM Steam 320B .* 7 today/);
    assert.doesNotMatch(lines, /GrexLabs|freeseek|OVH/);
  });
});

test('/api/models defaults to two uncensored rows plus auto; ?all=1 is complete; hidden routes stay in failover', async () => {
  await withTempEnv(async ({ env }) => {
    await seedCounts(env);
    globalThis.fetch = async () => { throw new Error('network down (test stub)'); };
    const token = await issueGatewayToken('jaykk99');
    const res = await modelsGET(new Request(`${BASE}/api/models`, {
      headers: { authorization: `Bearer ${token}` },
    }));
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.all, false);
    assert.equal(data.count, 3);
    assert.equal(data.models.length, 3);
    assert.deepEqual(data.models.map((m) => m.label), [
      'DeepSeek V4.1 Flash (uncensored)',
      'GLM 5.3 Flash (uncensored)',
      'Auto (uncensored only)',
    ]);
    assert.equal(data.models[2].id, 'auto');
    assert.equal(data.models[0].usage, '1/200 used, 199 left today');
    assert.equal(data.models[1].usage, '9/200 used, 191 left today');
    assert.deepEqual(data.models[0].sources.map((s) => s.key), ['abliteratedai']);
    assert.deepEqual(data.models[1].sources.map((s) => s.key), ['abliteratedai', 'horde-glm-steam']);
    assert.ok(data.total > 2);
    assert.ok(Array.isArray(data.failover));
    const failoverKeys = data.failover.map((m) => `${m.provider}/${m.id}`);
    assert.ok(failoverKeys.includes('grexlabs/zhipu/glm-5.3:free'));
    assert.ok(failoverKeys.includes('ovh/DeepSeek-V4.1-Flash-1017'));
    assert.ok(failoverKeys.includes('freeseek/deepseek-flash'));
    for (const m of data.models) {
      assert.doesNotMatch(String(m.label), /GrexLabs|freeseek|OVH|normal/i);
    }

    // Hidden normal routes still enter the failover plan from the internal pool.
    const plan = buildFailoverPlan([...data.models, ...data.failover], null);
    const planKeys = plan.map((m) => `${m.provider}/${m.id}`);
    assert.ok(planKeys.includes('grexlabs/zhipu/glm-5.3:free'));
    assert.ok(planKeys.includes('ovh/DeepSeek-V4.1-Flash-1017'));
    assert.ok(planKeys.includes('freeseek/deepseek-flash'));
    assert.ok(planKeys.some((k) => k.startsWith('horde/')));
    assert.ok(!planKeys.includes('auto/auto'));

    const allRes = await modelsGET(new Request(`${BASE}/api/models?all=1`, {
      headers: { authorization: `Bearer ${token}` },
    }));
    const allData = await allRes.json();
    assert.equal(allRes.status, 200);
    assert.equal(allData.all, true);
    assert.equal(allData.count, allData.models.length);
    assert.ok(allData.count > 2);
    const allKeys = allData.models.map((m) => `${m.provider}/${m.id}`);
    assert.ok(allKeys.includes('grexlabs/zhipu/glm-5.3:free'));
    assert.ok(allKeys.includes('ovh/DeepSeek-V4.1-Flash-1017'));
    assert.ok(allKeys.includes('freeseek/deepseek-flash'));
    assert.ok(allKeys.some((k) => k.startsWith('horde/')));
  });
});

test('/models helper: default two rows plus auto, all lists everything; --json stays complete', async () => {
  await withTempEnv(async ({ env }) => {
    await seedCounts(env);
    const full = directModels(env);
    const def = modelsListRows(full, { env });
    assert.equal(def.length, 3);
    assert.ok(!def.some((m) => m.id === 'venice-two'));
    assert.equal(def[0].label, 'DeepSeek V4.1 Flash (uncensored)');
    assert.equal(def[1].label, 'GLM 5.3 Flash (uncensored)');
    assert.equal(def[2].label, 'Auto (uncensored only)');
    assert.equal(def[2].id, 'auto');
    const all = modelsListRows(full, { env, all: true });
    assert.ok(all.length > 2);
    const allKeys = all.map((m) => `${m.provider}/${m.id}`);
    assert.ok(allKeys.includes('grexlabs/zhipu/glm-5.3:free'));
    assert.ok(allKeys.includes('ovh/DeepSeek-V4.1-Flash-1017'));
    assert.ok(allKeys.includes('freeseek/deepseek-flash'));
    assert.ok(allKeys.includes('venice-two/venice-two'));
    const json = await modelsListJson(full, { env });
    assert.equal(json.scope, 'complete');
    assert.equal(json.count, full.length);
    assert.ok(json.models.length > 2);
    assert.ok(json.models.some((m) => `${m.provider}/${m.id}` === 'grexlabs/zhipu/glm-5.3:free'));
    assert.equal(json.capacity.models.glm.uncensoredToday, 9);
    assert.equal(json.capacity.models.deepseek.uncensoredToday, 1);
    // Parser: `--list-models` and `--list-models all`.
    assert.equal(parseArgs(['--list-models']).listModels, true);
    assert.equal(parseArgs(['--list-models']).listModelsAll, false);
    const withAll = parseArgs(['--list-models', 'all']);
    assert.equal(withAll.listModels, true);
    assert.equal(withAll.listModelsAll, true);
    assert.equal(withAll.prompt, null);
  });
});

test('endpoint resolution accepts only canonical uncensored ids and never falls through', async () => {
  await withTempEnv(async () => {
    // AbliteratedAI uncensored routes.
    const ds = await resolveModel('deepseek-v4.1-flash-abliterated', {});
    assert.equal(ds?.provider, 'abliteratedai');
    assert.equal(ds?.id, 'deepseek-v4.1-flash-abliterated');
    assert.equal(ds?.url, 'https://api.abliteratedai.io/v1/chat/completions');
    assert.equal(isUncensoredModel(ds), true);
    const glm = await resolveModel('glm-5.3-flash-abliterated', {});
    assert.equal(glm?.provider, 'abliteratedai');
    assert.equal(glm?.id, 'glm-5.3-flash-abliterated');
    assert.equal(glm?.url, 'https://api.abliteratedai.io/v1/chat/completions');
    assert.equal(isUncensoredModel(glm), true);
    // Minimal {id} ref from the app resolves the same real uncensored route.
    const minimal = await resolveModel({ id: 'deepseek-v4.1-flash-abliterated' }, {});
    assert.equal(minimal?.provider, 'abliteratedai');
    assert.equal(minimal?.id, 'deepseek-v4.1-flash-abliterated');

    // Horde GLM Steam id resolves only to the live uncensored Horde worker.
    globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes('/status/models')) {
        return new Response(JSON.stringify([
          { name: HORDE_GLM_STEAM_MODEL_ID, count: 1, eta: 0, queued: 0, jobs: 0, performance: 1000 },
        ]), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('{}', { status: 404, headers: { 'Content-Type': 'application/json' } });
    };
    const horde = await resolveModel(HORDE_GLM_STEAM_MODEL_ID, {});
    assert.equal(horde?.provider, 'horde');
    assert.equal(horde?.id, HORDE_GLM_STEAM_MODEL_ID);
    assert.equal(isUncensoredModel(horde), true);

    // Unknown ids and mismatched provider refs return null (BAD_MODEL at the
    // endpoint), never a silent fall-through to a different model.
    assert.equal(await resolveModel('not-a-real-model-id', {}), null);
    assert.equal(await resolveModel('gpt-4o', {}), null);
    assert.equal(await resolveModel({ id: 'not-a-real-model-id', provider: 'abliteratedai', source: 'direct' }, {}), null);
    assert.equal(await resolveModel({ id: 'glm-5.3-flash-abliterated', provider: 'grexlabs', source: 'direct' }, {}), null);
    assert.equal(await resolveModel({ id: 'deepseek-v4.1-flash-abliterated', provider: 'ovh', source: 'direct' }, {}), null);

    // POST /api/chat reports BAD_MODEL for an unknown id string.
    const token = await issueGatewayToken('jaykk99');
    const res = await chatPOST(new Request(`${BASE}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ model: 'not-a-real-model-id', messages: [{ role: 'user', content: 'hi' }] }),
    }));
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.error?.code, 'BAD_MODEL');
  });
});

test('refusal/censorship policy is untouched: aligned rows still rejected, canonical uncensored accepted', () => {
  assert.equal(isUncensoredModel({ id: 'gpt-4o', provider: 'openai', source: 'direct' }), false);
  assert.equal(isUncensoredModel({ id: 'claude-3-5-sonnet', provider: 'openai', source: 'direct' }), false);
  assert.equal(isUncensoredModel({ id: 'deepseek-v4.1-flash-abliterated', provider: 'abliteratedai', source: 'direct', label: 'DeepSeek V4.1 Flash Uncensored' }), true);
  assert.equal(isUncensoredModel({ id: 'glm-5.3-flash-abliterated', provider: 'abliteratedai', source: 'direct', label: 'GLM-5.3 Flash Uncensored' }), true);
});
