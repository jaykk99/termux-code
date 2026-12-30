/**
 * Live work status: can a reader tell, at a glance, whether the task
 * is working, waiting in a queue, stalled, or retrying after a
 * failure (J, 2026-12-18: "I can't tell if it's spending a very long
 * time on step one or if it's just failing or actually going
 * through")?
 *
 * One tracker per turn. The turn loop feeds it plain-work events
 * (step began, queued for a free model, model writing, tool running,
 * file landed, check result, attempt failed); the narration
 * heartbeat renders snapshotLines() in place once a second, and
 * /status prints the same snapshot on demand. No model names, no
 * queue positions, no provider plumbing on the default screen: the
 * state word carries it.
 *
 * States: working · waiting · stalled · retrying · checking ·
 * step done. "Stalled" is derived, not an event: no real progress
 * for half the stall budget means the watchdog switch is the next
 * thing that will happen, and the countdown says when.
 */
import { formatElapsed, planStepText, sanitizeNarrationText } from './narration.mjs';

const clean = (value, max = 90) => sanitizeNarrationText(value, { max });

/** Plain words for a provider failure kind (lib/provider-diagnostics). */
export function plainFailureText(kind) {
  return {
    timeout: 'timed out',
    'queue timeout': 'sat in queue too long',
    'empty reply': 'sent back nothing usable',
    'invalid tool calls': 'sent a broken tool call',
    network: 'hit a network failure',
    'auth/access': 'denied access',
    'service error': 'hit a service error',
    'queue rejected': 'had its queue job rejected',
    'worker job failed': 'had its worker job fail',
    'no eligible workers': 'has no free worker online',
    'worker status unavailable': 'could not check its workers',
    'quota/rate limit': 'is rate limited',
    'IP access block': 'blocked this connection for a bit',
    refusal: 'refused',
    stalled: 'stalled with no progress',
  }[String(kind || '')] || 'failed';
}

export function createWorkStatus({
  goal = '',
  stallMs = 90_000,
  queuedCount = null,
  now = Date.now,
} = {}) {
  const turnStartedAt = now();
  let step = 0;
  let stepBudget = 0;
  let planItems = [];
  let stepStartedAt = turnStartedAt;
  let state = 'waiting';
  let activity = 'starting the task';
  let attempt = 0;
  let lastProgressAt = turnStartedAt;
  let lastProgress = 'task started';
  let lastFailure = '';
  let routeSwitched = false;
  let finished = false;
  let planCapDeadlineAt = null;
  let checklistLines = [];

  const tracker = {
    /** A new model step begins (spent is 0-based in the loop). */
    beginStep({ step: n, budget = 0, plan = null } = {}) {
      step = Math.max(1, Number(n) || step + 1);
      if (budget > 0) stepBudget = budget;
      if (Array.isArray(plan)) planItems = plan;
      stepStartedAt = now();
      attempt = 0;
      lastFailure = '';
      routeSwitched = false;
      state = 'waiting';
      activity = 'waiting for a free model reply';
      return tracker;
    },
    setPlan(plan) {
      if (Array.isArray(plan)) planItems = plan;
      return tracker;
    },
    /** Short task list: items marked done/in progress/missing, plus checks. */
    setChecklist(lines) {
      checklistLines = Array.isArray(lines) ? lines.filter((l) => typeof l === 'string' && l.trim()) : [];
      return tracker;
    },
    /** Hard plan-step no-progress deadline (lib/plan-step-cap.mjs):
     * the countdown to skip/stop is visible, never a silent hang. */
    setPlanCapDeadline(deadlineMs) {
      planCapDeadlineAt = deadlineMs !== null && deadlineMs !== undefined && Number.isFinite(Number(deadlineMs)) ? Number(deadlineMs) : null;
      return tracker;
    },
    /** Waiting, with the plain reason: queued, asking, outage park. */
    waiting(reason, { attempt: n = null } = {}) {
      state = 'waiting';
      if (reason) activity = clean(reason);
      if (n !== null) attempt = Math.max(0, Number(n) || 0);
      return tracker;
    },
    /** Actively doing something: model writing, a tool running. */
    working(what, { checking = false } = {}) {
      state = checking ? 'checking' : 'working';
      if (what) activity = clean(what);
      return tracker;
    },
    /** Real progress landed. Resets the stall countdown. */
    progress(what) {
      lastProgressAt = now();
      if (what) lastProgress = clean(what, 110);
      routeSwitched = false;
      if (state === 'retrying' || state === 'stalled' || state === 'looping') state = 'working';
      return tracker;
    },
    /** The turn is switching to another free route after a failure. */
    switching(what = 'switching route') {
      state = 'waiting';
      routeSwitched = true;
      activity = clean(what, 90);
      return tracker;
    },
    /** Grounding verifier running: claims vs tool evidence. */
    checkingClaims(what = 'checking claims against evidence') {
      state = 'checking claims';
      activity = clean(what);
      return tracker;
    },
    /** Loop breaker tripped: what repeated, what it tries next. */
    looping(what, next = '') {
      state = 'looping';
      activity = clean(`looping: ${what || 'the same steps repeated'}${next ? `; ${next}` : ''}`, 140);
      return tracker;
    },
    /** An attempt failed; the same step retries. Plain words only. */
    failed(what, { attempt: n = null } = {}) {
      state = 'retrying';
      lastFailure = clean(what, 110) || 'that attempt failed';
      activity = `retrying the same step: ${lastFailure}`;
      if (n !== null) attempt = Math.max(0, Number(n) || 0);
      return tracker;
    },
    /** The step's tools/checks finished; next step or the report. */
    stepDone(what = '') {
      state = 'step done';
      activity = clean(what) || 'step finished, moving on';
      lastProgressAt = now();
      if (what) lastProgress = clean(what, 110);
      return tracker;
    },
    finish() {
      finished = true;
      state = 'step done';
      activity = 'task finished';
      return tracker;
    },
    snapshot() {
      const at = now();
      const idleMs = Math.max(0, at - lastProgressAt);
      const switchInMs = stallMs > 0 ? Math.max(0, stallMs - idleMs) : null;
      // Half the stall budget with no real progress: whatever the
      // last event claimed, the honest word is stalled, and the
      // countdown to the route switch is what happens next.
      const shownState = !finished && stallMs > 0 && idleMs >= stallMs / 2
        && (state === 'waiting' || state === 'working')
        ? 'stalled' : state;
      return {
        goal: clean(goal, 80),
        step, stepBudget,
        planStep: planStepText(planItems, { activity }),
        state: shownState,
        activity,
        attempt,
        stepElapsedMs: Math.max(0, at - stepStartedAt),
        totalElapsedMs: Math.max(0, at - turnStartedAt),
        lastProgress,
        lastProgressAgoMs: idleMs,
        lastFailure,
        routeSwitched,
        switchInMs,
        planCapRemainingMs: planCapDeadlineAt === null ? null : Math.max(0, planCapDeadlineAt - at),
        queued: typeof queuedCount === 'function'
          ? Math.max(0, Number(queuedCount()) || 0) : 0,
        checklistLines,
        finished,
      };
    },
    lines() {
      return workStatusLines(tracker.snapshot());
    },
    text() {
      return tracker.lines().join('\n');
    },
  };
  return tracker;
}

/**
 * The snapshot as three phone-width lines. Every fact J asked for is
 * on screen at once: step x/y, plan step, doing now, step + total
 * elapsed, last real progress and how long ago, waiting reason,
 * stall countdown, queued follow-ups.
 */
export function workStatusLines(snap = {}) {
  const stepBit = snap.step
    ? `step ${snap.step}${snap.stepBudget ? `/${snap.stepBudget}` : ''}` : 'starting';
  const head = [
    `[${snap.state || 'working'}] ${stepBit}`,
    snap.planStep && snap.planStep !== 'finishing up' ? `plan ${snap.planStep}` : '',
    `step ${formatElapsed(snap.stepElapsedMs)}`,
    `total ${formatElapsed(snap.totalElapsedMs)}`,
  ].filter(Boolean).join(' · ');
  const attemptBit = snap.attempt > 1 ? ` (attempt ${snap.attempt})` : '';
  const nowLine = `now: ${snap.activity || 'working'}${attemptBit}`
    + ` · last progress ${formatElapsed(snap.lastProgressAgoMs)} ago: ${snap.lastProgress || 'task started'}`;
  const tailBits = [];
  if (snap.state === 'stalled' && snap.switchInMs !== null && snap.switchInMs !== undefined) {
    tailBits.push(`no progress: switches route in ${Math.ceil(snap.switchInMs / 1000)}s if nothing lands`);
  } else if ((snap.state === 'waiting' || snap.state === 'working')
    && snap.switchInMs !== null && snap.switchInMs !== undefined) {
    tailBits.push(`switches route if no progress for ${Math.ceil((snap.switchInMs + (snap.lastProgressAgoMs || 0)) / 1000)}s`);
  }
  if (snap.planCapRemainingMs !== null && snap.planCapRemainingMs !== undefined) {
    tailBits.push(`plan step skips/stops in ${formatElapsed(snap.planCapRemainingMs)} if no progress`);
  }
  tailBits.push(`queued follow-ups ${snap.queued || 0}`);
  tailBits.push('/status anytime · ctrl-c to stop');
  const extra = Array.isArray(snap.checklistLines) ? snap.checklistLines : [];
  return [head, nowLine, ...extra, tailBits.join(' · ')];
}

/** Brief live display; the full status remains available on demand.
 * Clean screen (J, 2026-12-23): one plain Working/Continuing line,
 * no state brackets, no waiting-on-model, no provider words. */
export function compactWorkStatusLines(snap = {}) {
  const state = snap.state || 'working';
  const elapsedMs = Number(snap.totalElapsedMs ?? snap.stepElapsedMs ?? 0);
  const elapsed = `${Math.max(0, Math.floor((Number.isFinite(elapsedMs) ? elapsedMs : 0) / 1000))}s`;
  let note = '';
  if (snap.routeSwitched) {
    note = ' · route switched';
  } else if (state === 'stalled' && snap.switchInMs !== null && snap.switchInMs !== undefined) {
    note = ` · switch in ${Math.max(0, Math.ceil((Number(snap.switchInMs) || 0) / 1000))}s`;
  } else if (state === 'retrying') {
    note = ' · switching route';
  }
  const suffix = ` (${elapsed})${note}`;
  const fit = (line) => {
    const text = String(line);
    return text.length <= 38 ? text : `${text.slice(0, 37)}…`;
  };
  const activity = clean(snap.activity || '', 84);
  if (state === 'stalled') return [fit(`Stalled...${suffix}`)];
  if (state === 'retrying') return [fit(`Continuing...${suffix}`)];
  if (state === 'waiting' || !activity
    || /^(preparing|starting|asking|checking the queued|a free model|provider|skipping|refreshing|checking which)/i.test(activity)) {
    const base = note ? 'Working...' : 'Working on it...';
    return [fit(`${base}${suffix}`)];
  }
  const doing = activity.replace(/\s*·.*$/, '').trim();
  const tail = doing.endsWith('…') || doing.endsWith('...') ? '' : '...';
  const prefix = 'Working on ';
  const room = Math.max(6, 38 - prefix.length - suffix.length - tail.length);
  const shown = doing.length > room
    ? `${doing.slice(0, Math.max(1, room - 1)).trimEnd()}…`
    : doing;
  const end = shown.endsWith('…') || shown.endsWith('...') ? '' : tail;
  return [fit(`${prefix}${shown.charAt(0).toLowerCase()}${shown.slice(1)}${end}${suffix}`)];
}
