/**
 * Done / Not done yet / Next — and auto-continue (J, 2026-12-17).
 *
 * "It needs to tell me what it hasn't done on a task... when it
 * completed and it says this is the files it's done, this is what it's
 * done, but it doesn't say what it hasn't done. And needs to continue
 * on."
 *
 * Two halves, both from recorded facts, never model prose:
 *  1. buildDoneNotDone(metrics) splits the task into Done (plan items
 *     ticked, files written, checks passed), Not done yet (every
 *     remaining deliverable / open plan item / pending check, each
 *     with its reason), and Next (the first not-done item or the exact
 *     blocker). Not done is empty ONLY when the turn concluded
 *     verified/answered with nothing open.
 *  2. autoContinueDecision() decides whether the same session keeps
 *     going without the user typing "continue": not-done non-empty and
 *     no genuine blocker (provider outage exhausted, input only the
 *     user has, explicit stop/cancel, budget) means continue, targeted
 *     at the first not-done item. Capped, with a progress check: a
 *     continuation that made no measurable progress escalates the
 *     route / changes strategy once, then stops honestly — never an
 *     infinite loop.
 */
import { turnOutcome } from './turn-outcome.mjs';

export const MAX_AUTO_CONTINUATIONS = 6;

/** Stop reasons that are a genuine blocker: continuing cannot help. */
export const GENUINE_BLOCKERS = Object.freeze({
  provider_error: 'every provider route failed (outage exhausted)',
  provider_wait_limit: 'provider wait limit reached (outage exhausted)',
  awaiting_design_input: 'waiting on an answer only you have',
  awaiting_brand_brief: 'waiting on an answer only you have',
  task_blocked: 'the task is blocked on something outside the code',
  cancelled: 'you stopped the turn',
  budget: 'the time budget for this turn is spent',
  internal_error: 'the turn hit an internal error',
  verification_declined: 'verification was declined',
});

/** Reasons that mean the task concluded; nothing to continue. */
const CONCLUDED = new Set(['verified_answer', 'model_answer']);

const clean = (v, max = 240) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/**
 * Split recorded metrics into done / notDone / next.
 * notDone entries: { item, reason }.
 */
export function buildDoneNotDone(metrics = {}, { verifyCommand = null } = {}) {
  const outcome = turnOutcome(metrics);
  const plan = (Array.isArray(metrics.summaryPlan) ? metrics.summaryPlan : [])
    .filter((s) => s && String(s.text ?? '').trim());
  const files = Array.isArray(metrics.summaryFiles) ? metrics.summaryFiles : [];
  const checks = Array.isArray(metrics.summaryChecks) ? metrics.summaryChecks : [];
  const remaining = (Array.isArray(metrics.remainingDeliverables) ? metrics.remainingDeliverables : [])
    .map((d) => clean(d)).filter(Boolean);

  const done = [];
  for (const item of plan.filter((s) => s.done)) done.push(clean(item.text));
  for (const file of files) {
    if (file?.path) done.push(`${file.action || 'changed'} ${file.path}${Number.isFinite(file.lines) ? ` (${file.lines} lines)` : ''}`);
  }
  for (const check of checks.filter((c) => c.status === 'passed')) {
    done.push(`check passed: ${clean(check.command, 160)}`);
  }

  const notDone = [];
  const seen = new Set();
  const add = (item, reason) => {
    const key = clean(item).toLowerCase();
    if (!key || seen.has(key)) return;
    seen.add(key);
    notDone.push({ item: clean(item), reason: clean(reason) });
  };
  for (const item of remaining) add(item, blockerReason(metrics) || 'not completed this turn');
  for (const item of plan.filter((s) => !s.done)) {
    add(item.text, item.blocked ? 'marked blocked in the plan' : 'still open in the plan');
  }
  for (const check of checks.filter((c) => c.status !== 'passed')) {
    add(`check: ${check.command}`, `last result: ${check.status}`);
  }
  if (metrics.unverified && outcome.status !== 'verified') {
    add(`verify: ${metrics.unverified.check || verifyCommand || 'project check'}`,
      metrics.unverified.reason || 'not verified yet');
  }
  const concluded = CONCLUDED.has(metrics.stopReason) &&
    (metrics.stopReason !== 'verified_answer' || outcome.status === 'verified' || !remaining.length);
  if (!concluded && !notDone.length) {
    // Empty Not done only when everything is verified. A turn that
    // stopped any other way names the gap even when no gate recorded
    // the exact deliverable.
    add('the deliverables in your prompt', `turn ended "${outcome.label}" before completion was verified`);
  }
  if (concluded && outcome.status === 'verified') notDone.length = 0;

  const blocker = blockerReason(metrics);
  const next = notDone.length
    ? (blocker
      ? `blocked: ${blocker} — first not-done item: ${notDone[0].item}`
      : `continue with: ${notDone[0].item}`)
    : 'nothing — task complete and verified';
  return { done, notDone, next, blocker, outcome };
}

export function blockerReason(metrics = {}) {
  if (metrics.blockedReason) return clean(metrics.blockedReason);
  return GENUINE_BLOCKERS[metrics.stopReason] || null;
}

/** Render the three explicit sections for the full report. */
export function doneNotDoneLines(metrics = {}, opts = {}) {
  const { done, notDone, next } = buildDoneNotDone(metrics, opts);
  const out = ['## Done', ''];
  if (!done.length) out.push('- (nothing recorded as done yet)');
  for (const item of done) out.push(`- ${item}`);
  out.push('', '## Not done yet', '');
  if (!notDone.length) out.push('- None. Everything asked for is done and verified.');
  for (const entry of notDone) out.push(`- ${entry.item} — ${entry.reason}`);
  out.push('', '## Next', '', next);
  return out;
}

/**
 * Measurable progress signature: files changed + checks passed +
 * tool results, minus not-done count. A continuation must move it.
 */
export function progressSignature(metrics = {}) {
  const { notDone } = buildDoneNotDone(metrics);
  const files = Array.isArray(metrics.summaryFiles) ? metrics.summaryFiles.length : 0;
  const passed = (Array.isArray(metrics.summaryChecks) ? metrics.summaryChecks : [])
    .filter((c) => c.status === 'passed').length;
  return files * 10 + passed * 10 + (metrics.toolResults ?? 0) - notDone.length * 5;
}

/**
 * Decide the auto-continue. Inputs: metrics after a runTurn, how many
 * continuations already ran, the progress signature before the last
 * continuation (null first time), and whether strategy already
 * escalated once. Returns { action: 'continue'|'stop', target?,
 * escalate?, reason }.
 */
export function autoContinueDecision(metrics = {}, {
  continuations = 0,
  cap = MAX_AUTO_CONTINUATIONS,
  lastSignature = null,
  escalated = false,
} = {}) {
  const { notDone, blocker } = buildDoneNotDone(metrics);
  if (!notDone.length) return { action: 'stop', reason: 'everything done and verified' };
  if (CONCLUDED.has(metrics.stopReason)) {
    return { action: 'stop', reason: 'task concluded; not-done items are recorded in the report' };
  }
  if (blocker) return { action: 'stop', reason: `genuine blocker: ${blocker}`, blocker };
  if (continuations >= cap) {
    return { action: 'stop', reason: `auto-continue cap reached (${cap}); remaining items are in Not done yet` };
  }
  const signature = progressSignature(metrics);
  const noProgress = lastSignature !== null && signature <= lastSignature;
  if (noProgress && escalated) {
    return { action: 'stop', reason: 'no measurable progress after escalating route/strategy; stopping honestly instead of looping' };
  }
  return {
    action: 'continue',
    target: notDone[0].item,
    remaining: notDone.map((e) => e.item),
    escalate: noProgress,
    signature,
    reason: noProgress
      ? 'no measurable progress last continuation — escalating route and changing strategy'
      : 'not done yet and no genuine blocker',
  };
}

/** The message the next continuation turn targets. */
export function autoContinueMessage(decision, originalPrompt = '') {
  const lines = [
    `Continue — [Auto-continue] Not done yet: ${decision.remaining.join('; ')}.`,
    `Continuing with: ${decision.target}. Do that first, then the rest of the not-done list, then run the check. Do not redo finished work and do not summarize until every item is done or genuinely blocked (name the exact blocker).`,
  ];
  if (decision.escalate) {
    lines.push('The last continuation made no measurable progress: change strategy — read the exact error/state first, take a different approach to the same item, and verify with a check.');
  }
  if (originalPrompt) lines.push(`Original task: ${originalPrompt}`);
  return lines.join('\n');
}

/** Narration line shown to the user when auto-continuing. */
export function autoContinueNarration(decision) {
  return `Not done yet — continuing with: ${decision.target}`;
}
