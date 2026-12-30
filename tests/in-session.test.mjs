/**
 * Same-session Tor + ReconAnything + local proxy (J, 2026-12-17):
 * termux-code starts them itself, in this session, no separate
 * terminal, no detached orphans. Tor bootstraps fail-closed, a
 * user proxy wins, a reused Tor/backend is never killed, death is
 * narrated and Tor respawns once, exit/off cleans up.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, writeFile, rm, chmod } from 'node:fs/promises';

import { TorManager, socksPortAnswers } from '../lib/tor.mjs';
import {
  registerSessionChild, sessionChild, sessionChildrenStatusLines,
  stopAllSessionChildren,
} from '../lib/session-children.mjs';
import { ProxyRuntime, spawnLocalProxy, portOpen } from '../lib/proxy.mjs';
import { setUntrackable } from '../lib/untrackable.mjs';
import { reconSessionLine, startLocalRecon, stopLocalRecon } from '../lib/recon-service.mjs';
import { runReconTool } from '../lib/recon.mjs';

function freePort() {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function stubTor(dir, { bootstrapDelayMs = 0 } = {}) {
  const file = path.join(dir, 'stub-tor.mjs');
  await writeFile(file, `
import net from 'node:net';
import http from 'node:http';
const arg = process.argv.find((a) => a.startsWith('127.0.0.1:'));
const port = Number(arg.split(':')[1]);
console.log('[notice] Bootstrapped 10% (starting)');
setTimeout(() => {
  const srv = net.createServer((sock) => {
    sock.once('data', () => sock.write(Buffer.from([5, 0])));
    sock.on('error', () => {});
  });
  srv.listen(port, '127.0.0.1', () => console.log('[notice] Bootstrapped 100% (done)'));
}, ${bootstrapDelayMs});
setInterval(() => {}, 1000);
`);
  const bin = path.join(dir, 'tor');
  await writeFile(bin, `#!/bin/sh\nexec ${process.execPath} ${file} "$@"\n`);
  await chmod(bin, 0o755);
  return bin;
}

async function torEnv(dir, opts) {
  return {
    ...process.env,
    TERMUX_CODE_TOR_BIN: await stubTor(dir, opts),
    TERMUX_CODE_TOR_PORT: String(await freePort()), // nothing to reuse
  };
}

test('tor starts in-session, bootstraps, routes fail-closed, stops on off', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tc-tor-'));
  const lines = [];
  try {
    setUntrackable(true);
    const runtime = new ProxyRuntime({ env: {} });
    const tor = new TorManager({ env: await torEnv(dir), onProgress: (m) => lines.push(m) });
    const result = await tor.ensure(runtime);
    assert.equal(result.ok, true);
    assert.equal(tor.state, 'running');
    assert.equal(tor.bootstrapped, 100);
    assert.ok(sessionChild('tor'), 'registered as a session child');
    assert.equal(runtime.effectiveProxy().url, `socks5h://127.0.0.1:${tor.port}`);
    assert.equal(runtime.toJSON().active, null, 'session Tor proxy is never persisted');
    assert.match(lines.join('\n'), /Starting Tor in this session/);
    assert.match(lines.join('\n'), /bootstrapped 100%/);
    assert.equal(await socksPortAnswers(tor.port), true);
    const pid = tor.pid;
    await tor.stop();
    assert.equal(sessionChild('tor'), null);
    assert.equal(runtime.effectiveProxy(), null);
    assert.throws(() => process.kill(pid, 0), 'tor child is dead after off');
  } finally {
    setUntrackable(false);
    await stopAllSessionChildren();
    await rm(dir, { recursive: true, force: true });
  }
});

test('covered calls stop fail-closed while tor bootstraps, never direct', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tc-tor-boot-'));
  try {
    setUntrackable(true);
    let directCalls = 0;
    const runtime = new ProxyRuntime({
      env: {},
      directFetch: async () => { directCalls += 1; return new Response('direct'); },
    });
    const tor = new TorManager({ env: await torEnv(dir, { bootstrapDelayMs: 900 }) });
    const ensuring = tor.ensure(runtime);
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(tor.state, 'starting');
    await assert.rejects(runtime.fetch('https://example.com/'), /Proxy .* failed|not probed up yet/);
    assert.equal(directCalls, 0, 'no direct fallback during bootstrap');
    const result = await ensuring;
    assert.equal(result.ok, true);
    await tor.stop();
  } finally {
    setUntrackable(false);
    await stopAllSessionChildren();
    await rm(dir, { recursive: true, force: true });
  }
});

test('missing tor binary: one plain install line, calls stay stopped', async () => {
  try {
    setUntrackable(true);
    let directCalls = 0;
    const runtime = new ProxyRuntime({
      env: {},
      directFetch: async () => { directCalls += 1; return new Response('direct'); },
    });
    const tor = new TorManager({
      env: {
        ...process.env,
        TERMUX_CODE_TOR_BIN: '/nonexistent/tor-xyz',
        TERMUX_CODE_TOR_PORT: String(await freePort()),
      },
    });
    const result = await tor.ensure(runtime);
    assert.equal(result.ok, false);
    assert.equal(tor.state, 'missing');
    assert.match(result.message, /pkg install -y tor/);
    await assert.rejects(runtime.fetch('https://example.com/'));
    assert.equal(directCalls, 0);
  } finally {
    setUntrackable(false);
    await stopAllSessionChildren();
  }
});

test('already-running tor is reused and never killed; user proxy wins', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tc-tor-reuse-'));
  const srv = net.createServer((sock) => {
    sock.once('data', () => sock.write(Buffer.from([5, 0])));
    sock.on('error', () => {});
  });
  try {
    setUntrackable(true);
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const port = srv.address().port;
    const runtime = new ProxyRuntime({ env: {} });
    const tor = new TorManager({
      env: { ...process.env, TERMUX_CODE_TOR_BIN: await stubTor(dir), TERMUX_CODE_TOR_PORT: String(port) },
    });
    const result = await tor.ensure(runtime);
    assert.equal(result.state, 'reused');
    assert.equal(sessionChild('tor'), null, 'reused tor is not a session child');
    await tor.stop();
    assert.equal(await socksPortAnswers(port), true, 'reused tor still running after stop');

    let spawns = 0;
    const userRuntime = new ProxyRuntime({ env: {}, active: 'http://user:pass@proxy.example.com:8080' });
    const tor2 = new TorManager({
      env: await torEnv(dir),
      spawn: () => { spawns += 1; throw new Error('must not spawn'); },
    });
    const won = await tor2.ensure(userRuntime);
    assert.equal(won.state, 'user-proxy');
    assert.equal(spawns, 0);
    assert.equal(userRuntime.effectiveProxy().host, 'proxy.example.com');
  } finally {
    setUntrackable(false);
    await stopAllSessionChildren();
    srv.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('tor death mid-session is narrated and respawns once, same port', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tc-tor-die-'));
  const lines = [];
  try {
    setUntrackable(true);
    const runtime = new ProxyRuntime({ env: {} });
    const tor = new TorManager({ env: await torEnv(dir), onProgress: (m) => lines.push(m) });
    await tor.ensure(runtime);
    const firstPid = tor.pid;
    const port = tor.port;
    process.kill(firstPid, 'SIGKILL');
    for (let i = 0; i < 50 && !(tor.respawns === 1 && tor.state === 'running' && tor.pid !== firstPid); i++) {
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(tor.state, 'running', 'respawned');
    assert.equal(tor.respawns, 1);
    assert.equal(tor.port, port, 'same port, session proxy stays valid');
    assert.notEqual(tor.pid, firstPid);
    assert.match(lines.join('\n'), /Tor died in this session/);
    assert.match(lines.join('\n'), /Respawning Tor/);
    await tor.stop();
  } finally {
    setUntrackable(false);
    await stopAllSessionChildren();
    await rm(dir, { recursive: true, force: true });
  }
});

async function makeCheckout(repo) {
  for (const file of ['backend/app/main.py', '.local-env', '.venv/bin/python']) {
    await mkdir(path.dirname(path.join(repo, file)), { recursive: true });
    await writeFile(path.join(repo, file), 'test');
  }
}

function fakeBackendSpawn(calls) {
  return (bin, args, options) => {
    calls.push({ bin, args, options });
    const child = new EventEmitter();
    child.pid = 54321;
    child.kill = (signal) => { child.killedWith = signal; queueMicrotask(() => child.emit('exit', null, signal)); };
    queueMicrotask(() => child.emit('spawn'));
    return child;
  };
}

test('recon backend starts in-session, tracked, proxy env, stops with session', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'tc-recon-session-'));
  try {
    await makeCheckout(path.join(home, 'recon-anything'));
    const calls = [];
    let ready = false;
    setUntrackable(true);
    const runtime = new ProxyRuntime({ env: {} });
    runtime.setSessionProxy('socks5h://127.0.0.1:9050');
    const result = await startLocalRecon({ reconApiUrl: 'http://127.0.0.1:8000' }, {}, {
      home, spawn: fakeBackendSpawn(calls), probe: async () => ready,
      sleep: async () => { ready = true; }, allowProvision: false, proxyRuntime: runtime,
    });
    assert.equal(result.ok, true);
    assert.equal(result.inSession, true);
    assert.match(result.message, /started in this session/);
    const launch = calls.find((c) => c.args.includes('uvicorn'));
    assert.equal(launch.options.detached, true, 'own process group, session stop group-kills it');
    assert.equal(launch.options.env.HTTP_PROXY, 'socks5h://127.0.0.1:9050');
    assert.match(launch.options.env.NO_PROXY, /127\.0\.0\.1/);
    assert.ok(sessionChild('recon'));
    assert.match(reconSessionLine(home), /running in this session/);
    const stopped = await stopLocalRecon(home);
    assert.equal(stopped.stopped, true);
    assert.equal(sessionChild('recon'), null);
  } finally {
    setUntrackable(false);
    await stopAllSessionChildren();
    await rm(home, { recursive: true, force: true });
  }
});

test('already-running recon backend is reused and never stopped by us', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'tc-recon-reuse-'));
  try {
    const result = await startLocalRecon({ reconApiUrl: 'http://127.0.0.1:8000' }, {}, {
      home, probe: async () => true,
      spawn: () => assert.fail('reused backend must not spawn'),
    });
    assert.equal(result.ok, true);
    assert.equal(result.reused, true);
    assert.match(result.message, /reused by this session/);
    assert.equal((await stopLocalRecon(home)).stopped, false);
  } finally {
    await stopAllSessionChildren();
    await rm(home, { recursive: true, force: true });
  }
});

test('untrackable: local-backend scan refuses, remote backend scan allowed', async () => {
  try {
    setUntrackable(true);
    let fetches = 0;
    const local = await runReconTool(
      { action: 'start_scan', targets: 'example.com', mode: 'passive' },
      {
        recon: { enabled: true, url: 'http://127.0.0.1:8000', code: '' },
        fetch: async () => { fetches += 1; throw new Error('must not fetch'); },
      },
    );
    assert.match(local, /Untrackable mode: scan not started on the local ReconAnything backend/);
    assert.match(local, /No scan traffic was sent/);
    assert.equal(fetches, 0);

    const remote = await runReconTool(
      { action: 'start_scan', targets: 'example.com', mode: 'passive' },
      {
        recon: { enabled: true, url: 'https://recon.example.com', code: '' },
        fetch: async () => new Response(JSON.stringify({ run: { id: 'r1' } }), { status: 200 }),
      },
    );
    assert.match(remote, /r1/);
  } finally {
    setUntrackable(false);
  }
});

test('local proxy is a session child; status block shows all three', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'tc-local-proxy-'));
  try {
    const port = await freePort();
    const spawned = await spawnLocalProxy({ port, home });
    assert.equal(spawned.ok, true);
    assert.ok(sessionChild('local-proxy'));
    const lines = sessionChildrenStatusLines({ tor: 'Tor: x', recon: 'ReconAnything backend: y' });
    assert.match(lines.join('\n'), /Tor: x/);
    assert.match(lines.join('\n'), /ReconAnything backend: y/);
    assert.match(lines.join('\n'), /local proxy: running in this session/);
    await stopAllSessionChildren();
    assert.equal(await portOpen(port), false, 'local proxy dies with the session');
  } finally {
    await stopAllSessionChildren();
    await rm(home, { recursive: true, force: true });
  }
});

test('registry cleanup runs and unexpected death narrates', async () => {
  const child = new EventEmitter();
  child.pid = 99999;
  child.kill = () => {};
  let cleaned = 0;
  let exits = 0;
  registerSessionChild('tor', child, {
    port: 1, label: 'Tor',
    cleanup: () => { cleaned += 1; },
    onExit: () => { exits += 1; },
  });
  child.emit('exit', 1, null);
  assert.equal(cleaned, 1);
  assert.equal(exits, 1);
  assert.equal(sessionChild('tor'), null);
});

test('abort after headers cancels a stalled proxied body', async () => {
  const target = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.write('partial');
    // body stalls forever; the caller's deadline must still win
  });
  await new Promise((r) => target.listen(0, '127.0.0.1', r));
  // Minimal SOCKS stub that pipes every connect to the target.
  const socks = net.createServer((sock) => {
    let stage = 0;
    sock.on('data', (chunk) => {
      if (stage === 0) { stage = 1; sock.write(Buffer.from([5, 0])); return; }
      if (stage === 1) {
        stage = 2;
        sock.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]));
        const up = net.connect(target.address().port, '127.0.0.1');
        sock.pipe(up); up.pipe(sock);
        up.on('error', () => sock.destroy());
      }
    });
    sock.on('error', () => {});
  });
  try {
    await new Promise((r) => socks.listen(0, '127.0.0.1', r));
    const runtime = new ProxyRuntime({ env: {} });
    runtime.setSessionProxy(`socks5h://127.0.0.1:${socks.address().port}`);
    const ctl = new AbortController();
    const started = Date.now();
    const fetching = runtime.fetch('http://stall.example/', { signal: ctl.signal })
      .then((res) => res.text());
    setTimeout(() => ctl.abort(), 300);
    await assert.rejects(fetching);
    assert.ok(Date.now() - started < 3000, 'deadline wins over stalled body');
  } finally {
    target.closeAllConnections?.();
    target.close();
    socks.close();
    await stopAllSessionChildren();
  }
});
