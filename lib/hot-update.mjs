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
import { existsSync, readFileSync, renameSync, rmSync } from 'node:fs';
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
export function rollbackAppDirs({ appRoot, failedCommit = null, fs = null } = {}) {
  const f = fs ?? { existsSync, readFileSync, renameSync, rmSync };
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
  if (failed && prevCommit && prevCommit.toLowerCase() === failed) return false;
  const appCommit = stampOf(appRoot);
  if (failed && appCommit && appCommit.toLowerCase() !== failed) return false;
  try {
    f.rmSync(broken, { recursive: true, force: true });
    f.renameSync(appRoot, broken);
    try {
      f.renameSync(prev, appRoot);
    } catch {
      f.renameSync(broken, appRoot); // never leave app/ empty
      return false;
    }
    return f.existsSync(path.join(appRoot, 'bin', 'termux-code.mjs'));
  } catch { return false; }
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
