/**
 * Proxy support for the CLI: user-supplied proxies only.
 *
 * What this is: the agent can route its outbound web and model calls
 * through a proxy Rocket controls — one he pastes in (a server in the
 * location he wants), one from the standard env vars, or the local
 * forward proxy `proxy spawn` starts on this machine.
 *
 * What it is NOT: there is no proxy list to fetch, no free-proxy source,
 * no automatic rotation and no cap dodging. The list holds only URLs
 * Rocket typed in. A local spawned proxy does NOT change geolocation —
 * it forwards from this machine, so the egress IP stays this machine's.
 * To change location, Rocket supplies a remote proxy URL in that
 * location and the agent routes through it.
 *
 * Transport is stdlib only (node:http/https/tls/net): an http:// target
 * is sent to the proxy in absolute form, an https:// target goes through
 * CONNECT and then TLS over the tunnel. Node's global fetch does not
 * honour proxy env vars, so this module is the fetch the CLI uses when
 * a proxy is active. When no proxy is active it is plain global fetch,
 * byte for byte the old behaviour.
 */

import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import net from 'node:net';
import dns from 'node:dns';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { promises as fs, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isUntrackable, sanitizeHeaders, stripTrackingParams } from './untrackable.mjs';
import { registerSessionChild, sessionChild, stopSessionChild } from './session-children.mjs';

const MAX_REDIRECTS = 5;
const PROXY_TEST_URL = 'https://example.com';
const PROXY_TEST_TIMEOUT_MS = 15_000;

/** The local forward proxy's state file lives here. */
export function proxyStateDir(home = os.homedir()) {
  return path.join(home, '.termux-code', 'proxy');
}

function proxyStateFile(home = os.homedir()) {
  return path.join(proxyStateDir(home), 'local.json');
}

function proxyLogFile(home = os.homedir()) {
  return path.join(proxyStateDir(home), 'local.log');
}

/** Path of the standalone forward-proxy server this module spawns. */
export function proxyServerPath() {
  return path.join(path.dirname(fileURLToPath(import.meta.url)), 'proxy-server.mjs');
}

/**
 * Validate a proxy URL. http://, https://, socks5:// and socks5h://
 * proxies are supported; the URL must be bare (no path, query or
 * fragment). socks5h resolves DNS through the proxy (Tor); socks5
 * resolves locally except in require/untrackable mode, where DNS
 * also goes through the proxy so nothing leaks to the local resolver.
 * Returns { ok:true, proxy } or { ok:false, reason }.
 */
export function parseProxyUrl(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return { ok: false, reason: 'empty proxy URL' };
  let u;
  try {
    u = new URL(raw);
  } catch {
    return { ok: false, reason: 'not a URL (value hidden)' };
  }
  if (!['http:', 'https:', 'socks5:', 'socks5h:'].includes(u.protocol)) {
    return { ok: false, reason: `proxy must be http://, https://, socks5:// or socks5h://, got ${u.protocol}` };
  }
  if (!u.hostname) return { ok: false, reason: 'proxy URL needs a host' };
  if (u.pathname && u.pathname !== '/') return { ok: false, reason: 'proxy URL must not have a path' };
  if (u.search || u.hash) return { ok: false, reason: 'proxy URL must not have a query or fragment' };
  const port = u.port ? Number(u.port) : (u.protocol === 'https:' ? 443 : u.protocol.startsWith('socks') ? 1080 : 80);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, reason: `bad proxy port: ${u.port}` };
  }
  return {
    ok: true,
    proxy: {
      url: `${u.protocol}//${u.username ? `${encodeURIComponent(u.username)}${u.password ? `:${encodeURIComponent(u.password)}` : ''}@` : ''}${u.hostname}:${port}`,
      protocol: u.protocol,
      host: u.hostname,
      port,
      username: u.username ? decodeURIComponent(u.username) : '',
      password: u.password ? decodeURIComponent(u.password) : '',
      socks: u.protocol.startsWith('socks'),
      remoteDns: u.protocol === 'socks5h:',
    },
  };
}

/** The same URL with any password replaced by ****, for display and logs. */
export function maskProxyUrl(value) {
  const parsed = parseProxyUrl(value);
  if (!parsed.ok) return String(value ?? '').includes('@') ? '(proxy URL hidden)' : String(value ?? '');
  const p = parsed.proxy;
  return `${p.protocol}//${p.username ? `${encodeURIComponent(p.username)}:****@` : ''}${p.host}:${p.port}`;
}

/**
 * The proxy the environment asks for: TERMUX_CODE_PROXY first, then the
 * standard HTTPS_PROXY / HTTP_PROXY. Returns the parsed proxy or null.
 * A malformed env value is ignored here and reported by proxyEnvError().
 */
export function proxyFromEnv(env = process.env, { generic = true } = {}) {
  const raw = env.TERMUX_CODE_PROXY || (generic ? (env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy) : '') || '';
  if (!String(raw).trim()) return null;
  const parsed = parseProxyUrl(raw);
  return parsed.ok ? parsed.proxy : null;
}

/** The reason an env proxy value is unusable, or null when it is fine/absent. */
export function proxyEnvError(env = process.env) {
  const raw = env.TERMUX_CODE_PROXY || env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy || '';
  if (!String(raw).trim()) return null;
  const parsed = parseProxyUrl(raw);
  return parsed.ok ? null : parsed.reason;
}

/**
 * Env for shell subprocesses (bash, run_tests, background jobs): a copy
 * with loopback always on NO_PROXY/no_proxy. Shell commands are not
 * covered by the agent proxy, but they inherit HTTP_PROXY from the
 * phone/sandbox environment, and curl to a local test server then
 * goes through that proxy and fails (reproduced 2026-12-17: env proxy
 * set, no NO_PROXY, `curl http://127.0.0.1:PORT/` exit 7). Localhost
 * verification must never be proxied. Existing entries are preserved.
 */
export function shellEnvWithLoopbackDirect(env = process.env) {
  const out = { ...env };
  for (const key of ['NO_PROXY', 'no_proxy']) {
    const parts = String(out[key] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    for (const host of ['localhost', '127.0.0.1', '::1']) {
      if (!parts.some((p) => p.toLowerCase() === host)) parts.push(host);
    }
    out[key] = parts.join(',');
  }
  return out;
}

/**
 * Env for shell subprocesses in untrackable/require mode: proxy vars
 * exported so curl/wget/git in bash go through the same proxy, plus
 * the loopback NO_PROXY exemption so local test servers still work.
 * Honest limit: a binary can ignore env and connect direct.
 */
export function shellEnvWithProxy(env = process.env, proxyUrl = null) {
  const out = shellEnvWithLoopbackDirect(env);
  if (proxyUrl) {
    for (const key of ['HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy']) {
      out[key] = proxyUrl;
    }
  }
  return out;
}

/**
 * Shell env for bash/run_tests/process: loopback always direct; in
 * untrackable or require mode the configured proxy is exported too,
 * so shell network tools route through it (binaries can ignore env).
 */
export function shellEnvForRuntime(env = process.env, runtime = null) {
  const rt = runtime || getProxyRuntime();
  const proxy = rt?.effectiveProxy?.();
  if (proxy && (isUntrackable() || rt.require)) return shellEnvWithProxy(env, proxy.url);
  return shellEnvWithLoopbackDirect(env);
}

/** True when the host is on the NO_PROXY list (exact, suffix or *). */
export function isNoProxyHost(host, noProxy) {
  const h = String(host ?? '').toLowerCase();
  if (!h) return false;
  const list = String(noProxy ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  for (const entry of list) {
    if (entry === '*') return true;
    if (entry.startsWith('.')) {
      if (h.endsWith(entry)) return true;
    } else if (h === entry || h.endsWith(`.${entry}`)) {
      return true;
    }
  }
  return false;
}

function abortError() {
  return new DOMException('The operation was aborted.', 'AbortError');
}

function headersToObject(headers) {
  const out = {};
  for (const [k, v] of new Headers(headers || {})) out[k] = v;
  return out;
}

/** Wrap an IncomingMessage as a real Response, so body streaming works. */
function responseFromMessage(res, signal) {
  // Abort after headers must cancel the body too: a catalogue fetch
  // with a 6s deadline through Tor otherwise hangs on a stalled body
  // long after its timer fired (live stub-Tor run, 2026-12-17).
  const headers = new Headers();
  for (const [k, v] of Object.entries(res.headers || {})) {
    if (Array.isArray(v)) {
      for (const item of v) headers.append(k, item);
    } else if (v !== undefined) {
      headers.set(k, v);
    }
  }
  const stream = new ReadableStream({
    start(controller) {
      let closed = false;
      const finish = (fn, value) => {
        if (closed) return;
        closed = true;
        signal?.removeEventListener('abort', onAbort);
        try { fn(value); } catch { /* reader already gone */ }
      };
      const onAbort = () => {
        res.destroy();
        finish((err) => controller.error(err), abortError());
      };
      if (signal?.aborted) { onAbort(); return; }
      signal?.addEventListener('abort', onAbort, { once: true });
      res.on('data', (chunk) => { if (!closed) controller.enqueue(new Uint8Array(chunk)); });
      res.on('end', () => finish(() => controller.close()));
      res.on('error', (err) => finish((e) => controller.error(e), err));
    },
    cancel() {
      res.destroy();
    },
  });
  // 204/304 carry no body: a Response with a stream body would throw.
  const body = res.statusCode === 204 || res.statusCode === 304 ? null : stream;
  if (!body) res.destroy();
  return new Response(body, { status: res.statusCode || 200, headers });
}

function bodyBytes(body) {
  if (body == null) return null;
  if (typeof body === 'string') return Buffer.from(body);
  if (Buffer.isBuffer(body) || body instanceof Uint8Array) return Buffer.from(body);
  throw new TypeError('Proxied fetch supports string, Buffer and Uint8Array bodies.');
}

function proxyAuthHeader(proxy) {
  if (!proxy.username) return null;
  return `Basic ${Buffer.from(`${proxy.username}:${proxy.password}`).toString('base64')}`;
}


/** Read exactly n bytes from a socket, buffering leftovers for unshift. */
function socketReader(sock) {
  let buf = Buffer.alloc(0);
  const waiters = [];
  const onData = (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (waiters.length && buf.length >= waiters[0].n) {
      const w = waiters.shift();
      const out = buf.subarray(0, w.n);
      buf = buf.subarray(w.n);
      w.resolve(out);
    }
  };
  const onError = (err) => { while (waiters.length) waiters.shift().reject(err); };
  sock.on('data', onData);
  sock.once('error', onError);
  sock.once('close', () => onError(new Error('SOCKS proxy closed the connection')));
  return {
    read: (n) => new Promise((resolve, reject) => {
      if (buf.length >= n) {
        const out = buf.subarray(0, n);
        buf = buf.subarray(n);
        resolve(out);
      } else waiters.push({ n, resolve, reject });
    }),
    done: () => {
      sock.removeListener('data', onData);
      sock.removeListener('error', onError);
      if (buf.length) sock.unshift(buf);
    },
  };
}

function socksAddress(host, remoteDns) {
  if (net.isIPv4(host)) return Promise.resolve(Buffer.concat([Buffer.from([1]), Buffer.from(host.split('.').map(Number))]));
  if (net.isIPv6(host)) {
    const parts = host.replace(/^\[|\]$/g, '').split(':');
    // Expand :: shorthand.
    const empty = parts.indexOf('');
    let groups = parts.filter((x) => x !== '');
    if (empty >= 0) groups = [...groups.slice(0, empty), ...Array(8 - groups.length).fill('0'), ...groups.slice(empty)];
    const bytes = [];
    for (const g of groups.slice(0, 8)) { const v = parseInt(g || '0', 16); bytes.push(v >> 8, v & 0xff); }
    return Promise.resolve(Buffer.concat([Buffer.from([4]), Buffer.from(bytes)]));
  }
  if (remoteDns) {
    const name = Buffer.from(host);
    if (name.length > 255) return Promise.reject(new Error(`hostname too long for SOCKS5: ${host}`));
    return Promise.resolve(Buffer.concat([Buffer.from([3, name.length]), name]));
  }
  // socks5 (not h) outside require mode: resolve locally, send the IP.
  return new Promise((resolve, reject) => {
    dns.lookup(host, (err, address) => {
      if (err) return reject(err);
      socksAddress(address, true).then(resolve, reject);
    });
  });
}

/**
 * One SOCKS5 CONNECT tunnel to host:port through the proxy (Tor at
 * socks5h://127.0.0.1:9050 is the intended use). Username/password
 * auth (RFC 1929) when the proxy URL carries credentials. With
 * remoteDns the hostname goes to the proxy unresolved: no local DNS
 * lookup for the target, ever.
 */
export async function socksTunnel(proxy, host, port, { remoteDns = false, signal } = {}) {
  const address = await socksAddress(host, remoteDns || proxy.remoteDns);
  return new Promise((resolve, reject) => {
    const sock = net.connect(proxy.port, proxy.host);
    const reader = socketReader(sock);
    const fail = (err) => { try { sock.destroy(); } catch { /* gone */ } reject(err); };
    const onAbort = () => fail(abortError());
    if (signal?.aborted) return fail(abortError());
    signal?.addEventListener('abort', onAbort, { once: true });
    sock.once('error', fail);
    sock.once('connect', async () => {
      try {
        const methods = proxy.username ? [0, 2] : [0];
        sock.write(Buffer.from([5, methods.length, ...methods]));
        const greeting = await reader.read(2);
        if (greeting[0] !== 5 || greeting[1] === 0xff) throw new Error('SOCKS proxy refused the greeting');
        if (greeting[1] === 2) {
          const user = Buffer.from(proxy.username || '');
          const pass = Buffer.from(proxy.password || '');
          sock.write(Buffer.concat([Buffer.from([1, user.length]), user, Buffer.from([pass.length]), pass]));
          const auth = await reader.read(2);
          if (auth[1] !== 0) throw new Error('SOCKS proxy rejected the username/password');
        } else if (greeting[1] !== 0) {
          throw new Error(`SOCKS proxy picked unsupported auth method ${greeting[1]}`);
        }
        const portBytes = Buffer.from([(port >> 8) & 0xff, port & 0xff]);
        sock.write(Buffer.concat([Buffer.from([5, 1, 0]), address, portBytes]));
        const head = await reader.read(4);
        if (head[0] !== 5) throw new Error('SOCKS proxy sent a bad reply');
        if (head[1] !== 0) throw new Error(`SOCKS CONNECT failed: reply code ${head[1]}`);
        const atyp = head[3];
        const addrLen = atyp === 1 ? 4 : atyp === 4 ? 16 : atyp === 3 ? (await reader.read(1))[0] : -1;
        if (addrLen < 0) throw new Error(`SOCKS proxy sent unknown address type ${atyp}`);
        await reader.read(addrLen + 2);
        reader.done();
        sock.removeListener('error', fail);
        signal?.removeEventListener('abort', onAbort);
        resolve(sock);
      } catch (err) {
        fail(err);
      }
    });
  });
}

/** One request through a SOCKS5 tunnel, no redirect following. */
async function socksRequestOnce(url, { method, headers, body, proxy, signal, rejectUnauthorized = true, remoteDns = false }) {
  const u = new URL(url);
  const isHttps = u.protocol === 'https:';
  const targetPort = Number(u.port) || (isHttps ? 443 : 80);
  const tunnel = await socksTunnel(proxy, u.hostname, targetPort, { remoteDns, signal });
  return new Promise((resolve, reject) => {
    let settled = false;
    let req = null;
    let tlsSocket = null;
    const cleanup = () => signal?.removeEventListener('abort', onAbort);
    const done = (fn, value) => { if (!settled) { settled = true; cleanup(); fn(value); } };
    const destroyAll = () => {
      try { req?.destroy(); } catch { /* gone */ }
      try { tlsSocket?.destroy(); } catch { /* gone */ }
      try { tunnel.destroy(); } catch { /* gone */ }
    };
    const onAbort = () => { destroyAll(); done(reject, abortError()); };
    signal?.addEventListener('abort', onAbort, { once: true });
    const onError = (err) => { if (!settled) destroyAll(); done(reject, err); };
    const send = (socket, secure) => {
      const agent = new (secure ? https : http).Agent(secure ? { rejectUnauthorized } : {});
      agent.createConnection = () => socket;
      req = (secure ? https : http).request({
        host: u.hostname, port: targetPort, path: u.pathname + u.search,
        method, headers: { ...headers, Host: u.host }, agent,
      });
      req.on('response', (res) => done(resolve, responseFromMessage(res, signal)));
      req.on('error', onError);
      if (body != null) req.write(body);
      req.end();
    };
    if (!isHttps) { send(tunnel, false); return; }
    tlsSocket = tls.connect({ socket: tunnel, servername: u.hostname, rejectUnauthorized });
    tlsSocket.once('secureConnect', () => send(tlsSocket, true));
    tlsSocket.once('error', onError);
  });
}

/**
 * One request through the proxy, no redirect following. Returns a real
 * Response. Throws on proxy failure, TLS failure, or abort.
 *
 * Plain targets go to the proxy in absolute form (http.request, or
 * https.request when the proxy itself is https://). HTTPS targets go
 * through CONNECT and then TLS over the tunnel; the inner request uses
 * a one-shot Agent carrying the tunnel socket, because a createConnection
 * in the request options is ignored once an agent is involved.
 */
function requestOnce(url, { method, headers, body, proxy, signal, rejectUnauthorized = true }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const u = new URL(url);
    const isHttps = u.protocol === 'https:';
    const targetPort = Number(u.port) || (isHttps ? 443 : 80);
    const auth = proxyAuthHeader(proxy);
    const baseHeaders = { ...headers, Host: u.host };
    if (auth) baseHeaders['Proxy-Authorization'] = auth;

    let settled = false;
    let req = null;
    let tunnel = null;
    let tlsSocket = null;
    const cleanup = () => signal?.removeEventListener('abort', onAbort);
    const done = (fn, value) => {
      if (settled) return;
      settled = true;
      cleanup();
      fn(value);
    };
    const destroyAll = () => {
      try { req?.destroy(); } catch { /* already gone */ }
      try { tlsSocket?.destroy(); } catch { /* already gone */ }
      try { tunnel?.destroy(); } catch { /* already gone */ }
    };
    const onAbort = () => {
      destroyAll();
      done(reject, abortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    // On error before any response, destroy the sockets too: a failed
    // TLS handshake or refused CONNECT would otherwise leave a half-open
    // socket holding the event loop open.
    const onError = (err) => {
      if (!settled) destroyAll();
      done(reject, err);
    };
    const onResponse = (res) => done(resolve, responseFromMessage(res, signal));

    if (!isHttps) {
      // Plain target: the whole request goes to the proxy in absolute form.
      // A fresh agent, not the global one: in Node 24 the global agent
      // picks up env-proxy config (NODE_USE_ENV_PROXY) and would try to
      // proxy the connection to the proxy itself.
      const toProxy = proxy.protocol === 'https:' ? https : http;
      req = toProxy.request({
        host: proxy.host,
        port: proxy.port,
        method,
        path: u.href,
        headers: baseHeaders,
        agent: new toProxy.Agent(),
      });
      req.on('response', onResponse);
      req.on('error', onError);
      if (body != null) req.write(body);
      req.end();
      return;
    }

    const connectReq = (proxy.protocol === 'https:' ? https : http).request({
      host: proxy.host,
      port: proxy.port,
      method: 'CONNECT',
      path: `${u.hostname}:${targetPort}`,
      headers: { Host: `${u.hostname}:${targetPort}`, ...(auth ? { 'Proxy-Authorization': auth } : {}) },
      agent: new (proxy.protocol === 'https:' ? https : http).Agent(),
    });
    req = connectReq;
    connectReq.on('connect', (res, sock, head) => {
      if (res.statusCode !== 200) {
        sock.destroy();
        done(reject, new Error(`Proxy CONNECT failed: HTTP ${res.statusCode}`));
        return;
      }
      if (head && head.length) {
        sock.destroy();
        done(reject, new Error('Proxy CONNECT returned unexpected data'));
        return;
      }
      tunnel = sock;
      tlsSocket = tls.connect({ socket: sock, servername: u.hostname, rejectUnauthorized });
      tlsSocket.once('secureConnect', () => {
        // Assign createConnection as an instance property. Passing it in
        // the constructor options only stores it in agent.options: the
        // Agent's own createConnection still runs, and in Node 24 it does
        // its own proxy tunnel plus a second TLS handshake over this
        // already-encrypted socket, which fails. The instance property
        // shadows it, so the Agent hands the request this socket as-is.
        // It also needs the same rejectUnauthorized setting, because the
        // Agent re-verifies the cert on the socket it receives.
        const agent = new https.Agent({ rejectUnauthorized });
        agent.createConnection = () => tlsSocket;
        req = https.request({
          host: u.hostname,
          port: targetPort,
          path: u.pathname + u.search,
          method,
          headers: baseHeaders,
          agent,
        });
        req.on('response', onResponse);
        req.on('error', onError);
        if (body != null) req.write(body);
        req.end();
      });
      tlsSocket.once('error', onError);
    });
    connectReq.on('error', onError);
    connectReq.end();
  });
}

/**
 * fetch() through a proxy, stdlib only. Follows redirects like fetch
 * (up to 5, 303 and 301/302-on-POST become GET). Returns a real Response.
 * Throws a plain Error naming the proxy when the proxy itself fails.
 * opts.rejectUnauthorized (default true) is a test-only escape hatch for
 * a self-signed target cert; the runtime never sets it.
 */
export async function fetchViaProxy(url, init = {}, proxy, opts = {}) {
  const parsed = proxy && proxy.host ? { ok: true, proxy } : parseProxyUrl(proxy?.url ?? proxy);
  if (!parsed.ok) throw new Error(`Bad proxy: ${parsed.reason}`);
  const p = parsed.proxy;
  const headers = headersToObject(init.headers);
  const method = String(init.method || 'GET').toUpperCase();
  let body;
  try {
    body = bodyBytes(init.body);
  } catch (err) {
    throw err;
  }
  const redirect = init.redirect || 'follow';
  const signal = init.signal;
  const rejectUnauthorized = opts.rejectUnauthorized !== false;

  let currentUrl = String(url);
  let currentMethod = method;
  let currentBody = body;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    let response;
    try {
      response = p.socks
        ? await socksRequestOnce(currentUrl, { method: currentMethod, headers, body: currentBody, proxy: p, signal, rejectUnauthorized, remoteDns: opts.remoteDns === true })
        : await requestOnce(currentUrl, { method: currentMethod, headers, body: currentBody, proxy: p, signal, rejectUnauthorized });
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      // An AggregateError carries an empty message; its sub-errors hold
      // the real cause (e.g. ECONNREFUSED).
      const detail = err?.errors?.length
        ? err.errors.map((e) => e?.code || e?.message || String(e)).join(', ')
        : (err?.message || String(err));
      throw new Error(`Proxy ${maskProxyUrl(p.url)} failed: ${detail}`);
    }
    const location = response.headers.get('location');
    const isRedirect = [301, 302, 303, 307, 308].includes(response.status) && location;
    if (!isRedirect || redirect === 'manual') return response;
    if (redirect === 'error') throw new Error(`Redirect blocked: ${response.status} to ${location}`);
    if (hop === MAX_REDIRECTS) throw new Error(`Too many redirects (>${MAX_REDIRECTS}) via proxy ${maskProxyUrl(p.url)}`);
    try { await response.body?.cancel?.(); } catch { /* already gone */ }
    currentUrl = new URL(location, currentUrl).href;
    if (response.status === 303 || ((response.status === 301 || response.status === 302) && currentMethod === 'POST')) {
      currentMethod = 'GET';
      currentBody = null;
      delete headers['content-length'];
      delete headers['content-type'];
    }
  }
  throw new Error(`Too many redirects (>${MAX_REDIRECTS}) via proxy ${maskProxyUrl(p.url)}`);
}

/**
 * The proxy the agent routes through. Proxies are user-supplied only:
 * add() takes a URL Rocket typed in, nothing fetches a list.
 *
 * Precedence for the active proxy: an explicit set (from /proxy or the
 * config file) wins, then TERMUX_CODE_PROXY, then HTTPS_PROXY, then
 * HTTP_PROXY. NO_PROXY hosts always go direct.
 */
export const PROXY_SETUP_LINE = '/proxy set http://user:pass@your-proxy-host:8080';
export const PROXY_COVERAGE = 'model calls (gateway, direct Horde, venice-guest), catalogue, research search/fetch, MCP http, recon http';
export function isLoopbackHost(host) {
  const h = String(host ?? '').toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h === '::1' || h.startsWith('127.');
}
function envRequire(env) {
  return /^(1|true|yes|always|require)$/i.test(String(env?.TERMUX_CODE_PROXY_REQUIRE || '').trim());
}
function cleanLocal(local) {
  if (!local || typeof local !== 'object') return null;
  const port = Number(local.port) || 8899;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  let upstream = null;
  if (local.upstream) {
    const parsed = parseProxyUrl(local.upstream);
    if (!parsed.ok || parsed.proxy.socks) return null;
    upstream = parsed.proxy.url;
  }
  return { port, upstream, autoStart: local.autoStart !== false };
}

export class ProxyRuntime {
  constructor({ proxies = [], active = null, enabled, require, local = null, env = process.env, home = os.homedir(), onChange = null, onFallback = null, directFetch = null, genericEnvProxy = true } = {}) {
    this.env = env;
    this.genericEnvProxy = genericEnvProxy !== false;
    this.home = home;
    this.onChange = typeof onChange === 'function' ? onChange : null;
    this.onFallback = typeof onFallback === 'function' ? onFallback : null;
    // Fallback warning already shown per proxy URL: a dead proxy
    // fails every call, and one warning per call is screen spam.
    // Cleared when that proxy next succeeds, so a fresh failure
    // after a recovery warns again. Count kept for /proxy status.
    this.fallbackNoted = new Set();
    this.fallbackCount = 0;
    this.directFetch = typeof directFetch === 'function' ? directFetch : null;
    this.proxies = [];
    for (const raw of Array.isArray(proxies) ? proxies : []) {
      const parsed = parseProxyUrl(raw);
      if (parsed.ok && !this.proxies.includes(parsed.proxy.url)) this.proxies.push(parsed.proxy.url);
    }
    this.local = cleanLocal(local);
    this.active = null;
    // In-session route termux-code itself started (Tor). Never saved
    // to config: next session starts Tor again or uses a user proxy.
    this.sessionProxy = null;
    this.sessionProxyReady = false;
    if (active) {
      const parsed = parseProxyUrl(active);
      if (parsed.ok) {
        this.active = parsed.proxy.url;
        if (!this.proxies.includes(this.active)) this.proxies.push(this.active);
      }
    }
    // Always-on default: a configured proxy (saved, active, local, env)
    // is ON every startup unless the user explicitly turned it off.
    this.enabled = enabled !== false;
    this.require = require === true || envRequire(env);
    if (this.require) this.enabled = true;
    if (this.enabled && !this.active && this.proxies.length) this.active = this.proxies[0];
    if (this.enabled && !this.active && this.local) this.active = `http://127.0.0.1:${this.local.port}`;
    if (this.active && !parseProxyUrl(this.active).proxy?.socks && isLoopbackHost(parseProxyUrl(this.active).proxy?.host) && !this.local) {
      const parsed = parseProxyUrl(this.active);
      if (parsed.ok) this.local = { port: parsed.proxy.port, upstream: null, autoStart: true };
    }
  }

  static fromJSON(data, opts = {}) {
    return new ProxyRuntime({
      proxies: Array.isArray(data?.proxies) ? data.proxies : [],
      active: typeof data?.active === 'string' ? data.active : null,
      enabled: typeof data?.enabled === 'boolean' ? data.enabled : undefined,
      require: data?.require === true,
      local: data?.local || null,
      ...opts,
    });
  }

  toJSON() {
    return { proxies: [...this.proxies], active: this.active, enabled: this.enabled, require: this.require, local: this.local };
  }

  envProxy() { return proxyFromEnv(this.env, { generic: this.genericEnvProxy }); }
  configured() { return Boolean(this.active || this.proxies.length || this.local || this.envProxy() || this.sessionProxy); }
  source() { return this.sessionProxy && this.effectiveProxy()?.url === this.sessionProxy ? 'in-session Tor' : this.active ? (this.local && this.active === `http://127.0.0.1:${this.local.port}` ? 'local auto-start' : 'saved') : this.envProxy() ? 'env' : 'none'; }

  /** A proxy the user supplied (saved/active/env/local). Wins over auto-Tor. */
  userProxy() {
    if (!this.enabled) return null;
    if (this.active) {
      const parsed = parseProxyUrl(this.active);
      if (parsed.ok) return parsed.proxy;
    }
    return this.envProxy() || (this.proxies.length ? parseProxyUrl(this.proxies[0]).proxy : null);
  }

  /**
   * Route through a proxy this session started (Tor). Not persisted.
   * `ready: false` keeps the route fail-closed while Tor starts: outbound
   * calls are blocked until the SOCKS5 listener actually probes up.
   */
  setSessionProxy(url, { ready = true } = {}) {
    if (!url) { this.sessionProxy = null; this.sessionProxyReady = false; return null; }
    const parsed = parseProxyUrl(url);
    if (!parsed.ok) return null;
    this.sessionProxy = parsed.proxy.url;
    this.sessionProxyReady = ready !== false;
    this.enabled = true;
    return parsed.proxy;
  }

  effectiveProxy() {
    if (!this.enabled) return null;
    // A user-supplied proxy always wins over in-session Tor.
    const user = this.userProxy();
    if (user) return user;
    if (this.sessionProxy) {
      const parsed = parseProxyUrl(this.sessionProxy);
      if (parsed.ok) return parsed.proxy;
    }
    return null;
  }

  /** Require mode, or untrackable mode (which forces fail-closed). */
  effectiveRequire() { return this.require || isUntrackable(); }

  bypassReason(url) {
    let host = '';
    try { host = new URL(String(url)).hostname; } catch { return null; }
    if (isLoopbackHost(host)) return 'loopback';
    // In untrackable mode a NO_PROXY entry must not become a direct
    // leak for a public host; only loopback stays direct.
    if (isUntrackable()) return null;
    const noProxy = this.env.NO_PROXY || this.env.no_proxy || '';
    return isNoProxyHost(host, noProxy) ? 'NO_PROXY' : null;
  }

  proxyForUrl(url) {
    const p = this.effectiveProxy();
    if (!p || this.bypassReason(url)) return null;
    return p;
  }

  async fetch(url, init = {}) {
    const direct = this.directFetch || globalThis.fetch;
    // Always-on identifier stripping, every route, proxy or direct:
    // identifying UA/Client-Agent genericized, Referer dropped,
    // tracking params stripped. Untrackable also drops cookies.
    const cleanInit = { ...init, headers: sanitizeHeaders(init.headers, { untrackable: isUntrackable() }) };
    const cleanUrl = stripTrackingParams(String(url));
    if (this.bypassReason(cleanUrl)) return direct(cleanUrl, cleanInit);
    if (isUntrackable() && this.sessionProxy && this.sessionProxyReady === false && !this.userProxy()) {
      throw new Error('Proxy untrackable fetch failed: the Tor/SOCKS5 listener has not probed up yet. Covered outbound calls are blocked fail-closed until it answers; nothing went direct. Wait for /untrackable status to show Tor ready, or /untrackable off.');
    }
    const proxy = this.proxyForUrl(cleanUrl);
    if (!proxy) {
      if (isUntrackable()) {
        throw new Error('Untrackable mode: Tor is not running in this session and no proxy is configured, so no direct call was made. /untrackable on starts Tor here (pkg install -y tor once), or set a proxy: /proxy set http://user:pass@your-proxy-host:8080, or /untrackable off.');
      }
      if (this.enabled && this.require) {
        throw new Error(`Proxy required (always mode) but none is configured or it is off. No direct call was made. Set one: ${PROXY_SETUP_LINE} then /proxy require on`);
      }
      return direct(cleanUrl, cleanInit);
    }
    try {
      const res = await fetchViaProxy(cleanUrl, cleanInit, proxy, { remoteDns: this.effectiveRequire() });
      this.fallbackNoted.delete(proxy.url);
      return res;
    } catch (err) {
      if (err?.name === 'AbortError' || this.effectiveRequire()) throw err;
      this.fallbackCount++;
      if (!this.fallbackNoted.has(proxy.url)) {
        this.fallbackNoted.add(proxy.url);
        const line = `[proxy] ${maskProxyUrl(proxy.url)} failed (${err?.message || err}); falling back direct. Repeats stay quiet until the proxy works again. /proxy require on stops direct fallback.`;
        if (this.onFallback) this.onFallback(line);
        else if (process.env.TERMUX_CODE_VERBOSE === '1') console.error(line); // clean screen: plumbing stays off the default surface
      }
      return direct(cleanUrl, cleanInit);
    }
  }

  viaFor(url) {
    const bypass = this.bypassReason(url);
    if (bypass) return `direct (${bypass})`;
    const proxy = this.proxyForUrl(url);
    return proxy ? maskProxyUrl(proxy.url) : 'direct';
  }

  add(rawUrl) {
    const parsed = parseProxyUrl(rawUrl);
    if (!parsed.ok) return { ok: false, reason: parsed.reason };
    if (this.proxies.includes(parsed.proxy.url) && this.active === parsed.proxy.url && this.enabled) {
      return { ok: false, reason: `already listed and active: ${maskProxyUrl(parsed.proxy.url)}` };
    }
    if (!this.proxies.includes(parsed.proxy.url)) this.proxies.push(parsed.proxy.url);
    this.enabled = true;
    this.sessionProxy = null;
    this.sessionProxyReady = false;
    if (!this.active) this.active = parsed.proxy.url;
    this.notifyChange();
    return { ok: true, proxy: parsed.proxy, active: this.active === parsed.proxy.url };
  }

  remove(rawUrl) {
    const parsed = parseProxyUrl(rawUrl);
    if (!parsed.ok) return { ok: false, reason: parsed.reason };
    const before = this.proxies.length;
    this.proxies = this.proxies.filter((u) => u !== parsed.proxy.url);
    if (this.proxies.length === before) return { ok: false, reason: `not listed: ${maskProxyUrl(parsed.proxy.url)}` };
    if (this.active === parsed.proxy.url) this.active = this.enabled && this.proxies.length ? this.proxies[0] : null;
    this.notifyChange();
    return { ok: true, proxy: parsed.proxy };
  }

  setActive(rawUrl) {
    const parsed = parseProxyUrl(rawUrl);
    if (!parsed.ok) return { ok: false, reason: parsed.reason };
    if (!this.proxies.includes(parsed.proxy.url)) this.proxies.push(parsed.proxy.url);
    this.sessionProxy = null;
    this.sessionProxyReady = false;
    this.active = parsed.proxy.url;
    this.enabled = true;
    if (!parsed.proxy.socks && isLoopbackHost(parsed.proxy.host)) this.local = { port: parsed.proxy.port, upstream: this.local?.upstream || null, autoStart: true };
    this.notifyChange();
    return { ok: true, proxy: parsed.proxy };
  }

  on(rawUrl = '') {
    if (rawUrl) return this.setActive(rawUrl);
    this.enabled = true;
    if (!this.active && this.proxies.length) this.active = this.proxies[0];
    if (!this.active && this.local) this.active = `http://127.0.0.1:${this.local.port}`;
    this.notifyChange();
    return { ok: true, proxy: this.effectiveProxy() };
  }

  off() {
    this.enabled = false;
    this.notifyChange();
    return { ok: true };
  }

  clear() { return this.off(); }

  setRequire(value) {
    this.require = Boolean(value);
    if (this.require) this.on();
    this.notifyChange();
    return { ok: true, require: this.require };
  }

  setLocal(local) {
    this.local = cleanLocal(local);
    if (this.local) {
      this.enabled = true;
      this.active = `http://127.0.0.1:${this.local.port}`;
      if (!this.proxies.includes(this.active)) this.proxies.push(this.active);
    }
    this.notifyChange();
    return { ok: Boolean(this.local), local: this.local };
  }

  notifyChange() {
    if (this.onChange) void Promise.resolve().then(() => this.onChange(this)).catch(() => {});
  }

  describe() {
    const lines = [];
    const effective = this.effectiveProxy();
    if (!this.configured()) {
      lines.push('proxy: OFF, not configured');
      lines.push(`setup: ${PROXY_SETUP_LINE}`);
      lines.push('then it stays on every startup. /proxy require on = never fall back direct.');
    } else if (!this.enabled) {
      lines.push(`proxy: OFF (configured ${maskProxyUrl(this.active || this.envProxy()?.url || this.proxies[0] || '')}, /proxy on re-enables)`);
    } else {
      lines.push(`proxy: ON ${effective ? maskProxyUrl(effective.url) : '(none)'} (${this.source()}${this.require ? ', require/always, no direct fallback' : isUntrackable() ? ', untrackable, fail-closed, no direct fallback' : ', falls back direct with a warning if it fails'})`);
    }
    lines.push(`covers: ${PROXY_COVERAGE}`);
    lines.push(isUntrackable()
      ? 'direct by design: loopback only (NO_PROXY ignored in untrackable mode). Shell commands get proxy env; binaries can ignore env. Other apps are not covered.'
      : 'direct by design: loopback (local gateway/recon) and NO_PROXY hosts. Shell commands and other apps are not covered (untrackable mode exports proxy env to shells).');
    lines.push(`saved proxies: ${this.proxies.length ? this.proxies.map(maskProxyUrl).join(', ') : '(none)'}`);
    if (this.local) lines.push(`local proxy: 127.0.0.1:${this.local.port} auto-start ${this.local.autoStart ? 'on' : 'off'}${this.local.upstream ? ` via upstream ${maskProxyUrl(this.local.upstream)}` : ''}`);
    const envErr = proxyEnvError(this.env);
    if (envErr) lines.push(`env proxy ignored: ${envErr}`);
    return lines.join('\n');
  }
}

/** Auto-start the saved local forward proxy when proxy is enabled. */
export async function ensureLocalProxy(runtime = getProxyRuntime()) {
  if (!runtime?.enabled || !runtime.local?.autoStart) return { ok: true, running: false, skipped: true };
  const status = await localProxyStatus({ home: runtime.home }).catch(() => ({ running: false }));
  if (status.running && status.port === runtime.local.port) return { ok: true, running: true, port: status.port, pid: status.pid, already: true };
  if (status.running) await stopLocalProxy({ home: runtime.home }).catch(() => {});
  const spawned = await spawnLocalProxy({ port: runtime.local.port, home: runtime.home, upstream: runtime.local.upstream });
  if (!spawned.ok) return { ok: false, running: false, reason: spawned.reason };
  return { ok: true, running: true, port: spawned.port, pid: spawned.pid, started: true };
}

/** The process-wide runtime. The CLI registers its own; otherwise env-only. */
let currentRuntime = null;

export function setProxyRuntime(runtime) {
  currentRuntime = runtime || null;
  return currentRuntime;
}

export function getProxyRuntime() {
  // Library default: only TERMUX_CODE_PROXY, so a sandbox/host HTTPS_PROXY
  // never hijacks calls (or test stubs). The CLI registers its own runtime
  // and there the generic env vars count.
  if (!currentRuntime) currentRuntime = new ProxyRuntime({ env: process.env, genericEnvProxy: false });
  return currentRuntime;
}

export function resetProxyRuntime() {
  currentRuntime = null;
}

/** fetch() through the process-wide runtime (direct when no proxy applies). */
export async function proxyFetch(url, init = {}) {
  return getProxyRuntime().fetch(url, init);
}

/**
 * The agent's `proxy` tool. Actions: list, status, add, remove, use,
 * on, off, require, clear, test. Returns plain text. Mutations persist through the
 * runtime's onChange; the CLI registers one that saves settings.
 */
export async function runProxyTool(args = {}, { runtime = getProxyRuntime() } = {}) {
  const action = String(args?.action || 'list').trim().toLowerCase();
  const url = typeof args?.url === 'string' ? args.url.trim() : '';

  if (action === 'list' || action === 'status') {
    const local = await localProxyStatus({ home: runtime.home }).catch(() => null);
    const lines = [runtime.describe()];
    lines.push(local?.running ? `local spawned proxy: running on 127.0.0.1:${local.port} (pid ${local.pid})${local.upstream ? ` via upstream ${maskProxyUrl(local.upstream)}` : ''}` : 'local spawned proxy: not running (/proxy spawn starts one)');
    return lines.join('\n');
  }

  if (action === 'add') {
    if (!url) return 'proxy add needs a "url", e.g. {"action":"add","url":"http://user:pass@proxy.example.com:8080"}. Only proxies you supply — never invent one.';
    const res = runtime.add(url);
    return res.ok
      ? `Added proxy ${maskProxyUrl(res.proxy.url)}${res.active ? ' and set it active. It stays on every startup.' : '. Proxy stays on with the current active proxy.'}`
      : `Could not add proxy: ${res.reason}`;
  }

  if (action === 'remove') {
    if (!url) return 'proxy remove needs a "url".';
    const res = runtime.remove(url);
    return res.ok ? `Removed proxy ${maskProxyUrl(res.proxy.url)}.` : `Could not remove proxy: ${res.reason}`;
  }

  if (action === 'use') {
    if (!url) return 'proxy use needs a "url", or {"action":"clear"} to go direct.';
    const res = runtime.setActive(url);
    return res.ok
      ? `Active proxy is now ${maskProxyUrl(res.proxy.url)}. It stays on every startup until /proxy off.`
      : `Could not use proxy: ${res.reason}`;
  }

  if (action === 'on' || action === 'enable') {
    const res = runtime.on(url);
    if (!res.ok) return `Could not turn proxy on: ${res.reason}`;
    await ensureLocalProxy(runtime).catch(() => null);
    return runtime.effectiveProxy()
      ? `Proxy ON: ${maskProxyUrl(runtime.effectiveProxy().url)}. It stays on every startup. Covers ${PROXY_COVERAGE}.`
      : `Proxy is enabled but none is configured. Set one: ${PROXY_SETUP_LINE}`;
  }

  if (action === 'require' || action === 'always') {
    const value = !/^(off|false|no|0)$/i.test(url);
    runtime.setRequire(value);
    await ensureLocalProxy(runtime).catch(() => null);
    return value
      ? `Proxy require/always ON. No direct fallback. ${runtime.effectiveProxy() ? `Routing via ${maskProxyUrl(runtime.effectiveProxy().url)}.` : `None configured yet, calls will stop instead of going direct. Set one: ${PROXY_SETUP_LINE}`}`
      : 'Proxy require/always OFF. If the proxy fails, calls fall back direct with a warning.';
  }

  if (action === 'clear' || action === 'off' || action === 'disable') {
    runtime.off();
    return 'Proxy OFF. Calls go direct, including any env proxy, until /proxy on. The saved proxy is kept.';
  }

  if (action === 'test') {
    const target = url || PROXY_TEST_URL;
    const via = runtime.viaFor(target);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), PROXY_TEST_TIMEOUT_MS);
    const started = Date.now();
    try {
      const res = await runtime.fetch(target, { signal: ctl.signal });
      const text = await res.text().catch(() => '');
      return `Proxy test via ${via}: HTTP ${res.status} from ${target} in ${Date.now() - started}ms, ${text.length} chars received.`;
    } catch (err) {
      return `Proxy test via ${via} failed: ${err?.message || err}. Check the proxy address with proxy list, or clear it to go direct.`;
    } finally {
      clearTimeout(timer);
    }
  }

  return `Unknown proxy action: ${action}. Use list, status, add, remove, use, on, off, require, clear or test.`;
}

/* ---------- local proxy spawner ---------- */

/** True when something answers on 127.0.0.1:port. */
export function portOpen(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const sock = net.connect(port, host);
    sock.once('connect', () => { sock.destroy(); resolve(true); });
    sock.once('error', () => resolve(false));
  });
}

async function waitForPort(port, { tries = 50, delayMs = 100 } = {}) {
  for (let i = 0; i < tries; i++) {
    if (await portOpen(port)) return true;
    await new Promise((r) => setTimeout(r, delayMs));
  }
  return false;
}

/**
 * Start the local forward proxy (node lib/proxy-server.mjs, loopback only)
 * as a child of this session and record it. It stops when termux-code
 * exits; the next session auto-starts it again. Returns { ok, pid, port, url }.
 * A local proxy forwards from this machine: it does NOT change
 * geolocation. Only a remote proxy in another location does that.
 * `upstream` (a proxy URL) chains the spawned proxy through another
 * proxy, for networks where only that upstream reaches the internet.
 */
export async function spawnLocalProxy({ port = 8899, home = os.homedir(), upstream = null } = {}) {
  const stateFile = proxyStateFile(home);
  const existing = await localProxyStatus({ home }).catch(() => null);
  if (existing?.running) {
    return { ok: false, reason: `a local proxy is already running on 127.0.0.1:${existing.port} (pid ${existing.pid}); /proxy stop first` };
  }
  const p = Number(port);
  if (!Number.isInteger(p) || p < 1 || p > 65535) return { ok: false, reason: `bad port: ${port}` };
  if (await portOpen(p)) return { ok: false, reason: `port ${p} is already in use` };
  let up = null;
  if (upstream) {
    const parsed = parseProxyUrl(upstream);
    if (!parsed.ok) return { ok: false, reason: `bad upstream proxy: ${parsed.reason}` };
    if (parsed.proxy.socks) return { ok: false, reason: 'the local spawned proxy cannot chain through SOCKS5; /untrackable on runs Tor in this session instead' };
    up = parsed.proxy;
  }
  await fs.mkdir(proxyStateDir(home), { recursive: true });
  const logFd = await fs.open(proxyLogFile(home), 'a');
  const args = [proxyServerPath(), '--port', String(p), '--host', '127.0.0.1'];
  if (up) args.push('--upstream', up.url);
  const child = spawn(process.execPath, args, {
    stdio: ['ignore', logFd, logFd], detached: process.platform !== 'win32',
  });
  registerSessionChild('local-proxy', child, {
    port: p, label: 'local proxy',
    cleanup: () => { try { rmSync(stateFile, { force: true }); } catch { /* gone */ } },
  });
  try { logFd.close(); } catch { /* log stays open in the child */ }
  const started = await waitForPort(p);
  if (!started) {
    try { process.kill(child.pid, 'SIGKILL'); } catch { /* already gone */ }
    return { ok: false, reason: `local proxy on port ${p} did not start; see ${proxyLogFile(home)}` };
  }
  const state = { pid: child.pid, port: p, startedAt: new Date().toISOString(), upstream: up ? up.url : null };
  await fs.writeFile(stateFile, JSON.stringify(state, null, 2));
  return { ok: true, pid: child.pid, port: p, url: `http://127.0.0.1:${p}`, upstream: up ? up.url : null };
}

/** Stop the spawned local proxy, if one is running. */
export async function stopLocalProxy({ home = os.homedir() } = {}) {
  const stateFile = proxyStateFile(home);
  const ours = sessionChild('local-proxy');
  if (ours) {
    await stopSessionChild('local-proxy');
    await fs.rm(stateFile, { force: true }).catch(() => {});
    return { ok: true, port: ours.port, pid: ours.pid };
  }
  const state = await localProxyStatus({ home }).catch(() => null);
  if (!state?.running) {
    await fs.rm(stateFile, { force: true }).catch(() => {});
    return { ok: false, reason: 'no local proxy is running' };
  }
  try { process.kill(state.pid, 'SIGTERM'); } catch { /* already gone */ }
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 100));
    try { process.kill(state.pid, 0); } catch { break; }
  }
  try { process.kill(state.pid, 'SIGKILL'); } catch { /* already gone */ }
  await fs.rm(stateFile, { force: true }).catch(() => {});
  return { ok: true, port: state.port, pid: state.pid };
}

/** Status of the spawned local proxy: { running, pid, port, upstream } or { running:false }. */
export async function localProxyStatus({ home = os.homedir() } = {}) {
  let state = null;
  try {
    state = JSON.parse(await fs.readFile(proxyStateFile(home), 'utf8'));
  } catch {
    return { running: false };
  }
  if (!state?.pid || !state?.port) return { running: false };
  let alive = false;
  try {
    process.kill(state.pid, 0);
    alive = true;
  } catch {
    alive = false;
  }
  const open = await portOpen(state.port);
  if (!alive || !open) {
    await fs.rm(proxyStateFile(home), { force: true }).catch(() => {});
    return { running: false };
  }
  return { running: true, pid: state.pid, port: state.port, startedAt: state.startedAt || null, upstream: state.upstream || null, inSession: sessionChild('local-proxy')?.pid === state.pid };
}
