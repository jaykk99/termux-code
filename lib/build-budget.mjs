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
export const BUILD_BUDGET_MAX_MS = 3_600_000;

export function resolveBuildBudgetMs({ seconds = null, env = process.env, bigBuild = false } = {}) {
  if (seconds !== null && seconds !== undefined) {
    const n = Number(seconds);
    if (Number.isFinite(n) && n > 0) return Math.min(BUILD_BUDGET_MAX_MS, Math.round(n * 1000));
  }
  const raw = env?.TERMUX_CODE_BUILD_BUDGET_MS;
  if (raw !== undefined && raw !== '') {
    const n = Number(raw);
    if (Number.isFinite(n) && n > 0) return Math.min(BUILD_BUDGET_MAX_MS, Math.round(n));
  }
  return bigBuild ? BUILD_BUDGET_DEFAULT_MS : null;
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
