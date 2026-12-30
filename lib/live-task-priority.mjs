/**
 * Shared live-task priority lock.
 *
 * A user task (one-shot run or interactive turn) holds this lock while it is
 * active. Background fillers (Horde GLM filler) read it and yield: they do
 * not submit new jobs, and they cancel/abandon in-flight jobs so a live task
 * never waits behind filler traffic on the same IP and Horde queue.
 *
 * The lock is outside HOME on purpose: live proofs run with an isolated HOME
 * while the filler runs with the real HOME, and both must see the same lock.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function liveTaskLockPath(env = process.env) {
  const override = String(env?.TERMUX_CODE_LIVE_TASK_LOCK || '').trim();
  return override || path.join(os.tmpdir(), 'termux-code-live-task.lock');
}

function defaultIsAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function readLock(lockPath) {
  try {
    return JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  } catch {
    return null;
  }
}

/** Current live task lock, or null when absent/stale. */
export function liveTaskActive({ env = process.env, lockPath = liveTaskLockPath(env), isAlive = defaultIsAlive } = {}) {
  const lock = readLock(lockPath);
  if (!lock) return null;
  if (lock.pid === process.pid) return lock;
  if (!isAlive(Number(lock.pid))) {
    try {
      if (readLock(lockPath)?.pid === lock.pid) fs.unlinkSync(lockPath);
    } catch { /* stale cleanup is best effort */ }
    return null;
  }
  return lock;
}

/**
 * Take the live task lock. The task path never waits: it replaces any stale
 * lock and records its own pid. Release only removes a lock owned by this pid.
 */
export function acquireLiveTaskLock({
  env = process.env,
  lockPath = liveTaskLockPath(env),
  pid = process.pid,
  reason = '',
  startedAt = new Date().toISOString(),
} = {}) {
  const lock = { pid, owner: 'termux-code-task', startedAt, reason: String(reason || '') };
  try {
    fs.mkdirSync(path.dirname(lockPath), { recursive: true });
    fs.writeFileSync(lockPath, JSON.stringify(lock, null, 2) + '\n', 'utf8');
  } catch { /* priority is advisory; never block the task */ }
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    try {
      if (readLock(lockPath)?.pid === pid) fs.unlinkSync(lockPath);
    } catch { /* best effort */ }
  };
  return { ...lock, lockPath, release };
}
