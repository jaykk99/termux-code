/**
 * Single ETA policy for every queue decision (2026-12-24 unify).
 * Before: idle was 30 in models, 15 flagship, 10 long-form hedge,
 * busy skip 120 race / 1800 sequential / 60 comments, attempt
 * deadline eta+30 cap150, stall eta+60/120 cap300, each parsing
 * eta differently (null/true/negative read as idle 0 in places).
 * One table now; callers name the decision, not a magic number.
 * Unknown eta is never idle and never busy: it hedges at base,
 * waits the unknown deadline, and does not skip pre-submit.
 */
export const ETA_IDLE_SECONDS = 30;        // queue short: order decides
export const ETA_FLAGSHIP_IDLE_SECONDS = 15; // planner/reviewer strict
export const ETA_HEDGE_NOW_SECONDS = 90;   // hedge immediately
export const ETA_HEDGE_FAST_SECONDS = 30;  // hedge at 5s
export const ETA_HEDGE_SLOW_SECONDS = 10;  // near-idle: hedge late
export const ETA_RACE_BUSY_SECONDS = 120;  // racer queue eats step
export const ETA_SEQUENTIAL_MAX_SECONDS = 1800; // extreme/stalled only
export const ETA_WARM_SECONDS = 300;
export const ETA_MAX_QUEUED = 25000;
export const ETA_PROMOTE_MAX_SECONDS = 600; // all-busy race promotion cap

/** Unknown eta stays unknown: null/''/boolean/non-finite/negative -> null. */
export function numEta(v) {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}
export const etaOf = (model) => numEta(model?.eta);
export const isIdleEta = (eta, limit = ETA_IDLE_SECONDS) => {
  const n = numEta(eta);
  return n !== null && n <= limit;
};

/** Hedge delay from first route eta: busy queue hedges sooner. */
export function hedgeDelayForEta(eta, baseMs = 15_000) {
  const n = numEta(eta);
  if (n === null) return baseMs;
  if (n > ETA_HEDGE_NOW_SECONDS) return 0;
  if (n > ETA_HEDGE_FAST_SECONDS) return Math.min(baseMs, 5_000);
  if (n <= ETA_HEDGE_SLOW_SECONDS) return Math.max(baseMs, 20_000);
  return baseMs;
}

/**
 * Per-attempt deadline: known eta waits eta+30 capped by chunk
 * budget; unknown waits 75s. Never below 5s, never past remaining.
 */
export function attemptDeadlineForEta(eta, remainingMs = Infinity) {
  const n = numEta(eta);
  const base = n === null ? 75_000
    : Math.min(150_000, Math.max(30_000, (n + 30) * 1000));
  return Math.max(0, Math.min(base, remainingMs)); // never overshoot remaining
}

/**
 * Stall window from eta: queue + buffered generation. Flagship /
 * 100B+ get eta+120 (floor 180 for 100B), Horde eta+60, cap 300s,
 * never below configured. Unknown eta = configured, not idle math.
 */
export function stallMsForEta(eta, { configured = 60_000, flagship = false, big = false, horde = false } = {}) {
  const n = numEta(eta);
  const etaMs = n === null ? 0 : n * 1000;
  if (flagship) return Math.min(60_000, Math.max(Math.min(configured,60_000), Math.min(etaMs + 120_000,60_000)));
  if (big) return 60_000;
  if (horde && n !== null && n > 0) return Math.min(60_000, Math.max(Math.min(configured,60_000), Math.min(etaMs + 60_000,60_000)));
  return Math.min(configured, 60_000);
}

export function etaBucket(eta) {
  const n = numEta(eta);
  if (n === null) return Infinity;
  if (n <= ETA_IDLE_SECONDS) return 0;
  if (n <= ETA_WARM_SECONDS) return 1;
  return n;
}
