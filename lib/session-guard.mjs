/**
 * Session guard (J, 2026-12-19): "the whole session stopped and closed".
 *
 * A phone session can die many ways Android/Termux never explains:
 * SIGHUP when the Termux session closes, SIGTERM/SIGKILL from the
 * low-memory/phantom-process killer, an uncaught throw, a hot update
 * re-exec into a build that crashes on start, OOM. Before this module
 * only SIGTERM (mid-turn, REPL path) printed anything; SIGHUP had no
 * handler at all, uncaught handlers were installed late inside main()
 * and kept no record, and a crashed hot-update child simply closed
 * the session.
 *
 * The guard's contract:
 *  - every catchable death writes a small crash journal (sync, atomic)
 *    naming the cause in plain words, the workspace and session, so
 *    the next launch can say what closed it and resume the task;
 *  - signals flush the task checkpoint + print the total report
 *    before exiting with the conventional 128+signal code;
 *  - uncaught errors in the REPL checkpoint and keep the session
 *    alive, but a crash loop (3 in a minute) exits with the journal
 *    instead of spinning;
 *  - the launcher supervisor restarts a crashed session a bounded
 *    number of times and queues "continue" so the task resumes.
 *
 * SIGKILL/OOM cannot be caught by any handler; those are covered by
 * checkpointing every tool landing (bin) + the journal's absence
 * being read as "closed without a chance to say why" on relaunch
 * when an open checkpoint is found.
 */
import {
  constants as fsConstants, existsSync, mkdirSync, readFileSync,
  renameSync, unlinkSync, writeFileSync, openSync, fsyncSync, closeSync,
} from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export const CRASH_JOURNAL_NAME = 'last-crash.json';
export const RESUME_ENV = 'TERMUX_CODE_RESUME';
export const RESTARTS_ENV = 'TERMUX_CODE_RESTARTS';
export const MAX_SUPERVISOR_RESTARTS = 3;
/** A hot-update child dying this fast never really started. */
export const HOT_FAST_CRASH_MS = 15_000;

export function crashJournalPath(homeDir = os.homedir()) {
  return path.join(homeDir, '.termux-code', CRASH_JOURNAL_NAME);
}

/** Conventional shell exit code for a signal death: 128 + number. */
export function signalExitCode(signal) {
  const numbers = { SIGHUP: 1, SIGINT: 2, SIGQUIT: 3, SIGABRT: 6, SIGKILL: 9, SIGTERM: 15 };
  return 128 + (numbers[signal] ?? 15);
}

export function plainCloseReason(kind) {
  const reasons = {
    SIGHUP: 'the Termux session closed (SIGHUP)',
    SIGTERM: 'the process was stopped (SIGTERM, external timeout or Android kill)',
    SIGQUIT: 'the process was quit (SIGQUIT)',
    SIGINT: 'interrupted (SIGINT)',
    uncaught: 'an internal error crashed it',
    unhandled: 'an internal error crashed it',
    hot_update_crash: 'the updated build crashed on start',
    supervisor_restart: 'it crashed and was restarted automatically',
  };
  return reasons[kind] || `it stopped (${kind || 'unknown'})`;
}

/**
 * Sync atomic write with fsync of file and directory: a checkpoint or
 * journal that only reached the page cache is gone when Android kills
 * the process or the phone dies. Best effort, never throws.
 */
export function atomicWriteSync(file, text, { mode = 0o600 } = {}) {
  const dir = path.dirname(file);
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.tmp`);
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(tmp, text, { encoding: 'utf8', mode });
    try {
      const fd = openSync(tmp, 'r');
      try { fsyncSync(fd); } finally { closeSync(fd); }
    } catch { /* fsync unsupported on some filesystems: rename still atomic */ }
    renameSync(tmp, file);
    try {
      const dfd = openSync(dir, fsConstants.O_RDONLY);
      try { fsyncSync(dfd); } finally { closeSync(dfd); }
    } catch { /* directory fsync is best effort */ }
    return true;
  } catch {
    try { unlinkSync(tmp); } catch { /* already gone */ }
    return false;
  }
}

/** Record why the session closed. Sync: the process may be dying. */
export function writeCrashJournal({ kind, message = '', workspace = null, sessionId = null, build = null, homeDir } = {}) {
  const record = {
    version: 1,
    kind: String(kind || 'unknown').slice(0, 40),
    reason: plainCloseReason(kind),
    message: String(message || '').replace(/\s+/g, ' ').trim().slice(0, 240),
    workspace: typeof workspace === 'string' ? workspace : null,
    sessionId: typeof sessionId === 'string' ? sessionId.slice(0, 128) : null,
    build: typeof build === 'string' ? build.slice(0, 40) : null,
    at: new Date().toISOString(),
  };
  atomicWriteSync(crashJournalPath(homeDir), JSON.stringify(record) + '\n');
  return record;
}

export function readCrashJournal({ homeDir, maxAgeMs = 7 * 24 * 3600_000, now = Date.now() } = {}) {
  try {
    const file = crashJournalPath(homeDir);
    if (!existsSync(file)) return null;
    const record = JSON.parse(readFileSync(file, 'utf8'));
    if (!record || record.version !== 1 || typeof record.kind !== 'string') return null;
    const at = Date.parse(record.at || '');
    if (Number.isFinite(at) && now - at > maxAgeMs) return null;
    return record;
  } catch {
    return null;
  }
}

export function clearCrashJournal({ homeDir } = {}) {
  try { unlinkSync(crashJournalPath(homeDir)); return true; } catch { return false; }
}

/** One plain line for relaunch: what closed it, and that work resumes. */
export function crashNoticeLine(record, { resuming = false } = {}) {
  if (!record) return null;
  const when = record.at ? ` at ${record.at.slice(0, 16).replace('T', ' ')} UTC` : '';
  const tail = resuming
    ? 'Checkpoint kept; resuming your task automatically.'
    : 'Checkpoint kept; type continue or /resume to pick it up.';
  return `[session] Last session closed because ${record.reason}${when}. ${tail}`;
}

/**
 * Supervisor restart decision for the launcher: restart only on a
 * crash-shaped exit (signal codes, abort, OOM-kill), never on a clean
 * exit or a plain error the user should see, and only a bounded
 * number of times per launch lineage so a crash loop ends plainly.
 */
export function shouldSupervisorRestart({ status = null, signal = null, restarts = 0, maxRestarts = MAX_SUPERVISOR_RESTARTS } = {}) {
  if (restarts >= maxRestarts) return false;
  if (signal) return ['SIGHUP', 'SIGTERM', 'SIGABRT', 'SIGKILL', 'SIGSEGV'].includes(signal);
  return [129, 134, 137, 139, 143].includes(status);
}

/** True when a hot-update child died before it could really start. */
export function hotChildCrashedFast({ status = null, signal = null, elapsedMs = 0 } = {}) {
  if (elapsedMs > HOT_FAST_CRASH_MS) return false;
  if (signal) return signal !== 'SIGINT';
  return typeof status === 'number' && status !== 0 && status !== 130;
}

/**
 * Crash-loop brake for uncaught errors kept alive in the REPL: the
 * first crashes checkpoint and keep the session; a burst means the
 * state is poisoned and exiting with a journal + auto-resume beats
 * spinning on the same throw.
 */
export function createCrashBrake({ limit = 3, windowMs = 60_000, now = () => Date.now() } = {}) {
  const hits = [];
  return {
    note() {
      const t = now();
      hits.push(t);
      while (hits.length && t - hits[0] > windowMs) hits.shift();
      return { count: hits.length, tripped: hits.length >= limit };
    },
  };
}
