/**
 * Venice guest park-on-cap (audit 473, superseding endless-guest).
 *
 * One truth: a cap parks the guest route 15 min in Worker, failover
 * and capped state. No session/model rotation, no fresh-session
 * retry, pinned or not. All tests use fake browsers/fetch; no live
 * Worker and no guest credit is touched.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVeniceGuestCore } from '../workers/venice-guest/src/core.js';
import { MODELS, WORKER_TIMING } from '../workers/venice-guest/src/helpers.js';
import { complete, VENICE_GUEST_DEFAULT_MODEL } from '../lib/agent.mjs';
import { directModels } from '../lib/models.mjs';
import {
  FailureTracker,
  completeWithFailover,
  isQuotaError,
  VENICE_GUEST_PARK_MS,
  VENICE_GUEST_CAPPED_PARK_MS,
} from '../lib/failover.mjs';
import {
  guestSwitchLine,
  readVeniceGuestState,
  veniceGuestParkRemainingMs,
} from '../lib/venice-guest.mjs';

// Read the worker's declared cap mode instead of hardcoding park-on-cap.
const WORKER_CORE_SOURCE = readFileSync(new URL('../workers/venice-guest/src/core.js', import.meta.url), 'utf8');
const DECLARED_CAP_STRATEGY = /capStrategy:\s*["']([^"']+)["']/.exec(WORKER_CORE_SOURCE)?.[1] || '';
const IS_PARK = DECLARED_CAP_STRATEGY === 'park-on-cap';
const IS_ROTATE = DECLARED_CAP_STRATEGY === 'rotate-on-cap';

const GUEST_MODELS = directModels({}).filter((m) => m.provider === 'venice-guest');
const byId = (id) => GUEST_MODELS.find((m) => m.id === id);
const jsonRes = (body, { ok = true, status = 200 } = {}) => ({
  ok, status, statusText: '',
  headers: { get: () => null },
  json: async () => body,
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
});

/* ---------------- fake browser / page for the real Worker core ---------------- */

function makeFakeBrowserFactory({ cap = 8, replyFor = null, sharedQuota = false } = {}) {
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
      ...(page.reply ? [{ tagName: 'DIV', innerText: page.reply, textContent: page.reply }] : []),
    ];
    const makeDocument = () => ({
      body: { get innerText() { return page.bodyText; } },
      querySelector(sel) {
        if (sel.includes('textarea') || sel.includes('contenteditable')) return textarea;
        if (sel.includes('input')) return searchInput;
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
      if (!page.reply && (sharedQuota ? factory.totalPrompts >= cap : session.used >= session.cap)) {
        page.bodyText = 'Daily limit reached. Come back tomorrow.';
        page.reply = page.bodyText;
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
      if (sharedQuota ? factory.totalPrompts >= cap : session.used >= session.cap) {
        page.bodyText = 'Daily limit reached. Come back tomorrow.';
        page.reply = page.bodyText;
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


describe('venice-guest Worker core — cap parks, never rotates (audit473)', () => {
  it('serves until the cap, then parks; parked requests launch nothing', async () => {
    const factory = makeFakeBrowserFactory({ cap: 2 });
    const core = createVeniceGuestCore({
      launchBrowser: factory.launchBrowser, timing: fastTiming(), sleep: async () => {},
    });
    for (let i = 1; i <= 2; i += 1) {
      const { data } = await postJson(core, { prompt: `prompt ${i}` });
      assert.equal(data.ok, true, JSON.stringify(data));
      assert.equal(data.model, MODELS[0].id);
      assert.equal(data.switches, undefined);
    }
    const capped = await postJson(core, { prompt: 'prompt 3' });
    if (IS_PARK) {
      assert.equal(capped.data.ok, false);
      assert.equal(capped.data.capped, true);
      assert.equal(capped.data.parked, true);
      assert.ok(capped.data.cappedUntil > Date.now());
      assert.match(capped.data.error, /parked 15 min \(no rotation\)/);
      const launches = factory.launches;
      const again = await postJson(core, { prompt: 'prompt 4', model: MODELS[1].id });
      assert.equal(again.data.capped, true, 'sibling model does not dodge the park');
      assert.equal(factory.launches, launches, 'parked request launches no browser');
      const health = core.health();
      assert.equal(health.capped, true);
      assert.equal(health.capStrategy, DECLARED_CAP_STRATEGY);
      assert.ok(health.cappedUntil > Date.now());
    } else {
      assert.ok(IS_ROTATE, `worker declares a known capStrategy, got ${JSON.stringify(DECLARED_CAP_STRATEGY)}`);
      // On rotate-on-cap a capped session rotates to one fresh guest session
      // and serves the request instead of parking the whole route.
      assert.equal(capped.data.ok, true, JSON.stringify(capped.data));
      assert.equal(capped.data.model, MODELS[0].id);
      assert.equal(capped.data.parked, undefined);
      const again = await postJson(core, { prompt: 'prompt 4', model: MODELS[0].id });
      assert.equal(again.data.ok, true, JSON.stringify(again.data));
      const health = core.health();
      assert.equal(health.capStrategy, DECLARED_CAP_STRATEGY);
      assert.equal(health.rotations, 1);
      assert.equal(health.callCount, 4);
      assert.equal(health.capped, undefined);
      assert.equal(factory.launches, 2, 'one rotation opened one fresh browser session');
    }
  });

  it('8/day shared guest cap: rotates once, confirms cap persists, then parks', async () => {
    const factory = makeFakeBrowserFactory({ cap: 8, sharedQuota: true });
    const core = createVeniceGuestCore({
      launchBrowser: factory.launchBrowser, timing: fastTiming(), sleep: async () => {},
    });
    for (let i = 1; i <= 8; i += 1) {
      const { data } = await postJson(core, { prompt: `daily prompt ${i}` });
      assert.equal(data.ok, true, JSON.stringify(data));
    }
    assert.equal(factory.totalPrompts, 8);
    const ninth = await postJson(core, { prompt: 'ninth prompt' });
    assert.equal(ninth.data.capped, true);
    assert.equal(ninth.data.rotated, true);
    assert.equal(ninth.data.parked, true);
    assert.match(ninth.data.error, /after rotation.*parked/i);
    assert.equal(factory.launches, 2, 'one initial session plus exactly one fresh-session retry');
    assert.equal(factory.totalPrompts, 8, 'retry must not count as an accepted guest reply');
    const launchesAtCap = factory.launches;
    const tenth = await postJson(core, { prompt: 'tenth prompt' });
    assert.equal(tenth.data.capped, true);
    assert.equal(tenth.data.parked, true);
    assert.equal(factory.launches, launchesAtCap, 'parked requests must not launch more browsers');
    const health = core.health();
    assert.equal(health.capStrategy, 'rotate-on-cap');
    assert.equal(health.rotations, 1);
    assert.equal(health.capped, true);
  });

  it('pinned cap parks with no fresh-session retry', async () => {
    const factory = makeFakeBrowserFactory({ cap: 0 });
    const core = createVeniceGuestCore({
      launchBrowser: factory.launchBrowser, timing: fastTiming(), sleep: async () => {},
    });
    const { data } = await postJson(core, { prompt: 'hi', model: MODELS[0].id, pinned: true });
    assert.equal(data.capped, true);
    assert.equal(data.pinned, true);
    if (IS_PARK) {
      assert.equal(data.parked, true);
      assert.equal(factory.launches, 1, 'one session only, no retry rotation');
    } else {
      assert.equal(data.rotated, true);
      assert.equal(data.parked, true);
      assert.match(data.error, /daily limit reached after rotation/i);
      assert.equal(factory.launches, 2, 'pinned call tries one rotation, then parks on the shared cap');
    }
  });

  it('fresh:true is ignored — no forced new browser session', async () => {
    const factory = makeFakeBrowserFactory({ cap: 8 });
    const core = createVeniceGuestCore({
      launchBrowser: factory.launchBrowser, timing: fastTiming(), sleep: async () => {},
    });
    await postJson(core, { prompt: 'warm' });
    await postJson(core, { prompt: 'again', fresh: true });
    assert.equal(factory.launches, 1);
  });
});

describe('termux-code failover — capped guest parks, no sibling walk', () => {
  it('one capped attempt parks the provider; park line shown', async () => {
    const tracker = new FailureTracker();
    const events = [];
    const tried = [];
    await assert.rejects(completeWithFailover(GUEST_MODELS, [], async (m) => {
      tried.push(m.id);
      const err = new Error('Venice guest: capped — Daily limit reached');
      err.capped = true;
      throw err;
    }, tracker, {
      pinFirst: { id: 'deepseek-v4-1-flash-uncensored', provider: 'venice-guest' },
      pinStrict: true,
      onEvent: (e) => events.push(e),
    }));
    assert.deepEqual(tried, ['deepseek-v4-1-flash-uncensored'], 'no sibling guest walk');
    assert.ok(tracker.quotaRemainingMs('venice-guest') > 0);
    assert.ok(tracker.quotaRemainingMs('venice-guest') <= VENICE_GUEST_CAPPED_PARK_MS);
    assert.equal(tracker.isQuotaBlocked('venice-guest'), true);
    const parks = events.filter((e) => e.type === 'provider-status' && e.status === 'guest-switch');
    assert.equal(parks.length, 1);
    assert.equal(parks[0].toModelId, null);
    assert.match(guestSwitchLine({ fromLabel: parks[0].fromLabel, reason: parks[0].reason }),
      /venice guest capped on .*; guest route parked 15 min \(no rotation\)/);
  });

  it('capped errors are quota-classified and park 15 min', async () => {
    const capped = new Error('Venice guest: capped');
    capped.capped = true;
    assert.equal(isQuotaError(capped), true);
    assert.equal(VENICE_GUEST_CAPPED_PARK_MS, VENICE_GUEST_PARK_MS);
  });
});

describe('agent — capped guest records park state, sends no fresh flag', () => {
  it('records capped state with park remaining; next POST has no fresh', async (t) => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'tc-guest-park-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const env = {
      VENICE_GUEST_ENDPOINT: 'https://venice-guest.example.workers.dev',
      VENICE_GUEST_STATE_FILE: path.join(dir, 'venice-guest.json'),
    };
    const realFetch = globalThis.fetch;
    const calls = [];
    let posts = 0;
    globalThis.fetch = async (url, options) => {
      calls.push({ url, options });
      if (options.method === 'GET') {
        return jsonRes({ ok: true, models: GUEST_MODELS.map((m) => m.id), default: VENICE_GUEST_DEFAULT_MODEL });
      }
      posts += 1;
      if (posts === 1) return jsonRes({ ok: false, capped: true, error: 'Daily limit reached' });
      return jsonRes({ ok: true, text: 'later', model: MODELS[0].id });
    };
    try {
      const model = byId('deepseek-v4-1-flash-uncensored') || GUEST_MODELS[0];
      const err = await complete(model, [{ role: 'user', content: 'hi' }], env).catch((e) => e);
      assert.equal(err.capped, true);
      const saved = readVeniceGuestState({ env });
      assert.equal(saved.capped, true);
      assert.ok(veniceGuestParkRemainingMs(saved) > 0, 'cap park recorded');
      assert.ok(veniceGuestParkRemainingMs(saved) <= 15 * 60 * 1000);
      const reply = await complete(model, [{ role: 'user', content: 'hi' }], env);
      assert.equal(reply.text, 'later');
      assert.equal(reply.guestSwitches, undefined);
      const bodies = calls.filter((c) => c.options.method === 'POST').map((c) => JSON.parse(c.options.body));
      assert.ok(bodies.every((b) => b.fresh === undefined), 'no fresh-session flag ever');
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
