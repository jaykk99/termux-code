#!/usr/bin/env node
/**
 * A tiny forward proxy, stdlib only. The CLI spawns it with
 *   node lib/proxy-server.mjs --port 8899 --host 127.0.0.1
 * and routes through it with /proxy spawn.
 *
 * - http:// targets arrive in absolute form and are forwarded as-is.
 * - https:// targets arrive as CONNECT host:port and become a raw tunnel.
 *
 * It binds the loopback interface only and forwards from this machine:
 * it does NOT change geolocation. Only a remote proxy in another
 * location does that. No logging of bodies, only one line per request.
 */

import http from 'node:http';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

/** A forward proxy: absolute-form http requests plus CONNECT tunnels. */
export function createProxyServer({ logger = () => {} } = {}) {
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
    const upstream = http.request(
      {
        host: target.hostname,
        port: Number(target.port) || 80,
        path: target.pathname + target.search,
        method: req.method,
        headers: { ...req.headers, host: target.host },
      },
      (up) => {
        res.writeHead(up.statusCode, up.headers);
        up.pipe(res);
      }
    );
    upstream.on('error', (err) => {
      logger(`${req.method} ${req.url} -> upstream error: ${err.message}`);
      if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain' });
      res.end(`proxy: upstream failed: ${err.message}`);
    });
    logger(`${req.method} ${req.url}`);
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
  const out = { port: 8899, host: '127.0.0.1' };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--port' && argv[i + 1]) out.port = Number(argv[++i]);
    else if (argv[i] === '--host' && argv[i + 1]) out.host = argv[++i];
  }
  return out;
}

const isMain = process.argv[1] === fileURLToPath(import.meta.url);
if (isMain) {
  const { port, host } = parseArgs(process.argv.slice(2));
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error(`proxy-server: bad port: ${port}`);
    process.exit(2);
  }
  if (host !== '127.0.0.1' && host !== '::1' && host !== 'localhost') {
    console.error('proxy-server: binds the loopback interface only');
    process.exit(2);
  }
  const server = createProxyServer({ logger: (line) => console.log(new Date().toISOString(), line) });
  server.on('error', (err) => {
    console.error(`proxy-server: ${err.message}`);
    process.exit(1);
  });
  server.listen(port, host, () => {
    console.log(`proxy-server: listening on http://${host}:${port}`);
  });
}
