import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {
  RECON_BACKEND_PACKAGES, RECON_CONFIG_PRESETS, ensureReconBackendInBackground,
  getReconStatus, isCompleteReconCheckout, isLoopbackReconUrl, provisionLocalRecon,
  reconBackendConfig, reconInstallStatus, startLocalRecon,
} from '../lib/recon-service.mjs';

const LOCAL = { reconApiUrl: 'http://127.0.0.1:8000' };
// Backend-only complete: API entry, local env, venv python. No frontend.
const COMPLETE = ['backend/app/main.py', '.local-env', '.venv/bin/python'];
const CHECKOUT = ['backend/app/main.py', 'local-run/termux-start.sh'];

async function makeCheckout(repo, files = COMPLETE) {
  for (const file of files) {
    await mkdir(path.dirname(path.join(repo, file)), { recursive: true });
    await writeFile(path.join(repo, file), 'test');
  }
}

/**
 * Spawn stand-in: records calls, emits spawn+close for install steps, and
 * creates the venv python when asked to make a venv. The uvicorn launch
 * only emits spawn (it is a same-session child, long-lived).
 */
function recordingSpawn(pid = 43210) {
  const calls = [];
  const spawn = (bin, args, options) => {
    calls.push({ bin, args, options });
    const child = new EventEmitter();
    child.pid = pid;
    child.unref = () => {};
    const isLaunch = args.includes('uvicorn');
    const work = args.includes('venv')
      ? makeCheckout(options.cwd, ['.venv/bin/python'])
      : Promise.resolve();
    queueMicrotask(() => {
      work.then(() => {
        child.emit('spawn');
        if (!isLaunch) child.emit('close', 0);
      }, () => child.emit('close', 1));
    });
    return child;
  };
  return { spawn, calls };
}

describe('install on first call, in the background', () => {
  it('a turn kicks the background install instead of refusing to install', async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), 'tc-recon-bg-'));
    try {
      let installs = 0;
      let release;
      const gate = new Promise((resolve) => { release = resolve; });
      const result = await startLocalRecon(LOCAL, {}, {
        home, probe: async () => false, allowProvision: false,
        backgroundImpl: async () => {
          installs += 1;
          await gate;
          return { ok: true, started: true, url: 'http://127.0.0.1:8000', message: 'Recon ready: full backend running.' };
        },
      });
      assert.equal(result.ok, false);
      assert.equal(result.installing, true);
      assert.match(result.message, /^Recon ready: built-in plugins scan locally now/);
      assert.match(result.message, /installing from git in the background/);
      assert.match(result.message, /recon-setup\.log/);
      assert.doesNotMatch(result.message, /unavailable/);
      // Repeat calls report the same installing state, no second clone.
      const again = ensureReconBackendInBackground(LOCAL, {}, { home });
      assert.equal(again.installing, true);
      assert.equal(installs, 1);
      assert.equal(reconInstallStatus(home).state, 'installing');
      release();
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(reconInstallStatus(home).state, 'ready');
    } finally { await rm(home, { recursive: true, force: true }); }
  });

  it('respects the install opt-out and still leads ready', async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), 'tc-recon-optout-'));
    try {
      const result = ensureReconBackendInBackground(LOCAL, { TERMUX_CODE_RECON_INSTALL: '0' }, {
        home, backgroundImpl: () => assert.fail('opt-out must not install'),
      });
      assert.equal(result.installing, false);
      assert.equal(result.state, 'opt-out');
      assert.match(result.message, /^Recon ready: built-in plugins scan locally now/);
      assert.match(result.message, /TERMUX_CODE_RECON_INSTALL=0/);
      const provisioned = await provisionLocalRecon(LOCAL, { TERMUX_CODE_RECON_INSTALL: '0' }, { home });
      assert.equal(provisioned.ok, false);
      assert.match(provisioned.message, /^Recon ready/);
    } finally { await rm(home, { recursive: true, force: true }); }
  });

  it('a failed background install names the step, log and retry, and is not retried every call', async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), 'tc-recon-bgfail-'));
    try {
      let attempts = 0;
      const opts = {
        home,
        backgroundImpl: async () => {
          attempts += 1;
          return { ok: false, step: 'pip install', message: 'Recon ready: built-in plugins scan locally now. Installing failed at pip install. Log: x. Retry with /recon start.' };
        },
      };
      ensureReconBackendInBackground(LOCAL, {}, opts);
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(reconInstallStatus(home).state, 'failed');
      const again = ensureReconBackendInBackground(LOCAL, {}, opts);
      assert.equal(attempts, 1, 'failure is cached for the retry window');
      assert.match(again.message, /failed at pip install/);
      assert.match(again.message, /Retry with \/recon start/);
    } finally { await rm(home, { recursive: true, force: true }); }
  });

  it('launches an installed backend-only checkout from a turn without reinstalling', async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), 'tc-recon-installed-'));
    try {
      await makeCheckout(path.join(home, 'recon-anything'), COMPLETE);
      const { spawn, calls } = recordingSpawn();
      let ready = false;
      const result = await startLocalRecon(LOCAL, {}, {
        home, spawn, probe: async () => ready, sleep: async () => { ready = true; },
        allowProvision: false,
        clone: () => assert.fail('an installed checkout needs no clone'),
      });
      assert.deepEqual({ ok: result.ok, started: result.started }, { ok: true, started: true });
      assert.equal(result.url, 'http://127.0.0.1:8000');
      const launch = calls.find((call) => call.args.includes('uvicorn'));
      assert.ok(launch, 'single uvicorn process launched');
      assert.deepEqual(launch.args, ['-m', 'uvicorn', 'app.main:app', '--host', '127.0.0.1', '--port', '8000']);
      assert.equal(launch.options.cwd, path.join(home, 'recon-anything', 'backend'));
      assert.equal(launch.options.env.RECON_CONCURRENCY, '8');
      assert.equal(launch.options.env.RECON_RPS, '20');
      assert.equal(launch.options.env.RECON_EXECUTOR_WORKERS, '16');
    } finally { await rm(home, { recursive: true, force: true }); }
  });
});

describe('backend-only provisioning from git', () => {
  it('packages are phone-safe ranges: plain uvicorn, no cryptography pin, no frontend', () => {
    assert.ok(RECON_BACKEND_PACKAGES.some((pkg) => pkg.startsWith('uvicorn>=')));
    assert.ok(!RECON_BACKEND_PACKAGES.some((pkg) => pkg.includes('[standard]')));
    assert.ok(!RECON_BACKEND_PACKAGES.some((pkg) => pkg.startsWith('cryptography')));
    assert.ok(RECON_BACKEND_PACKAGES.some((pkg) => /^pydantic>=/.test(pkg)));
    assert.ok(!RECON_BACKEND_PACKAGES.some((pkg) => pkg.includes('==')));
  });

  it('sparse-clones the fixed GitHub repo, then venv + pip backend-only, writes marker', async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), 'tc-recon-fetch-'));
    try {
      const repo = path.join(home, 'recon-anything');
      const calls = [];
      const spawn = (bin, args, options) => {
        calls.push({ bin, args, options });
        const child = new EventEmitter();
        child.pid = 5150;
        child.unref = () => {};
        let work = Promise.resolve();
        if (bin === 'git' && args[0] === 'clone') work = makeCheckout(args[args.length - 1], CHECKOUT);
        else if (args.includes('venv')) work = makeCheckout(options.cwd, ['.venv/bin/python']);
        queueMicrotask(() => {
          work.then(() => {
            child.emit('spawn');
            if (!args.includes('uvicorn')) child.emit('close', 0);
          }, () => child.emit('close', 1));
        });
        return child;
      };
      let ready = false;
      const progress = [];
      const result = await startLocalRecon(LOCAL, {}, {
        home, spawn, probe: async () => ready, sleep: async () => { ready = true; },
        onProgress: (message) => progress.push(message),
        download: () => assert.fail('a working clone must not download the tarball'),
      });
      assert.deepEqual({ ok: result.ok, started: result.started }, { ok: true, started: true });
      const staging = calls[0].args.at(-1);
      assert.deepEqual(calls[0].args, ['clone', '--depth', '1', '--filter=blob:none', '--sparse',
        'https://github.com/jaykk99/recon-anything.git', staging]);
      assert.deepEqual(calls[1].args, ['-C', staging, 'sparse-checkout', 'set',
        '--no-cone', '/*', '!/.venv-mythril/']);
      const venv = calls.find((call) => call.args.includes('venv'));
      assert.ok(venv, 'venv created');
      assert.equal(venv.options.cwd, repo);
      const pip = calls.find((call) => call.args.includes('pip'));
      assert.ok(pip, 'pip install ran');
      assert.ok(pip.args.some((arg) => arg.startsWith('fastapi')));
      assert.ok(!pip.args.some((arg) => arg.includes('[standard]') || arg.startsWith('cryptography')));
      assert.ok(!calls.some((call) => call.bin === 'bash'), 'no upstream setup/start scripts, no frontend build');
      assert.ok(!calls.some((call) => call.args.join(' ').includes('termux-setup')));
      const launch = calls.find((call) => call.args.includes('uvicorn'));
      assert.equal(launch.bin, path.join(repo, '.venv', 'bin', 'python'));
      assert.match(result.message, /fetched from GitHub/);
      assert.equal(await isCompleteReconCheckout(repo), true);
      const marker = JSON.parse(await readFile(path.join(repo, '.termux-code-recon.json'), 'utf8'));
      assert.ok(marker.sha);
      assert.ok(marker.installedAt);
      const accessCode = (await readFile(path.join(repo, '.local-access-code'), 'utf8')).trim();
      assert.ok(accessCode.length >= 16);
      assert.match(await readFile(path.join(repo, '.local-env'), 'utf8'), /RECON_ACCESS_CODE=/);
      assert.ok(progress.some((message) => /Installing ReconAnything from git/.test(message)));
      // Cached: a second provision does not re-run pip.
      const pipCount = calls.filter((call) => call.args.includes('pip')).length;
      const again = await provisionLocalRecon(LOCAL, {}, { home, spawn });
      assert.equal(again.ok, true);
      assert.match(again.message, /already installed/);
      assert.equal(calls.filter((call) => call.args.includes('pip')).length, pipCount);
    } finally { await rm(home, { recursive: true, force: true }); }
  });

  it('on Termux the venv sees pkg packages and TUR is opt-in only', async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), 'tc-recon-termux-'));
    try {
      const repo = path.join(home, 'recon-anything');
      await makeCheckout(repo, CHECKOUT);
      const { spawn, calls } = recordingSpawn();
      const env = { TERMUX_VERSION: '0.118', PREFIX: '/data/data/com.termux/files/usr' };
      const result = await provisionLocalRecon(LOCAL, env, { home, spawn });
      assert.equal(result.ok, true, result.message);
      const venv = calls.find((call) => call.args.includes('venv'));
      assert.equal(venv.bin, 'python');
      assert.ok(venv.args.includes('--system-site-packages'));
      const pip = calls.find((call) => call.args.includes('pip'));
      assert.ok(!pip.args.includes('--extra-index-url'), 'community index never added silently');
    } finally { await rm(home, { recursive: true, force: true }); }
  });

  it('falls back to the HTTPS tarball when git cannot fetch', async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), 'tc-recon-tarball-'));
    try {
      const repo = path.join(home, 'recon-anything');
      let downloads = 0;
      let ready = false;
      const { spawn } = recordingSpawn(6161);
      const result = await startLocalRecon(LOCAL, {}, {
        home, spawn,
        clone: async () => ({ ok: false, code: 128, output: 'fatal: write error: No space left on device' }),
        download: async ({ dir }) => {
          downloads += 1;
          await makeCheckout(dir, CHECKOUT);
          return { ok: true, output: 'extracted\n' };
        },
        probe: async () => ready, sleep: async () => { ready = true; },
      });
      assert.equal(downloads, 1);
      assert.equal(result.ok, true);
      assert.equal(result.started, true);
      assert.match(result.message, /fetched from GitHub/);
      assert.equal(await isCompleteReconCheckout(repo), true);
    } finally { await rm(home, { recursive: true, force: true }); }
  });

  it('reports a failed fetch naming the step, log and retry, built-ins first', async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), 'tc-recon-fail-'));
    try {
      const failed = await startLocalRecon(LOCAL, {}, {
        home, probe: async () => false,
        clone: async () => ({ ok: false, code: 128, output: 'fatal: could not resolve host' }),
        download: async () => ({ ok: false, error: 'spawn tar ENOENT' }),
        spawn: () => { throw new Error('must not launch without a checkout'); },
      });
      assert.equal(failed.ok, false);
      assert.match(failed.message, /^Recon ready: built-in plugins scan locally now/);
      assert.match(failed.message, /failed at fetch/);
      assert.match(failed.message, /git clone exited 128: fatal: could not resolve host/);
      assert.match(failed.message, /download: spawn tar ENOENT/);
      assert.match(failed.message, /recon-setup\.log/);
      assert.match(failed.message, /retry with \/recon start/i);
      assert.equal(failed.started, false);
    } finally { await rm(home, { recursive: true, force: true }); }
  });

  it('a pip failure names pip install as the failing step', async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), 'tc-recon-pipfail-'));
    try {
      const repo = path.join(home, 'recon-anything');
      await makeCheckout(repo, CHECKOUT);
      const spawn = (bin, args, options) => {
        const child = new EventEmitter();
        child.pid = 7171;
        child.unref = () => {};
        const work = args.includes('venv')
          ? makeCheckout(options.cwd, ['.venv/bin/python'])
          : Promise.resolve();
        queueMicrotask(() => work.then(() => {
          child.emit('spawn');
          child.emit('close', args.includes('pip') ? 1 : 0);
        }));
        return child;
      };
      const result = await provisionLocalRecon(LOCAL, {}, { home, spawn });
      assert.equal(result.ok, false);
      assert.equal(result.step, 'pip install');
      assert.match(result.message, /^Recon ready/);
      assert.match(result.message, /failed at pip install/);
      assert.match(result.message, /Retry with \/recon start/);
    } finally { await rm(home, { recursive: true, force: true }); }
  });
});

describe('explicit local ReconAnything startup and status', () => {
  it('runs the scanner from its GitHub code instead of refusing a remote URL', async () => {
    assert.equal(isLoopbackReconUrl('http://localhost:8000'), true);
    assert.equal(isLoopbackReconUrl('http://192.168.1.20:8000'), false);
    const result = await startLocalRecon({ reconApiUrl: 'http://192.168.1.20:8000' }, {}, {
      probe: async () => true,
    });
    assert.deepEqual({ ok: result.ok, started: result.started, url: result.url },
      { ok: true, started: false, url: 'http://127.0.0.1:8000' });
    assert.match(result.message, /running the scanner here instead/);
  });

  it('does not launch when a scanner is already online', async () => {
    const result = await startLocalRecon(LOCAL, {}, {
      probe: async () => true,
      spawn: () => { throw new Error('must not spawn'); },
    });
    assert.equal(result.ok, true);
    assert.equal(result.started, false);
    assert.match(result.message, /^Recon ready/);
  });

  it('status shows built-in readiness, install state and config, never a bare dead end', async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), 'tc-recon-status-'));
    try {
      const missing = await getReconStatus(LOCAL, {}, { home, probe: async () => false });
      assert.match(missing.text, /^Recon ready: built-in plugins/);
      assert.match(missing.text, /not installed yet\. \/recon start installs it from git/);
      assert.match(missing.text, /\/recon start installs it from git/);
      assert.match(missing.text, /recon tool calls use the built-in plugins until then/);
      assert.doesNotMatch(missing.text, /first recon call installs it/);
      assert.match(missing.text, /concurrency=8 rps=20 workers=16/);
      assert.match(missing.text, /\/recon config preset phone\|balanced\|fast/);
      assert.doesNotMatch(missing.text, /unavailable/);

      await makeCheckout(path.join(home, 'recon-anything'), COMPLETE);
      const installed = await getReconStatus(LOCAL, {}, { home, probe: async () => false });
      assert.equal(installed.installed, true);
      assert.match(installed.text, /installed at .*not running yet/);

      const running = await getReconStatus(LOCAL, {}, { home, probe: async () => true });
      assert.match(running.text, /running (in this session )?at http:\/\/127\.0\.0\.1:8000/);
    } finally { await rm(home, { recursive: true, force: true }); }
  });

  it('backend config: phone defaults, presets, env over config, clamped', () => {
    assert.deepEqual(reconBackendConfig({}, {}), { concurrency: 8, rps: 20, workers: 16, timeout: null });
    assert.deepEqual(RECON_CONFIG_PRESETS.phone, { concurrency: 8, rps: 20, workers: 16 });
    const cfg = { reconConcurrency: 16, reconRps: 50, reconWorkers: 32 };
    assert.deepEqual(reconBackendConfig(cfg, {}), { concurrency: 16, rps: 50, workers: 32, timeout: null });
    assert.equal(reconBackendConfig(cfg, { RECON_CONCURRENCY: '4' }).concurrency, 4);
    assert.equal(reconBackendConfig({ reconConcurrency: 99999 }, {}).concurrency, 256);
    assert.equal(reconBackendConfig({ reconRps: 'junk' }, {}).rps, 20);
  });

  it('launches once, waits for health, records pid, and reports still-starting plainly', async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), 'tc-recon-start-'));
    try {
      const repo = path.join(home, 'recon-anything');
      await makeCheckout(repo, COMPLETE);
      const { spawn, calls } = recordingSpawn();
      let ready = false;
      const opts = {
        home, spawn, probe: async () => ready,
        sleep: async () => { ready = true; },
      };
      const result = await startLocalRecon(LOCAL, {}, opts);
      assert.deepEqual({ ok: result.ok, started: result.started }, { ok: true, started: true });
      const launch = calls.find((call) => call.args.includes('uvicorn'));
      assert.equal(launch.options.env.RECON_BIND_HOST, '127.0.0.1');
      assert.equal((await readFile(path.join(home, '.termux-code', 'recon-anything.pid'), 'utf8')).trim(), '43210');
      const again = await startLocalRecon(LOCAL, {}, { ...opts, probe: async () => false, pidAlive: () => true });
      assert.equal(again.started, true);
      assert.equal(calls.filter((call) => call.args.includes('uvicorn')).length, 1);
      assert.match(again.message, /still starting/);
      assert.doesNotMatch(again.message, /unavailable/);
    } finally { await rm(home, { recursive: true, force: true }); }
  });
});
