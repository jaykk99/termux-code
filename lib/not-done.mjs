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
import { turnOutcome, verifiedAnswerEvidence } from './turn-outcome.mjs';
import { completionState, completionLine } from './completion-state.mjs';
import { parsePromptDeliverables } from './task-plan.mjs';
import { deriveRealTxState, realTxFinishIssue } from './real-tx.mjs';
import { collapseOpenProblems } from './error-clarity.mjs';
import { buildFailurePacket, renderFailurePacket, nextEscalationLevel, errorFingerprint } from './failure-packet.mjs';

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

/** Stop reasons that are a genuine blocker: only an answer the user
 * alone has, an explicit cancel, or a plain chat that must not become a
 * task. Provider/route failures, wait limits, blocked tasks, failed checks
 * and declined checks are all recoverable and keep the same run going. */
export const GENUINE_BLOCKERS = Object.freeze({
  awaiting_design_input: 'waiting on an answer only you have',
  awaiting_brand_brief: 'waiting on an answer only you have',
  cancelled: 'you stopped the turn',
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

// A reply that says the work is unfinished is not a completed answer even
// when the stop reason says model_answer.
const UNFINISHED_PROSE_RE = /\b(?:still\s+not\s+done|not\s+done\s+yet|not\s+(?:yet\s+)?finished|unfinished|incomplete|partially\s+done|partly\s+done|still\s+missing|remains?\s+to\s+(?:do|write|create|run|finish)|remaining\s+(?:work|items?|tasks?|steps?|deliverables?)|yet\s+to\s+(?:do|finish|complete|write|create|run)|still\s+(?:need|have)\s+to|still\s+need\b|needs?\s+to\s+be\s+(?:done|written|created|run|finished|fixed)|haven['\u2019]t\s+(?:yet\s+)?(?:finished|done|completed|written|created|run)|have\s+not\s+(?:finished|completed)|to\s+be\s+continued|next\s+(?:I|we)\s+(?:will|need)|I\s+will\s+continue|continue\s+(?:with|in\s+the\s+next))\b/i;
const PROSE_STOP = new Set('a an the and or for with to of in on at by is it its this that these those be are was were has have had do does did not no yes you your we our they their as from into over under after before when then than so such very just can could should would will shall may might must i me my us them what which who how why where all any both each few more most other some only own same too also using use used via per about'.split(' '));

/** True when the model's own final prose says the task is not finished. */
export function isUnfinishedProse(text) {
  const raw = String(text ?? '');
  // Lane/report shape "Not done yet: nothing." is finished, not
  // unfinished. The bypass removal exposed this: verified lanes
  // auto-continued on the word "nothing" forever.
  const stripped = raw.replace(/not\s+done\s+yet\s*:\s*(?:nothing|none|nothing left|all done)\.?/gi, ' ');
  return UNFINISHED_PROSE_RE.test(stripped);
}
const NOTHING_RE = /^(?:nothing|none|nothing left|all done|complete|completed)\.?$/i;

/** Pull the remaining items named by a "still not done" reply. */
export function extractRemainingFromProse(text) {
  const raw = String(text ?? '');
  const out = [];
  const seen = new Set();
  const add = (s) => {
    const item = String(s ?? '').replace(/^\s*(?:[-*+\u2022]|\d+[.)])\s*/, '')
      .replace(/\s+/g, ' ').replace(/[.;]+$/, '').trim().slice(0, 160);
    if (!item || item.length < 2 || /^(?:yet|done|finished|complete|all)$/i.test(item) || NOTHING_RE.test(item)) return;
    const key = item.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(item);
  };
  const marker = /(?:still\s+not\s+done(?:\s+yet)?|not\s+done\s+yet|remaining(?:\s+(?:work|items?|tasks?|steps?|deliverables?))?|left\s+to\s+do|todo|still\s+(?:need|have)\s+to|needs?\s+to\s+be\s+(?:done|written|created|run|finished|fixed))\s*[:\-\u2014]?\s*([^\n]+)/gi;
  for (const m of raw.matchAll(marker)) {
    for (const part of m[1].split(/\s*(?:;|\band\b|,\s*(?:and\s+)?)\s*/i)) add(part);
  }
  for (const line of raw.split(/\n/)) {
    const m = /^\s*(?:[-*+\u2022]|\d+[.)])\s+(.+)$/.exec(line);
    if (m && UNFINISHED_PROSE_RE.test(raw)) add(m[1]);
  }
  return out.slice(0, 8);
}

function promptDeliverableAccounted(item, { changedPaths, finalReply, plan, unfinishedItems = [], passedCheck = false }) {
  const text = String(item ?? '');
  if (unfinishedItems.some((u) => text.toLowerCase().includes(u.toLowerCase()) || u.toLowerCase().includes(text.toLowerCase()))) return false;
  if (passedCheck && /\b(?:run|test|verify|pass|execute|finish|report|check)\b/i.test(text) &&
      (/^\s*(?:run|test|verify|execute|finish|report)\b/i.test(text) || !/[\w./-]+\.(?:mjs|cjs|js|ts|tsx|jsx|json|md|txt|py|sh|html|css)\b/i.test(text))) return true;
  const fileTokens = [...text.matchAll(/[\w./-]+\.(?:mjs|cjs|js|ts|tsx|jsx|json|md|txt|py|sh|html|css|log|yaml|yml|csv|svg)\b/gi)].map((m) => m[0].replace(/^\.\//, ''));
  if (fileTokens.length) {
    return fileTokens.every((f) => changedPaths.has(f) || [...changedPaths].some((p) => p.endsWith('/' + f) || p === f));
  }
  const planHit = plan.some((s) => s.done && String(s.text ?? '').toLowerCase().includes(text.toLowerCase().slice(0, 24)));
  if (planHit) return true;
  const reply = String(finalReply ?? '').toLowerCase();
  if (!reply) return false;
  const tokens = [...text.toLowerCase().matchAll(/[a-z][a-z0-9_-]{2,}/g)]
    .map((m) => m[0]).filter((t) => !PROSE_STOP.has(t));
  if (!tokens.length) return false;
  const uniq = [...new Set(tokens)];
  const hits = uniq.filter((t) => reply.includes(t)).length;
  return hits >= Math.max(1, Math.ceil(uniq.length * 0.6));
}

/**
 * Split recorded metrics into done / notDone / next.
 * notDone entries: { item, reason }.
 */
export function buildDoneNotDone(metrics = {}, { verifyCommand = null, originalPrompt = '', finalReply = null } = {}) {
  const outcome = turnOutcome(metrics);
  const plan = (Array.isArray(metrics.summaryPlan) ? metrics.summaryPlan : [])
    .filter((s) => s && String(s.text ?? '').trim());
  const files = Array.isArray(metrics.summaryFiles) ? metrics.summaryFiles : [];
  const checks = Array.isArray(metrics.summaryChecks) ? metrics.summaryChecks : [];
  const remaining = (Array.isArray(metrics.remainingDeliverables) ? metrics.remainingDeliverables : [])
    .map((d) => clean(d)).filter((d) => d && !NOTHING_RE.test(d));
  const deliverables = (Array.isArray(metrics.deliverables) ? metrics.deliverables : [])
    .map((d) => clean(d)).filter(Boolean);
  const changedPaths = new Set([
    ...(Array.isArray(metrics.priorLandedFiles) ? metrics.priorLandedFiles : []),
    ...files.map((f) => clean(f?.path)).filter(Boolean),
  ].map((p) => clean(p)).filter(Boolean));
  const deliverableWritten = (d) => changedPaths.has(d) ||
    [...changedPaths].some((p) => p.endsWith('/' + d) || p === d);
  const replyText = String(finalReply ?? metrics.finalReply ?? '');
  const proseUnfinished = !metrics.plainChat && isUnfinishedProse(replyText);
  const proseRemaining = extractRemainingFromProse(replyText);
  const promptItems = metrics.plainChat ? [] : parsePromptDeliverables(originalPrompt || metrics.reportPrompt || '');
  const promptCoveredByMetrics = (item) => deliverables.some((d) =>
    item.toLowerCase().includes(String(d).toLowerCase()) || String(d).toLowerCase().includes(item.toLowerCase()));
  const anyCheckPassed = checks.some((c) => c.status === 'passed');
  const promptMissing = promptItems.filter((item) => !promptCoveredByMetrics(item) &&
    !promptDeliverableAccounted(item, { changedPaths, finalReply: replyText, plan, unfinishedItems: proseRemaining, passedCheck: anyCheckPassed }));
  const missingDeliverables = metrics.plainChat
    || (metrics.stopReason === 'verified_answer' && verifiedAnswerEvidence(metrics))
    ? [] : deliverables.filter((d) => !deliverableWritten(d));
  // Same rule as completion-state: a passed finish gate on the real output
  // is not blocked by stale provider errors from earlier slices/routes.
  const gateProved = metrics.finishCheck?.ok === true && metrics.verification === 'passed';
  const openErrors = (Array.isArray(metrics.runErrors?.open) ? metrics.runErrors.open : [])
    .filter((e) => !(gateProved && /^provider_/.test(e?.category || '')));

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
    const itemText = clean(item, 900);
    const key = itemText.toLowerCase();
    if (!key || seen.has(key)) return;
    seen.add(key);
    notDone.push({ item: itemText, reason: clean(reason, 400) });
  };
  for (const item of proseRemaining) add(item, 'the model reply said it is still not done');
  for (const item of remaining) add(item, blockerReason(metrics) || 'not completed this turn');
  for (const item of missingDeliverables) add(item, 'named deliverable not written yet');
  for (const item of promptMissing) add(item, 'prompt deliverable not confirmed in the final reply or changed files');
  // One plain line per distinct real open problem. Repeated identical
  // failures collapse into one row with a count; the full path and reason
  // stay whole (no 80/160-character cut, no "and 9 more" wall).
  for (const entry of collapseOpenProblems(openErrors)) {
    const problem = entry.problem || String(entry?.message || entry || 'unknown error');
    const count = Math.max(1, Number(entry.count) || 1);
    add(`resolve open error: ${problem}`,
      count > 1
        ? `the same problem was seen ${count} times in this run`
        : 'run error scan still has this unresolved');
  }
  if (proseUnfinished && !proseRemaining.length) add('finish the remaining deliverables the reply said were left', 'the model reply said it is still not done');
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
  // Honest four-state completion: verified only with a real independent
  // check on the output. Everything else names its unmet requirements.
  const realTx = deriveRealTxState({ prompt: originalPrompt || metrics.reportPrompt || '', metrics });
  const realTxIssue = realTxFinishIssue(realTx);
  const extraUnmet = [];
  if (proseUnfinished) extraUnmet.push({ item: 'finish the remaining deliverables the reply said were left', reason: 'the model reply said it is still not done' });
  if (realTxIssue) extraUnmet.push({ item: realTxIssue.item, reason: realTxIssue.reason });
  const cs = completionState(metrics, { extraUnmet });
  if (cs.state !== 'verified' && !metrics.plainChat) {
    // Keep the existing done/not-done wording (and names) stable; only add
    // completion-state facts the existing list did not already cover.
    for (const d of cs.unmetDetails) {
      const item = d.item.toLowerCase();
      if (!notDone.length) { add(d.item, d.reason); continue; }
      if (/^independent check\b/.test(item)) continue;
      const covered = notDone.some((e) => {
        const old = String(e.item || '').toLowerCase();
        return old === item || old.includes(item) || item.includes(old);
      });
      if (!covered) add(d.item, d.reason);
    }
  }
  // A deterministic finish gate that passed on the real output is the
  // completion authority: stray path misses and stale plan boxes from
  // exploratory model calls must not keep the run auto-continuing after it.
  const finishGateVerified = metrics.stopReason === 'verified_answer' &&
    outcome.status === 'verified' && metrics.finishCheck?.ok === true;
  const allClean = finishGateVerified || (!missingDeliverables.length && !promptMissing.length && !openErrors.length && !proseUnfinished);
  const plainChatAnswer = Boolean(metrics.plainChat && metrics.stopReason === 'model_answer');
  // An answer-only reply with no files, plan, deliverables or failing check
  // is a text answer, not a task missing an artifact check.
  const answerOnly = metrics.stopReason === 'model_answer' && !files.length &&
    !remaining.length && !deliverables.length && !plan.length &&
    !proseUnfinished && !openErrors.length && cs.unmet.length === 0;
  const pureAnswerVerified = cs.state === 'verified' && cs.verifiedBy === 'plain answer';
  const completeAnswerVerified = cs.state === 'verified' && cs.verifiedBy === 'complete answer';
  const concluded = (pureAnswerVerified && allClean) || (completeAnswerVerified && allClean) || answerOnly || (cs.state === 'verified' && (metrics.stopReason === 'verified_answer'
    ? outcome.status === 'verified' && allClean
    : metrics.stopReason === 'model_answer' &&
      allClean &&
      (metrics.plainChat || files.length > 0 || passedCheck)));
  if (!concluded && !notDone.length && !plainChatAnswer) {
    // Empty Not done only when everything is verified. A turn that
    // stopped any other way names the gap even when no gate recorded
    // the exact deliverable.
    add('the deliverables in your prompt', `turn ended "${outcome.label}" before completion was verified`);
  }
  if (concluded && cs.state === 'verified') notDone.length = 0;

  const blocker = blockerReason(metrics);
  const next = notDone.length
    ? (blocker
      ? `blocked: ${blocker} — first not-done item: ${notDone[0].item}`
      : `continue with: ${notDone[0].item}`)
    : (cs.state === 'verified'
      ? 'nothing — task complete and verified'
      : 'not finished — verification still pending');
  return { done, notDone, next, blocker, outcome, completion: cs };
}

export function blockerReason(metrics = {}) {
  // Provider errors, wait limits, blocked tasks, failed checks and declined
  // checks are not genuine blockers any more: route switch + retry, or a
  // different approach, keeps the run going inside the same session.
  const genuine = GENUINE_BLOCKERS[metrics.stopReason] || null;
  if (genuine && metrics.blockedReason) return clean(metrics.blockedReason);
  if (metrics.promptPathGuardStopped) return 'prompt read loop repeated (invented path or off-contract section); stopped instead of looping';
  return genuine;
}

/** Render the three explicit sections for the full report. */
export function doneNotDoneLines(metrics = {}, opts = {}) {
  const { done, notDone, next } = buildDoneNotDone(metrics, opts);
  const out = ['## Done', ''];
  if (!done.length) out.push('- (nothing recorded as done yet)');
  for (const item of done) out.push(`- ${item}`);
  out.push('', '## Not done yet', '');
  if (!notDone.length) {
    out.push(next.startsWith('nothing')
      ? '- None. Everything asked for is done and verified.'
      : '- Not verified yet. The independent check has not passed.');
  }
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
  const allFiles = Array.isArray(metrics.summaryFiles) ? metrics.summaryFiles : [];
  // Only task-linked files count when deliverables are named (in
  // metrics or in the remaining items): appending to notes.md
  // every slice is not progress on app.mjs.
  const named = new Set([
    ...(Array.isArray(metrics.deliverables) ? metrics.deliverables : []),
    ...notDone.flatMap((e) => String(e.item).match(/[\w./-]+\.(?:mjs|cjs|js|ts|tsx|jsx|py|rb|go|rs|java|php|sh|html|css|json|md)\b/g) || []),
  ].map((x) => String(x).replace(/^\.\//, '')));
  const stem = (x) => String(x).split('/').pop().toLowerCase().replace(/\.(?:test|spec)\.[^.]+$/, '').replace(/\.[^.]+$/, '');
  const files = named.size
    ? allFiles.filter((f) => f?.path && ([...named].some((d) => f.path === d || f.path.endsWith(`/${d}`) || stem(d) === stem(f.path))))
    : allFiles.filter((f) => !/(?:thinking-notes|notes?|scratch|plan|todo)\.(?:md|txt)$/i.test(String(f?.path || '')));
  const lines = files.reduce((sum, f) => sum + (Number.isFinite(f?.lines) ? f.lines : 0), 0);
  const planDone = (Array.isArray(metrics.summaryPlan) ? metrics.summaryPlan : [])
    .filter((s) => s?.done).length;
  const passedRaw = (Array.isArray(metrics.summaryChecks) ? metrics.summaryChecks : [])
    .filter((c) => c.status === 'passed' &&
      !/^grounding check\b/i.test(String(c?.command || ''))).length;
  // Check farming capped: trivial passed checks accumulating is
  // not unbounded progress.
  const passed = Math.min(passedRaw, 2);
  // Deliverables only: files, lines landed, plan items ticked, checks
  // passed. toolResults used to count, so a loop of failing reads
  // "progressed" every continuation and never escalated (slice E).
  // Todo ticks capped like checks: ticking without landed work is
  // not unbounded progress.
  return files.length * 100 + lines + Math.min(planDone, 2) * 50 + passed * 100 - notDone.length * 25;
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
  escalationLevel = 0,
  lastFingerprint = null,
  fingerprintHistory = [],
  failedSlices = null,
  providerOutageSpentMs = null,
  providerOutageBudgetMs = null,
  passResets = 0,
  prevRemainingCount = null,
  bestRemainingCount = null,
  greenId = null,
  originalPrompt = '',
  finalReply = null,
} = {}) {
  const limits = autoContinueLimits({ env: process.env, max: cap, maxHard: hardCap });
  const effectiveHardCap = limits.hardCap;
  const { notDone, blocker } = buildDoneNotDone(metrics, { originalPrompt, finalReply });
  const remaining = notDone.map((e) => e.item);
  const realTx = deriveRealTxState({ prompt: originalPrompt || metrics.reportPrompt || '', metrics });
  const realTxIssue = realTxFinishIssue(realTx);
  if (!notDone.length) return { action: 'stop', reason: 'everything done and verified', remaining: [] };
  // Build phases blocked by failed steps or a spent staged build budget:
  // stop instead of starting fresh slices that keep rewriting the same file.
  // The line names every failed step and the next action.
  const blockedPhases = metrics.phaseBlocked;
  if (blockedPhases) {
    const names = (blockedPhases.failed || [])
      .map((f) => f?.phase || f?.id || String(f || '')).filter(Boolean).join(', ');
    const nextAction = blockedPhases.nextAction || 'fix what failed and run the build again, or type /resume to pick it up';
    return {
      action: 'stop',
      reason: `the build stopped because ${names ? `failed steps: ${names}` : 'some steps'} did not pass; next: ${nextAction}. I saved the work; type /resume to pick it up.`,
      remaining,
      escalationLevel: 4,
    };
  }
  if (metrics.stagedBudgetSpent === true) {
    return {
      action: 'stop',
      reason: 'the build used its time budget; raise --build-budget and type /resume to continue. I saved the work.',
      remaining,
      escalationLevel: 4,
    };
  }
  if (blocker) {
    return {
      action: 'stop',
      reason: `genuine blocker: ${blocker}${realTxIssue ? ` — real transaction did NOT run: ${realTxIssue.reason}` : ''}`,
      blocker,
      remaining,
    };
  }
  // Provider stop with nothing left to try this turn: every route is
  // parked/capped, or the guest route already spent its one call. Keeping
  // the run alive only spins empty slices against the same blocked route.
  if ((metrics.noEligibleRoute === true || metrics.guestTurnSpent === true) &&
      ['provider_error', 'provider_wait_limit'].includes(metrics.stopReason)) {
    return {
      action: 'stop',
      reason: metrics.guestTurnSpent === true
        ? 'the free route already answered once this turn. I saved the work; type /resume to pick it up.'
        : 'no free route is available right now. I saved the work; type /resume to pick it up.',
      remaining,
      escalationLevel: 4,
    };
  }
  // A syntax-only pass is not behavior verification. Continuing would only
  // rerun the same parse check, so stop with the honest reason instead of
  // auto-continuing to the cap.
  if ((metrics.verification === 'syntax_only' || metrics.observedCheck === 'syntax_only') &&
      notDone.every((e) => /^(?:check|verify):/.test(e.item))) {
    return { action: 'stop', reason: 'only a syntax check ran; behavior is not verified', remaining };
  }
  if (metrics.stopReason === 'no_progress') {
    return {
      action: 'stop',
      reason: `no-progress guard stopped the step loop after ${metrics.noProgressSteps || 'several'} steps with no file change and no new command; the work is saved, type /resume to pick it up`,
      remaining,
      escalationLevel: 4,
    };
  }
  const signature = progressSignature(metrics);
  const noProgress = lastSignature !== null && signature <= lastSignature;
  // Only the hard ceiling ends a run that still has work. The soft cap is a
  // narration marker, not a stop; no-progress escalates route and strategy
  // and keeps going, so a different route still gets its chance.
  if (continuations >= effectiveHardCap) {
    return { action: 'stop', reason: `auto-continue hard cap reached (${effectiveHardCap}); remaining items are in Not done yet`, remaining };
  }
  const providerStop = ['provider_error', 'provider_wait_limit'].includes(metrics.stopReason);
  const repairStop = ['verification_failed', 'task_blocked', 'local_check_failed'].includes(metrics.stopReason) || RESEARCH_GATE_STOPS.has(metrics.stopReason);
  const review = buildSelfReview(metrics, { originalPrompt, finalReply });
  const escalate = noProgress || providerStop || repairStop;
  const fingerprint = errorFingerprint({ ...metrics, remaining });
  // Same failure fingerprint escalates even when files/lines grew:
  // editing around the same failing check is not progress on it
  // (phone loop 2026-12-24: same snag printed 25+ times).
  const seenBefore = lastFingerprint === fingerprint || (Array.isArray(fingerprintHistory) && fingerprintHistory.includes(fingerprint));
  const effectivePrevRemaining = [prevRemainingCount, bestRemainingCount].filter(Number.isFinite).length ? Math.min(...[prevRemainingCount, bestRemainingCount].filter(Number.isFinite)) : null;
  const remainingShrankEarly = Number.isFinite(effectivePrevRemaining) && remaining.length < effectivePrevRemaining;
  // A passing check with remaining unchanged is not unlimited
  // progress: weak/wrong-scope passes (lint, unrelated script)
  // reset the failed-slice budget forever. Two pass-only resets
  // max; after that the slice counts failed like any other.
  const passOnly = metrics.verification === 'passed' && !remainingShrankEarly;
  const passExhausted = passOnly && Number(passResets) >= 2;
  const sameFingerprint = Boolean(seenBefore && !remainingShrankEarly
    && (metrics.verification !== 'passed' || passExhausted));
  const landedWork = (metrics.summaryFiles?.length || 0) > 0 || metrics.verification === 'passed';
  const shrinkWithoutWork = remainingShrankEarly && !landedWork;
  const progressedSlice = (remainingShrankEarly && landedWork) || (metrics.verification === 'passed' && !passExhausted);
  const level = progressedSlice && !sameFingerprint
    ? Math.max(0, Math.floor(Number(escalationLevel) || 0) - 1)
    : nextEscalationLevel({
      level: escalationLevel, noProgress,
      sameFingerprint,
      providerWait: providerStop,
    });
  // Absolute failed-slice budget: alternating fingerprints cannot
  // loop to the hard cap. Six repair/provider slices with no
  // passing check is an honest partial, checkpoint kept.
  // Budget counts FAILED slices, not total slices: append-a-line
  // fake progress under other stopReasons looped to hard cap, while
  // a first failure after 10 progressing slices stopped instantly.
  // Budget/step_budget slices that shrank remaining (46-item plan,
  // one done per slice) are progress, not failure. Same fingerprint
  // (remaining unchanged) is failure even when lines grew.
  const remainingShrank = remainingShrankEarly;
  // Trivial signature growth (+1 line, todo tick) with remaining
  // unchanged is a failed slice whatever the stopReason: farming
  // stopReason choice evaded the budget (audit 2026-12-24).
  const signatureDelta = lastSignature === null ? null : signature - lastSignature;
  const trivialGrowth = signatureDelta !== null && signatureDelta < 25;
  // Remaining count unchanged + no passing check = failed slice
  // whatever the stopReason or line growth: novel remaining
  // wording +30 lines/slice farmed to the hard cap (audit 388).
  // First slice (prev null) and shrinking slices stay progress.
  const remainingUnchanged = Number.isFinite(effectivePrevRemaining) && remaining.length >= effectivePrevRemaining;
  const failedSlice = (!remainingShrank || shrinkWithoutWork) && (metrics.verification !== 'passed' || passExhausted)
    && (repairStop || providerStop || sameFingerprint || trivialGrowth || remainingUnchanged || shrinkWithoutWork
      || (noProgress && ['verification_failed','verification_timeout','verification_runner_error','repeated_failures','tool_protocol_error','empty_answer','internal_error','step_budget','budget'].includes(metrics.stopReason)));
  const failedCount = Number.isFinite(failedSlices) ? failedSlices : 0;
  // Round-17: keep retrying a provider outage while a route still has a
  // known recovery wait inside the bounded outage budget. Stop with a plain
  // line only when none can recover (budget spent, known wait too long, or
  // the failed-slice ceiling is reached).
  const recoveryWaitMs = Math.max(0, ...['retryWaitMs', 'quotaWaitMs', 'providerRecoveryMs']
    .map((k) => Number(metrics[k]))
    .filter((n) => Number.isFinite(n)));
  const rawOutageBudget = providerOutageBudgetMs ?? metrics.providerOutageBudgetMs ?? metrics.outageWaitMs;
  const outageBudgetMs = Number.isFinite(Number(rawOutageBudget))
    ? Math.max(0, Number(rawOutageBudget)) : 1_800_000;
  const rawOutageSpent = providerOutageSpentMs ?? metrics.providerOutageSpentMs;
  const outageSpentMs = Number.isFinite(Number(rawOutageSpent)) ? Math.max(0, Number(rawOutageSpent)) : 0;
  if (providerStop && Number.isFinite(failedSlices) && failedCount >= 1) {
    const remainingOutageMs = Math.max(0, outageBudgetMs - outageSpentMs);
    const recoveryBeyondBudget = recoveryWaitMs > 0 && recoveryWaitMs > remainingOutageMs;
    if (failedCount >= 6 || remainingOutageMs <= 0 || recoveryBeyondBudget) {
      return {
        action: 'stop',
        reason: recoveryBeyondBudget
          ? 'no provider route can recover within the outage budget; I saved the work; type /resume to retry when a provider is back.'
          : 'no provider route can recover right now; I saved the work; type /resume to retry when a provider is back.',
        remaining,
        escalationLevel: Math.max(level, 4),
        fingerprint,
        failedSlice,
      };
    }
  }
  if (failedSlice && failedCount >= 6) {
    return { action: 'stop', reason: 'I tried 6 times with no passing check. I saved the work; type /resume to pick it up.', remaining, escalationLevel: Math.max(level, 4), fingerprint, failedSlice };
  }
  if (level >= 4 && continuations > 0 && (noProgress || sameFingerprint)) {
    return { action: 'stop', reason: 'I tried several ways without progress. I saved the work; type /resume to pick it up.', remaining, escalationLevel: level, fingerprint };
  }
  const packet = buildFailurePacket(
    { ...metrics, remainingDeliverables: remaining },
    { slice: continuations, decision: { target: notDone[0].item, remaining }, originalPrompt, escalationLevel: level, greenId },
  );
  const actionTarget = providerStop
    ? (notDone.find((e) => !/^resolve open error: provider (?:unavailable|busy)/i.test(e.item)) || notDone[0]).item
    : notDone[0].item;
  return {
    action: 'continue',
    target: actionTarget,
    remaining,
    remainingDetailed: notDone,
    done: review.done,
    reviewLine: review.line,
    escalate,
    escalationLevel: level,
    fingerprint,
    failedSlice,
    passExhausted,
    passReset: passOnly && !passExhausted && !failedSlice,
    packet,
    signature,
    providerBackoffMs: providerStop ? Math.min(4_000, 1_000 * (2 ** Math.min(2, failedCount))) : 0,
    reason: providerStop
      ? 'provider route failed or hit its wait limit — switching route and retrying once after backoff'
      : noProgress
        ? 'no measurable progress last continuation — escalating route and changing strategy, still continuing'
        : repairStop
          ? 'failed or blocked step — changing approach and continuing in the same run'
          : 'not done yet and no genuine blocker',
  };
}

/**
 * Self-review facts and the plain progress line printed before a turn
 * ends or continues: re-read the task, list done, list still missing or
 * unverified, then carry on with the first missing item in this run.
 */
export function buildSelfReview(metrics = {}, { originalPrompt = '', verifyCommand = null, finalReply = null } = {}) {
  const { done, notDone, blocker, outcome } = buildDoneNotDone(metrics, { verifyCommand, originalPrompt, finalReply });
  const realTx = deriveRealTxState({ prompt: originalPrompt || metrics.reportPrompt || '', metrics });
  const realTxIssue = realTxFinishIssue(realTx);
  const reviewExtraUnmet = [];
  if (finalReply && isUnfinishedProse(finalReply)) reviewExtraUnmet.push({ item: 'finish the remaining deliverables the reply said were left', reason: 'the model reply said it is still not done' });
  if (realTxIssue) reviewExtraUnmet.push({ item: realTxIssue.item, reason: realTxIssue.reason });
  const cs = completionState(metrics, { extraUnmet: reviewExtraUnmet });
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
    const planTexts = plan.map((s) => String(s.text ?? '').toLowerCase());
    const planMentions = (text) => {
      const t = String(text ?? '').toLowerCase();
      return planTexts.some((line) => line.includes(t));
    };
    for (const item of done) {
      const filePath = /\b(?:created|edited|changed|wrote|deleted) (.+?)(?: \(\d+ lines\))?$/.exec(item)?.[1]
        ?.replace(/ \(\d+ lines\)$/, '');
      if (filePath) {
        if (!planMentions(filePath)) doneItems.push(item);
      } else if (/^check passed:/.test(item)) {
        // The plan checklist is the task count; a passing check is reported
        // in Checks, not added as an extra item on top of the plan.
        continue;
      } else if (!planMentions(item) && !mentions(item, [...planDone, ...planOpen])) {
        doneItems.push(item);
      }
    }
    missingItems = [...planOpen];
    for (const entry of notDone) {
      const item = String(entry.item ?? '').toLowerCase();
      // The plan is the task count. A pending project check belongs in
      // Checks, not as an extra plan item while files are still missing.
      if (/^verify:/.test(item) && planOpen.length) continue;
      const covered = !item || planTexts.some((line) => line.includes(item)) ||
        mentions(entry.item, [...planDone, ...planOpen]) ||
        [...planDone, ...planOpen].some((label) => String(label).toLowerCase().includes(item));
      if (!covered) missingItems.push(entry.item);
    }
  } else {
    doneItems = [...done];
    missingItems = notDone.map((e) => e.item);
  }
  // A verified check outranks stale todo bookkeeping: the files exist and the
  // check passed, so unticked plan boxes must not flip the report back to
  // "Not done" after the run already concluded verified. Partial/blocked runs
  // never print Done or task complete, even when every recorded box is ticked.
  const pureAnswerVerified = cs.state === 'verified' && cs.verifiedBy === 'plain answer' && notDone.length === 0;
  const completeAnswerVerified = cs.state === 'verified' && cs.verifiedBy === 'complete answer' && notDone.length === 0;
  const verifiedAll = pureAnswerVerified || completeAnswerVerified || (cs.state === 'verified' && outcome.status === 'verified' && notDone.length === 0);
  const answerOnly = outcome.status === 'answered' && cs.state !== 'verified' &&
    notDone.length === 0 && missingItems.length === 0 && cs.unmet.length === 0;
  if (verifiedAll) {
    for (const step of planOpen) if (!doneItems.includes(step)) doneItems.push(step);
    missingItems = [];
  } else if (missingItems.length === 0 && cs.unmet.length) {
    missingItems = [...cs.unmet];
  }
  doneItems = [...new Set(doneItems.filter(Boolean))];
  missingItems = [...new Set(missingItems.filter(Boolean))];
  const doneVerified = pureAnswerVerified || completeAnswerVerified || (cs.state === 'verified' && outcome.status === 'verified' && notDone.length === 0);
  // Done is shown only when the independent check actually passed. When it
  // did not, name what is still missing, without shortening paths to 80
  // characters or adding an "and N more" wall.
  if (!answerOnly && !doneVerified && !missingItems.length) {
    const fallback = cs.unmet.length ? cs.unmet : notDone.map((e) => e.item);
    missingItems = [...new Set((fallback.length ? fallback : ['the independent check did not pass yet']).filter(Boolean))];
  }
  const total = doneItems.length + missingItems.length;
  const joinShort = (items) => {
    const list = items.map((item) => clean(item, 900));
    if (list.length === 1) return list[0];
    if (list.length <= 4) return `${list.slice(0, -1).join('; ')} and ${list.at(-1)}`;
    return `${list.slice(0, 2).join('; ')}; plus ${list.length - 2} more (each listed in Not done yet)`;
  };
  const line = answerOnly
    ? 'Checked: answer only (no files, checks or deliverables to verify)'
    : doneVerified
      ? `Checked: ${total} of ${total} done, task complete and verified`
      : `Checked: ${doneItems.length} of ${total} done, still missing ${joinShort(missingItems)}`;
  const verdict = answerOnly
    ? 'Partial: answer only; no independent check ran'
    : doneVerified
      ? 'Done: all items verified'
      : `Not done: missing ${joinShort(missingItems)}`;
  const blockerLine = blocker ? `Blocker: ${clean(blocker, 200)}` : null;
  const checklist = buildTaskChecklist(metrics, { doneItems, missingItems, verifyCommand, originalPrompt, finalReply });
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
    completion: cs,
  };
}

/**
 * Short task list for the end of a run and /status: every request item
 * marked done, in progress or missing, plus each check and pass/fail.
 */
export function buildTaskChecklist(metrics = {}, { doneItems = null, missingItems = null, verifyCommand = null, originalPrompt = '', finalReply = null } = {}) {
  const plan = (Array.isArray(metrics.summaryPlan) ? metrics.summaryPlan : [])
    .filter((s) => s && String(s.text ?? '').trim());
  let done = doneItems;
  let missing = missingItems;
  if (!Array.isArray(done) || !Array.isArray(missing)) {
    const dn = buildDoneNotDone(metrics, { verifyCommand, originalPrompt, finalReply });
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
  const doneKeys = new Set(done.map((d) => clean(d, 90).toLowerCase()));
  if (plan.length) {
    for (const step of plan) {
      const text = clean(step.text, 90);
      const isDone = (step.done && !step.blocked) || doneKeys.has(text.toLowerCase());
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
  return [...review.checklistLines, ...(review.blockerLine ? [review.blockerLine] : []),
    completionLine(metrics, { originalPrompt }), review.verdict];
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
    'Rules for this continuation: before each write, re-read the pinned deliverable list from the original task; before claiming done, verify every item against the original prompt text. If the same tool call fails twice, do not repeat it: read the exact error, change approach, and continue.',
  ];
  if (decision.escalate) {
    lines.push('The last continuation made no measurable progress or hit a provider/check failure: switch route and change strategy — read the exact error/state first, take a different approach to the same item, and verify with a check. Do not stop for the user to type continue.');
  }
  const packetText = renderFailurePacket(decision.packet);
  if (packetText) lines.push(packetText);
  return lines.join('\n');
}

/** Narration line shown to the user when auto-continuing. */
export function autoContinueNarration(decision) {
  return `Not done yet — continuing with: ${decision.target}`;
}

/** Plain what-next text for an unverified stop. Never asks the owner to type continue. */
export function cleanScreenNextText(metrics = {}) {
  const providerOutage = ['provider_error', 'provider_wait_limit'].includes(metrics?.stopReason)
    || metrics?.providerFailureCategory === 'provider_unavailable';
  if (providerOutage) return 'the free service stopped answering; /resume retries when it is back';
  const stop = String(metrics?.stopReason || '');
  if (['local_check_failed', 'verification_failed', 'finish_check_failed'].includes(stop)) {
    return 'fix the missing items and rerun the check; /resume picks it up here';
  }
  if (['unverified_changes', 'resume_unverified'].includes(stop)) {
    return 'run the check on the changed files; /resume picks it up here';
  }
  if (stop === 'cancelled' || stop === 'interrupted') {
    return 'the run stopped early; /resume picks up the missing items';
  }
  return 'finish the missing items; /resume picks it up here';
}

/** Clean-screen Next line: provider outages stop once with /resume, never a continue loop. */
export function cleanScreenNextLine(metrics = {}) {
  return `Next: ${cleanScreenNextText(metrics)}. /details shows the full report.`;
}
