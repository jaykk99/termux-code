/**
 * Per-step route trace and the end-of-prompt route table.
 *
 * Round 30: every model step records which route answered (or the first
 * route that failed and its real reason), the wait seconds spent on that
 * step, and each retry with its reason. The CLI prints one line per step and
 * a per-prompt table at normal verbosity, without --debug.
 */

const clean = (value, max = 180) => String(value ?? '')
  .replace(/\x1b\[[0-9;]*m/g, '')
  .replace(/[\x00-\x1f\x7f-\x9f]/g, ' ')
  .replace(/\s+/g, ' ')
  .trim()
  .slice(0, max);

const secs = (value) => {
  const n = Number(value) || 0;
  return `${n.toFixed(n >= 10 ? 1 : 2)}s`;
};

/** True when the picked route is slow enough to shrink the task slice. */
export function isSlowStep(waitSec, meanSec, thresholdSec = 20) {
  const limit = Number(thresholdSec) > 0 ? Number(thresholdSec) : 20;
  return Number(waitSec) >= limit || Number(meanSec) >= limit;
}

/** Mean step seconds for every route that answered a step. */
export function meanStepSecondsByRoute(rows = []) {
  const by = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || !row.answeredBy) continue;
    const route = clean(row.answeredBy, 120);
    const wait = Number(row.waitSec) || 0;
    const rec = by.get(route) || { route, steps: 0, totalSec: 0 };
    rec.steps += 1;
    rec.totalSec += wait;
    by.set(route, rec);
  }
  return [...by.values()].map((rec) => ({
    route: rec.route,
    steps: rec.steps,
    totalSec: Number(rec.totalSec.toFixed(2)),
    meanSec: Number((rec.totalSec / Math.max(1, rec.steps)).toFixed(2)),
  }));
}

/** One plain line for one started step. */
export function formatStepRouteLine(row = {}) {
  const step = row.step ?? '?';
  const wait = `wait ${secs(row.waitSec)}`;
  let line;
  if (row.answeredBy) {
    line = `[route] step ${step}: answered by ${clean(row.answeredBy, 100)} · ${wait}`;
    if (row.firstFailure?.route) {
      line += ` · first failed ${clean(row.firstFailure.route, 100)} — ${clean(row.firstFailure.reason || 'failed', 140)}`;
    }
  } else {
    const failed = row.firstFailure || {};
    line = `[route] step ${step}: failed ${clean(failed.route || 'no route', 100)} — ${clean(failed.reason || 'no route answered', 160)} · ${wait}`;
  }
  const retries = Array.isArray(row.retries) ? row.retries.filter(Boolean) : [];
  if (retries.length) {
    const bits = retries.slice(0, 3).map((r) => `${clean(r.route || 'route', 80)} — ${clean(r.reason || 'retry', 100)}${Number(r.delayMs) > 0 ? ` (${secs(Number(r.delayMs) / 1000)})` : ''}`);
    line += ` · retries: ${bits.join('; ')}${retries.length > 3 ? ` (+${retries.length - 3} more)` : ''}`;
  }
  return line;
}

/** Per-prompt route table lines, printed at normal verbosity. */
export function routeTableLines(rows = []) {
  const list = (Array.isArray(rows) ? rows : []).filter(Boolean);
  if (!list.length) return [];
  const lines = ['Route table:'];
  lines.push('  step | result | route or first failure | wait | retries');
  for (const row of list) {
    const retries = Array.isArray(row.retries) ? row.retries.length : 0;
    const wait = secs(row.waitSec);
    if (row.answeredBy) {
      const first = row.firstFailure?.route
        ? `first failed ${clean(row.firstFailure.route, 90)} — ${clean(row.firstFailure.reason || 'failed', 120)}`
        : 'no failed route';
      lines.push(`  ${row.step ?? '?'} | answered by ${clean(row.answeredBy, 90)} | ${first} | ${wait} | ${retries}`);
    } else {
      const failed = row.firstFailure || {};
      lines.push(`  ${row.step ?? '?'} | failed | ${clean(failed.route || 'no route', 90)} — ${clean(failed.reason || 'no route answered', 120)} | ${wait} | ${retries}`);
    }
    for (const r of Array.isArray(row.retries) ? row.retries : []) {
      if (!r) continue;
      lines.push(`       retry: ${clean(r.route || 'route', 80)} — ${clean(r.reason || 'retry', 120)}${Number(r.delayMs) > 0 ? ` · waited ${secs(Number(r.delayMs) / 1000)}` : ' · no wait'}`);
    }
  }
  const means = meanStepSecondsByRoute(list);
  if (means.length) {
    lines.push(`  mean step seconds by route: ${means.map((m) => `${m.route} ${secs(m.meanSec)} (${m.steps} step${m.steps === 1 ? '' : 's'})`).join(' · ')}`);
  }
  return lines;
}

/** The plain plan line when a slow picked route shrinks the task slice. */
export function slowSlicePlanLine({ route, meanSec, sliceSteps = 8 } = {}) {
  return `Plan: slice shrunk to ${sliceSteps} core steps (source + tests first, README last, then verify) because picked route ${clean(route || 'route', 80)} is slow (mean ${Number(meanSec).toFixed(1)}s/step).`;
}

/** True when a step row shows the picked route is slow. */
export function slowSliceReason(rows = [], row = {}, thresholdSec = 20) {
  if (!row?.answeredBy) return null;
  const means = meanStepSecondsByRoute(rows);
  const hit = means.find((m) => m.route === clean(row.answeredBy, 120));
  const meanSec = hit?.meanSec ?? row.waitSec;
  if (!isSlowStep(row.waitSec, meanSec, thresholdSec)) return null;
  return {
    route: clean(row.answeredBy, 120),
    meanSec: Number(Number(meanSec).toFixed(2)),
    lastStepSec: Number(Number(row.waitSec).toFixed(2)),
  };
}
