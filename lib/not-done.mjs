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

// Long plans need room: 60 covers a 60-item list one slice at a time.
// TERMUX_CODE_MAX_CONTINUATIONS overrides both limits for an explicit
// operator bound; TERMUX_CODE_MAX_CONTINUATIONS_HARD overrides the hard
// ceiling alone.
export const MAX_AUTO_CONTINUATIONS = 60;
// One prompt = whole task (J 2026-12-19): a spent step/time budget or
// an internal error is a slice boundary, not a stop. The same session
// auto-continues with a fresh slice while items keep landing
// (progress signature), escalates strategy on a stall, and only a
// genuine blocker (provider outage exhausted, input only the user
// has, explicit cancel, a real repeated check failure) or the hard cap
// ends it — checkpoint kept.
/** Hard ceiling even while progressing: a runaway loop still ends. */
export const MAX_AUTO_CONTINUATIONS_HARD = 120;
/** Hard ceiling on total time slices in one run (initial slice + continuations). */
export const MAX_AUTO_CONTINUE_TOTAL_SLICES = MAX_AUTO_CONTINUATIONS_HARD + 1;
/** Hard ceiling on total wall time across all fresh slices in one run. */
export const MAX_AUTO_CONTINUE_WALL_MS = 2 * 60 * 60 * 1000;

function positiveInt(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 ? n : null;
}

/** Resolve the live auto-continue limits from caller options, env, or defaults. */
export function autoContinueLimits({ env = process.env, max = null, maxHard = null } = {}) {
  const envSoft = positiveInt(env?.TERMUX_CODE_MAX_CONTINUATIONS);
  const envHard = positiveInt(env?.TERMUX_CODE_MAX_CONTINUATIONS_HARD);
  const soft = positiveInt(max) ?? envSoft ?? MAX_AUTO_CONTINUATIONS;
  const hardDefault = envSoft !== null ? envSoft : Math.max(MAX_AUTO_CONTINUATIONS_HARD, soft);
  const hard = positiveInt(maxHard) ?? envHard ?? hardDefault;
  return { cap: soft, hardCap: Math.max(soft, hard) };
}

/** Stop reasons that are a genuine blocker: continuing cannot help. */
export const GENUINE_BLOCKERS = Object.freeze({
  provider_error: 'every provider route failed (outage exhausted)',
  provider_wait_limit: 'provider wait limit reached (outage exhausted)',
  awaiting_design_input: 'waiting on an answer only you have',
  awaiting_brand_brief: 'waiting on an answer only you have',
  task_blocked: 'the task is blocked on something outside the code',
  verification_failed: 'the check kept failing after the bounded repair attempts',
  cancelled: 'you stopped the turn',
  verification_declined: 'verification was declined',
  chat_tool_loop: 'plain chat ended without an answer; continuing would turn chat into a task',
});

/** Reasons that mean the task concluded; nothing to continue. */
const CONCLUDED = new Set(['verified_answer', 'model_answer']);

/**
 * Research gate failures get bounded repair continuations. Live
 * 2026-12-17 a wrong research.md plus weak routes auto-continued
 * turn after turn, each re-gathering for many minutes, because file
 * rewrites counted as progress. Two continuations (three judged
 * attempts total) is the repair budget; after that the run ends
 * honest incomplete with the gate issues in Not done yet.
 */
export const MAX_RESEARCH_GATE_CONTINUATIONS = 2;
const RESEARCH_GATE_STOPS = new Set(['research_unverified', 'output_file_uncited']);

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
  const deliverables = (Array.isArray(metrics.deliverables) ? metrics.deliverables : [])
    .map((d) => clean(d)).filter(Boolean);
  const changedPaths = new Set(files.map((f) => clean(f?.path)).filter(Boolean));
  const deliverableWritten = (d) => changedPaths.has(d) ||
    [...changedPaths].some((p) => p.endsWith('/' + d) || p === d);
  const missingDeliverables = metrics.plainChat || metrics.stopReason === 'verified_answer'
    ? [] : deliverables.filter((d) => !deliverableWritten(d));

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
  for (const item of missingDeliverables) add(item, 'named deliverable not written yet');
  for (const item of plan.filter((s) => !s.done)) {
    add(item.text, item.blocked ? 'marked blocked in the plan' : 'still open in the plan');
  }
  for (const check of checks.filter((c) => c.status !== 'passed')) {
    add(`check: ${check.command}`, `last result: ${check.status}`);
  }
  const lastStall = metrics.lastStall ||
    (Array.isArray(metrics.stallEvents) && metrics.stallEvents.length ? metrics.stallEvents.at(-1) : null);
  if (lastStall && outcome.status !== 'verified') {
    const seconds = Math.max(1, Math.round(Number(lastStall.waitMs || lastStall.idleMs || 0) / 1000));
    add(`continue the stalled step (${lastStall.route || lastStall.model || 'route'} stalled at ${seconds}s)`,
      'route stalled and switched; keep going on the next route');
  }
  if (metrics.unverified && outcome.status !== 'verified') {
    add(`verify: ${metrics.unverified.check || verifyCommand || 'project check'}`,
      metrics.unverified.reason || 'not verified yet');
  }
  // Only a genuinely verified result, or a plain answer, counts as
  // concluded. verified_answer without a recorded passing check is still
  // unverified and must auto-continue/repair; a plain model_answer keeps
  // its existing report-only behavior (brand/SVG/chat answers have no
  // runnable check to loop on).
  const passedCheck = checks.some((c) => c.status === 'passed');
  const concluded = metrics.stopReason === 'verified_answer'
    ? outcome.status === 'verified'
    : metrics.stopReason === 'model_answer' &&
      !missingDeliverables.length &&
      (metrics.plainChat || files.length > 0 || passedCheck);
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
  if (metrics.promptPathGuardStopped) return 'prompt read loop repeated (invented path or off-contract section); stopped instead of looping';
  // A finish-stage provider hiccup gets bounded auto-continue retries; only
  // an exhausted outage stays a genuine blocker.
  if (metrics.providerHiccup && (metrics.stopReason === 'provider_error' || metrics.stopReason === 'provider_wait_limit')) return null;
  // A route that stalled around the watchdog point and was switched is a
  // recoverable stall, not an exhausted outage: self-review keeps the run
  // going on the next route. A full outage (no stall evidence) stays a
  // genuine blocker.
  const lastStall = metrics.lastStall ||
    (Array.isArray(metrics.stallEvents) && metrics.stallEvents.length ? metrics.stallEvents.at(-1) : null);
  if (lastStall && metrics.stopReason === 'provider_error' && !metrics.outageExhausted) return null;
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
  const files = Array.isArray(metrics.summaryFiles) ? metrics.summaryFiles : [];
  const lines = files.reduce((sum, f) => sum + (Number.isFinite(f?.lines) ? f.lines : 0), 0);
  const planDone = (Array.isArray(metrics.summaryPlan) ? metrics.summaryPlan : [])
    .filter((s) => s?.done).length;
  const passed = (Array.isArray(metrics.summaryChecks) ? metrics.summaryChecks : [])
    .filter((c) => c.status === 'passed' &&
      !/^grounding check\b/i.test(String(c?.command || ''))).length;
  // Deliverables only: files, lines landed, plan items ticked, checks
  // passed. toolResults used to count, so a loop of failing reads
  // "progressed" every continuation and never escalated (slice E).
  return files.length * 100 + lines + planDone * 50 + passed * 100 - notDone.length * 25;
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
  cap = null,
  hardCap = null,
  lastSignature = null,
  escalated = false,
} = {}) {
  const limits = autoContinueLimits({ env: process.env, max: cap, maxHard: hardCap });
  const effectiveCap = limits.cap;
  const effectiveHardCap = limits.hardCap;
  const { notDone, blocker } = buildDoneNotDone(metrics);
  if (!notDone.length) return { action: 'stop', reason: 'everything done and verified' };
  if (blocker) return { action: 'stop', reason: `genuine blocker: ${blocker}`, blocker };
  if (RESEARCH_GATE_STOPS.has(metrics.stopReason) && continuations >= MAX_RESEARCH_GATE_CONTINUATIONS) {
    return { action: 'stop', reason: `research gate repair budget spent (${MAX_RESEARCH_GATE_CONTINUATIONS} continuations); remaining gate issues are in Not done yet` };
  }
  const signature = progressSignature(metrics);
  const noProgress = lastSignature !== null && signature <= lastSignature;
  // The cap bounds stalls, not work: a big build making measurable
  // progress every continuation keeps going past the soft cap (J:
  // continue until Done is complete) up to the hard ceiling. A
  // stalled run still stops at the soft cap / no-progress rule.
  if (continuations >= effectiveHardCap) {
    return { action: 'stop', reason: `auto-continue hard cap reached (${effectiveHardCap}); remaining items are in Not done yet` };
  }
  if (continuations >= effectiveCap && (noProgress || lastSignature === null)) {
    return { action: 'stop', reason: `auto-continue cap reached (${effectiveCap}); remaining items are in Not done yet` };
  }
  if (noProgress && escalated) {
    const reason = metrics.stopReason === 'budget' || metrics.budgetSpent
      ? 'stopped on budget after two time slices in a row made no measurable progress; stopping honestly instead of looping'
      : 'no measurable progress after escalating route/strategy; stopping honestly instead of looping';
    return { action: 'stop', reason };
  }
  const review = buildSelfReview(metrics);
  return {
    action: 'continue',
    target: notDone[0].item,
    remaining: notDone.map((e) => e.item),
    done: review.done,
    reviewLine: review.line,
    escalate: noProgress,
    signature,
    reason: noProgress
      ? 'no measurable progress last continuation — escalating route and changing strategy'
      : 'not done yet and no genuine blocker',
  };
}

/**
 * Self-review facts and the plain progress line printed before a turn
 * ends or continues: re-read the task, list done, list still missing or
 * unverified, then carry on with the first missing item in this run.
 */
export function buildSelfReview(metrics = {}, { originalPrompt = '', verifyCommand = null } = {}) {
  const { done, notDone, blocker } = buildDoneNotDone(metrics, { verifyCommand });
  const plan = (Array.isArray(metrics.summaryPlan) ? metrics.summaryPlan : [])
    .filter((s) => s && String(s.text ?? '').trim());
  const planDone = plan.filter((s) => s.done).map((s) => clean(s.text));
  const planOpen = plan.filter((s) => !s.done).map((s) => clean(s.text));
  const mentions = (text, items) => {
    const t = text.toLowerCase();
    return items.some((label) => t.includes(label.toLowerCase()));
  };
  let doneItems;
  let missingItems;
  if (plan.length >= 2) {
    doneItems = [...planDone];
    for (const item of done) {
      const filePath = /\b(?:created|edited|changed|wrote|deleted) (.+?)(?: \(\d+ lines\))?$/.exec(item)?.[1];
      if (filePath && !mentions(filePath, [...planDone, ...planOpen])) doneItems.push(item);
      else if (/^check passed:/.test(item) && !mentions(item, [...planDone, ...planOpen])) doneItems.push(item);
    }
    missingItems = [...planOpen];
    for (const entry of notDone) {
      if (!mentions(entry.item, [...planDone, ...planOpen])) missingItems.push(entry.item);
    }
  } else {
    doneItems = [...done];
    missingItems = notDone.map((e) => e.item);
  }
  doneItems = [...new Set(doneItems.filter(Boolean))];
  missingItems = [...new Set(missingItems.filter(Boolean))];
  const total = doneItems.length + missingItems.length;
  const short = (item) => clean(item, 80);
  const joinShort = (items) => items.length <= 2
    ? items.map(short).join(' and ')
    : items.slice(0, 2).map(short).join(', ') + ` and ${items.length - 2} more`;
  const line = !missingItems.length
    ? `Checked: ${total} of ${total} done, task complete and verified`
    : `Checked: ${doneItems.length} of ${total} done, still missing ${joinShort(missingItems)}`;
  const verdict = !missingItems.length
    ? 'Done: all items verified'
    : `Not done: missing ${joinShort(missingItems)}`;
  const blockerLine = blocker ? `Blocker: ${clean(blocker, 200)}` : null;
  const checklist = buildTaskChecklist(metrics, { doneItems, missingItems, verifyCommand });
  const taskLine = clean(originalPrompt, 500);
  const steps = [
    `1. Re-read the original task${taskLine ? `: ${taskLine}` : ' from the saved task'}`,
    `2. Done: ${doneItems.length ? doneItems.join('; ') : 'nothing recorded yet'}`,
    `3. Still missing or unverified: ${missingItems.length ? missingItems.join('; ') : 'nothing'}`,
    missingItems.length
      ? `4. Carry on in this run with: ${missingItems[0]}${blocker ? ` (blocker: ${blocker})` : ''}`
      : '4. Stop: the task is complete and verified',
  ];
  return {
    done: doneItems,
    missing: missingItems,
    total,
    blocker,
    blockerLine,
    line,
    verdict,
    verdictLine: verdict,
    checklist: checklist.items,
    checks: checklist.checks,
    checklistLines: checklist.lines,
    steps,
    target: missingItems[0] || null,
  };
}

/**
 * Short task list for the end of a run and /status: every request item
 * marked done, in progress or missing, plus each check and pass/fail.
 */
export function buildTaskChecklist(metrics = {}, { doneItems = null, missingItems = null, verifyCommand = null } = {}) {
  const plan = (Array.isArray(metrics.summaryPlan) ? metrics.summaryPlan : [])
    .filter((s) => s && String(s.text ?? '').trim());
  let done = doneItems;
  let missing = missingItems;
  if (!Array.isArray(done) || !Array.isArray(missing)) {
    const dn = buildDoneNotDone(metrics, { verifyCommand });
    if (!Array.isArray(done)) done = dn.done;
    if (!Array.isArray(missing)) missing = dn.notDone.map((e) => e.item);
  }
  const seen = new Set();
  const items = [];
  const add = (item, status) => {
    const text = clean(item, 90);
    const key = text.toLowerCase();
    if (!text || seen.has(key)) return;
    seen.add(key);
    items.push({ item: text, status });
  };
  if (plan.length) {
    for (const step of plan) {
      const text = clean(step.text, 90);
      const isDone = step.done && !step.blocked;
      const isCurrent = !isDone && (step.status === 'in_progress' || step.current === true);
      add(text, isDone ? 'done' : isCurrent ? 'in progress' : 'missing');
    }
    for (const item of done) {
      const text = clean(item, 90);
      if (![...seen].some((k) => k === text.toLowerCase() || k.includes(text.toLowerCase()) || text.toLowerCase().includes(k))) add(text, 'done');
    }
    for (const item of missing) add(item, 'missing');
  } else {
    for (const item of done) add(item, 'done');
    for (const item of missing) add(item, 'missing');
  }
  const checks = (Array.isArray(metrics.summaryChecks) ? metrics.summaryChecks : [])
    .filter((c) => c && String(c.command ?? '').trim())
    .map((c) => ({
      command: clean(c.command, 120),
      status: c.status === 'passed' ? 'passed' : c.status === 'failed' ? 'failed' : 'pending',
    }));
  const shown = items.slice(0, 8);
  const taskBits = shown.map((i) => `[${i.status}] ${i.item}`);
  if (items.length > shown.length) taskBits.push(`+${items.length - shown.length} more`);
  const lines = [];
  lines.push(`Task list: ${taskBits.length ? taskBits.join(' · ') : 'no items recorded'}`);
  lines.push(`Checks: ${checks.length
    ? checks.slice(0, 5).map((c) => `${c.command} ${c.status}`).join(' · ') + (checks.length > 5 ? ` (+${checks.length - 5} more)` : '')
    : 'none run'}`);
  return { items, checks, lines };
}

/** Live task list for /status and the work snapshot while a turn runs. */
export function liveTaskChecklistLines(items = [], checks = []) {
  const list = (Array.isArray(items) ? items : []).filter(Boolean);
  const bits = list.slice(0, 8).map((it) => {
    const text = clean(it.text ?? it.content ?? it.title ?? it.item ?? '', 70);
    const done = it.done === true || it.status === 'completed' || it.status === 'done';
    const active = !done && (it.status === 'in_progress' || it.status === 'in progress' || it.current === true);
    return `[${done ? 'done' : active ? 'in progress' : 'missing'}] ${text}`;
  });
  if (list.length > 8) bits.push(`+${list.length - 8} more`);
  const taskLine = `Task list: ${bits.length ? bits.join(' · ') : 'no items recorded'}`;
  const checkList = (Array.isArray(checks) ? checks : []).filter((c) => c && c.command);
  const checkBits = checkList.slice(0, 5).map((c) =>
    `${clean(c.command, 80)} ${c.status === 'passed' ? 'passed' : c.status === 'failed' ? 'failed' : 'pending'}`);
  if (checkList.length > 5) checkBits.push(`+${checkList.length - 5} more`);
  return [taskLine, `Checks: ${checkBits.length ? checkBits.join(' · ') : 'none run'}`];
}

/** Exact end-of-run verdict: Done: all items verified, or Not done: missing <list>. */
export function taskVerdict(metrics = {}, { originalPrompt = '', verifyCommand = null } = {}) {
  return buildSelfReview(metrics, { originalPrompt, verifyCommand }).verdict;
}

/** Plain lines shown at the end and in /status: task list, checks, verdict. */
export function taskChecklistLines(metrics = {}, { originalPrompt = '', verifyCommand = null } = {}) {
  const review = buildSelfReview(metrics, { originalPrompt, verifyCommand });
  return [...review.checklistLines, ...(review.blockerLine ? [review.blockerLine] : []), review.verdict];
}

/** The message the next continuation turn targets. */
export function autoContinueMessage(decision, originalPrompt = '') {
  const research = /research gate|cite only fetched|fetched URLs verbatim|unfetched-citation|codename/i
    .test(decision.remaining.join('; '));
  const review = buildSelfReview({ summaryPlan: [], remainingDeliverables: decision.remaining },
    { originalPrompt });
  const lines = [
    'Continue — [Auto-continue] Self-review before continuing:',
    ...review.steps.slice(0, 2),
    `3. Still missing or unverified: ${decision.remaining.join('; ')}`,
    research
      ? `4. Continue now with: ${decision.target}. This is a research deliverable: refetch the sources, repair the file so every claim, date, codename and citation URL matches a fetched source verbatim, then finish — the research gate judges accuracy. Do not write a side verify script and do not run a local check as verification; neither counts. Do not redo finished work and do not summarize until every item is done or genuinely blocked (name the exact blocker).`
      : `4. Continue now with: ${decision.target}. Do that first, then the rest of the not-done list, then run the check. Do not redo finished work and do not summarize until every item is done or genuinely blocked (name the exact blocker).`,
  ];
  if (decision.escalate) {
    lines.push('The last continuation made no measurable progress: change strategy — read the exact error/state first, take a different approach to the same item, and verify with a check.');
  }
  return lines.join('\n');
}

/** Narration line shown to the user when auto-continuing. */
export function autoContinueNarration(decision) {
  return `Not done yet — continuing with: ${decision.target}`;
}
