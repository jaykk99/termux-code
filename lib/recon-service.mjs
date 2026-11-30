/**
 * Run ReconAnything from its own source, on the same Android device.
 * The scanner is code from GitHub, not a service that has to be hosted at a
 * URL: /recon start fetches jaykk99/recon-anything when it is missing, runs the
 * checkout's setup script, and launches its API on the loopback default.
 * Interactive CLI startup only launches an already installed checkout.
 */
import { promises as fs } from 'node:fs';
import { spawn as spawnChild } from 'node:child_process';
import { Readable } from 'node:stream';
import os from 'node:os';
import path from 'node:path';
import { discoverReconSettings, validateReconUrl } from './recon.mjs';

/** Fixed upstream, never taken from a model, a chat message or config. */
export const RECON_GITHUB_REPO = 'https://github.com/jaykk99/recon-anything.git';
/** Same commit as RECON_GITHUB_REPO's default branch; used when git is unusable. */
export const RECON_TARBALL_URL = 'https://codeload.github.com/jaykk99/recon-anything/tar.gz/refs/heads/master';
/**
 * Paths the checkout does not need on a phone. Upstream commits a 490 MB
 * x86_64 Linux virtualenv for Mythril; it cannot run on Termux/Android, and
 * fetching it is what made a plain clone a 675 MB checkout that dies with
 * "git clone exited 128" (typically no space / a dropped transfer). The
 * Mythril plugin already treats a missing venv as "not available" and falls
 * back to PATH, so skipping it here only drops an unusable binary tree.
 */
export const RECON_SKIP_PATHS = ['.venv-mythril'];
/** The same-device API. A fresh install needs no URL configuration at all. */
export const LOCAL_RECON_URL = 'http://127.0.0.1:8000';
export const RECON_CLONE_TIMEOUT_MS = 5 * 60_000;
export const RECON_TARBALL_TIMEOUT_MS = 10 * 60_000;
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
function runStep(spawn, command, args, { cwd, env, timeoutMs, input }) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, { cwd, env, stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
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
    if (input) {
      // Stream the response straight into tar: a phone should never have to
      // hold the whole archive in memory or on disk before extracting it.
      child.stdin.on('error', () => { /* tar exited; the close handler reports it */ });
      Readable.fromWeb(input).on('error', (error) => {
        try { child.kill('SIGTERM'); } catch { /* already gone */ }
        settle({ ok: false, output, error: 'download failed: ' + (error?.message || error) });
      }).pipe(child.stdin);
    }
  });
}

/** The last useful line of a step's output, for a one-line error message. */
function lastOutputLine(output) {
  const line = String(output || '').split('\n').map((l) => l.trim()).filter(Boolean).pop() || '';
  return line.length > 180 ? line.slice(0, 180) + '…' : line;
}

/** Why one fetch attempt failed, in the words the tool that failed used. */
function stepDetail(result, label) {
  if (!result) return label + ' did not run';
  if (result.timedOut) return label + ' timed out';
  if (result.error) return label + ': ' + result.error;
  const line = lastOutputLine(result.output);
  return label + ' exited ' + (result.code ?? 'nonzero') + (line ? ': ' + line : '');
}

/**
 * Fetch the same commit without git: GitHub's tarball over HTTPS, extracted
 * with the phone's tar while the committed x86 virtualenv is skipped. Used
 * when git is missing or its clone fails, so a missing/broken git no longer
 * makes the automatic install impossible.
 */
async function downloadTarball({ staging, env, spawn, fetchImpl = fetch }) {
  await fs.rm(staging, { recursive: true, force: true });
  await fs.mkdir(staging, { recursive: true, mode: 0o700 });
  let response;
  try {
    response = await fetchImpl(RECON_TARBALL_URL, { redirect: 'follow' });
  } catch (error) {
    return { ok: false, output: '', error: 'request failed: ' + (error?.message || error) };
  }
  if (!response?.ok || !response.body) {
    return { ok: false, output: '', error: 'HTTP ' + (response?.status ?? 'unknown') };
  }
  const args = ['-xzf', '-', '--strip-components=1', '-C', staging];
  for (const skip of RECON_SKIP_PATHS) {
    args.push('--exclude=*/' + skip, '--exclude=*/' + skip + '/*');
  }
  return runStep(spawn, 'tar', args, {
    cwd: staging, env, timeoutMs: RECON_TARBALL_TIMEOUT_MS, input: response.body,
  });
}

/**
 * A shallow partial clone with the unusable x86 virtualenv left out of the
 * checkout: ~52 MB instead of ~675 MB, which is the difference between an
 * install that finishes on a phone and one that dies part-way through.
 */
async function sparseClone({ staging, env, spawn }) {
  const cwd = path.dirname(staging);
  const clone = await runStep(spawn, 'git',
    ['clone', '--depth', '1', '--filter=blob:none', '--sparse', RECON_GITHUB_REPO, staging],
    { cwd, env, timeoutMs: RECON_CLONE_TIMEOUT_MS });
  if (!clone.ok) return clone;
  const checkout = await runStep(spawn, 'git',
    ['-C', staging, 'sparse-checkout', 'set', '--no-cone', '/*',
      ...RECON_SKIP_PATHS.map((skip) => '!/' + skip + '/')],
    { cwd, env, timeoutMs: RECON_CLONE_TIMEOUT_MS });
  return { ...checkout, output: (clone.output || '') + (checkout.output || '') };
}

/**
 * Get the code into a staging directory, trying git first (smallest transfer)
 * and the HTTPS tarball second (needs no git). Returns { ok, source, ... } and
 * never leaves a partial staging directory behind on failure.
 */
async function fetchCheckout({ staging, env, spawn, clone, download, fetchImpl }) {
  const gitAttempt = clone
    ? await clone({ dir: staging, env })
    : await sparseClone({ staging, env, spawn });
  const gitOk = gitAttempt?.ok && await fileExists(path.join(staging, 'local-run', 'termux-start.sh'));
  if (gitOk) return { ok: true, source: 'git', output: gitAttempt.output || '' };

  await fs.rm(staging, { recursive: true, force: true }).catch(() => {});
  const tarAttempt = download
    ? await download({ dir: staging, env })
    : await downloadTarball({ staging, env, spawn, fetchImpl });
  if (tarAttempt?.ok && await fileExists(path.join(staging, 'local-run', 'termux-start.sh'))) {
    return { ok: true, source: 'tarball', output: tarAttempt.output || '' };
  }

  await fs.rm(staging, { recursive: true, force: true }).catch(() => {});
  return {
    ok: false,
    detail: [stepDetail(gitAttempt, 'git clone'), stepDetail(tarAttempt, 'download')].join('; '),
    output: (gitAttempt?.output || '') + (tarAttempt?.output || ''),
  };
}

/** Move the staged checkout into place without ever clobbering a real one. */
async function installCheckout(staging, target) {
  await fs.mkdir(path.dirname(target), { recursive: true });
  if (await fileExists(path.join(target, 'local-run', 'termux-start.sh'))) return target;
  if (await fileExists(target)) {
    // A directory that is not a checkout is a leftover from an earlier
    // failed install: keep it, but out of the way, and use the fresh copy.
    await fs.rename(target, target + '.incomplete-' + Date.now());
  }
  await fs.rename(staging, target);
  return target;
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
    // Stage next to (not inside) the target, so an interrupted fetch can never
    // leave a half checkout that every later attempt trips over.
    const staging = path.join(home, '.termux-code', 'tmp',
      'recon-fetch-' + process.pid + '-' + Date.now().toString(36));
    await fs.mkdir(path.dirname(staging), { recursive: true, mode: 0o700 });
    const result = await fetchCheckout({
      staging, env, spawn,
      clone: opts.clone, download: opts.download, fetchImpl: opts.fetch,
    });
    await record(result);
    const installed = result?.ok ? await installCheckout(staging, target).catch(() => null) : null;
    if (!installed) {
      await fs.rm(staging, { recursive: true, force: true }).catch(() => {});
      return {
        ok: false, dir: null, fetched: false,
        message: 'Could not fetch ReconAnything from GitHub (' + (result?.detail || 'fetch failed') +
          '). Check the connection and that git or tar is installed (pkg install -y git tar). Log: ' + logPath,
      };
    }
    dir = installed;
    fetched = true;
  }

  if (await isCompleteCheckout(dir, exists)) {
    return {
      ok: true, dir, fetched,
      message: fetched
        ? 'ReconAnything was fetched from GitHub and is set up at ' + dir + '.'
        : 'ReconAnything is already installed at ' + dir + '.',
    };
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
      home, exists, spawn: opts.spawn, clone: opts.clone, download: opts.download,
      fetch: opts.fetch, setup: opts.setup,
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
