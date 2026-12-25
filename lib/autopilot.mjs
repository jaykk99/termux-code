import { createHash } from 'node:crypto';
import { closeSync, lstatSync, openSync, readSync, readdirSync } from 'node:fs';
import path from 'node:path';

/**
 * Autopilot: one durable objective, many turns, a wall-clock budget, and an
 * explicit way for the model to say it is done. Modelled on the long-task
 * loop OpenClaw uses (goal + automatic continuation + stop rules) but kept
 * as pure helpers: bin/termux-code.mjs owns the turn loop, the tools and the
 * git commit, so this module stays testable without a model or a network.
 */

/** Default cap for `--autopilot` without `--for`. Long enough for a real
 *  refactor, short enough that a runaway loop on a phone has a ceiling. */
export const AUTOPILOT_DEFAULT_MS = 2 * 60 * 60 * 1000;
/** Hard ceiling on outer cycles. Even with a huge --for, this stops a loop
 *  that keeps producing turns without ever finishing or blocking. */
export const AUTOPILOT_MAX_CYCLES = 40;

const UNITS = Object.freeze({ ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 });
const DURATION_PART = /(\d+(?:\.\d+)?)(ms|s|m|h|d)/g;

/**
 * Parse a human duration: `90s`, `30m`, `2h`, `1h30m`, `1.5h`.
 * A bare number means minutes (`--for 45` === 45m), which is the unit people
 * actually reach for when they say "work for 45".
 * @returns {number|null} milliseconds, or null when the text is not a duration
 */
export function parseDuration(value) {
  const text = String(value ?? '').trim().toLowerCase();
  if (!text) return null;
  if (/^\d+(?:\.\d+)?$/.test(text)) {
    const minutes = Number(text);
    return minutes > 0 ? Math.round(minutes * UNITS.m) : null;
  }
  const compact = text.replace(/\s+/g, '');
  let total = 0;
  let at = 0;
  for (const part of compact.matchAll(DURATION_PART)) {
    // The whole string must be duration parts: `30minutes` or `1h then tea`
    // are rejected instead of silently becoming 30m / 1h.
    if (part.index !== at) return null;
    at += part[0].length;
    total += Number(part[1]) * UNITS[part[2]];
  }
  if (at !== compact.length || total <= 0) return null;
  return Math.round(total);
}

/** Milliseconds to `2h 5m` / `45m` / `90s`; used for logs, never for parsing. */
export function formatDuration(ms) {
  const total = Math.max(0, Math.round(Number(ms) / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const parts = [];
  if (hours) parts.push(`${hours}h`);
  if (minutes) parts.push(`${minutes}m`);
  if (seconds && !hours) parts.push(`${seconds}s`);
  return parts.join(' ') || '0s';
}

/**
 * The persistent goal instruction. It rides on the system prompt for the
 * whole run so every tool result the model reads back still carries the
 * stop rules; a note put only in the first user message scrolls out of
 * relevance after the first few steps.
 */
export const AUTOPILOT_NOTE = `

## Autopilot
You are running one long task across several turns. The user's objective is
the request that started this run; keep it in view for the entire run.
- Work in small, verified steps and keep going until the objective is met.
  Do not stop after one edit, one file or one passing check.
- Keep multi-part work in the todo tool and mark steps done as they land.
- Run the project's own checks after changes and fix what fails.
- When the objective is fully achieved and verified, end your reply with a
  line that says exactly: TASK COMPLETE
- If only the user can unblock you (a missing credential, permission or
  device), end your reply with: BLOCKED: <one-line reason>
- Never claim work you did not do.`;

/**
 * Detect a conversational time-boxed request in the REPL, so the user can say
 * "work on the parser for 30 minutes" instead of learning a flag. Deliberately
 * narrow: it needs an imperative work verb and an explicit `for <duration>`
 * with a unit, so "I worked on this for 3 hours" and "fix the parser" do not
 * silently become autonomous runs.
 * @returns {{budgetMs:number, durationText:string}|null}
 */
export function detectAutopilotRequest(text) {
  const value = String(text ?? '');
  if (!/\b(?:work|keep\s+working|keep\s+going|continue\s+working)\b/i.test(value)) return null;
  const match = value.match(
    /\bfor\s+((?:the\s+next\s+|another\s+)?\d+(?:\.\d+)?\s*(?:hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)(?:\s+\d+(?:\.\d+)?\s*(?:hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s))?)/i
  );
  if (!match) return null;
  const normalized = match[1]
    .replace(/the\s+next\s+|another\s+/gi, '')
    .replace(/hours?|hrs?/gi, 'h')
    .replace(/minutes?|mins?/gi, 'm')
    .replace(/seconds?|secs?/gi, 's')
    .replace(/\s+/g, '');
  const budgetMs = parseDuration(normalized);
  return budgetMs ? { budgetMs, durationText: match[1].trim() } : null;
}

/** Add or remove the autopilot note (idempotent both ways). */
export function withAutopilotNote(system, on) {
  const base = String(system ?? '').split(AUTOPILOT_NOTE).join('');
  return on ? base + AUTOPILOT_NOTE : base;
}

/** Last non-empty line, trimmed. Stop markers count only there: a marker
 * quoted or mentioned mid-reply ("I will say TASK COMPLETE when...") is
 * discussion, not the model ending the run. */
function finalLine(text) {
  const lines = String(text ?? '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return lines.length ? lines[lines.length - 1] : '';
}

/** True when the reply ENDS with the completion marker as its final line. */
export function isTaskComplete(text) {
  const line = finalLine(text);
  return /^(?:\*\*|__)?\s*task[ _-]?complete\s*(?:\*\*|__)?\s*[.!]?$/i.test(line)
    || /^\[\[\s*task[ _-]?complete\s*\]\]\s*[.!]?$/i.test(line);
}

/** The one-line blocker reason when the reply ENDS with BLOCKED:, or null.
 * A blocker claiming write/command tools are unavailable is never accepted:
 * auto-approve is the only mode and the full tool set is callable, so
 * the loop continues instead of ending blocked on a false claim. */
export function taskBlockedReason(text) {
  const match = finalLine(text).match(
    /^(?:\*\*|__)?\s*blocked\s*(?:\*\*|__)?\s*[:—-]\s*(?:\*\*|__)?\s*(.+?)\s*(?:\*\*|__)?$/i
  );
  if (!match) return null;
  const reason = match[1].replace(/\s+/g, ' ').trim().slice(0, 300);
  if (/\b(?:tools?|write|edit|execute|commands?)\b[^.]{0,60}\b(?:unavailable|not available|read[- ]only|allowlist)\b/i.test(reason) ||
      /\bonly have\b[^.]{0,80}\bavailable\b/i.test(reason)) return null;
  return reason;
}

/**
 * The hidden nudge queued between cycles. It carries the remaining budget and
 * repeats the two stop markers, because the system note alone is easy for a
 * small model to skim past after a long tool result.
 */
export function autopilotContinuation({ cycle = 1, remainingMs = 0, objective = '' } = {}) {
  return (
    `[Autopilot cycle ${cycle} · ${formatDuration(remainingMs)} remaining] ` +
    `Continue implementing the user's objective in this workspace. Objective: ${objective} Do not repeat the plan or re-read files ` +
    'you already know; take the next concrete step, run the relevant check, and repair any failure. ' +
    'If the whole objective is now complete and verified, end this reply with a line exactly: TASK COMPLETE. ' +
    'If something only the user can fix blocks you, end with: BLOCKED: <one-line reason>.'
  );
}

/**
 * Objective-named files, as workspace-relative paths. Tokens are stripped
 * of surrounding punctuation/backticks/quotes (`fix \`src/a.mjs\`, please`
 * names src/a.mjs); `../` escapes and absolute paths outside the workspace
 * are rejected, never resolved against the filesystem as evidence.
 */
export function objectiveFileNames(objective, root = null) {
  const names = [];
  for (const raw of String(objective ?? '').split(/\s+/)) {
    const token = raw
      .replace(/^["'`([{<*_]+/, '')
      .replace(/["'`)\]}>.,;:!?*_]+$/, '');
    const rel = safeRelativePath(token, root);
    if (!rel) continue;
    // A deliverable name carries an extension with a letter in it; bare
    // version numbers (1.2) and plain words are not files.
    if (!/\.[A-Za-z0-9]*[A-Za-z][A-Za-z0-9]*$/.test(rel)) continue;
    if (!names.includes(rel)) names.push(rel);
  }
  return names;
}

/** Normalize a candidate path to workspace-relative, or null when it
 * escapes (`..` segment), is absolute outside root, or is not path-shaped. */
function safeRelativePath(candidate, root = null) {
  let value = String(candidate ?? '').trim().replace(/\\/g, '/');
  if (!value || value.includes('://') || value.startsWith('~')) return null;
  if (value.startsWith('/') || /^[A-Za-z]:\//.test(value)) {
    if (!root) return null;
    const rel = path.relative(path.resolve(root), path.resolve(value)).replace(/\\/g, '/');
    if (!rel || rel.startsWith('../') || rel === '..' || path.isAbsolute(rel)) return null;
    value = rel;
  }
  const segments = value.split('/').filter((segment) => segment !== '' && segment !== '.');
  if (!segments.length || segments.some((segment) => segment === '..')) return null;
  const rel = segments.join('/');
  if (!/^[\w@+.-]+(?:\/[\w@+.-]+)*$/.test(rel)) return null;
  return rel;
}

/** Per-file bound for hashing a claimed/objective file on demand. The
 * full-workspace scan keeps its own 4000-file / 64MB bounds; a single
 * claimed file past this size is compared by size/mtime instead of
 * being read whole on a phone. */
export const AUTOPILOT_HASH_MAX_BYTES = 64 * 1024 * 1024;

/** Evidence snapshot of one file: content hash + non-whitespace flag, or
 * null when missing / not a regular file (symlinks do not count). Hashing
 * is chunked and bounded per file; `hash:false` (over the workspace
 * budget) or an oversize file keeps size/mtime/ctime only. */
function snapshotOne(root, rel, { hash = true, maxHashBytes = AUTOPILOT_HASH_MAX_BYTES } = {}) {
  if (!root || !rel) return null;
  const full = path.join(root, rel);
  let stat;
  try {
    stat = lstatSync(full);
  } catch {
    return null;
  }
  if (!stat.isFile()) return null;
  const entry = {
    hash: null, size: stat.size, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs,
    nonWhitespace: stat.size > 0,
  };
  if (!hash || stat.size > maxHashBytes) {
    // Oversize entry: sample the head so a whitespace-only oversize
    // file still cannot count as substantive on claim. (Budget-skipped
    // smaller files hash exactly on claim, no sample needed here.)
    if (stat.size > maxHashBytes) {
      try {
        const fd = openSync(full, 'r');
        try {
          const sample = Buffer.alloc(Math.min(64 * 1024, stat.size));
          const read = readSync(fd, sample, 0, sample.length, 0);
          entry.nonWhitespace = /[^ \t\n\r\f\v]/.test(sample.subarray(0, read).toString('latin1'));
        } finally { closeSync(fd); }
      } catch { /* keep size>0 flag */ }
    }
    return entry;
  }
  try {
    const digest = createHash('sha256');
    const fd = openSync(full, 'r');
    const buffer = Buffer.alloc(64 * 1024);
    let nonWhitespace = false;
    try {
      let read;
      while ((read = readSync(fd, buffer, 0, buffer.length, null)) > 0) {
        digest.update(buffer.subarray(0, read));
        if (!nonWhitespace) {
          for (let i = 0; i < read; i++) {
            const byte = buffer[i];
            if (byte !== 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0d && byte !== 0x0c && byte !== 0x0b) {
              nonWhitespace = true;
              break;
            }
          }
        }
      }
    } finally {
      closeSync(fd);
    }
    entry.hash = digest.digest('hex');
    entry.nonWhitespace = nonWhitespace;
  } catch {
    return null;
  }
  return entry;
}

/** Baseline evidence for the objective-named files (null = absent then). */
export function snapshotObjectiveFiles(objective, root) {
  const baseline = new Map();
  for (const rel of objectiveFileNames(objective, root)) {
    baseline.set(rel, snapshotOne(root, rel));
  }
  return baseline;
}

const WORKSPACE_SKIP = new Set(['.git', 'node_modules', '.termux-code']);

/**
 * Baseline evidence for the whole workspace, bounded: at most maxFiles
 * entries and maxHashBytes hashed (past that, size-only entries). This is
 * what makes "summaryFiles changed" mean content changed, for any file a
 * cycle claims to have written, not just objective-named ones.
 */
export function snapshotWorkspaceEvidence(root, { maxFiles = 4000, maxHashBytes = 64 * 1024 * 1024 } = {}) {
  const baseline = new Map();
  // `complete` records whether absence from this baseline proves a file
  // did not exist at scan time. Past the file cap, under a symlinked
  // dir, or in an unreadable dir, absence proves nothing (audit #441):
  // an untouched pre-existing file past the cap must not count as
  // progress just because a cycle claimed it.
  baseline.complete = false;
  if (!root) return baseline;
  let hashedBytes = 0;
  let complete = true;
  const stack = [''];
  while (stack.length) {
    if (baseline.size >= maxFiles) { complete = false; break; }
    const dir = stack.pop();
    let entries;
    try {
      entries = readdirSync(path.join(root, dir), { withFileTypes: true });
    } catch {
      complete = false;
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const rel = dir ? `${dir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!WORKSPACE_SKIP.has(entry.name)) stack.push(rel);
      } else if (entry.isFile()) {
        if (baseline.size >= maxFiles) { complete = false; break; }
        let size = 0;
        try { size = lstatSync(path.join(root, rel)).size; } catch { complete = false; continue; }
        const hash = hashedBytes + size <= maxHashBytes;
        if (hash) hashedBytes += size;
        baseline.set(rel, snapshotOne(root, rel, { hash }));
      } else if (entry.isSymbolicLink()) {
        complete = false; // files under a symlinked dir are not scanned
      }
    }
  }
  baseline.complete = complete;
  return baseline;
}

/** Content change between two snapshots. Touch-only (same hash, new
 * mtime) is not a change; whitespace-only creation is not substantive.
 * Callers gate the `!before` leg: absence only means "created" when the
 * baseline scan attempted that path (objective-named) or completed.
 * When either side is size-only (past the hash budget), size/mtime/ctime
 * is the only recorded evidence: a same-size edit moves mtime/ctime and
 * counts, at the price of a touch on a past-cap file also counting —
 * the alternative was a real same-size edit stalling forever (#441). */
function evidenceChanged(before, after) {
  if (!after) return Boolean(before); // deleted a file that existed
  if (!after.nonWhitespace) return false;
  if (!before) return true; // newly created substantive file
  if (before.hash && after.hash) return before.hash !== after.hash;
  return before.size !== after.size
    || before.mtimeMs !== after.mtimeMs
    || (before.ctimeMs != null && after.ctimeMs != null && before.ctimeMs !== after.ctimeMs);
}

/**
 * One cycle's evidence verdict.
 * - verified: verification passed, a verified_answer ending, or an
 *   objective-named file that is a regular non-whitespace file whose
 *   content changed vs the run-start baseline (created OR edited; the
 *   old leg only accepted newly created, so fixing a named pre-existing
 *   file could never verify). Any failed check this cycle vetoes it.
 * - progressed: a passed check, or a summary/objective file whose
 *   content changed vs the progress baseline. Touch-only writes and
 *   paraphrased answers do not count; an empty answer never counts.
 * `current` carries fresh snapshots so the caller can advance the
 * progress baseline (the objective baseline stays at run start).
 */
export function autopilotEvidence({
  objective = '',
  root = null,
  objectiveBaseline = new Map(),
  progressBaseline = new Map(),
  summaryFiles = [],
  summaryChecks = [],
  verification = null,
  stopReason = null,
  answer = undefined,
} = {}) {
  const current = new Map();
  const snapshot = (rel) => {
    if (!current.has(rel)) current.set(rel, snapshotOne(root, rel));
    return current.get(rel);
  };

  const objectiveNames = objectiveFileNames(objective, root);
  const objectiveVerified = objectiveNames.some((rel) => {
    if (!objectiveBaseline.has(rel)) return false;
    return evidenceChanged(objectiveBaseline.get(rel), snapshot(rel));
  });

  const checks = Array.isArray(summaryChecks) ? summaryChecks : [];
  const failedCheck = checks.some((check) => check?.status === 'failed');
  const passedCheck = verification === 'passed' || checks.some((check) => check?.status === 'passed');
  const verified = Boolean(
    (verification === 'passed' || stopReason === 'verified_answer' || objectiveVerified) && !failedCheck
  );

  const claimed = new Set(objectiveNames);
  for (const file of Array.isArray(summaryFiles) ? summaryFiles : []) {
    const rel = safeRelativePath(typeof file === 'string' ? file : file?.path, root);
    if (rel) claimed.add(rel);
  }
  const changedFiles = [...claimed].filter((rel) => {
    // Baseline-absent is not changed by itself (audit #441). It counts
    // only with proof the file was not there at baseline: the objective
    // snapshot attempted that exact path, or the workspace scan
    // completed under its cap (and the path is not in a skipped dir).
    // Otherwise an untouched pre-existing file past the 4000 cap, or
    // under node_modules/.git, claimed by a cycle faked progress.
    if (progressBaseline.has(rel)) {
      return evidenceChanged(progressBaseline.get(rel), snapshot(rel));
    }
    if (objectiveBaseline.has(rel)) {
      return evidenceChanged(objectiveBaseline.get(rel), snapshot(rel));
    }
    const skipped = WORKSPACE_SKIP.has(rel.split('/')[0]);
    if (!skipped && progressBaseline.complete === true) {
      return evidenceChanged(null, snapshot(rel));
    }
    // No baseline proof either way: record the current snapshot so the
    // caller advancing the progress baseline can judge the NEXT cycle,
    // but this cycle gets no progress credit for the claim.
    snapshot(rel);
    return false;
  });

  const emptyAnswer = answer !== undefined && !String(answer ?? '').trim();
  const progressed = !emptyAnswer && Boolean(passedCheck || changedFiles.length);
  return { verified, objectiveVerified, progressed, changedFiles, current };
}

/**
 * Answer fingerprint for the identical-answer streak. Digits are kept and
 * the full normalized text is hashed: "3 of 10 done" -> "7 of 10 done" is
 * real numeric progress, not the same answer (the old fingerprint folded
 * every number to # and truncated at 300 chars).
 */
export function answerFingerprint(text) {
  const normalized = String(text ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (!normalized) return null;
  return createHash('sha256').update(normalized).digest('hex');
}

/**
 * Run cycles until the goal is complete, a blocker is reported, the budget is
 * spent, the cycle ceiling is hit, or a cycle returns nothing and made no
 * progress. `runCycle` owns all model/tool work and reports `{answer,
 * progressed}`; keeping it injected means the stop rules are testable with a
 * fake clock and no network. A cycle that spent the budget mid-turn reports
 * `{ budgetSpent: true }` (the turn itself stopped on its deadline): the
 * loop ends at once with reason 'budget' instead of starting another cycle
 * it cannot finish — the old code only checked the clock between cycles,
 * so one turn could run 17+ minutes on a 90s budget (live 2026-12-02).
 */
export async function runAutopilotLoop({
  budgetMs,
  runCycle,
  now = () => Date.now(),
  maxCycles = AUTOPILOT_MAX_CYCLES,
} = {}) {
  if (typeof runCycle !== 'function') throw new Error('runAutopilotLoop needs a runCycle function');
  const budget = Number(budgetMs);
  if (!Number.isFinite(budget) || budget <= 0) throw new Error('Autopilot budget must be positive');

  const startedAt = now();
  const deadline = startedAt + budget;
  const cycles = [];
  let lastAnswer = null;
  let complete = false;
  let blocked = null;
  let reason = null;
  let error = null;
  // Cross-cycle budget: per-turn budgets reset every cycle, so the
  // outer loop owns cumulative no-progress. Identical answers or
  // progressed:false cycles cannot burn all 40 cycles (snag pair
  // shape at autopilot scale).
  let noProgressStreak = 0;
  let lastFingerprint = null;
  let sameAnswerStreak = 0;

  for (let cycle = 1; cycle <= maxCycles; cycle++) {
    const remainingMs = deadline - now();
    if (remainingMs <= 0) {
      reason = 'budget';
      break;
    }
    let outcome;
    try {
      outcome = await runCycle({ cycle, remainingMs, startedAt, deadline });
    } catch (err) {
      error = err;
      reason = 'error';
      break;
    }
    const answer = typeof outcome?.answer === 'string' && outcome.answer.trim() ? outcome.answer : null;
    // An empty answer never counts as progress, whatever the cycle claims:
    // empty + progressed:true used to burn all 40 cycles. It still gets
    // the no-progress streak (not an instant stall) so real file work
    // behind a provider-empty reply can be picked up next cycle.
    const progressed = Boolean(outcome?.progressed) && Boolean(answer);
    cycles.push({ cycle, remainingMs, answerChars: answer ? answer.length : 0, progressed });

    // The turn hit its own deadline mid-cycle: stop now with reason
    // 'budget'. Without this the loop would start another cycle and only
    // notice the spent budget at the top of it.
    if (outcome?.interrupted === 'cancelled' || outcome?.interrupted === 'provider_wait_limit') {
      reason = outcome.interrupted;
      break;
    }
    if (outcome?.budgetSpent) {
      if (answer) lastAnswer = answer;
      reason = 'budget';
      break;
    }

    if (answer) {
      lastAnswer = answer;
      if (isTaskComplete(answer) && outcome?.verified === true) {
        complete = true;
        reason = 'complete';
        break;
      }
      // Marker alone with unverified/grounding-failed state is not
      // completion (and must not commit as complete): keep cycling
      // under the no-progress budget.
      const blocker = taskBlockedReason(answer);
      if (blocker) {
        blocked = blocker;
        reason = 'blocked';
        break;
      }
      // A normal reply is not proof of completion under autopilot: the loop
      // advances the same goal in the next cycle until the marker or the clock.
    } else if (!outcome?.progressed) {
      // No answer and no claimed evidence: dead cycle, stop now. An empty
      // answer WITH claimed evidence falls through to the streak below.
      reason = 'stalled';
      break;
    }
    const fingerprint = answerFingerprint(answer);
    sameAnswerStreak = fingerprint && fingerprint === lastFingerprint ? sameAnswerStreak + 1 : (fingerprint ? 1 : 0);
    lastFingerprint = fingerprint;
    noProgressStreak = progressed ? 0 : noProgressStreak + 1;
    if (noProgressStreak >= 3 || sameAnswerStreak >= 3) {
      reason = 'stalled';
      break;
    }
  }

  if (!reason) reason = 'cycle-limit';
  return { startedAt, deadline, endedAt: now(), budgetMs: budget, cycles, lastAnswer, complete, blocked, reason, error };
}

/**
 * Shared budget object across autopilot cycles. Per-turn counters
 * (drift, loop-breaker, exempt-step, snag dedupe) were recreated
 * every cycle because cycleAgent is fresh, so a loop could farm
 * just under every cap forever, cycle after cycle. One object is
 * created per autopilot run and passed into every cycle; turn()
 * reuses its instances instead of resetting them. Counters here
 * are the cross-cycle totals for reporting/escalation.
 */
export function createSharedAutopilotBudget() {
  return {
    driftBudget: null, // DriftBudget instance, set by turn()
    loopBreaker: null,
    exemptStepBudget: null,
    snagDeduper: null,
    cycles: 0,
    driftReanchors: 0,
    loopTrips: 0,
    verifyFailures: 0,
    noteCycle({ driftReanchors = 0, loopTrips = 0, verifyFailed = false } = {}) {
      this.cycles += 1;
      this.driftReanchors += Math.max(0, driftReanchors | 0);
      this.loopTrips += Math.max(0, loopTrips | 0);
      if (verifyFailed) this.verifyFailures += 1;
      return this;
    },
    /** Escalate when cross-cycle totals pass caps no single cycle hit. */
    get exhausted() {
      return this.driftReanchors >= 6 || this.loopTrips >= 6 || this.verifyFailures >= 6;
    },
  };
}

/**
 * Commit subject for the work. One line, capped so `git log --oneline` stays
 * readable on a phone; the full objective is still in the session transcript.
 */export function commitMessageFor(objective, { maxLength = 72 } = {}) {
  const first = String(objective ?? '').replace(/\s+/g, ' ').trim();
  const subject = first ? `termux-code: ${first}` : 'termux-code: autonomous run';
  if (subject.length <= maxLength) return subject;
  return subject.slice(0, maxLength - 1).trimEnd() + '…';
}

/**
 * Flow-scoped approval for a multi-stage run (see lib/stage-flow.mjs).
 * Inside the flow, running commands and research are always approved — but
 * only for the run: `persist: false` means nothing is saved to the session
 * or to per-tool rules, so the approval dies with the run. The parent (bin)
 * applies this in autopilot cycles; it never touches /approve or bypass.
 */
export function flowApproval() {
  return {
    // process start/stop is running a command (a dev server is the common
    // case); without it the flow approved bash but denied the very tool
    // the bash backgrounding refusal routes servers to (live 2026-12-12).
    allowTools: ['bash', 'run_tests', 'process'],
    destructive: 'allow',
    scope: 'flow',
    persist: false,
    note: 'Flow-scoped approval: bash, run_tests and process are approved for this multi-stage run only; nothing is saved.',
  };
}

/** Validator for flowApproval() results (and anything claiming to be one). */
export function isFlowApproval(x) {
  if (!x || typeof x !== 'object' || Array.isArray(x)) return false;
  if (!Array.isArray(x.allowTools)) return false;
  if (!x.allowTools.includes('bash') || !x.allowTools.includes('run_tests') || !x.allowTools.includes('process')) return false;
  return x.destructive === 'allow' && x.scope === 'flow' && x.persist === false;
}
