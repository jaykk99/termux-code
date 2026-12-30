/**
 * Wall-clock budget for builds.
 *
 * A build run must stop asking the model for work before an external timer
 * kills it mid-spin. The budget is checked before every model/tool step, and
 * its deadline aborts an in-flight completion and any outage wait. An explicit
 * --build-budget <seconds> or TERMUX_CODE_BUILD_BUDGET_MS wins; detected big
 * builds get the default budget so plain massive requests are bounded too.
 */

export const BUILD_BUDGET_DEFAULT_MS = 420_000;
// Round 27: keyless runs use 13 minutes of real wall clock (not paused while
// a provider call waits), leaving 3 minutes inside a `timeout 960` wrapper
// so the app prints its own budget line and exits before the outer timeout.
// --run-budget/--build-budget/--budget-ms and TERMUX_CODE_BUILD_BUDGET_MS
// override it.
export const KEYLESS_RUN_BUDGET_DEFAULT_MS = 780_000;
// Per-step provider wait default stays 300s (resolveTimeouts.providerWaitMs);
// round 25 used 110s and cut off routes that needed longer. --provider-wait
// and TERMUX_CODE_PROVIDER_WAIT_MS override it.
export const KEYLESS_STEP_WAIT_DEFAULT_MS = 300_000;
// A huge prompt (for example 102,550 chars staged on disk) needs many bounded
// section reads and several model steps. Give it 30 minutes by default, with
// the same 3,600-second ceiling; --build-budget or the env var still wins.
export const BUILD_BUDGET_HUGE_DEFAULT_MS = 1_800_000;
export const BUILD_BUDGET_MAX_MS = 3_600_000;
export const HUGE_INPUT_CHARS = 12_000;
// Fixed slice of every prompt budget kept for the independent proof run:
// model calls stop early and the finish/project checks run on the real files.
export const PROOF_RESERVE_MS = 180_000;
export function proofReserveMsFor(budgetMs, env = process.env) {
  const budget = Number(budgetMs);
  if (!Number.isFinite(budget) || budget <= 0) return 0;
  const override = Number(env?.TERMUX_CODE_PROOF_RESERVE_MS);
  if (Number.isFinite(override) && override >= 0) return Math.min(Math.round(override), budget);
  const fraction = budget >= 600_000 ? 0.25 : 0.15;
  return Math.min(PROOF_RESERVE_MS, Math.floor(budget * fraction));
}

export function resolveBuildBudgetMs({ ms = null, seconds = null, env = process.env, bigBuild = false, hugeInput = false, chars = 0, keyless = false } = {}) {
  if (ms !== null && ms !== undefined) {
    const n = Number(ms);
    if (Number.isFinite(n) && n > 0) return Math.min(BUILD_BUDGET_MAX_MS, Math.round(n));
  }
  if (seconds !== null && seconds !== undefined) {
    const n = Number(seconds);
    if (Number.isFinite(n) && n > 0) return Math.min(BUILD_BUDGET_MAX_MS, Math.round(n * 1000));
  }
  const raw = env?.TERMUX_CODE_BUILD_BUDGET_MS;
  if (raw !== undefined && raw !== '') {
    const n = Number(raw);
    if (Number.isFinite(n) && n > 0) return Math.min(BUILD_BUDGET_MAX_MS, Math.round(n));
  }
  if (hugeInput || Number(chars) >= HUGE_INPUT_CHARS) return BUILD_BUDGET_HUGE_DEFAULT_MS;
  if (keyless) return KEYLESS_RUN_BUDGET_DEFAULT_MS;
  return bigBuild ? BUILD_BUDGET_DEFAULT_MS : null;
}

/** Clamp one provider call's wait/step ceiling to the remaining build budget. */
export function waitForBuildBudget({ providerWaitMs, stepCeilingMs = null, deadlineMs = null, now = Date.now(), minMs = 1000 } = {}) {
  if (!Number.isFinite(deadlineMs)) {
    return { ms: providerWaitMs, ceilingMs: stepCeilingMs, remainingMs: null };
  }
  const remainingMs = Math.max(minMs, Math.round(deadlineMs - now));
  const ms = Math.min(providerWaitMs, remainingMs);
  const ceilingMs = stepCeilingMs ? Math.min(stepCeilingMs, remainingMs) : remainingMs;
  return { ms, ceilingMs, remainingMs };
}

export function buildBudgetLabel(ms) {
  const m = Number(ms);
  if (!Number.isFinite(m) || m <= 0) return '';
  const totalSec = Math.round(m / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return sec ? `${min}m${sec}s` : `${min}m`;
}

/**
 * Provider queue wait is not task time. Shift a wall-clock deadline forward
 * by the wait just spent so the build budget pauses while the provider call
 * or queue wait runs, then resumes with the same remaining task time.
 */
export function shiftDeadlineForProviderWait(deadlineMs, waitMs) {
  if (!Number.isFinite(deadlineMs)) return deadlineMs;
  const wait = Math.round(Number(waitMs) || 0);
  if (!(wait > 0)) return deadlineMs;
  return deadlineMs + wait;
}
