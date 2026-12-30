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
import { completionState, completionLine } from './completion-state.mjs';
import { bigBuildReport } from './big-build.mjs';
import { deriveRealTxState, realTxReportLine } from './real-tx.mjs';
import { routeTableLines } from './route-table.mjs';
import { slicesSummaryLines } from './slices.mjs';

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

const limitDuration = (ms) => {
  const sec = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m${sec % 60 ? `${sec % 60}s` : ''}`;
  const hr = Math.floor(min / 60);
  return `${hr}h${min % 60 ? `${min % 60}m` : ''}`;
};

// The final report never asks the owner to type continue for work the agent
// can still do; old checkpoint wording is rewritten to a plain next step.
const plainNext = (text, fallback = '') => {
  const s = clean(text, 300)
    .replace(/\(\s*or\s+say\s+["']?continue["']?\s*\)/gi, '')
    .replace(/,?\s*or\s+say\s+["']?continue["']?[^.;]*/gi, '')
    .replace(/\bsay\s+["']?continue["']?\s+(?:to|when|after)\s+/gi, 'resume to ')
    .replace(/\bthen\s+say\s+["']?continue["']?\s+to\s+/gi, 'then ')
    .replace(/\bsay\s+["']?continue["']?/gi, 'resume')
    .replace(/\(\s*\)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return s || fallback;
};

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
  if (!name || !Array.isArray(checks) || !['passed', 'failed', 'syntax_only', 'timed_out', 'runner_error', 'stale'].includes(status)) {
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

/**
 * Why a task that did not verify did not verify, in exact terms: the
 * check that decides it, the recorded reason it does not count, and
 * the next step that would settle it. Never a vague "not verified":
 * an edit landing after a passing check reads as that check needing
 * a rerun because the pass covered the old files, with the command
 * named. Derived only from recorded facts (checks, stop reason,
 * provider failures, plan); a finish path that knows more records
 * `metrics.verifyBlocker = { check, reason, next }` and that wins.
 * Returns null when the turn verified or was a plain answer.
 */
export function unverifiedDetail(metrics = {}, { verifyCommand = null } = {}) {
  const outcome = turnOutcome(metrics);
  if (outcome.status === 'verified' || outcome.status === 'answered' ||
      outcome.status === 'awaiting_input') return null;
  if (metrics.verification === 'passed') return null;
  const blocker = metrics.verifyBlocker;
  if (blocker && clean(blocker.check, 200) && clean(blocker.reason, 300) && clean(blocker.next, 300)) {
    return {
      check: clean(blocker.check, 200),
      reason: clean(blocker.reason, 300),
      next: plainNext(blocker.next, 'resume the task to run the check above'),
    };
  }
  const checks = Array.isArray(metrics.summaryChecks) ? metrics.summaryChecks : [];
  const byStatus = (status) => checks.find((c) => c && c.status === status && clean(c.command, 200));
  const stale = byStatus('stale');
  if (stale) {
    return {
      check: clean(stale.command, 200),
      reason: 'it passed, then an edit landed after it, so the pass covered the old files; no rerun ran before the turn ended',
      next: `rerun it on the final files: ${clean(stale.command, 200)}`.replace(/\.$/, ''),
    };
  }
  const failed = byStatus('failed');
  if (failed) {
    return {
      check: clean(failed.command, 200),
      reason: 'it ran and failed; the failure output is in the steps above',
      next: `fix what it reports, then rerun: ${clean(failed.command, 200)}`.replace(/\.$/, ''),
    };
  }
  const exact = metrics.unverified;
  if (exact && (clean(exact.check, 200) || clean(exact.reason, 300))) {
    // Provider death before any check ran: say so on the check itself
    // (display only; the stored exact check stays the bare command).
    const neverRan = (metrics.stopReason === 'provider_error' || metrics.stopReason === 'provider_wait_limit') &&
      !checks.length && !metrics.observedCheck &&
      clean(exact.check, 200) && clean(exact.check, 200) !== 'provider routes' &&
      !/never ran/i.test(exact.check);
    return {
      check: (clean(exact.check, 200) || 'project check') + (neverRan ? ' (never ran)' : ''),
      reason: clean(exact.reason, 300) || 'the check has not passed yet',
      next: plainNext(exact.nextStep, 'resume the task to run the check before finishing'),
    };
  }
  const timedOut = byStatus('timed_out');
  if (timedOut) {
    return {
      check: clean(timedOut.command, 200),
      reason: 'it timed out instead of finishing, so it proved nothing either way',
      next: `rerun it, or run a narrower check first: ${clean(timedOut.command, 200)}`.replace(/\.$/, ''),
    };
  }
  const runnerError = byStatus('runner_error');
  if (runnerError) {
    return {
      check: clean(runnerError.command, 200),
      reason: 'the check could not run to completion (the runner stopped it), so there is no result',
      next: `rerun it: ${clean(runnerError.command, 200)}`.replace(/\.$/, ''),
    };
  }
  const verify = clean(verifyCommand, 200);
  const reason = metrics.stopReason ?? 'incomplete';
  if (reason === 'verification_declined') {
    return {
      check: verify || 'the project check',
      reason: metrics.verificationApproval === 'unavailable_in_one_shot'
        ? 'running it needed interactive approval, which a one-shot run cannot give, so it never ran'
        : 'approval to run it was declined, so it never ran',
      next: verify
        ? `run it yourself: ${verify} — or /verify on and resume`
        : '/verify on, then resume',
    };
  }
  if (reason === 'provider_error' || reason === 'provider_wait_limit') {
    const failures = (Array.isArray(metrics.providerFailures) ? metrics.providerFailures : [])
      .map((f) => clean(f, 120)).filter(Boolean);
    return {
      check: verify ? `${verify} (never ran)` : 'no check ran',
      reason: metrics.hordePause
        ? 'Horde blocked access from this connection and no other route answered, so the turn stopped before any check'
        : `every provider route failed before the turn could finish${failures.length ? ` (${failures.join('; ')})` : ''}, so no check ran after the last edit`,
      next: 'wait for a free route to answer, then type /resume to pick it up',
    };
  }
  if (reason === 'unverified_changes' || reason === 'resume_unverified') {
    return {
      check: verify || 'no check was found for the changed files',
      reason: verify
        ? 'files changed and that check never ran after the last edit'
        : 'files changed and no local check command was found, so nothing ran to prove them',
      next: verify
        ? `run it to verify: ${verify}`
        : 'name a check and run it (run_tests with a command, or bash)',
    };
  }
  const plan = (Array.isArray(metrics.summaryPlan) ? metrics.summaryPlan : [])
    .filter((s) => s && clean(s.text));
  const open = plan.filter((s) => !s.done);
  const lastCheck = checks.length ? checks[checks.length - 1] : null;
  return {
    check: lastCheck ? clean(lastCheck.command, 200) : verify ? `${verify} (never ran)` : 'no check ran',
    reason: `${outcome.label.charAt(0).toLowerCase()}${outcome.label.slice(1)}` +
      (open.length ? `; still open: ${open.map((s) => clean(s.text, 80)).join('; ')}` : ''),
    next: 'resume the task to run the check above, or run the check yourself',
  };
}

const RESULT_PREFIX = {
  verified: 'Done',
  answered: 'Done',
  unverified: 'Check pending',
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
  const searchGap = metrics.searchGap && typeof metrics.searchGap === 'object' ? metrics.searchGap : null;
  const didWork = files.length > 0 || checks.length > 0 || plan.length > 0 || Boolean(searchGap);
  if (!didWork && (outcome.status === 'answered' || outcome.status === 'awaiting_input')) return [];

  const lines = [];
  const cs = completionState(metrics);
  const prefix = RESULT_PREFIX[outcome.status] ?? 'Stopped';
  if (metrics.hordePause) lines.push('Horde blocked access from this connection.');
  else lines.push(`${prefix}: ${outcome.label.charAt(0).toLowerCase()}${outcome.label.slice(1)}`);
  if (metrics.appError?.plain) lines.push(metrics.appError.plain);
  else if (metrics.providerFailureCategory === 'provider_unavailable' && metrics.providerFailureLine) lines.push(metrics.providerFailureLine.split(' Detail:')[0]);
  lines.push(completionLine(metrics));
  const realTx = deriveRealTxState({ prompt: metrics.reportPrompt || '', metrics });
  if (realTx.required) lines.push(realTxReportLine(realTx));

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
      .map((c) => `${c.command} ${c.status === 'passed' ? 'passed' : c.status === 'failed' ? 'failed' : c.status === 'stale' ? 'check pending' : c.status.replace('_', ' ')}`)
      .join(' · ');
    lines.push(`Checks: ${shown}${checks.length > 4 ? ` (+${checks.length - 4} more)` : ''}`);
  } else if (files.length) {
    lines.push(verifyCommand
      ? `Checks: none run — verify with: ${clean(verifyCommand, 120)}`
      : 'Checks: none run.');
  }

  const loopChecks = Array.isArray(metrics.inLoopChecks) ? metrics.inLoopChecks : [];
  for (const c of loopChecks) {
    if (!c) continue;
    const syn = c.syntaxOk ? 'syntax ok' : `syntax error${c.syntaxError ? `: ${clean(c.syntaxError, 100)}` : ''}`;
    const tests = c.tests
      ? `${Number(c.tests.tests) || 0} tests, ${Number(c.tests.pass) || 0} pass, ${Number(c.tests.fail) || 0} fail`
      : 'not run';
    lines.push(`In-loop check step ${c.step ?? '?'}: ${clean(c.file || 'file', 80)} — ${syn}; tests: ${tests}.`);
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
      (cs.state !== 'verified');
    const doneLabel = noWorkObserved && done > 0
      ? `${done}/${plan.length} marked done (no work observed, not counted as done)`
      : `${done}/${plan.length} done`;
    // A verified conclusion with unticked items is not "still open"
    // work: the check passed and the turn concluded, the model just
    // never updated its list. Name the unticked items so a dropped
    // part is still visible, without contradicting the Done line
    // above (live 2026-12-15: "Done" over "Plan: 0/3 done · still
    // open" on a run whose tests passed).
    const openLabel = cs.state === 'verified'
      ? ` · not ticked (check passed): ${open.slice(0, 3).join('; ')}${open.length > 3 ? ` (+${open.length - 3} more)` : ''}`
      : ` · still open: ${open.slice(0, 3).join('; ')}${open.length > 3 ? ` (+${open.length - 3} more)` : ''}`;
    lines.push(`Plan: ${doneLabel}` +
      (blocked.length ? ` · blocked: ${blocked.slice(0, 3).map((s) => clean(s.text, 80)).join('; ')}` : '') +
      (open.length ? openLabel : ''));
  }

  // A stopped, blocked or unverified run must never read as finished
  // work, and never as a vague "not verified" either: name the exact
  // check, why it does not count, and the next step that settles it.
  const sideWork = [...new Set([...(metrics.reportSideWork ?? []), ...(metrics.drift?.sideWork ?? [])]
    .map((w) => clean(typeof w === 'string' ? w : w?.what, 80)).filter(Boolean))];
  if (sideWork.length) {
    lines.push(`Side work recorded (not part of the task): ${sideWork.slice(0, 4).join(', ')}` +
      `${sideWork.length > 4 ? ` (+${sideWork.length - 4} more)` : ''}` +
      `${metrics.drift?.reanchors ? ` · re-anchored ${metrics.drift.reanchors}x` : ''}`);
  }
  const unverified = unverifiedDetail(metrics, { verifyCommand });
  if (unverified) {
    // Pending, not an error label: an edit after a passing check means
    // the check has not rerun yet (J, 2026-12-17). Exact check, why,
    // and next step either way.
    lines.push(`Check pending — check: ${unverified.check}. Why: ${unverified.reason}. Next: ${unverified.next}.`);
  }
  if (searchGap) {
    const tried = (Array.isArray(searchGap.tried) ? searchGap.tried : []).map((n) => clean(n, 40)).filter(Boolean);
    lines.push(`Search unavailable for "${clean(searchGap.query, 80)}"${tried.length ? ` (tried ${tried.join(', ')})` : ''}; no sources were retrieved.`);
  }
  // Per-file line totals + routes that actually answered, from observed
  // tool/provider evidence: a big build's closing report names every
  // module's size and which rungs carried which steps.
  const lineReport = bigBuildReport(metrics.fileLines);
  if (lineReport && (metrics.bigBuild?.needed || Object.keys(metrics.fileLines || {}).length > 2)) {
    lines.push(lineReport);
  }
  const routes = Array.isArray(metrics.routesUsed) ? metrics.routesUsed.filter((r) => r && r.provider) : [];
  if (routes.length) {
    lines.push(`Routes: ${routes.slice(0, 6).map((r) => `${clean(r.provider, 40)}/${clean(r.id, 60)} ×${r.steps}`).join(' · ')}${routes.length > 6 ? ` (+${routes.length - 6} more)` : ''}`);
  }
  if (metrics.planTruncated?.total) {
    const kept = Math.min(Number(metrics.planTruncated.kept) || plan.length, plan.length);
    lines.push(`Plan truncated: showing ${kept} of ${metrics.planTruncated.total} steps; ${Math.max(0, Number(metrics.planTruncated.total) - kept)} step(s) over the shared plan cap were not recorded.`);
  }
  if (Number(metrics.inLoopTestRuns) > 0) lines.push(`In-loop tests: ${Number(metrics.inLoopTestRuns)} run, ${Number(metrics.inLoopTestFailures) || 0} failing.`);
  if (metrics.runLimits) {
    const r = metrics.runLimits;
    lines.push(`Run limits: at most ${r.maxSlices} time slices and ${limitDuration(r.maxTotalWallMs)} total wall time; auto-continue cap ${r.cap}, hard ceiling ${r.hardCap}; used ${r.slices} slice(s), ${limitDuration(r.elapsedMs)}${r.stop ? ` · stopped: ${clean(r.stop, 220)}` : ''}.`);
  }
  if (metrics.hordePauseRecovery) lines.push(metrics.hordePauseRecovery);
  if (metrics.budgetLeftLine) lines.push(metrics.budgetLeftLine);
  if (metrics.slowSlice?.planLine) lines.push(metrics.slowSlice.planLine);
  const routeRows = routeTableLines(metrics.stepRoutes || []);
  if (routeRows.length) lines.push(...routeRows);
  const sliceRows = Array.isArray(metrics.sliceResults) ? slicesSummaryLines(metrics.sliceResults) : [];
  if (sliceRows.length) lines.push(...sliceRows);
  return lines;
}

/** Box title for the summary: paused work when the run did not finish. */
export function taskSummaryTitle(metrics = {}) {
  const { status } = turnOutcome(metrics);
  return status === 'blocked' || status === 'interrupted' ? 'paused work' : 'summary';
}
