#!/usr/bin/env node
// runner/venice-local.mjs
//
// Local Venice runner. Anonymous guest flow, no API key. Rotates browser
// identities so the guest cap rotates with them, and routes every upstream
// call through the page so cookies, cf_clearance, TLS fingerprint and the
// context proxy all apply.
//
//   pkg install chromium nodejs-lts
//   export PUPPETEER_SKIP_DOWNLOAD=1 PUPPETEER_EXECUTABLE_PATH=$(command -v chromium)
//   npm i puppeteer
//   node runner/venice-local.mjs
//
// Routes: GET / (health+models), GET /stats, GET /doctor, GET /v1/models,
//         POST / (native), POST /chat/completions, POST /v1/chat/completions
//
// Knobs (all optional):
//   HOST (default :: = dual-stack), PORT, VENICE_LOCAL_TOKEN,
//   VENICE_POOL_SIZE, VENICE_MAX_WAIT_MS, VENICE_MAX_ROTATIONS,
//   VENICE_REQUEST_TIMEOUT_MS, VENICE_REPLY_WAIT_MS,
//   VENICE_IDENTITY_TTL_MS, VENICE_PROXIES, VENICE_DEBUG, VENICE_API_KEY
//
// VENICE_API_KEY is optional; if set it is used as the bearer and discovery
// is skipped. Traffic still goes through the browser.

import http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { VENICE_GUEST_MODEL_DEFS } from '../lib/venice-guest-models.mjs';
import {
  apiCompletionWithRetry,
  describeFailure,
  isRetryableStatus,
  parseCompletion,
  retryWithBackoff,
  waitForUiReply,
} from './venice-extract.mjs';

// ─── config ──────────────────────────────────────────────────────────────────
const REPLY_WAIT_MS = Math.max(20000, Number(process.env.VENICE_REPLY_WAIT_MS ?? 120000));
const CFG = {
  host: process.env.HOST ?? '::',
  port: Number(process.env.PORT ?? 8787),
  token: process.env.VENICE_LOCAL_TOKEN ?? '',
  pool: Number(process.env.VENICE_POOL_SIZE ?? (process.platform === 'android' ? 2 : 3)),
  maxRotations: Number(process.env.VENICE_MAX_ROTATIONS ?? 3),
  maxWait: Number(process.env.VENICE_MAX_WAIT_MS ?? 300000),
  requestTimeoutMs: Number(process.env.VENICE_REQUEST_TIMEOUT_MS ?? 300000),
  replyWaitMs: REPLY_WAIT_MS,
  recycleMs: Number(process.env.VENICE_IDENTITY_TTL_MS ?? 900000),
  proxies: (process.env.VENICE_PROXIES ?? '').split(',').map((s) => s.trim()).filter(Boolean),
  base: 'https://venice.ai',
  apiPath: '/api/v1',
  key: process.env.VENICE_API_KEY ?? '',
  stateFile: new URL('./.rotation-state.json', import.meta.url).pathname,
  debug: process.env.VENICE_DEBUG === '1',
  maxBody: 8 * 1024 * 1024,
  burstBackoff: 1200,
  maxBurst: 3,
  maxModelTries: 3,
  firstChunkMs: REPLY_WAIT_MS,
  pollMs: 40,
  fetchTimeoutMs: 25000,
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString(), ...a);
const dbg = (...a) => CFG.debug && console.log(new Date().toISOString(), '[debug]', ...a);

function withTimeout(promise, ms, label = 'timeout') {
  let t;
  const timeout = new Promise((_, reject) => {
    t = setTimeout(() => reject(new Error(label)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(t));
}
const pick = (arr, seed) => arr[seed % arr.length];
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

// ─── learned cap ─────────────────────────────────────────────────────────────
const state = (() => {
  try { return JSON.parse(readFileSync(CFG.stateFile, 'utf8')); }
  catch { return { cap: 8, ok: 0, hits: 0, bursts: 0 }; }
})();
let saveTimer = null;
function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { try { writeFileSync(CFG.stateFile, JSON.stringify(state)); } catch {} }, 500);
}
const capLimit = () => 1000; // no hard cap — rotate freely

// only the daily/guest cap moves the learned ceiling; bursts never shrink it
function noteHardCap(hitAt) {
  // Hard caps disabled — just record the hit, don't lower any ceiling
  state.hits = (state.hits ?? 0) + 1;
  persist();
}
function noteBurst() {
  state.bursts = (state.bursts ?? 0) + 1;
  persist();
}
function noteClean(uses) {
  state.ok = (state.ok ?? 0) + 1;
  // After a successful serve, allow the learned ceiling to recover so
  // new identities can use a full quota again.
  if (uses >= capLimit() || state.hits > 0) state.cap = clamp(state.cap + 1, 2, 12);
  persist();
}

// ─── classification ──────────────────────────────────────────────────────────
const HARD_CAP = [
  /guest (?:limit|quota|cap)/i,
  /daily (?:limit|quota|cap)/i,
  /limit (?:reached|exceeded)/i,
  /out of (?:free )?(?:messages|replies)/i,
  /sign in to continue/i,
  /create an account to/i,
  /quota exhausted/i,
];
const BURST = [/rate.?limit/i, /too many requests/i];
const AUTH = [/unauthorized/i, /invalid (?:api )?key/i, /token (?:expired|invalid)/i, /no guest credential/i];
const CHALLENGE = [/just a moment/i, /cf-challenge/i, /checking your browser/i, /enable javascript and cookies/i, /attention required/i];
const MODEL = [/unknown model/i, /invalid model/i, /model .{0,40}not (?:found|supported)/i, /no such model/i];

const textOf = (x) => (x && typeof x === 'object' ? x.body ?? x.text ?? x.message ?? JSON.stringify(x) : String(x ?? ''));
const statusOf = (x) => (x && typeof x === 'object' ? x.status ?? x.statusCode : null);
const match = (res, x) => res.some((re) => re.test(textOf(x)));

const isHardCap = (x) => false; // no hard caps — rotate freely
const isBurst = (x) => statusOf(x) === 429 && !match(HARD_CAP, x);
const isAuth = (x) => statusOf(x) === 401 || match(AUTH, x);
const isChallenge = (x) => match(CHALLENGE, x);
const isModelErr = (x) => (statusOf(x) === 400 || statusOf(x) === 404) && match(MODEL, x);

class CapExhausted extends Error {
  constructor(n) { super(`guest cap after ${n} rotations`); this.status = 429; }
}

// ─── fingerprint ─────────────────────────────────────────────────────────────
const UA_DESKTOP = [
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
];
const UA_ANDROID = [
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  'Mozilla/5.0 (Linux; Android 13; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36',
];
const UA_POOL = process.platform === 'android' ? UA_ANDROID : UA_DESKTOP;
const TZ_POOL = ['America/New_York', 'America/Chicago', 'Europe/Berlin', 'Europe/London', 'Asia/Tokyo', 'Australia/Sydney'];

const fpScript = (seed, ua) => {
  const ver = (ua.match(/Chrome\/(\d+)/) || [0, '131'])[1];
  const mobile = /Android|Mobile/i.test(ua);
  const plat = mobile ? 'Android' : 'Linux';
  return `(() => {
  let s = ${seed >>> 0};
  const rnd = () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
  const def = (o, k, g) => { try { Object.defineProperty(o, k, { get: g, configurable: true }); } catch {} };
  const brands = [
    { brand: 'Chromium', version: '${ver}' },
    { brand: 'Google Chrome', version: '${ver}' },
    { brand: 'Not_A Brand', version: '24' },
  ];
  def(Navigator.prototype, 'webdriver', () => false);
  def(Navigator.prototype, 'hardwareConcurrency', () => [4, 8, 12][Math.floor(rnd() * 3)]);
  def(Navigator.prototype, 'deviceMemory', () => [4, 8][Math.floor(rnd() * 2)]);
  def(Navigator.prototype, 'languages', () => ['en-US', 'en']);
  def(Navigator.prototype, 'userAgentData', () => ({
    brands, mobile: ${mobile}, platform: '${plat}',
    getHighEntropyValues: async () => ({
      brands, mobile: ${mobile}, platform: '${plat}', platformVersion: '6.1.0',
      architecture: 'x86', bitness: '64', model: '', uaFullVersion: '${ver}.0.0.0',
      fullVersionList: brands,
    }),
    toJSON: () => ({ brands, mobile: ${mobile}, platform: '${plat}' }),
  }));
  def(Screen.prototype, 'colorDepth', () => 24);
  const jitter = (v) => (v + Math.floor(rnd() * 5) - 2) & 255;
  const orig = HTMLCanvasElement.prototype.toDataURL;
  HTMLCanvasElement.prototype.toDataURL = function (...a) {
    try {
      const c = this.getContext('2d');
      if (c && this.width && this.height) {
        const d = c.getImageData(0, 0, Math.min(this.width, 4), Math.min(this.height, 4));
        for (let i = 0; i < d.data.length; i += 4) d.data[i] = jitter(d.data[i]);
        c.putImageData(d, 0, 0);
      }
    } catch {}
    return orig.apply(this, a);
  };
  const gp = WebGLRenderingContext.prototype.getParameter;
  WebGLRenderingContext.prototype.getParameter = function (p) {
    if (p === 37445) return 'Intel Inc.';
    if (p === 37446) return 'Intel Iris OpenGL Engine';
    return gp.call(this, p);
  };
})();`;
};

// ─── page transport ──────────────────────────────────────────────────────────
// Everything upstream runs inside the page: same origin, cookies, cf_clearance,
// proxy, TLS fingerprint. Nothing leaves from undici.

const DRAIN_SRC = () => {
  const s = window.__vn;
  if (!s) return { gone: true };
  const c = s.chunks;
  s.chunks = [];
  return { status: s.status, done: s.done, err: s.err, chunks: c };
};

async function pageFetch(ident, path, { method = 'GET', body = null, accept = 'application/json' } = {}) {
  const timeoutMs = CFG.fetchTimeoutMs;
  const work = ident.page.evaluate(async (p, m, b, a, to) => {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), to);
    try {
      const r = await fetch(p, {
        method: m,
        credentials: 'include',
        signal: ctl.signal,
        headers: { accept: a, ...(b ? { 'content-type': 'application/json' } : {}) },
        body: b ? JSON.stringify(b) : undefined,
      });
      return { status: r.status, text: (await r.text()).slice(0, 200000) };
    } catch (e) {
      return { status: 0, text: `page-fetch: ${e && e.message ? e.message : e}` };
    } finally { clearTimeout(timer); }
  }, path, method, body, accept, timeoutMs);
  return withTimeout(work, timeoutMs + 5000, `pageFetch timeout ${path}`).catch((e) => ({ status: 0, text: String(e.message || e) }));
}

async function openStream(ident, payload, waitMs = CFG.replyWaitMs) {
  const started = await ident.page.evaluate((p, body) => {
    const s = { chunks: [], done: false, status: 0, err: null, reader: null, aborted: false };
    window.__vn = s;
    fetch(p, {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
      body: JSON.stringify(body),
    }).then(async (r) => {
      s.status = r.status;
      if (!r.ok) { s.err = (await r.text()).slice(0, 20000); s.done = true; return; }
      const rd = r.body.getReader();
      s.reader = rd;
      const dec = new TextDecoder();
      for (;;) {
        const { value, done } = await rd.read();
        if (done) break;
        s.chunks.push(dec.decode(value, { stream: true }));
      }
      s.done = true;
    }).catch((e) => { s.err = `page-stream: ${e && e.message ? e.message : e}`; s.done = true; });
    return true;
  }, `${CFG.apiPath}/chat/completions`, payload).catch((e) => ({ status: 0, text: String(e) }));

  if (started && started.status === 0) return { status: 0, text: started.text };

  const deadline = Date.now() + Math.max(1, Number(waitMs) || CFG.replyWaitMs);
  let acc = '';
  for (;;) {
    const st = await ident.page.evaluate(DRAIN_SRC).catch(() => ({ gone: true }));
    if (st.gone) return { status: 502, text: 'page navigated away' };
    if (st.status) {
      acc += (st.chunks || []).join('');
      if (st.status !== 200) return { status: st.status, text: (st.err || acc).slice(0, 20000) };
      if (acc.length || st.done) return { status: 200, stream: true, ident, first: acc, done: st.done };
    }
    if (Date.now() > deadline) return { status: 504, text: 'no first chunk' };
    await sleep(CFG.pollMs);
  }
}

async function drain(ident) {
  const st = await ident.page.evaluate(DRAIN_SRC).catch(() => ({ gone: true }));
  if (st.gone) return { gone: true };
  return st;
}

async function abortStream(ident) {
  await ident.page.evaluate(() => {
    const s = window.__vn;
    if (!s) return;
    s.aborted = true;
    try { s.reader && s.reader.cancel(); } catch {}
  }).catch(() => {});
}

// ─── guest auth resolution ───────────────────────────────────────────────────
const TOKEN_RE = /^[A-Za-z0-9._~+/-]{24,}$/;
const KEYISH_RE = /key|token|jwt|auth|guest|session|anon|bearer/i;

function tokenCandidates(entries) {
  const out = new Set();
  const push = (v) => {
    if (typeof v !== 'string') return;
    const t = v.replace(/^Bearer\s+/i, '').trim();
    if (TOKEN_RE.test(t)) out.add(t);
  };
  for (const { v } of entries) {
    push(v);
    try {
      const walk = (node, depth) => {
        if (depth > 4 || !node) return;
        if (typeof node === 'string') return push(node);
        if (typeof node === 'object') for (const val of Object.values(node)) walk(val, depth + 1);
      };
      walk(JSON.parse(v), 0);
    } catch {}
  }
  return [...out].slice(0, 40);
}

// A 200 here is not proof of a valid credential, so the first real chat call
// still invalidates on 401 and forces rediscovery.
async function probe(ident, token) {
  const out = await pageFetch(ident, `${CFG.apiPath}/models?type=text`);
  if (out.status === 200) return { ok: true, cookieMode: !token, status: out.status };
  if (!token) return { ok: false, status: out.status, text: (out.text || '').slice(0, 120) };
  const hdr = await ident.page.evaluate(async (p, t) => {
    try {
      const r = await fetch(p, {
        credentials: 'include',
        headers: { accept: 'application/json', authorization: `Bearer ${t}` },
      });
      return r.status;
    } catch { return 0; }
  }, `${CFG.apiPath}/models?type=text`, token).catch(() => 0);
  return { ok: hdr === 200, cookieMode: false };
}

async function discoverAuth(ident) {
  if (CFG.key) return { token: CFG.key, source: 'env' };

  const entries = await ident.page.evaluate(() => {
    const out = [];
    const scan = (store, tag) => {
      try {
        for (let i = 0; i < store.length; i++) {
          const k = store.key(i);
          if (!k) continue;
          out.push({ tag, k, v: (store.getItem(k) ?? '').slice(0, 6000) });
        }
      } catch {}
    };
    scan(localStorage, 'ls');
    scan(sessionStorage, 'ss');
    out.push({ tag: 'cookie', k: 'document.cookie', v: document.cookie.slice(0, 6000) });
    return out;
  }).catch(() => []);

  const jar = await ident.page.cookies().catch(() => []);
  for (const c of jar) entries.push({ tag: 'httpOnly', k: c.name, v: c.value });
  ident.cookieNames = jar.map((c) => c.name);

  // cookie-only mode first: the anonymous app may never send a bearer at all
  const bare = await probe(ident, null);
  dbg(`identity #${ident.id}: cookie probe ok=${bare.ok} status=${bare.status ?? '?'} text=${(bare.text||'').slice(0,80)} cookies=${ident.cookieNames.join(',')}`);
  if (bare.ok) {
    dbg(`identity #${ident.id}: cookie-only auth accepted`);
    return { token: '', source: 'cookies' };
  }

  const named = entries.filter((e) => KEYISH_RE.test(e.k) || KEYISH_RE.test(e.v.slice(0, 24)));
  dbg(`identity #${ident.id}: ${entries.length} storage entries, ${named.length} token-shaped`);

  for (const token of tokenCandidates(named.length ? named : entries)) {
    const r = await probe(ident, token);
    if (r.ok) {
      dbg(`identity #${ident.id}: accepted credential (${token.slice(0, 12)}...)`);
      return { token, source: 'discovered' };
    }
  }

  const MINT = [
    ['POST', '/api/v1/api_keys', {}],
    ['POST', '/api/auth/guest', {}],
    ['GET', '/api/auth/guest', null],
    ['POST', '/api/guest/key', {}],
  ];
  for (const [method, path, body] of MINT) {
    const token = await ident.page.evaluate(async (m, p, b) => {
      try {
        const r = await fetch(p, {
          method: m,
          credentials: 'include',
          headers: b ? { 'content-type': 'application/json' } : {},
          body: b ? JSON.stringify(b) : undefined,
        });
        if (!r.ok) return null;
        const text = await r.text();
        const found = text.match(/"(?:apiKey|api_key|key|token|jwt)"\s*:\s*"([^"]{24,})"/);
        return found ? found[1] : null;
      } catch { return null; }
    }, method, path, body).catch(() => null);
    if (!token) continue;
    const r = await probe(ident, token);
    if (r.ok) {
      dbg(`identity #${ident.id}: minted via ${method} ${path}`);
      return { token, source: `mint:${path}` };
    }
  }

  return null;
}

async function authFor(ident) {
  // UI path: no credential needed, the page session is the auth
  return { token: '', source: 'ui' };
}

// ─── pool ────────────────────────────────────────────────────────────────────
class IdentityPool {
  constructor() {
    this.browser = null;
    this.idle = [];
    this.live = new Set();
    this.waiters = [];
    this.seq = 0;
    this.rotations = 0;
    this.served = 0;
    this.closed = false;
    this.launchPromise = null;
  }

  async launch() {
    if (this.browser) return this.browser;
    if (this.launchPromise) return this.launchPromise;
    this.launchPromise = (async () => {
      const { default: puppeteer } = await import('puppeteer');
      const browser = await puppeteer.launch({
        headless: true,
        executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || undefined,
        args: [
          '--no-sandbox',
          '--disable-setuid-sandbox',
          '--disable-dev-shm-usage',
          '--disable-blink-features=AutomationControlled',
        ],
      });
      this.browser = browser;
      browser.on('disconnected', () => {
        this.browser = null;
        if (!this.closed) setTimeout(() => this.refill(), 1000);
      });
      return browser;
    })().finally(() => { this.launchPromise = null; });
    return this.launchPromise;
  }

  async start() {
    await this.launch();
    const warm = Array.from({ length: CFG.pool }, () =>
      this.spawn().then((id) => this.idle.push(id)).catch((e) => dbg(`warm spawn failed: ${e.message}`)));
    await Promise.all(warm);
  }

  async spawn() {
    if (this.live.size >= CFG.pool * 2) throw new Error('pool saturated');
    const browser = await this.launch();
    const seed = crypto.randomBytes(4).readUInt32LE(0);
    const proxy = CFG.proxies.length ? pick(CFG.proxies, this.seq) : null;

    let ctx;
    try { ctx = await browser.createBrowserContext(proxy ? { proxyServer: proxy } : {}); }
    catch { ctx = await browser.createBrowserContext(); }

    const page = await ctx.newPage();
    const ua = pick(UA_POOL, seed);
    const ident = { id: ++this.seq, ctx, page, seed, uses: 0, busy: false, born: Date.now(), proxy, ua, auth: null, cookieNames: [] };

    await page.evaluateOnNewDocument(fpScript(seed, ua));
    await page.setUserAgent(ua);
    await page.setViewport({ width: 1280 + (seed % 160), height: 800 + (seed % 120) });
    await page.setExtraHTTPHeaders({ 'Accept-Language': 'en-US,en;q=0.9' });
    try { await page.emulateTimezone(pick(TZ_POOL, seed)); } catch {}

    try {
      await page.goto('https://venice.ai/chat/classic', { waitUntil: 'domcontentloaded', timeout: 30000 });
      for (let i = 0; i < 3 && isChallenge(await page.content().catch(() => '')); i++) await sleep(2000);
      await sleep(600 + (seed % 1400));
      const u = page.url();
      dbg(`#${ident.id} landed on ${u}`);
    } catch (err) { dbg(`warm-up failed on #${ident.id}: ${err.message}`); }

    this.live.add(ident);
    return ident;
  }

  async recyclePage(ident) { return recycleIdentityPage(ident); }

  stale(ident) { return Date.now() - ident.born > CFG.recycleMs; }

  async acquire(deadline) {
    const take = () => {
      while (this.idle.length) {
        const id = this.idle.pop();
        if (this.stale(id)) { this.discard(id); continue; }
        id.busy = true;
        return id;
      }
      return null;
    };

    const hit = take();
    if (hit) return hit;
    if (this.live.size < CFG.pool) {
      const id = await this.spawn();
      id.busy = true;
      return id;
    }

    const wait = Math.max(1000, deadline - Date.now());
    return new Promise((resolve, reject) => {
      const waiter = { done: false, deliver: null };
      const timer = setTimeout(() => {
        if (waiter.done) return;
        waiter.done = true;
        this.waiters = this.waiters.filter((w) => w !== waiter);
        // No hard cap — keep waiting for an identity instead of failing
        this.waiters = this.waiters.filter((w) => w !== waiter);
        // retry acquire after a short pause
        setTimeout(() => this.acquire(Date.now() + 30000).then(resolve).catch(reject), 2000);
      }, wait);
      waiter.deliver = (id) => {
        if (waiter.done) return;
        waiter.done = true;
        clearTimeout(timer);
        resolve(id);
      };
      this.waiters.push(waiter);
    });
  }

  release(ident) {
    ident.busy = false;
    if (this.stale(ident)) return this.discard(ident);
    const w = this.waiters.shift();
    if (w) return w.deliver(ident);
    this.idle.push(ident);
  }

  discard(ident) {
    if (!this.live.has(ident)) return;
    this.live.delete(ident);
    this.rotations++;
    log(`#${ident.id} discarded (uses=${ident.uses}) — next identity gets fresh quota`);
    ident.ctx.close().catch(() => {});
    if (!this.closed) this.refill();
  }

  refill() {
    if (this.closed) return;
    // Cap concurrent Chromium instances. On Termux extra browsers cause
    // page-load timeouts and identity thrash.
    const target = Math.min(CFG.pool, process.platform === 'android' ? 1 : CFG.pool);
    while (this.live.size + this.idle.length < target && this.live.size < target) {
      this.spawn().then((id) => {
        const w = this.waiters.shift();
        if (w) w.deliver(id); else this.idle.push(id);
      }).catch(() => {});
      break; // one at a time
    }
  }

  stats() {
    return {
      live: this.live.size,
      idle: this.idle.length,
      waiting: this.waiters.length,
      rotations: this.rotations,
      served: this.served,
      learnedCap: 'none',
      pool: CFG.pool,
      proxies: CFG.proxies.length,
    };
  }

  async close() {
    this.closed = true;
    for (const id of [...this.live]) { try { await id.ctx.close(); } catch {} }
    if (this.browser) { try { await this.browser.close(); } catch {} }
  }
}

// Soft-failure retry: open a fresh page in the SAME browser context, so the
// browser stays warm and cookies/fingerprint carry over. No new browser launch.
export async function recycleIdentityPage(ident) {
  const old = ident.page;
  if (old) { try { await old.close(); } catch {} }
  if (!ident.ctx || typeof ident.ctx.newPage !== 'function') {
    throw new Error(`identity #${ident.id} has no browser context for page reuse`);
  }
  const page = await ident.ctx.newPage();
  const seed = Number.isFinite(Number(ident.seed)) ? Number(ident.seed) : 1;
  const ua = ident.ua || pick(UA_POOL, seed);
  await page.evaluateOnNewDocument(fpScript(seed, ua));
  await page.setUserAgent(ua);
  await page.setViewport({ width: 1280 + (seed % 160), height: 800 + (seed % 120) });
  await page.setExtraHTTPHeaders({ 'Accept-Language': 'en-US,en;q=0.9' });
  try { await page.emulateTimezone(pick(TZ_POOL, seed)); } catch {}
  ident.page = page;
  try {
    await page.goto('https://venice.ai/chat/classic', { waitUntil: 'domcontentloaded', timeout: 30000 });
    for (let i = 0; i < 3 && isChallenge(await page.content().catch(() => '')); i++) await sleep(2000);
    await sleep(600 + (seed % 1400));
    dbg(`#${ident.id} new page in same browser landed on ${page.url()}`);
  } catch (err) { dbg(`new page warm-up failed on #${ident.id}: ${err.message}`); }
  return ident;
}

const pool = new IdentityPool();

// ─── venice calls ────────────────────────────────────────────────────────────
const OUTERFACE_URL = 'https://outerface.venice.ai/api/inference/model_router_v3';
const chatApiUrl = () => `${CFG.base}${CFG.apiPath}/chat/completions`;
const VENICE_GUEST_ID = Object.fromEntries(VENICE_GUEST_MODEL_DEFS.map((d) => [d.family, d.id]));

export async function chatOnce(ident, { messages, prompt, model, replyWaitMs }) {
  // Prefer a direct API call from the page context (has cookies, no CORS).
  // Fall back to the UI path only if the API call fails.
  const payload = {
    model: model || VENICE_GUEST_ID.deepseek,
    messages: messages && messages.length ? messages : [{ role: 'user', content: prompt || '' }],
    stream: false,
  };

  // 1) outerface endpoint the frontend calls (browser fetch, page cookies)
  const outerface = await retryWithBackoff(async () => ident.page.evaluate(async (msgs) => {
    try {
      const r = await fetch('https://outerface.venice.ai/api/inference/model_router_v3', {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          text: msgs.map(m => m.content).join('\n'),
          has_image: false,
          messages: msgs.map(m => ({ role: m.role || 'user', content: m.content })),
          tokenCount: 0,
          image_source: 'NONE'
        })
      });
      const text = await r.text();
      return { status: r.status, text: text.slice(0, 20000) };
    } catch (e) {
      return { status: 0, text: `page-fetch: ${e && e.message ? e.message : e}` };
    }
  }, payload.messages).catch((e) => ({ status: 0, text: `page-eval: ${e && e.message ? e.message : e}` })), {
    tries: 2,
    baseMs: 800,
    sleepFn: sleep,
    onFailure: (attempt, r) => log(`#${ident.id} ${describeFailure({ label: `outerface fetch attempt ${attempt}/2`, url: OUTERFACE_URL, status: r.status, body: r.text })}`),
  });
  const ofRes = outerface.res;
  if (ofRes.status === 200) {
    const reply = parseCompletion(ofRes.text);
    if (reply) return { status: 200, text: reply };
    log(`#${ident.id} ${describeFailure({ label: 'outerface returned no completion content', url: OUTERFACE_URL, status: ofRes.status, body: ofRes.text, note: 'router/error/empty JSON rejected' })}`);
  } else if (!isRetryableStatus(ofRes.status)) {
    log(`#${ident.id} ${describeFailure({ label: 'outerface fetch', url: OUTERFACE_URL, status: ofRes.status, body: ofRes.text })}`);
  }

  // 2) /api/v1/chat/completions through pageFetch, with retry/backoff/logging
  const api = await apiCompletionWithRetry({
    url: chatApiUrl(),
    id: ident.id,
    log,
    tries: 3,
    baseMs: 600,
    sleepFn: sleep,
    fetchOnce: () => pageFetch(ident, `${CFG.apiPath}/chat/completions`, { method: 'POST', body: payload }),
  });
  if (api.status === 200 && api.text) return { status: 200, text: api.text };

  // 3) UI path — submit in the page and read the reply back from the DOM
  // or from conversation API responses captured from the page's own fetch.
  const text = prompt || (messages || []).filter(m => m.role === 'user').map(m => m.content).join('\n').slice(0, 4000);
  if (!text) return { status: 400, text: 'empty prompt' };
  const page = ident.page;
  if (!page.url().includes('/chat')) {
    await page.goto('https://venice.ai/chat/classic', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
    await sleep(2000);
  }
  // Wait for the composer. Current Venice renders a ProseMirror/TipTap
  // contenteditable editor; older pages used a textarea. Accept either.
  const hasBox = await page.waitForSelector('textarea[placeholder], [contenteditable=true], .ProseMirror, textarea', { timeout: 15000 }).catch(() => null);
  if (!hasBox) {
    const dom = await page.evaluate(() => document.body ? document.body.innerText : '').catch(() => '');
    log('#' + ident.id + ' ' + describeFailure({ label: 'UI composer lookup', url: page.url(), status: 502, body: dom, note: 'no textarea or contenteditable composer found' }));
    log('#' + ident.id + ' last DOM text after submit: ' + JSON.stringify(String(dom).slice(0, 1200)));
    return { status: 502, text: 'composer not found' };
  }
  // Record the page's own fetch responses after submit so a conversation
  // API reply can be read even if the DOM text is hard to parse.
  await page.evaluate(() => {
    window.__vnCap = [];
    if (!window.__vnCapPatched) {
      window.__vnCapPatched = true;
      const orig = window.fetch;
      window.fetch = async (...args) => {
        const r = await orig.apply(this, args);
        try {
          const u = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url) || '';
          if (u && !/model_router/.test(u)) {
            r.clone().text().then((t) => window.__vnCap.push({ url: u, status: r.status, text: (t || '').slice(0, 20000) })).catch(() => {});
          }
        } catch {}
        return r;
      };
    }
  }).catch(() => {});

  // Composer input: current Venice uses a ProseMirror/TipTap contenteditable
  // (React state only follows real input events), older builds use a textarea.
  // Type with the keyboard first, verify the text landed, then fall back to the
  // native value setter / execCommand insertText.
  const COMPOSER_SEL = 'textarea[placeholder], [contenteditable=true], .ProseMirror, textarea';
  const readComposer = async () => String(await page.evaluate(() => {
    const el = document.querySelector('textarea[placeholder], [contenteditable=true], .ProseMirror, textarea');
    if (!el) return '';
    return 'value' in el ? el.value : (el.innerText || el.textContent || '');
  }).catch(() => '') || '');
  const fillComposer = async (t) => {
    const focused = await page.evaluate(() => {
      const el = document.querySelector('textarea[placeholder], [contenteditable=true], .ProseMirror, textarea');
      if (!el) return false;
      el.focus();
      if ('value' in el) el.value = '';
      else {
        const range = document.createRange();
        range.selectNodeContents(el);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
      }
      return true;
    }).catch(() => false);
    if (focused) {
      try { await page.type(COMPOSER_SEL, t); }
      catch {
        try { await page.keyboard.type(t); }
        catch { await page.keyboard.insertText(t).catch(() => {}); }
      }
    }
    const want = t.slice(0, 40);
    if ((await readComposer()).includes(want)) return true;
    return await page.evaluate((text) => {
      const el = document.querySelector('textarea[placeholder], [contenteditable=true], .ProseMirror, textarea');
      if (!el) return false;
      el.focus();
      if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
        const proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
        const desc = Object.getOwnPropertyDescriptor(proto, 'value');
        if (typeof proto.set === 'function') proto.set.call(el, text);
        else if (desc && desc.set) desc.set.call(el, text);
        else el.value = text;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return el.value.includes(text.slice(0, 40));
      }
      const sel = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(el);
      sel.removeAllRanges();
      sel.addRange(range);
      let inserted = false;
      try { inserted = document.execCommand('insertText', false, text); } catch { inserted = false; }
      if (!inserted) {
        el.textContent = text;
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }
      return (el.innerText || el.textContent || '').includes(text.slice(0, 40));
    }, text).catch(() => false);
  };
  await fillComposer(text);
  await sleep(400);
  let enabled = false;
  for (let i = 0; i < 12 && !enabled; i++) {
    enabled = await page.evaluate(() => {
      const btn = document.querySelector('button[aria-label="Submit chat"], button[aria-label*="Send" i], button[type="submit"]');
      return btn && !btn.disabled;
    }).catch(() => false);
    if (!enabled) await sleep(250);
  }
  if (!enabled && (await readComposer()).includes(text.slice(0, 40))) {
    // Unlabelled/icon-only submit control: the prompt is in the box, Enter sends.
    dbg('#' + ident.id + ' submit button not found, relying on Enter');
    enabled = true;
  }
  if (!enabled) {
    const dom = await page.evaluate(() => document.body ? document.body.innerText : '').catch(() => '');
    log('#' + ident.id + ' ' + describeFailure({ label: 'UI submit (composer not filled)', url: page.url(), status: 502, body: dom }));
    log('#' + ident.id + ' last DOM text after submit: ' + JSON.stringify(String(dom).slice(0, 1200)));
    return { status: 502, text: 'composer not filled' };
  }
  // Click submit, retry once on network error before giving up
  let clicked = false;
  for (let attempt = 0; attempt < 2 && !clicked; attempt++) {
    clicked = await page.evaluate(() => {
      const btn = document.querySelector('button[aria-label="Submit chat"], button[aria-label*="Send" i], button[type="submit"]');
      if (btn && !btn.disabled) { btn.click(); return true; }
      return false;
    }).catch(() => false);
    if (!clicked) {
      await page.keyboard.press('Enter').catch(() => {});
      clicked = true; // Enter counts as an attempt
    }
    if (attempt === 0) {
      await sleep(1500);
      const body = String(await page.evaluate(() => document.body ? document.body.innerText : '').catch(() => '') || '');
      if (/couldn't be sent|check your signal|network error/i.test(body)) {
        log('#' + ident.id + ' network error on submit, retrying');
        // Clear and re-type
        await fillComposer(text);
        await sleep(500);
        clicked = false;
      } else {
        break;
      }
    }
  }
  const submitVia = 'click';
  log(`#${ident.id} submitted url=${page.url()} via=${submitVia}`);
  dbg(`#${ident.id} submitted`);

  // Wait for the streaming reply to settle, then read it from the DOM or from
  // a captured conversation API response. Failures log URL/status/body + DOM.
  const ui = await waitForUiReply({
    promptText: text,
    pageUrl: page.url(),
    submitVia,
    id: ident.id,
    log,
    maxMs: Number.isFinite(Number(replyWaitMs)) && Number(replyWaitMs) > 0 ? Number(replyWaitMs) : CFG.replyWaitMs,
    stableMs: 2000,
    idleStableMs: 4000,
    sleepFn: sleep,
    takeSnapshot: async () => {
      const snap = await page.evaluate(() => {
        const bodyText = document.body ? document.body.innerText : '';
        const stop = !!document.querySelector('button[aria-label*="Stop" i], button[data-testid*="stop" i]');
        const submit = document.querySelector('button[aria-label="Submit chat"]');
        return { bodyText, stopVisible: stop, submitDisabled: submit ? submit.disabled === true : null };
      }).catch(() => ({ bodyText: '', stopVisible: false, submitDisabled: null }));
      let apiReply = '';
      try {
        const cap = await page.evaluate(() => window.__vnCap || []);
        for (let i = (cap || []).length - 1; i >= 0; i--) {
          const c = cap[i];
          if (!c || c.status !== 200) continue;
          const txt = parseCompletion(c.text);
          if (txt && txt !== text) { apiReply = txt; break; }
        }
      } catch {}
      return { ...snap, apiReply };
    },
  });
  if (ui.status === 200) return { status: 200, text: ui.text };
  return { status: ui.status, text: ui.text };
}

export async function complete(ident, req) {
  const out = await chatOnce(ident, req);
  if (out.status !== 200) return out;
  const reply = parseCompletion(out.text);
  if (!reply) {
    log(`#${ident.id} reply rejected: router/error/empty payload is not a model answer`);
    return { status: 502, text: 'response was not a model reply' };
  }
  return { status: 200, text: reply };
}

// ─── models ──────────────────────────────────────────────────────────────────
const FALLBACK_MODELS = [
  VENICE_GUEST_ID.deepseek,
  VENICE_GUEST_ID.venice,
  'glm-5-3-flash-uncensored',
  VENICE_GUEST_ID.glm,
  'deepseek-v4-1-flash',
  'qwen3-8-max',
];
let modelCache = { at: 0, ids: [] };
let modelCursor = 0;

async function refreshModels() {
  if (Date.now() - modelCache.at < 10 * 60 * 1000 && modelCache.ids.length) return modelCache.ids;
  if (pool.stats().live === 0) return modelCache.ids.length ? modelCache.ids : FALLBACK_MODELS;
  const out = await runWithIdentity(async (ident) => {
    const auth = await authFor(ident);
    if (!auth) return { status: 401, text: 'no auth' };
    const res = await pageFetch(ident, `${CFG.apiPath}/models?type=text`);
    if (res.status !== 200) return res;
    try {
      const data = JSON.parse(res.text);
      const ids = (data?.data ?? data?.models ?? []).map((m) => m?.id ?? m?.name).filter(Boolean);
      return { status: 200, text: 'ok', ids };
    } catch { return { status: 502, text: 'bad model list' }; }
  }).catch((e) => ({ status: 500, text: e.message }));

  if (out?.out?.ids?.length) modelCache = { at: Date.now(), ids: out.out.ids };
  if (out?.ident) pool.release(out.ident);
  return modelCache.ids;
}

async function models() {
  const live = await refreshModels();
  if (live.length) return live;
  if (!modelCache.ids.length) modelCache = { at: Date.now(), ids: FALLBACK_MODELS };
  return modelCache.ids;
}

function nextModel(current) {
  const list = modelCache.ids.length ? modelCache.ids : FALLBACK_MODELS;
  modelCursor = (modelCursor + 1) % list.length;
  const next = list[modelCursor];
  return next === current ? list[(modelCursor + 1) % list.length] : next;
}

// ─── retry wrapper ───────────────────────────────────────────────────────────
// Returns { out, ident } on success WITHOUT releasing the identity; the caller
// releases or discards it. Throws CapExhausted when the pool gives out.
export async function runWithIdentity(fn, deadlineOverride, poolImpl = pool) {
  const deadline = deadlineOverride ?? Date.now() + CFG.maxWait;
  const maxAttempts = Math.max(1, Number(CFG.maxRotations) || 3);
  let attempts = 0;
  let model = null;
  let lastOut = null;
  let lastReason = '';
  let lastIdent = null;
  let heldIdent = null;

  const releaseHeld = () => {
    if (!heldIdent) return;
    try { poolImpl.release(heldIdent); } catch { /* best effort */ }
    heldIdent = null;
  };
  const gaveUp = (reason) => {
    releaseHeld();
    const out = lastOut ?? { status: 504, text: reason || 'no reply before deadline' };
    const why = reason || lastReason || out.text || 'no reply';
    log(`venice call gave up after ${attempts} attempts: ${why}`);
    return { out, ident: lastIdent, attempts, failed: true, lastReason: why };
  };

  for (;;) {
    if (Date.now() > deadline) return gaveUp(lastReason || 'no reply before deadline');
    if (attempts >= maxAttempts) return gaveUp(lastReason || `attempt cap ${maxAttempts} reached`);

    let ident;
    if (heldIdent) {
      ident = heldIdent;
      heldIdent = null;
    } else {
      try {
        ident = await poolImpl.acquire(deadline);
      } catch (err) {
        const msg = String(err?.message ?? err);
        lastReason = msg;
        if (!lastOut) lastOut = { status: 504, text: msg };
        return gaveUp(msg);
      }
    }
    attempts++;
    lastIdent = ident;
    dbg(`#${ident.id} acquired (uses=${ident.uses})`);
    // Give each attempt min(replyWaitMs, time left) so a slow reply is not
    // cut early when the overall request deadline still has time.
    const remaining = Math.max(0, deadline - Date.now());
    const attemptBudget = Math.min(CFG.replyWaitMs, remaining);
    let outcome = 'fail';
    let out = null;

    try {
      out = await fn(ident, model, attemptBudget);
      model = out?.model ?? model;
      const text = typeof out?.text === 'string' ? out.text : '';
      const ok = out?.status === 200 && (out?.stream === true || text.trim().length > 0);

      if (isChallenge(out)) outcome = 'challenge';
      else if (isHardCap(out)) outcome = 'cap';
      else if (isAuth(out)) { ident.auth = null; outcome = 'auth'; }
      else if (isBurst(out)) outcome = 'burst';
      else if (isModelErr(out)) outcome = 'model';
      else if (!ok) outcome = 'fail';
      else {
        ident.uses++;
        poolImpl.served++;
        noteClean(ident.uses);
        return { out, ident, attempts, failed: false };
      }
    } catch (err) {
      dbg(`#${ident.id} threw at ${ident.uses} uses: ${textOf(err).slice(0, 160)}`);
      if (isHardCap(err)) noteHardCap(ident.uses + 1);
      out = { status: 502, text: String(err?.message ?? err) };
      outcome = 'fail';
    }

    const outStatus = Number(out?.status || 0);
    const outText = typeof out?.text === 'string' ? out.text.trim() : '';
    lastOut = {
      ...(out && typeof out === 'object' ? out : {}),
      status: outStatus && outStatus !== 200 ? outStatus : 502,
      text: outText || (outcome === 'fail' ? 'no reply' : outcome),
    };
    lastReason = `${lastOut.status}: ${lastOut.text}`.slice(0, 240);
    const isLast = attempts >= maxAttempts || Date.now() > deadline;

    switch (outcome) {
      case 'cap':
        // Real guest cap — lower the learned ceiling and rotate to a fresh identity
        noteHardCap(ident.uses + 1);
        poolImpl.discard(ident);
        lastIdent = null;
        break;
      case 'burst':
        noteBurst();
        if ((ident.bursts = (ident.bursts ?? 0) + 1) <= CFG.maxBurst) {
          if (!isLast) await sleep(CFG.burstBackoff * ident.bursts);
          poolImpl.release(ident);
        } else {
          ident.bursts = 0;
          poolImpl.discard(ident);
        }
        lastIdent = null;
        break;
      case 'model':
        if ((ident.modelTries = (ident.modelTries ?? 0) + 1) <= CFG.maxModelTries) {
          poolImpl.release(ident);
        } else {
          ident.modelTries = 0;
          poolImpl.discard(ident);
          modelCache.at = 0;
        }
        lastIdent = null;
        break;
      case 'fail':
        // Soft failure (no reply yet, slow stream, composer missing). Reuse
        // the same browser and open a new page there for the retry. On the
        // last attempt just release the identity.
        if (isLast) {
          poolImpl.release(ident);
          lastIdent = null;
        } else {
          try {
            if (typeof poolImpl.recyclePage === 'function') await poolImpl.recyclePage(ident);
            else await recycleIdentityPage(ident);
            heldIdent = ident;
            lastIdent = null;
            if (attempts === 1) log(`second attempt in same browser id=${ident.id}`);
            else log(`attempt ${attempts + 1} in same browser id=${ident.id}`);
          } catch (err) {
            dbg(`#${ident.id} page recycle failed: ${textOf(err).slice(0, 160)}`);
            poolImpl.discard(ident);
            lastIdent = null;
          }
        }
        break;
      default:
        // Challenge/auth/other: rotate to a fresh identity.
        if (isLast) poolImpl.release(ident);
        else poolImpl.discard(ident);
        lastIdent = null;
    }
  }
}

// ─── http ────────────────────────────────────────────────────────────────────
function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) });
  res.end(body);
}

function authorized(req) {
  if (!CFG.token) return true;
  const h = req.headers.authorization ?? '';
  const t = h.replace(/^Bearer\s+/i, '').trim() || (req.headers['x-local-token'] ?? '');
  if (t.length !== CFG.token.length) return false;
  return crypto.timingSafeEqual(Buffer.from(t), Buffer.from(CFG.token));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > CFG.maxBody) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch { reject(new Error('invalid json')); }
    });
    req.on('error', reject);
  });
}

const toPrompt = (messages = []) =>
  messages
    .map((m) => (m.role === 'system' ? `System: ${m.content}` : m.role === 'assistant' ? `Assistant: ${m.content}` : m.content))
    .join('\n\n');

function sseText(chunk) {
  if (!chunk) return '';
  let out = '';
  for (const line of chunk.split('\n')) {
    const t = line.trim();
    if (!t.startsWith('data:')) continue;
    const payload = t.slice(5).trim();
    if (!payload || payload === '[DONE]') continue;
    try {
      const j = JSON.parse(payload);
      out += j?.choices?.[0]?.delta?.content ?? j?.choices?.[0]?.text ?? j?.text ?? '';
    } catch {}
  }
  return out;
}

function startSse(res) {
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
}

async function streamBody(res, ident, first, onText, deadline = 0) {
  let closed = false;
  res.on('close', () => { closed = true; });

  let carry = first;
  if (carry) onText(sseText(carry));

  let idle = Date.now();
  for (;;) {
    if (closed) { await abortStream(ident); return 'aborted'; }
    if (deadline && Date.now() > deadline) { await abortStream(ident); return 'request deadline passed'; }
    const st = await drain(ident);
    if (st.gone) return 'gone';
    if (st.chunks?.length) {
      idle = Date.now();
      for (const c of st.chunks) onText(sseText(c));
    }
    if (st.done) return 'done';
    if (Date.now() - idle > CFG.firstChunkMs) { await abortStream(ident); return 'stalled'; }
    await sleep(CFG.pollMs);
  }
}

function failureStatus(run) {
  const st = Number(run?.out?.status || 0);
  return st >= 300 && st <= 599 ? st : 502;
}

function failureBody(run, label = 'venice call failed') {
  const outText = typeof run?.out?.text === 'string' ? run.out.text.trim() : '';
  const lastReason = run?.lastReason || outText || 'no reply';
  return {
    error: {
      message: `${label}: ${lastReason}`,
      attempts: run?.attempts ?? 0,
      lastReason,
    },
  };
}

function catchFailure(err) {
  const msg = String(err?.message ?? err);
  return { out: { status: 502, text: msg }, failed: true, attempts: 0, lastReason: msg, ident: null };
}

export async function handleNative(req, res, deps = {}) {
  const runWith = deps.runWithIdentity ?? runWithIdentity;
  const poolRef = deps.pool ?? pool;
  const modelsFn = deps.models ?? models;
  const body = await readBody(req);
  const prompt = body.prompt ?? toPrompt(body.messages);
  if (!prompt) return json(res, 400, { error: 'prompt required' });
  const messages = body.messages ?? [{ role: 'user', content: prompt }];
  const model = body.model ?? (await modelsFn())[0];
  const stream = body.stream === true;
  const responseDeadline = Date.now() + CFG.requestTimeoutMs;

  if (!stream) {
    let run;
    try {
      run = await runWith((ident, m, budget) => complete(ident, { messages, prompt, model: m ?? model, replyWaitMs: budget }), responseDeadline);
    } catch (err) { run = catchFailure(err); }
    if (run.ident) poolRef.release(run.ident);
    const text = typeof run.out?.text === 'string' ? run.out.text : '';
    if (run.failed || run.out?.status !== 200 || !text.trim()) {
      return json(res, failureStatus(run), failureBody(run));
    }
    return json(res, 200, { text, model });
  }

  let run;
  try {
    run = await runWith(async (ident, m, budget) => {
      const auth = await authFor(ident);
      if (!auth) return { status: 401, text: 'no guest credential resolved' };
      const out = await openStream(ident, { model: m ?? model, messages, prompt, stream: true, temperature: 0.9 }, budget);
      return out.status === 401 || out.status === 403 ? ((ident.auth = null), out) : out;
    }, responseDeadline);
  } catch (err) {
    return json(res, 502, failureBody(catchFailure(err)));
  }
  if (run.failed || !(run.out?.status === 200 && run.out?.stream === true)) {
    if (run.ident) poolRef.release(run.ident);
    return json(res, failureStatus(run), failureBody(run));
  }

  startSse(res);
  const how = await streamBody(res, run.ident, run.out.first, (t) => {
    if (t) res.write(`data: ${JSON.stringify({ text: t })}\n\n`);
  }, responseDeadline);
  if (how === 'done') { poolRef.release(run.ident); }
  else if (how === 'aborted') { poolRef.discard(run.ident); return; }
  else { poolRef.discard(run.ident); res.write(`data: ${JSON.stringify({ error: how })}\n\n`); }
  res.write('data: [DONE]\n\n');
  res.end();
}

export async function handleOpenAI(req, res, deps = {}) {
  const runWith = deps.runWithIdentity ?? runWithIdentity;
  const poolRef = deps.pool ?? pool;
  const modelsFn = deps.models ?? models;
  const body = await readBody(req);
  const messages = body.messages ?? [];
  const prompt = toPrompt(messages);
  if (!prompt) return json(res, 400, { error: { message: 'messages required' } });
  const model = body.model ?? (await modelsFn())[0];
  const stream = body.stream === true;
  const responseDeadline = Date.now() + CFG.requestTimeoutMs;

  if (!stream) {
    let run;
    try {
      run = await runWith((ident, m, budget) => complete(ident, { messages, prompt, model: m ?? model, replyWaitMs: budget }), responseDeadline);
    } catch (err) { run = catchFailure(err); }
    if (run.ident) poolRef.release(run.ident);
    const text = typeof run.out?.text === 'string' ? run.out.text : '';
    if (run.failed || run.out?.status !== 200 || !text.trim()) {
      return json(res, failureStatus(run), failureBody(run));
    }
    return json(res, 200, {
      id: `chatcmpl-${crypto.randomBytes(8).toString('hex')}`,
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model,
      choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
    });
  }

  let run;
  try {
    run = await runWith(async (ident, m, budget) => {
      const auth = await authFor(ident);
      if (!auth) return { status: 401, text: 'no guest credential resolved' };
      const out = await openStream(ident, { model: m ?? model, messages, prompt, stream: true, temperature: 0.9 }, budget);
      return out.status === 401 || out.status === 403 ? ((ident.auth = null), out) : out;
    }, responseDeadline);
  } catch (err) {
    return json(res, 502, failureBody(catchFailure(err)));
  }
  if (run.failed || !(run.out?.status === 200 && run.out?.stream === true)) {
    if (run.ident) poolRef.release(run.ident);
    return json(res, failureStatus(run), failureBody(run));
  }

  startSse(res);
  const id = `chatcmpl-${crypto.randomBytes(8).toString('hex')}`;
  const frame = (delta, extra = {}) =>
    res.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model, choices: [{ index: 0, delta, ...extra }] })}\n\n`);

  frame({ role: 'assistant', content: '' });
  const how = await streamBody(res, run.ident, run.out.first, (t) => { if (t) frame({ content: t }); }, responseDeadline);
  if (how === 'done') poolRef.release(run.ident);
  else if (how === 'aborted') { poolRef.discard(run.ident); return; }
  else { poolRef.discard(run.ident); res.write(`data: ${JSON.stringify({ error: { message: how } })}\n\n`); }
  res.write('data: [DONE]\n\n');
  res.end();
}

// Last real selftest verdict: null = unknown, true = ok, false = failed.
// /health reports the browser as ok only when the last selftest passed or a
// real browser launch check succeeds.
let lastSelftestOutcome = null;
let lastBrowserCheck = 'unavailable';

export function resetRunnerHealthState() {
  lastSelftestOutcome = null;
  lastBrowserCheck = 'unavailable';
}

export function runnerSelftestState() {
  return lastSelftestOutcome === null ? null : lastSelftestOutcome ? 'ok' : 'failed';
}

export async function resolveRunnerBrowserState(deps = {}) {
  const selftest = deps.lastSelftest !== undefined ? deps.lastSelftest : lastSelftestOutcome;
  if (selftest === false) return 'unavailable';
  if (selftest === true) return 'ok';
  if (deps.browser === 'ok' || deps.browser === 'unavailable') return deps.browser;
  const check = typeof deps.checkBrowser === 'function'
    ? deps.checkBrowser
    : async () => Boolean(await (deps.pool ?? pool).launch());
  try {
    lastBrowserCheck = (await check()) ? 'ok' : 'unavailable';
  } catch {
    lastBrowserCheck = 'unavailable';
  }
  return lastBrowserCheck;
}

export async function handleHealth(req, res, deps = {}) {
  const ids = modelCache.ids.length ? modelCache.ids : FALLBACK_MODELS;
  const browser = await resolveRunnerBrowserState(deps);
  return json(res, 200, {
    ok: true,
    service: 'venice-local',
    browser,
    lastSelftest: deps.lastSelftest !== undefined
      ? (deps.lastSelftest === null || deps.lastSelftest === undefined ? null : deps.lastSelftest ? 'ok' : 'failed')
      : runnerSelftestState(),
    guest: !CFG.key,
    auth: CFG.token ? 'token' : 'open',
    models: ids,
    stats: (deps.pool ?? pool).stats(),
  });
}

export async function handleSelftest(req, res, deps = {}) {
  const runWith = deps.runWithIdentity ?? runWithIdentity;
  const poolRef = deps.pool ?? pool;
  const modelsFn = deps.models ?? models;
  const body = await readBody(req);
  const prompt = String(body?.prompt ?? '').trim();
  if (!prompt) return json(res, 400, { ok: false, error: { message: 'prompt required', attempts: 0, lastReason: 'prompt required' } });
  const model = body.model ?? (await modelsFn())[0];
  const started = Date.now();
  const deadline = started + CFG.requestTimeoutMs;
  const messages = [{ role: 'user', content: prompt }];
  let run;
  try {
    run = await runWith(
      (ident, m, budget) => complete(ident, { messages, prompt, model: m ?? model, replyWaitMs: budget }),
      deadline,
    );
  } catch (err) {
    run = catchFailure(err);
  }
  if (run.ident) poolRef.release(run.ident);
  const text = typeof run.out?.text === 'string' ? run.out.text.trim() : '';
  const attempts = run.attempts ?? 0;
  const ok = !run.failed && run.out?.status === 200 && text.length > 0;
  const ms = Date.now() - started;
  const lastReason = ok ? null : (run.lastReason || text || 'no reply');
  lastSelftestOutcome = ok;
  lastBrowserCheck = ok ? 'ok' : 'unavailable';
  log(`selftest ok=${ok} ms=${ms} attempts=${attempts} chars=${ok ? text.length : 0}`);
  if (!ok) {
    const fail = failureBody(run);
    return json(res, failureStatus(run), {
      ok: false,
      text: '',
      ms,
      attempts,
      model,
      lastReason,
      error: fail.error,
    });
  }
  return json(res, 200, { ok: true, text, ms, attempts, model, lastReason: null });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  dbg(`${req.method} ${url.pathname}`);

  const reqTimeout = CFG.requestTimeoutMs;
  const guard = setTimeout(() => {
    try {
      if (res.writableEnded) return;
      if (!res.headersSent) {
        json(res, 504, { error: { message: 'request timeout', type: 'timeout', attempts: 0, lastReason: 'request deadline passed' } });
      } else if (String(res.getHeader?.('content-type') || '').includes('text/event-stream')) {
        res.write(`data: ${JSON.stringify({ error: { message: 'request timeout', type: 'timeout' } })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
      } else {
        res.end();
      }
    } catch {}
  }, reqTimeout);
  if (typeof res.on === 'function') res.on('finish', () => clearTimeout(guard));

  try {
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/health')) {
      return await handleHealth(req, res);
    }

    if (req.method === 'GET' && url.pathname === '/stats') return json(res, 200, pool.stats());

    if (req.method === 'GET' && url.pathname === '/doctor') {
      const probeRun = await runWithIdentity(async (ident) => {
        const auth = await authFor(ident);
        if (!auth) return { status: 401, text: 'no credential', cookieNames: ident.cookieNames };
        const out = await complete(ident, { messages: [{ role: 'user', content: 'Reply with OK.' }], model: 'venice-uncensored' });
        return { ...out, source: auth.source, cookieNames: ident.cookieNames };
      }).catch((e) => ({ out: { status: 500, text: e.message }, ident: null }));
      if (probeRun.ident) pool.release(probeRun.ident);
      return json(res, 200, {
        chromium: process.env.PUPPETEER_EXECUTABLE_PATH || 'bundled',
        proxyPool: CFG.proxies.length,
        listener: `${CFG.host}:${CFG.port}`,
        probe: probeRun.out,
        stats: pool.stats(),
      });
    }

    if (req.method === 'GET' && (url.pathname === '/v1/models' || url.pathname === '/models')) {
      const ids = modelCache.ids.length ? modelCache.ids : FALLBACK_MODELS;
      return json(res, 200, { object: 'list', data: ids.map((id) => ({ id, object: 'model', owned_by: 'venice' })) });
    }

    if (req.method === 'POST') {
      if (!authorized(req)) return json(res, 401, { error: { message: 'local token required' } });
      if (url.pathname === '/chat/completions' || url.pathname === '/v1/chat/completions') return await handleOpenAI(req, res);
      if (url.pathname === '/selftest') return await handleSelftest(req, res);
      if (url.pathname === '/') return await handleNative(req, res);
    }

    clearTimeout(guard);
    return json(res, 404, { error: 'not found' });
  } catch (err) {
    clearTimeout(guard);
    if (res.headersSent) { try { res.end(); } catch {} return; }
    // CapExhausted disabled — no hard caps
    return json(res, 502, { error: { message: String(err?.message ?? err) } });
  }
});

// ─── boot ────────────────────────────────────────────────────────────────────
// Only listen/boot when executed directly; tests import chatOnce/complete.
const isMain = (() => {
  try { return !!process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url); }
  catch { return false; }
})();

if (isMain) {
  const shutdown = async () => { log('shutting down'); server.close(); await pool.close(); process.exit(0); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  // Start listening immediately so the endpoint is available.
  // Warm the pool and refresh models in the background.
  server.listen(CFG.port, CFG.host, () => {
    const shown = CFG.host === '::' ? 'localhost (dual-stack)' : CFG.host;
    log(`venice-local on http://${shown}:${CFG.port} - pool ${CFG.pool}, no hard cap, ${CFG.key ? 'key mode' : 'guest mode'}`);
    log(`models: ${modelCache.ids.slice(0, 4).join(', ') || 'fallback list'} (${modelCache.ids.length || FALLBACK_MODELS.length})`);
    if (CFG.host !== '127.0.0.1' && CFG.host !== '::1' && !CFG.token) {
      log('exposed beyond loopback with no VENICE_LOCAL_TOKEN - anyone on the network can spend your quota');
    }
    log(`export VENICE_WORKER_URLS="http://localhost:${CFG.port}"`);
  });

  (async () => {
    try {
      await pool.start();
      await refreshModels();
      log(`warm complete: ${pool.stats().live} live, models ${modelCache.ids.length || FALLBACK_MODELS.length}`);
    } catch (err) {
      log(`warm failed: ${err?.message ?? err}`);
    }
  })();
}
