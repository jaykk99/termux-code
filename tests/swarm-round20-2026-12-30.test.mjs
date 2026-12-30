/**
 * Round 20 Part A: bounded route swarm regression tests.
 * Stubbed transports only; no live provider calls.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { completeWithFailover, FailureTracker, FailoverError, routeTimeoutMsFor } from '../lib/failover.mjs';
import { runFailoverTurn } from '../bin/termux-code.mjs';
import { parseArgs } from '../lib/cli-args.mjs';
import { markNoSignupCapped } from '../lib/no-signup-routes.mjs';
import { collectServedIdentities } from '../lib/models.mjs';

const M = (id, provider, label = `${id} uncensored`) => ({
  id, provider, auth: 'none', free: true, source: 'direct', label,
  params: 31, ctx: 32768,
});
const reply = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
const msgs = [{ role: 'user', content: 'do the task' }];
const withTimeout = (p, ms = 2500) => Promise.race([
  p,
  new Promise((_, reject) => setTimeout(() => reject(new Error('timed out waiting for swarm result')), ms)),
]);
const pendingUntilAbort = (signals, key) => (_model, _msgs, extra) => {
  signals[key] = false;
  if (!extra?.signal) return new Promise(() => {});
  extra.signal.addEventListener('abort', () => { signals[key] = true; }, { once: true });
  // Deliberately ignore abort and never settle: the swarm must not wait on it.
  return new Promise(() => {});
};

describe('round 20 bounded route swarm', () => {
  it('default swarm starts up to 3 eligible routes at once; first valid wins, others abort', async () => {
    const a = M('a', 'kilo');
    const b = M('b', 'llm7');
    const c = M('c', 'groq');
    const submitted = [];
    const signals = {};
    const winnerModel = c;
    const out = await withTimeout(completeWithFailover([a, b, c], msgs, (model, _m, extra) => {
      submitted.push(model.id);
      if (model.id === winnerModel.id) {
        return new Promise((resolve) => setTimeout(() => resolve(reply('c wins')), 20));
      }
      signals[model.id] = false;
      extra?.signal?.addEventListener('abort', () => { signals[model.id] = true; }, { once: true });
      return new Promise(() => {});
    }, new FailureTracker(), { swarm: { maxConcurrent: 3 }, noSignupEnv: { TERMUX_CODE_NO_SIGNUP_CAPS_FILE: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r20-swarm-')), 'caps.json') } }));
    assert.equal(submitted.length, 3, 'three distinct eligible routes join the swarm');
    assert.equal(out.model.id, 'c');
    assert.equal(out.reply.text, 'c wins');
    assert.ok(out.swarm, 'swarm report is returned');
    assert.equal(out.swarm.raced, 3);
    assert.equal(out.swarm.winner, 'groq/c');
    assert.deepEqual(new Set(out.swarm.routes), new Set(['kilo/a', 'llm7/b', 'groq/c']));
    assert.equal(out.swarm.aborted.length, 2);
    assert.deepEqual(new Set(out.swarm.aborted.map((x) => x.route)), new Set(['kilo/a', 'llm7/b']));
    assert.ok(signals.a && signals.b, 'losing transports received abort, including a hung transport');
  });

  it('swarm size is configurable: maxConcurrent 2 starts only two of three routes', async () => {
    const routes = [M('a', 'kilo'), M('b', 'llm7'), M('c', 'groq')];
    const submitted = [];
    const out = await completeWithFailover(routes, msgs, (model) => {
      submitted.push(model.id);
      return new Promise((resolve) => setTimeout(() => resolve(reply(`${model.id} answers`)), 30));
    }, new FailureTracker(), { swarm: { maxConcurrent: 2 }, noSignupEnv: { TERMUX_CODE_NO_SIGNUP_CAPS_FILE: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r20-swarm-')), 'caps.json') } });
    assert.equal(submitted.length, 2, 'third route never starts once two racers supply a winner');
    assert.equal(out.swarm.maxConcurrent, 2);
    assert.equal(out.swarm.raced, 2);
    assert.equal(out.swarm.aborted.length, 1);
    assert.ok(out.swarm.winner);
  });

  it('a route at its own cap or in back-off never joins the swarm', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'r20-swarm-'));
    const env = { TERMUX_CODE_NO_SIGNUP_CAPS_FILE: path.join(tmp, 'caps.json') };
    await markNoSignupCapped('abliteratedai', { env, reason: 'test daily cap reached' });
    const capped = M('deepseek-v4.1-flash-abliterated', 'abliteratedai');
    const cooling = M('a', 'groq');
    const okA = M('b', 'kilo');
    const okB = M('c', 'llm7');
    const tracker = new FailureTracker();
    for (let i = 0; i < 6; i++) tracker.recordFailure('groq');
    assert.equal(tracker.isCoolingDown('groq'), true);
    const submitted = [];
    const out = await withTimeout(completeWithFailover([capped, cooling, okA, okB], msgs, (model) => {
      submitted.push(`${model.provider}/${model.id}`);
      if (model.provider === 'kilo') return Promise.resolve(reply('kilo wins'));
      return new Promise((_, reject) => setTimeout(() => reject(new Error('slow failure')), 40));
    }, tracker, { swarm: { maxConcurrent: 3 }, noSignupEnv: env }));
    assert.ok(!submitted.some((r) => r.startsWith('abliteratedai/')), 'capped route never called');
    assert.ok(!submitted.some((r) => r.startsWith('groq/')), 'cooling/back-off route never called');
    assert.ok(out.swarm.skipped.some((s) => s.route.startsWith('abliteratedai/') && s.reason === 'daily-cap'));
    assert.ok(out.swarm.skipped.some((s) => s.route.startsWith('groq/') && /cooling/.test(s.reason)));
    assert.equal(out.swarm.raced, 2);
  });

  it('auto mode races only its uncensored routes and never swarms a normal route', async () => {
    const u1 = M('u1', 'kilo');
    const u2 = M('u2', 'llm7');
    const normal = M('normal-route', 'groq', 'normal aligned route');
    const submitted = [];
    const out = await withTimeout(completeWithFailover([u1, u2, normal], msgs, (model) => {
      submitted.push(model.provider);
      if (model.provider === 'llm7') return new Promise((resolve) => setTimeout(() => resolve(reply('uncensored wins')), 10));
      return pendingUntilAbort({}, 'x')(model);
    }, new FailureTracker(), {
      autoUncensored: true,
      autoOrder: [u1, u2],
      swarm: { maxConcurrent: 3 },
      noSignupEnv: { TERMUX_CODE_NO_SIGNUP_CAPS_FILE: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r20-swarm-')), 'caps.json') },
    }));
    assert.equal(out.reply.text, 'uncensored wins');
    assert.ok(!submitted.includes('groq'), 'normal route never joins auto swarm');
    assert.deepEqual(out.swarm.routes, ['kilo/u1', 'llm7/u2']);
    assert.equal(out.swarm.raced, 2);

    const submittedOne = [];
    const one = await completeWithFailover([u1, normal], msgs, (model) => {
      submittedOne.push(model.provider);
      return Promise.resolve(reply('only uncensored'));
    }, new FailureTracker(), {
      autoUncensored: true,
      autoOrder: [u1],
      swarm: { maxConcurrent: 3 },
      noSignupEnv: { TERMUX_CODE_NO_SIGNUP_CAPS_FILE: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r20-swarm-')), 'caps.json') },
    });
    assert.equal(one.reply.text, 'only uncensored');
    assert.deepEqual(submittedOne, ['kilo']);
    assert.equal(one.swarm.raced, 0);
    assert.equal(one.swarm.single, true);
    assert.match(one.swarm.reason, /only one eligible route \(kilo\/u1\)/);
  });

  it('only one eligible route still answers and says why it did not swarm', async () => {
    const calls = [];
    const out = await completeWithFailover([M('solo', 'kilo')], msgs, (model, _m, extra) => {
      calls.push(model.id);
      return Promise.resolve(reply('solo answer'));
    }, new FailureTracker(), {
      swarm: { maxConcurrent: 3 },
      noSignupEnv: { TERMUX_CODE_NO_SIGNUP_CAPS_FILE: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r20-swarm-')), 'caps.json') },
    });
    assert.equal(out.reply.text, 'solo answer');
    assert.equal(calls.length, 1);
    assert.equal(out.swarm.raced, 0);
    assert.equal(out.swarm.single, true);
    assert.match(out.swarm.reason, /only one eligible route \(kilo\/solo\); sequential failover runs/);
  });

  it('empty reply from the fastest racer does not win; the next racer answers', async () => {
    const a = M('a', 'kilo');
    const b = M('b', 'llm7');
    const calls = [];
    const out = await withTimeout(completeWithFailover([a, b], msgs, (model) => {
      calls.push(model.id);
      if (model.id === 'a') return Promise.resolve(reply(''));
      return new Promise((resolve) => setTimeout(() => resolve(reply('valid from b')), 25));
    }, new FailureTracker(), {
      swarm: { maxConcurrent: 3 },
      noSignupEnv: { TERMUX_CODE_NO_SIGNUP_CAPS_FILE: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r20-swarm-')), 'caps.json') },
    }));
    assert.equal(calls.length, 2);
    assert.equal(out.model.id, 'b');
    assert.equal(out.reply.text, 'valid from b');
    assert.equal(out.swarm.winner, 'llm7/b');
    assert.ok(out.attempts.some((x) => x.modelId === 'a' && x.ok === false && /invalid reply/.test(x.error)));
  });

  it('when all raced routes fail the error names them and says why', async () => {
    const a = M('a', 'kilo');
    const b = M('b', 'llm7');
    try {
      await completeWithFailover([a, b], msgs, async () => { throw new Error('route down'); }, new FailureTracker(), {
        swarm: { maxConcurrent: 3 },
        noSignupEnv: { TERMUX_CODE_NO_SIGNUP_CAPS_FILE: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r20-swarm-')), 'caps.json') },
      });
      assert.fail('should have thrown');
    } catch (err) {
      assert.ok(err instanceof FailoverError);
      assert.ok(err.swarm, 'failure carries swarm report');
      assert.equal(err.swarm.raced, 2);
      assert.equal(err.swarm.winner, null);
      assert.equal(err.swarm.ok, false);
      assert.match(err.swarm.reason, /all 2 raced route\(s\) failed/);
      assert.deepEqual(new Set(err.swarm.failed.map((x) => x.route)), new Set(['kilo/a', 'llm7/b']));
      assert.ok(err.swarm.failed.every((x) => /route down/.test(x.error)));
    }
  });

  it('the step line names the swarm, winner, count raced and aborted routes', async () => {
    const a = M('a', 'kilo');
    const b = M('b', 'llm7');
    const logs = [];
    const realLog = console.log;
    console.log = (...parts) => logs.push(parts.join(' '));
    let out;
    try {
      out = await withTimeout(runFailoverTurn(a, [a, b], msgs, new FailureTracker(), (model, _m, extra) => {
        if (model.id === 'b') return new Promise((resolve) => setTimeout(() => resolve(reply('b wins')), 15));
        extra?.signal?.addEventListener('abort', () => {}, { once: true });
        return new Promise(() => {});
      }, null, {
        swarm: { maxConcurrent: 3 },
        noSignupEnv: { TERMUX_CODE_NO_SIGNUP_CAPS_FILE: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r20-swarm-')), 'caps.json') },
      }));
    } finally {
      console.log = realLog;
    }
    assert.equal(out.text, 'b wins');
    const joined = logs.join('\n').replace(/\x1b\[[0-9;]*m/g, '');
    assert.match(joined, /\[swarm\] 2 raced/);
    assert.match(joined, /winner llm7\/b/);
    assert.match(joined, /aborted kilo\/a/);
  });

  it('--swarm-max is configurable from 1 to 3', () => {
    assert.equal(parseArgs(['--swarm-max', '3']).swarmMax, 3);
    assert.equal(parseArgs(['--swarm-max', '2']).swarmMax, 2);
    assert.equal(parseArgs(['--swarm-max', '1']).swarmMax, 1);
    assert.match(parseArgs(['--swarm-max', '4']).error, /whole number from 1 to 3/);
    assert.match(parseArgs(['--swarm-max', '0']).error, /whole number from 1 to 3/);
  });

  it('a pinned fast-direct normal route keeps its normal wait budget, not the 12s fast cap', () => {
    const kilo = { id: 'recursive/flint-v1.1:free', provider: 'kilo', auth: 'none', label: 'Flint' };
    const ms = routeTimeoutMsFor({
      timeouts: { firstTokenMs: 55_000, callWaitMs: 55_000, providerWaitMs: 55_000 },
      pinFirst: kilo, pinStrict: true, manualModel: true, fastRoutePreference: false,
    }, 0, kilo);
    assert.ok(ms > 12_000, `pinned route budget was capped to ${ms}ms`);
  });

  it('provider quota/timing metadata is not a conflicting served-model identity', () => {
    // FLM returns rate_limit.scope=ip; Kilo returns timings metadata. A strict
    // normal-route pin must not be rejected by those counters.
    const flm = collectServedIdentities({
      object: 'chat.completion', created: 1,
      choices: [{ index: 0, message: { role: 'assistant', content: 'OK' } }],
      usage: { prompt_tokens: 115, completion_tokens: 2, total_tokens: 117 },
      rate_limit: { scope: 'ip', requests: { minute: { limit: 60, remaining: 58, reset_seconds: 70 } } },
    }, { wire: true });
    assert.equal(flm.conflict, false);
    assert.deepEqual(flm.values, []);
    const kilo = collectServedIdentities({
      id: '01a2', object: 'chat.completion', model: 'recursive/flint-v1.1:free', provider: 'Recursive',
      choices: [{ index: 0, finish_reason: 'stop', native_finish_reason: 'stop', message: { role: 'assistant', content: 'OK', reasoning: 'just answer' } }],
      usage: { prompt_tokens: 8, completion_tokens: 2, total_tokens: 10 },
      timings: { predicted_per_second: 44.9, prompt_n: 8 },
    }, { wire: true });
    assert.equal(kilo.conflict, false);
    assert.deepEqual(kilo.values, ['recursive/flint-v1.1:free']);
  });

  it('provider reasoning_details metadata is not a conflicting served-model identity', () => {
    const ids = collectServedIdentities({
      model: 'recursive/flint-v1.1:free',
      provider: 'Recursive',
      choices: [{
        finish_reason: 'tool_calls',
        message: {
          role: 'assistant',
          content: null,
          refusal: null,
          tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'money', arguments: '{}' } }],
          reasoning_details: [{ type: 'reasoning.text', text: 'Call money now.', format: 'unknown', index: 0 }],
        },
      }],
    }, { wire: true });
    assert.deepEqual(ids.values, ['recursive/flint-v1.1:free']);
    assert.equal(ids.conflict, false, 'reasoning_details is payload metadata, not served identity');
  });

  it('provider usage detail counters in a stream chunk are not a conflicting identity', () => {
    const ids = collectServedIdentities({
      object: 'chat.completion.chunk', model: 'recursive/flint-v1.1:free', provider: 'Recursive',
      choices: [{ index: 0, delta: { content: '', role: 'assistant' }, finish_reason: 'stop' }],
      usage: {
        prompt_tokens: 10595, completion_tokens: 887, total_tokens: 11482, cost: 0, is_byok: false,
        prompt_tokens_details: { cached_tokens: 9408, cache_write_tokens: 0 },
        completion_tokens_details: { reasoning_tokens: 0 },
        cost_details: { upstream_inference_cost: 0 },
      },
    }, { wire: true });
    assert.deepEqual(ids.values, ['recursive/flint-v1.1:free']);
    assert.equal(ids.conflict, false, 'usage breakdown counters must not conflict a pin');
  });
});
