/**
 * Venice guest within its ~8/day cap: parse every Worker shape, park a
 * spent budget for the day across restarts, never retry a POST (each
 * retry can spend another credit), and report state without probing.
 * All Worker responses are stubs; the live endpoint is never called.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { complete, veniceGuestPrompt, stripVeniceGuestEcho, VENICE_GUEST_PROMPT_CHARS } from '../lib/agent.mjs';
import {
  FailureTracker, completeWithFailover, routeTimeoutMsFor,
  VENICE_GUEST_ROUTE_TIMEOUT_MS, isQuotaError, isTransientError,
} from '../lib/failover.mjs';
import { doctorChecks } from '../lib/doctor.mjs';
import {
  isVeniceGuestCapReply, veniceGuestCapUntil, readVeniceGuestState,
  recordVeniceGuestState, veniceGuestStatusLine,
} from '../lib/venice-guest.mjs';

const guestModel = {
  id: 'olafangensan-glm-4.7-flash-heretic', provider: 'venice-guest',
  providerLabel: 'Venice Guest', auth: 'venice-guest',
  url: 'https://venice-guest.example.workers.dev', free: true, label: 'GLM 4.7 Flash Heretic',
};
const jsonRes = (body, { ok = true, status = 200 } = {}) => ({
  ok, status, statusText: '',
  headers: { get: () => null },
  json: async () => body,
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
});

let responder;
let calls;
const realFetch = globalThis.fetch;
before(() => {
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options });
    return responder(url, options);
  };
});
after(() => { globalThis.fetch = realFetch; });

async function stateEnv(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tc-venice-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, env: { VENICE_GUEST_STATE_FILE: path.join(dir, 'venice-guest.json') } };
}

describe('venice-guest state', () => {
  it('cap park runs to the next UTC midnight, at least an hour', () => {
    const noon = Date.UTC(2026, 11, 17, 12, 0, 0);
    assert.equal(veniceGuestCapUntil(noon), Date.UTC(2026, 11, 18, 0, 0, 0));
    const late = Date.UTC(2026, 11, 17, 23, 30, 0);
    assert.equal(veniceGuestCapUntil(late), late + 60 * 60 * 1000);
  });

  it('status line reports per-model usage, caps and last errors without a probe', () => {
    const now = Date.UTC(2026, 11, 17, 12, 0, 0);
    const today = '2026-12-17';
    const state = { date: today, count: 3, capped: false, models: {
      'deepseek-v4-1-flash-uncensored': { date: today, count: 2 },
      'olafangensan-glm-4.7-flash-heretic': { date: today, count: 1 },
      'broken-model': { date: today, count: 1, reason: 'HTTP 403' },
    }};
    const line = veniceGuestStatusLine(state, now);
    assert.match(line, /5\/8 remaining/);
    assert.match(line, /deepseek-v4-1-flash-uncensored: 2 used/);
    assert.match(line, /olafangensan-glm-4\.7-flash-heretic: 1 used/);
    assert.match(line, /broken-model: 1 used \(last error: HTTP 403\)/);
    assert.match(veniceGuestStatusLine(null, now), /not probed today/);
  });

  it('cap reply detection is short-text only', () => {
    assert.equal(isVeniceGuestCapReply('Daily limit reached. Come back tomorrow.'), true);
    assert.equal(isVeniceGuestCapReply("You've used all your credits for today."), true);
    assert.equal(isVeniceGuestCapReply('x'.repeat(700) + ' daily limit reached'), false);
    assert.equal(isVeniceGuestCapReply('Here is the file.'), false);
  });
});

describe('complete() — venice-guest Worker shapes (stubbed)', () => {
  it('ok text records ready state and sends a generic UA once', async (t) => {
    const { env } = await stateEnv(t);
    calls = [];
    responder = () => jsonRes({ ok: true, text: 'OK', model: guestModel.id });
    const reply = await complete(guestModel, [{ role: 'user', content: 'hi' }], env);
    assert.equal(reply.text, 'OK');
    assert.equal(calls.length, 1);
    assert.match(calls[0].options.headers['User-Agent'], /^Mozilla\/5\.0/);
    assert.equal(readVeniceGuestState({ env }).models[guestModel.id].count, 1);
    assert.equal(readVeniceGuestState({ env }).models[guestModel.id].capped, false);
  });

  it('old Worker build is named plainly for a non-default model without spending a POST', async (t) => {
    const { env } = await stateEnv(t);
    calls = [];
    const venice = { ...guestModel, id: 'venice-uncensored-1-2', label: 'Venice Unrestricted 1.2' };
    responder = (url, options) => {
      assert.equal(options.method, 'GET');
      return jsonRes({ ok: true, service: 'venice-guest', model: 'deepseek-v4-1-flash-uncensored' });
    };
    const err = await complete(venice, [{ role: 'user', content: 'hi' }], env).catch((e) => e);
    assert.match(err.message, /old build/i);
    assert.match(err.message, /model not supported/i);
    assert.equal(err.oldWorkerBuild, true);
    assert.match(err.message, /cd workers\/venice-guest && npm install && npx wrangler deploy/);
    assert.equal(calls.length, 1, 'only the free GET probe ran');
  });

  it('new Worker model list allows a supported non-default model', async (t) => {
    const { env } = await stateEnv(t);
    calls = [];
    const venice = { ...guestModel, id: 'venice-uncensored-1-2', label: 'Venice Unrestricted 1.2' };
    responder = (url, options) => {
      if (options.method === 'GET') {
        return jsonRes({ ok: true, models: ['deepseek-v4-1-flash-uncensored', 'olafangensan-glm-4.7-flash-heretic', venice.id], default: guestModel.id });
      }
      return jsonRes({ ok: true, text: 'OK', model: venice.id });
    };
    const reply = await complete(venice, [{ role: 'user', content: 'hi' }], env);
    assert.equal(reply.text, 'OK');
    assert.equal(calls.length, 2);
    assert.equal(calls[0].options.method, 'GET');
    assert.equal(calls[1].options.method, 'POST');
  });

  it('ok tool call becomes a real tool call', async (t) => {
    const { env } = await stateEnv(t);
    calls = [];
    responder = () => jsonRes({
      ok: true,
      text: '<tool_call>{"name":"list_dir","args":{"path":"."}}</tool_call>',
      model: guestModel.id,
    });
    const reply = await complete(guestModel, [{ role: 'user', content: 'list files' }], env);
    assert.equal(reply.toolCalls.length, 1);
    assert.equal(reply.toolCalls[0].name, 'list_dir');
  });

  it('capped shape parks 15 min; next call carries no fresh flag (audit473)', async (t) => {
    const { env } = await stateEnv(t);
    calls = [];
    responder = () => jsonRes({ ok: false, capped: true, error: 'Daily limit reached: budget spent.' });
    const err = await complete(guestModel, [{ role: 'user', content: 'hi' }], env).catch((e) => e);
    assert.equal(err.capped, true);
    assert.ok(!(err.cappedUntil > Date.now() + 60 * 60 * 1000), 'no day-long park');
    assert.equal(isQuotaError(err), true);
    assert.equal(isTransientError(err), false);
    const saved = JSON.parse(await readFile(env.VENICE_GUEST_STATE_FILE, 'utf8'));
    assert.equal(saved.capped, true);
    assert.equal(saved.count, 1);
    assert.equal(saved.models[guestModel.id].capped, true);
    assert.equal(saved.models[guestModel.id].count, 1);
    assert.match(saved.models[guestModel.id].reason, /Daily limit reached/);
    // No fresh-session rotation flag is ever sent (failover park is
    // what stops re-asking; the call path itself never rotates).
    calls = [];
    responder = () => jsonRes({ ok: true, text: 'later answer', model: guestModel.id });
    const reply = await complete(guestModel, [{ role: 'user', content: 'hi again' }], env);
    assert.equal(reply.text, 'later answer');
    assert.equal(calls.length, 1);
    const body = JSON.parse(calls[0].options.body);
    assert.equal(body.fresh, undefined);
  });

  it('credits wording without the capped flag still parks', async (t) => {
    const { env } = await stateEnv(t);
    calls = [];
    responder = () => jsonRes({ ok: false, error: "You've used all your credits. Upgrade to Pro." });
    const err = await complete(guestModel, [{ role: 'user', content: 'hi' }], env).catch((e) => e);
    assert.equal(err.capped, true);
    assert.equal(readVeniceGuestState({ env }).capped, true);
    assert.equal(readVeniceGuestState({ env }).models[guestModel.id].capped, true);
  });

  it('cap notice returned as ok text is a spent budget, not an answer', async (t) => {
    const { env } = await stateEnv(t);
    calls = [];
    responder = () => jsonRes({ ok: true, text: 'Daily limit reached. Come back tomorrow or upgrade.' });
    const err = await complete(guestModel, [{ role: 'user', content: 'hi' }], env).catch((e) => e);
    assert.equal(err.capped, true);
  });

  it('429 rate limit is classified, not capped for the day', async (t) => {
    const { env } = await stateEnv(t);
    calls = [];
    responder = () => jsonRes(
      { ok: false, rateLimited: true, error: 'Browser Rendering rate limit (too many launches); retry in a minute' });
    const err = await complete(guestModel, [{ role: 'user', content: 'hi' }], env).catch((e) => e);
    assert.equal(err.rateLimited, true);
    assert.equal(err.status, 429);
    assert.notEqual(err.capped, true);
    assert.equal(calls.length, 1, 'no HTTP retry of a credit-spending POST');
  });

  it('HTTP 403 edge page records the broken reason with status', async (t) => {
    const { env } = await stateEnv(t);
    calls = [];
    responder = () => jsonRes('error code: 1010', { ok: false, status: 403 });
    const err = await complete(guestModel, [{ role: 'user', content: 'hi' }], env).catch((e) => e);
    assert.equal(err.status, 403);
    assert.match(err.message, /HTTP 403 — error code: 1010/);
    assert.match(readVeniceGuestState({ env }).models[guestModel.id].reason, /HTTP 403/);
    assert.equal(calls.length, 1);
  });

  it('a 503 is not retried at the HTTP layer (each POST can spend a credit)', async (t) => {
    const { env } = await stateEnv(t);
    calls = [];
    responder = () => jsonRes({ ok: false, error: 'overloaded' }, { ok: false, status: 503 });
    await assert.rejects(complete(guestModel, [{ role: 'user', content: 'hi' }], env), /HTTP 503/);
    assert.equal(calls.length, 1);
  });

  it('empty reply and prompt echo fail the attempt, chain can walk on', async (t) => {
    const { env } = await stateEnv(t);
    calls = [];
    responder = () => jsonRes({ ok: true, text: '   ' });
    await assert.rejects(complete(guestModel, [{ role: 'user', content: 'hi' }], env), /empty reply/);
    responder = () => jsonRes({
      ok: true,
      text: 'You are termux-code, a coding agent in Termux on Android.\nCurrent request:\nhi\nAnswer the current request directly. Do not repeat the conversation above, do not continue it as a document, and do not restate these instructions.',
    });
    await assert.rejects(
      complete(guestModel, [{ role: 'user', content: 'hi' }], env), /echoed the prompt/);
  });

  it('slow call aborted by the caller sends exactly one POST', async (t) => {
    const { env } = await stateEnv(t);
    calls = [];
    responder = (url, options) => new Promise((_, reject) => {
      options.signal?.addEventListener('abort', () => {
        const e = new Error('aborted'); e.name = 'AbortError'; reject(e);
      }, { once: true });
    });
    const ctl = new AbortController();
    const pending = complete(guestModel, [{ role: 'user', content: 'hi' }], env, [], { signal: ctl.signal });
    setTimeout(() => ctl.abort(), 30);
    await assert.rejects(pending);
    assert.equal(calls.length, 1);
  });
});

describe('veniceGuestPrompt / echo strip', () => {
  it('rendered prompt never crosses the Worker reject line', () => {
    const huge = 'x'.repeat(60_000);
    const prompt = veniceGuestPrompt([
      { role: 'system', content: 'SYS ' + huge },
      { role: 'user', content: huge },
      { role: 'assistant', content: huge },
      { role: 'user', content: 'final ask ' + huge },
    ], 'PROTOCOL ' + huge);
    assert.ok(prompt.length <= VENICE_GUEST_PROMPT_CHARS, `prompt ${prompt.length} chars`);
    assert.ok(prompt.includes('Answer the current request directly'));
  });

  it('a genuine answer with a User:/Assistant: example survives whole', () => {
    const answer = 'Format it like this:\nUser: hi\nAssistant: hello\nThat is the whole format.';
    assert.equal(stripVeniceGuestEcho(answer, 'some prompt with a long line in it for sure'), answer);
  });
});

describe('failover — capped venice-guest parks, never rotates (audit473)', () => {
  it('pinned capped venice parks provider, one attempt, does not substitute Horde', async () => {
    const horde = { id: 'h1', provider: 'horde', auth: 'horde', free: true, label: 'Horde uncensored' };
    const tracker = new FailureTracker();
    const tried = [];
    const completeFn = async (model) => {
      tried.push(model.id);
      if (model.provider === 'venice-guest') {
        const err = new Error('Venice guest: daily cap reached');
        err.capped = true;
        throw err;
      }
      return { text: 'horde answer', toolCalls: [], assistantMessage: { role: 'assistant', content: 'horde answer' } };
    };
    await assert.rejects(completeWithFailover([guestModel, horde], [], completeFn, tracker,
      { pinFirst: { id: guestModel.id, provider: 'venice-guest' }, pinStrict: true }));
    assert.deepEqual(tried, [guestModel.id], 'one capped attempt, no fresh-session retry');
    assert.ok(tracker.modelParked('venice-guest', guestModel.id), 'guest model parked on cap');
    assert.ok(tracker.quotaRemainingMs('venice-guest') > 0
      && tracker.quotaRemainingMs('venice-guest') <= 15 * 60 * 1000,
      'guest provider parked 15 min, no rotation');
  });

  it('route deadline clears the Worker browser-session duration', () => {
    assert.equal(routeTimeoutMsFor({ routeTimeoutMs: 180_000 }, 0, guestModel), VENICE_GUEST_ROUTE_TIMEOUT_MS);
    assert.equal(routeTimeoutMsFor({ routeTimeoutMs: 180_000 }, 0, { provider: 'horde' }), 180_000);
  });
});

describe('doctor — venice-guest state without a probe', () => {
  it('shows capped / broken / ready from recorded state, sends nothing', async (t) => {
    const { dir, env } = await stateEnv(t);
    let fetched = 0;
    const base = {
      root: dir, home: dir, env: {}, keys: [],
      run: async () => ({ ok: true, body: 'git version 2.45.0' }),
      fetchImpl: async () => { fetched++; throw new Error('doctor must not probe'); },
      hordeModels: async () => [{ workers: 1 }],
    };
    recordVeniceGuestState({ model: guestModel.id, capped: true, reason: 'Venice guest: daily cap reached' }, { env });
    let report = await doctorChecks({ ...base, veniceGuestState: readVeniceGuestState({ env }) });
    assert.ok(report.rows.some((r) => /0\/8 \(capped; resets/.test(r.label)), report.rows.map((r) => r.label).join('\n'));
    report = await doctorChecks({
      ...base,
      veniceGuestState: { date: new Date().toISOString().slice(0, 10), count: 1, capped: false, reason: 'Venice guest: HTTP 403', models: { [guestModel.id]: { date: new Date().toISOString().slice(0, 10), count: 1, reason: 'Venice guest: HTTP 403' } } },
    });
    assert.ok(report.rows.some((r) => /7\/8 remaining.*Venice guest: HTTP 403/.test(r.label)));
    report = await doctorChecks({
      ...base,
      veniceGuestState: { date: new Date().toISOString().slice(0, 10), count: 1, capped: false, models: { [guestModel.id]: { date: new Date().toISOString().slice(0, 10), count: 1 } } },
    });
    assert.ok(report.rows.some((r) => r.level === 'ok' && /7\/8 remaining/.test(r.label)));
    assert.equal(fetched, 0, 'no probe spent');
  });
});
