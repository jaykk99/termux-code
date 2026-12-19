/**
 * Tor in the same session, managed by termux-code.
 *
 * J's rule (2026-12-17): no `tor &` in another terminal. When
 * untrackable mode turns on and no user-supplied proxy is configured,
 * termux-code starts Tor itself as a child of this session, waits for
 * bootstrap, routes through its socks5h port fail-closed, respawns it
 * once if it dies, and stops it on /untrackable off or session exit.
 * A Tor that was already running is reused and never killed.
 * A user-supplied proxy always wins: Tor is not started then.
 *
 * Fail-closed the whole time: the session proxy is pointed at the
 * Tor port before bootstrap finishes, so a covered call during boot
 * (or after a failure/death) stops instead of going direct. If the
 * `tor` binary is missing, one plain line names the install command
 * and calls stay stopped: untrackable is never faked.
 */

import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn as spawnChild } from 'node:child_process';
import { promises as fs } from 'node:fs';
import {
  registerSessionChild, removeDirSync, sessionChild, stopSessionChild,
} from './session-children.mjs';

export const TOR_DEFAULT_PORT = 9050;
export const TOR_INSTALL_LINE = 'Tor is not installed. Install it once: pkg install -y tor — then /untrackable on starts it in this session. Covered calls stay stopped until then.';
const BOOTSTRAP_TIMEOUT_MS = 120_000;

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

/** True when something answers a SOCKS5 no-auth greeting on the port. */
export function socksPortAnswers(port, host = '127.0.0.1', timeoutMs = 1500) {
  return new Promise((resolve) => {
    const sock = net.connect(port, host);
    const done = (value) => { try { sock.destroy(); } catch { /* gone */ } resolve(value); };
    sock.setTimeout(timeoutMs, () => done(false));
    sock.once('error', () => done(false));
    sock.once('connect', () => sock.write(Buffer.from([5, 1, 0])));
    sock.once('data', (chunk) => done(chunk[0] === 5 && chunk[1] === 0));
  });
}

export class TorManager {
  constructor({ spawn = spawnChild, env = process.env, onProgress = null, bootstrapTimeoutMs = null } = {}) {
    this.spawn = spawn;
    this.env = env;
    this.onProgress = onProgress;
    this.bootstrapTimeoutMs = bootstrapTimeoutMs
      ?? (Number(env.TERMUX_CODE_TOR_BOOTSTRAP_TIMEOUT_MS) || BOOTSTRAP_TIMEOUT_MS);
    // idle | starting | running | reused | missing | failed | stopped
    this.state = 'idle';
    this.port = null;
    this.pid = null;
    this.bootstrapped = 0;
    this.reason = null;
    this.dataDir = null;
    this.respawns = 0;
    this.runtime = null;
    this.starting = null;
    this.wantRunning = false;
  }

  progress(message) {
    try { this.onProgress?.(message); } catch { /* narration only */ }
  }

  proxyUrl() {
    return this.port ? `socks5h://127.0.0.1:${this.port}` : null;
  }

  /**
   * Make Tor the route, in this session. A configured user proxy
   * wins and Tor is not started. Returns { ok, state, message }.
   */
  async ensure(runtime) {
    this.runtime = runtime;
    this.wantRunning = true;
    const userProxy = runtime?.userProxy?.() || null;
    if (userProxy) {
      return { ok: true, state: 'user-proxy', message: `using your configured proxy; Tor not started.` };
    }
    if (this.state === 'running' && sessionChild('tor')) {
      runtime.setSessionProxy(this.proxyUrl());
      return { ok: true, state: 'running', message: this.statusLine() };
    }
    if (this.state === 'reused' && this.port && await socksPortAnswers(this.port)) {
      runtime.setSessionProxy(this.proxyUrl());
      return { ok: true, state: 'reused', message: this.statusLine() };
    }
    if (this.starting) return this.starting;
    this.starting = this.start(runtime).finally(() => { this.starting = null; });
    return this.starting;
  }

  async start(runtime) {
    // Reuse a Tor already running on the standard port: it is not
    // ours, so it is never killed by us.
    const configuredPort = Number(this.env.TERMUX_CODE_TOR_PORT) || TOR_DEFAULT_PORT;
    if (await socksPortAnswers(configuredPort)) {
      this.state = 'reused';
      this.port = configuredPort;
      this.pid = null;
      this.bootstrapped = 100;
      runtime.setSessionProxy(this.proxyUrl());
      this.progress(`Tor already running on 127.0.0.1:${configuredPort}; reusing it in this session (not started by termux-code, so it will not be stopped by termux-code).`);
      return { ok: true, state: 'reused', message: this.statusLine() };
    }

    const bin = this.env.TERMUX_CODE_TOR_BIN || 'tor';
    const port = this.port && this.state === 'failed' ? this.port : await freePort();
    this.port = port;
    this.state = 'starting';
    this.bootstrapped = 0;
    this.reason = null;
    // Fail closed from this moment: covered calls route to the Tor
    // port and stop there until bootstrap completes, never direct.
    runtime.setSessionProxy(this.proxyUrl());
    this.dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'termux-code-tor-'));
    await fs.chmod(this.dataDir, 0o700).catch(() => {});
    this.progress(`Starting Tor in this session on 127.0.0.1:${port}… covered calls wait/stop fail-closed until it bootstraps, nothing goes direct.`);

    let child;
    try {
      child = this.spawn(bin, [
        '--SocksPort', `127.0.0.1:${port}`,
        '--DataDirectory', this.dataDir,
        '--ClientOnly', '1',
        '--SafeLogging', '1',
        '--Log', 'notice stdout',
      ], { stdio: ['ignore', 'pipe', 'pipe'], env: this.env, detached: process.platform !== 'win32' });
    } catch (err) {
      return this.fail(runtime, err);
    }
    this.pid = child.pid ?? null;
    const dataDir = this.dataDir;
    registerSessionChild('tor', child, {
      port, label: 'Tor',
      cleanup: () => removeDirSync(dataDir),
      onExit: (code, signal) => this.onChildExit(runtime, code, signal),
    });

    const result = await new Promise((resolve) => {
      let settled = false;
      const done = (value) => { if (!settled) { settled = true; clearTimeout(timer); resolve(value); } };
      const timer = setTimeout(() => done({
        ok: false, reason: `Tor did not finish bootstrapping in ${Math.round(this.bootstrapTimeoutMs / 1000)}s (stuck at ${this.bootstrapped}%). Covered calls stay stopped, nothing went direct. Check the connection and try /untrackable on again.`,
      }), this.bootstrapTimeoutMs);
      timer.unref?.();
      let tail = '';
      const onData = (chunk) => {
        tail = (tail + String(chunk)).slice(-4000);
        for (const match of tail.matchAll(/Bootstrapped (\d+)%/g)) {
          const pct = Number(match[1]);
          if (pct > this.bootstrapped) {
            this.bootstrapped = pct;
            if (pct < 100) this.progress(`Tor bootstrapping… ${pct}%`);
          }
        }
        if (this.bootstrapped >= 100) done({ ok: true });
      };
      child.stdout?.on('data', onData);
      child.stderr?.on('data', onData);
      child.once?.('error', (err) => done({ ok: false, error: err }));
      child.once?.('exit', (code) => done({
        ok: false,
        reason: `Tor exited during bootstrap (code ${code ?? 'unknown'}). Covered calls stay stopped, nothing went direct.`,
      }));
    });

    if (!result.ok) {
      await stopSessionChild('tor').catch(() => {});
      return this.fail(runtime, result.error || new Error(result.reason));
    }
    this.state = 'running';
    this.bootstrapped = 100;
    this.progress(`Tor running in this session (pid ${this.pid}, socks5h://127.0.0.1:${port}, bootstrapped 100%). It stops when termux-code exits or /untrackable off.`);
    return { ok: true, state: 'running', message: this.statusLine() };
  }

  fail(runtime, err) {
    const missing = err?.code === 'ENOENT' || /ENOENT|not found/i.test(String(err?.message || err));
    this.state = missing ? 'missing' : 'failed';
    this.reason = missing ? TOR_INSTALL_LINE : String(err?.message || err);
    this.pid = null;
    // Keep the session proxy pointed at the dead Tor port when we had
    // one, so calls stop fail-closed instead of falling back direct.
    if (this.port) runtime?.setSessionProxy(this.proxyUrl());
    this.progress(this.reason);
    return { ok: false, state: this.state, message: this.reason };
  }

  onChildExit(runtime, code, signal) {
    if (!this.wantRunning) return;
    const wasRunning = this.state === 'running';
    this.state = 'failed';
    this.pid = null;
    this.reason = `Tor died in this session (${signal || `code ${code ?? 'unknown'}`}). Covered calls stop fail-closed, nothing goes direct.`;
    this.progress(this.reason);
    if (wasRunning && this.respawns < 1) {
      this.respawns += 1;
      this.progress('Respawning Tor in this session (once)…');
      // Same port when free, so the session proxy stays valid.
      this.state = 'failed';
      void this.ensure(runtime).then((result) => {
        if (result.ok) this.progress('Tor respawned in this session and bootstrapped.');
      }).catch(() => {});
    }
  }

  /** Stop Tor we started; a reused Tor is left alone. */
  async stop() {
    this.wantRunning = false;
    const wasOurs = Boolean(sessionChild('tor'));
    if (wasOurs) await stopSessionChild('tor');
    if (this.runtime?.sessionProxy === this.proxyUrl()) this.runtime.setSessionProxy(null);
    if (this.state !== 'reused') {
      this.state = 'stopped';
      this.pid = null;
      this.bootstrapped = 0;
    }
    return { stopped: wasOurs, reused: this.state === 'reused' };
  }

  statusLine() {
    switch (this.state) {
      case 'running':
        return `Tor: running in this session (pid ${this.pid}, socks5h://127.0.0.1:${this.port}, bootstrapped ${this.bootstrapped}%), stops on exit or /untrackable off`;
      case 'starting':
        return `Tor: starting in this session (127.0.0.1:${this.port}, bootstrapped ${this.bootstrapped}%); covered calls stop fail-closed until ready`;
      case 'reused':
        return `Tor: already running on 127.0.0.1:${this.port}, reused by this session (not started by termux-code, will not be stopped by it)`;
      case 'missing':
        return `Tor: missing — ${TOR_INSTALL_LINE}`;
      case 'failed':
        return `Tor: failed — ${this.reason || 'did not start'}`;
      case 'stopped':
        return 'Tor: stopped (was running in this session)';
      default:
        return 'Tor: not running in this session (/untrackable on starts it here when no proxy is configured)';
    }
  }
}

/** Process-wide manager: one Tor per session. */
let current = null;
export function getTorManager(opts = {}) {
  if (!current) current = new TorManager(opts);
  else if (opts.onProgress) current.onProgress = opts.onProgress;
  return current;
}
export function resetTorManager() {
  current = null;
}
