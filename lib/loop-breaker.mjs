/**
 * Loop circuit breaker (J, 2026-12-18: "stuck on loop errors").
 *
 * The guards before this each saw one loop shape and each reset
 * freely, so a task could loop for the whole step budget:
 *   - LoopDetector (lib/stall.mjs) counted only CONSECUTIVE
 *     same-shape steps: read A, read B, read A, read B never fired,
 *     and when it did fire the counter reset with no cap, so three
 *     same steps, switch note, three same steps, switch note could
 *     repeat until the 200-step budget died.
 *   - The repeated-batch check only counted no-work batches in the
 *     last 6 steps.
 *   - RepeatGuard only sees FAILING calls; a successful read or a
 *     verify command repeated forever is invisible to it, and bash
 *     is exempt.
 *   - A write counted as progress and reset everything, so
 *     edit/read/edit-back cycles and append-the-same-chunk cycles
 *     looked like work.
 *
 * This breaker fingerprints every step (exact call batch + shape +
 * workspace state key) and detects, inside a sliding window with no
 * real state change: the same fingerprint repeated, the same shape
 * repeated with varied args, an A-B-A-B / A-B-C cycle, the workspace
 * state returning to a value it already had, and a long run of steps
 * with no state change at all. Trips escalate on a bounded ladder
 * per turn: switch strategy with the loop evidence in the prompt,
 * then a mandatory different approach / skip to the next part, then
 * an honest stop with checkpoint + full report. A total loop-time
 * budget caps the ladder sooner. Real progress (a write that changes
 * state, a check passing, a plan part finishing) clears the window;
 * a milestone also decays the ladder, so separate loops hours apart
 * in one long task do not stack into a stop, while a loop that keeps
 * coming back without a milestone does.
 */

import { createHash } from 'node:crypto';
import path from 'node:path';

export const LOOP_WINDOW = 14;
export const LOOP_SAME_AT = 3;
export const LOOP_SHAPE_AT = 4;
export const LOOP_NO_PROGRESS_AT = 14;
export const LOOP_MAX_TRIPS = 3;
export const LOOP_BUDGET_MS = 25 * 60_000;
export const LOOP_ERROR_AT = 2;
export const LOOP_EDIT_AT = 3;

// Audit 478: 32-bit FNV identity collided distinct workspace
// states / edit contents into the same seen-state, so a return
// could read as fresh (or fresh work as a repeat). SHA-256.
function strongHash(text) {
  return createHash('sha256').update(String(text)).digest('hex').slice(0, 32);
}

function cyclePeriod(history) {
  // A-B-A-B-A-B (period 2) or A-B-C-A-B-C (period 3) at the tail,
  // at least two distinct steps: the alternating loop the
  // consecutive-only detector could never see.
  for (const period of [2, 3]) {
    const need = period * 2;
    if (history.length < need) continue;
    const tail = history.slice(-need).map((h) => h.shape || h.fingerprint);
    if (new Set(tail).size < 2) continue;
    let ok = true;
    for (let i = period; i < tail.length; i++) {
      if (tail[i] !== tail[i - period]) { ok = false; break; }
    }
    if (ok) return period;
  }
  return 0;
}

export class LoopBreaker {
  constructor({
    window = LOOP_WINDOW,
    sameAt = LOOP_SAME_AT,
    shapeAt = LOOP_SHAPE_AT,
    noProgressAt = LOOP_NO_PROGRESS_AT,
    maxTrips = LOOP_MAX_TRIPS,
    loopBudgetMs = LOOP_BUDGET_MS,
    errorAt = LOOP_ERROR_AT,
    editAt = LOOP_EDIT_AT,
    now = Date.now,
  } = {}) {
    this.window = Math.max(6, window);
    this.sameAt = Math.max(2, sameAt);
    this.shapeAt = Math.max(3, shapeAt);
    this.noProgressAt = Math.max(6, noProgressAt);
    this.errorAt = Math.max(2, errorAt);
    this.editAt = Math.max(2, editAt);
    this.maxTrips = Math.max(1, maxTrips);
    this.loopBudgetMs = loopBudgetMs;
    this.now = now;
    this.history = [];
    // Audit 476: workspace states already seen this turn. An
    // append/delete (or edit/edit-back) cycle returns to a prior
    // state each lap and counted as progressed, clearing the
    // window forever — snag/loop farming with real writes.
    this.seenStates = new Set();
    this.milestoneStates = new Set();
    this.nullMilestoneUsed = false; // audit 479 null-state milestone farming
    this.trips = 0;
    this.totalTrips = 0;
    this.firstTripAt = null;
    this.noProgressStreak = 0;
  }

  /**
   * One finished step. fingerprint: exact call batch; shape:
   * tool+target shape; stateKey: workspace state (changed files +
   * line counts + check state) after the step; progressed: real
   * state change this step; milestone: check passed / plan part
   * done (decays the ladder); label: plain words for what repeated.
   * Returns { loop, action, kind, count, trips, evidence } where
   * action is 'none' | 'switch' | 'skip' | 'stop'.
   */
  note({ fingerprint = null, shape = null, stateKey = null, errorKey = null, editKey = null, progressed = false, milestone = false, label = '' } = {}) {
    // Audit 476: returning to a previously-seen workspace state
    // is not progress, whatever the caller flagged. The first
    // visit to a state is progress; a return feeds the breaker
    // as an ordinary no-progress step (state-repeat/cycle).
    // Audit 477: seen states are hashed and NEVER trimmed —
    // trimming to the last 256 at 512 let a rotation through
    // 513+ unique states return to state A as fresh progress.
    // A turn's step budget bounds the set; hashes bound memory.
    const stateHash = stateKey ? strongHash(String(stateKey)) : null;
    if (stateHash && progressed && !milestone && this.seenStates.has(stateHash)) {
      progressed = false;
    }
    // Audit 478 milestone farming: a check flapping pass/fail/
    // pass on the SAME state decayed the ladder every lap.
    // Decay (and the history clear) is earned once per distinct
    // milestone state; a repeat milestone on a returned state
    // is an ordinary step, not fresh progress.
    // Audit 479: a milestone with NO state (null/empty stateKey)
    // decayed every lap — trip, null milestone, trip, null
    // milestone farmed the ladder with no state ever changing.
    // Audit 480: a distinct-state milestone RE-ARMED the null
    // milestone, so alternating null/distinct (even a repeat
    // distinct state, which earns no decay itself) farmed the
    // ladder forever. Null-state decay is once per turn, never
    // re-armed; distinct states still earn once each.
    const repeatMilestone = milestone && ((stateHash && this.milestoneStates.has(stateHash))
      || (!stateHash && this.nullMilestoneUsed));
    if (stateHash) this.seenStates.add(stateHash);
    if (milestone && stateHash) this.milestoneStates.add(stateHash);
    if (milestone && !stateHash) this.nullMilestoneUsed = true;
    if ((progressed || milestone) && !repeatMilestone) {
      this.history = [];
      this.noProgressStreak = 0;
      if (milestone && this.trips > 0) {
        this.trips -= 1;
        // Rebase loop clock: productive gap after milestone is not
        // loop time (was stop at trips=2 after 16m good work).
        this.firstTripAt = this.trips === 0 ? null : this.now();
      }
      return { loop: false, action: 'none', kind: null, count: 0, trips: this.trips, evidence: '' };
    }
    if (!fingerprint && !shape) {
      return { loop: false, action: 'none', kind: null, count: 0, trips: this.trips, evidence: '' };
    }
    this.noProgressStreak += 1;
    this.history.push({ fingerprint, shape, stateKey, errorKey, editKey, label, at: this.now() });
    if (this.history.length > this.window) this.history.splice(0, this.history.length - this.window);

    const same = fingerprint
      ? this.history.filter((h) => h.fingerprint === fingerprint).length : 0;
    const shaped = shape
      ? this.history.filter((h) => h.shape === shape).length : 0;
    // State repeat only counts a RETURN: state changed away and
    // came back (edit/read/edit-back). Constant state during reads
    // is normal and owned by the same-call/cycle checks.
    const stateKeys = this.history.map((h) => h.stateKey).filter(Boolean);
    const stateReturned = stateKey && new Set(stateKeys).size > 1
      && stateKeys.slice(0, -1).includes(stateKey)
      && stateKeys[stateKeys.length - 2] !== stateKey;
    const stateRepeat = stateReturned
      ? stateKeys.filter((k) => k === stateKey).length : 0;
    const period = cyclePeriod(this.history);
    const errored = errorKey ? this.history.filter((h) => h.errorKey === errorKey).length : 0;
    const edited = editKey ? this.history.filter((h) => h.editKey === editKey).length : 0;

    let kind = null;
    let count = 0;
    if (same >= this.sameAt) { kind = 'same-call'; count = same; }
    else if (period) { kind = 'cycle'; count = period * 2; }
    else if (errored >= this.errorAt) { kind = 'repeated-error'; count = errored; }
    else if (edited >= this.editAt) { kind = 'repeated-edit'; count = edited; }
    else if (shaped >= this.shapeAt) { kind = 'same-shape'; count = shaped; }
    else if (stateRepeat >= this.sameAt && this.noProgressStreak >= this.sameAt) {
      kind = 'state-repeat'; count = stateRepeat;
    } else if (this.noProgressStreak >= this.noProgressAt) {
      kind = 'no-progress'; count = this.noProgressStreak;
    }
    if (!kind) {
      return { loop: false, action: 'none', kind: null, count: Math.max(same, shaped), trips: this.trips, evidence: '' };
    }

    this.trips += 1;
    this.totalTrips += 1;
    if (this.firstTripAt === null) this.firstTripAt = this.now();
    const loopMs = this.now() - this.firstTripAt;
    const overBudget = this.loopBudgetMs > 0 && this.trips >= 2 && loopMs >= this.loopBudgetMs;
    // Cumulative cap: milestone decay (check flapping pass/fail)
    // must not farm the ladder forever in one turn.
    const action = (this.trips >= this.maxTrips || this.totalTrips >= this.maxTrips * 2 || overBudget)
      ? 'stop' : this.trips === 2 ? 'skip' : 'switch';
    const what = label || shape || 'the same step';
    const evidence = {
      'same-call': `${what} ran ${count} times with nothing changed between runs`,
      cycle: `steps cycled ${what} ${count} times with nothing changed`,
      'same-shape': `${what} repeated ${count} times in different forms with no progress`,
      'state-repeat': `the workspace returned to the same state ${count} times (${what})`,
      'no-progress': `${count} steps in a row changed nothing`,
      'repeated-error': `the same error repeated ${count} times with nothing changed (${what})`,
      'repeated-edit': `the same file was edited ${count} times with no passing check between edits (${what})`,
    }[kind];
    // Fresh window: the strategy switch gets its own steps before
    // the next trip, but the ladder count survives until a milestone.
    this.history = [];
    this.noProgressStreak = 0;
    return { loop: true, action, kind, count, trips: this.trips, totalTrips: this.totalTrips, evidence, loopMs };
  }
}

/** The exact tail of a failing result, for the focused recovery note. */
export function stderrTailOf(text, { lines = 12, maxChars = 900 } = {}) {
  const rows = String(text ?? '').replace(/\r/g, '').split('\n').map((l) => l.trimEnd()).filter(Boolean);
  const tail = rows.slice(-Math.max(1, lines)).join('\n');
  return tail.length > maxChars ? tail.slice(-maxChars) : tail;
}

/** Model-facing note when the breaker trips (not on stop). */
export function loopBreakerNote(result = {}) {
  const evidence = result.evidence || 'the same steps repeated with no progress';
  const command = String(result.failingCommand || result.command || '').trim();
  const tail = String(result.stderrTail || result.stderr || '').trim();
  const file = String(result.focusFile || result.file || '').trim();
  // Never suggest re-running the same failing command: force a state change
  // first, on ONE file, with a non-empty diff, and carry the exact stderr.
  const focus = [
    command ? `Do NOT rerun the same failing command (${command}) again.` : 'Do NOT rerun the same failing command or check again.',
    'First make a concrete state change: edit ONE file' +
      (file ? ` (${file})` : '') +
      ' so the diff is non-empty; only then rerun tests once.',
    tail ? `Focus on ONE file plus this exact stderr tail:\n${tail}` : '',
    'Send one file/script at a time — no batches of dozens of scripts.',
  ].filter(Boolean).join(' ');
  if (result.action === 'skip') {
    return `[Loop breaker] This is loop ${result.trips} this turn: ${evidence}. That approach is dead. ` +
      'Do NOT repeat it in any form. Re-plan the remaining steps now (update .termux-code/thinking-notes.md with a different step and its runnable check). Skip to the next unfinished part and do it a completely different way: ' +
      'write ONE file directly instead of reading around it, run the real check once and act on its exact output, or use a different tool. ' +
      focus + ' ' +
      'One more loop ends the turn incomplete with a checkpoint. If you are truly blocked, re-plan or ask one clear question and stop.';
  }
  return `[Loop breaker] Loop detected: ${evidence}. Re-plan and switch strategy now: do the next concrete thing a different way — ` +
    'write the deliverable, run the real check once and act on its result, or finish and report. ' +
    focus + ' ' +
    'Do not repeat the same read/verify/command shape again. If you are truly blocked, re-plan or ask one clear question and stop.';
}

/** One plain screen line: what repeated, what happens next. */
export function loopPlainLine(result = {}) {
  const evidence = result.evidence || 'the same steps repeated with no progress';
  const next = result.action === 'stop'
    ? 'stopping honestly with a checkpoint instead of looping'
    : result.action === 'skip'
      ? 'skipping that approach and trying the next part a different way'
      : 're-planning, switching strategy and route';
  return `Looping: ${evidence}; ${next}.`;
}

const EDIT_TOOLS = new Set(['edit_file', 'multi_edit', 'apply_patch', 'write_file', 'append_file']);

function editArgsSignature(call) {
  const a = call?.args ?? {};
  const target = a.path ?? a.file ?? a.file_path ?? '';
  const body = JSON.stringify({
    path: String(target).replace(/^\.\//, ''),
    old: a.old_string ?? a.old ?? a.old_str ?? null,
    new: a.new_string ?? a.new ?? a.new_str ?? null,
    edits: a.edits ?? null,
    patch: a.patch ?? null,
    content: typeof a.content === 'string' ? `${a.content.length}:${strongHash(a.content)}` : null,
    chunk: typeof a.chunk === 'string' ? `${a.chunk.length}:${strongHash(a.chunk)}` : null,
  });
  return `${call?.name}@${String(target).replace(/^\.\//, '')}#${strongHash(body)}`;
}

/**
 * Repeated-edit guard: catches the same edit sent twice and one file edited
 * again and again with no passing check between edits. An identical edit is
 * held before its third run; a file edited five times without a check is
 * held before the next edit. Two edits or three edits earn one re-plan note
 * instead of silently burning the step budget.
 */
export class RepeatedEditGuard {
  constructor({ sameAt = 3, fileAt = 3, fileHoldAt = 5 } = {}) {
    this.sameAt = Math.max(1, sameAt);
    this.fileAt = Math.max(2, fileAt);
    this.fileHoldAt = Math.max(this.fileAt + 1, fileHoldAt);
    this.same = new Map();
    this.files = new Map();
    this.replans = 0;
  }

  shouldHold(call) {
    if (!call || !EDIT_TOOLS.has(call.name)) return null;
    const path = String(call.args?.path ?? call.args?.file ?? call.args?.file_path ?? '').replace(/^\.\//, '');
    const sig = editArgsSignature(call);
    const sameCount = this.same.get(sig) || 0;
    const fileCount = this.files.get(path) || 0;
    if (sameCount >= this.sameAt) return { kind: 'same-edit', count: sameCount, path, sig };
    // Audit 478 check-pass farming: lifetime counters survive
    // noteCheckPassed, so edit/trivial-check/edit cannot reset
    // the caps forever.
    if ((this.sameLifetime?.get(sig) || 0) >= this.sameAt * 3)
      return { kind: 'same-edit', count: this.sameLifetime.get(sig), path, sig };
    if (call.name === 'append_file' && (this.lifetimeAppends || 0) >= 192)
      return { kind: 'append-total', count: this.lifetimeAppends, path, sig };
    if (path && this.lifetimePaths && !this.lifetimePaths.has(path) && this.lifetimePaths.size >= 640)
      return { kind: 'distinct-total', count: this.lifetimePaths.size, path, sig };
    if (path && fileCount >= this.fileHoldAt) return { kind: 'same-file', count: fileCount, path, sig };
    // File rotation: per-file caps alone give unlimited free
    // appends across unlimited files since the last passing check.
    if (call.name === 'append_file' && (this.totalAppends || 0) >= 48)
      return { kind: 'append-total', count: this.totalAppends, path, sig };
    // Distinct-file rotation: write_file casino{i}.mjs each step
    // farmed progress with no per-file cap. 160 distinct edit paths
    // since the last passing check is the ceiling for a new path.
    if (path && this.distinctPaths && !this.distinctPaths.has(path) && this.distinctPaths.size >= 160)
      return { kind: 'distinct-total', count: this.distinctPaths.size, path, sig };
    return null;
  }

  record(call, { ok = true, checkPassed = false } = {}) {
    if (checkPassed) { this.noteCheckPassed(); return { replan: false, kind: null, count: 0 }; }
    if (!call || !EDIT_TOOLS.has(call.name) || !ok) return { replan: false, kind: null, count: 0 };
    const path = String(call.args?.path ?? call.args?.file ?? call.args?.file_path ?? '').replace(/^\.\//, '');
    const sig = editArgsSignature(call);
    if (path) { (this.distinctPaths ||= new Set()).add(path); (this.lifetimePaths ||= new Set()).add(path); }
    const sameCount = (this.same.get(sig) || 0) + 1;
    this.same.set(sig, sameCount);
    this.sameLifetime ||= new Map();
    this.sameLifetime.set(sig, (this.sameLifetime.get(sig) || 0) + 1);
    // Chunked append_file writes are progress, not thrash, up to a
    // point: endless appends with no passing check are milestone
    // farming. Tiny chunks get 4 free, large chunks (>=200 chars,
    // legit ~2000-char chunked writes) get 16 free; past the
    // allowance every append counts toward file thrash, so padding
    // a file with varied 201-char chunks cannot farm forever.
    // Count is cumulative across chunk sizes: alternating tiny and
    // large chunks does not reset the allowance.
    this.appends = this.appends || new Map();
    const chunkLen = String(call.args?.chunk ?? call.args?.content ?? '').length;
    const appendCount = call.name === 'append_file' && path
      ? (this.appends.get(path) || 0) + 1 : 0;
    if (appendCount) { this.appends.set(path, appendCount); this.totalAppends = (this.totalAppends || 0) + 1; this.lifetimeAppends = (this.lifetimeAppends || 0) + 1; }
    const appendAllowance = chunkLen < 200 ? 4 : chunkLen < 1000 ? 8 : 12;
    const countsFile = call.name !== 'append_file' || appendCount > appendAllowance;
    const fileCount = countsFile && path ? (this.files.get(path) || 0) + 1 : 0;
    if (countsFile && path) this.files.set(path, fileCount);
    let kind = null;
    let count = 0;
    if (sameCount >= this.sameAt) { kind = 'same-edit'; count = sameCount; }
    else if (fileCount >= this.fileAt) { kind = 'same-file'; count = fileCount; }
    if (!kind) return { replan: false, kind: null, count: 0, path, sig };
    // One re-plan note per signature/file milestone, not every edit.
    const key = kind === 'same-edit' ? sig : `file:${path}`;
    const seen = this["replanned:" + key] || 0;
    const milestone = kind === 'same-edit' ? this.sameAt : (fileCount === this.fileAt ? this.fileAt : this.fileHoldAt - 1);
    if (seen >= milestone) return { replan: false, kind, count, path, sig };
    this["replanned:" + key] = milestone;
    this.replans += 1;
    return { replan: true, kind, count, path, sig, note: repeatedEditReplanNote(call, { kind, count, path }) };
  }

  noteCheckPassed() {
    this.same.clear();
    this.files.clear();
    this.appends?.clear();
    this.totalAppends = 0;
    this.distinctPaths?.clear();
    for (const k of Object.keys(this)) if (k.startsWith('replanned:')) delete this[k];
  }
}

export function repeatedEditReplanNote(call, rec = {}) {
  const path = rec.path || call?.args?.path || call?.args?.file || 'the file';
  const what = rec.kind === 'same-edit'
    ? `the same ${call?.name || 'edit'} was sent ${rec.count} times`
    : `${path} was edited ${rec.count} times with no passing check between edits`;
  return `\n[Repeated edits] ${what}. Stop and re-plan: update .termux-code/thinking-notes.md with the next step and its runnable check, then do a different action (read the exact error, change a different file, or run the real check once). If you are truly blocked, ask one clear question and stop.`;
}

export function repeatedEditHoldNote(call, held = {}) {
  const path = held.path || call?.args?.path || call?.args?.file || 'the file';
  const why = held.kind === 'same-file'
    ? `${path} was already edited ${held.count} times with no passing check`
    : `this exact ${call?.name || 'edit'} was already sent ${held.count} times`;
  return `REPEAT_EDIT: ${why}, so it was not run again. Re-plan the step in .termux-code/thinking-notes.md and choose a different action, or ask one clear question if truly blocked. Do not repeat the same edit again.`;
}

/** Relevant progress write: a write counts as loop progress only
 *  when it lands on the task. Notes/scratch/thinking files and
 *  unrelated files never reset the breaker, the no-write streak,
 *  or a failing-check streak (append-to-notes farming). */
export function isRelevantProgressWrite(rawPath, deliverables = [], root = process.cwd()) {
  const norm = (x) => String(x ?? '').replace(/^\.\//, '').replace(/\\/g, '/');
  let p = norm(rawPath);
  if (!p) return false;
  // A relative deliverable matches only inside this workspace: an
  // absolute path elsewhere with the same suffix is drift, not progress.
  if (path.isAbsolute(p)) {
    const rel = norm(path.relative(root, p));
    if (!rel || rel === '..' || rel.startsWith('../') || path.isAbsolute(rel)) return false;
    p = rel;
  }
  const base = p.split('/').pop().toLowerCase();
  const stem = (x) => x.split('/').pop().toLowerCase().replace(/\.(?:test|spec)\.[^.]+$/, '').replace(/\.[^.]+$/, '');
  const dels = (Array.isArray(deliverables) ? deliverables : []).map((d) => norm(d)).filter(Boolean);
  if (dels.some((d) => p === d)) return true;
  if (/(?:^|\/)\.termux-code\//.test(p)) return false;
  if (/^(?:thinking-notes|notes?|scratch|plan|todo|progress|status|log|tmp|temp)(?:[-_.].*)?\.(?:md|txt)$/.test(base)) return false;
  if (dels.length) {
    // Test file covering a deliverable counts; a same-stem variant
    // in another extension (weather.sh for weather.mjs) is drift.
    return dels.some((d) => stem(d) === stem(p)
      && (/\.(?:test|spec)\.[^.]+$/.test(base) || /(?:^|\/)(?:tests?|__tests__)\//.test(p)));
  }
  return /\.(?:mjs|cjs|js|ts|tsx|jsx|py|rb|go|rs|java|php|sh|html|css|json|toml|yaml|yml|md)$/.test(base)
    && !/^(?:readme|changelog|license)/.test(base);
}
