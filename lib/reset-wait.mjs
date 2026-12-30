/**
 * Round 35 --wait-for-reset helpers.
 *
 * The free routes reset at 00:00 UTC. The wait target is the next 00:00 UTC
 * plus a random jitter from 0 to 5 minutes, so a retry does not stampede the
 * reset. The wait is outside the 1800s build wall.
 */

export const RESET_JITTER_MAX_MS = 5 * 60_000;
export const RESET_DAY_MS = 24 * 60 * 60_000;

/** Next reset time: next 00:00 UTC plus a jitter of 0..5 minutes. */
export function nextUtcReset(nowMs = Date.now(), { random = Math.random, jitterMs = null } = {}) {
  const now = Number(nowMs);
  const d = new Date(now);
  const todayMidnight = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 0, 0, 0, 0);
  const baseAt = now === todayMidnight ? todayMidnight : todayMidnight + RESET_DAY_MS;
  let jitter;
  if (jitterMs !== null && jitterMs !== undefined && Number.isFinite(Number(jitterMs))) {
    jitter = Math.max(0, Math.min(RESET_JITTER_MAX_MS, Math.round(Number(jitterMs))));
  } else {
    const r = Math.max(0, Math.min(0.999999999, Number(random()) || 0));
    jitter = Math.floor(r * (RESET_JITTER_MAX_MS + 1));
  }
  const targetAt = baseAt + jitter;
  return {
    baseAt,
    targetAt,
    jitterMs: jitter,
    waitMs: Math.max(0, targetAt - now),
    resetIso: new Date(baseAt).toISOString(),
    targetIso: new Date(targetAt).toISOString(),
  };
}

/** One line with the reset time, jitter and wait duration. */
export function resetWaitLine(plan = {}) {
  const jitterSec = Math.round((Number(plan.jitterMs) || 0) / 1000);
  const waitSec = Math.max(0, Math.ceil((Number(plan.waitMs) || 0) / 1000));
  const waitMin = Math.round(waitSec / 60);
  return `Reset time: ${plan.targetIso} (00:00 UTC ${plan.resetIso} + ${jitterSec}s jitter). Wait: ${waitSec}s (${waitMin} min).`;
}

/** Sleep until the next reset target; returns the plan. Inject sleep in tests. */
export async function waitForReset({
  now = Date.now,
  random = Math.random,
  jitterMs = null,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  onLine = null,
} = {}) {
  const plan = nextUtcReset(typeof now === 'function' ? now() : now, { random, jitterMs });
  if (typeof onLine === 'function') onLine(resetWaitLine(plan));
  if (plan.waitMs > 0) await sleep(plan.waitMs);
  return plan;
}
