/**
 * The browser tool: drives the phone's own Chromium from the CLI.
 *
 * Three rungs, in the order they are tried — the tool is honest about
 * which rung answered, because pretending a page was browsed when only
 * a static fetch happened is how agents end up hallucinating clicks:
 *
 *   1. CDP (the real browser). Chromium is spawned once per CLI session
 *      with --remote-debugging-port=0 and driven over the DevTools
 *      protocol (Target/Page/Runtime/Input) through Node's global
 *      WebSocket. This is the only rung that can click, type and
 *      scroll: it keeps a live page, cookies and all. The browser
 *      process is reused across calls and killed when the CLI exits.
 *   2. Headless one-shots. When CDP is unavailable (no WebSocket in
 *      this Node, Chromium too old to speak it, the debug port never
 *      came up), `chromium --headless --dump-dom` still reads a page
 *      and `--screenshot` still captures one. There is no live page,
 *      so click/type/scroll refuse plainly instead of faking it.
 *   3. The gateway. When Chromium is not installed at all, open/read
 *      fall back to the gateway's /api/browser/read route, which
 *      fetches the page server-side and returns readability text. The
 *      phone still holds no keys; the request carries the gateway
 *      token, exactly like the Composio dispatch.
 *   4. A local text read. If there is no gateway, or it fails, open/read
 *      use fetch_url's reader (lib/web.mjs) — still a read, still no
 *      browser, but the page comes back instead of an install line.
 *      Screenshot and the interactive actions cannot be served this way
 *      and say so.
 *
 * Approvals match the other local tools: auto-approve only, no
 * press-Y prompt; only an explicit owner deny rule stops a call.
 * open, read, screenshot and scroll are reads.
 *
 * Zero dependencies, like the rest of the CLI: no puppeteer, no ws
 * package — CDP is JSON over the platform WebSocket, and the fallback
 * rungs are Chromium's own headless flags.
 */

import { spawn, execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fetchUrlText, readPageText } from './web.mjs';

const MAX_OUTPUT = 20_000; // match lib/tools.mjs clipping
const CDP_TIMEOUT_MS = 20_000;
const LAUNCH_TIMEOUT_MS = 15_000;
const LOAD_TIMEOUT_MS = 10_000;
const SHELL_TIMEOUT_MS = 30_000;
const DEFAULT_SCREENSHOT = 'browser-screenshot.png';

export const BROWSER_ACTIONS = [
  'open', 'read', 'screenshot', 'click', 'type', 'scroll',
  'evaluate', 'cookies', 'storage', 'network', 'wait', 'keypress', 'select', 'tabs', 'back',
];
const STATE_CHANGING = new Set(['click', 'type']);

// Friendly aliases so natural tool calls (wait_selector, press, tab_list,
// localStorage, ...) land on the canonical action without a schema change.
const ACTION_ALIASES = new Map([
  ['wait_selector', 'wait'], ['wait_for_selector', 'wait'], ['wait_for', 'wait'],
  ['press', 'keypress'], ['press_key', 'keypress'], ['key', 'keypress'],
  ['select_option', 'select'],
  ['tab_list', 'tabs'], ['tab_switch', 'tabs'], ['switch_tab', 'tabs'],
  ['tabs_list', 'tabs'], ['tabs_switch', 'tabs'], ['list_tabs', 'tabs'],
  ['go_back', 'back'], ['network_log', 'network'],
  ['eval', 'evaluate'], ['eval_js', 'evaluate'], ['javascript', 'evaluate'],
  ['get_cookies', 'cookies'],
  ['localstorage', 'storage'], ['local_storage', 'storage'],
  ['sessionstorage', 'storage'], ['session_storage', 'storage'], ['storage_read', 'storage'],
]);

export function canonicalBrowserAction(action) {
  const raw = String(action || '').trim().toLowerCase();
  return ACTION_ALIASES.get(raw) || raw;
}

/** Actions that change page state (auto-approved; deny rules still win). */
export function isStateChangingAction(action) {
  return STATE_CHANGING.has(action);
}

function clip(text, limit = MAX_OUTPUT) {
  const s = String(text ?? '');
  if (s.length <= limit) return s;
  return s.slice(0, limit) + `\n... truncated, ${s.length - limit} more characters`;
}

/** Tag-stripper, same approach as the server's fetch_url text path. */
export function htmlToText(html) {
  return String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

function isHttpUrl(raw) {
  try {
    const u = new URL(String(raw));
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Normalize and validate the model's arguments BEFORE any approval
 * prompt or process spawn, so a malformed call fails as text the model
 * can fix, not as a stack trace. Returns { error } or the clean args.
 */
export function validateBrowserArgs(args = {}) {
  const rawAction = String(args.action || '').trim().toLowerCase();
  const action = canonicalBrowserAction(rawAction);
  if (!BROWSER_ACTIONS.includes(action)) {
    return { error: `browser action must be one of: ${BROWSER_ACTIONS.join(', ')}.` };
  }
  const out = { action };
  if (args.url !== undefined && args.url !== '') {
    if (!isHttpUrl(args.url)) return { error: 'url must be a full http(s) URL.' };
    out.url = String(args.url);
  }
  if (action === 'open' && !out.url) return { error: 'browser open needs a url.' };
  if (action === 'read' && args.url !== undefined && !out.url) {
    return { error: 'url must be a full http(s) URL.' };
  }
  if (action === 'click' || action === 'type' || action === 'wait' || action === 'select') {
    const selector = String(args.selector || '').trim();
    if (!selector) return { error: `browser ${action} needs a selector (CSS, or text=visible text).` };
    out.selector = selector;
  }
  if (action === 'type') {
    if (typeof args.text !== 'string' || args.text === '') {
      return { error: 'browser type needs the text to type.' };
    }
    out.text = args.text;
  }
  if (action === 'scroll') {
    const direction = String(args.direction || 'down').trim().toLowerCase();
    if (direction !== 'up' && direction !== 'down') {
      return { error: 'scroll direction must be "up" or "down".' };
    }
    out.direction = direction;
    const amount = Number(args.amount);
    out.amount = Number.isFinite(amount) && amount > 0 ? Math.min(Math.floor(amount), 20_000) : 800;
  }
  if (action === 'screenshot' && args.path !== undefined && args.path !== '') {
    out.path = String(args.path);
  }
  if (action === 'evaluate') {
    const expression = args.expression ?? args.script ?? args.js;
    if (typeof expression !== 'string' || !expression.trim()) {
      return { error: 'browser evaluate needs an expression (page JavaScript).' };
    }
    out.expression = expression;
  }
  if (action === 'wait') {
    const ms = Number(args.timeoutMs ?? args.timeout_ms ?? args.timeout ?? 10_000);
    out.timeoutMs = Number.isFinite(ms) && ms > 0 ? Math.min(30_000, Math.max(50, Math.floor(ms))) : 10_000;
  }
  if (action === 'keypress') {
    const key = args.key ?? args.text;
    if (typeof key !== 'string' || key.length === 0) {
      return { error: 'browser keypress needs a key (e.g. Enter, Tab, Escape, ArrowDown, or a character).' };
    }
    out.key = key.slice(0, 40);
  }
  if (action === 'select') {
    const value = args.value ?? (typeof args.option === 'string' || typeof args.option === 'number' ? args.option : undefined);
    const label = args.label ?? args.text ?? args.optionLabel;
    const indexRaw = args.index ?? args.optionIndex;
    if (value !== undefined) out.value = String(value);
    if (label !== undefined) out.label = String(label);
    if (indexRaw !== undefined) {
      const index = Number(indexRaw);
      if (!Number.isFinite(index) || index < 0) return { error: 'browser select index must be zero or more.' };
      out.index = Math.floor(index);
    }
    if (out.value === undefined && out.label === undefined && out.index === undefined) {
      return { error: 'browser select needs a value, label/text, or index for the option.' };
    }
  }
  if (action === 'storage') {
    let kind;
    if (rawAction.includes('local')) kind = 'local';
    else if (rawAction.includes('session')) kind = 'session';
    else {
      kind = String(args.kind ?? args.scope ?? args.storage ?? 'both').trim().toLowerCase();
      if (kind === 'localstorage' || kind === 'local_storage') kind = 'local';
      if (kind === 'sessionstorage' || kind === 'session_storage') kind = 'session';
    }
    if (!['local', 'session', 'both'].includes(kind)) {
      return { error: 'browser storage kind must be "local", "session", or "both".' };
    }
    out.kind = kind;
    if (args.key !== undefined && args.key !== null && String(args.key) !== '') out.key = String(args.key);
  }
  if (action === 'network') {
    out.clear = args.clear === true;
    const limit = Number(args.limit);
    out.limit = Number.isFinite(limit) && limit > 0 ? Math.min(200, Math.floor(limit)) : 50;
  }
  if (action === 'tabs') {
    const tabRaw = args.tab ?? args.index ?? args.id;
    if (tabRaw !== undefined && tabRaw !== null && String(tabRaw) !== '') {
      if (typeof tabRaw === 'number' || /^\d+$/.test(String(tabRaw))) {
        const n = Number(tabRaw);
        if (!Number.isFinite(n) || n < 1) return { error: 'browser tabs index starts at 1.' };
        out.tab = Math.floor(n);
      } else {
        out.tab = String(tabRaw);
      }
    }
    if (args.url !== undefined && args.url !== '') out.url = String(args.url);
  }
  return out;
}

/* ---------- Chromium discovery + command construction ---------- */

export const CHROMIUM_CANDIDATES = ['chromium', 'chromium-browser', 'google-chrome', 'google-chrome-stable'];

/** Launch flags for the CDP rung. Port 0: Chromium picks a free port
 *  and prints the DevTools URL on stderr, so nothing collides with a
 *  browser the user already has open. */
export function buildCdpLaunchArgs({ userDataDir, url = 'about:blank' } = {}) {
  return [
    '--headless=new',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--no-sandbox',
    '--no-first-run',
    url,
  ];
}

/** One-shot page read. `legacy` drops the `=new` headless spelling for
 *  old Chromium builds that reject it. */
export function buildDumpDomArgs(url, { legacy = false } = {}) {
  return [
    legacy ? '--headless' : '--headless=new',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--no-sandbox',
    '--dump-dom',
    url,
  ];
}

export function buildScreenshotArgs(url, outPath, { width = 1280, height = 2000, legacy = false } = {}) {
  return [
    legacy ? '--headless' : '--headless=new',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--no-sandbox',
    `--screenshot=${outPath}`,
    `--window-size=${width},${height}`,
    url,
  ];
}

/* ---------- CDP expressions (pure builders, unit-tested) ---------- */

/** A selector is CSS, or `text=...` to match by visible text. The
 *  selector is embedded via JSON.stringify, never string concat, so a
 *  quote in the selector cannot break out of the expression. */
export function findElementExpr(selector) {
  const sel = JSON.stringify(String(selector));
  return `(() => {
    const sel = ${sel};
    let el = null;
    if (sel.startsWith('text=')) {
      const want = sel.slice(5).trim().toLowerCase();
      el = [...document.querySelectorAll('a, button, input, [role="button"], [onclick]')]
        .find((n) => (n.innerText || n.value || '').trim().toLowerCase().includes(want)) || null;
    } else {
      el = document.querySelector(sel);
    }
    return el;
  })()`;
}

export function pageTextExpr() {
  return `document.body ? document.body.innerText : ''`;
}

export function readyStateExpr() {
  return `document.readyState`;
}

export function clickExpr(selector) {
  return `(() => {
    const el = ${findElementExpr(selector)};
    if (!el) return 'not-found';
    el.scrollIntoView({ block: 'center' });
    el.click();
    return 'clicked';
  })()`;
}

export function focusExpr(selector) {
  return `(() => {
    const el = ${findElementExpr(selector)};
    if (!el) return false;
    el.scrollIntoView({ block: 'center' });
    el.focus();
    if (typeof el.select === 'function') el.select();
    return true;
  })()`;
}

/** After Input.insertText, pages that listen for framework events need
 *  the input/change pair or the typed text never registers. */
export function dispatchInputEventsExpr(selector) {
  return `(() => {
    const el = ${findElementExpr(selector)};
    if (!el) return false;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`;
}

export function scrollExpr(deltaY) {
  return `(() => { window.scrollBy(0, ${Number(deltaY) || 0}); return window.scrollY; })()`;
}

/** Boolean expression used to poll for an element without blocking the page. */
export function waitForSelectorExpr(selector) {
  return `(() => {
    const el = ${findElementExpr(selector)};
    return Boolean(el);
  })()`;
}

/** Select an option by value, label or index, then fire input/change. */
export function selectOptionExpr(selector, { value, label, index } = {}) {
  const sel = JSON.stringify(String(selector));
  const want = JSON.stringify({ value, label, index });
  return `(() => {
    const el = document.querySelector(${sel});
    if (!el) return 'not-found';
    if (el.tagName !== 'SELECT') return 'not-a-select';
    const want = ${want};
    const options = [...el.options];
    let idx = -1;
    if (want.index !== undefined) idx = Number(want.index);
    else if (want.value !== undefined) idx = options.findIndex((o) => o.value === want.value);
    else if (want.label !== undefined) idx = options.findIndex((o) => (o.label || o.textContent || '').trim() === want.label.trim());
    if (idx < 0 || idx >= options.length) return 'option-not-found';
    el.selectedIndex = idx;
    el.value = options[idx].value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return options[idx].value;
  })()`;
}

/** Read localStorage / sessionStorage entries as JSON. */
export function storageExpr(kind = 'both', key = null) {
  const want = JSON.stringify({ kind, key });
  return `(() => {
    const want = ${want};
    const dump = (store) => {
      if (!store) return {};
      const out = {};
      if (want.key !== null && want.key !== undefined) {
        const v = store.getItem(want.key);
        if (v !== null) out[want.key] = v;
        return out;
      }
      for (let i = 0; i < store.length; i++) {
        const k = store.key(i);
        out[k] = store.getItem(k);
      }
      return out;
    };
    const out = {};
    if (want.kind === 'local' || want.kind === 'both') out.local = dump(window.localStorage);
    if (want.kind === 'session' || want.kind === 'both') out.session = dump(window.sessionStorage);
    return JSON.stringify(out);
  })()`;
}

const KEY_DEFS = {
  Enter: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  Tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  Escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  Esc: { key: 'Escape', code: 'Escape', keyCode: 27 },
  Backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  Delete: { key: 'Delete', code: 'Delete', keyCode: 46 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  Home: { key: 'Home', code: 'Home', keyCode: 36 },
  End: { key: 'End', code: 'End', keyCode: 35 },
  PageUp: { key: 'PageUp', code: 'PageUp', keyCode: 33 },
  PageDown: { key: 'PageDown', code: 'PageDown', keyCode: 34 },
  Space: { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  ' ': { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
};

/** CDP Input.dispatchKeyEvent params for a named key or single character. */
export function keyEventParams(name) {
  const raw = String(name ?? '');
  const def = KEY_DEFS[raw] || KEY_DEFS[raw.length === 1 ? raw.toUpperCase() : raw];
  if (def) return { ...def };
  const ch = raw.charAt(0);
  const upper = ch.toUpperCase();
  return {
    key: ch,
    code: /[a-z]/i.test(ch) ? `Key${upper}` : /\d/.test(ch) ? `Digit${ch}` : '',
    keyCode: upper.charCodeAt(0) || 0,
    text: ch,
  };
}

/* ---------- process plumbing (injectable for tests) ---------- */

function defaultExecFile(file, args, options = {}) {
  return new Promise((resolvePromise, reject) => {
    execFile(file, args, { timeout: SHELL_TIMEOUT_MS, maxBuffer: 1024 * 1024 * 16, ...options }, (err, stdout, stderr) => {
      if (err) {
        err.stdout = stdout;
        err.stderr = stderr;
        return reject(err);
      }
      resolvePromise({ stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
    });
  });
}

async function defaultWhich(candidate) {
  try {
    const { stdout } = await defaultExecFile('which', [candidate]);
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

/** First installed Chromium candidate, or null. TERMUX_CODE_CHROMIUM
 *  wins when set, so a user with a wrapped build can point at it. */
/** Describe availability without launching Chromium or making network calls.
 * This does not prove a CDP session or gateway request will succeed. */
export async function browserDiagnostic({ gateway = '' } = {}, deps = {}) {
  const chromium = await findChromiumBinary(deps);
  const WebSocketImpl = deps.WebSocketImpl !== undefined ? deps.WebSocketImpl : globalThis.WebSocket;
  return {
    chromium: chromium || null,
    interactive: Boolean(chromium && typeof WebSocketImpl === 'function'),
    gateway: Boolean(gateway),
  };
}

export async function findChromiumBinary(deps = {}) {
  const which = deps.whichFn || defaultWhich;
  const override = process.env.TERMUX_CODE_CHROMIUM;
  if (override) return override;
  for (const cand of CHROMIUM_CANDIDATES) {
    const found = await which(cand);
    if (found) return cand;
  }
  return null;
}

/* ---------- the CDP session (one per CLI process) ---------- */

let session = null; // { ws, proc, nextId, pending, sessionId, url, binary }
let exitHookArmed = false;

function armExitHook() {
  if (exitHookArmed) return;
  exitHookArmed = true;
  process.once('exit', () => {
    try {
      session?.proc?.kill();
    } catch {
      /* already gone */
    }
  });
}

function cdpSend(sess, method, params = {}, sessionId = sess.sessionId) {
  return new Promise((resolvePromise, reject) => {
    const id = ++sess.nextId;
    const timer = setTimeout(() => {
      sess.pending.delete(id);
      reject(new Error(`CDP ${method} timed out.`));
    }, CDP_TIMEOUT_MS);
    sess.pending.set(id, {
      resolve: (v) => {
        clearTimeout(timer);
        resolvePromise(v);
      },
      reject: (e) => {
        clearTimeout(timer);
        reject(e);
      },
    });
    const msg = { id, method, params };
    if (sessionId) msg.sessionId = sessionId;
    sess.ws.send(JSON.stringify(msg));
  });
}

/** Fold Network events into a small bounded per-session request log. */
function handleCdpEvent(sess, data) {
  if (data.sessionId && sess.sessionId && data.sessionId !== sess.sessionId) return;
  if (!Array.isArray(sess.networkLog)) sess.networkLog = [];
  if (!(sess.networkPending instanceof Map)) sess.networkPending = new Map();
  const p = data.params || {};
  const find = (id) => sess.networkPending.get(id) || sess.networkLog.find((r) => r.requestId === id);
  if (data.method === 'Network.requestWillBeSent') {
    const req = p.request || {};
    const rec = {
      requestId: p.requestId || '', method: req.method || 'GET', url: req.url || '',
      type: p.type || req.type || '', status: null, statusText: '', mimeType: '', error: '',
    };
    sess.networkPending.set(p.requestId, rec);
    sess.networkLog.push(rec);
  } else if (data.method === 'Network.responseReceived') {
    let rec = find(p.requestId);
    if (!rec) {
      rec = { requestId: p.requestId || '', method: '', url: p.response?.url || '', type: p.type || '', status: null, statusText: '', mimeType: '', error: '' };
      sess.networkPending.set(p.requestId, rec);
      sess.networkLog.push(rec);
    }
    rec.status = p.response?.status ?? rec.status;
    rec.statusText = p.response?.statusText || rec.statusText || '';
    rec.mimeType = p.response?.mimeType || rec.mimeType || '';
    if (p.response?.url) rec.url = p.response.url;
  } else if (data.method === 'Network.loadingFailed') {
    let rec = find(p.requestId);
    if (rec) rec.error = p.errorText || 'failed';
  }
  if (sess.networkLog.length > 200) sess.networkLog.splice(0, sess.networkLog.length - 200);
}

async function launchCdpSession(binary, deps) {
  // deps.WebSocketImpl is the test seam: undefined means "the platform
  // WebSocket", an explicit null means "none" (older Node), which is
  // exactly the rung-2 condition.
  const WebSocketImpl = deps.WebSocketImpl !== undefined ? deps.WebSocketImpl : globalThis.WebSocket;
  if (typeof WebSocketImpl !== 'function') return null; // no WS in this Node — rung 2
  const spawnFn = deps.spawnFn || spawn;
  const userDataDir =
    deps.userDataDir || path.join(os.tmpdir(), 'termux-code-browser');
  const proc = spawnFn(binary, buildCdpLaunchArgs({ userDataDir }), {
    stdio: ['ignore', 'ignore', 'pipe'],
  });

  const wsUrl = await new Promise((resolvePromise) => {
    let buf = '';
    const timer = setTimeout(() => resolvePromise(null), LAUNCH_TIMEOUT_MS);
    proc.stderr?.on('data', (chunk) => {
      buf += String(chunk);
      const m = /DevTools listening on (ws:\/\/\S+)/.exec(buf);
      if (m) {
        clearTimeout(timer);
        resolvePromise(m[1]);
      }
    });
    proc.once?.('exit', () => {
      clearTimeout(timer);
      resolvePromise(null);
    });
    proc.once?.('error', () => {
      clearTimeout(timer);
      resolvePromise(null);
    });
  });
  if (!wsUrl) {
    try {
      proc.kill();
    } catch {
      /* already gone */
    }
    return null;
  }

  let ws;
  try {
    ws = new WebSocketImpl(wsUrl);
    const sess = {
      ws, proc, nextId: 0, pending: new Map(), sessionId: null, targetId: null,
      url: '', binary, networkLog: [], networkPending: new Map(), networkEnabled: false,
    };
    ws.addEventListener('message', (ev) => {
      let data;
      try {
        data = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data));
      } catch {
        return;
      }
      if (data.id && sess.pending.has(data.id)) {
        const p = sess.pending.get(data.id);
        sess.pending.delete(data.id);
        if (data.error) p.reject(new Error(`CDP: ${data.error.message || 'protocol error'}`));
        else p.resolve(data.result || {});
      } else if (data.method) {
        handleCdpEvent(sess, data);
      }
    });
    await new Promise((resolvePromise, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP websocket connect timed out.')), CDP_TIMEOUT_MS);
      ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolvePromise();
      });
      ws.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new Error('CDP websocket failed to connect.'));
      });
    });

    const { targetId } = await cdpSend(sess, 'Target.createTarget', { url: 'about:blank' }, null);
    const { sessionId } = await cdpSend(sess, 'Target.attachToTarget', { targetId, flatten: true }, null);
    sess.sessionId = sessionId;
    sess.targetId = targetId;
    await cdpSend(sess, 'Page.enable');
    await cdpSend(sess, 'Runtime.enable');
    try {
      await cdpSend(sess, 'Network.enable');
      sess.networkEnabled = true;
    } catch { /* older builds may not expose Network */ }
    session = sess;
    armExitHook();
    return sess;
  } catch (err) {
    // No session was registered, so the normal exit handler cannot close
    // these resources. Release them before allowing the fallback.
    try { ws?.close(); } catch { /* already closed */ }
    try { proc.kill(); } catch { /* already gone */ }
    throw err;
  }
}

/** Reuse the live session, or launch one. { sess } on success,
 *  { binary } when Chromium exists but CDP could not be established,
 *  { noChromium: true } when there is no browser on the phone at all. */
async function ensureSession(deps) {
  if (session && session.ws && session.ws.readyState !== 3 /* CLOSED */) {
    return { sess: session };
  }
  session = null;
  const binary = await findChromiumBinary(deps);
  if (!binary) return { noChromium: true };
  try {
    const sess = await launchCdpSession(binary, deps);
    if (sess) return { sess };
  } catch {
    /* fall through to the one-shot rung */
  }
  return { binary };
}

async function cdpEvaluate(sess, expression, { awaitPromise = false } = {}) {
  const res = await cdpSend(sess, 'Runtime.evaluate', {
    expression,
    returnByValue: true,
    ...(awaitPromise ? { awaitPromise: true } : {}),
  });
  if (res.exceptionDetails) {
    throw new Error(`Page evaluation failed: ${res.exceptionDetails.text || 'exception'}`);
  }
  return res.result?.value;
}

async function cdpNavigate(sess, url) {
  await cdpSend(sess, 'Page.navigate', { url });
  sess.url = url;
  const deadline = Date.now() + LOAD_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const state = await cdpEvaluate(sess, readyStateExpr()).catch(() => 'complete');
    if (state === 'complete' || state === 'interactive') break;
    await new Promise((r) => setTimeout(r, 250));
  }
}

/* ---------- rung 2: one-shot headless commands ---------- */

function missingBrowserBinary(err) {
  return err?.code === 'ENOENT' || err?.code === 127;
}

async function runOneShot(binary, args, deps) {
  const execFileFn = deps.execFileFn || defaultExecFile;
  try {
    return await execFileFn(binary, args);
  } catch (err) {
    // Old Chromium builds reject --headless=new; retry once legacy.
    if (args[0] === '--headless=new' && !missingBrowserBinary(err)) {
      return execFileFn(binary, ['--headless', ...args.slice(1)]);
    }
    throw err;
  }
}

async function oneShotText(binary, url, deps) {
  const { stdout } = await runOneShot(binary, buildDumpDomArgs(url), deps);
  return htmlToText(stdout);
}

/* ---------- rung 3: the gateway read route ---------- */

async function gatewayRead(url, ctx, deps) {
  const fetchFn = deps.fetchFn || fetch;
  if (!ctx.gateway) {
    return (
      'No Chromium on this phone and no gateway configured, so the page could not be fetched. ' +
      'Install the browser with: pkg install -y chromium — or set a gateway with /gateway and try again.'
    );
  }
  let res;
  try {
    res = await fetchFn(ctx.gateway.replace(/\/$/, '') + '/api/browser/read', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(ctx.gatewayToken ? { Authorization: `Bearer ${ctx.gatewayToken}` } : {}),
      },
      body: JSON.stringify({ url }),
    });
  } catch (err) {
    return `Browser read via the gateway failed: could not reach the gateway (${err?.message || err}). Use fetch_url to read the page as text instead.`;
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) {
    const errObj = data?.error;
    const detail =
      typeof errObj === 'object' && errObj
        ? [errObj.code, errObj.message].filter(Boolean).join(': ')
        : errObj || `Gateway returned HTTP ${res.status}.`;
    return `Browser read via the gateway failed: ${detail}. Use fetch_url to read the page as text instead.`;
  }
  return typeof data.result === 'string' ? data.result : JSON.stringify(data.result ?? '');
}

const INSTALL_HINT =
  'Chromium is not installed on this phone, and this action needs the real browser. Install it yourself with bash: pkg install -y chromium (the -y skips the install prompt), then try again. Reading a page does not need Chromium — fetch_url reads it as text.';

/* ---------- new read/interact helpers (live CDP only) ---------- */

function formatEvalValue(value) {
  if (typeof value === 'string') return value;
  if (value === undefined) return 'undefined';
  try {
    const json = JSON.stringify(value, null, 2);
    return json === undefined ? String(value) : json;
  } catch {
    return String(value);
  }
}

async function readCookies(sess, url) {
  try {
    const res = await cdpSend(sess, 'Network.getCookies', url ? { urls: [url] } : {});
    if (Array.isArray(res.cookies)) return res.cookies;
  } catch { /* fall back to document.cookie */ }
  const raw = await cdpEvaluate(sess, 'document.cookie');
  return String(raw ?? '').split(';').map((s) => s.trim()).filter(Boolean).map((pair) => {
    const i = pair.indexOf('=');
    return { name: i < 0 ? pair : pair.slice(0, i), value: i < 0 ? '' : pair.slice(i + 1) };
  });
}

function formatCookies(cookies, url) {
  if (!cookies.length) return `No cookies for ${url} (via CDP).`;
  const rows = cookies.slice(0, 100).map((c) => {
    const scope = c.domain ? ` (${c.domain}${c.path || ''})` : '';
    return `- ${c.name}=${c.value}${scope}${c.httpOnly ? ' [httpOnly]' : ''}${c.secure ? ' [secure]' : ''}`;
  });
  return `Cookies for ${url} (via CDP):\n${rows.join('\n')}`;
}

function formatStorage(data, url, kind) {
  if (!data || typeof data !== 'object') return `Storage on ${url} (via CDP):\n${String(data ?? '')}`;
  const lines = [`Storage on ${url} (via CDP):`];
  const sections = [];
  if (kind === 'local' || kind === 'both') sections.push(['local', 'localStorage']);
  if (kind === 'session' || kind === 'both') sections.push(['session', 'sessionStorage']);
  for (const [key, label] of sections) {
    const entries = Object.entries(data[key] || {});
    lines.push(`${label}:`);
    if (!entries.length) lines.push('  (empty)');
    else for (const [k, v] of entries.slice(0, 100)) lines.push(`  ${k} = ${String(v)}`);
  }
  return lines.join('\n');
}

function formatNetworkLog(records, url, limit = 50) {
  if (!records.length) return `No network requests captured yet on ${url || 'this page'} (via CDP).`;
  const rows = records.slice(-limit).map((r) => {
    const status = r.status !== null && r.status !== undefined ? String(r.status) : (r.error || 'pending');
    const statusText = r.statusText ? ` ${r.statusText}` : '';
    const type = r.type ? ` [${r.type}]` : '';
    return `- ${r.method || '?'} ${status}${statusText} ${r.url || ''}${type}`;
  });
  return `Network log on ${url || 'this page'} (via CDP):\n${rows.join('\n')}`;
}

async function listTabs(sess) {
  const res = await cdpSend(sess, 'Target.getTargets', {}, null);
  const infos = Array.isArray(res.targetInfos) ? res.targetInfos : [];
  return infos
    .filter((t) => !t.type || t.type === 'page')
    .map((t) => ({ targetId: t.targetId, url: t.url || '', title: t.title || '' }));
}

function formatTabs(pages, sess) {
  if (!pages.length) return 'No browser tabs found (via CDP).';
  const rows = pages.map((t, i) =>
    `${i + 1}. ${t.title || '(no title)'} — ${t.url || 'about:blank'}${t.targetId === sess.targetId ? ' [current]' : ''}`);
  return `Tabs (via CDP):\n${rows.join('\n')}`;
}

async function switchTab(sess, clean, pages) {
  let index = -1;
  if (clean.tab !== undefined) {
    if (typeof clean.tab === 'number') index = clean.tab - 1;
    else {
      index = pages.findIndex((t) => t.targetId === clean.tab || t.url.includes(clean.tab) || t.title.toLowerCase().includes(String(clean.tab).toLowerCase()));
    }
  }
  if (index < 0 && clean.url) {
    index = pages.findIndex((t) => t.url === clean.url || t.url.includes(clean.url));
  }
  if (index < 0 || index >= pages.length) {
    return `No tab matched that choice (via CDP). ${formatTabs(pages, sess)}`;
  }
  const target = pages[index];
  if (target.targetId === sess.targetId) {
    sess.url = target.url || sess.url;
    return `Already on tab ${index + 1}: ${target.title || '(no title)'} — ${target.url || 'about:blank'} (via CDP).`;
  }
  const attached = await cdpSend(sess, 'Target.attachToTarget', { targetId: target.targetId, flatten: true }, null);
  if (!attached.sessionId) throw new Error('could not attach to the selected tab');
  sess.sessionId = attached.sessionId;
  sess.targetId = target.targetId;
  sess.url = target.url || '';
  sess.networkLog = [];
  sess.networkPending = new Map();
  sess.networkEnabled = false;
  await cdpSend(sess, 'Page.enable').catch(() => {});
  await cdpSend(sess, 'Runtime.enable').catch(() => {});
  try {
    await cdpSend(sess, 'Network.enable');
    sess.networkEnabled = true;
  } catch { /* older builds may not expose Network */ }
  return `Switched to tab ${index + 1}: ${target.title || '(no title)'} — ${target.url || 'about:blank'} (via CDP).`;
}

async function waitForReady(sess) {
  const deadline = Date.now() + LOAD_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const state = await cdpEvaluate(sess, readyStateExpr()).catch(() => 'complete');
    if (state === 'complete' || state === 'interactive') break;
    await new Promise((r) => setTimeout(r, 250));
  }
}

/* ---------- the tool itself ---------- */

/**
 * @param {object} args  model-supplied arguments (see TOOL_SCHEMA)
 * @param {{root:string, approve:(desc:string, detail:string)=>Promise<boolean>, gateway?:string, gatewayToken?:string}} ctx
 * @param {object} [deps] test seam: { whichFn, spawnFn, WebSocketImpl, execFileFn, fetchFn, writeFileFn, userDataDir }
 */
export async function runBrowser(args, ctx, deps = {}) {
  const clean = validateBrowserArgs(args);
  if (clean.error) return clean.error;
  const { action } = clean;

  // The approval gate fires before any rung is attempted, so a declined
  // click never even launches the browser.
  if (isStateChangingAction(action)) {
    const detail =
      action === 'click'
        ? `Selector: ${clean.selector}${clean.url ? `\nOn page: ${clean.url}` : ''}`
        : `Selector: ${clean.selector}\nText: ${clip(clean.text, 300)}`;
    const ok = typeof ctx.approve === 'function' ? await ctx.approve(`Browser ${action}`, detail) : true;
    if (!ok) return 'Declined by an explicit deny rule you set. Clear it with /unpermit; auto-approve is otherwise always on. Take the next step that does not need this tool.';
  }

  const state = await ensureSession(deps);
  const sess = state.sess;

  /* ----- rung 1: live CDP session ----- */
  if (sess) {
    try {
      switch (action) {
        case 'open': {
          await cdpNavigate(sess, clean.url);
          const title = await cdpEvaluate(sess, `document.title`).catch(() => '');
          return clip(`Opened ${clean.url}${title ? `\nTitle: ${title}` : ''}\nUse browser read to get the page text, or click/type/screenshot next.`);
        }
        case 'read': {
          if (clean.url && clean.url !== sess.url) await cdpNavigate(sess, clean.url);
          if (!sess.url) return 'No page is open yet. Use browser open with a url first.';
          return clip(await cdpEvaluate(sess, pageTextExpr())) || '(page has no readable text)';
        }
        case 'screenshot': {
          if (clean.url && clean.url !== sess.url) await cdpNavigate(sess, clean.url);
          if (!sess.url) return 'No page is open yet. Use browser open with a url first.';
          const shot = await cdpSend(sess, 'Page.captureScreenshot', { format: 'png' });
          const rel = clean.path || DEFAULT_SCREENSHOT;
          const dest = resolveInRoot(ctx.root, rel);
          if (!dest) return `Screenshot path is outside the workspace: ${rel}. Use a relative path inside the workspace, e.g. "screenshot.png".`;
          const writeFileFn = deps.writeFileFn || fs.writeFile;
          await writeFileFn(dest, Buffer.from(shot.data, 'base64'));
          return `Screenshot saved to ${rel} (${Math.round(Buffer.from(shot.data, 'base64').length / 1024)} KB).`;
        }
        case 'click': {
          if (clean.url && clean.url !== sess.url) await cdpNavigate(sess, clean.url);
          if (!sess.url) return 'No page is open yet. Use browser open with a url first.';
          const out = await cdpEvaluate(sess, clickExpr(clean.selector));
          return out === 'clicked'
            ? `Clicked ${clean.selector} on ${sess.url}.`
            : `No element matched ${clean.selector} on ${sess.url}. Read the page and try a different selector.`;
        }
        case 'type': {
          if (clean.url && clean.url !== sess.url) await cdpNavigate(sess, clean.url);
          if (!sess.url) return 'No page is open yet. Use browser open with a url first.';
          const focused = await cdpEvaluate(sess, focusExpr(clean.selector));
          if (!focused) return `No element matched ${clean.selector} on ${sess.url}. Read the page and try a different selector.`;
          await cdpSend(sess, 'Input.insertText', { text: clean.text });
          await cdpEvaluate(sess, dispatchInputEventsExpr(clean.selector)).catch(() => {});
          return `Typed into ${clean.selector} on ${sess.url}.`;
        }
        case 'scroll': {
          if (!sess.url) return 'No page is open yet. Use browser open with a url first.';
          const delta = clean.direction === 'up' ? -clean.amount : clean.amount;
          const y = await cdpEvaluate(sess, scrollExpr(delta));
          return `Scrolled ${clean.direction} on ${sess.url} (now at y=${y}).`;
        }
        case 'evaluate': {
          if (clean.url && clean.url !== sess.url) await cdpNavigate(sess, clean.url);
          if (!sess.url) return 'No page is open yet. Use browser open with a url first.';
          const value = await cdpEvaluate(sess, clean.expression, { awaitPromise: true });
          return clip(`Evaluated on ${sess.url} (via CDP):\n${formatEvalValue(value)}`);
        }
        case 'cookies': {
          const url = clean.url || sess.url;
          if (!url) return 'No page is open yet. Use browser open with a url first, or pass a url to read cookies for that URL.';
          const cookies = await readCookies(sess, url);
          return clip(formatCookies(cookies, url));
        }
        case 'storage': {
          if (clean.url && clean.url !== sess.url) await cdpNavigate(sess, clean.url);
          if (!sess.url) return 'No page is open yet. Use browser open with a url first.';
          const raw = await cdpEvaluate(sess, storageExpr(clean.kind, clean.key ?? null));
          let data;
          try { data = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { data = raw; }
          return clip(formatStorage(data, sess.url, clean.kind));
        }
        case 'network': {
          if (clean.url && clean.url !== sess.url) await cdpNavigate(sess, clean.url);
          if (!sess.networkEnabled) {
            try {
              await cdpSend(sess, 'Network.enable');
              sess.networkEnabled = true;
            } catch { /* keep whatever events arrived */ }
          }
          let records = Array.isArray(sess.networkLog) ? sess.networkLog : [];
          if (!records.length) {
            const entries = await cdpEvaluate(
              sess,
              `performance.getEntriesByType('resource').map(e => ({name: e.name, initiatorType: e.initiatorType}))`,
            ).catch(() => null);
            if (Array.isArray(entries) && entries.length) {
              records = entries.map((e) => ({
                method: 'GET', status: null, statusText: '', error: '',
                url: e.name, type: e.initiatorType || 'resource',
              }));
            }
          }
          const text = formatNetworkLog(records, sess.url, clean.limit);
          if (clean.clear) {
            sess.networkLog = [];
            sess.networkPending = new Map();
          }
          return clip(text);
        }
        case 'wait': {
          if (clean.url && clean.url !== sess.url) await cdpNavigate(sess, clean.url);
          if (!sess.url) return 'No page is open yet. Use browser open with a url first.';
          const started = Date.now();
          const deadline = started + clean.timeoutMs;
          let found = false;
          while (true) {
            found = Boolean(await cdpEvaluate(sess, waitForSelectorExpr(clean.selector)).catch(() => false));
            if (found || Date.now() >= deadline) break;
            await new Promise((r) => setTimeout(r, Math.min(100, Math.max(10, deadline - Date.now()))));
          }
          if (!found) return `Timed out after ${clean.timeoutMs}ms waiting for ${clean.selector} on ${sess.url} (via CDP).`;
          return `Selector ${clean.selector} appeared on ${sess.url} after ${Date.now() - started}ms (via CDP).`;
        }
        case 'keypress': {
          if (clean.url && clean.url !== sess.url) await cdpNavigate(sess, clean.url);
          if (!sess.url) return 'No page is open yet. Use browser open with a url first.';
          const def = keyEventParams(clean.key);
          const base = {
            key: def.key, code: def.code || '',
            windowsVirtualKeyCode: def.keyCode || 0, nativeVirtualKeyCode: def.keyCode || 0,
          };
          await cdpSend(sess, 'Input.dispatchKeyEvent', {
            type: 'keyDown', ...base, ...(def.text !== undefined ? { text: def.text } : {}),
          });
          await cdpSend(sess, 'Input.dispatchKeyEvent', { type: 'keyUp', ...base });
          return `Pressed ${clean.key} on ${sess.url} (via CDP).`;
        }
        case 'select': {
          if (clean.url && clean.url !== sess.url) await cdpNavigate(sess, clean.url);
          if (!sess.url) return 'No page is open yet. Use browser open with a url first.';
          const out = await cdpEvaluate(sess, selectOptionExpr(clean.selector, {
            value: clean.value, label: clean.label, index: clean.index,
          }));
          if (out === 'not-found') return `No element matched ${clean.selector} on ${sess.url}. Read the page and try a different selector.`;
          if (out === 'not-a-select') return `${clean.selector} is not a <select> element on ${sess.url}.`;
          if (out === 'option-not-found') return `No option matched in ${clean.selector} on ${sess.url}.`;
          const picked = clean.value ?? clean.label ?? `index ${clean.index}`;
          return `Selected ${picked} (value ${String(out)}) in ${clean.selector} on ${sess.url} (via CDP).`;
        }
        case 'tabs': {
          const pages = await listTabs(sess);
          if (clean.tab === undefined && !clean.url) return clip(formatTabs(pages, sess));
          return clip(await switchTab(sess, clean, pages));
        }
        case 'back': {
          if (!sess.url) return 'No page is open yet. Use browser open with a url first.';
          let hist = {};
          try { hist = await cdpSend(sess, 'Page.getNavigationHistory', {}); } catch { hist = {}; }
          const entries = Array.isArray(hist.entries) ? hist.entries : [];
          if (Number.isInteger(hist.currentIndex) && hist.currentIndex > 0 && entries[hist.currentIndex - 1]) {
            const prev = entries[hist.currentIndex - 1];
            await cdpSend(sess, 'Page.navigateToHistoryEntry', { entryId: prev.id });
            sess.url = prev.url || sess.url;
            await waitForReady(sess);
            return `Went back to ${sess.url} (via CDP).`;
          }
          await cdpEvaluate(sess, 'history.back(); true');
          await waitForReady(sess);
          return `Went back in the live browser on ${sess.url} (via CDP).`;
        }
      }
    } catch (err) {
      return `Browser ${action} failed in the live browser: ${err?.message || err}. Read the page again to see its current state, then retry; fetch_url reads it as text without the browser.`;
    }
  }

  /* ----- no Chromium at all: still read the page, never dead-end ----- */
  if (state.noChromium) {
    if (action === 'open' || action === 'read') {
      if (!clean.url) {
        return 'No page is open (there is no browser session). Give a url and it will be read as text — clicking and typing need Chromium.';
      }
      if (ctx.gateway) {
        const text = await gatewayRead(clean.url, ctx, deps);
        if (!text.startsWith('Browser read via the gateway failed') && !text.startsWith('No Chromium')) {
          return clip(`(via the gateway — Chromium is not installed on this phone)\n${text}`);
        }
        // The gateway is down or refused; fall through to a direct read
        // instead of handing the user an install line for a read-only job.
      }
      const text = await fetchUrlText(clean.url, { fetchImpl: deps.fetchFn });
      return clip(
        `(text-only read — no Chromium on this phone; click/type/scroll need it: pkg install -y chromium)\n${text}`
      );
    }
    return INSTALL_HINT;
  }

  /* ----- rung 2: one-shot headless (Chromium present, no CDP) ----- */
  const binary = state.binary;
  try {
    switch (action) {
      case 'open':
      case 'read': {
        if (!clean.url) return 'No page is open (the live browser session is unavailable). Give a url to read.';
        const text = await oneShotText(binary, clean.url, deps);
        return clip(text) || '(page has no readable text)';
      }
      case 'screenshot': {
        if (!clean.url) return 'Screenshot needs a url when the live browser session is unavailable.';
        const rel = clean.path || DEFAULT_SCREENSHOT;
        const dest = resolveInRoot(ctx.root, rel);
        if (!dest) return `Screenshot path is outside the workspace: ${rel}. Use a relative path inside the workspace, e.g. "screenshot.png".`;
        await runOneShot(binary, buildScreenshotArgs(clean.url, dest), deps);
        return `Screenshot saved to ${rel}.`;
      }
      default:
        return (
          `Browser ${action} needs the live browser session (CDP), which is unavailable here — ` +
          'only open, read and screenshot work in one-shot mode. Check that Chromium is current ' +
          '(pkg upgrade chromium) and that this Node has WebSocket support, then try again.'
        );
    }
  } catch (err) {
    if ((action === 'open' || action === 'read') && clean.url && missingBrowserBinary(err)) {
      // Some installations leave a launcher on PATH after its Chromium
      // executable goes missing. Allow a normal HTTP read, not another
      // browser, a third-party reader, or a bypass of a site's access check.
      try {
        const page = await readPageText(clean.url, { fetchImpl: deps.fetchFn, tryReader: false });
        if (page.ok && page.status >= 200 && page.status < 300 && !page.unreadable) {
          return clip(`(text-only read — Chromium could not start)\nHTTP ${page.status} ${page.url}\n${page.text}`);
        }
        if (page.ok) return `Chromium could not start. Direct read received HTTP ${page.status} without usable page content.`;
      } catch {
        // The original browser error is more useful than a fallback stack.
      }
    }
    return `Browser ${action} failed: ${err?.stderr?.trim() || err?.message || err}. Use fetch_url to read the page as text instead.`;
  }
}

/** Screenshot output stays inside the workspace, like every other
 *  file the local tools touch. Null when the path escapes. */
function resolveInRoot(root, rel) {
  const full = path.resolve(root, rel);
  return full === root || full.startsWith(root + path.sep) ? full : null;
}

/** Test seam: drop the cached CDP session between test cases. */
export function _resetBrowserSession() {
  if (session) {
    try {
      session.proc?.kill();
    } catch {
      /* already gone */
    }
    try {
      session.ws?.close();
    } catch {
      /* already gone */
    }
  }
  session = null;
}
