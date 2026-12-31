/**
 * Honest completion states: not_started, partial, verified, blocked.
 *
 * Only an independent check that actually ran and passed on the real
 * output (a real test run, a deterministic finish gate, or an artifact
 * assertion) can produce `verified`. A file existing, exit code 0, a
 * syntax-only check, a checklist box or a todo tick is not proof.
 * Absent, skipped, timed-out or failed checks are `partial`. A capped
 * stop with unmet requirements is `partial` and names those requirements
 * from the real plan. Waiting on an answer only the user can give is
 * `blocked`.
 *
 * Pure: derived from recorded metrics only, never model prose.
 */
import { isSyntaxOnlyCommand, isTriviallyTrueCommand, isRecordedPassedCheck, finishCheckEvidence } from './verify.mjs';
import { deriveRealTxState, realTxFinishIssue } from './real-tx.mjs';
import { collapseOpenProblems } from './error-clarity.mjs';
import { verifiedAnswerEvidence } from './turn-outcome.mjs';
import { replySaysStillMissing } from './reply-guard.mjs';

export const COMPLETION_STATES = Object.freeze(['not_started', 'partial', 'verified', 'blocked']);

const clean = (value, max = 240) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

const USER_ONLY_STOPS = new Set(['awaiting_design_input', 'awaiting_brand_brief']);
const BAD_CHECK_STATUSES = new Set(['failed', 'timed_out', 'runner_error', 'skipped', 'declined', 'stale', 'not_run', 'pending']);

function userOnlyBlocker(metrics = {}, reason = '') {
  if (USER_ONLY_STOPS.has(reason)) return clean(metrics.blockedReason) || 'an answer only you can give';
  const text = clean(metrics.blockedReason);
  if (text && /\b(?:only (?:you|the user) (?:can|has)|waiting (?:on|for) (?:an? )?(?:answer|input|approval) (?:only |from )?(?:the )?user|user must (?:answer|provide|decide|confirm))\b/i.test(text)) return text;
  return null;
}

function deliveredFile(metrics, name, artifactExists) {
  const target = clean(name).replace(/^\.\//, '');
  if (!target) return true;
  if (typeof artifactExists === 'function') {
    try {
      if (artifactExists(target)) return true;
    } catch { /* fall through to recorded files */ }
  }
  const recorded = [
    ...(Array.isArray(metrics.summaryFiles) ? metrics.summaryFiles : []).map((f) => clean(f?.path)),
    ...(Array.isArray(metrics.priorLandedFiles) ? metrics.priorLandedFiles : []).map((f) => clean(f)),
  ].filter(Boolean);
  const root = clean(metrics.root || metrics.workspaceRoot || '').replace(/\/$/, '');
  return recorded.some((p) => p === target || (root && p === `${root}/${target}`)); // exact, or absolute under workspace root; archive/report.md is not report.md
}

/**
 * @returns {{state: string, label: string, reason: string, unmet: string[],
 *   unmetDetails: Array<{item: string, reason: string}>, verifiedBy: string|null}}
 */
export function completionState(metrics = {}, { artifactExists = null, extraUnmet = [] } = {}) {
  const reason = metrics.stopReason ?? 'incomplete';
  const plan = (Array.isArray(metrics.summaryPlan) ? metrics.summaryPlan : [])
    .filter((s) => s && clean(s.text));
  const files = Array.isArray(metrics.summaryFiles) ? metrics.summaryFiles : [];
  const checks = (Array.isArray(metrics.summaryChecks) ? metrics.summaryChecks : [])
    .filter((c) => c && clean(c.command));
  const deliverables = (Array.isArray(metrics.deliverables) ? metrics.deliverables : [])
    .map((d) => clean(d)).filter(Boolean);
  const remaining = (Array.isArray(metrics.remainingDeliverables) ? metrics.remainingDeliverables : [])
    .map((d) => clean(d)).filter(Boolean);
  const details = [];
  const seen = new Set();
  const add = (item, why) => {
    const text = clean(item, 900);
    if (!text) return;
    const key = text.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    details.push({ item: text, reason: clean(why, 400) });
  };

  const blocked = userOnlyBlocker(metrics, reason);
  if (blocked) {
    add(blocked, 'waiting on an answer only the user can give');
    for (const item of remaining) add(item, 'not completed; blocked on user input');
    return {
      state: 'blocked',
      label: 'Blocked — waiting on user input',
      reason: blocked,
      unmet: details.map((d) => d.item),
      unmetDetails: details,
      verifiedBy: null,
    };
  }

  // A reply that explicitly lists work as still missing is not a finished
  // answer, even if a finish gate or stale check says verified. Reject it so
  // the run stays partial and auto-continue keeps working instead of exit 0.
  const finalReplyText = metrics.finalReply ?? metrics.answer ?? '';
  const replyStillMissing = metrics.sawUnfinishedReply === true || replySaysStillMissing(finalReplyText)
    || replySaysStillMissing(metrics.lastModelReply ?? '');
  if (replyStillMissing) {
    add('the final reply says work is still missing', 'the reply contains "Still missing", so the task is not finished');
  }

  const hasWork = Number(metrics.toolResults) > 0 || files.length > 0 || checks.length > 0 ||
    Number(metrics.completionCalls) > 0 || plan.some((s) => s.done) || remaining.length > 0 ||
    deliverables.length > 0;
  if (!hasWork && !metrics.plainChat && !['model_answer', 'verified_answer'].includes(reason)) {
    add('the requested work', 'no work has started yet');
    return {
      state: 'not_started',
      label: 'Not started — no work ran',
      reason: 'no work has started yet',
      unmet: details.map((d) => d.item),
      unmetDetails: details,
      verifiedBy: null,
    };
  }

  // A checked file is evidence only when it changed in this run: an
  // unchanged file that happens to exist on disk proves no work.
  const normPath = (value) => clean(typeof value === 'string' ? value : value?.path || value?.file || '').replace(/^\.\//, '');
  const changedThisRun = new Set([
    ...files.map(normPath),
    ...(Array.isArray(metrics.changedFiles) ? metrics.changedFiles : []).map(normPath),
    ...(Array.isArray(metrics.finishCheck?.changed) ? metrics.finishCheck.changed : []).map(normPath),
  ].filter(Boolean));
  const finishCheckedFiles = (Array.isArray(metrics.finishCheck?.checkedFiles) ? metrics.finishCheck.checkedFiles : [])
    .map(normPath).filter(Boolean);
  const unchangedCheckedFiles = finishCheckedFiles.filter((name) => !changedThisRun.has(name));
  // Audit 501: finishCheck ok alone is self-attested; the
  // gate needs recorded checked files / script runs / a
  // recorded passed check beside it.
  // A repeated verification pass (harness --resume, auto-continue slice or
  // carryTask) has no edits of its own: all files were already landed and
  // validated by the deterministic finish gate. Zero-work first runs still
  // treat an unchanged checked file as partial (audit 2026-12-27).
  const continuation = Number(metrics.autoContinuations) > 0
    || Number(metrics.completionCalls) > 1
    || Boolean(metrics.resumed || metrics.resumedCheckpoint || metrics.carryChanged)
    || (Array.isArray(metrics.priorLandedFiles) && metrics.priorLandedFiles.length > 0);
  const finishGate = Boolean(finishCheckEvidence(metrics.finishCheck, checks, { artifactExists, root: metrics.root || metrics.workspaceRoot || null })) &&
    (reason === 'verified_answer' || metrics.verification === 'passed') &&
    (unchangedCheckedFiles.length === 0 || continuation);
  const finishFailed = metrics.finishCheck?.ok === false;
  const passedRealChecks = checks.filter((c) => isRecordedPassedCheck(c, { root: metrics.root || metrics.workspaceRoot || null }));
  // verification === 'passed' is written by the runtime only after a real
  // check ran. With no recorded checks at all and no work, keep that legacy
  // record; once any artifact or check exists, a passed non-syntax check
  // entry is required, so files-without-check and skipped checks are partial.
  // audit448: verified_answer alone (even with verification passed)
  // is partial; it verifies only paired with a recorded passed check
  // or deterministic lane evidence. The legacy no-work verification
  // record stays for non-verified_answer endings only.
  const laneEvidence = reason === 'verified_answer' ? verifiedAnswerEvidence(metrics) : null;
  const independentCheck = metrics.verification === 'passed' &&
    (passedRealChecks.length > 0
      || (reason !== 'verified_answer' && checks.length === 0 && !hasWork)
      || Boolean(laneEvidence));
  const independent = finishGate || (independentCheck && !finishFailed);
  if (finishFailed) {
    const failure = Array.isArray(metrics.finishCheck?.issues) && metrics.finishCheck.issues.length
      ? metrics.finishCheck.issues[0]
      : 'named deliverable failed the deterministic finish check';
    add('deterministic finish check failed', clean(failure));
  }
  const verifiedBy = finishGate ? 'deterministic finish gate'
    : independentCheck ? (passedRealChecks[0]?.command || laneEvidence || 'recorded project check') : null;

  // Real requirements from the plan and prompt: never hidden by a ticked box.
  // A passed deterministic finish gate is the completion authority: stale
  // prompt-parsed remaining items must not keep a verified task looping in
  // auto-continue after every deliverable and its check already landed.
  if (!finishGate) for (const item of remaining) add(item, 'not completed this turn');
  // A passing finish gate already checked every named deliverable on disk,
  // including files created by bash that never entered summaryFiles. Only
  // skip the check for deliverables the gate actually recorded as checked.
  const gateChecked = new Set([
    ...(Array.isArray(metrics.finishCheck?.deliverables) ? metrics.finishCheck.deliverables : []),
    ...(Array.isArray(metrics.finishCheck?.checkedFiles) ? metrics.finishCheck.checkedFiles : []),
  ].map((f) => clean(f)).filter(Boolean));
  for (const name of deliverables) {
    if (finishGate && gateChecked.has(clean(name))) continue;
    if (!deliveredFile(metrics, name, artifactExists)) {
      add(`deliverable missing: ${name}`, 'named sibling deliverable was not produced');
    }
  }
  for (const step of plan.filter((s) => !s.done || s.blocked)) {
    add(step.text, step.blocked ? 'marked blocked in the plan' : 'still open in the plan');
  }
  if (independent) {
    for (const check of checks.filter((c) => BAD_CHECK_STATUSES.has(c.status))) {
      add(`check: ${check.command}`, `last result: ${check.status}`);
    }
  } else {
    for (const check of checks) {
      const syntax = isSyntaxOnlyCommand(String(check.command || ''));
      if (check.status === 'passed' && !syntax) continue;
      add(`check: ${check.command}`,
        syntax ? 'syntax-only check; behavior is not verified' : `last result: ${check.status}`);
    }
    if (checks.length === 0 && metrics.verification === 'syntax_only') {
      add('verify: behavior check', 'only a syntax check ran; behavior is not verified');
    }
    if (metrics.verification === 'syntax_only' && checks.length > 0 && !details.some((d) => /^check:/.test(d.item))) {
      add('verify: behavior check', 'only a syntax check ran; behavior is not verified');
    }
  }
  if (metrics.unverified && (clean(metrics.unverified.check) || clean(metrics.unverified.reason))) {
    add(`verify: ${clean(metrics.unverified.check) || 'project check'}`,
      clean(metrics.unverified.reason) || 'the independent check did not pass');
  }
  // A repeated verification pass (--resume, auto-continue slice or carryTask)
  // already landed these files in an earlier slice; the deterministic gate
  // checked them on disk. Do not name them as unmet or a resumed slice can
  // never reach verified even when its finish gate passed (round-7 c2 live).
  if (!continuation) {
    for (const name of unchangedCheckedFiles) {
      add(`checked file: ${name}`, 'was not changed in this run');
    }
  }
  // Provider unavailability is not a code defect; once the finish gate
  // passed on the real output, a stale provider error from an earlier
  // slice/route must not keep the verified task partial (live round-7 c1).
  const openErrors = (Array.isArray(metrics.runErrors?.open) ? metrics.runErrors.open : [])
    .filter((e) => !(finishGate && /^provider_/.test(e?.category || '')));
  if (openErrors.length) {
    for (const entry of collapseOpenProblems(openErrors)) {
      const problem = entry.problem || String(entry?.message || entry || 'unknown error');
      const count = Math.max(1, Number(entry.count) || 1);
      add(`resolve open error: ${problem}`,
        count > 1 ? `the same problem was seen ${count} times in this run` : 'run error scan still has this unresolved');
    }
  }
  for (const item of Array.isArray(extraUnmet) ? extraUnmet : []) {
    if (item && clean(item.item || item)) add(item.item || item, item.reason || 'unfinished requirement');
  }
  // Simulation passing is never the real transaction. When the task asks
  // for simulation then a real transaction test, the verified state needs
  // both: simulation verified and the real transaction sent/confirmed.
  const realTx = deriveRealTxState({ prompt: metrics.reportPrompt || '', metrics });
  const realTxIssue = realTxFinishIssue(realTx);
  if (realTxIssue) add(realTxIssue.item, realTxIssue.reason);

  // A pure text answer with no files, plan, deliverables or remaining work
  // has nothing to verify. It is a completed answer, not "Partial — 0 unmet
  // requirements". A passed grounding check is not an artifact check.
  const onlyGrounding = checks.length > 0 &&
    checks.every((c) => /^grounding check\b/i.test(String(c.command || '')) && c.status === 'passed');
  const livePriceChecked = metrics.livePriceChecked === true;
  // Round 21 owner decision: a complete answer is terminal and done. When
  // the task itself did not ask for a check, the app records that fact and
  // must not leave the turn partial/unmet or auto-continue it.
  const evidenceRequired = metrics.evidenceRequired || (metrics.recon ? 'recon' : null);
  const completeAnswerNoCheck = !evidenceRequired && metrics.completeAnswerNoCheck === true && !independent &&
    reason === 'model_answer' && details.length === 0 && !blocked && !replyStillMissing;
  if (completeAnswerNoCheck) {
    return {
      state: 'verified',
      label: 'Verified — complete answer (no check requested)',
      reason: 'the model gave a complete answer; the task did not ask for a check',
      unmet: [],
      unmetDetails: [],
      verifiedBy: 'complete answer',
    };
  }
  const pureAnswer = !evidenceRequired && reason === 'model_answer' && details.length === 0 && !blocked && !replyStillMissing &&
    !files.length && !plan.some((s) => s.done) && !plan.some((s) => !s.done) &&
    !remaining.length && !deliverables.length && !finishFailed &&
    (Number(metrics.toolResults) === 0 || onlyGrounding || livePriceChecked || metrics.answerComplete === true) && !independent;
  if (pureAnswer) {
    return {
      state: 'verified',
      label: 'Verified — answer only (no files to check)',
      reason: livePriceChecked
        ? 'a plain text answer was delivered with a live price tool result; no files, plan or checks were required'
        : 'a plain text answer was delivered; no files, plan or checks were required',
      unmet: [],
      unmetDetails: [],
      verifiedBy: livePriceChecked ? 'live price tool' : 'plain answer',
    };
  }

  if (independent && details.length === 0) {
    return {
      state: 'verified',
      label: finishGate ? 'Verified — deterministic finish gate passed' : `Verified — independent check passed: ${verifiedBy}`,
      reason: 'independent check passed on the real output',
      unmet: [],
      unmetDetails: [],
      verifiedBy,
    };
  }

  if (!independent) {
    // A file existing and a model saying done are not proof. Name the missing
    // independent check when no more specific requirement was recorded.
    if (details.length === 0) {
      add('independent check on the produced files', 'no real check ran and passed on the real output');
    } else if (!details.some((d) => /^check:|^verify:/.test(d.item)) && checks.length === 0) {
      add('independent check on the produced files', 'no real check ran and passed on the real output');
    }
  }
  return {
    state: 'partial',
    label: `Partial — ${details.length} unmet requirement${details.length === 1 ? '' : 's'}`,
    reason: details[0]?.reason || 'requirements remain unmet',
    unmet: details.map((d) => d.item),
    unmetDetails: details,
    verifiedBy: null,
  };
}

/** One plain line for user-facing summaries and reports. */
export function completionLine(metrics = {}, opts = {}) {
  const cs = completionState(metrics, opts);
  if (cs.state === 'verified') {
    return cs.verifiedBy === 'plain answer'
      ? 'Completion state: verified — plain answer (no files to verify).'
      : `Completion state: verified — independent check passed: ${cs.verifiedBy || 'recorded check'}.`;
  }
  if (cs.state === 'blocked') {
    return `Completion state: blocked — waiting on user input: ${cs.reason}.`;
  }
  if (cs.state === 'not_started') {
    return 'Completion state: not_started — no work ran.';
  }
  const unmet = cs.unmet.length ? cs.unmet.join('; ') : 'independent verification';
  return `Completion state: partial — unmet: ${unmet}.`;
}
