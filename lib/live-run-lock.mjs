/**
 * Single-instance lock for the live HookWatch benchmark runner.
 * One run, one build: a restart must not launch a second live process while
 * the first owner is still alive. The file records pid, start time and the
 * reason the lock was taken or released, so a stale lock (killed process)
 * logs why it is reclaimed.
 */
import fs from 'node:fs';
import path from 'node:path';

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

export function liveRunLockPath(root = '') {
  return path.join(root || '', '.termux-code', 'hookwatch-live.lock');
}

/**
 * Acquire the live-run lock. Returns { ok, reason, existing, lock, release }.
 * An alive holder blocks the new run (ok:false). A dead holder is reclaimed
 * and the reason for the restart is logged. `release(exitReason)` records the
 * exit reason before removing the lock.
 */
export function acquireLiveRunLock({
  lockPath,
  pid = process.pid,
  owner = 'run-hookwatch-live',
  reason = '',
  startedAt = new Date().toISOString(),
  isAlive = defaultIsAlive,
  log = (line) => console.log(line),
} = {}) {
  if (!lockPath) throw new Error('acquireLiveRunLock: lockPath is required');
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const existing = readLock(lockPath);
  if (existing && existing.pid !== pid && isAlive(Number(existing.pid))) {
    const why = existing.reason || existing.exitReason || 'live run in progress';
    log(`[hookwatch-live] second live run blocked: pid ${existing.pid} from ${existing.startedAt || 'unknown'} is still alive (${why}); restart reason=${reason || 'not given'}`);
    return { ok: false, reason: 'live-run-active', existing, lock: existing, release: () => {} };
  }
  if (existing) {
    const why = existing.exitReason || existing.reason || 'owner process gone';
    log(`[hookwatch-live] restart detected: reclaiming stale lock from pid ${existing.pid || 'unknown'} started ${existing.startedAt || 'unknown'} (${why}); new pid ${pid} reason=${reason || 'not given'}`);
  }
  const lock = { pid, owner, startedAt, reason: reason || '', lockPath };
  try {
    fs.writeFileSync(lockPath, JSON.stringify(lock, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' });
  } catch (err) {
    if (err?.code === 'EEXIST') {
      const raced = readLock(lockPath);
      if (raced && raced.pid !== pid && isAlive(Number(raced.pid))) {
        log(`[hookwatch-live] second live run blocked: pid ${raced.pid} acquired the lock first (${raced.reason || 'live run in progress'}); restart reason=${reason || 'not given'}`);
        return { ok: false, reason: 'live-run-active', existing: raced, lock: raced, release: () => {} };
      }
      fs.writeFileSync(lockPath, JSON.stringify(lock, null, 2) + '\n', 'utf8');
    } else {
      throw err;
    }
  }
  log(`[hookwatch-live] run lock acquired pid=${pid} lock=${lockPath}`);
  let released = false;
  const release = (exitReason = 'completed') => {
    if (released) return;
    released = true;
    const done = { ...lock, exitReason: String(exitReason || 'completed'), releasedAt: new Date().toISOString() };
    try {
      if (readLock(lockPath)?.pid === pid) {
        fs.writeFileSync(lockPath, JSON.stringify(done, null, 2) + '\n', 'utf8');
        fs.unlinkSync(lockPath);
      }
    } catch { /* lock cleanup never hides the stop reason */ }
    log(`[hookwatch-live] run lock released reason=${done.exitReason}`);
  };
  return { ok: true, reason: 'acquired', existing: existing || null, lock, release };
}
