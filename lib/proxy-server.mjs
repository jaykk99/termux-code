#!/usr/bin/env node
/**
 * A tiny forward proxy, stdlib only. The CLI spawns it with
 *   node lib/proxy-server.mjs --port 8899 --host 127.0.0.1 [--upstream <proxy-url>]
 * and routes through it with /proxy spawn.
 *
 * - http:// targets arrive in absolute form and are forwarded as-is.
 * - https:// targets arrive as CONNECT host:port and become a raw tunnel.
 *
 * With --upstream, this proxy chains through another proxy (for networks
 * where only that upstream reaches the internet): http targets are
 * forwarded to it in absolute form, CONNECTs are re-issued to it and the
 * tunnel is piped through. Without one it connects direct.
 *
 * It binds the loopback interface only and forwards from this machine:
 * it does NOT change geolocation. Only a remote proxy in another
 * location does that. No logging of bodies, only one line per request.
 */

import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { fileURLToPath } from 'node:url';

/** Parse an upstream proxy URL (http:// or https://, optional user:pass). */
export function parseUpstreamProxy(raw) {
  try {
    const u = new URL(String(raw || '').trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, reason: 'proxy URL must start with http:// or https://' };
    if (u.pathname && u.pathname !== '/') return { ok: false, reason: 'proxy URL must not have a path' };
    if (u.search || u.hash) return { ok: false, reason: 'proxy URL must not have a query or fragment' };
    const port = Number(u.port) || (u.protocol === 'https:' ? 443 : 80);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, reason: `bad proxy port: ${u.port}` };
    return {
      ok: true,
      proxy: {
        url: `${u.protocol}//${u.username ? `${encodeURIComponent(decodeURIComponent(u.username))}:${encodeURIComponent(decodeURIComponent(u.password))}@` : ''}${u.hostname}:${port}`,
        protocol: u.protocol,
        host: u.hostname,
        port,
        username: decodeURIComponent(u.username || ''),
        password: decodeURIComponent(u.password || ''),
      },
    };
  } catch {
    return { ok: false, reason: `not a URL: ${raw}` };
  }
}

function upstreamAuthHeader(up) {
  if (!up.username) return null;
  return `Basic ${Buffer.from(`${up.username}:${up.password}`).toString('base64')}`;
}

/** A socket to the upstream proxy: plain TCP, or TLS when it is https://. */
function connectUpstream(up) {
  return new Promise((resolve, reject) => {
    let sock;
    if (up.protocol === 'https:') {
      sock = tls.connect({ host: up.host, port: up.port, servername: up.host });
      sock.once('secureConnect', () => resolve(sock));
    } else {
      sock = net.connect(up.port, up.host);
      sock.once('connect', () => resolve(sock));
    }
    sock.once('error', reject);
  });
}

/** A forward proxy: absolute-form http requests plus CONNECT tunnels. */
export function createProxyServer({ logger = () => {}, upstream = null } = {}) {
  const up = typeof upstream === 'string'
    ? (() => { const p = parseUpstreamProxy(upstream); return p.ok ? p.proxy : null; })()
    : upstream;
  // Sockets Node stops tracking once they are hijacked for CONNECT: the
  // server's own closeAllConnections() never destroys them, so a tunnel
  // left open would hold the process alive forever. Track them here and
  // destroy them all when the server closes.
  const live = new Set();
  const track = (sock) => {
    live.add(sock);
    sock.once('close', () => live.delete(sock));
    return sock;
  };

  const server = http.createServer((req, res) => {
    let target;
    try {
      target = new URL(req.url);
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      res.end('proxy: absolute URL required (http://host/path)');
      return;
    }
    if (target.protocol !== 'http:') {
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      res.end('proxy: only http:// targets arrive here; https:// uses CONNECT');
      return;
    }
    // With an upstream, the absolute-form request goes to it (it forwards);
    // without one it goes to the target directly.
    const hop = up || null;
    const hopAuth = hop ? upstreamAuthHeader(hop) : null;
    const upstream = (hop && hop.protocol === 'https:' ? https : http).request(
      {
        host: hop ? hop.host : target.hostname,
        port: hop ? hop.port : (Number(target.port) || 80),
        path: hop ? req.url : (target.pathname + target.search),
        method: req.method,
        headers: { ...req.headers, host: target.host, ...(hopAuth ? { 'Proxy-Authorization': hopAuth } : {}) },
      },
      (upRes) => {
        res.writeHead(upRes.statusCode, upRes.headers);
        upRes.pipe(res);
      }
    );
    upstream.on('error', (err) => {
      logger(`${req.method} ${req.url} -> upstream error: ${err.message}`);
      if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain' });
      res.end(`proxy: upstream failed: ${err.message}`);
    });
    logger(`${req.method} ${req.url}${hop ? ` via ${hop.host}:${hop.port}` : ''}`);
    req.pipe(upstream);
  });

  server.on('connection', (sock) => track(sock));

  server.on('connect', (req, socket, head) => {
    const [host, portRaw] = String(req.url || '').split(':');
    const port = Number(portRaw) || 443;
    if (!host) {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      socket.end();
      return;
    }
    if (up) {
      // Chain the tunnel through the upstream: CONNECT to it, wait for
      // its 200, then pipe the client through. Bytes the target already
      // sent past the 200 go back to the client first (unshift).
      const hopAuth = upstreamAuthHeader(up);
      connectUpstream(up).then((tunnel) => {
        track(tunnel);
        tunnel.on('error', () => { try { socket.end(); } catch { /* gone */ } });
        socket.on('error', () => tunnel.destroy());
        socket.on('close', () => tunnel.destroy());
        tunnel.on('close', () => socket.destroy());
        let buf = Buffer.alloc(0);
        const onData = (chunk) => {
          buf = Buffer.concat([buf, chunk]);
          const end = buf.indexOf('\r\n\r\n');
          if (end === -1) return;
          tunnel.removeListener('data', onData);
          const status = Number(buf.subarray(0, end).toString().split(' ')[1]);
          const extra = buf.subarray(end + 4);
          if (status !== 200) {
            try { socket.write(`HTTP/1.1 ${status} Bad Gateway\r\n\r\n`); } catch { /* gone */ }
            socket.end();
            tunnel.destroy();
            return;
          }
          socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
          if (extra.length) tunnel.unshift(extra);
          if (head && head.length) tunnel.write(head);
          socket.pipe(tunnel);
          tunnel.pipe(socket);
        };
        tunnel.on('data', onData);
        tunnel.write(
          `CONNECT ${req.url} HTTP/1.1\r\nHost: ${req.url}\r\n${hopAuth ? `Proxy-Authorization: ${hopAuth}\r\n` : ''}\r\n`
        );
      }).catch(() => {
        try { socket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n'); } catch { /* socket gone */ }
        socket.end();
      });
      logger(`CONNECT ${req.url} via ${up.host}:${up.port}`);
      return;
    }
    const upstream = track(net.connect(port, host, () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head && head.length) upstream.write(head);
      socket.pipe(upstream);
      upstream.pipe(socket);
    }));
    upstream.on('error', () => {
      try { socket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n'); } catch { /* socket gone */ }
      socket.end();
    });
    // A tunnel is one pipe: when either end goes away, the other has
    // nothing to talk to and must be destroyed, not left half-open.
    socket.on('error', () => upstream.destroy());
    socket.on('close', () => upstream.destroy());
    upstream.on('close', () => socket.destroy());
    logger(`CONNECT ${req.url}`);
  });

  // Destroy every live socket (including hijacked CONNECT tunnels) before
  // the server itself closes, or the process never exits.
  const origClose = server.close.bind(server);
  server.close = (cb) => {
    for (const sock of [...live]) sock.destroy();
    live.clear();
    return origClose(cb);
  };

  return server;
}

function parseArgs(argv) {
  const out = { port: 8899, host: '127.0.0.1', upstream: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--port' && argv[i + 1]) out.port = Number(argv[++i]);
    else if (argv[i] === '--host' && argv[i + 1]) out.host = argv[++i];
    else if (argv[i] === '--upstream' && argv[i + 1]) out.upstream = argv[++i];
  }
  return out;
}

const isMain = process.argv[1] === fileURLToPath(import.meta.url);
if (isMain) {
  const { port, host, upstream } = parseArgs(process.argv.slice(2));
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error(`proxy-server: bad port: ${port}`);
    process.exit(2);
  }
  if (host !== '127.0.0.1' && host !== '::1' && host !== 'localhost') {
    console.error('proxy-server: binds the loopback interface only');
    process.exit(2);
  }
  if (upstream) {
    const parsed = parseUpstreamProxy(upstream);
    if (!parsed.ok) {
      console.error(`proxy-server: bad upstream: ${parsed.reason}`);
      process.exit(2);
    }
  }
  const server = createProxyServer({ logger: (line) => console.log(new Date().toISOString(), line), upstream });
  server.on('error', (err) => {
    console.error(`proxy-server: ${err.message}`);
    process.exit(1);
  });
  server.listen(port, host, () => {
    console.log(`proxy-server: listening on http://${host}:${port}`);
  });
}
