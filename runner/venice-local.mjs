#!/usr/bin/env node
// runner/venice-local.mjs
//
// Local Venice runner. Anonymous guest flow, no API key. Rotates browser
// identities so the ~8/day guest cap never parks you.
//
//   pkg install chromium nodejs-lts                       # Termux only
//   export PUPPETEER_SKIP_DOWNLOAD=1 PUPPETEER_EXECUTABLE_PATH=$(command -v chromium)
//   npm i puppeteer
//   node runner/venice-local.mjs                          # http://127.0.0.1:8787
//
// Routes: GET / (health+models), GET /stats, GET /doctor, GET /v1/models,
//         POST / (native), POST /chat/completions, POST /v1/chat/completions
//
// Knobs (all optional):
//   PORT, HOST, VENICE_POOL_SIZE, VENICE_MAX_WAIT_MS, VENICE_MAX_ROTATIONS,
//   VENICE_IDENTITY_TTL_MS, VENICE_PROXIES, VENICE_DEBUG, VENICE_API_KEY
//
// VENICE_API_KEY is optional; if set it is used directly and discovery is skipped.

import http from 'node:http';
import crypto from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

// ─── config ──────────────────────────────────────────────────────────────────
const CFG = {
  host: process.env.HOST ?? '127.0.0.1',
  port: Number(process.env.PORT ?? 8787),
  pool: Number(process.env.VENICE_POOL_SIZE ?? (process.platform === 'android' ? 2 : 3)),
  maxRotations: Number(process.env.VENICE_MAX_ROTATIONS ?? 8),
  maxWait: Number(process.env.VENICE_MAX_WAIT_MS ?? 120000),
  recycleMs: Number(process.env.VENICE_IDENTITY_TTL_MS ?? 900000),
  proxies: (process.env.VENICE_PROXIES ?? '').split(',').map((s) => s.trim()).filter(Boolean),
  base: process.env.VENICE_BASE ?? 'https://venice.ai',
  api: process.env.VENICE_API_BASE ?? 'https://api.venice.ai/api/v1',
  key: process.env.VENICE_API_KEY ?? '',
  stateFile: new URL('./.rotation-state.json', import.meta.url).pathname,
  debug: process.env.VENICE_DEBUG === '1',
  maxBody: 8 * 1024 * 1024,
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString(), ...a);
const dbg = (...a) => CFG.debug && console.log(new Date().toISOString(), '[debug]', ...a);
const pick = (arr, seed) => arr[seed % arr.length];

// ─── learned cap ─────────────────────────────────────────────────────────────
const state = (() => {
  try { return JSON.parse(readFileSync(CFG.stateFile, 'utf8')); }
  catch { return { cap: 8, ok: 0, hits: 0 }; }
})();
let saveTimer = null;
function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { try { writeFileSync(CFG.stateFile, JSON.stringify(state)); } catch {} }, 500);
}
const capLimit = () => Math.max(2, Math.min(state.cap, 12));
function noteCap(hitAt) {
  state.hits++;
  state.cap = Math.max(2, Math.min(state.cap, hitAt - 1));
  persist();
}
function noteClean(uses) {
  state.ok++;
  if (uses >= capLimit() && state.hits > 0) { state.cap = Math.min(12, state.cap + 1); persist(); }
}

// ─── classification ──────────────────────────────────────────────────────────
const CAP_MARKERS = [
  /guest (?:limit|quota|cap)/i,
  /daily (?:limit|quota|cap)/i,
  /limit (?:reached|exceeded)/i,
  /out of (?:free )?(?:messages|replies)/i,
  /sign in to continue/i,
  /create an account to/i,
  /rate.?limit/i,
  /too many requests/i,
];
const AUTH_MARKERS = [/unauthorized/i, /invalid (?:api )?key/i, /token (?:expired|invalid)/i];
const CHALLENGE_MARKERS = [/just a moment/i, /cf-challenge/i, /checking your browser/i, /enable javascript and cookies/i];

const textOf = (x) => (x && typeof x === 'object' ? x.body ?? x.text ?? x.message ?? JSON.stringify(x) : String(x ?? ''));
const isCap = (x) => (x && (x.status === 429 || x.statusCode === 429)) || CAP_MARKERS.some((re) => re.test(textOf(x)));
const isAuth = (x) => (x && (x.status === 401 || x.statusCode === 401)) || AUTH_MARKERS.some((re) => re.test(textOf(x)));
const isChallenge = (x) => CHALLENGE_MARKERS.some((re) => re.test(textOf(x)));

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

const fpScript = (seed) => `(() => {
  let s = ${seed >>> 0};
  const rnd = () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
  const def = (o, k, g) => { try { Object.defineProperty(o, k, { get: g, configurable: true }); } catch {} };
  def(Navigator.prototype, 'webdriver', () => false);
  def(Navigator.prototype, 'hardwareConcurrency', () => [4, 8, 12][Math.floor(rnd() * 3)]);
  def(Navigator.prototype, 'deviceMemory', () => [4, 8][Math.floor(rnd() * 2)]);
  def(Navigator.prototype, 'languages', () => ['en-US', 'en']);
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

// ─── guest auth resolution ───────────────────────────────────────────────────
// Venice mints a guest credential into the page. We read it back, probe
// candidates, and fall back to mint endpoints. One result cached per identity.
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

async function probe(token, ident) {
  try {
    const res = await fetch(`${CFG.api}/models?type=text`, {
      headers: { authorization: `Bearer ${token}`, ...identHeaders(ident) },
      signal: AbortSignal.timeout(12000),
    });
    return res.status === 200;
  } catch { return false; }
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
          if (!/key|token|jwt|auth|guest|session|anon|bearer/i.test(k)) continue;
          out.push({ tag, k, v: (store.getItem(k) ?? '').slice(0, 6000) });
        }
      } catch {}
    };
    scan(localStorage, 'ls');
    scan(sessionStorage, 'ss');
    out.push({ tag: 'cookie', k: 'document.cookie', v: document.cookie.slice(0, 6000) });
    return out;
  }).catch(() => []);

  // httpOnly cookies are invisible to document.cookie
  const jar = await ident.page.cookies().catch(() => []);
  for (const c of jar) if (KEYISH_RE.test(c.name)) entries.push({ tag: 'httpOnly', k: c.name, v: c.value });

  const named = entries.filter((e) => KEYISH_RE.test(e.k) || KEYISH_RE.test(e.v.slice(0, 24)));
  dbg(`identity #${ident.id}: ${entries.length} storage entries, ${named.length} token-shaped`);

  for (const token of tokenCandidates(named.length ? named : entries)) {
    if (await probe(token, ident)) {
      dbg(`identity #${ident.id}: accepted credential (${token.slice(0, 12)}…)`);
      return { token, source: 'discovered' };
    }
  }

  // mint endpoints, newest-first guesses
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
          headers: b ? { 'content-type': 'application/json' } : {},
          body: b ? JSON.stringify(b) : undefined,
          credentials: 'include',
        });
        if (!r.ok) return null;
        const text = await r.text();
        const found = text.match(/"?(?:apiKey|api_key|key|token|jwt)"?\s*:\s*"([^"]{24,})"/);
        return found ? found[1] : null;
      } catch { return null; }
    }, method, path, body).catch(() => null);
    if (token && (await probe(token, ident))) {
      dbg(`identity #${ident.id}: minted via ${method} ${path}`);
      return { token, source: `mint:${path}` };
    }
  }

  return null;
}

async function authFor(ident) {
  if (ident.auth && ident.auth.exp > Date.now()) return ident.auth;
  const found = await discoverAuth(ident);
  if (!found) return null;
  ident.auth = { ...found, exp: Date.now() + 20 * 60 * 1000 };
  return ident.auth;
}

function identHeaders(ident) {
  return {
    'content-type': 'application/json',
    accept: 'application/json',
    origin: CFG.base,
    referer: `${CFG.base}/`,
    'user-agent': ident.ua,
    'accept-language': 'en-US,en;q=0.9',
  };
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
  }

  async launch() {
    if (this.browser) return this.browser;
    const { default: puppeteer } = await import('puppeteer');
    const execPath = process.env.PUPPETEER_EXECUTABLE_PATH || undefined;
    if (process.platform === 'android' && !execPath) {
      throw new Error('On Termux set PUPPETEER_EXECUTABLE_PATH=$(command -v chromium) after: pkg install chromium');
    }
    try {
      this.browser = await puppeteer.launch({
        headless: 'shell',
        executablePath: execPath,
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-blink-features=AutomationControlled'],
      });
    } catch (err) {
      throw new Error(`puppeteer launch failed: ${err.message}. On Termux: pkg install chromium && export PUPPETEER_SKIP_DOWNLOAD=1 PUPPETEER_EXECUTABLE_PATH=$(command -v chromium)`);
    }
    this.browser.on('disconnected', () => {
      this.browser = null;
      if (!this.closed) setTimeout(() => this.refill(), 1000);
    });
    return this.browser;
  }

  async spawn() {
    const browser = await this.launch();
    const seed = crypto.randomBytes(4).readUInt32LE(0);
    const proxy = CFG.proxies.length ? pick(CFG.proxies, this.seq) : null;

    let ctx;
    try { ctx = await browser.createBrowserContext(proxy ? { proxyServer: proxy } : {}); }
    catch { ctx = await browser.createBrowserContext(); }

    const page = await ctx.newPage();
    const ident = { id: ++this.seq, ctx, page, uses: 0, busy: false, born: Date.now(), proxy, ua: pick(UA_POOL, seed), auth: null };

    await page.evaluateOnNewDocument(fpScript(seed));
    await page.setUserAgent(ident.ua);
    await page.setViewport({ width: 1280 + (seed % 160), height: 800 + (seed % 120) });
    await page.setExtraHTTPHeaders({ 'Accept-Language': 'en-US,en;q=0.9' });
    try { await page.emulateTimezone(pick(TZ_POOL, seed)); } catch {}

    try {
      await page.goto(CFG.base, { waitUntil: 'domcontentloaded', timeout: 45000 });
      if (isChallenge(await page.content())) await sleep(2500);
      await sleep(600 + (seed % 1400));
    } catch (err) { dbg(`warm-up failed on #${ident.id}: ${err.message}`); }

    this.live.add(ident);
    return ident;
  }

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
    if (this.live.size < CFG.pool) { const id = await this.spawn(); id.busy = true; return id; }

    const wait = Math.max(1000, deadline - Date.now());
    const id = await Promise.race([new Promise((r) => this.waiters.push(r)), sleep(wait).then(() => null)]);
    if (!id) throw new CapExhausted(this.rotations);
    id.busy = true;
    return id;
  }

  release(ident) {
    ident.busy = false;
    if (ident.uses >= capLimit() || this.stale(ident)) return this.discard(ident);
    const w = this.waiters.shift();
    if (w) return w(ident);
    this.idle.push(ident);
  }

  discard(ident) {
    this.live.delete(ident);
    this.rotations++;
    ident.ctx.close().catch(() => {});
    if (!this.closed) this.refill();
  }

  refill() {
    if (this.closed) return;
    for (let i = 0; i < CFG.pool; i++) {
      if (this.live.size + this.idle.length + this.waiters.length >= CFG.pool) break;
      this.spawn().then((id) => {
        const w = this.waiters.shift();
        if (w) w(id); else this.idle.push(id);
      }).catch(() => {});
    }
  }

  stats() {
    return {
      live: this.live.size, idle: this.idle.length, waiting: this.waiters.length,
      rotations: this.rotations, served: this.served, learnedCap: capLimit(), pool: CFG.pool,
    };
  }

  async close() {
    this.closed = true;
    for (const id of [...this.live]) { try { await id.ctx.close(); } catch {} }
    if (this.browser) { try { await this.browser.close(); } catch {} }
  }
}

const pool = new IdentityPool();

// ─── venice calls ────────────────────────────────────────────────────────────
async function veniceOnce(ident, { messages, prompt, model, stream }) {
  const auth = await authFor(ident);
  if (!auth) return { status: 401, text: 'no guest credential resolved' };

  const headers = { ...identHeaders(ident), authorization: `Bearer ${auth.token}` };
  if (stream) headers.accept = 'text/event-stream';

  let res;
  try {
    res = await fetch(`${CFG.api}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model, messages, prompt, stream, temperature: { max_temperature: 0.9 } }),
      signal: AbortSignal.timeout(180000),
    });
  } catch (err) {
    return { status: 502, text: `network: ${err.message}` };
  }

  if (res.status !== 200) {
    const body = await res.text().catch(() => '');
    if (isAuth({ status: res.status, text: body })) ident.auth = null;
    return { status: res.status, text: body, raw: res };
  }
  return { status: 200, raw: res };
}

async function complete(ident, req) {
  const out = await veniceOnce(ident, { ...req, stream: false });
  if (out.status !== 200) return out;
  let data;
  try { data = await out.raw.json(); }
  catch { return { status: 502, text: 'unparseable json' }; }
  const text = data?.choices?.[0]?.message?.content ?? data?.text ?? data?.completion ?? '';
  return { status: 200, text, raw: data };
}

async function completeStream(ident, req) {
  const out = await veniceOnce(ident, { ...req, stream: true });
  if (out.status !== 200) return out;

  const reader = out.raw.body.getReader();
  const dec = new TextDecoder();
  let buf = '';

  // pull the first event so a dead stream still rotates instead of hanging
  while (!buf.includes('\n')) {
    const { value, done } = await reader.read();
    if (done) return { status: 502, text: 'empty stream' };
    buf += dec.decode(value, { stream: true });
    if (buf.length > 65536) break;
  }
  if (isCap(buf) || isAuth(buf)) return { status: 200, text: buf, capped: true };

  return { status: 200, reader, dec, buf };
}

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

// ─── retry wrapper ───────────────────────────────────────────────────────────
async function runWithIdentity(fn) {
  const deadline = Date.now() + CFG.maxWait;
  let rotations = 0;

  for (;;) {
    const ident = await pool.acquire(deadline);
    let retry = false;

    try {
      const out = await fn(ident);
      const text = typeof out?.text === 'string' ? out.text : '';

      if (isCap(out) || isChallenge(out)) { noteCap(Math.max(2, ident.uses + 1)); retry = true; }
      else if (out?.status === 200 && !out?.stream && !text.trim()) { retry = true; }
      else if (out?.status !== 200) { retry = true; }
      else {
        ident.uses++;
        pool.served++;
        noteClean(ident.uses);
        pool.release(ident);
        return out;
      }
    } catch (err) {
      dbg(`#${ident.id} failed at ${ident.uses} uses: ${textOf(err).slice(0, 160)}`);
      if (isCap(err)) noteCap(Math.max(2, ident.uses + 1));
      retry = true;
    }

    if (retry) {
      pool.discard(ident);
      if (++rotations > CFG.maxRotations && Date.now() > deadline) throw new CapExhausted(rotations);
    }
  }
}

// ─── models ──────────────────────────────────────────────────────────────────
const FALLBACK_MODELS = ['deepseek-v4-1-flash-uncensored', 'glm-5-3-flash-uncensored', 'venice-uncensored-1-2', 'deepseek-v3.2', 'mistral-small-3-2-24b-instruct'];
let modelCache = { at: 0, ids: FALLBACK_MODELS };

async function models() {
  if (Date.now() - modelCache.at < 10 * 60 * 1000) return modelCache.ids;
  try {
    const out = await runWithIdentity(async (ident) => {
      const auth = await authFor(ident);
      if (!auth) return { status: 401, text: 'no auth' };
      const res = await fetch(`${CFG.api}/models?type=text`, {
        headers: { ...identHeaders(ident), authorization: `Bearer ${auth.token}` },
        signal: AbortSignal.timeout(15000),
      });
      if (res.status !== 200) return { status: res.status, text: await res.text() };
      const data = await res.json();
      const ids = (data?.data ?? data?.models ?? []).map((m) => m?.id ?? m?.name).filter(Boolean);
      return { status: 200, text: 'ok', ids };
    });
    if (out.ids?.length) modelCache = { at: Date.now(), ids: out.ids };
  } catch (err) { dbg(`model refresh failed: ${err.message}`); }
  return modelCache.ids;
}

// ─── http ────────────────────────────────────────────────────────────────────
function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) });
  res.end(body);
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
  messages.map((m) => (m.role === 'system' ? `System: ${m.content}` : m.role === 'assistant' ? `Assistant: ${m.content}` : m.content)).join('\n\n');

async function handleNative(req, res) {
  const body = await readBody(req);
  const prompt = body.prompt ?? toPrompt(body.messages);
  const model = body.model ?? 'venice-uncensored';
  const stream = body.stream === true;
  if (!prompt) return json(res, 400, { error: 'prompt required' });

  const messages = body.messages ?? [{ role: 'user', content: prompt }];

  if (!stream) {
    const out = await runWithIdentity((ident) => complete(ident, { messages, prompt, model }));
    return json(res, 200, { text: out.text, model });
  }

  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  const first = await runWithIdentity((ident) => completeStream(ident, { messages, prompt, model }));
  const write = (t) => { if (t) res.write(`data: ${JSON.stringify({ text: t })}\n\n`); };
  write(sseText(first.buf));

  let reader = first.reader;
  let dec = first.dec;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    write(sseText(dec.decode(value, { stream: true })));
  }
  res.write('data: [DONE]\n\n');
  res.end();
}

async function handleOpenAI(req, res) {
  const body = await readBody(req);
  const model = body.model ?? 'venice-uncensored';
  const messages = body.messages ?? [];
  const prompt = toPrompt(messages);
  if (!prompt) return json(res, 400, { error: { message: 'messages required' } });
  const stream = body.stream === true;

  if (!stream) {
    const out = await runWithIdentity((ident) => complete(ident, { messages, prompt, model }));
    return json(res, 200, {
      id: `chatcmpl-${crypto.randomBytes(8).toString('hex')}`,
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model,
      choices: [{ index: 0, message: { role: 'assistant', content: out.text }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
    });
  }

  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  const id = `chatcmpl-${crypto.randomBytes(8).toString('hex')}`;
  const frame = (delta) => res.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model, choices: [{ index: 0, delta }] })}\n\n`);

  const first = await runWithIdentity((ident) => completeStream(ident, { messages, prompt, model }));
  frame({ role: 'assistant', content: sseText(first.buf) });
  let reader = first.reader;
  let dec = first.dec;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    const t = sseText(dec.decode(value, { stream: true }));
    if (t) frame({ content: t });
  }
  res.write('data: [DONE]\n\n');
  res.end();
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${CFG.host}:${CFG.port}`);
  const route = `${req.method} ${url.pathname}`;
  dbg(route);

  try {
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/health')) {
      return json(res, 200, {
        ok: true, service: 'venice-local', guest: !CFG.key,
        models: await models(), stats: pool.stats(),
      });
    }
    if (req.method === 'GET' && url.pathname === '/stats') return json(res, 200, pool.stats());
    if (req.method === 'GET' && url.pathname === '/doctor') {
      const probe = await runWithIdentity(async (ident) => {
        const auth = await authFor(ident);
        if (!auth) return { status: 401, text: 'no credential' };
        const out = await complete(ident, { messages: [{ role: 'user', content: 'Reply with OK.' }], prompt: 'Reply with OK.', model: 'deepseek-v4-1-flash-uncensored' });
        return { ...out, source: auth.source };
      }).catch((e) => ({ status: 500, text: e.message }));
      return json(res, 200, { chromium: process.env.PUPPETEER_EXECUTABLE_PATH || 'bundled', probe, stats: pool.stats() });
    }
    if (req.method === 'GET' && (url.pathname === '/v1/models' || url.pathname === '/models')) {
      const ids = await models();
      return json(res, 200, { object: 'list', data: ids.map((id) => ({ id, object: 'model', owned_by: 'venice' })) });
    }
    if (req.method === 'POST' && (url.pathname === '/chat/completions' || url.pathname === '/v1/chat/completions')) {
      return await handleOpenAI(req, res);
    }
    if (req.method === 'POST' && url.pathname === '/') return await handleNative(req, res);
    return json(res, 404, { error: 'not found' });
  } catch (err) {
    if (res.headersSent) { try { res.end(); } catch {} return; }
    if (err instanceof CapExhausted) return json(res, 429, { error: { message: err.message, type: 'guest_cap' } });
    return json(res, 502, { error: { message: String(err?.message ?? err) } });
  }
});

// ─── boot ────────────────────────────────────────────────────────────────────
const shutdown = async () => { log('shutting down'); server.close(); await pool.close(); process.exit(0); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

pool.refill();
server.listen(CFG.port, CFG.host, () => {
  log(`venice-local on http://${CFG.host}:${CFG.port} — pool ${CFG.pool}, learned cap ${capLimit()}, ${CFG.key ? 'key mode' : 'guest mode'}`);
  log(`export VENICE_WORKER_URLS="http://${CFG.host}:${CFG.port}"`);
});
