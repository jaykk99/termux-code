/**
 * Run ReconAnything from its own source, on the same device.
 *
 * Rocket's rule (2026-12-12): recon must actually use ReconAnything installed
 * from git, the agent can configure it, and it must never read as a bare
 * "unavailable". So the first recon call that needs the full engine installs
 * jaykk99/recon-anything in the background while the built-in plugins answer
 * immediately; /recon start does the same install in the foreground.
 *
 * Backend only: the agent talks to the Python API, never the Next.js UI, so
 * setup is a venv plus the API packages. The backend runs as a child
 * of this termux-code session (same session, no separate terminal,
 * no detached orphan): a recon call starts it here when needed and
 * it stops when termux-code exits. A backend already running is
 * reused and never killed by us. Upstream's termux-setup.sh also
 * builds the frontend (the RAM-heaviest step on a phone) and pins
 * uvicorn[standard] (uvloop cannot build on Android), pydantic==2.14.1 and
 * cryptography==50.0.2 (no Android wheels, so exact pins force Rust source
 * builds). Here uvicorn is plain, pydantic is a range fastapi accepts, and
 * cryptography is not pinned at all: it is optional/lazy upstream and Termux
 * ships it as the python-cryptography package, visible through a
 * --system-site-packages venv. A community index (TUR) has prebuilt
 * pydantic-core wheels for Termux, but it is never added silently: it is
 * used only when the owner sets TERMUX_CODE_RECON_PIP_EXTRA_INDEX_URL.
 */
import { promises as fs } from 'node:fs';
import { spawn as spawnChild } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import os from 'node:os';
import path from 'node:path';
import { discoverReconSettings, validateReconUrl } from './recon.mjs';
import { getProxyRuntime, proxyFetch, shellEnvWithProxy } from './proxy.mjs';
import { isUntrackable } from './untrackable.mjs';
import { registerSessionChild, sessionChild, stopSessionChild } from './session-children.mjs';
import { rmSync } from 'node:fs';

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
/** Cold start imports ~724 plugins; /healthz is polled this long. */
export const RECON_READY_TIMEOUT_MS = 90_000;

/**
 * Backend packages, ranges instead of upstream's exact pins (see header).
 * No uvicorn[standard] (uvloop), no cryptography pin (pkg/lazy), no
 * frontend/npm at all.
 */
export const RECON_BACKEND_PACKAGES = [
  'fastapi>=0.110,<1',
  'uvicorn>=0.29,<1',
  'sqlalchemy>=2,<3',
  'httpx>=0.27,<1',
  'dnspython>=2.6',
  'phonenumbers>=8.13',
  'pydantic>=2.6,<3',
];

/** Written into the checkout by a finished backend-only install. */
export const RECON_INSTALL_MARKER = '.termux-code-recon.json';

/** What a finished backend-only install has produced. No frontend gate. */
const CHECKOUT_FILES = [
  path.join('backend', 'app', 'main.py'),
  '.local-env',
  path.join('.venv', 'bin', 'python'),
];

export const RECON_CONFIG_PRESETS = {
  phone: { concurrency: 8, rps: 20, workers: 16 },
  balanced: { concurrency: 16, rps: 50, workers: 32 },
  fast: { concurrency: 32, rps: 100, workers: 64 },
};

function clampInt(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

/**
 * Agent/owner-configurable backend tuning. Phone defaults (upstream ships
 * 64 concurrency / 200 RPS, which cooks a phone); env wins over config,
 * config is set with /recon config. Applied at backend launch.
 */
export function reconBackendConfig(config = {}, env = process.env) {
  return {
    concurrency: clampInt(env.RECON_CONCURRENCY ?? config.reconConcurrency, 8, 1, 256),
    rps: clampInt(env.RECON_RPS ?? config.reconRps, 20, 1, 1000),
    workers: clampInt(env.RECON_EXECUTOR_WORKERS ?? config.reconWorkers, 16, 1, 256),
    timeout: clampInt(env.RECON_TIMEOUT ?? config.reconTimeout, 0, 0, 3600) || null,
  };
}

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

function isTermux(env = process.env) {
  return Boolean(env.TERMUX_VERSION) || String(env.PREFIX || '').includes('com.termux');
}

async function fileExists(file) {
  try { await fs.access(file); return true; } catch { return false; }
}

export async function isCompleteReconCheckout(dir, exists = fileExists) {
  for (const file of CHECKOUT_FILES) {
    if (!(await exists(path.join(dir, file)))) return false;
  }
  return true;
}

/** The first checkout present on disk, complete or not. */
async function existingCheckout(home, exists = fileExists) {
  for (const dir of localReconDirs(home)) {
    if (await exists(path.join(dir, 'backend', 'app', 'main.py'))) return dir;
    if (await exists(path.join(dir, 'local-run', 'termux-start.sh'))) return dir;
  }
  return null;
}

async function readMarker(dir) {
  try {
    const marker = JSON.parse(await fs.readFile(path.join(dir, RECON_INSTALL_MARKER), 'utf8'));
    return marker && typeof marker === 'object' ? marker : null;
  } catch { return null; }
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
async function downloadTarball({ staging, env, spawn, fetchImpl = proxyFetch }) {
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

async function fetchedCheckout(staging) {
  return (await fileExists(path.join(staging, 'backend', 'app', 'main.py'))) ||
    (await fileExists(path.join(staging, 'local-run', 'termux-start.sh')));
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
  if (gitAttempt?.ok && await fetchedCheckout(staging)) {
    return { ok: true, source: 'git', output: gitAttempt.output || '' };
  }

  await fs.rm(staging, { recursive: true, force: true }).catch(() => {});
  const tarAttempt = download
    ? await download({ dir: staging, env })
    : await downloadTarball({ staging, env, spawn, fetchImpl });
  if (tarAttempt?.ok && await fetchedCheckout(staging)) {
    return { ok: true, source: 'tarball', output: tarAttempt.output || '' };
  }

  await fs.rm(staging, { recursive: true, force: true }).catch(() => {});
  return {
    ok: false, step: 'fetch',
    detail: [stepDetail(gitAttempt, 'git clone'), stepDetail(tarAttempt, 'download')].join('; '),
    output: (gitAttempt?.output || '') + (tarAttempt?.output || ''),
  };
}

/** Move the staged checkout into place without ever clobbering a real one. */
async function installCheckout(staging, target) {
  await fs.mkdir(path.dirname(target), { recursive: true });
  if (await fetchedCheckout(target)) return target;
  if (await fileExists(target)) {
    // A directory that is not a checkout is a leftover from an earlier
    // failed install: keep it, but out of the way, and use the fresh copy.
    await fs.rename(target, target + '.incomplete-' + Date.now());
  }
  await fs.rename(staging, target);
  return target;
}

async function checkoutSha(dir, spawn, env) {
  if (!(await fileExists(path.join(dir, '.git')))) return null;
  const result = await runStep(spawn, 'git', ['-C', dir, 'rev-parse', 'HEAD'],
    { cwd: dir, env, timeoutMs: 15_000 });
  const sha = String(result?.output || '').trim().split('\n').pop()?.trim() || '';
  return /^[0-9a-f]{7,64}$/i.test(sha) ? sha : null;
}

/**
 * .local-access-code + .local-env, the make-env.sh equivalent, in Node so it
 * needs neither bash nor cryptography. Existing files are never overwritten:
 * the access code the CLI already discovered must keep working.
 */
async function ensureLocalEnv(dir) {
  const codePath = path.join(dir, '.local-access-code');
  let code = '';
  try { code = (await fs.readFile(codePath, 'utf8')).trim(); } catch { /* generate below */ }
  if (!code) {
    code = randomBytes(18).toString('base64url');
    await fs.writeFile(codePath, code + '\n', { mode: 0o600 });
  }
  const envPath = path.join(dir, '.local-env');
  if (!(await fileExists(envPath))) {
    // Fernet key format is urlsafe-base64 of 32 bytes; generating it here
    // keeps setup working where cryptography is only a lazy optional.
    const key = randomBytes(32).toString('base64url') + '=';
    await fs.writeFile(envPath,
      'RECON_ACCESS_CODE=' + code + '\n' +
      'RECON_MASTER_KEY=' + key + '\n' +
      'RECON_API_URL=' + LOCAL_RECON_URL + '\n', { mode: 0o600 });
  }
}

async function writeMarker(dir, spawn, env) {
  const sha = (await checkoutSha(dir, spawn, env)) || 'master-tarball';
  const marker = { sha, installedAt: new Date().toISOString(), packages: RECON_BACKEND_PACKAGES };
  await fs.writeFile(path.join(dir, RECON_INSTALL_MARKER), JSON.stringify(marker, null, 2) + '\n', { mode: 0o600 });
  return marker;
}

/**
 * Backend-only setup: venv, API packages, local env, install marker.
 * No npm, no frontend build, no upstream setup script. Returns
 * { ok, step, detail, output }; a failure names the exact step.
 */
async function setupBackend({ dir, env, spawn, record, onProgress }) {
  const progress = (message) => { try { onProgress?.(message); } catch { /* display only */ } };
  const venvPython = path.join(dir, '.venv', 'bin', 'python');
  let output = '';
  if (!(await fileExists(venvPython))) {
    progress('Installing ReconAnything backend: creating Python venv in ' + dir + '…');
    const candidates = [...new Set([
      env.TERMUX_CODE_RECON_PYTHON, isTermux(env) ? 'python' : 'python3', 'python',
    ].filter(Boolean))];
    let venv = null;
    for (const python of candidates) {
      const args = ['-m', 'venv'];
      // On Termux this makes pkg-installed python-cryptography visible.
      if (isTermux(env)) args.push('--system-site-packages');
      args.push('.venv');
      venv = await runStep(spawn, python, args, { cwd: dir, env, timeoutMs: RECON_SETUP_TIMEOUT_MS });
      output += venv.output || '';
      if (venv.ok && await fileExists(venvPython)) break;
      venv = { ...venv, ok: false };
    }
    await record({ output });
    if (!venv?.ok) {
      return {
        ok: false, step: 'venv', output,
        detail: stepDetail(venv, 'python -m venv') +
          (isTermux(env) ? ' (install Python first: pkg install -y python)' : ''),
      };
    }
  }

  progress('Installing ReconAnything backend: pip installing ' +
    'fastapi, uvicorn, sqlalchemy, httpx, dnspython, phonenumbers, pydantic…');
  const pipArgs = ['-m', 'pip', 'install', '--disable-pip-version-check'];
  // Community wheel index (e.g. TUR) only on explicit owner opt-in, never
  // silently: it is a third-party index serving prebuilt Termux wheels.
  if (env.TERMUX_CODE_RECON_PIP_EXTRA_INDEX_URL) {
    pipArgs.push('--extra-index-url', env.TERMUX_CODE_RECON_PIP_EXTRA_INDEX_URL);
  }
  pipArgs.push(...RECON_BACKEND_PACKAGES);
  const pip = await runStep(spawn, venvPython, pipArgs,
    { cwd: dir, env, timeoutMs: RECON_SETUP_TIMEOUT_MS });
  output += pip.output || '';
  await record(pip);
  if (!pip.ok) {
    return {
      ok: false, step: 'pip install', output,
      detail: stepDetail(pip, 'pip install') +
        (isTermux(env) && !env.TERMUX_CODE_RECON_PIP_EXTRA_INDEX_URL
          ? ' (on Termux pydantic-core may need a prebuilt wheel: set TERMUX_CODE_RECON_PIP_EXTRA_INDEX_URL to a wheel index you trust, e.g. the TUR index, then retry /recon start)'
          : ''),
    };
  }

  try {
    await ensureLocalEnv(dir);
    const marker = await writeMarker(dir, spawn, env);
    return { ok: true, output, marker };
  } catch (error) {
    return { ok: false, step: 'local env', output, detail: String(error?.message || error) };
  }
}

/**
 * Obtain ReconAnything's own code from GitHub (fixed upstream only, never a
 * model/chat/config value) and install its backend on this device. Cached:
 * a complete checkout at the recorded SHA is left alone; setup re-runs only
 * on /recon update, or when the checkout SHA moved past the marker.
 * Returns { ok, dir, fetched, step?, message }.
 */
export async function provisionLocalRecon(config = {}, env = process.env, opts = {}) {
  const home = opts.home ?? os.homedir();
  const exists = opts.exists ?? fileExists;
  const spawn = opts.spawn ?? spawnChild;
  const progress = (message) => { try { opts.onProgress?.(message); } catch { /* display only */ } };
  const settings = await discoverReconSettings(config, env, { home });
  if (!settings.enabled) return { ok: false, dir: null, fetched: false, message: 'ReconAnything is disabled. Use /recon on first.' };
  const logPath = opts.logPath ?? reconSetupLogPath(home);
  if (env.TERMUX_CODE_RECON_INSTALL === '0' && !opts.force) {
    return {
      ok: false, dir: null, fetched: false, step: 'opt-out',
      message: 'Recon ready: built-in plugins scan locally now. Automatic ReconAnything installation is off ' +
        '(TERMUX_CODE_RECON_INSTALL=0), so the full backend was not installed from git. ' +
        'Unset it and run /recon start to install ' + RECON_GITHUB_REPO + ' into ~/recon-anything. Log: ' + logPath,
    };
  }

  const record = async (result) => {
    if (!result?.output) return;
    try {
      await fs.mkdir(path.dirname(logPath), { recursive: true, mode: 0o700 });
      await fs.appendFile(logPath, result.output, { mode: 0o600 });
    } catch { /* logging must never block the install */ }
  };

  let dir = await existingCheckout(home, exists);
  let fetched = false;

  if (dir && opts.update) {
    if (await fileExists(path.join(dir, '.git'))) {
      progress('Updating ReconAnything from git in ' + dir + '…');
      const pull = await runStep(spawn, 'git', ['-C', dir, 'pull', '--ff-only'],
        { cwd: dir, env, timeoutMs: RECON_CLONE_TIMEOUT_MS });
      await record(pull);
      if (!pull.ok) {
        return {
          ok: false, dir, fetched: false, step: 'git pull',
          message: 'Recon ready: built-in plugins scan locally now. Updating ReconAnything failed at git pull (' +
            stepDetail(pull, 'git pull') + '). Log: ' + logPath + '. Retry with /recon update.',
        };
      }
    } else {
      // Tarball checkout: fetch fresh, keep the local env/access code, swap.
      progress('Updating ReconAnything from GitHub (tarball checkout)…');
      const staging = path.join(home, '.termux-code', 'tmp',
        'recon-fetch-' + process.pid + '-' + Date.now().toString(36));
      await fs.mkdir(path.dirname(staging), { recursive: true, mode: 0o700 });
      const result = await fetchCheckout({
        staging, env, spawn, clone: opts.clone, download: opts.download, fetchImpl: opts.fetch,
      });
      await record(result);
      if (!result?.ok) {
        return {
          ok: false, dir, fetched: false, step: 'fetch',
          message: 'Recon ready: built-in plugins scan locally now. Updating ReconAnything failed at fetch (' +
            (result?.detail || 'fetch failed') + '). Log: ' + logPath + '. Retry with /recon update.',
        };
      }
      for (const keep of ['.local-env', '.local-access-code']) {
        try { await fs.copyFile(path.join(dir, keep), path.join(staging, keep)); } catch { /* setup regenerates */ }
      }
      const backup = dir + '.pre-update-' + Date.now();
      await fs.rename(dir, backup);
      await fs.rename(staging, dir);
      fetched = true;
      const setup = await runSetup(dir);
      if (!setup.ok) return setupFailure(dir, fetched, setup);
      await fs.rm(backup, { recursive: true, force: true }).catch(() => {});
      return {
        ok: true, dir, fetched,
        message: 'ReconAnything updated from GitHub and its backend is set up at ' + dir + '.',
      };
    }
    const setup = await runSetup(dir);
    if (!setup.ok) return setupFailure(dir, false, setup);
    return { ok: true, dir, fetched: false, message: 'ReconAnything updated from git and its backend is set up at ' + dir + '.' };
  }

  if (!dir) {
    const target = opts.dir ?? localReconDirs(home)[0];
    // Stage next to (not inside) the target, so an interrupted fetch can never
    // leave a half checkout that every later attempt trips over.
    const staging = path.join(home, '.termux-code', 'tmp',
      'recon-fetch-' + process.pid + '-' + Date.now().toString(36));
    await fs.mkdir(path.dirname(staging), { recursive: true, mode: 0o700 });
    progress('Installing ReconAnything from git (' + RECON_GITHUB_REPO + ') into ' + target + '…');
    const result = await fetchCheckout({
      staging, env, spawn,
      clone: opts.clone, download: opts.download, fetchImpl: opts.fetch,
    });
    await record(result);
    const installed = result?.ok ? await installCheckout(staging, target).catch(() => null) : null;
    if (!installed) {
      await fs.rm(staging, { recursive: true, force: true }).catch(() => {});
      return {
        ok: false, dir: null, fetched: false, step: 'fetch',
        message: 'Recon ready: built-in plugins scan locally now. Installing the full ReconAnything backend ' +
          'failed at fetch (' + (result?.detail || 'fetch failed') + '). Check the connection and that git or tar ' +
          'is installed (pkg install -y git tar), then retry with /recon start. Log: ' + logPath,
      };
    }
    dir = installed;
    fetched = true;
  }

  async function runSetup(targetDir) {
    if (opts.setup) {
      const result = await opts.setup({ dir: targetDir, env });
      await record(result);
      if (await isCompleteReconCheckout(targetDir, exists)) {
        if (!(await readMarker(targetDir))) await writeMarker(targetDir, spawn, env).catch(() => {});
        return { ok: true, output: result?.output || '' };
      }
      return {
        ok: false, step: 'setup', output: result?.output || '',
        detail: result?.timedOut ? 'setup timed out' : result?.error || 'setup exited ' + (result?.code ?? 'nonzero'),
      };
    }
    return setupBackend({ dir: targetDir, env, spawn, record, onProgress: progress });
  }

  function setupFailure(targetDir, wasFetched, setup) {
    return {
      ok: false, dir: null, fetched: wasFetched, step: setup.step || 'setup',
      message: 'Recon ready: built-in plugins scan locally now. ReconAnything is at ' + targetDir +
        ' but installing its backend failed at ' + (setup.step || 'setup') + ' (' + (setup.detail || 'setup did not finish') +
        '). Log: ' + logPath + '. Retry with /recon start.',
    };
  }

  if (await isCompleteReconCheckout(dir, exists)) {
    const marker = await readMarker(dir);
    const sha = await checkoutSha(dir, spawn, env);
    if (!marker) {
      await writeMarker(dir, spawn, env).catch(() => {});
      return { ok: true, dir, fetched, message: 'ReconAnything backend is already installed at ' + dir + '.' };
    }
    if (!sha || marker.sha === sha || marker.sha === 'master-tarball') {
      return {
        ok: true, dir, fetched,
        message: fetched
          ? 'ReconAnything was fetched from GitHub and its backend is set up at ' + dir + '.'
          : 'ReconAnything backend is already installed at ' + dir + ' (' + String(marker.sha).slice(0, 12) + ').',
      };
    }
    // Checkout moved past the recorded install: sync backend deps once.
    progress('ReconAnything checkout changed (' + String(marker.sha).slice(0, 12) + ' → ' +
      sha.slice(0, 12) + '); reinstalling backend packages…');
    const setup = await runSetup(dir);
    if (!setup.ok) return setupFailure(dir, fetched, setup);
    return { ok: true, dir, fetched, message: 'ReconAnything backend updated to ' + sha.slice(0, 12) + ' at ' + dir + '.' };
  }

  const setup = await runSetup(dir);
  if (!setup.ok) return setupFailure(dir, fetched, setup);
  return {
    ok: true, dir, fetched,
    message: 'ReconAnything ' + (fetched ? 'was fetched from GitHub and ' : '') +
      'backend is set up at ' + dir + ' (backend only, no frontend build).',
  };
}

async function probeOnce(url, code, fetcher) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 2000);
  try {
    const response = await fetcher(url, {
      signal: ctl.signal,
      headers: code ? { 'X-Access-Code': code } : {},
    });
    return response.ok;
  } catch { return false; }
  finally { clearTimeout(timer); }
}

/**
 * /healthz is cheap; /api/health imports every plugin and is slow cold, so
 * readiness is healthz first, then one api/health confirmation.
 */
async function probeLocal(url, code, fetcher = fetch) {
  if (!(await probeOnce(url + '/healthz', code, fetcher))) {
    // Older checkouts may not serve /healthz; fall back to the API check.
    return probeOnce(url + '/api/health', code, fetcher);
  }
  return probeOnce(url + '/api/health', code, fetcher);
}

async function readLocalEnv(dir) {
  const values = {};
  try {
    for (const line of (await fs.readFile(path.join(dir, '.local-env'), 'utf8')).split('\n')) {
      const match = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
      if (match) values[match[1]] = match[2].trim();
    }
  } catch { /* setup generates it */ }
  return values;
}

/**
 * Returns { ok, started, installing?, url?, message }. Foreground by
 * default (/recon start): installs from git if needed, then launches one
 * uvicorn process on loopback and waits for /healthz + /api/health.
 * With allowProvision:false (a model turn) it never blocks the turn: it
 * kicks the install/start into the background and says so, while the
 * built-in plugins answer now.
 */
export async function startLocalRecon(config = {}, env = process.env, opts = {}) {
  const home = opts.home ?? os.homedir();
  const settings = await discoverReconSettings(config, env, { home });
  if (!settings.enabled) return { ok: false, started: false, message: 'ReconAnything is disabled. Use /recon on first.' };
  let base;
  try { base = validateReconUrl(settings.url); }
  catch (error) { return { ok: false, started: false, message: error.message }; }

  // Running it here means the loopback default; a remote/LAN setting is not
  // a reason to refuse, switch and say so, caller persists it.
  let switched = '';
  if (!isLoopbackReconUrl(base)) {
    base = LOCAL_RECON_URL;
    switched = 'Your configured backend was ' + validateReconUrl(settings.url) + '; running the scanner here instead. ';
  }

  const probe = opts.probe ?? (() => probeLocal(base, settings.code, opts.fetch));
  if (await probe()) {
    const ours = sessionChild('recon');
    return {
      ok: true, started: false, reused: !ours, inSession: Boolean(ours), url: base,
      message: switched + 'Recon ready: full ReconAnything backend is running at ' + base +
        (ours ? ' in this session (pid ' + ours.pid + '), stops when termux-code exits.'
          : ' (already running, reused by this session; termux-code will not stop it).'),
    };
  }

  const exists = opts.exists ?? fileExists;
  let checkout = null;
  for (const dir of localReconDirs(home)) {
    if (await isCompleteReconCheckout(dir, exists)) { checkout = dir; break; }
  }
  let provisioned = '';
  if (!checkout || opts.update) {
    if (opts.allowProvision === false) {
      const background = ensureReconBackendInBackground(config, env, opts);
      return { ok: false, started: false, installing: background.installing, url: base, message: switched + background.message };
    }
    const install = await provisionLocalRecon(config, env, {
      home, exists, spawn: opts.spawn, clone: opts.clone, download: opts.download,
      fetch: opts.fetch, setup: opts.setup, update: opts.update, onProgress: opts.onProgress,
      force: opts.force,
    });
    if (!install.ok) return { ok: false, started: false, url: base, message: switched + install.message };
    checkout = install.dir;
    provisioned = install.message + ' ';
    // A fresh checkout may carry the setup-generated access code.
    Object.assign(settings, await discoverReconSettings(config, env, { home }));
  } else if (opts.allowProvision !== false) {
    // Foreground start syncs deps once if the checkout SHA moved.
    const sync = await provisionLocalRecon(config, env, {
      home, exists, spawn: opts.spawn, setup: opts.setup, onProgress: opts.onProgress,
    }).catch(() => null);
    if (sync && !sync.ok) return { ok: false, started: false, url: base, message: switched + sync.message };
    if (sync?.message && !/already installed/.test(sync.message)) provisioned = sync.message + ' ';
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
        return {
          ok: false, started: true, url: base,
          message: switched + provisioned + 'Recon ready: built-in plugins scan locally now; full ReconAnything ' +
            'backend process ' + savedPid + ' is still starting (cold start imports its plugins). ' +
            'Later calls use it once /healthz answers. Startup log: ' + logPath,
        };
      }
    }
  } catch { /* no previous pid */ }

  const localEnv = await readLocalEnv(checkout);
  const tuning = reconBackendConfig(config, env);
  const port = new URL(base).port || '8000';
  // Route what honours proxy env (httpx) through the same proxy/Tor.
  // Direct socket/DNS plugins cannot be routed this way, so scans on
  // this local backend refuse in untrackable mode (lib/recon.mjs)
  // instead of leaking the real IP. Loopback health stays direct.
  const runtime = opts.proxyRuntime ?? getProxyRuntime();
  const routeProxy = runtime?.effectiveProxy?.() || null;
  const routedEnv = routeProxy && (isUntrackable() || runtime.require)
    ? shellEnvWithProxy(env, routeProxy.url) : env;
  const launchEnv = {
    ...localEnv, ...routedEnv,
    RECON_BIND_HOST: '127.0.0.1',
    RECON_API_URL: base,
    RECON_CONCURRENCY: String(tuning.concurrency),
    RECON_RPS: String(tuning.rps),
    RECON_EXECUTOR_WORKERS: String(tuning.workers),
    ...(tuning.timeout ? { RECON_TIMEOUT: String(tuning.timeout) } : {}),
    ...(settings.code ? { RECON_ACCESS_CODE: settings.code }
      : localEnv.RECON_ACCESS_CODE ? { RECON_ACCESS_CODE: localEnv.RECON_ACCESS_CODE } : {}),
  };

  const log = await fs.open(logPath, 'a', 0o600);
  let child;
  try {
    const launch = opts.spawn ?? spawnChild;
    // One uvicorn process, backend only: no worker/frontend processes, the
    // API's in-process queue runs scans. Loopback only.
    child = launch(path.join(checkout, '.venv', 'bin', 'python'),
      ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', port], {
        cwd: path.join(checkout, 'backend'),
        stdio: ['ignore', log.fd, log.fd], env: launchEnv, detached: process.platform !== 'win32',
      });
    await new Promise((resolve, reject) => {
      child.once('spawn', resolve);
      child.once('error', reject);
    });
    // Same session, managed here: tracked, narrated on death, killed
    // on exit. Own process group so terminal signals do not kill it
    // directly; never an orphan, no separate terminal.
    registerSessionChild('recon', child, {
      port: Number(port), label: 'ReconAnything backend',
      cleanup: () => { try { rmSync(pidPath, { force: true }); } catch { /* gone */ } },
      onExit: (code, signal) => {
        try { opts.onProgress?.('ReconAnything backend died in this session (' + (signal || 'code ' + (code ?? 'unknown')) + '); the next recon call starts it here again.'); } catch { /* narration only */ }
      },
    });
    await fs.writeFile(pidPath, String(child.pid) + '\n', { mode: 0o600 });
  } catch (error) {
    return {
      ok: false, started: false, url: base,
      message: switched + provisioned + 'Recon ready: built-in plugins scan locally now. ' +
        'Launching the full backend failed (' + error.message + '). Startup log: ' + logPath +
        '. Retry with /recon start.',
    };
  } finally {
    await log.close();
  }
  const sleep = opts.sleep ?? ((ms) => new Promise(resolve => setTimeout(resolve, ms)));
  const readyTimeoutMs = opts.readyTimeoutMs ?? RECON_READY_TIMEOUT_MS;
  let waited = 0;
  while (waited < readyTimeoutMs) {
    await sleep(1000);
    waited += 1000;
    if (await probe()) {
      return {
        ok: true, started: true, inSession: true, url: base,
        message: switched + provisioned + 'Recon ready: full ReconAnything backend started in this session on ' + base +
          ' (pid ' + child.pid + ', stops when termux-code exits, concurrency ' + tuning.concurrency + ', rps ' + tuning.rps +
          ', workers ' + tuning.workers + ').',
      };
    }
  }
  return {
    ok: false, started: true, url: base,
    message: switched + provisioned + 'Recon ready: built-in plugins scan locally now; full ReconAnything backend ' +
      '(pid ' + child.pid + ') is still starting after ' + Math.round(readyTimeoutMs / 1000) +
      's (cold plugin import). Later calls use it once /healthz answers. Startup log: ' + logPath,
  };
}

/**
 * Background install/start state, per home. The first recon call kicks it;
 * repeat calls report the same installing state instead of re-cloning.
 * A failure is retried only after a window, never on every turn.
 */
const backgroundState = new Map();
export const RECON_INSTALL_RETRY_MS = 5 * 60_000;

export function reconInstallStatus(home = os.homedir()) {
  const state = backgroundState.get(home);
  if (!state) return { state: 'idle', message: '', logPath: reconSetupLogPath(home) };
  return { state: state.state, message: state.message, logPath: state.logPath, step: state.step || null };
}

export function ensureReconBackendInBackground(config = {}, env = process.env, opts = {}) {
  const home = opts.home ?? os.homedir();
  const logPath = opts.logPath ?? reconSetupLogPath(home);
  const ready = 'Recon ready: built-in plugins scan locally now; ';
  if (config.reconDisabled === true) {
    return { ok: false, installing: false, state: 'disabled', logPath, message: 'ReconAnything is disabled. Use /recon on first.' };
  }
  if (env.TERMUX_CODE_RECON_INSTALL === '0' && !opts.force) {
    return {
      ok: false, installing: false, state: 'opt-out', logPath,
      message: ready + 'automatic installation of the full ReconAnything backend from git is off ' +
        '(TERMUX_CODE_RECON_INSTALL=0). Unset it and the first recon call installs it, or run /recon start. Log: ' + logPath,
    };
  }
  const existing = backgroundState.get(home);
  if (existing?.state === 'installing') {
    return { ok: false, installing: true, state: 'installing', logPath, message: existing.message };
  }
  if (existing?.state === 'failed' && Date.now() - existing.finishedAt < RECON_INSTALL_RETRY_MS && !opts.force) {
    return { ok: false, installing: false, state: 'failed', logPath, message: existing.message };
  }
  const state = {
    state: 'installing', logPath, startedAt: Date.now(), finishedAt: 0, step: null,
    message: ready + 'full ReconAnything backend is installing from git in the background ' +
      '(' + RECON_GITHUB_REPO + ' → ~/recon-anything, backend only). Later calls use it once ready. ' +
      'Progress log: ' + logPath,
  };
  backgroundState.set(home, state);
  const onProgress = (message) => {
    state.message = ready + message + ' Later calls use the full backend once ready. Progress log: ' + logPath;
    try { opts.onProgress?.(message); } catch { /* display only */ }
  };
  const run = opts.backgroundImpl
    ? () => opts.backgroundImpl({ onProgress })
    : () => startLocalRecon(config, env, { ...opts, allowProvision: true, onProgress });
  state.promise = Promise.resolve()
    .then(run)
    .then((result) => {
      state.finishedAt = Date.now();
      if (result?.ok) {
        state.state = 'ready';
        state.message = result.message || (ready + 'full ReconAnything backend is running.');
      } else {
        state.state = 'failed';
        state.step = result?.step || null;
        state.message = result?.message ||
          (ready + 'installing the full backend did not finish. Log: ' + logPath + '. Retry with /recon start.');
      }
      try { opts.onDone?.(result); } catch { /* display only */ }
      return result;
    })
    .catch((error) => {
      state.finishedAt = Date.now();
      state.state = 'failed';
      state.message = ready + 'installing the full ReconAnything backend failed (' +
        String(error?.message || error) + '). Log: ' + logPath + '. Retry with /recon start.';
      return { ok: false, message: state.message };
    });
  // Background by design: nobody awaits this on the turn that kicked it.
  state.promise.catch(() => {});
  return { ok: false, installing: true, state: 'installing', logPath, message: state.message };
}

/** Stop the backend this session started. A reused one is left alone. */
export async function stopLocalRecon(home = os.homedir()) {
  const ours = sessionChild('recon');
  if (!ours) return { stopped: false, reused: true };
  await stopSessionChild('recon');
  await fs.rm(path.join(home, '.termux-code', 'recon-anything.pid'), { force: true }).catch(() => {});
  return { stopped: true, pid: ours.pid, port: ours.port };
}

/** One plain line: in-session, reused, installing, failed, or not running. */
export function reconSessionLine(home = os.homedir()) {
  const ours = sessionChild('recon');
  if (ours) return 'ReconAnything backend: running in this session (pid ' + ours.pid + ', 127.0.0.1:' + ours.port + '), stops when termux-code exits';
  const background = reconInstallStatus(home);
  if (background.state === 'installing') return 'ReconAnything backend: installing/starting in this session in the background';
  if (background.state === 'failed') return 'ReconAnything backend: last in-session install/start failed — ' + background.message;
  if (background.state === 'ready') return 'ReconAnything backend: running (already running, reused by this session; termux-code will not stop it)';
  return 'ReconAnything backend: not running in this session (a recon call starts it here when needed)';
}

/** Structured + printable status for /recon and /recon status. Never a bare dead end. */
export async function getReconStatus(config = {}, env = process.env, opts = {}) {
  const home = opts.home ?? os.homedir();
  const settings = await discoverReconSettings(config, env, { home });
  const tuning = reconBackendConfig(config, env);
  const logPath = reconSetupLogPath(home);
  if (!settings.enabled) {
    return {
      enabled: false, running: false, installed: false, tuning, logPath,
      text: 'ReconAnything disabled. /recon on to enable.',
    };
  }
  let base = LOCAL_RECON_URL;
  try { base = validateReconUrl(settings.url); } catch { /* status still prints */ }
  const probe = opts.probe ?? (() => probeLocal(base, settings.code, opts.fetch));
  const running = opts.probe === false ? false : await probe().catch(() => false);
  const dir = await existingCheckout(home, opts.exists ?? fileExists);
  const installed = dir ? await isCompleteReconCheckout(dir, opts.exists ?? fileExists) : false;
  const marker = dir ? await readMarker(dir) : null;
  const background = reconInstallStatus(home);
  let backendLine;
  const ours = sessionChild('recon');
  if (running && ours) backendLine = 'full ReconAnything backend: running in this session at ' + base + ' (pid ' + ours.pid + '), stops when termux-code exits';
  else if (running) backendLine = 'full ReconAnything backend: running at ' + base + ' (already running, reused by this session; termux-code will not stop it)';
  else if (background.state === 'installing') backendLine = 'full ReconAnything backend: installing from git in the background. Progress log: ' + logPath;
  else if (background.state === 'failed') backendLine = 'full ReconAnything backend: last install/start did not finish. ' + background.message;
  else if (installed) backendLine = 'full ReconAnything backend: installed at ' + dir +
    (marker?.sha ? ' (' + String(marker.sha).slice(0, 12) + ')' : '') +
    ', not running yet. /recon start launches it in this session; a recon call starts it here in the background.';
  else if (dir) backendLine = 'full ReconAnything backend: checkout at ' + dir +
    ' is incomplete. /recon start finishes the backend install from git; a recon call does it in the background.';
  else if (env.TERMUX_CODE_RECON_INSTALL === '0') backendLine = 'full ReconAnything backend: not installed, and automatic install is off ' +
    '(TERMUX_CODE_RECON_INSTALL=0). Unset it, then /recon start installs it from ' + RECON_GITHUB_REPO + '.';
  else backendLine = 'full ReconAnything backend: not installed yet. The first recon call installs it from git ' +
    '(' + RECON_GITHUB_REPO + ' → ~/recon-anything, backend only) and starts it in this session in the background; /recon start installs and launches it here now.';
  const text = [
    isUntrackable()
      ? 'Untrackable mode: built-in plugins and scans on a local backend refuse, because their direct DNS/socket traffic would show the real IP. Health/plugins on loopback still work; a remote backend reached through the proxy can scan.'
      : 'Recon ready: built-in plugins (dns, email, tls, headers, exposure, ports) scan locally now.',
    backendLine,
    'backend config: concurrency=' + tuning.concurrency + ' rps=' + tuning.rps + ' workers=' + tuning.workers +
      ' (change: /recon config preset phone|balanced|fast, or /recon config concurrency|rps|workers <n>; applies at next backend start)',
    '/recon start = install from git + launch now · /recon update = update from git · /recon url <url> = use another backend',
  ].join('\n');
  return { enabled: true, url: base, running, installed, dir, sha: marker?.sha || null, background, tuning, logPath, text };
}
