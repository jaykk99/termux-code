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

export const LOOP_WINDOW = 14;
export const LOOP_SAME_AT = 3;
export const LOOP_SHAPE_AT = 4;
export const LOOP_NO_PROGRESS_AT = 14;
export const LOOP_MAX_TRIPS = 3;
export const LOOP_BUDGET_MS = 25 * 60_000;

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
    now = Date.now,
  } = {}) {
    this.window = Math.max(6, window);
    this.sameAt = Math.max(2, sameAt);
    this.shapeAt = Math.max(3, shapeAt);
    this.noProgressAt = Math.max(6, noProgressAt);
    this.maxTrips = Math.max(1, maxTrips);
    this.loopBudgetMs = loopBudgetMs;
    this.now = now;
    this.history = [];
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
  note({ fingerprint = null, shape = null, stateKey = null, progressed = false, milestone = false, label = '' } = {}) {
    if (progressed) {
      this.history = [];
      this.noProgressStreak = 0;
      if (milestone && this.trips > 0) {
        this.trips -= 1;
        if (this.trips === 0) this.firstTripAt = null;
      }
      return { loop: false, action: 'none', kind: null, count: 0, trips: this.trips, evidence: '' };
    }
    if (!fingerprint && !shape) {
      return { loop: false, action: 'none', kind: null, count: 0, trips: this.trips, evidence: '' };
    }
    this.noProgressStreak += 1;
    this.history.push({ fingerprint, shape, stateKey, label, at: this.now() });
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

    let kind = null;
    let count = 0;
    if (same >= this.sameAt) { kind = 'same-call'; count = same; }
    else if (period) { kind = 'cycle'; count = period * 2; }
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
    const action = (this.trips >= this.maxTrips || overBudget)
      ? 'stop' : this.trips === 2 ? 'skip' : 'switch';
    const what = label || shape || 'the same step';
    const evidence = {
      'same-call': `${what} ran ${count} times with nothing changed between runs`,
      cycle: `steps cycled ${what} ${count} times with nothing changed`,
      'same-shape': `${what} repeated ${count} times in different forms with no progress`,
      'state-repeat': `the workspace returned to the same state ${count} times (${what})`,
      'no-progress': `${count} steps in a row changed nothing`,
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
      'Do NOT repeat it in any form. Skip to the next unfinished part of the task and do that part a completely different way: ' +
      'write ONE file directly instead of reading around it, run the real check once and act on its exact output, or use a different tool. ' +
      focus + ' ' +
      'One more loop ends the turn incomplete with a checkpoint. If you are truly blocked, name the blocker in one line and stop.';
  }
  return `[Loop breaker] Loop detected: ${evidence}. Switch strategy now: do the next concrete thing a different way — ` +
    'write the deliverable, run the real check once and act on its result, or finish and report. ' +
    focus + ' ' +
    'Do not repeat the same read/verify/command shape again. If you are truly blocked, name the blocker in one line and stop.';
}

/** One plain screen line: what repeated, what happens next. */
export function loopPlainLine(result = {}) {
  const evidence = result.evidence || 'the same steps repeated with no progress';
  const next = result.action === 'stop'
    ? 'stopping honestly with a checkpoint instead of looping'
    : result.action === 'skip'
      ? 'skipping that approach and trying the next part a different way'
      : 'switching strategy and route';
  return `Looping: ${evidence}; ${next}.`;
}
