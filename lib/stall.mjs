/**
 * Stall watchdog: a route that makes no progress is stuck, switch.
 *
 * Live failure class (J, 2026-12-17): phone sat "thinking" 20 minutes;
 * a research run on main hit a 1200s external timeout with steps
 * re-verifying the same file, and a job-tracker run that did finish
 * took 22 minutes. Audit of why nothing stopped it sooner:
 *
 *   - Per-route budget was firstTokenMs (180s) of pure wall clock.
 *     A Horde queue poll reporting the same position forever, a
 *     buffered provider sending nothing, and a stream trickling one
 *     token a minute all looked identical to it until 180s.
 *   - Horde pollHordeJob extended its deadline +240s the moment a
 *     worker started processing, resetting the clock mid-wait.
 *   - The chain cap (providerWaitMs 300s) was cleared entirely by
 *     the first output byte, so a step had no hard ceiling at all.
 *   - Chain re-walks (2, while elapsed < 120s) plus outage survival
 *     (30m budget, 24 cycles, each cycle a fresh up-to-300s walk,
 *     clock reset by any success) stacked waits across steps: every
 *     step got a fresh 300s chain and a fresh outage clock, so 19
 *     slow steps never tripped any single bound.
 *   - The wait line reset its elapsed clock every step ([wait] 1s
 *     over and over in the log) and never said when a switch would
 *     happen, so a stuck turn and a working turn looked the same.
 *   - The repeat guard exempts bash and keys on exact targets, so
 *     varied verify commands against one file looped freely.
 *
 * This module is the missing layer, deliberately small:
 *
 *   startStallBudget — one route attempt. Two timers: an idle timer
 *     (stallMs, default 105s) that only REAL progress resets — a
 *     token, a tool delta, a deliverable landing — and a hard ceiling
 *     timer that nothing resets. Queue polling NEVER resets it: live
 *     2026-12-17 a Horde queue position dropping one step at a time
 *     kept resetting the idle clock, so the default 105s switch was
 *     never observed and one step waited 3m+. A queue is waiting,
 *     however politely it moves. Either firing aborts the attempt; the caller
 *     checkpoints first (onStall), narrates once, and the walk
 *     resumes the SAME step on the next route.
 *   LoopDetector — repeated thinking/tool steps with no write or
 *     check progress between them. Three same-shape steps (tool +
 *     target, exact args ignored, so varied verify commands on one
 *     file count) means switch strategy: escalate route, tell the
 *     model to change approach, narrate once.
 *
 * Venice guest is exempt from the idle timer at the call site: it is
 * one buffered browser session with no progress signals, and killing
 * it mid-reply spends its ~8/day cap for nothing. Its hard ceiling
 * still applies.
 */

export const DEFAULT_STALL_MS = 90_000;
/** Absolute cap for one model step, output flowing or not. */
export const DEFAULT_STEP_CEILING_MS = 360_000;

export class StallError extends Error {
  constructor({ stallMs, ceilingMs, idleMs, routeLabel = 'route', ceiling = false, model = null, jobId = null, phase = null, processing = false } = {}) {
    const waitMs = idleMs ?? stallMs;
    const modelNote = model ? ` (${model})` : '';
    const jobNote = jobId ? ` job_id=${jobId}` : '';
    super(ceiling
      ? `Route ceiling timeout: ${routeLabel}${modelNote}${jobNote} hit the hard per-step ceiling (${Math.round(ceilingMs / 1000)}s); switching route.`
      : `Stalled: no token or tool progress from ${routeLabel}${modelNote}${jobNote} for ${Math.round(waitMs / 1000)}s. Checkpoint saved, switching route and resuming the same step automatically.`);
    this.name = 'StallError';
    this.stalled = !ceiling;
    this.ceiling = ceiling === true;
    this.routeTimeout = true;
    this.idleMs = waitMs;
    this.waitMs = waitMs;
    this.stallMs = stallMs;
    this.ceilingMs = ceilingMs;
    this.model = model || routeLabel;
    this.jobId = jobId || null;
    this.phase = phase || null;
    this.processing = processing === true;
  }
}

/**
 * Is this provider-status update real progress? Never. Queue position
 * dropping, wait_time counting down, a worker starting to process,
 * submitted/resubmitted/resuming — all of it is still waiting for the
 * first token. Live 2026-12-17: position 8 -> 7 -> 6 polls each reset
 * the 105s idle timer, so the stall switch never fired and a step sat
 * 3m+ in queue. Only tokens, tool deltas and deliverables reset the
 * idle clock (noteProgress). The job stays queued server-side when
 * the switch fires, so the resume pass can still collect it.
 */
export function queueStatusIsProgress(prev, info) {
  void prev; void info;
  return false;
}

/**
 * Start one attempt's stall budget. Returns
 * { signal, timeout, noteProgress, noteQueueStatus, done, state }:
 *
 *   signal   — aborts on stall, ceiling, or parent abort.
 *   timeout  — promise rejecting with StallError; race the attempt
 *              against it (a completion closure that ignores the
 *              signal still loses the race).
 *   noteProgress(kind) — token/tool/deliverable progress; resets ONLY
 *              the idle timer, never the ceiling. Any other kind
 *              (queue, status, heartbeat) is ignored.
 *   noteQueueStatus(info) — provider status; recorded for display,
 *              never resets the idle timer.
 *   done()   — clear timers once the attempt settles.
 *
 * onStall(err) runs BEFORE the abort fires, exactly once, so the
 * caller can checkpoint and narrate "stuck on X, switching" while
 * the step state is still the pre-cancel state.
 */
export function startStallBudget({
  stallMs = DEFAULT_STALL_MS,
  generationMs = null,
  maxProcessingExtensions = 4,
  ceilingMs = null,
  parentSignal = null,
  routeLabel = 'route',
  model = null,
  phase = null,
  jobIdFor = null,
  onStall = null,
  queueWaitForMoves = false,
  now = Date.now,
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
} = {}) {
  const ctl = new AbortController();
  const startedAt = now();
  let lastProgressAt = startedAt;
  let lastQueueStatus = null;
  let generationExtended = false;
  let processingExtensions = 0;
  let processingActive = false;
  let lastProcessingReportAt = 0;
  const maxExtensions = Math.max(0, Math.floor(Number(maxProcessingExtensions)) || 0);
  const grantMs = generationMs > 0 ? generationMs : Math.min(300_000, Math.max(stallMs * 2, 240_000));
  let fired = null;
  let idleTimer = null;
  let ceilingTimer = null;
  let rejectTimeout;
  const timeout = new Promise((_, reject) => { rejectTimeout = reject; });
  // Only ever raced; a late fire after the race settled must not
  // surface as an unhandled rejection.
  timeout.catch(() => {});

  const fire = (ceiling) => {
    if (fired) return;
    let jobId = null;
    try { jobId = typeof jobIdFor === 'function' ? jobIdFor() : jobIdFor; } catch { /* diagnostics only */ }
    const err = new StallError({
      stallMs, ceilingMs, routeLabel, ceiling,
      idleMs: now() - lastProgressAt,
      model, jobId, phase, processing: processingActive,
    });
    fired = err;
    try { onStall?.(err); } catch { /* checkpoint/narration must not block the switch */ }
    ctl.abort(err);
    rejectTimeout(err);
  };
  // When the idle timer expires, a route that reports processing and has
  // kept reporting gets bounded repeated extensions. Every extension is
  // counted; once maxProcessingExtensions is spent, or reports stopped, the
  // route switches. Busy is not broken.
  const idleExpired = () => {
    if (fired) return;
    const reportingRecently = processingActive && lastProcessingReportAt > 0 &&
      (now() - lastProcessingReportAt) <= Math.max(5_000, Math.min(grantMs / 2, 30_000));
    if (reportingRecently && processingExtensions < maxExtensions) {
      processingExtensions += 1;
      lastProgressAt = now();
      if (idleTimer !== null) clearTimeoutFn(idleTimer);
      idleTimer = setTimeoutFn(idleExpired, grantMs);
      return;
    }
    fire(false);
  };
  const armIdle = (ms = stallMs) => {
    if (!(stallMs > 0)) return;
    if (idleTimer !== null) clearTimeoutFn(idleTimer);
    // NOT unref'd: a hanging route may be the only pending handle,
    // and the watchdog must hold the process until it can switch
    // (CI: event loop resolved with the walk still pending).
    idleTimer = setTimeoutFn(() => (ms === grantMs ? idleExpired() : fire(false)), ms);
  };
  const onParentAbort = () => ctl.abort(parentSignal?.reason);
  parentSignal?.addEventListener?.('abort', onParentAbort, { once: true });
  armIdle();
  if (ceilingMs > 0) {
    ceilingTimer = setTimeoutFn(() => fire(true), ceilingMs);
  }
  return {
    signal: ctl.signal,
    timeout,
    noteProgress(kind = 'token') {
      if (fired) return false;
      // Only real output resets the idle clock. A caller passing a
      // queue/status/heartbeat kind gets no reset, however often it
      // polls — that reset was the live 3m+ queue wait.
      if (!['token', 'tool', 'deliverable'].includes(kind)) return false;
      lastProgressAt = now();
      armIdle();
      return true;
    },
    noteQueueStatus(info) {
      const prev = lastQueueStatus;
      if (info && typeof info === 'object') lastQueueStatus = info;
      // A worker PROCESSING is generation, not queue: Horde replies
      // are buffered, so no token can arrive until it finishes, and
      // a 100B+ generation can run minutes. A route that keeps reporting
      // processing gets bounded repeated extensions (maxProcessingExtensions)
      // instead of one extension and a false stall switch.
      if (info?.processing === true) {
        processingActive = true;
        lastProcessingReportAt = now();
      } else if (info && info.status && info.status !== 'processing') {
        // Explicit queued/submitted status means generation stopped.
        processingActive = false;
      }
      if (!fired && !generationExtended && info?.processing === true && stallMs > 0) {
        generationExtended = true;
        processingExtensions = Math.min(1, maxExtensions);
        if (idleTimer !== null) clearTimeoutFn(idleTimer);
        idleTimer = setTimeoutFn(() => idleExpired(), grantMs);
        lastProgressAt = now();
        return true;
      }
      // Horde queued-job wait (2026-12-21): while the queue is moving
      // (position or wait estimate improving) keep waiting in the queue
      // state instead of cutting the model off at the 105s/180s window.
      // Static queues still stall and move on; the route ceiling caps it.
      if (!fired && queueWaitForMoves && info && !info.processing && stallMs > 0) {
        const pos = Number(info.queuePosition);
        const wait = Number(info.waitSeconds);
        const prevPos = Number(prev?.queuePosition);
        const prevWait = Number(prev?.waitSeconds);
        const moved = info.moving === true ||
          (Number.isFinite(pos) && Number.isFinite(prevPos) && pos < prevPos) ||
          (Number.isFinite(wait) && Number.isFinite(prevWait) && wait < prevWait);
        if (moved) {
          lastProgressAt = now();
          armIdle(stallMs);
          return true;
        }
      }
      return false;
    },
    done() {
      if (idleTimer !== null) clearTimeoutFn(idleTimer);
      if (ceilingTimer !== null) clearTimeoutFn(ceilingTimer);
      idleTimer = null;
      ceilingTimer = null;
      parentSignal?.removeEventListener?.('abort', onParentAbort);
    },
    state: () => ({
      startedAt,
      lastProgressAt,
      idleMs: now() - lastProgressAt,
      elapsedMs: now() - startedAt,
      switchInMs: stallMs > 0 ? Math.max(0, stallMs - (now() - lastProgressAt)) : null,
      processing: processingActive,
      processingExtensions,
      maxProcessingExtensions: maxExtensions,
      fired,
    }),
  };
}

/** The one line shown when a route is abandoned as stuck. */
export function stallNarrationLine({ routeLabel = 'that route', idleMs = DEFAULT_STALL_MS, jobId = null, processing = false } = {}) {
  const secs = Math.max(1, Math.round(idleMs / 1000));
  const where = `${routeLabel}${jobId ? ` job_id=${jobId}` : ''}`;
  // Calm line: busy is not broken. Never say "Stuck on".
  return processing
    ? `Still waiting on ${where} — the provider reported processing after ${secs}s with no new output; checkpoint saved, switched route and resuming the same step`
    : `No new output from ${where} after ${secs}s; checkpoint saved, switching route and resuming the same step`;
}

// Exemption is by polling ACTION, not tool name: process start,
// recon start_scan, checkpoint restore/create and todo churn are
// ordinary steps the breaker must see. Only waiting on a job
// (list/logs/status/findings) is exempt, and only within budget.
const LOOP_EXEMPT_ACTIONS = {
  process: new Set(['list', 'logs', 'status']),
  recon_anything: new Set(['scan_status', 'findings', 'list_scans']),
  checkpoint: new Set(['list']),
};
export function isLoopExemptCall(name, args = {}) {
  // todo_write is exempt but budgeted (ExemptStepBudget) and owned
  // by todo-churn/module-ceiling guards; breaker-visible todo steps
  // stopped big-build module salvage before its ceiling fired.
  if (name === 'todo_write' || name === 'todo') return true;
  const actions = LOOP_EXEMPT_ACTIONS[name];
  if (!actions) return false;
  return actions.has(String(args?.action || '').toLowerCase());
}

/**
 * Budget for loop-exempt steps. Polling a process/recon job, todo
 * churn and checkpoint calls are waiting, not looping — up to a
 * point. Exempt forever meant a model could poll status for the
 * whole 200-step budget and no guard ever fired. Consecutive
 * exempt-only steps cap at 10, total exempt steps since the last
 * milestone cap at 40 (alternating poll/token-work cannot farm
 * the consecutive cap). Real progress resets the consecutive run;
 * only a milestone (check passed / part done) resets the total.
 * Over budget, the caller feeds the step to the loop breaker as
 * an ordinary repeated step.
 */
export class ExemptStepBudget {
  constructor({ consecutiveLimit = 10, totalLimit = 40 } = {}) {
    this.consecutiveLimit = Math.max(2, consecutiveLimit);
    this.totalLimit = Math.max(this.consecutiveLimit, totalLimit);
    this.consecutive = 0;
    this.total = 0;
  }

  note({ exemptOnly = false, progressed = false, milestone = false } = {}) {
    if (milestone) { this.consecutive = 0; this.total = 0; }
    else if (progressed) this.consecutive = 0;
    if (!exemptOnly) {
      if (!progressed && !milestone) this.consecutive = 0;
      return { over: false, consecutive: this.consecutive, total: this.total };
    }
    this.consecutive += 1;
    this.total += 1;
    return {
      over: this.consecutive > this.consecutiveLimit || this.total > this.totalLimit,
      consecutive: this.consecutive,
      total: this.total,
    };
  }
}

/**
 * Shape of one model step for loop detection: tool names + targets,
 * exact arguments ignored. Varied bash verify commands against the
 * same file are the same shape; reads of different files are not.
 * No tool calls: the reply's opening words, so repeated identical
 * thinking counts too. Returns null for exempt-only steps (polling
 * a process or recon job is waiting, not looping).
 */
export function stepSignature(calls, replyText = '') {
  const list = Array.isArray(calls) ? calls.filter((c) => c && !isLoopExemptCall(c.name, c.args)) : [];
  if (!list.length) {
    if (Array.isArray(calls) && calls.length) return null;
    const head = String(replyText ?? '').replace(/\s+/g, ' ').trim().slice(0, 120).toLowerCase();
    return head ? `text:${head}` : null;
  }
  return list.map((call) => {
    const a = call.args ?? {};
    let target = a.path ?? a.file ?? a.url ?? a.query ?? a.pattern ?? null;
    if (!target && typeof a.command === 'string') {
      // First filename-looking token: `node -e "...research.md..."`
      // and `cat research.md` are the same verify loop.
      target = a.command.match(/[\w./-]+\.[a-z0-9]{1,8}\b/i)?.[0] ?? a.command.trim().split(/\s+/).slice(0, 2).join(' ');
    }
    return `${call.name}@${String(target ?? '').toLowerCase().replace(/^\.\//, '')}`;
  }).sort().join('|');
}

/**
 * Repeated same-shape steps with no progress (write / check / changed
 * files) between them. note() returns { loop, count, signature } —
 * loop fires once at `holdAt`, then the counter resets so a strategy
 * switch gets its own three steps before firing again. Any progress
 * resets everything: debugging after an edit is not a loop.
 */
export class LoopDetector {
  constructor({ holdAt = 3 } = {}) {
    this.holdAt = Math.max(2, holdAt);
    this.signature = null;
    this.count = 0;
    this.fires = 0;
  }

  note({ signature = null, progressed = false } = {}) {
    if (progressed || !signature) {
      this.signature = null;
      this.count = 0;
      return { loop: false, count: 0, signature };
    }
    if (signature === this.signature) this.count += 1;
    else { this.signature = signature; this.count = 1; }
    if (this.count >= this.holdAt) {
      const count = this.count;
      this.fires += 1;
      this.signature = null;
      this.count = 0;
      return { loop: true, count, signature };
    }
    return { loop: false, count: this.count, signature };
  }
}

/** Message handed to the model when the loop detector fires. */
export function loopSwitchNote(count) {
  return `[Stall guard] The last ${count} steps were the same shape with no file written and no check progress between them, so that approach is stuck. Switch strategy now: do the next concrete thing a different way — write the deliverable, run the real check once and act on its result, or finish and report. Do not repeat the same verification/read/command shape again. If you are truly blocked, name the blocker in one line and stop.`;
}
