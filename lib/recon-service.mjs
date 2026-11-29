/**
 * Run ReconAnything from its own source, on the same Android device.
 * The scanner is code from GitHub, not a service that has to be hosted at a
 * URL: /recon start fetches jaykk99/recon-anything when it is missing, runs the
 * checkout's setup script, and launches its API on the loopback default.
 * Interactive CLI startup only launches an already installed checkout.
 */
import { promises as fs } from 'node:fs';
import { spawn as spawnChild } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { discoverReconSettings, validateReconUrl } from './recon.mjs';

/** Fixed upstream, never taken from a model, a chat message or config. */
export const RECON_GITHUB_REPO = 'https://github.com/jaykk99/recon-anything.git';
/** The same-device API. A fresh install needs no URL configuration at all. */
export const LOCAL_RECON_URL = 'http://127.0.0.1:8000';
export const RECON_CLONE_TIMEOUT_MS = 5 * 60_000;
export const RECON_SETUP_TIMEOUT_MS = 20 * 60_000;

/** Everything local-run/termux-setup.sh has to have produced. */
const CHECKOUT_FILES = [
  'local-run/termux-start.sh',
  '.local-env',
  path.join('.venv', 'bin', 'python'),
  path.join('frontend', '.next', 'standalone', 'server.js'),
];

export function localReconDirs(home = os.homedir()) {
  return [
    path.join(home, 'recon-anything'),
    path.join(home, 'projects', 'recon-anything'),
    path.join(home, '.termux-code', 'repos', 'jaykk99', 'recon-anything'),
  ];
}

export function reconSetupLogPath(home = os.homedir()) {
  return path.join(home, '.termux-code', 'recon-setup.log');
}

export function isLoopbackReconUrl(url) {
  const host = new URL(validateReconUrl(url)).hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return host === '127.0.0.1' || host === 'localhost' || host === '::1';
}

async function fileExists(file) {
  try { await fs.access(file); return true; } catch { return false; }
}

async function isCompleteCheckout(dir, exists = fileExists) {
  for (const file of CHECKOUT_FILES) {
    if (!(await exists(path.join(dir, file)))) return false;
  }
  return true;
}

/** The first checkout present on disk, complete or not. */
async function existingCheckout(home, exists = fileExists) {
  for (const dir of localReconDirs(home)) {
    if (await exists(path.join(dir, 'local-run', 'termux-start.sh'))) return dir;
  }
  return null;
}

/**
 * Run one provisioning step with an argument array and no shell. Output is
 * collected for the setup log; a hung step is killed instead of wedging the
 * whole CLI.
 */
function runStep(spawn, command, args, { cwd, env, timeoutMs }) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      resolve({ ok: false, code: null, output: '', error: error.message });
      return;
    }
    let output = '';
    const collect = (chunk) => { if (output.length < 20_000) output += String(chunk); };
    child.stdout?.on('data', collect);
    child.stderr?.on('data', collect);
    let settled = false;
    const settle = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      try { child.kill('SIGTERM'); } catch { /* already gone */ }
      settle({ ok: false, timedOut: true, output, error: 'timed out' });
    }, timeoutMs);
    child.once('error', (error) => settle({ ok: false, output, error: error.message }));
    child.once('close', (code) => settle({ ok: code === 0, code, output }));
  });
}

/**
 * Obtain ReconAnything's own code from GitHub and run its setup on this
 * device. Only /recon start calls this, and only with the fixed upstream URL:
 * no repository, script or package name ever comes from a model or from chat
 * text. Returns { ok, dir, fetched, message }; it does not claim a working
 * install until the setup artifacts exist on disk.
 */
export async function provisionLocalRecon(config = {}, env = process.env, opts = {}) {
  const home = opts.home ?? os.homedir();
  const exists = opts.exists ?? fileExists;
  const spawn = opts.spawn ?? spawnChild;
  const settings = await discoverReconSettings(config, env, { home });
  if (!settings.enabled) return { ok: false, dir: null, fetched: false, message: 'ReconAnything is disabled. Use /recon on first.' };
  if (env.TERMUX_CODE_RECON_INSTALL === '0') {
    return {
      ok: false, dir: null, fetched: false,
      message: 'Automatic installation is disabled (TERMUX_CODE_RECON_INSTALL=0). Clone ' + RECON_GITHUB_REPO +
        ' into ~/recon-anything and run bash local-run/termux-setup.sh once.',
    };
  }

  const logPath = opts.logPath ?? reconSetupLogPath(home);
  const record = async (result) => {
    if (!result?.output) return;
    try {
      await fs.mkdir(path.dirname(logPath), { recursive: true, mode: 0o700 });
      await fs.appendFile(logPath, result.output, { mode: 0o600 });
    } catch { /* logging must never block the install */ }
  };

  let dir = await existingCheckout(home, exists);
  let fetched = false;
  if (!dir) {
    const target = opts.dir ?? localReconDirs(home)[0];
    await fs.mkdir(path.dirname(target), { recursive: true });
    const clone = opts.clone ?? (() => runStep(spawn, 'git',
      ['clone', '--depth', '1', RECON_GITHUB_REPO, target],
      { cwd: path.dirname(target), env, timeoutMs: RECON_CLONE_TIMEOUT_MS }));
    const result = await clone({ dir: target, env });
    await record(result);
    if (!result?.ok || !(await exists(path.join(target, 'local-run', 'termux-start.sh')))) {
      const detail = result?.timedOut ? 'git clone timed out'
        : result?.error || 'git clone exited ' + (result?.code ?? 'nonzero');
      return {
        ok: false, dir: null, fetched: false,
        message: 'Could not fetch ReconAnything from GitHub (' + detail + '). Check the connection and that git is installed (pkg install -y git). Log: ' + logPath,
      };
    }
    dir = target;
    fetched = true;
  }

  if (await isCompleteCheckout(dir, exists)) {
    return { ok: true, dir, fetched, message: 'ReconAnything is already installed at ' + dir + '.' };
  }

  const setup = opts.setup ?? (() => runStep(spawn, 'bash', ['local-run/termux-setup.sh'],
    { cwd: dir, env, timeoutMs: RECON_SETUP_TIMEOUT_MS }));
  const result = await setup({ dir, env });
  await record(result);
  if (!(await isCompleteCheckout(dir, exists))) {
    const detail = result?.timedOut ? 'setup timed out'
      : result?.error || 'setup exited ' + (result?.code ?? 'nonzero');
    return {
      ok: false, dir: null, fetched,
      message: 'ReconAnything is at ' + dir + ' but its setup did not finish (' + detail + '). Re-run: cd ' +
        dir + ' && bash local-run/termux-setup.sh — log: ' + logPath,
    };
  }
  return {
    ok: true, dir, fetched,
    message: 'ReconAnything ' + (fetched ? 'was fetched from GitHub and ' : '') + 'is set up at ' + dir + '.',
  };
}

async function probeLocal(url, code, fetcher = fetch) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 2000);
  try {
    const response = await fetcher(url + '/api/health', {
      signal: ctl.signal,
      headers: code ? { 'X-Access-Code': code } : {},
    });
    return response.ok;
  } catch { return false; }
  finally { clearTimeout(timer); }
}

/**
 * Returns a result with ok, started and message (plus the local url when it
 * serves one); it does not claim the backend is responsive until /api/health
 * answers successfully.
 */
export async function startLocalRecon(config = {}, env = process.env, opts = {}) {
  const home = opts.home ?? os.homedir();
  const settings = await discoverReconSettings(config, env, { home });
  if (!settings.enabled) return { ok: false, started: false, message: 'ReconAnything is disabled. Use /recon on first.' };
  let base;
  try { base = validateReconUrl(settings.url); }
  catch (error) { return { ok: false, started: false, message: error.message }; }

  // /recon start means "run it here". The scanner's code comes from GitHub, so
  // a remote or LAN setting is not a reason to refuse: switch to the local
  // default and say so, and let the caller persist it.
  let switched = '';
  if (!isLoopbackReconUrl(base)) {
    if (opts.provision === false) {
      return {
        ok: false, started: false,
        message: 'The configured scanner is remote/LAN (' + base + '). Start it on that device, or run /recon url ' +
          LOCAL_RECON_URL + ' and /recon start to run its GitHub code here.',
      };
    }
    base = LOCAL_RECON_URL;
    switched = 'Your configured backend was ' + validateReconUrl(settings.url) + '; running the scanner here instead. ';
  }

  const probe = opts.probe ?? (() => probeLocal(base, settings.code, opts.fetch));
  if (await probe()) {
    return { ok: true, started: false, url: base, message: switched + 'ReconAnything is already running at ' + base };
  }

  const exists = opts.exists ?? fileExists;
  let checkout = null;
  for (const dir of localReconDirs(home)) {
    if (await isCompleteCheckout(dir, exists)) { checkout = dir; break; }
  }
  let provisioned = '';
  if (!checkout) {
    if (opts.provision === false) {
      const partial = await existingCheckout(home, exists);
      return {
        ok: false, started: false,
        message: partial
          ? 'ReconAnything found at ' + partial + ', but setup is incomplete. Run: cd ' + partial + ' && bash local-run/termux-setup.sh'
          : 'ReconAnything is not installed locally. Run /recon start to fetch it from GitHub and set it up.',
      };
    }
    const install = await provisionLocalRecon(config, env, {
      home, exists, spawn: opts.spawn, clone: opts.clone, setup: opts.setup,
    });
    if (!install.ok) return { ok: false, started: false, message: switched + install.message };
    checkout = install.dir;
    provisioned = install.message + ' ';
    // A fresh checkout may carry the setup-generated access code.
    Object.assign(settings, await discoverReconSettings(config, env, { home }));
  }

  const stateDir = path.join(home, '.termux-code');
  const pidPath = path.join(stateDir, 'recon-anything.pid');
  const logPath = path.join(stateDir, 'recon-anything.log');
  await fs.mkdir(stateDir, { recursive: true, mode: 0o700 });
  try {
    const savedPid = Number((await fs.readFile(pidPath, 'utf8')).trim());
    if (Number.isSafeInteger(savedPid) && savedPid > 0) {
      const alive = opts.pidAlive ?? ((pid) => { try { process.kill(pid, 0); return true; } catch { return false; } });
      if (alive(savedPid)) {
        return { ok: false, started: true, url: base, message: switched + provisioned + 'ReconAnything process ' + savedPid + ' is still starting. Try /recon again; if it remains unavailable inspect ' + logPath };
      }
    }
  } catch { /* no previous pid */ }

  const log = await fs.open(logPath, 'a', 0o600);
  let child;
  try {
    const launch = opts.spawn ?? spawnChild;
    child = launch('bash', [path.join(checkout, 'local-run', 'termux-start.sh')], {
      cwd: checkout, detached: true, stdio: ['ignore', log.fd, log.fd],
      env: { ...env, RECON_BIND_HOST: '127.0.0.1' },
    });
    await new Promise((resolve, reject) => {
      child.once('spawn', resolve);
      child.once('error', reject);
    });
    child.unref();
    await fs.writeFile(pidPath, String(child.pid) + '\n', { mode: 0o600 });
  } catch (error) {
    return { ok: false, started: false, url: base, message: switched + provisioned + 'Could not launch ReconAnything: ' + error.message };
  } finally {
    await log.close();
  }
  const sleep = opts.sleep ?? ((ms) => new Promise(resolve => setTimeout(resolve, ms)));
  for (let attempt = 0; attempt < 8; attempt++) {
    await sleep(1000);
    if (await probe()) {
      return { ok: true, started: true, url: base, message: switched + provisioned + 'ReconAnything started on ' + base + ' (pid ' + child.pid + ').' };
    }
  }
  return {
    ok: false, started: true, url: base,
    message: switched + provisioned + 'Started ReconAnything (pid ' + child.pid + '), but its API is not ready yet. Check /recon again. Startup log: ' + logPath,
  };
}


/**
 * How long a startup attempt is remembered. Success (or a launch that is still
 * booting) is trusted briefly; a real failure waits, so a session with no
 * network does not re-clone on every turn it sees a security request.
 */
export const RECON_ENSURE_OK_TTL_MS = 60_000;
export const RECON_ENSURE_RETRY_MS = 10 * 60_000;

/**
 * Adaptive startup: make the scanner available without being asked to. This is
 * what a security request triggers, so there is no command to remember — it
 * probes, installs from GitHub when the checkout is missing, and launches.
 * One attempt runs at a time and a recent outcome is reused, so a turn that
 * does not need it never pays for a second clone or a second launch.
 */
export async function ensureLocalRecon(config = {}, env = process.env, opts = {}) {
  const state = opts.state;
  const now = Date.now();
  if (state?.ensureInFlight) return state.ensureInFlight;
  const last = state?.ensure;
  if (last && now - last.at < last.ttl) return last.result;
  const run = (async () => {
    let result;
    try {
      result = await startLocalRecon(config, env, { ...opts, provision: true });
    } catch (error) {
      result = { ok: false, started: false, message: 'Could not start ReconAnything: ' + (error?.message || error) };
    }
    if (state) {
      const settled = result?.ok === true || result?.started === true;
      state.ensure = { at: Date.now(), ttl: settled ? RECON_ENSURE_OK_TTL_MS : RECON_ENSURE_RETRY_MS, result };
    }
    return result;
  })();
  if (state) state.ensureInFlight = run;
  try { return await run; } finally { if (state) state.ensureInFlight = null; }
}

/** Interactive boot only: don't install packages, alter cwd, start remote
 * services, or submit scans. Disabled, non-local and not-yet-installed
 * configurations are skipped. Avoid probing unconfigured installations on
 * every ordinary CLI launch.
 */
export async function autoStartLocalRecon(config = {}, env = process.env, opts = {}) {
  if (env.TERMUX_CODE_RECON_AUTOSTART === '0') return null;
  const home = opts.home ?? os.homedir();
  const settings = await discoverReconSettings(config, env, { home });
  if (!settings.enabled) return null;
  try { if (!isLoopbackReconUrl(settings.url)) return null; }
  catch { return null; }
  const exists = opts.exists ?? fileExists;
  const installed = await Promise.all(localReconDirs(home).map(dir =>
    exists(path.join(dir, 'local-run', 'termux-start.sh'))));
  if (!installed.some(Boolean)) return null;
  return startLocalRecon(config, env, { ...opts, home, provision: false });
}
