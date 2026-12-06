import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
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
