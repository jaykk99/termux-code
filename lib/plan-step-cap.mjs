/**
 * Hard plan-step no-progress cap (J phone, 2026-12-18: "35m45s ·
 * Still on step 1 of 4: 1. Finish").
 *
 * Why 35m on plan step 1 was possible on main through #317:
 *  - Plan step is the todo list; internal model steps only advance
 *    it when the model ticks todo_write. Dozens of internal steps
 *    can run under one plan step.
 *  - Stall watchdog switches route at 105s and resets its clock.
 *  - Provider-outage park budget is 30m and resets on any success
 *    (noteSuccess), so outage slices stack.
 *  - Loop breaker ladder decays on a milestone/write; loop-time
 *    budget is 25m and only stops at trip 2+.
 *  - Per-step ceiling is 10m per internal step, fresh each step.
 * Nothing bounded total wall clock on one plan step with no real
 * progress. This tracker does: same plan step + no real progress
 * (landed write, check passed, plan advance) for capMs = expired.
 * Outage waits, retries and route switches never reset it; only
 * real progress or advancing to a different plan step does.
 */
export const PLAN_STEP_CAP_MS = 12 * 60_000;

export function planStepCapMsFromEnv(env = process.env) {
  const raw = Number(env?.TERMUX_CODE_PLAN_STEP_CAP_MS);
  return Number.isFinite(raw) && raw >= 5_000 ? raw : PLAN_STEP_CAP_MS;
}

function currentPlanItem(items = []) {
  const list = Array.isArray(items) ? items.filter(Boolean) : [];
  if (!list.length) return null;
  const done = (item) => item.done === true || item.status === 'completed';
  let index = list.findIndex((item) => item.status === 'in_progress');
  if (index < 0) index = list.findIndex((item) => !done(item) && item.status !== 'blocked');
  if (index < 0) return null;
  const label = String(list[index].content || list[index].text || '').trim();
  return { index, total: list.length, label, key: `${index}:${label}` };
}

export function createPlanStepCap({ capMs = PLAN_STEP_CAP_MS, now = Date.now } = {}) {
  const cap = Number.isFinite(Number(capMs)) && Number(capMs) > 0 ? Number(capMs) : PLAN_STEP_CAP_MS;
  let key = null;
  let label = '';
  let index = -1;
  let total = 0;
  let sinceAt = null;
  let lastProgressAt = null;
  let skips = 0;
  return {
    get capMs() { return cap; },
    get skips() { return skips; },
    /** Observe the plan; a different current step restarts the clock. */
    notePlan(items) {
      const cur = currentPlanItem(items);
      if (!cur) { key = null; sinceAt = null; lastProgressAt = null; return null; }
      if (cur.key !== key) {
        key = cur.key; label = cur.label; index = cur.index; total = cur.total;
        sinceAt = now(); lastProgressAt = sinceAt;
      } else { total = cur.total; }
      return this.check();
    },
    /** Real progress only: landed write, check passed, plan advance. */
    noteProgress() {
      if (key !== null) lastProgressAt = now();
    },
    /**
     * Provider queue wait is outside the task clock: shift the no-progress
     * window by the wait just excluded from the build deadline.
     */
    shift(ms) {
      const delta = Math.max(0, Number(ms) || 0);
      if (!(delta > 0)) return this.check();
      if (sinceAt !== null) sinceAt += delta;
      if (lastProgressAt !== null) lastProgressAt += delta;
      return this.check();
    },
    check() {
      if (key === null || lastProgressAt === null) return null;
      const at = now();
      const ageMs = Math.max(0, at - lastProgressAt);
      return {
        key, label, index, total,
        planStep: `step ${index + 1} of ${total}${label ? `: ${label}` : ''}`,
        ageMs, capMs: cap,
        remainingMs: Math.max(0, cap - ageMs),
        deadlineMs: lastProgressAt + cap,
        expired: ageMs >= cap,
        // Half the cap gone with no progress: outage parks shrink
        // to the bounded troubled budget from here.
        troubled: ageMs >= cap / 2,
      };
    },
    /** Skip the stuck plan step once; a second expiry stops honest. */
    noteSkip() {
      skips += 1;
      key = null; sinceAt = null; lastProgressAt = null;
      return skips;
    },
  };
}
