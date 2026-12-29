/**
 * No-network regression tests for the round-5 fixes (2026-12-28):
 *  1. slow text fallback runs only after fast routes fail fast, caps at 3
 *     calls per prompt per slice, prints the cap/reason, and a text-only
 *     route in a build task loses health and is banned for that prompt;
 *  2. the walk order lands the first required deliverable before the second
 *     research/read call and requires a write at 25% of the prompt budget.
 *
 * Stub routes answer text-only; no fetch, no live provider.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { directModels } from '../lib/models.mjs';
import { rankFastRoutes, formatRouteDecision } from '../lib/fast-routing.mjs';
import { completeWithFailover, FailoverError } from '../lib/failover.mjs';
import { SlowFallbackState, formatSlowCallLine } from '../lib/slow-fallback.mjs';
import { turn } from '../bin/termux-code.mjs';
import { runTool } from '../lib/tools.mjs';

const temp = (prefix) => fs.mkdtemp(path.join(os.tmpdir(), prefix));
const direct = (provider) => {
  const m = directModels({}).find((x) => x.provider === provider);
  assert.ok(m, `${provider} route is registered`);
  return m;
};
const reply = (text) => ({ text, toolCalls: [], assistantMessage: { role: 'assistant', content: text } });
const trackerBase = () => ({
  parkedProviders: [], parkedModels: [], routeErrors: [],
  isQuotaBlocked: () => false, isCoolingDown: () => false, modelParked: () => false,
  isBadModel: () => false, isRunFailed: () => false, routeErrorDeprioritized: () => false,
  recordSuccess: () => {}, recordRouteError: function (p, id, kind) { this.routeErrors.push(`${p}/${id}:${kind}`); return 1; },
  recordModelFailure: () => {}, clearModelFailure: () => {}, noteScopeSuccess: () => {}, noteScopeFailure: () => {},
  recordRouteStat: () => {}, recordFailure: () => {}, recordQueueTimeout: () => {},
  parkModel: function (p, id) { this.parkedModels.push(`${p}/${id}`); },
  parkProvider: function (p) { this.parkedProviders.push(p); },
});

test('round5 rule1: slow fallback starts after fast routes fail, stops at 3 calls, bans text-only routes, and prints cap/reason', async () => {
  const root = await temp('tc-round5-slow-cap-');
  const file = path.join(root, 'slow-fallback.json');
  try {
    const flm = direct('flm');
    const blockrun = direct('blockrun');
    const ovh = direct('ovh');
    const horde = direct('horde');
    const inferway = direct('inferway');
    const tracker = trackerBase();
    const noSignupEnv = { ...process.env, TERMUX_CODE_NO_SIGNUP_CAPS_FILE: path.join(root, 'caps.json') };
    const state = new SlowFallbackState({ file, promptKey: 'prompt-c1', now: () => 10_000 });
    const calls = [];
    const events = [];
    await assert.rejects(
      () => completeWithFailover([flm, blockrun, ovh, horde, inferway],
        [{ role: 'user', content: 'build c1 scraper' }],
        async (m) => {
          calls.push(m.provider);
          if (m.provider === 'flm') throw new Error('fast route down');
          return reply(`I will write the file soon (${m.provider})`);
        },
        tracker,
        {
          fastRoutePreference: true, requiresTools: true, promptChars: 3000, callPurpose: 'task',
          allowTextToolFallback: true, slowFallbackState: state, noSignupEnv,
          buildTask: true, mustWrite: true, onEvent: (e) => events.push(e),
        }),
      (err) => err instanceof FailoverError || /No tool-capable|no route/i.test(String(err?.message)),
    );
    // Fast sticky/healthy route first; then at most three slow text calls.
    assert.equal(calls[0], 'flm', 'fast route is tried first');
    assert.equal(calls.length, 4, `fast + 3 slow calls, got ${calls.join(', ')}`);
    const calledSlow = calls.slice(1);
    assert.equal(calledSlow.length, 3, 'slow cap is exactly 3');
    assert.equal(new Set(calledSlow).size, 3, 'each text-only route is called only once');
    const allSlow = ['blockrun', 'ovh', 'horde', 'inferway'];
    const unbanned = allSlow.find((p) => !calledSlow.includes(p));
    assert.ok(unbanned, 'a fourth slow candidate exists but the cap stops after three calls');
    assert.equal(state.summary().used, 3);
    assert.equal(state.summary().capReached, true);
    assert.equal(state.summary().banned.length, 3);
    assert.match(state.summary().reason, /cap reached/i);
    assert.ok(tracker.routeErrors.some((e) => /no tool call in build task/.test(e)), 'text-only route loses health');
    assert.ok(tracker.parkedModels.length >= 3, 'text-only routes are parked');
    const planEvent = events.find((e) => e.type === 'route-plan');
    assert.equal(planEvent?.slowFallbackRoutes?.[0], `${blockrun.provider}/${blockrun.id}`,
      'slow candidates are planned after the fast route');
    assert.equal(planEvent?.slowFallbackRoutes?.[0] === `${flm.provider}/${flm.id}`, false,
      'the fast route is not duplicated as a slow fallback');
    const capLine = formatSlowCallLine(state.summary());
    assert.match(capLine, /slow_cap=3\/3/, 'the [call] line prints the cap');
    assert.match(capLine, /slow_reason=.*slow cap reached/i, 'the [call] line prints the reason');
    assert.match(formatRouteDecision({ ...planEvent, slowCap: { limit: 3, used: 3, reached: true } }),
      /slow_fallback cap=3\/3 reason=cap reached/);

    // Same prompt, next slice/process: banned routes are not chosen again.
    const resumed = new SlowFallbackState({ file, promptKey: 'prompt-c1', now: () => 20_000 });
    assert.equal(resumed.summary().banned.length, 3, 'prompt-scoped bans persist across slices');
    const nextCalls = [];
    await assert.rejects(
      () => completeWithFailover([blockrun, ovh, horde, inferway],
        [{ role: 'user', content: 'build c1 scraper' }],
        async (m) => { nextCalls.push(m.provider); return reply('text only'); },
        tracker,
        {
          fastRoutePreference: true, requiresTools: true, promptChars: 3000, callPurpose: 'task',
          allowTextToolFallback: true, slowFallbackState: resumed, noSignupEnv,
          buildTask: true, mustWrite: true,
        }),
      (err) => err instanceof FailoverError || /No tool-capable/i.test(String(err?.message)),
    );
    assert.ok(!nextCalls.some((p) => calledSlow.includes(p)),
      'banned text-only routes are not called again for the prompt');
    assert.deepEqual(nextCalls, [unbanned], 'only the unbanned slow route is still a fallback once');
    const allBannedCalls = [];
    await assert.rejects(
      () => completeWithFailover([blockrun, ovh, horde, inferway],
        [{ role: 'user', content: 'build c1 scraper' }],
        async (m) => { allBannedCalls.push(m.provider); return reply('text only'); },
        tracker,
        {
          fastRoutePreference: true, requiresTools: true, promptChars: 3000, callPurpose: 'task',
          allowTextToolFallback: true, slowFallbackState: resumed, noSignupEnv,
          buildTask: true, mustWrite: true,
        }),
      (err) => err instanceof FailoverError || /No tool-capable/i.test(String(err?.message)),
    );
    assert.deepEqual(allBannedCalls, [], 'all four text-only routes are banned for the prompt');

    // The next prompt keeps its own fresh budget.
    const otherPrompt = new SlowFallbackState({ file, promptKey: 'prompt-c2', now: () => 30_000 });
    assert.equal(otherPrompt.summary().banned.length, 0);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('round5 rule1: a slow route answering text with no tool call in a build task loses health and the next slow route may write', async () => {
  const root = await temp('tc-round5-slownotool-');
  const file = path.join(root, 'slow-fallback.json');
  try {
    const flm = direct('flm');
    const blockrun = direct('blockrun');
    const ovh = direct('ovh');
    const tracker = trackerBase();
    const noSignupEnv = { ...process.env, TERMUX_CODE_NO_SIGNUP_CAPS_FILE: path.join(root, 'caps.json') };
    const state = new SlowFallbackState({ file, promptKey: 'prompt-c2', now: () => 1000 });
    const calls = [];
    const result = await completeWithFailover([flm, blockrun, ovh],
      [{ role: 'user', content: 'build c2 sqlite app' }],
      async (m) => {
        calls.push(m.provider);
        if (m.provider === 'flm') throw new Error('fast route down');
        if (m.provider === 'blockrun') return reply('Here is a plan in prose with no tool call.');
        return {
          text: '', toolCalls: [{ name: 'write_file', args: { path: 'schema.sql', content: 'CREATE TABLE t(id INTEGER);\n' } }],
          assistantMessage: { role: 'assistant', content: '' },
        };
      },
      tracker,
      {
        fastRoutePreference: true, requiresTools: true, promptChars: 3000, callPurpose: 'task',
        allowTextToolFallback: true, slowFallbackState: state, noSignupEnv,
        buildTask: true, mustWrite: true,
      });
    assert.equal(result.model.provider, 'ovh');
    assert.deepEqual(calls, ['flm', 'blockrun', 'ovh']);
    assert.equal(state.summary().used, 2, 'the rejected text-only call and the write call both count');
    assert.ok(state.isBanned(blockrun), 'text-only slow route is banned for the prompt');
    assert.equal(state.isBanned(ovh), false);
    assert.ok(tracker.routeErrors.some((e) => /blockrun.*no tool call in build task/.test(e)));
    // Ranking the same prompt again keeps the banned route out.
    const ranked = rankFastRoutes([flm, blockrun, ovh], {
      tracker, requiresTools: true, promptChars: 3000, maxOutputTokens: 2048,
      allowTextToolFallback: true, slowFallbackState: state,
    });
    assert.ok(!ranked.plan.some((m) => m.provider === 'blockrun'), 'banned route is not planned again');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('round5 rule2: first deliverable lands before a second read; at 25% budget the next call must be a write', async () => {
  const prompt = 'Build a script scraper.py that reads a local page and prints a summary. Use write_file.';
  const model = { id: 'x', provider: 'kilo', auth: 'none', label: 'x uncensored' };
  const runCase = async ({ budgetMs, replies, toolDelayMs = 0 }) => {
    const root = await temp('tc-round5-walk-');
    await fs.writeFile(path.join(root, 'existing.txt'), 'fixture\n');
    const messages = [{ role: 'system', content: 'sys' }, { role: 'user', content: prompt }];
    const requests = [];
    const metrics = {};
    try {
      const realLog = console.log;
      console.log = () => {};
      try {
        await turn(model, messages, null, root, async () => {
          requests.push(JSON.stringify(messages));
          return replies.length ? replies.shift() : finalReply;
        }, {}, {
          maxSteps: 5, maxTurns: 5, autoContinue: false, verify: { enabled: false },
          buildBudgetMs: budgetMs, metrics,
          toolRunner: async (name, args, ctx) => {
            // Active tool work (not provider think/queue latency) advances the
            // write-order clock in this regression.
            if (toolDelayMs > 0 && name === 'read_file') await new Promise((r) => setTimeout(r, toolDelayMs));
            return runTool(name, args, { ...ctx, approve: async () => true });
          },
        });
      } finally { console.log = realLog; }
      const fileWritten = await fs.readFile(path.join(root, 'scraper.py'), 'utf8').catch(() => '');
      return { root, requests, fileWritten, metrics };
    } catch (err) {
      await fs.rm(root, { recursive: true, force: true });
      throw err;
    }
  };
  const readReply = (pathName) => ({
    text: '', toolCalls: [{ name: 'read_file', args: { path: pathName } }],
    assistantMessage: { role: 'assistant', content: '' },
  });
  const writeReply = () => ({
    text: '', toolCalls: [{ name: 'write_file', args: { path: 'scraper.py', content: 'print("real scraper")\n' } }],
    assistantMessage: { role: 'assistant', content: '' },
  });
  const finalReply = { text: 'Done: wrote scraper.py.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'Done: wrote scraper.py.' } };

  // Before 25%: first read allowed, second read held until scraper.py lands.
  const first = await runCase({
    budgetMs: 60_000,
    replies: [readReply('existing.txt'), readReply('existing.txt'), writeReply(), finalReply],
  });
  try {
    assert.match(first.fileWritten, /real scraper/);
    assert.ok(first.requests.some((r) => r.includes('WALK_READ_ORDER')), 'second read is held with WALK_READ_ORDER');
    assert.match(first.metrics.walkOrder ? JSON.stringify(first.metrics.walkOrder) : '', /"holds":1/);
    assert.ok(first.requests.length >= 3, 'write step ran after the held read');
  } finally {
    await fs.rm(first.root, { recursive: true, force: true });
  }

  // At 25% with no file landed: a text-only reply and a read are both
  // rejected; the next accepted call must be a write.
  const second = await runCase({
    budgetMs: 80,
    toolDelayMs: 30,
    replies: [
      readReply('existing.txt'),
      { text: 'I will start by reading existing.txt.', toolCalls: [], assistantMessage: { role: 'assistant', content: 'I will start.' } },
      readReply('existing.txt'),
      writeReply(),
      finalReply,
    ],
  });
  try {
    assert.match(second.fileWritten, /real scraper/);
    assert.ok(second.requests.some((r) => r.includes('25% of the prompt budget')), 'text-only reply gets the write-order nudge');
    assert.ok(second.requests.some((r) => r.includes('WALK_WRITE_DUE')), 'read call at 25% is held until a write');
  } finally {
    await fs.rm(second.root, { recursive: true, force: true });
  }
});
