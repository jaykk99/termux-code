/**
 * LOCAL proof for pinned deepseek-v4-1-flash-uncensored mode (2026-12-25).
 *
 * Runs the REAL Worker core (workers/venice-guest/src/core.js) with a FAKE
 * browser whose session cap is 2 prompts. This proves the pinned retry and
 * default rotation code paths only. It is NOT a live Venice test and does not
 * prove the real cap duration or whether Venice's cap is per browser session
 * or per Worker egress IP/day. No network and no guest credit are touched.
 */
import { createVeniceGuestCore } from '../workers/venice-guest/src/core.js';
import { MODELS, WORKER_TIMING } from '../workers/venice-guest/src/helpers.js';
import { guestSwitchLine } from '../lib/venice-guest.mjs';

const labelOf = (id) => MODELS.find((m) => m.id === id)?.label || id;
const printSwitch = (s) => console.log('  ' + guestSwitchLine({
  fromLabel: labelOf(s.from), toLabel: labelOf(s.to),
  retry: s.retry, total: s.total, pinned: s.pinned,
}));

function makeFakeBrowserFactory({ cap = 2 } = {}) {
  const factory = { launches: 0, totalPrompts: 0, sessions: [] };
  const textareaProto = {};
  Object.defineProperty(textareaProto, 'value', {
    configurable: true, get() { return this._value ?? ''; }, set(v) { this._value = v; },
  });
  const fakeWindow = { HTMLTextAreaElement: { prototype: textareaProto } };
  function makePage(session) {
    const page = { closed: false, prompt: '', reply: '', bodyText: '', session };
    const textarea = Object.assign(Object.create(textareaProto), {
      tagName: 'TEXTAREA', children: [], dispatchEvent() {}, focus() {}, click() {}, closest() { return null; },
    });
    const makeDocument = () => ({
      body: { get innerText() { return page.bodyText; } },
      querySelector(sel) { return sel === 'textarea' ? textarea : null; },
    });
    function refresh() {
      if (page.reply) page.bodyText = `${page.prompt}\n\n${page.reply}`;
      else if (session.used >= session.cap) page.bodyText = 'Daily limit reached. Come back tomorrow.';
      else page.bodyText = 'Auto\n';
    }
    function send() {
      if (session.used >= session.cap) { page.bodyText = 'Daily limit reached. Come back tomorrow.'; return; }
      session.used += 1; factory.totalPrompts += 1;
      page.prompt = textarea.value || '';
      page.reply = `PONG ${factory.totalPrompts}`;
      refresh();
    }
    Object.assign(page, {
      async setViewport() {}, async setUserAgent() {},
      async goto() { page.prompt = ''; page.reply = ''; refresh(); },
      async evaluate(fn, arg) { globalThis.document = makeDocument(); globalThis.window = fakeWindow; return fn(arg); },
      async waitForFunction(fn, _opts, arg) {
        try { globalThis.document = makeDocument(); globalThis.window = fakeWindow; return Boolean(fn(arg)); } catch { return false; }
      },
      async $(sel) { return sel === 'textarea' ? textarea : null; },
      keyboard: { async press(key) { if (key === 'Enter') send(); } },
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
      async newPage() { page = makePage(session); return page; },
      async close() { closed = true; if (page) page.closed = true; },
      isConnected() { return !closed; },
    };
  };
  return factory;
}

const timing = { ...WORKER_TIMING, bootWaitMs: 100, replyWaitMs: 500, pollMs: 1, stablePolls: 2, retryDelayMs: 1, pinnedCapRetries: 2, capSwitches: 2 };
async function post(core, body) {
  const res = await core.fetch(new Request('https://venice-guest.local/', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }), {});
  return res.json();
}

const DEEP = 'deepseek-v4-1-flash-uncensored';

// 1. Pinned DeepSeek with a fake browser session cap of 2 prompts.
{
  const factory = makeFakeBrowserFactory({ cap: 2 });
  const core = createVeniceGuestCore({ launchBrowser: factory.launchBrowser, timing, sleep: async () => {} });
  const models = new Set();
  const retryLines = [];
  for (let i = 1; i <= 5; i += 1) {
    const data = await post(core, { prompt: `pinned prompt ${i}`, model: DEEP, pinned: true });
    if (!data.ok) throw new Error(`pinned prompt ${i} stopped: ${JSON.stringify(data)}`);
    models.add(data.model);
    for (const sw of data.switches || []) {
      retryLines.push(guestSwitchLine({ fromLabel: labelOf(sw.from), toLabel: labelOf(sw.to), retry: sw.retry, total: sw.total, pinned: sw.pinned }));
      printSwitch(sw);
    }
  }
  console.log(`pinned run: 5 ok, models=${[...models].join(',')}, browser launches=${factory.launches}, page prompts=${factory.totalPrompts}, retry lines=${retryLines.length}`);
  if (models.size !== 1 || !models.has(DEEP)) throw new Error('pinned run switched model');
  if (factory.launches !== 3) throw new Error(`expected 3 fresh browser sessions, got ${factory.launches}`);
  if (retryLines.length !== 2) throw new Error(`expected 2 fresh retry lines, got ${retryLines.length}`);
}

// 2. Pinned DeepSeek with a zero-cap fake browser: retries same model twice, then capped.
{
  const factory = makeFakeBrowserFactory({ cap: 0 });
  const core = createVeniceGuestCore({ launchBrowser: factory.launchBrowser, timing, sleep: async () => {} });
  const data = await post(core, { prompt: 'pinned cap', model: DEEP, pinned: true });
  for (const sw of data.switches || []) printSwitch(sw);
  console.log(`pinned all capped: ok=${data.ok}, capped=${data.capped}, launches=${factory.launches}, switches=${data.switches?.length}, error=${data.error}`);
  if (data.ok || !data.capped || factory.launches !== 3) throw new Error('pinned zero-cap result wrong');
  if (!data.switches?.every((s) => s.from === DEEP && s.to === DEEP)) throw new Error('pinned cap switched model');
}

// 3. Default (unpinned) request with a zero-cap fake browser still rotates all 3 models.
{
  const factory = makeFakeBrowserFactory({ cap: 0 });
  const core = createVeniceGuestCore({ launchBrowser: factory.launchBrowser, timing, sleep: async () => {} });
  const data = await post(core, { prompt: 'default rotation' });
  for (const sw of data.switches || []) printSwitch(sw);
  console.log(`default rotation: ok=${data.ok}, capped=${data.capped}, launches=${factory.launches}, switches=${JSON.stringify(data.switches?.map((s) => [s.from, s.to]))}`);
  if (data.ok || !data.capped || factory.launches !== 3) throw new Error('default rotation result wrong');
  if (data.pinned !== undefined) throw new Error('default request marked pinned');
  if (!data.switches?.length || data.switches[0].to === DEEP) throw new Error('default rotation did not rotate');
}

console.log('\nLOCAL PROOF OK (real Worker core + fake browser; NOT live Venice proof; 0 guest credit spent)');
