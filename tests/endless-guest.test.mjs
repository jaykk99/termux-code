/**
 * Endless Venice guest route (2026-12-25 owner report).
 *
 * Old behavior: one cap notice set cappedUntil to UTC midnight in the Worker
 * and parked venice-guest for the day in termux-code, so a task stopped after
 * about 15 prompts. New behavior: the Worker drops the capped browser/page,
 * rotates to the next listed model on a fresh session, and termux-code walks
 * the guest models without any day park. All tests use fake browsers/fetch;
 * no live Worker and no guest credit is touched.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVeniceGuestCore } from '../workers/venice-guest/src/core.js';
import { MODELS, WORKER_TIMING, nextModelId } from '../workers/venice-guest/src/helpers.js';
import { complete, VENICE_GUEST_DEFAULT_MODEL } from '../lib/agent.mjs';
import { directModels } from '../lib/models.mjs';
import {
  FailureTracker,
  completeWithFailover,
  isQuotaError,
  VENICE_GUEST_PARK_MS,
} from '../lib/failover.mjs';
import {
  guestSwitchLine,
  readVeniceGuestState,
  veniceGuestParkRemainingMs,
} from '../lib/venice-guest.mjs';

const GUEST_MODELS = directModels({}).filter((m) => m.provider === 'venice-guest');
const byId = (id) => GUEST_MODELS.find((m) => m.id === id);
const jsonRes = (body, { ok = true, status = 200 } = {}) => ({
  ok, status, statusText: '',
  headers: { get: () => null },
  json: async () => body,
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
});

/* ---------------- fake browser / page for the real Worker core ---------------- */

function makeFakeBrowserFactory({ cap = 8, replyFor = null } = {}) {
  const factory = { launches: 0, totalPrompts: 0, sessions: [], replyFor };
  const textareaProto = {};
  Object.defineProperty(textareaProto, 'value', {
    configurable: true,
    get() { return this._value ?? ''; },
    set(value) { this._value = value; },
  });
  const inputProto = {};
  Object.defineProperty(inputProto, 'value', {
    configurable: true,
    get() { return this._value ?? ''; },
    set(value) { this._value = value; },
  });
  const fakeWindow = {
    HTMLTextAreaElement: { prototype: textareaProto },
    HTMLInputElement: { prototype: inputProto },
  };

  function makePage(session, browser) {
    const page = {
      closed: false,
      isClassic: false,
      dialogOpen: false,
      searchOpen: false,
      selectedModel: null,
      prompt: '',
      reply: '',
      bodyText: '',
      session,
    };
    const textarea = Object.assign(Object.create(textareaProto), {
      tagName: 'TEXTAREA',
      children: [],
      dispatchEvent() {},
      focus() {},
      click() {},
      closest() { return null; },
    });
    const autoLeaf = {
      children: [],
      textContent: 'Auto',
      closest(sel) { return sel === 'button' ? autoButton : null; },
    };
    const autoButton = {
      tagName: 'BUTTON', children: [], textContent: 'Auto', innerText: 'Auto',
      closest() { return null; },
      click() { page.dialogOpen = true; page.searchOpen = false; },
    };
    const searchButton = {
      tagName: 'BUTTON', children: [], textContent: 'Search models', innerText: 'Search models',
      closest() { return null; },
      click() { page.searchOpen = true; },
    };
    const searchInput = Object.assign(Object.create(inputProto), {
      tagName: 'INPUT', children: [], placeholder: 'Search models',
      dispatchEvent() {}, closest() { return null; },
    });
    const dialog = { children: [], closest() { return null; } };
    const dialogRows = MODELS.map((model) => {
      const row = {
        tagName: 'DIV', role: 'radio', children: [], textContent: model.label,
        closest(sel) {
          if (/role=radio|button/.test(sel)) return row;
          if (/dialog/.test(sel)) return dialog;
          return null;
        },
        click() { page.selectedModel = model; page.dialogOpen = false; },
      };
      const paragraph = {
        children: [], textContent: model.label, title: model.label,
        getAttribute(name) { return name === 'title' ? model.label : null; },
        closest(sel) {
          if (sel.includes('role=radio') || sel.includes('button')) return row;
          if (sel.includes('dialog')) return dialog;
          return null;
        },
      };
      return { row, paragraph };
    });
    const selectedButton = () => page.selectedModel ? {
      tagName: 'BUTTON', children: [], textContent: page.selectedModel.label,
      innerText: page.selectedModel.label, closest() { return null; },
    } : null;

    const allElements = () => [
      textarea, autoLeaf, autoButton, searchButton, searchInput,
      ...(page.dialogOpen ? dialogRows.flatMap((r) => [r.paragraph, r.row]) : []),
      ...(selectedButton() ? [selectedButton()] : []),
    ];
    const makeDocument = () => ({
      body: { get innerText() { return page.bodyText; } },
      querySelector(sel) {
        if (sel === 'textarea') return textarea;
        if (sel === 'input') return searchInput;
        return null;
      },
      querySelectorAll(sel) {
        if (sel === 'textarea') return [textarea];
        if (sel === 'input') return [searchInput];
        if (sel === 'button') {
          const list = [autoButton, searchButton];
          const selBtn = selectedButton();
          if (selBtn) list.push(selBtn);
          return list;
        }
        if (sel.includes('dialog') && sel.includes('p')) {
          return page.dialogOpen ? dialogRows.map((r) => r.paragraph) : [];
        }
        return allElements();
      },
    });

    function refreshBody() {
      if (!page.reply && session.used >= session.cap) {
        page.bodyText = 'Daily limit reached. Come back tomorrow.';
        return;
      }
      if (!page.reply) {
        page.bodyText = page.isClassic
          ? `${page.selectedModel?.label || ''}\nAuto\n`
          : 'Auto\n';
        return;
      }
      page.bodyText = page.isClassic
        ? `${page.prompt}\n\n${page.selectedModel?.label || ''}\n\n0.10s\n\nThought Process\n\n${page.reply}\n\nGet Pro Access`
        : `${page.prompt}\n\n${page.reply}`;
    }

    function send() {
      const prompt = textarea.value || '';
      if (session.used >= session.cap) {
        page.bodyText = 'Daily limit reached. Come back tomorrow.';
        return;
      }
      session.used += 1;
      factory.totalPrompts += 1;
      page.prompt = prompt;
      const reply = factory.replyFor
        ? factory.replyFor({ prompt, page, session, index: factory.totalPrompts, model: page.selectedModel })
        : `PONG ${session.used}`;
      page.reply = String(reply ?? '');
      refreshBody();
    }

    Object.assign(page, {
      async setViewport() {},
      async setUserAgent() {},
      async goto(url) {
        page.isClassic = Boolean(url && url.includes('/classic'));
        page.dialogOpen = false;
        page.searchOpen = false;
        page.selectedModel = null;
        page.prompt = '';
        page.reply = '';
        refreshBody();
      },
      async evaluate(fn, arg) {
        globalThis.document = makeDocument();
        globalThis.window = fakeWindow;
        return fn(arg);
      },
      async waitForFunction(fn, _opts, arg) {
        try {
          globalThis.document = makeDocument();
          globalThis.window = fakeWindow;
          return Boolean(fn(arg));
        } catch {
          return false;
        }
      },
      async $(sel) {
        if (sel === 'textarea') return textarea;
        return null;
      },
      keyboard: {
        async press(key) {
          if (key === 'Enter') send();
        },
      },
      isClosed() { return page.closed; },
      async close() { page.closed = true; },
    });
    return page;
  }

  factory.launchBrowser = async () => {
    factory.launches += 1;
    const session = { id: factory.launches, used: 0, cap };
    factory.sessions.push(session);
    let closed = false;
    let page = null;
    return {
      async newPage() {
        page = makePage(session, this);
        return page;
      },
      async close() {
        closed = true;
        if (page) page.closed = true;
      },
      isConnected() { return !closed; },
    };
  };
  return factory;
}

function fastTiming(overrides = {}) {
  return {
    ...WORKER_TIMING,
    bootWaitMs: 100,
    replyWaitMs: 1000,
    pollMs: 1,
    stablePolls: 2,
    replyRetries: 0,
    retryDelayMs: 1,
    sessionIdleMs: 600000,
    ...overrides,
  };
}

async function postJson(core, body, env = {}) {
  const res = await core.fetch(new Request('https://venice-guest.test/', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }), env);
  return { status: res.status, data: await res.json() };
}

describe('venice-guest Worker core — cap resets the browser session, no midnight stop', () => {
  it('serves 25 prompts in a row with fresh browsers/model switches and never a day cap', async () => {
    const factory = makeFakeBrowserFactory({ cap: 8 });
    const core = createVeniceGuestCore({
      launchBrowser: factory.launchBrowser,
      timing: fastTiming(),
      sleep: async () => {},
    });
    const switches = [];
    const modelsUsed = new Set();
    for (let i = 1; i <= 25; i += 1) {
      const { status, data } = await postJson(core, { prompt: `prompt ${i}` });
      assert.equal(status, 200);
      assert.equal(data.ok, true, `prompt ${i} stopped: ${JSON.stringify(data)}`);
      assert.match(data.text, /^PONG \d+$/);
      if (data.model) modelsUsed.add(data.model);
      if (Array.isArray(data.switches)) switches.push(...data.switches);
    }
    assert.equal(factory.totalPrompts, 25, 'all 25 prompts reached a browser page');
    assert.ok(factory.launches >= 4, `expected fresh browser sessions, got ${factory.launches}`);
    assert.ok(switches.length >= 3, `expected guest model switches, got ${JSON.stringify(switches)}`);
    assert.ok(switches.every((s) => s.reason === 'capped' && s.from !== s.to));
    assert.deepEqual([...modelsUsed].sort(), MODELS.map((m) => m.id).sort(), 'load spreads over all listed guest models');
    const health = core.health();
    assert.equal(health.capped, false);
    assert.equal(health.cappedUntil, null);
    assert.equal(health.capStrategy, 'fresh-browser-session');
    assert.ok(health.sessionResets >= 3);
  });

  it('does not park the endpoint after all cap switches are exhausted, and the next request starts fresh again', async () => {
    const factory = makeFakeBrowserFactory({ cap: 0 });
    const core = createVeniceGuestCore({
      launchBrowser: factory.launchBrowser,
      timing: fastTiming({ capSwitches: 1 }),
      sleep: async () => {},
    });
    const first = await postJson(core, { prompt: 'first' });
    assert.equal(first.data.ok, false);
    assert.equal(first.data.capped, true);
    assert.equal(first.data.switches.length, 1);
    assert.equal(first.data.switches[0].from, MODELS[0].id);
    assert.equal(first.data.switches[0].to, MODELS[1].id);
    assert.equal(core.health().capped, false);
    assert.equal(core.health().cappedUntil, null);
    const launchesBefore = factory.launches;
    const second = await postJson(core, { prompt: 'second' });
    assert.equal(second.data.capped, true);
    assert.ok(factory.launches > launchesBefore, 'next request tries a fresh browser session again');
    assert.equal(core.health().cappedUntil, null);
  });

  it('fresh:true drops the warm page for a new browser session', async () => {
    const factory = makeFakeBrowserFactory({ cap: 8 });
    const core = createVeniceGuestCore({
      launchBrowser: factory.launchBrowser,
      timing: fastTiming(),
      sleep: async () => {},
    });
    await postJson(core, { prompt: 'warm' });
    assert.equal(factory.launches, 1);
    await postJson(core, { prompt: 'fresh', fresh: true });
    assert.equal(factory.launches, 2);
    assert.equal(factory.sessions[1].used, 1);
  });

  it('nextModelId cycles the three listed guest models', () => {
    assert.equal(nextModelId('deepseek-v4-1-flash-uncensored'), 'olafangensan-glm-4.7-flash-heretic');
    assert.equal(nextModelId('olafangensan-glm-4.7-flash-heretic'), 'venice-uncensored-1-2');
    assert.equal(nextModelId('venice-uncensored-1-2'), 'deepseek-v4-1-flash-uncensored');
  });
});

describe('termux-code failover — capped guest keeps walking guest models, no day park', () => {
  it('walks DeepSeek -> GLM -> Venice Uncensored on capped errors and shows switch events', async () => {
    const tracker = new FailureTracker();
    const events = [];
    const tried = [];
    const out = await completeWithFailover(GUEST_MODELS, [], async (m) => {
      tried.push(m.id);
      if (m.id !== 'venice-uncensored-1-2') {
        const err = new Error('Venice guest: capped — Daily limit reached');
        err.capped = true;
        throw err;
      }
      return { text: 'answer from venice', toolCalls: [], assistantMessage: { role: 'assistant', content: 'answer from venice' } };
    }, tracker, {
      pinFirst: { id: 'deepseek-v4-1-flash-uncensored', provider: 'venice-guest' },
      pinStrict: true,
      onEvent: (e) => events.push(e),
    });
    assert.equal(out.model.id, 'venice-uncensored-1-2');
    assert.deepEqual(tried, [
      'deepseek-v4-1-flash-uncensored',
      'olafangensan-glm-4.7-flash-heretic',
      'venice-uncensored-1-2',
    ]);
    assert.equal(tracker.quotaRemainingMs('venice-guest'), 0, 'no day-long provider park');
    assert.ok(tracker.quotaRemainingMs('venice-guest') < VENICE_GUEST_PARK_MS);
    const switches = events.filter((e) => e.type === 'provider-status' && e.status === 'guest-switch');
    assert.ok(switches.length >= 2, JSON.stringify(switches));
    assert.equal(switches[0].toModelId, 'olafangensan-glm-4.7-flash-heretic');
    assert.ok(switches.some((e) => e.toModelId === 'venice-uncensored-1-2'));
    assert.match(guestSwitchLine({ toLabel: switches[0].toLabel }), /venice guest capped; switching to .* fresh browser session/i);
  });

  it('a single capped guest model gets a fresh-session retry round and then succeeds', async () => {
    const single = GUEST_MODELS.filter((m) => m.id === 'deepseek-v4-1-flash-uncensored');
    const tracker = new FailureTracker();
    const events = [];
    let calls = 0;
    const out = await completeWithFailover(single, [], async (m) => {
      calls += 1;
      if (calls === 1) {
        const err = new Error('Venice guest: capped — Daily limit reached');
        err.capped = true;
        throw err;
      }
      return { text: 'second try ok', toolCalls: [], assistantMessage: { role: 'assistant', content: 'second try ok' } };
    }, tracker, {
      pinFirst: { id: 'deepseek-v4-1-flash-uncensored', provider: 'venice-guest' },
      pinStrict: true,
      onEvent: (e) => events.push(e),
    });
    assert.equal(out.reply.text, 'second try ok');
    assert.equal(calls, 2, 'capped route got a fresh-session retry instead of stopping');
    assert.equal(tracker.quotaRemainingMs('venice-guest'), 0);
    assert.ok(events.some((e) => e.type === 'provider-status' && e.status === 'guest-switch' && e.reason === 'capped'));
  });

  it('capped errors are quota-classified but never parked for the day', async () => {
    const tracker = new FailureTracker();
    const capped = new Error('Venice guest: capped');
    capped.capped = true;
    assert.equal(isQuotaError(capped), true);
    await assert.rejects(completeWithFailover(GUEST_MODELS, [], async () => { throw capped; }, tracker, {
      pinFirst: { id: 'deepseek-v4-1-flash-uncensored', provider: 'venice-guest' },
      pinStrict: true,
    }));
    assert.ok(tracker.quotaRemainingMs('venice-guest') < VENICE_GUEST_PARK_MS);
    assert.equal(tracker.isQuotaBlocked('venice-guest'), false);
  });
});

describe('agent — capped guest reply asks for a fresh session, no persisted midnight park', () => {
  async function tempEnv(t) {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tc-endless-guest-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    return {
      VENICE_GUEST_ENDPOINT: 'https://venice-guest.example.workers.dev',
      VENICE_GUEST_STATE_FILE: path.join(dir, 'venice-guest.json'),
    };
  }

  it('records an expired cap state, sends fresh:true next, and returns Worker switches', async (t) => {
    const env = await tempEnv(t);
    const realFetch = globalThis.fetch;
    const calls = [];
    let posts = 0;
    globalThis.fetch = async (url, options) => {
      calls.push({ url, options });
      if (options.method === 'GET') {
        return jsonRes({ ok: true, models: GUEST_MODELS.map((m) => m.id), default: VENICE_GUEST_DEFAULT_MODEL });
      }
      posts += 1;
      if (posts === 1) {
        return jsonRes({ ok: false, capped: true, error: 'Daily limit reached: cap on this browser session' });
      }
      return jsonRes({
        ok: true, text: 'recovered', model: 'olafangensan-glm-4.7-flash-heretic',
        switches: [{ from: 'deepseek-v4-1-flash-uncensored', to: 'olafangensan-glm-4.7-flash-heretic', reason: 'capped' }],
      });
    };
    try {
      const model = byId('deepseek-v4-1-flash-uncensored') || GUEST_MODELS[0];
      const err = await complete(model, [{ role: 'user', content: 'hi' }], env).catch((e) => e);
      assert.equal(err.capped, true);
      const saved = readVeniceGuestState({ env });
      assert.equal(saved.state, 'capped');
      assert.equal(veniceGuestParkRemainingMs(saved), 0, 'new cap state does not park until midnight');
      const reply = await complete(model, [{ role: 'user', content: 'hi' }], env);
      assert.equal(reply.text, 'recovered');
      const bodies = calls.filter((c) => c.options.method === 'POST').map((c) => JSON.parse(c.options.body));
      assert.equal(bodies.length, 2, 'second call is not blocked by the capped state');
      assert.equal(bodies[1].fresh, true, 'next POST asks the Worker for a fresh browser session');
      assert.deepEqual(reply.guestSwitches, [{
        from: 'deepseek-v4-1-flash-uncensored', to: 'olafangensan-glm-4.7-flash-heretic', reason: 'capped',
      }]);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it('ignores a legacy capped state file that runs to UTC midnight', async (t) => {
    // (pinned-mode regression tests are below)
    const env = await tempEnv(t);
    await writeFile(env.VENICE_GUEST_STATE_FILE, JSON.stringify({
      state: 'capped',
      reason: 'legacy daily park',
      cappedUntil: Date.now() + 10 * 60 * 60 * 1000,
      updatedAt: Date.now(),
    }));
    const realFetch = globalThis.fetch;
    let posts = 0;
    globalThis.fetch = async (_url, options) => {
      if (options.method === 'GET') {
        return jsonRes({ ok: true, models: GUEST_MODELS.map((m) => m.id), default: VENICE_GUEST_DEFAULT_MODEL });
      }
      posts += 1;
      return jsonRes({ ok: true, text: 'legacy state did not block', model: VENICE_GUEST_DEFAULT_MODEL });
    };
    try {
      const reply = await complete(GUEST_MODELS[0], [{ role: 'user', content: 'hi' }], env);
      assert.equal(reply.text, 'legacy state did not block');
      assert.equal(posts, 1, 'old midnight park does not suppress the request');
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe('pinned deepseek-v4-1-flash-uncensored mode (2026-12-25)', () => {
  it('Worker pinned request stays DeepSeek on a fresh browser retry and records retry count', async () => {
    const factory = makeFakeBrowserFactory({ cap: 2 });
    const core = createVeniceGuestCore({
      launchBrowser: factory.launchBrowser,
      timing: fastTiming({ pinnedCapRetries: 2 }),
      sleep: async () => {},
    });
    const first = await postJson(core, { prompt: 'p1', pinned: true });
    assert.equal(first.data.ok, true);
    assert.equal(first.data.model, 'deepseek-v4-1-flash-uncensored');
    const second = await postJson(core, { prompt: 'p2', pinned: true });
    assert.equal(second.data.ok, true);
    const before = factory.launches;
    const third = await postJson(core, { prompt: 'p3', pinned: true });
    assert.equal(third.data.ok, true, JSON.stringify(third.data));
    assert.equal(third.data.model, 'deepseek-v4-1-flash-uncensored');
    assert.equal(third.data.pinned, true);
    assert.equal(factory.launches, before + 1, 'cap closed the browser and opened a fresh session');
    assert.deepEqual(third.data.switches, [{
      from: 'deepseek-v4-1-flash-uncensored',
      to: 'deepseek-v4-1-flash-uncensored',
      reason: 'capped', retry: 1, total: 2, pinned: true,
    }]);
    const health = core.health();
    assert.equal(health.capStrategy, 'fresh-browser-session');
    assert.equal(health.pinnedCapRetries, 2);
  });

  it('Worker pinned request tries DeepSeek on 3 fresh sessions, then reports capped; default still rotates models', async () => {
    const zero = makeFakeBrowserFactory({ cap: 0 });
    const pinnedCore = createVeniceGuestCore({
      launchBrowser: zero.launchBrowser,
      timing: fastTiming({ pinnedCapRetries: 2 }),
      sleep: async () => {},
    });
    const pinned = await postJson(pinnedCore, { prompt: 'deepseek only', model: 'deepseek-v4-1-flash-uncensored', pinned: true });
    assert.equal(pinned.data.ok, false);
    assert.equal(pinned.data.capped, true);
    assert.equal(pinned.data.pinned, true);
    assert.equal(zero.launches, 3, 'initial session + 2 fresh retries');
    assert.equal(pinned.data.switches.length, 2);
    assert.ok(pinned.data.switches.every((s) =>
      s.from === 'deepseek-v4-1-flash-uncensored' &&
      s.to === 'deepseek-v4-1-flash-uncensored' &&
      s.pinned === true && s.total === 2));
    assert.deepEqual(pinned.data.switches.map((s) => s.retry), [1, 2]);
    assert.match(pinned.data.error, /pinned to DeepSeek V4\.1 Flash Uncensored: tried 3 fresh browser sessions and all were capped/i);

    const rotation = makeFakeBrowserFactory({ cap: 0 });
    const defaultCore = createVeniceGuestCore({
      launchBrowser: rotation.launchBrowser,
      timing: fastTiming({ capSwitches: 2 }),
      sleep: async () => {},
    });
    const rotated = await postJson(defaultCore, { prompt: 'default rotation' });
    assert.equal(rotated.data.ok, false);
    assert.equal(rotated.data.capped, true);
    assert.equal(rotated.data.pinned, undefined, 'default request is not pinned');
    assert.equal(rotation.launches, 3);
    assert.deepEqual(rotated.data.switches.map((s) => [s.from, s.to]), [
      ['deepseek-v4-1-flash-uncensored', 'olafangensan-glm-4.7-flash-heretic'],
      ['olafangensan-glm-4.7-flash-heretic', 'venice-uncensored-1-2'],
    ], 'default stays the 3-model rotation');
  });

  it('agent sends pinned:true for a picked guest model and keeps Worker retry fields', async (t) => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tc-pinned-guest-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const env = {
      VENICE_GUEST_ENDPOINT: 'https://venice-guest.example.workers.dev',
      VENICE_GUEST_STATE_FILE: path.join(dir, 'venice-guest.json'),
    };
    const realFetch = globalThis.fetch;
    const bodies = [];
    let mode = 'ok';
    globalThis.fetch = async (_url, options) => {
      const body = JSON.parse(options.body);
      bodies.push(body);
      if (mode === 'ok') {
        return jsonRes({
          ok: true, text: 'deepseek pinned reply', model: 'deepseek-v4-1-flash-uncensored', pinned: true,
          switches: [{ from: 'deepseek-v4-1-flash-uncensored', to: 'deepseek-v4-1-flash-uncensored', reason: 'capped', retry: 1, total: 2, pinned: true }],
        });
      }
      return jsonRes({
        ok: false, capped: true, pinned: true,
        error: 'Cap reached on this browser session; pinned to DeepSeek V4.1 Flash Uncensored: tried 3 fresh browser sessions and all were capped.',
        switches: [
          { from: 'deepseek-v4-1-flash-uncensored', to: 'deepseek-v4-1-flash-uncensored', reason: 'capped', retry: 1, total: 2, pinned: true },
          { from: 'deepseek-v4-1-flash-uncensored', to: 'deepseek-v4-1-flash-uncensored', reason: 'capped', retry: 2, total: 2, pinned: true },
        ],
      });
    };
    try {
      const model = byId('deepseek-v4-1-flash-uncensored') || GUEST_MODELS[0];
      const reply = await complete(model, [{ role: 'user', content: 'hi' }], env, [], { pinned: true });
      assert.equal(bodies[0].model, 'deepseek-v4-1-flash-uncensored');
      assert.equal(bodies[0].pinned, true, 'CLI/agent keeps asking for the picked model only');
      assert.deepEqual(reply.guestSwitches, [{
        from: 'deepseek-v4-1-flash-uncensored', to: 'deepseek-v4-1-flash-uncensored',
        reason: 'capped', retry: 1, total: 2, pinned: true,
      }]);
      mode = 'capped';
      const err = await complete(model, [{ role: 'user', content: 'hi' }], env, [], { pinned: true }).catch((e) => e);
      assert.equal(err.capped, true);
      assert.equal(err.pinnedGuest, true);
      assert.equal(bodies[1].pinned, true);
      assert.deepEqual(err.guestSwitches.map((s) => s.retry), [1, 2]);
      // An unpinned request keeps the default rotation body shape (no pinned flag).
      mode = 'ok';
      await complete(model, [{ role: 'user', content: 'hi' }], env);
      assert.equal(bodies[2].pinned, undefined);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it('failover keeps asking DeepSeek on a pinned cap, emits one plain retry line per fresh retry, and never switches to GLM/Venice', async () => {
    const tracker = new FailureTracker();
    const events = [];
    const tried = [];
    const err = new Error('Venice guest: Cap reached on this browser session; pinned to DeepSeek V4.1 Flash Uncensored: tried 3 fresh browser sessions and all were capped.');
    err.capped = true;
    err.pinnedGuest = true;
    err.guestSwitches = [
      { from: 'deepseek-v4-1-flash-uncensored', to: 'deepseek-v4-1-flash-uncensored', reason: 'capped', retry: 1, total: 2, pinned: true },
      { from: 'deepseek-v4-1-flash-uncensored', to: 'deepseek-v4-1-flash-uncensored', reason: 'capped', retry: 2, total: 2, pinned: true },
    ];
    const fail = await completeWithFailover(GUEST_MODELS, [], async (m) => {
      tried.push(m.id);
      throw err;
    }, tracker, {
      pinFirst: { id: 'deepseek-v4-1-flash-uncensored', provider: 'venice-guest' },
      pinStrict: true,
      onEvent: (e) => events.push(e),
    }).catch((e) => e);
    assert.equal(fail.capped, true);
    assert.equal(fail.pinnedGuest, true);
    assert.deepEqual(tried, ['deepseek-v4-1-flash-uncensored'], 'only DeepSeek was asked; no sibling model was tried');
    const switches = events.filter((e) => e.type === 'provider-status' && e.status === 'guest-switch');
    assert.equal(switches.length, 2, 'one event per fresh retry');
    assert.ok(switches.every((s) => s.toModelId === 'deepseek-v4-1-flash-uncensored' && s.pinned === true));
    assert.deepEqual(switches.map((s) => s.retry), [1, 2]);
    assert.deepEqual(switches.map((s) => s.total), [2, 2]);
    const lines = switches.map((s) => guestSwitchLine({ fromLabel: s.fromLabel, toLabel: s.toLabel, retry: s.retry, total: s.total, pinned: s.pinned }));
    assert.deepEqual(lines, [
      'venice guest capped; retrying DeepSeek V4.1 Flash Uncensored (Venice guest) on a fresh browser session (retry 1 of 2)',
      'venice guest capped; retrying DeepSeek V4.1 Flash Uncensored (Venice guest) on a fresh browser session (retry 2 of 2)',
    ]);
    assert.ok(switches.every((s) => !/glm|venice uncensored 1\.2/i.test(String(s.toModelId))));
    assert.equal(tracker.modelParked?.('venice-guest', 'deepseek-v4-1-flash-uncensored'), false);
    assert.equal(tracker.modelFailedRecently?.('venice-guest', 'deepseek-v4-1-flash-uncensored'), false);
    // Next request still asks DeepSeek, not a sibling.
    let nextTried = 0;
    const next = await completeWithFailover(GUEST_MODELS, [], async (m) => {
      nextTried += 1;
      return { text: 'deepseek again', toolCalls: [], assistantMessage: { role: 'assistant', content: 'deepseek again' } };
    }, tracker, {
      pinFirst: { id: 'deepseek-v4-1-flash-uncensored', provider: 'venice-guest' },
      pinStrict: true,
    });
    assert.equal(nextTried, 1);
    assert.equal(next.model.id, 'deepseek-v4-1-flash-uncensored');
  });

  it('CLI picked DeepSeek sends pinned:true and prints one short plain line per fresh retry', async (t) => {
    const server = http.createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        if (req.method === 'GET') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: true, models: GUEST_MODELS.map((m) => m.id), default: VENICE_GUEST_DEFAULT_MODEL }));
          return;
        }
        posted.push(JSON.parse(raw || '{}'));
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({
          ok: true, text: '4', model: 'deepseek-v4-1-flash-uncensored', pinned: true,
          switches: [{ from: 'deepseek-v4-1-flash-uncensored', to: 'deepseek-v4-1-flash-uncensored', reason: 'capped', retry: 1, total: 2, pinned: true }],
        }));
      });
    });
    const posted = [];
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${server.address().port}`;
    const home = await mkdtemp(path.join(os.tmpdir(), 'tc-pinned-cli-'));
    const project = path.join(home, 'project');
    await mkdir(path.join(home, '.termux-code'), { recursive: true });
    await mkdir(project, { recursive: true });
    await writeFile(path.join(home, '.termux-code', 'config.json'), '{}');
    t.after(async () => {
      await new Promise((resolve) => server.close(resolve));
      await rm(home, { recursive: true, force: true });
    });
    const bin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'termux-code.mjs');
    const child = spawn(process.execPath, [
      bin, '--scripted', '--model', 'deepseek-v4-1-flash-uncensored',
      '--provider-wait', '10', '--outage-wait', '0', '-p', 'What is two plus two?',
    ], {
      cwd: project,
      env: {
        ...process.env, HOME: home, TERMUX_CODE_NO_UPDATE: '1',
        VENICE_GUEST_ENDPOINT: url, VENICE_GUEST_STATE_FILE: 'off',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    const code = await new Promise((resolve) => child.on('close', resolve));
    assert.equal(code, 0, out.slice(-1200));
    assert.ok(posted.length >= 1, `no POST reached the Worker stub: ${out.slice(-800)}`);
    assert.ok(posted.every((b) => b.pinned === true && b.model === 'deepseek-v4-1-flash-uncensored'), JSON.stringify(posted));
    assert.match(out, /venice guest capped; retrying DeepSeek V4\.1 Flash Uncensored \(Venice guest\) on a fresh browser session \(retry 1 of 2\)/);
  });
});
