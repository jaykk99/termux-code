import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { autoStartLocalRecon, ensureLocalRecon, isLoopbackReconUrl, provisionLocalRecon, startLocalRecon } from '../lib/recon-service.mjs';

const LOCAL = { reconApiUrl: 'http://127.0.0.1:8000' };
const COMPLETE = ['local-run/termux-start.sh', '.local-env', '.venv/bin/python', 'frontend/.next/standalone/server.js'];

async function makeCheckout(repo, files = COMPLETE) {
  for (const file of files) {
    await mkdir(path.dirname(path.join(repo, file)), { recursive: true });
    await writeFile(path.join(repo, file), 'test');
  }
}

/** A spawn stand-in that records the command and reports a clean exit. */
function recordingSpawn(pid = 43210) {
  const calls = [];
  const spawn = (bin, args, options) => {
    calls.push({ bin, args, options });
    const child = new EventEmitter();
    child.pid = pid;
    child.unref = () => {};
    queueMicrotask(() => child.emit('spawn'));
    return child;
  };
  return { spawn, calls };
}

describe('explicit local ReconAnything startup', () => {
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

  it('never starts local code during boot when a remote backend is configured', async () => {
    const result = await startLocalRecon({ reconApiUrl: 'http://192.168.1.20:8000' }, {}, {
      provision: false,
      probe: async () => { throw new Error('remote probe must not run'); },
    });
    assert.equal(result.started, false);
    assert.match(result.message, /remote\/LAN/);
  });

  it('does not launch when a scanner is already online', async () => {
    const result = await startLocalRecon(LOCAL, {}, {
      probe: async () => true,
      spawn: () => { throw new Error('must not spawn'); },
    });
    assert.equal(result.ok, true);
    assert.equal(result.started, false);
  });

  it('clones the fixed GitHub repo and runs its setup when nothing is installed', async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), 'tc-recon-fetch-'));
    try {
      const repo = path.join(home, 'recon-anything');
      const calls = [];
      const spawn = (bin, args, options) => {
        calls.push({ bin, args, options });
        const child = new EventEmitter();
        child.pid = 5150;
        child.unref = () => {};
        // The clone leaves just the script behind; setup completes the rest.
        const work = bin === 'git'
          ? makeCheckout(repo, ['local-run/termux-start.sh'])
          : makeCheckout(repo);
        queueMicrotask(() => {
          work.then(() => { child.emit('spawn'); child.emit('close', 0); },
            () => child.emit('close', 1));
        });
        return child;
      };
      let ready = false;
      const result = await startLocalRecon(LOCAL, {}, {
        home, spawn, probe: async () => ready, sleep: async () => { ready = true; },
      });
      assert.deepEqual({ ok: result.ok, started: result.started }, { ok: true, started: true });
      assert.deepEqual(calls[0].args, ['clone', '--depth', '1',
        'https://github.com/jaykk99/recon-anything.git', repo]);
      assert.equal(calls[0].options.cwd, home);
      assert.deepEqual(calls[1].args, ['local-run/termux-setup.sh']);
      assert.equal(calls[1].options.cwd, repo);
      assert.deepEqual(calls[2].args, [path.join(repo, 'local-run', 'termux-start.sh')]);
      assert.equal(calls[2].options.env.RECON_BIND_HOST, '127.0.0.1');
      assert.match(result.message, /fetched from GitHub/);
      assert.equal(result.url, 'http://127.0.0.1:8000');
    } finally { await rm(home, { recursive: true, force: true }); }
  });

  it('runs setup for a partial checkout instead of giving up', async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), 'tc-recon-setup-'));
    try {
      const repo = path.join(home, 'recon-anything');
      await makeCheckout(repo, ['local-run/termux-start.sh']);
      const { spawn } = recordingSpawn();
      let setups = 0;
      let ready = false;
      const result = await startLocalRecon(LOCAL, {}, {
        home, spawn, probe: async () => ready, sleep: async () => { ready = true; },
        setup: async ({ dir }) => {
          setups++;
          assert.equal(dir, repo);
          await makeCheckout(dir);
          return { ok: true, code: 0, output: 'setup ran\n' };
        },
      });
      assert.equal(setups, 1);
      assert.equal(result.ok, true);
      assert.equal(result.started, true);
      assert.doesNotMatch(result.message, /fetched from GitHub/);
      assert.match(await readFile(path.join(home, '.termux-code', 'recon-setup.log'), 'utf8'), /setup ran/);
    } finally { await rm(home, { recursive: true, force: true }); }
  });

  it('reports a failed fetch and respects the install opt-out', async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), 'tc-recon-fail-'));
    try {
      const failed = await startLocalRecon(LOCAL, {}, {
        home, probe: async () => false,
        clone: async () => ({ ok: false, code: 128, output: 'fatal: could not resolve host' }),
        spawn: () => { throw new Error('must not launch without a checkout'); },
      });
      assert.equal(failed.ok, false);
      assert.match(failed.message, /Could not fetch ReconAnything from GitHub/);
      assert.equal(failed.started, false);

      const optedOut = await provisionLocalRecon(LOCAL, { TERMUX_CODE_RECON_INSTALL: '0' }, { home });
      assert.equal(optedOut.ok, false);
      assert.match(optedOut.message, /TERMUX_CODE_RECON_INSTALL=0/);
    } finally { await rm(home, { recursive: true, force: true }); }
  });

  it('launches a completed same-device checkout once, waits for health, records pid', async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), 'tc-recon-start-'));
    try {
      const repo = path.join(home, 'recon-anything');
      await makeCheckout(repo);
      const { spawn, calls } = recordingSpawn();
      let started = false;
      let ready = false;
      const opts = {
        home, probe: async () => ready,
        spawn: (bin, args, options) => { started = true; return spawn(bin, args, options); },
        sleep: async () => { ready = true; },
      };
      const result = await startLocalRecon(LOCAL, {}, opts);
      assert.deepEqual({ ok: result.ok, started: result.started }, { ok: true, started: true });
      assert.equal(started, true);
      assert.equal(calls[0].bin, 'bash');
      assert.equal(calls[0].options.cwd, repo);
      assert.equal(calls[0].options.env.RECON_BIND_HOST, '127.0.0.1');
      assert.equal((await readFile(path.join(home, '.termux-code', 'recon-anything.pid'), 'utf8')).trim(), '43210');
      const again = await startLocalRecon(LOCAL, {}, { ...opts, probe: async () => false, pidAlive: () => true });
      assert.equal(again.started, true);
      assert.equal(calls.length, 1);
      assert.match(again.message, /still starting/);
    } finally { await rm(home, { recursive: true, force: true }); }
  });
});


describe('interactive auto-start', () => {
  it('skips disabled, opted-out, remote and absent installations', async () => {
    const noProbe = async () => assert.fail('must not probe');
    const noSpawn = () => assert.fail('must not spawn');
    for (const [cfg, env, exists] of [
      [{ reconDisabled: true }, {}, async () => true],
      [LOCAL, { TERMUX_CODE_RECON_AUTOSTART: '0' }, async () => true],
      [{ reconApiUrl: 'https://example.com' }, {}, async () => true],
      [LOCAL, {}, async () => false],
    ]) {
      assert.equal(await autoStartLocalRecon(cfg, env, { exists, probe: noProbe, spawn: noSpawn }), null);
    }
  });
  it('reuses an already running local installation', async () => {
    const result = await autoStartLocalRecon(LOCAL, {}, {
      exists: async () => true,
      probe: async () => true,
      spawn: () => assert.fail('must not spawn a duplicate'),
    });
    assert.equal(result.ok, true);
    assert.equal(result.started, false);
  });
  it('never installs anything during boot', async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), 'tc-recon-boot-'));
    try {
      await makeCheckout(path.join(home, 'recon-anything'), ['local-run/termux-start.sh']);
      const result = await autoStartLocalRecon(LOCAL, {}, {
        home, probe: async () => false,
        clone: () => assert.fail('boot must not clone'),
        setup: () => assert.fail('boot must not install'),
        spawn: () => assert.fail('boot must not launch an unfinished checkout'),
      });
      assert.equal(result.started, false);
      assert.match(result.message, /setup is incomplete/);
    } finally { await rm(home, { recursive: true, force: true }); }
  });
  it('starts an installed backend using its own cwd without changing CLI cwd', async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), 'tc-recon-auto-'));
    try {
      const repo = path.join(home, 'recon-anything');
      let ready = false;
      let launches = 0;
      const cwd = process.cwd();
      const result = await autoStartLocalRecon(LOCAL, {}, {
        home, exists: async () => true, probe: async () => ready,
        spawn: (bin, args, opts) => {
          launches++;
          assert.equal(opts.cwd, repo);
          assert.equal(opts.env.RECON_BIND_HOST, '127.0.0.1');
          const child = new EventEmitter();
          child.pid = 43211;
          child.unref = () => {};
          queueMicrotask(() => child.emit('spawn'));
          return child;
        },
        sleep: async () => { ready = true; },
      });
      assert.equal(result.ok, true);
      assert.equal(launches, 1);
      assert.equal(process.cwd(), cwd);
    } finally { await rm(home, { recursive: true, force: true }); }
  });
});

describe('adaptive startup without a command', () => {
  it('does the work once and reuses the outcome', async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), 'tc-recon-ensure-'));
    try {
      let installs = 0;
      const clone = async () => { installs += 1; return { ok: false, code: 128, output: 'fatal: offline' }; };
      const opts = {
        home, probe: async () => false, clone,
        spawn: () => { throw new Error('must not launch without a checkout'); },
      };
      const state = {};
      const first = await ensureLocalRecon(LOCAL, {}, { ...opts, state });
      assert.equal(first.ok, false);
      assert.match(first.message, /Could not fetch ReconAnything from GitHub/);
      assert.equal(installs, 1);
      // A failure is remembered: the next security turn does not re-clone.
      const second = await ensureLocalRecon(LOCAL, {}, { ...opts, state });
      assert.deepEqual(second, first);
      assert.equal(installs, 1);
    } finally { await rm(home, { recursive: true, force: true }); }
  });

  it('runs one attempt at a time when turns overlap', async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), 'tc-recon-single-'));
    try {
      let installs = 0;
      let release;
      const gate = new Promise((resolve) => { release = resolve; });
      const clone = async () => { installs += 1; await gate; return { ok: false, code: 128, output: '' }; };
      const opts = { home, probe: async () => false, clone, spawn: () => { throw new Error('no launch'); } };
      const state = {};
      const a = ensureLocalRecon(LOCAL, {}, { ...opts, state });
      const b = ensureLocalRecon(LOCAL, {}, { ...opts, state });
      release();
      assert.deepEqual(await a, await b);
      assert.equal(installs, 1);
    } finally { await rm(home, { recursive: true, force: true }); }
  });

  it('starts an installed scanner and reports it as ready', async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), 'tc-recon-ready-'));
    try {
      await makeCheckout(path.join(home, 'recon-anything'));
      const { spawn } = recordingSpawn();
      let ready = false;
      const state = {};
      const ensured = await ensureLocalRecon(LOCAL, {}, {
        home, state, spawn,
        probe: async () => ready,
        sleep: async () => { ready = true; },
      });
      assert.equal(ensured.ok, true);
      assert.equal(ensured.started, true);
      assert.equal(ensured.url, 'http://127.0.0.1:8000');
      // The next turn inside the memo window does not launch a second copy.
      const again = await ensureLocalRecon(LOCAL, {}, { home, state, spawn: () => assert.fail('duplicate launch'), probe: async () => true });
      assert.equal(again, ensured);
    } finally { await rm(home, { recursive: true, force: true }); }
  });
});
