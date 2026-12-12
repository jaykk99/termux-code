import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {
  backgroundLogs,
  listBackground,
  startBackground,
  stopBackground,
} from '../lib/background.mjs';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

describe('background processes', () => {
  let root;
  const started = [];

  before(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-bg-'));
  });

  after(async () => {
    for (const id of started) await stopBackground(root, id).catch(() => {});
    await fs.rm(root, { recursive: true, force: true });
  });

  it('starts a detached job, lists it, reads its log and stops it', async () => {
    const job = await startBackground(root, 'echo bg-started; sleep 30', { label: 'sleeper' });
    started.push(job.id);
    assert.match(job.id, /^p-[a-f0-9]{8}$/);
    assert.ok(job.pid > 1);
    assert.equal(job.log, `.termux-code/proc/${job.id}.log`);

    await wait(250);
    const listed = (await listBackground(root)).find((j) => j.id === job.id);
    assert.ok(listed, 'job is in list');
    assert.equal(listed.running, true);
    assert.equal(listed.label, 'sleeper');

    const log = await backgroundLogs(root, job.id);
    assert.match(log, /bg-started/);

    const stopped = await stopBackground(root, job.id);
    assert.deepEqual({ stopped: stopped.stopped, wasRunning: stopped.wasRunning }, { stopped: true, wasRunning: true });
    await wait(150);
    const after = (await listBackground(root)).find((j) => j.id === job.id);
    assert.equal(after.running, false);
  });

  it('stopping a server job kills the forked server, not just the shell', async () => {
    // Live 2026-12-12: stop killed the `sh -c` wrapper and reported
    // success while the node server kept holding its port.
    await fs.writeFile(path.join(root, 'server.js'),
      "const s = require('node:http').createServer((q, r) => r.end('hi'));\n" +
      "s.listen(0, '127.0.0.1', () => console.log('listening on ' + s.address().port));\n");
    const job = await startBackground(root, 'node server.js');
    started.push(job.id);
    let port = null;
    for (let i = 0; i < 50 && !port; i += 1) {
      await wait(100);
      port = /listening on (\d+)/.exec(await backgroundLogs(root, job.id))?.[1] || null;
    }
    assert.ok(port, 'server printed its port');
    const connect = () => new Promise((resolve) => {
      const sock = net.connect(Number(port), '127.0.0.1');
      sock.once('connect', () => { sock.destroy(); resolve(true); });
      sock.once('error', () => resolve(false));
    });
    assert.equal(await connect(), true, 'server answers before stop');
    const stopped = await stopBackground(root, job.id);
    assert.deepEqual({ stopped: stopped.stopped, wasRunning: stopped.wasRunning }, { stopped: true, wasRunning: true });
    await wait(200);
    assert.equal(await connect(), false, 'port is free after stop');
    const listed = (await listBackground(root)).find((j) => j.id === job.id);
    assert.equal(listed.running, false);
  });

  it('reports a completed command as exited', async () => {
    const job = await startBackground(root, "printf 'bg-done\\n'");
    started.push(job.id);
    await wait(400);
    const listed = (await listBackground(root)).find((j) => j.id === job.id);
    assert.equal(listed.running, false);
    assert.match(await backgroundLogs(root, job.id), /bg-done/);
  });

  it('rejects unknown ids and empty commands', async () => {
    await assert.rejects(() => stopBackground(root, 'p-deadbeef'), /Unknown background job/);
    await assert.rejects(() => backgroundLogs(root, 'p-deadbeef'), /Unknown background job/);
    await assert.rejects(() => startBackground(root, '   '), /command is required/i);
    await assert.rejects(() => backgroundLogs(root, '../../etc/passwd'), /Unknown background job/);
  });
});
