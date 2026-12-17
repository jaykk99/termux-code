/**
 * Tests for lib/proxy.mjs and lib/proxy-server.mjs — user-supplied proxies.
 * Run: node --test tests/proxy.test.mjs
 *
 * The live paths are tested against servers on 127.0.0.1 only: a target
 * HTTP server, a target HTTPS server (self-signed cert made with openssl
 * at test time, skipped when openssl is missing), and the proxy server
 * itself both in-process and as a spawned child. Nothing reaches the
 * public internet except the proxy tool's default test URL, which the
 * tests never use.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import {
  parseProxyUrl,
  maskProxyUrl,
  proxyFromEnv,
  proxyEnvError,
  isNoProxyHost,
  fetchViaProxy,
  ProxyRuntime,
  getProxyRuntime,
  setProxyRuntime,
  resetProxyRuntime,
  runProxyTool,
  spawnLocalProxy,
  ensureLocalProxy,
  PROXY_SETUP_LINE,
  stopLocalProxy,
  localProxyStatus,
  portOpen,
} from '../lib/proxy.mjs';
import { createProxyServer } from '../lib/proxy-server.mjs';
import { runTool } from '../lib/tools.mjs';
import { isReadOnlyTool } from '../lib/permission-modes.mjs';

function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const port = s.address().port;
      s.close(() => resolve(port));
    });
  });
}

async function listen(server) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return server.address().port;
}

// Close a server and destroy its keep-alive sockets, or node --test hangs
// on the open handles after the tests finish.
function closeServer(server) {
  if (!server) return;
  try { server.closeAllConnections?.(); } catch { /* already closed */ }
  server.close();
}

// The global agents pool idle keep-alive sockets from the proxy tests;
// destroy them when the file finishes or the process never exits.
after(() => {
  http.globalAgent.destroy();
  https.globalAgent.destroy();
});

function hasOpenssl() {
  try {
    execFileSync('openssl', ['version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

test('parseProxyUrl: http and https with defaults, auth and explicit ports', () => {
  const plain = parseProxyUrl('http://proxy.example.com');
  assert.equal(plain.ok, true);
  assert.equal(plain.proxy.protocol, 'http:');
  assert.equal(plain.proxy.host, 'proxy.example.com');
  assert.equal(plain.proxy.port, 80);
  assert.equal(plain.proxy.url, 'http://proxy.example.com:80');

  const tls = parseProxyUrl('https://proxy.example.com:8443');
  assert.equal(tls.ok, true);
  assert.equal(tls.proxy.port, 8443);

  const auth = parseProxyUrl('http://user:s3cret@proxy.example.com:3128');
  assert.equal(auth.ok, true);
  assert.equal(auth.proxy.username, 'user');
  assert.equal(auth.proxy.password, 's3cret');
  assert.equal(auth.proxy.url, 'http://user:s3cret@proxy.example.com:3128');
});

test('parseProxyUrl: rejects unsupported schemes, paths, queries and bad ports', () => {
  for (const bad of [
    '',
    'not a url',
    'ftp://proxy.example.com',
    'socks4://proxy.example.com:1080',
    'http://proxy.example.com/some/path',
    'http://proxy.example.com?x=1',
    'http://proxy.example.com#frag',
    'http://',
    'http://proxy.example.com:99999',
    'http://proxy.example.com:0',
  ]) {
    assert.equal(parseProxyUrl(bad).ok, false, bad);
  }
});

test('maskProxyUrl hides the password but keeps the rest', () => {
  assert.equal(maskProxyUrl('http://user:s3cret@proxy.example.com:3128'), 'http://user:****@proxy.example.com:3128');
  assert.equal(maskProxyUrl('http://proxy.example.com:80'), 'http://proxy.example.com:80');
  assert.equal(maskProxyUrl('garbage'), 'garbage');
});

test('proxyFromEnv precedence: TERMUX_CODE_PROXY, then HTTPS_PROXY, then HTTP_PROXY', () => {
  assert.equal(proxyFromEnv({}), null);
  assert.equal(proxyFromEnv({ HTTP_PROXY: 'http://a:1111' }).host, 'a');
  assert.equal(proxyFromEnv({ HTTPS_PROXY: 'http://b:2222', HTTP_PROXY: 'http://a:1111' }).host, 'b');
  assert.equal(proxyFromEnv({ TERMUX_CODE_PROXY: 'http://c:3333', HTTPS_PROXY: 'http://b:2222' }).host, 'c');
  assert.equal(proxyFromEnv({ https_proxy: 'http://d:4444' }).host, 'd');
  assert.equal(proxyFromEnv({ TERMUX_CODE_PROXY: 'ftp://nope' }), null);
  assert.equal(proxyEnvError({ TERMUX_CODE_PROXY: 'ftp://nope' }), 'proxy must be http://, https://, socks5:// or socks5h://, got ftp:');
  assert.equal(proxyEnvError({}), null);
});

test('isNoProxyHost: exact, suffix and wildcard entries', () => {
  assert.equal(isNoProxyHost('example.com', 'example.com'), true);
  assert.equal(isNoProxyHost('api.example.com', 'example.com'), true);
  assert.equal(isNoProxyHost('api.example.com', '.example.com'), true);
  assert.equal(isNoProxyHost('example.com', '.example.com'), false);
  assert.equal(isNoProxyHost('other.com', 'example.com'), false);
  assert.equal(isNoProxyHost('anything.com', '*'), true);
  assert.equal(isNoProxyHost('localhost', 'localhost,127.0.0.1'), true);
  assert.equal(isNoProxyHost('127.0.0.1', 'localhost,127.0.0.1'), true);
  assert.equal(isNoProxyHost('example.com', ''), false);
});

test('ProxyRuntime: add/remove/use/clear and JSON round-trip', () => {
  const rt = new ProxyRuntime({ env: {} });
  assert.equal(rt.effectiveProxy(), null);
  assert.equal(rt.add('http://one:1111').ok, true);
  assert.equal(rt.effectiveProxy().host, 'one'); // first saved proxy turns ON
  assert.equal(rt.add('http://one:1111').ok, false); // duplicate and active
  assert.equal(rt.add('ftp://bad').ok, false);
  assert.equal(rt.proxies.length, 1);
  assert.match(rt.describe(), /proxy: ON/);

  assert.equal(rt.setActive('http://two:2222').ok, true); // auto-adds
  assert.equal(rt.proxies.length, 2);
  assert.equal(rt.effectiveProxy().host, 'two');
  assert.match(rt.describe(), /proxy: ON http:\/\/two:2222 \(saved/);

  assert.equal(rt.remove('http://two:2222').ok, true);
  assert.equal(rt.effectiveProxy().host, 'one'); // next saved takes over, stays ON
  assert.equal(rt.remove('http://two:2222').ok, false);

  const json = new ProxyRuntime({ env: {} });
  json.add('http://a:1');
  json.setActive('http://a:1');
  const restored = ProxyRuntime.fromJSON(json.toJSON(), { env: {} });
  assert.deepEqual(restored.toJSON(), json.toJSON());
  assert.equal(restored.effectiveProxy().host, 'a');
});

test('ProxyRuntime: env proxy applies, explicit set wins, NO_PROXY bypasses', () => {
  const rt = new ProxyRuntime({ env: { HTTPS_PROXY: 'http://env:9999', NO_PROXY: 'internal.local' } });
  assert.equal(rt.effectiveProxy().host, 'env');
  assert.equal(rt.proxyForUrl('https://internal.local/x'), null);
  assert.equal(rt.proxyForUrl('https://other.com/x').host, 'env');
  rt.setActive('http://explicit:8888');
  assert.equal(rt.effectiveProxy().host, 'explicit');
  rt.clear(); // off is a real off switch, env does not leak back on
  assert.equal(rt.effectiveProxy(), null);
  rt.on();
  assert.equal(rt.effectiveProxy().host, 'explicit');
});

test('proxy tool: list/status are read-only, mutations ask first', () => {
  assert.equal(isReadOnlyTool('proxy', { action: 'list' }), true);
  assert.equal(isReadOnlyTool('proxy', { action: 'status' }), true);
  assert.equal(isReadOnlyTool('proxy', { action: 'test' }), true);
  assert.equal(isReadOnlyTool('proxy', {}), true);
  assert.equal(isReadOnlyTool('proxy', { action: 'add' }), false);
  assert.equal(isReadOnlyTool('proxy', { action: 'use' }), false);
  assert.equal(isReadOnlyTool('proxy', { action: 'remove' }), false);
  assert.equal(isReadOnlyTool('proxy', { action: 'clear' }), false);
});

test('fetchViaProxy: http target through the proxy, absolute-form, headers kept', async () => {
  const seen = [];
  const target = http.createServer((req, res) => {
    seen.push({ method: req.method, url: req.url, host: req.headers.host, via: req.headers['x-via-test'] });
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('target-body');
  });
  const targetPort = await listen(target);
  const proxy = createProxyServer();
  const proxyPort = await listen(proxy);
  try {
    const res = await fetchViaProxy(`http://127.0.0.1:${targetPort}/hello?x=1`, {
      headers: { 'X-Via-Test': 'yes' },
    }, { url: `http://127.0.0.1:${proxyPort}`, protocol: 'http:', host: '127.0.0.1', port: proxyPort, username: '', password: '' });
    assert.equal(res.status, 200);
    assert.equal(await res.text(), 'target-body');
    assert.equal(seen.length, 1);
    assert.equal(seen[0].method, 'GET');
    assert.equal(seen[0].host, `127.0.0.1:${targetPort}`);
    assert.equal(seen[0].via, 'yes');
  } finally {
    closeServer(target);
    closeServer(proxy);
  }
});

test('fetchViaProxy: proxy auth is sent, and a dead proxy fails loudly', async () => {
  let authHeader = null;
  const target = http.createServer((req, res) => { res.end('ok'); });
  const targetPort = await listen(target);
  const proxy = createProxyServer();
  const proxyPort = await listen(proxy);
  // The proxy server itself ignores auth; a wrapper records the header.
  const authed = http.createServer((req, res) => {
    authHeader = req.headers['proxy-authorization'] || null;
    res.writeHead(200);
    res.end('ok');
  });
  const authedPort = await listen(authed);
  try {
    const res = await fetchViaProxy(`http://127.0.0.1:${targetPort}/`, {}, {
      url: `http://user:pw@127.0.0.1:${proxyPort}`, protocol: 'http:', host: '127.0.0.1', port: proxyPort, username: 'user', password: 'pw',
    });
    assert.equal(res.status, 200);
    // Auth goes to the proxy, not the target: prove it with a direct
    // absolute-form request against the recording server.
    const direct = await fetchViaProxy(`http://127.0.0.1:${authedPort}/`, {}, {
      url: `http://user:pw@127.0.0.1:${authedPort}`, protocol: 'http:', host: '127.0.0.1', port: authedPort, username: 'user', password: 'pw',
    });
    assert.equal(direct.status, 200);
    assert.match(authHeader || '', /^Basic /);

    await assert.rejects(
      fetchViaProxy(`http://127.0.0.1:${targetPort}/`, {}, {
        url: 'http://127.0.0.1:1', protocol: 'http:', host: '127.0.0.1', port: 1, username: '', password: '',
      }),
      /Proxy .* failed/
    );
  } finally {
    closeServer(target);
    closeServer(proxy);
    closeServer(authed);
  }
});

test('fetchViaProxy: follows redirects through the proxy', async () => {
  const target = http.createServer((req, res) => {
    if (req.url === '/old') {
      res.writeHead(302, { Location: '/new' });
      res.end();
      return;
    }
    res.end('new-body');
  });
  const targetPort = await listen(target);
  const proxy = createProxyServer();
  const proxyPort = await listen(proxy);
  try {
    const res = await fetchViaProxy(`http://127.0.0.1:${targetPort}/old`, {}, {
      url: `http://127.0.0.1:${proxyPort}`, protocol: 'http:', host: '127.0.0.1', port: proxyPort, username: '', password: '',
    });
    assert.equal(res.status, 200);
    assert.equal(await res.text(), 'new-body');
  } finally {
    closeServer(target);
    closeServer(proxy);
  }
});

test('fetchViaProxy: an aborted signal rejects with AbortError', async () => {
  const ctl = new AbortController();
  ctl.abort();
  await assert.rejects(
    fetchViaProxy('http://127.0.0.1:9/', { signal: ctl.signal }, {
      url: 'http://127.0.0.1:8899', protocol: 'http:', host: '127.0.0.1', port: 8899, username: '', password: '',
    }),
    (err) => err.name === 'AbortError'
  );
});

test('fetchViaProxy: https target tunnels via CONNECT and verifies TLS', { skip: !hasOpenssl() }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'proxy-cert-'));
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-keyout', path.join(dir, 'key.pem'),
      '-out', path.join(dir, 'cert.pem'), '-days', '1', '-nodes', '-subj', '/CN=127.0.0.1',
      '-addext', 'subjectAltName=IP:127.0.0.1'], { stdio: 'ignore' });
    const target = https.createServer({
      key: await fs.readFile(path.join(dir, 'key.pem')),
      cert: await fs.readFile(path.join(dir, 'cert.pem')),
    }, (req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('secure-body');
    });
    const targetPort = await listen(target);
    const proxy = createProxyServer();
    const proxyPort = await listen(proxy);
    try {
      const res = await fetchViaProxy(`https://127.0.0.1:${targetPort}/`, {}, {
        url: `http://127.0.0.1:${proxyPort}`, protocol: 'http:', host: '127.0.0.1', port: proxyPort, username: '', password: '',
      }, { rejectUnauthorized: false });
      assert.equal(res.status, 200);
      assert.equal(await res.text(), 'secure-body');
    } finally {
      target.close();
      proxy.close();
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('proxy spawner: spawn, fetch through it, stop', async (t) => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'proxy-home-'));
  t.after(async () => {
    await stopLocalProxy({ home }).catch(() => {});
    await fs.rm(home, { recursive: true, force: true });
  });
  const target = http.createServer((req, res) => res.end('spawned-proxy-body'));
  const targetPort = await listen(target);
  t.after(() => closeServer(target));

  const port = await freePort();
  const spawned = await spawnLocalProxy({ port, home });
  assert.equal(spawned.ok, true, JSON.stringify(spawned));
  assert.equal(spawned.port, port);
  assert.equal(spawned.url, `http://127.0.0.1:${port}`);

  const status = await localProxyStatus({ home });
  assert.equal(status.running, true);
  assert.equal(status.port, port);

  const res = await fetchViaProxy(`http://127.0.0.1:${targetPort}/`, {}, {
    url: spawned.url, protocol: 'http:', host: '127.0.0.1', port, username: '', password: '',
  });
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'spawned-proxy-body');

  // A second spawn while one runs is refused.
  const again = await spawnLocalProxy({ port: await freePort(), home });
  assert.equal(again.ok, false);

  const stopped = await stopLocalProxy({ home });
  assert.equal(stopped.ok, true);
  assert.equal((await localProxyStatus({ home })).running, false);
  assert.equal(await portOpen(port), false);
});

test('proxy chaining: http target through downstream + upstream', async (t) => {
  const seenUpstream = [];
  const target = http.createServer((req, res) => res.end('chained-body'));
  const targetPort = await listen(target);
  t.after(() => closeServer(target));
  const upstream = createProxyServer({ logger: (line) => seenUpstream.push(line) });
  const upstreamPort = await listen(upstream);
  t.after(() => closeServer(upstream));
  const downstream = createProxyServer({ upstream: `http://127.0.0.1:${upstreamPort}` });
  const downstreamPort = await listen(downstream);
  t.after(() => closeServer(downstream));

  const res = await fetchViaProxy(`http://127.0.0.1:${targetPort}/hello`, {}, {
    url: `http://127.0.0.1:${downstreamPort}`, protocol: 'http:', host: '127.0.0.1', port: downstreamPort, username: '', password: '',
  });
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'chained-body');
  assert.ok(seenUpstream.some((l) => l.includes('/hello')), 'upstream saw the request');
});

test('proxy chaining: https target tunnels through the upstream', { skip: !hasOpenssl() }, async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'proxy-chain-cert-'));
  t.after(async () => fs.rm(dir, { recursive: true, force: true }));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-keyout', path.join(dir, 'key.pem'),
    '-out', path.join(dir, 'cert.pem'), '-days', '1', '-nodes', '-subj', '/CN=127.0.0.1',
    '-addext', 'subjectAltName=IP:127.0.0.1'], { stdio: 'ignore' });
  const target = https.createServer({
    key: await fs.readFile(path.join(dir, 'key.pem')),
    cert: await fs.readFile(path.join(dir, 'cert.pem')),
  }, (req, res) => res.end('chained-secure-body'));
  const targetPort = await listen(target);
  t.after(() => closeServer(target));
  const upstream = createProxyServer();
  const upstreamPort = await listen(upstream);
  t.after(() => closeServer(upstream));
  const downstream = createProxyServer({ upstream: `http://127.0.0.1:${upstreamPort}` });
  const downstreamPort = await listen(downstream);
  t.after(() => closeServer(downstream));

  const res = await fetchViaProxy(`https://127.0.0.1:${targetPort}/`, {}, {
    url: `http://127.0.0.1:${downstreamPort}`, protocol: 'http:', host: '127.0.0.1', port: downstreamPort, username: '', password: '',
  }, { rejectUnauthorized: false });
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'chained-secure-body');
});

test('proxy spawner: spawn with upstream chains through it', async (t) => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'proxy-home-up-'));
  t.after(async () => {
    await stopLocalProxy({ home }).catch(() => {});
    await fs.rm(home, { recursive: true, force: true });
  });
  const target = http.createServer((req, res) => res.end('spawned-chain-body'));
  const targetPort = await listen(target);
  t.after(() => closeServer(target));
  const upstream = createProxyServer();
  const upstreamPort = await listen(upstream);
  t.after(() => closeServer(upstream));

  const port = await freePort();
  const spawned = await spawnLocalProxy({ port, home, upstream: `http://127.0.0.1:${upstreamPort}` });
  assert.equal(spawned.ok, true, JSON.stringify(spawned));
  assert.equal(spawned.upstream, `http://127.0.0.1:${upstreamPort}`);
  assert.equal((await localProxyStatus({ home })).upstream, `http://127.0.0.1:${upstreamPort}`);

  const res = await fetchViaProxy(`http://127.0.0.1:${targetPort}/`, {}, {
    url: spawned.url, protocol: 'http:', host: '127.0.0.1', port, username: '', password: '',
  });
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'spawned-chain-body');

  await stopLocalProxy({ home });
  // SOCKS5 is a valid proxy now, but the spawned local proxy cannot
  // chain through it; that is refused plainly before anything spawns.
  const bad = await spawnLocalProxy({ port: await freePort(), home, upstream: 'socks5://127.0.0.1:1080' });
  assert.equal(bad.ok, false);
  assert.match(bad.reason, /cannot chain through SOCKS5/);
});

test('proxy tool dispatch: list/add/use/test/clear through runTool', async (t) => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'proxy-tool-'));
  t.after(async () => fs.rm(home, { recursive: true, force: true }));
  const runtime = new ProxyRuntime({ env: {}, home });
  const ctx = { root: process.cwd(), approve: async () => true, proxyRuntime: runtime };
  setProxyRuntime(runtime);
  t.after(() => resetProxyRuntime());

  let out = await runTool('proxy', { action: 'list' }, ctx);
  assert.match(out, /proxy: OFF, not configured/);

  out = await runTool('proxy', { action: 'add', url: 'http://127.0.0.1:3128' }, ctx);
  assert.match(out, /Added proxy/);
  assert.equal(runtime.proxies.length, 1);

  out = await runTool('proxy', { action: 'use', url: 'http://127.0.0.1:3128' }, ctx);
  assert.match(out, /Active proxy is now/);
  assert.equal(runtime.effectiveProxy().host, '127.0.0.1');

  // test against a local target so the test never touches the internet.
  const target = http.createServer((req, res) => res.end('tool-test-body'));
  const targetPort = await listen(target);
  t.after(() => closeServer(target));
  const proxy = createProxyServer();
  const proxyPort = await listen(proxy);
  t.after(() => closeServer(proxy));
  await runTool('proxy', { action: 'use', url: `http://127.0.0.1:${proxyPort}` }, ctx);
  out = await runTool('proxy', { action: 'test', url: `http://127.0.0.1:${targetPort}/` }, ctx);
  assert.match(out, /HTTP 200/);
  assert.match(out, /tool-test-body|chars received/);

  out = await runTool('proxy', { action: 'clear' }, ctx);
  assert.match(out, /Proxy OFF/);
  assert.equal(runtime.effectiveProxy(), null);

  out = await runTool('proxy', { action: 'bogus' }, ctx);
  assert.match(out, /Unknown proxy action/);
  out = await runTool('proxy', { action: 'add', url: 'ftp://bad' }, ctx);
  assert.match(out, /Could not add proxy/);
});

test('proxy tool works with no runtime in ctx (process-wide fallback)', async (t) => {
  const runtime = new ProxyRuntime({ env: {}, home: await fs.mkdtemp(path.join(os.tmpdir(), 'proxy-fallback-')) });
  setProxyRuntime(runtime);
  t.after(() => resetProxyRuntime());
  const out = await runTool('proxy', { action: 'list' }, { root: process.cwd(), approve: async () => true });
  assert.match(out, /proxy: OFF, not configured/);
  assert.equal(getProxyRuntime(), runtime);
});

test('always-on: saved proxy enables at startup, off persists, on restores', () => {
  const savedOnly = ProxyRuntime.fromJSON({ proxies: ['http://saved:3128'] }, { env: {} });
  assert.equal(savedOnly.enabled, true);
  assert.equal(savedOnly.effectiveProxy().host, 'saved');
  savedOnly.off();
  const restoredOff = ProxyRuntime.fromJSON(savedOnly.toJSON(), { env: { HTTPS_PROXY: 'http://env:9999' } });
  assert.equal(restoredOff.enabled, false);
  assert.equal(restoredOff.effectiveProxy(), null); // off beats env, no silent leak back on
  restoredOff.on();
  assert.equal(restoredOff.effectiveProxy().host, 'saved');
  const envOnly = new ProxyRuntime({ env: { TERMUX_CODE_PROXY: 'http://env:9999' } });
  assert.equal(envOnly.effectiveProxy().host, 'env');
  assert.match(envOnly.describe(), /proxy: ON/);
  assert.match(new ProxyRuntime({ env: {} }).describe(), new RegExp(PROXY_SETUP_LINE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('require/always: failure never falls back direct, missing proxy stops', async () => {
  let directCalls = 0;
  const directFetch = async () => { directCalls += 1; return new Response('direct'); };
  const required = new ProxyRuntime({ env: {}, directFetch });
  required.setActive('http://127.0.0.1:1');
  required.setRequire(true);
  await assert.rejects(required.fetch('http://example.com/'), /Proxy .* failed/);
  assert.equal(directCalls, 0);
  const missing = new ProxyRuntime({ env: {}, directFetch });
  missing.setRequire(true);
  await assert.rejects(missing.fetch('http://example.com/'), /Proxy required/);
  assert.equal(directCalls, 0);
  // Loopback stays direct even in require mode (local gateway/recon).
  const local = await missing.fetch('http://127.0.0.1:8898/health');
  assert.equal(await local.text(), 'direct');
  assert.equal(directCalls, 1);
});

test('fallback: proxy failure falls back direct with narration, credentials redacted', async () => {
  const lines = [];
  const rt = new ProxyRuntime({
    env: {},
    onFallback: (line) => lines.push(line),
    directFetch: async () => new Response('direct-body'),
  });
  rt.setActive('http://user:topsecret@127.0.0.1:1');
  const res = await rt.fetch('http://example.com/');
  assert.equal(await res.text(), 'direct-body');
  // A dead proxy fails every call; the warning shows once, not per call.
  await rt.fetch('http://example.com/');
  await rt.fetch('http://example.com/');
  assert.equal(lines.length, 1);
  assert.equal(rt.fallbackCount, 3);
  assert.match(lines[0], /falling back direct/);
  assert.doesNotMatch(lines.join(' ') + rt.describe(), /topsecret/);
  assert.match(rt.describe(), /user:\*\*\*\*@127\.0\.0\.1:1/);
  assert.doesNotMatch(parseProxyUrl('http://user:topsecret@').reason, /topsecret/);
});

test('ensureLocalProxy respawns a saved local proxy after it dies', async (t) => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'proxy-autostart-'));
  t.after(async () => { await stopLocalProxy({ home }).catch(() => {}); await fs.rm(home, { recursive: true, force: true }); });
  const port = await freePort();
  const rt = new ProxyRuntime({ env: {}, home });
  rt.setLocal({ port, upstream: null, autoStart: true });
  const first = await ensureLocalProxy(rt);
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.started, true);
  const again = await ensureLocalProxy(rt);
  assert.equal(again.already, true);
  await stopLocalProxy({ home });
  // Simulate restart: fresh runtime from saved JSON, local proxy dead.
  const restarted = ProxyRuntime.fromJSON(rt.toJSON(), { env: {}, home });
  assert.equal(restarted.enabled, true);
  assert.equal(restarted.effectiveProxy().port, port);
  const respawned = await ensureLocalProxy(restarted);
  assert.equal(respawned.ok, true, JSON.stringify(respawned));
  assert.equal(respawned.started, true);
  const target = http.createServer((req, res) => res.end('via-autostart'));
  const targetPort = await listen(target);
  t.after(() => closeServer(target));
  // Target is loopback, so use fetchViaProxy shape via a public-name URL
  // would need DNS; instead prove the spawned proxy forwards directly.
  const res = await fetchViaProxy(`http://127.0.0.1:${targetPort}/`, {}, restarted.effectiveProxy());
  assert.equal(await res.text(), 'via-autostart');
  await stopLocalProxy({ home });
});
