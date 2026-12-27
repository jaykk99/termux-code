import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { acquireLiveRunLock } from '../lib/live-run-lock.mjs';

test('runner lock blocks a second live run while the first pid is alive and logs the reason', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-live-lock-'));
  try {
    const lockPath = path.join(dir, 'hookwatch-live.lock');
    const lines = [];
    const log = (line) => lines.push(line);
    const first = acquireLiveRunLock({ lockPath, pid: 4242, reason: 'initial run', isAlive: (pid) => pid === 4242, log });
    assert.equal(first.ok, true);
    const second = acquireLiveRunLock({ lockPath, pid: 5151, reason: 'runner restart', isAlive: (pid) => pid === 4242, log });
    assert.equal(second.ok, false);
    assert.equal(second.reason, 'live-run-active');
    assert.equal(second.existing.pid, 4242);
    assert.ok(lines.some((l) => /second live run blocked: pid 4242/.test(l) && /initial run/.test(l) && /restart reason=runner restart/.test(l)));
    first.release('completed');
    await assert.rejects(fs.stat(lockPath), /ENOENT/);
    assert.ok(lines.some((l) => /lock released reason=completed/.test(l)));
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('runner lock reclaims a stale lock from a dead pid and logs restart plus exit reason', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-live-lock-'));
  try {
    const lockPath = path.join(dir, 'hookwatch-live.lock');
    const lines = [];
    const log = (line) => lines.push(line);
    const dead = acquireLiveRunLock({ lockPath, pid: 7777, reason: 'first run', isAlive: () => false, log });
    assert.equal(dead.ok, true);
    // Simulate a hard kill: lock stays on disk with an exit reason from a signal.
    await fs.writeFile(lockPath, JSON.stringify({ pid: 7777, startedAt: '2026-12-27T00:00:00.000Z', exitReason: 'signal SIGTERM' }));
    const next = acquireLiveRunLock({ lockPath, pid: 8888, reason: 'restart after runner reboot', isAlive: () => false, log });
    assert.equal(next.ok, true);
    assert.ok(lines.some((l) => /restart detected: reclaiming stale lock from pid 7777/.test(l) && /signal SIGTERM/.test(l) && /reason=restart after runner reboot/.test(l)));
    next.release('signal SIGTERM');
    assert.ok(lines.some((l) => /run lock released reason=signal SIGTERM/.test(l)));
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
