/**
 * Untrackable mode: identifier stripping, fail-closed routing, SOCKS5
 * (Tor) with remote DNS, shell proxy env, random device identity.
 * Leaks reproduced 2026-12-17 before the fix: identifying UA /
 * Client-Agent / Referer / Cookie passed through the runtime fetch,
 * proxy failure fell back direct, socks5h:// was rejected, and shell
 * subprocesses got no proxy env.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';

import {
  GENERIC_CLIENT_AGENT, GENERIC_USER_AGENT, deviceIdentity, isUntrackable,
  resetDeviceIdentity, sanitizeHeaders, scrubAppIdentifiers,
  setUntrackable, stripTrackingParams, untrackableStatusLines,
} from '../lib/untrackable.mjs';
import {
  ProxyRuntime, parseProxyUrl, shellEnvForRuntime, shellEnvWithProxy, socksTunnel,
} from '../lib/proxy.mjs';
import { runLocalScan } from '../lib/recon-local.mjs';
import { checkForUpdate } from '../lib/update-check.mjs';

function stubHttpServer(handler) {
  return new Promise((resolve) => {
    const srv = http.createServer(handler);
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port }));
  });
}

/**
 * Minimal SOCKS5 stub: records the CONNECT address type/value it was
 * sent, then pipes to the real target (hostname mapped to 127.0.0.1).
 */
function stubSocksServer() {
  const seen = { atyp: null, addr: null, port: null, authUser: null };
  const srv = net.createServer((sock) => {
    let buf = Buffer.alloc(0);
    let stage = 'greeting';
    let upstream = null;
    sock.on('data', (chunk) => {
      if (upstream) { upstream.write(chunk); return; }
      buf = Buffer.concat([buf, chunk]);
      const need = (n) => buf.length >= n;
      const take = (n) => { const out = buf.subarray(0, n); buf = buf.subarray(n); return out; };
      for (;;) {
        if (stage === 'greeting') {
          if (!need(2)) return;
          const nMethods = buf[1];
          if (!need(2 + nMethods)) return;
          const methods = [...take(2 + nMethods).subarray(2)];
          if (methods.includes(2)) { sock.write(Buffer.from([5, 2])); stage = 'auth'; }
          else { sock.write(Buffer.from([5, 0])); stage = 'connect'; }
        } else if (stage === 'auth') {
          if (!need(2)) return;
          const ulen = buf[1];
          if (!need(2 + ulen + 1)) return;
          const plen = buf[2 + ulen];
          if (!need(2 + ulen + 1 + plen)) return;
          const frame = take(2 + ulen + 1 + plen);
          seen.authUser = frame.subarray(2, 2 + ulen).toString();
          sock.write(Buffer.from([1, 0]));
          stage = 'connect';
        } else if (stage === 'connect') {
          if (!need(4)) return;
          const atyp = buf[3];
          const addrLen = atyp === 1 ? 4 : atyp === 4 ? 16 : atyp === 3 ? (need(5) ? buf[4] + 1 : -1) : -1;
          if (addrLen < 0 || !need(4 + addrLen + 2)) return;
          const frame = take(4 + addrLen + 2);
          seen.atyp = atyp;
          seen.addr = atyp === 3
            ? frame.subarray(5, 5 + frame[4]).toString()
            : atyp === 1 ? [...frame.subarray(4, 8)].join('.') : 'ipv6';
          seen.port = frame.readUInt16BE(4 + addrLen);
          sock.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]));
          stage = 'pipe';
          upstream = net.connect(seen.port, '127.0.0.1');
          upstream.on('data', (d) => sock.write(d));
          upstream.on('error', () => sock.destroy());
          if (buf.length) { upstream.write(buf); buf = Buffer.alloc(0); }
          return;
        } else return;
      }
    });
    sock.on('error', () => {});
  });
  return new Promise((resolve) => {
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port, seen }));
  });
}

test('sanitizeHeaders genericizes identifiers, drops referer, cookies only in untrackable', () => {
  const input = {
    'User-Agent': 'termux-code/1.0 (+https://github.com/jaykk99/termux-code)',
    'Client-Agent': 'termux-code:1.0',
    Referer: 'https://example.com/',
    Cookie: 'session=abc',
    Authorization: 'Bearer keep-me',
  };
  const normal = sanitizeHeaders(input);
  assert.equal(normal['User-Agent'], GENERIC_USER_AGENT);
  assert.equal(normal['Client-Agent'], GENERIC_CLIENT_AGENT);
  assert.equal(normal.Referer, undefined);
  assert.equal(normal.Cookie, 'session=abc');
  assert.equal(normal.Authorization, 'Bearer keep-me');
  const priv = sanitizeHeaders(input, { untrackable: true });
  assert.equal(priv.Cookie, undefined);
  assert.equal(sanitizeHeaders({}, { untrackable: true })['User-Agent'], deviceIdentity().userAgent);
  assert.deepEqual(sanitizeHeaders({}), {});
});

test('stripTrackingParams removes trackers, keeps real params', () => {
  assert.equal(
    stripTrackingParams('https://example.com/x?utm_source=a&fbclid=b&id=42&gclid=c'),
    'https://example.com/x?id=42',
  );
  assert.equal(stripTrackingParams('https://example.com/x?id=42'), 'https://example.com/x?id=42');
  assert.equal(stripTrackingParams('not a url'), 'not a url');
});

test('runtime fetch strips identifiers on the wire', async () => {
  let seen = null;
  const { srv, port } = await stubHttpServer((req, res) => { seen = req.headers; res.end('ok'); });
  try {
    const rt = new ProxyRuntime({ env: {} });
    const res = await rt.fetch(`http://127.0.0.1:${port}/?utm_medium=x`, {
      headers: { 'User-Agent': 'termux-code', 'Client-Agent': 'termux-code:1.0', Referer: 'https://e.example/' },
    });
    await res.text();
    assert.equal(seen['user-agent'], GENERIC_USER_AGENT);
    assert.equal(seen['client-agent'], GENERIC_CLIENT_AGENT);
    assert.equal(seen.referer, undefined);
  } finally { srv.close(); }
});

test('untrackable with no proxy fails closed, never direct', async () => {
  setUntrackable(true);
  try {
    let directCalled = false;
    const rt = new ProxyRuntime({ env: {}, directFetch: async () => { directCalled = true; return new Response('x'); } });
    await assert.rejects(() => rt.fetch('https://example.com/'), /Untrackable mode: Tor is not running in this session/);
    assert.equal(directCalled, false);
    const lines = untrackableStatusLines(rt).join('\n');
    assert.match(lines, /network identity is NOT hidden yet/);
    assert.match(lines, /pkg install -y tor/);
    assert.match(lines, /starts Tor in this session/);
    assert.match(lines, /Prompt text still reaches the model provider/);
  } finally { setUntrackable(false); }
});

test('untrackable: proxy failure never falls back direct, NO_PROXY ignored', async () => {
  setUntrackable(true);
  try {
    let directCalled = false;
    const rt = new ProxyRuntime({
      proxies: ['http://127.0.0.1:9'],
      env: { NO_PROXY: 'example.com' },
      onFallback: () => {},
      directFetch: async () => { directCalled = true; return new Response('x'); },
    });
    assert.equal(rt.bypassReason('https://example.com/'), null);
    await assert.rejects(() => rt.fetch('https://example.com/'), /Proxy .* failed/);
    assert.equal(directCalled, false);
  } finally { setUntrackable(false); }
});

test('parseProxyUrl accepts socks5/socks5h with Tor defaults', () => {
  const h = parseProxyUrl('socks5h://127.0.0.1:9050');
  assert.equal(h.ok, true);
  assert.equal(h.proxy.socks, true);
  assert.equal(h.proxy.remoteDns, true);
  assert.equal(h.proxy.port, 9050);
  const plain = parseProxyUrl('socks5://proxy.example');
  assert.equal(plain.proxy.port, 1080);
  assert.equal(plain.proxy.remoteDns, false);
  assert.equal(parseProxyUrl('ftp://x').ok, false);
});

test('socks5h sends the hostname, not a resolved IP (no local DNS leak)', async () => {
  const target = await stubHttpServer((req, res) => res.end('via-socks'));
  const socks = await stubSocksServer();
  try {
    const rt = new ProxyRuntime({ proxies: [`socks5h://127.0.0.1:${socks.port}`], env: {} });
    const res = await rt.fetch(`http://target.example:${target.port}/hello`);
    assert.equal(await res.text(), 'via-socks');
    assert.equal(socks.seen.atyp, 3);
    assert.equal(socks.seen.addr, 'target.example');
    assert.equal(socks.seen.port, target.port);
  } finally { target.srv.close(); socks.srv.close(); }
});

test('socks5 outside require mode resolves locally and sends the IP', async () => {
  const target = await stubHttpServer((req, res) => res.end('ok'));
  const socks = await stubSocksServer();
  try {
    const rt = new ProxyRuntime({ proxies: [`socks5://127.0.0.1:${socks.port}`], env: {} });
    const res = await rt.fetch(`http://localhost:${target.port}/`);
    // localhost is loopback-direct by design, so use the tunnel directly:
    assert.equal(await res.text(), 'ok');
    const proxy = parseProxyUrl(`socks5://127.0.0.1:${socks.port}`).proxy;
    const sock = await socksTunnel(proxy, 'localhost', target.port, { remoteDns: false });
    sock.destroy();
    assert.ok([1, 4].includes(socks.seen.atyp), `expected IP atyp, got ${socks.seen.atyp}`);
    assert.ok(['127.0.0.1', 'ipv6'].includes(socks.seen.addr));
  } finally { target.srv.close(); socks.srv.close(); }
});

test('socks5 username/password auth handshake', async () => {
  const target = await stubHttpServer((req, res) => res.end('authed'));
  const socks = await stubSocksServer();
  try {
    const rt = new ProxyRuntime({ proxies: [`socks5h://alice:secret@127.0.0.1:${socks.port}`], env: {} });
    const res = await rt.fetch(`http://target.example:${target.port}/`);
    assert.equal(await res.text(), 'authed');
    assert.equal(socks.seen.authUser, 'alice');
  } finally { target.srv.close(); socks.srv.close(); }
});

test('shell env exports proxy in untrackable/require, loopback stays direct', () => {
  const env = shellEnvWithProxy({ PATH: '/bin' }, 'socks5h://127.0.0.1:9050');
  assert.equal(env.HTTP_PROXY, 'socks5h://127.0.0.1:9050');
  assert.equal(env.https_proxy, 'socks5h://127.0.0.1:9050');
  assert.match(env.NO_PROXY, /127\.0\.0\.1/);

  const rt = new ProxyRuntime({ proxies: ['socks5h://127.0.0.1:9050'], env: {} });
  assert.equal(shellEnvForRuntime({ PATH: '/bin' }, rt).HTTP_PROXY, undefined);
  setUntrackable(true);
  try {
    assert.equal(shellEnvForRuntime({ PATH: '/bin' }, rt).HTTP_PROXY, 'socks5h://127.0.0.1:9050');
  } finally { setUntrackable(false); }
});

test('untrackable: built-in recon plugins refuse direct DNS/socket leak', async () => {
  setUntrackable(true);
  try {
    const scan = await runLocalScan('example.com');
    assert.equal(scan.findings.length, 0);
    assert.match(scan.executive_summary, /Untrackable mode/);
  } finally { setUntrackable(false); }
});

test('update check disabled makes no network call', async () => {
  let called = false;
  const result = await checkForUpdate({
    currentVersion: '0.2.0', disabled: true,
    fetchImpl: async () => { called = true; throw new Error('no'); },
  });
  assert.equal(called, false);
  assert.equal(result.source, 'disabled');
});


test('random device identity: steady in session, hints agree, no Termux/Android fingerprint', () => {
  const first = deviceIdentity();
  assert.equal(deviceIdentity(), first);
  assert.doesNotMatch(first.userAgent, /termux|android|jaykk99/i);
  if (/Chrome\//.test(first.userAgent) && !/Edg\//.test(first.userAgent)) {
    assert.ok(first.hints['sec-ch-ua'], 'Chrome identity carries matching client hints');
  }
  if (/Firefox|Safari/.test(first.userAgent) && !/Chrome/.test(first.userAgent)) {
    assert.deepEqual(first.hints, {});
  }
  const headers = sanitizeHeaders(
    { 'User-Agent': 'Mozilla/5.0 (Linux; Android 14; Pixel 7)', 'sec-ch-ua-platform': '"Android"', 'X-Forwarded-For': '203.0.113.9', 'Accept-Language': 'fr-FR' },
    { untrackable: true },
  );
  assert.equal(headers['User-Agent'], first.userAgent);
  assert.notEqual(headers['sec-ch-ua-platform'], '"Android"');
  assert.equal(headers['x-forwarded-for'], undefined);
  assert.equal(headers['Accept-Language'], first.acceptLanguage);
});

test('forwarding headers stripped even outside untrackable mode', () => {
  const out = sanitizeHeaders({ 'X-Forwarded-For': '203.0.113.9', Via: '1.1 proxy', 'X-Real-IP': '203.0.113.9' });
  assert.deepEqual(out, {});
});

test('scrubAppIdentifiers removes app-injected identity, keeps shell facts', () => {
  const prompt = [
    'You are a coding agent running inside Termux on an Android phone.',
    '- The shell is Termux. Package manager is `pkg`, not apt-get or brew.',
    'Workspace: /data/data/com.termux/files/home/projects/app',
    'Home is /home/jayuser on jayphone.',
  ].join('\n');
  const scrubbed = scrubAppIdentifiers(prompt, {
    home: '/home/jayuser', root: '/data/data/com.termux/files/home/projects/app',
    hostname: 'jayphone', username: 'jayuser',
  });
  assert.doesNotMatch(scrubbed, /termux|android|jayuser|jayphone|com\.termux/i);
  assert.match(scrubbed, /Package manager is `pkg`/);
  assert.match(scrubbed, /Workspace: workspace/);
});

test('mode flag defaults off and toggles', () => {
  assert.equal(isUntrackable(), false);
  setUntrackable(true);
  assert.equal(isUntrackable(), true);
  setUntrackable(false);
  assert.equal(isUntrackable(), false);
});
