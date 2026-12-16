/**
 * End-of-task summary: what the run actually did, in plain language.
 *
 * Rendered only from observed runtime facts the CLI recorded itself —
 * files a write tool reported writing, checks whose exit status was
 * seen, the plan state, and the conclusion reason. Never from model
 * claims: a model saying "done" is not evidence anything happened
 * (live 2026-12-11: runs ended with no word on what was done, so the
 * user could not tell finished work from a silent stop).
 */
import { turnOutcome } from './turn-outcome.mjs';

const FILE_ACTIONS = ['created', 'wrote', 'edited', 'moved', 'deleted', 'changed'];
const ACTION_LABEL = {
  created: 'Created',
  wrote: 'Wrote',
  edited: 'Edited',
  moved: 'Moved',
  deleted: 'Deleted',
  changed: 'Changed',
};
// Once a file is created this turn, a later edit does not un-create it;
// a delete after a write is the final truth about the file.
const ACTION_RANK = { changed: 0, wrote: 1, edited: 2, moved: 3, created: 4, deleted: 5 };

const clean = (value, max = 160) => String(value ?? '')
  .replace(/\x1b\[[0-9;]*m/g, '')
  .replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ' ')
  .replace(/\s+/g, ' ')
  .trim()
  .slice(0, max);

/** Record one file a write tool reported touching. Mutates `files`. */
export function recordSummaryFile(files, path, action = 'changed', detail = '') {
  const name = clean(path);
  if (!name || !Array.isArray(files)) return files;
  const kind = FILE_ACTIONS.includes(action) ? action : 'changed';
  const existing = files.find((f) => f.path === name);
  if (existing) {
    if (ACTION_RANK[kind] >= ACTION_RANK[existing.action]) existing.action = kind;
    if (detail) existing.detail = clean(detail, 40);
  } else {
    files.push({ path: name, action: kind, detail: clean(detail, 40) });
  }
  return files;
}

/** Record one check whose result was observed. Latest result wins. */
export function recordSummaryCheck(checks, command, status) {
  const name = clean(command, 120);
  if (!name || !Array.isArray(checks) || !['passed', 'failed', 'timed_out', 'runner_error', 'stale'].includes(status)) {
    return checks;
  }
  const existing = checks.find((c) => c.command === name);
  if (existing) existing.status = status;
  else checks.push({ command: name, status });
  return checks;
}

/**
 * A later edit invalidates every check that passed before it: the pass
 * covered the old bytes, not the new ones. Mark passed checks stale so
 * the summary says "needs rerun" instead of claiming a pass the current
 * files never earned. Failures stay failures. Mutates `checks`.
 */
export function staleSummaryChecks(checks) {
  if (!Array.isArray(checks)) return checks;
  for (const check of checks) {
    if (check && check.status === 'passed') check.status = 'stale';
  }
  return checks;
}

function fileLine(label, entries, cap) {
  const shown = entries.slice(0, cap)
    .map((f) => f.path + (f.detail ? ` (${f.detail})` : ''))
    .join(', ');
  const more = entries.length > cap ? ` (+${entries.length - cap} more)` : '';
  return `${label}: ${shown}${more}`;
}

const RESULT_PREFIX = {
  verified: 'Done',
  answered: 'Done',
  unverified: 'Done, unverified',
  blocked: 'Blocked',
  interrupted: 'Stopped',
  awaiting_input: 'Waiting',
};

/**
 * The summary lines, or [] when there is nothing to report (a plain
 * chat answer with no files, checks or plan — the answer itself is
 * the whole story there).
 */
export function taskSummaryLines(metrics = {}, { verifyCommand = null } = {}) {
  const outcome = turnOutcome(metrics);
  const files = Array.isArray(metrics.summaryFiles) ? metrics.summaryFiles : [];
  const checks = Array.isArray(metrics.summaryChecks) ? metrics.summaryChecks : [];
  const plan = (Array.isArray(metrics.summaryPlan) ? metrics.summaryPlan : [])
    .filter((s) => s && clean(s.text));
  const didWork = files.length > 0 || checks.length > 0 || plan.length > 0;
  if (!didWork && (outcome.status === 'answered' || outcome.status === 'awaiting_input')) return [];

  const lines = [];
  const prefix = RESULT_PREFIX[outcome.status] ?? 'Stopped';
  if (metrics.hordePause) lines.push('Horde blocked access from this connection.');
  else lines.push(`${prefix}: ${outcome.label.charAt(0).toLowerCase()}${outcome.label.slice(1)}`);

  if (files.length) {
    for (const action of FILE_ACTIONS) {
      const entries = files.filter((f) => f.action === action);
      if (entries.length) lines.push(fileLine(ACTION_LABEL[action], entries, 6));
    }
  } else if (outcome.status !== 'answered') {
    lines.push('No files changed.');
  }

  if (checks.length) {
    const shown = checks.slice(0, 4)
      .map((c) => `${c.command} ${c.status === 'passed' ? 'passed' : c.status === 'failed' ? 'failed' : c.status === 'stale' ? 'needs rerun' : c.status.replace('_', ' ')}`)
      .join(' · ');
    lines.push(`Checks: ${shown}${checks.length > 4 ? ` (+${checks.length - 4} more)` : ''}`);
  } else if (files.length) {
    lines.push(verifyCommand
      ? `Checks: none run — verify with: ${clean(verifyCommand, 120)}`
      : 'Checks: none run.');
  }

  if (plan.length) {
    const done = plan.filter((s) => s.done && !s.blocked).length;
    const blocked = plan.filter((s) => s.blocked);
    const open = plan.filter((s) => !s.done && !s.blocked).map((s) => clean(s.text, 80));
    // The plan state is the model's own marking, not observed work. A
    // plan marked done with no files changed, no check passed and an
    // unverified ending must not read as done (live 2026-12-12: "Plan:
    // 1/1 done" over "No files changed. Task is not verified.").
    const noWorkObserved = !files.length && metrics.verification !== 'passed' &&
      !checks.some((c) => c.status === 'passed') &&
      (outcome.status === 'blocked' || outcome.status === 'interrupted' || outcome.status === 'unverified');
    const doneLabel = noWorkObserved && done > 0
      ? `${done}/${plan.length} marked done (no work observed, not counted as done)`
      : `${done}/${plan.length} done`;
    // A verified conclusion with unticked items is not "still open"
    // work: the check passed and the turn concluded, the model just
    // never updated its list. Name the unticked items so a dropped
    // part is still visible, without contradicting the Done line
    // above (live 2026-12-15: "Done" over "Plan: 0/3 done · still
    // open" on a run whose tests passed).
    const openLabel = outcome.status === 'verified'
      ? ` · not ticked (check passed): ${open.slice(0, 3).join('; ')}${open.length > 3 ? ` (+${open.length - 3} more)` : ''}`
      : ` · still open: ${open.slice(0, 3).join('; ')}${open.length > 3 ? ` (+${open.length - 3} more)` : ''}`;
    lines.push(`Plan: ${doneLabel}` +
      (blocked.length ? ` · blocked: ${blocked.slice(0, 3).map((s) => clean(s.text, 80)).join('; ')}` : '') +
      (open.length ? openLabel : ''));
  }

  // A stopped or blocked run must never read as finished work.
  if ((outcome.status === 'blocked' || outcome.status === 'interrupted') &&
      metrics.verification !== 'passed') {
    lines.push('Task is not verified.');
  }
  if (metrics.hordePauseRecovery) lines.push(metrics.hordePauseRecovery);
  return lines;
}

/** Box title for the summary: paused work when the run did not finish. */
export function taskSummaryTitle(metrics = {}) {
  const { status } = turnOutcome(metrics);
  return status === 'blocked' || status === 'interrupted' ? 'paused work' : 'summary';
}
