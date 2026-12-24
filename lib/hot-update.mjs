/**
 * Hot update (owner, 2026-12-18): running the installer in a second
 * session must switch the already-running session to the new build
 * right there, even mid-task, without turning it off.
 *
 * The installer atomically swaps ~/.termux-code/app and stamps
 * .build-info.json with the new commit. The running process polls
 * that stamp; a different commit means a new build is on disk. It
 * then checkpoints the current task at the next step boundary and
 * re-execs itself from the app dir (now the new code), resuming the
 * same task with "continue" so the checkpoint carries it. Idle at
 * the prompt, it re-execs immediately. One narration line:
 * "Updated to <build>, resuming".
 *
 * Pure seam: stamp comparison, re-exec argv shaping, narration.
 * The turn loop / main in bin/termux-code.mjs own polling, the
 * checkpoint, and the actual spawn.
 */
import { existsSync, readFileSync, renameSync, rmSync, mkdirSync, writeFileSync, openSync, fsyncSync, closeSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { parseBuildStamp } from './build-info.mjs';

export const HOT_UPDATED_ENV = 'TERMUX_CODE_HOT_UPDATED';
export const HOT_RESUME_ENV = 'TERMUX_CODE_HOT_RESUME';
export const HOT_COUNT_ENV = 'TERMUX_CODE_HOT_COUNT';
export const HOT_POLL_MS = 3_000;
/** Re-exec loop cap: a stamp that keeps differing (installer
 *  flipping builds, stamp/code mismatch) must not restart the
 *  session every poll forever. After this many hot switches in one
 *  process lineage, stay on the current build and say so once. */
export const HOT_MAX_SWITCHES = 3;

export function hotUpdateAllowed(env = process.env) {
  const count = Number(env?.[HOT_COUNT_ENV]) || 0;
  return count < HOT_MAX_SWITCHES;
}

export function hotSwitchEnv(env, commit) {
  const count = (Number(env?.[HOT_COUNT_ENV]) || 0) + 1;
  return { ...env, [HOT_UPDATED_ENV]: commit, [HOT_COUNT_ENV]: String(count) };
}

/** New build commit from stamp text, or null when same/unusable. */
export function hotUpdateTarget(runningCommit, stampText) {
  const stamp = parseBuildStamp(stampText);
  if (!stamp?.commit || !runningCommit) return null;
  const running = String(runningCommit).toLowerCase();
  if (stamp.commit.startsWith(running) || running.startsWith(stamp.commit)) return null;
  return stamp.commit;
}

/**
 * Smoke-fail gate: a build that failed its start smoke must not be
 * retried every poll (3s loop spawning --version forever). Same
 * commit stays parked; a different newer commit may try again.
 */
export function shouldAttemptHotSwitch({ target = null, failedCommit = null, env = process.env } = {}) {
  if (!target) return false;
  if (failedCommit && String(target).toLowerCase() === String(failedCommit).toLowerCase()) return false;
  return hotUpdateAllowed(env);
}


export function sameCommit(a, b) {
  if (!a || !b) return false;
  const x = String(a).toLowerCase(); const y = String(b).toLowerCase();
  return x === y || (Math.min(x.length, y.length) >= 7 && (x.startsWith(y) || y.startsWith(x)));
}
function fsyncDir(dir, f) {
  try { const fd = (f.openSync || openSync)(dir, 'r'); try { (f.fsyncSync || fsyncSync)(fd); } finally { (f.closeSync || closeSync)(fd); } } catch { /* best effort */ }
}
export function failedMarkerPath(base) { return path.join(base, '.hot-failed.json'); }
export function readFailedMarker(base, fs = null) {
  const f = fs ?? { readFileSync };
  try { const m = JSON.parse(f.readFileSync(failedMarkerPath(base), 'utf8')); return m?.commit ? m : null; } catch { return null; }
}
export function writeFailedMarker(base, commit, reason = 'smoke-fail', fs = null) {
  const f = fs ?? { writeFileSync, renameSync, openSync, fsyncSync, closeSync };
  try {
    const tmp = `${failedMarkerPath(base)}.tmp-${process.pid}`;
    const body = JSON.stringify({ commit: String(commit), reason, at: new Date().toISOString() }) + '\n';
    const fd = (f.openSync || openSync)(tmp, 'w', 0o600);
    try { (f.writeFileSync || writeFileSync)(fd, body); (f.fsyncSync || fsyncSync)(fd); } finally { (f.closeSync || closeSync)(fd); }
    (f.renameSync || renameSync)(tmp, failedMarkerPath(base));
    fsyncDir(base, f);
    return true;
  } catch { return false; }
}
export function clearFailedMarker(base, fs = null) {
  const f = fs ?? { rmSync };
  try { (f.rmSync || rmSync)(failedMarkerPath(base), { force: true }); fsyncDir(base, f); } catch { /* best effort */ }
}
/** Shared installer/rollback lock: atomic mkdir, owner pid+nonce.
 *  Dead-pid lock is renamed aside (only one contender wins the
 *  rename), live-pid lock is never broken. Release only by nonce. */
export function acquireUpdateLock(base, { pid = process.pid, nonce = randomUUID(), isAlive = null, fs = null } = {}) {
  const f = fs ?? { existsSync, readFileSync, renameSync, rmSync, mkdirSync, writeFileSync };
  const lock = path.join(base, '.update-lock');
  const alive = isAlive || ((p) => { try { process.kill(p, 0); return true; } catch (e) { return e?.code === 'EPERM'; } });
  const tryTake = () => {
    try { (f.mkdirSync || mkdirSync)(lock); } catch { return false; }
    try { (f.writeFileSync || writeFileSync)(path.join(lock, 'owner.json'), JSON.stringify({ pid, nonce }) + '\n', { mode: 0o600 }); } catch { /* pid file best effort */ }
    try { (f.writeFileSync || writeFileSync)(path.join(lock, 'pid'), String(pid) + '\n'); } catch { /* compat */ }
    return true;
  };
  if (tryTake()) return { lock, nonce, release: () => releaseUpdateLock(base, nonce, fs) };
  let owner = null;
  try { owner = JSON.parse((f.readFileSync || readFileSync)(path.join(lock, 'owner.json'), 'utf8')); } catch { /* old lock */ }
  if (!owner?.pid) {
    try { owner = { pid: Number((f.readFileSync || readFileSync)(path.join(lock, 'pid'), 'utf8').trim()) || null }; } catch { owner = null; }
  }
  if (owner?.pid && alive(owner.pid)) return null;
  // Dead or ownerless: rename aside atomically; loser of rename retries take once.
  const aside = `${lock}.dead-${pid}-${nonce.slice(0, 8)}`;
  try { (f.renameSync || renameSync)(lock, aside); } catch { return tryTake() ? { lock, nonce, release: () => releaseUpdateLock(base, nonce, fs) } : null; }
  try { (f.rmSync || rmSync)(aside, { recursive: true, force: true }); } catch { /* junk */ }
  return tryTake() ? { lock, nonce, release: () => releaseUpdateLock(base, nonce, fs) } : null;
}
export function releaseUpdateLock(base, nonce, fs = null) {
  const f = fs ?? { readFileSync, rmSync };
  const lock = path.join(base, '.update-lock');
  try {
    const owner = JSON.parse((f.readFileSync || readFileSync)(path.join(lock, 'owner.json'), 'utf8'));
    if (owner?.nonce !== nonce) return false;
  } catch { return false; }
  try { (f.rmSync || rmSync)(lock, { recursive: true, force: true }); return true; } catch { return false; }
}
/** Strict manifest verify (v2 header count+digest, or legacy lines).
 *  Returns broken rel path or '' when clean. */
export function verifyInstallManifest(dir, fs = null) {
  const f = fs ?? { existsSync, readFileSync };
  let text;
  try { text = (f.readFileSync || readFileSync)(path.join(dir, '.install-manifest'), 'utf8'); } catch { return '.install-manifest'; }
  const lines = text.split('\n').filter((l) => l.length);
  if (!lines.length) return '.install-manifest';
  let body = lines;
  if (lines[0].startsWith('#')) {
    const m = lines[0].match(/^# termux-code-manifest v2 count=(\d+) sha256=([0-9a-f]{64})$/);
    if (!m) return '.install-manifest';
    body = lines.slice(1);
    if (body.length !== Number(m[1])) return '.install-manifest';
    const digest = createHash('sha256').update(body.join('\n') + '\n').digest('hex');
    if (digest !== m[2]) return '.install-manifest';
  }
  const seen = new Set();
  for (const line of body) {
    const hashed = line.match(/^(\d+) ([0-9a-f]{64}) (.+)$/);
    const legacy = hashed || line.match(/^(\d+) (.+)$/);
    if (!legacy) return '.install-manifest';
    const rel = hashed ? hashed[3] : legacy[2];
    if (rel.startsWith('/') || rel.split('/').includes('..') || seen.has(rel)) return '.install-manifest';
    seen.add(rel);
    try {
      const data = (f.readFileSync || readFileSync)(path.join(dir, rel));
      if (data.length !== Number(legacy[1])) return rel;
      if (hashed && createHash('sha256').update(data).digest('hex') !== hashed[2]) return rel;
    } catch { return rel; }
  }
  return seen.size ? '' : '.install-manifest';
}
export function hotRollbackLine({ failedCommit, prevCommit = null, rolledBack = false, reason = '' } = {}) {
  const failed = String(failedCommit || '').slice(0, 7) || 'new build';
  const why = reason ? ` (${reason})` : '';
  return rolledBack
    ? `Update ${failed} did not start clean${why}; rolled back to ${String(prevCommit || 'previous build').slice(0, 7)} on disk too.`
    : `Update ${failed} did not start clean${why}; disk still has it, next launch may fail, previous build is at app-prev.`;
}

/**
 * Smoke-fail / crash-fast disk rollback: parking the failed commit
 * in the running session is not enough, the bad build is still
 * ~/.termux-code/app on disk and the NEXT launch runs it. Swap
 * app-prev back into place (bad build parked at app-broken for
 * inspection). Guards: install layout only (app + app-prev
 * siblings), prev has an entry point, prev is not the failed
 * commit, and the on-disk app stamp still is the failed commit
 * (never yank a newer build swapped in meanwhile). If the second
 * rename dies, the broken build goes back so app/ is never empty.
 * Returns true only when prev is live on disk.
 */
export function rollbackAppDirs({ appRoot, failedCommit = null, runningCommit = null, fs = null, lock = true } = {}) {
  const f = fs ?? { existsSync, readFileSync, renameSync, rmSync, mkdirSync, writeFileSync, openSync, fsyncSync, closeSync };
  if (!appRoot || path.basename(appRoot) !== 'app') return false;
  const base = path.dirname(appRoot);
  const prev = path.join(base, 'app-prev');
  const broken = path.join(base, 'app-broken');
  if (!f.existsSync(path.join(prev, 'bin', 'termux-code.mjs'))) return false;
  const stampOf = (dir) => {
    try { return parseBuildStamp(f.readFileSync(path.join(dir, '.build-info.json'), 'utf8'))?.commit ?? null; }
    catch { return null; }
  };
  const failed = failedCommit ? String(failedCommit).toLowerCase() : null;
  const prevCommit = stampOf(prev);
  const appCommit = stampOf(appRoot);
  if (failed && (!prevCommit || !appCommit)) return false;
  if (failed && sameCommit(prevCommit, failed)) return false;
  if (failed && !sameCommit(appCommit, failed)) return false;
  if (runningCommit && !sameCommit(prevCommit, runningCommit)) return false;
  if (verifyInstallManifest(prev, f)) {
    // Legacy prev without manifest: entry point already checked;
    // a present-but-broken manifest refuses.
    try { (f.readFileSync || readFileSync)(path.join(prev, '.install-manifest'), 'utf8'); return false; } catch { /* no manifest, legacy */ }
  }
  const held = lock ? acquireUpdateLock(base, { fs: f }) : null;
  if (lock && !held) return false;
  try {
    if (failed) writeFailedMarker(base, failed, 'rollback', f);
    // Re-check stamps under lock (TOCTOU: newer build may have landed).
    if (failed && !sameCommit(stampOf(appRoot), failed)) return false;
    f.rmSync(broken, { recursive: true, force: true });
    f.renameSync(appRoot, broken);
    try {
      f.renameSync(prev, appRoot);
    } catch {
      f.renameSync(broken, appRoot); // never leave app/ empty
      return false;
    }
    const ok = f.existsSync(path.join(appRoot, 'bin', 'termux-code.mjs'));
    if (ok) fsyncDir(base, f);
    return ok;
  } catch { return false; } finally { held?.release(); }
}

export function hotUpdateLine(commit, { resuming = true } = {}) {
  const build = String(commit || '').slice(0, 7) || 'new build';
  return resuming
    ? `Updated to ${build}, continuing your task.`
    : `Updated to ${build}.`;
}

/**
 * Argv for the re-exec. One-shot (-p <prompt>): prompt becomes
 * "continue" so the checkpoint resumes the same task on new code.
 * REPL: argv unchanged; the resume prompt rides the environment and
 * is queued as the first message, so the session stays a session.
 */
export function hotReexecArgs(argv, { resumePrompt = 'continue' } = {}) {
  const args = [...argv];
  const p = args.findIndex((a) => a === '-p' || a === '--prompt');
  if (p !== -1 && p + 1 < args.length) {
    args[p + 1] = resumePrompt;
    return { args, queuedResume: null };
  }
  const eq = args.findIndex((a) => a.startsWith('--prompt='));
  if (eq !== -1) {
    args[eq] = `--prompt=${resumePrompt}`;
    return { args, queuedResume: null };
  }
  return { args, queuedResume: resumePrompt };
}
