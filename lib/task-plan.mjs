/**
 * A live task plan for a long job.
 *
 * The `todo` tool already keeps a checklist in .termux-code/todo.json, but the
 * CLI only ever showed its raw tool output: one truncated blurt, then nothing
 * as steps completed. A long benchmark run could not be watched, and a killed
 * run lost the shape of the work even though the todo file survived.
 *
 * This module turns the todo tool's own text into a parsed plan, renders it as
 * a small board after every change (so steps stream as they happen), records a
 * bounded copy in the task checkpoint, and writes the closing report: what
 * changed, what was checked, and how the user can check it themselves.
 *
 * Pure functions only. The caller owns printing and persistence.
 */

import { stripVTControlCharacters } from 'node:util';

// One shared cap for the todo tool, plan board, checkpoint and resume.
// 100 covers a 46 or 60 item plan whole; anything longer is named in the
// report when it is cut, never dropped silently.
export const PLAN_STEPS_MAX = 100;
export const PLAN_STEP_CHARS = 160;
const BOARD_LINE = /^\s*\[(x| )\]\s+\d+\.\s+(.+?)\s*$/i;

const PROMPT_ACTION_START_RE = /^(?:(?:first|then|also|now|next),?\s+)?(?:create|write|add|update|fix|run|test|verify|build|make|generate|save|edit|refactor|delete|remove|document|describe|list|check|implement|install|configure|wire|export|include|prove)\b/i;
const PROMPT_STOP_ITEM_RE = /^(?:context|background|note|notes|constraints?|rules?)\s*:/i;

/**
 * Extract the deliverable checklist from the prompt itself. Bullets and
 * numbered items are the strongest signal; inline numbered lists and short
 * action sentences are the fallback. This is the pinned checklist the model
 * re-reads before each write and verifies item by item before claiming done.
 */
export function parsePromptDeliverables(prompt) {
  const text = String(prompt ?? '').split(/\n\n\[(?:Execution mode:|Skills|Skill:)/)[0]
    .replace(/\r/g, '');
  const seen = new Set();
  const items = [];
  const add = (raw) => {
    const item = String(raw ?? '').replace(/^\s*(?:[-*+\u2022]|\d+[.)])\s*/, '')
      .replace(/\s+/g, ' ').replace(/[.;]+$/, '').trim().slice(0, 180);
    if (item.length < 3 || PROMPT_STOP_ITEM_RE.test(item)) return;
    // A bare comparison/operator fragment (e.g. "===" pulled out of
    // "add(2, 3) === 5") is not a deliverable; it made verified runs
    // auto-continue forever on "still missing ===".
    if (/^[^\p{L}\p{N}]*$/u.test(item) || /^(?:===|!==|==|!=|=>|>=|<=|>|<)(?:\s|$)/.test(item)) return;
    const key = item.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    items.push(item);
  };
  const lines = text.split('\n');
  for (const line of lines) {
    const m = /^\s*(?:[-*+\u2022]|\d+[.)])\s+(.+)$/.exec(line);
    if (m) add(m[1]);
  }
  if (!items.length) {
    const inline = [...text.matchAll(/(?:^|(?<=[.!?])\s+|\n)(\d+[.)])\s+(.+?)(?=(?:\s+\d+[.)]\s+)|$)/g)];
    if (inline.length >= 2) for (const m of inline) add(m[2].split('\n')[0]);
  }
  if (!items.length) {
    const firstPara = lines.find((l) => l.trim() && !/^#/.test(l.trim())) || '';
    const splitAll = (parts) => parts.map((s) => s.trim()).filter(Boolean);
    const conjunction = splitAll(firstPara.split(/;|\s+then\s+|\s+and\s+/i));
    let clauses = conjunction.length >= 2 && conjunction.length <= 8 &&
      conjunction.every((s) => s.length >= 4 && PROMPT_ACTION_START_RE.test(s)) ? conjunction : [];
    if (!clauses.length) {
      const comma = splitAll(firstPara.split(/,\s*(?:and\s+)?/i));
      if (comma.length >= 2 && comma.length <= 8 && comma.every((s) => s.length >= 4 && PROMPT_ACTION_START_RE.test(s))) clauses = comma;
    }
    if (clauses.length >= 2) for (const clause of clauses) add(clause);
  }
  return items.slice(0, 16);
}

/** Prompt-first plan: deliverables, proof checks and the order to do them in. */
export function promptPlan(prompt) {
  const deliverables = parsePromptDeliverables(prompt);
  const text = String(prompt ?? '');
  const checks = [];
  for (const m of text.matchAll(/\b(?:node\s+--test|npm\s+test|pytest|node\s+--check|python3?\s+-m\s+py_compile|bash\s+-n)\b[^\n.;)]*/g)) {
    const command = m[0].replace(/\s+/g, ' ').trim().slice(0, 160);
    if (!checks.includes(command)) checks.push(command);
  }
  return { deliverables, checks: checks.slice(0, 6), order: deliverables };
}

/** Pinned checklist rows for the thinking notes and the live task board. */
export function pinnedChecklist(prompt, { done = [] } = {}) {
  const doneKeys = new Set((Array.isArray(done) ? done : []).map((d) => String(d ?? '').toLowerCase()));
  return parsePromptDeliverables(prompt).map((item, i) => ({
    n: i + 1,
    item,
    done: doneKeys.has(item.toLowerCase()),
  }));
}

/** How many step lines the todo board contains, including over-cap ones. */
export function countTodoBoardSteps(text) {
  let count = 0;
  for (const line of String(text ?? '').split(/\r?\n/)) if (BOARD_LINE.test(line)) count += 1;
  return count;
}

/** Parse the text `todo` returns: "2/4 done\n[x] 1. …\n[ ] 2. …". */
export function parseTodoBoard(text) {
  const steps = [];
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const match = line.match(BOARD_LINE);
    if (match) steps.push({ text: match[2].slice(0, PLAN_STEP_CHARS), done: match[1].toLowerCase() === 'x' });
  }
  return steps.slice(0, PLAN_STEPS_MAX);
}

/** Plain report note when a plan is longer than the shared cap. */
export function planLimitNotice(total, kept = PLAN_STEPS_MAX) {
  const n = Number(total);
  if (!Number.isFinite(n) || n <= PLAN_STEPS_MAX) return '';
  const stored = Number.isFinite(Number(kept)) ? Math.max(0, Math.min(Number(kept), PLAN_STEPS_MAX)) : PLAN_STEPS_MAX;
  return `Plan has ${n} steps; only the first ${stored} fit the ${PLAN_STEPS_MAX}-step cap, so ${n - stored} step(s) were not recorded.`;
}

/** Stable identity for "did the plan change?", not for display. */
export function planKey(steps = []) {
  return steps.map((s) => `${s.done ? 'x' : ' '}\u0000${s.text}`).join('\u0001');
}

function counted(steps) {
  return steps.filter((s) => s.done && !s.blocked).length;
}

/** The first unfinished step, or null when the plan is complete. */
export function currentStep(steps = []) {
  return steps.find((s) => !s.done) ?? null;
}

/** Plain board lines, with the current step marked. */
export function planLines(steps = []) {
  const lines = [];
  const total = steps.length;
  const done = counted(steps);
  const active = currentStep(steps);
  steps.forEach((step, i) => {
    if (step.done) lines.push(`✓ ${step.text}`);
    else if (active && step === active) lines.push(`▸ ${i + 1}. ${step.text}`);
    else lines.push(`○ ${i + 1}. ${step.text}`);
  });
  lines.push('');
  lines.push(`${done}/${total} steps done` + (total && done === total ? ' — plan complete' : active ? ' · next: ' + active.text : ''));
  return lines;
}

/** A style-free title so tests and non-TTY logs still read correctly. */
export function planTitle(steps = []) {
  return `plan ${counted(steps)}/${steps.length}`;
}

/** Bounded, checkpoint-safe copy. Text only, never ANSI or file contents. */
export function planRecord(steps = []) {
  return steps.slice(0, PLAN_STEPS_MAX).map((s) => ({
    text: String(s.text ?? '').replace(/\s+/g, ' ').trim().slice(0, PLAN_STEP_CHARS),
    done: s.done === true,
    ...(s.blocked === true ? { blocked: true } : {}),
  })).filter((s) => s.text);
}

/** Keep only a well-formed plan read back from a checkpoint. */
export function validatePlanRecord(value) {
  if (!Array.isArray(value)) return [];
  return planRecord(value.filter((s) => s && typeof s === 'object'));
}

/** "still open: a; b" for the recovery note, or ''. */
export function pendingPlanText(steps = []) {
  const open = steps.filter((s) => !s.done).map((s) => s.text);
  if (!open.length) return '';
  return open.slice(0, 5).join('; ') + (open.length > 5 ? ` (+${open.length - 5} more)` : '');
}

/**
 * The closing report. One line per fact the user needs to check the work:
 * which files changed, whether a real check passed, and the command to run.
 */
export function taskReport({ changed = [], plan = [], verification = 'not_run', command = null } = {}) {
  const files = [...changed];
  const lines = [];
  if (files.length) {
    const shown = files.slice(0, 4).join(', ');
    lines.push(`changed ${files.length} file${files.length === 1 ? '' : 's'}: ${shown}${files.length > 4 ? ` (+${files.length - 4})` : ''}`);
  } else {
    lines.push('no files changed');
  }
  if (verification === 'passed') lines.push(`checks passed${command ? ` (${command})` : ''}`);
  else if (verification === 'failed') lines.push(`checks failed${command ? ` (${command})` : ''} — fix that failure, then rerun it`);
  else if (verification === 'declined') lines.push(`checks were declined${command ? ` (${command})` : ''} — run it to verify`);
  else if (verification === 'timed_out') lines.push(`checks timed out${command ? ` (${command})` : ''} — rerun it to verify`);
  else if (verification === 'stale') lines.push(`check pending${command ? ` (${command})` : ''}: passed before the last edit, reruns automatically before finishing`);
  else if (command) lines.push(`checks not run — verify with: ${command}`);
  else lines.push('no project check was found; inspect the changed files');
  if (plan.length) {
    const open = pendingPlanText(plan.filter((s) => !s.blocked));
    const blockedCount = plan.filter((s) => s.blocked).length;
    // A plan the model marked done with nothing changed and nothing
    // verified is a claim, not a result; say so instead of "done".
    const claimOnly = !files.length && verification !== 'passed' && counted(plan) > 0;
    lines.push(`plan ${counted(plan)}/${plan.length} ${claimOnly ? 'marked done (no work observed, not counted as done)' : 'done'}` +
      (blockedCount ? ` · ${blockedCount} blocked` : '') +
      (open ? ` · still open: ${open}` : ''));
  }
  return lines;
}

// Investigation aids, not a completion claim. In particular, a single passing
// check can coexist with a failed check, unfinished plan, or provider drop.
export function interruptedTaskReport({ changed = [], plan = [], verification = 'not_run', observedCheck = null, pendingChecks = new Map() } = {}) {
  const safe = value => stripVTControlCharacters(String(value ?? ''))
    .replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ' ').trim().slice(0, 160);
  const files = [...changed];
  const steps = validatePlanRecord(plan);
  if (!files.length && !steps.length && !pendingChecks.size) return [];
  const lines = [files.length
    ? `Edits recorded this turn: ${files.length}`
    : 'No edits recorded this turn.'];
  for (const file of files.slice(0, 4)) lines.push(safe(file) || '(unnamed path)');
  if (files.length > 4) lines.push(`+ ${files.length - 4} more`);
  const status = {
    timed_out: 'Project check timed out.',
    runner_error: 'Project check could not finish.',
    failed: 'A project check failed during this turn.',
    passed: 'A project check passed during this turn.',
    declined: 'Project check was not approved.',
    stale: 'Check pending: a project check passed before the last edit and reruns before finishing.',
  };
  if (pendingChecks.size) {
    for (const [command, state] of [...pendingChecks].slice(0, 4)) {
      lines.push((state === 'failed' ? 'Failed check: ' : 'Check pending (reruns before finishing): ') + safe(command));
    }
    if (pendingChecks.size > 4) lines.push(`+ ${pendingChecks.size - 4} more unresolved checks`);
  } else {
    lines.push(Object.hasOwn(status, verification) ? status[verification]
      : observedCheck === 'passed' ? 'A local check passed during this turn.'
      : observedCheck === 'failed' ? 'A local check failed during this turn.'
      : 'No project check result recorded.');
  }
  const next = currentStep(steps);
  if (next) lines.push(`Open plan item: ${safe(next.text)}`);
  // Exact, never vague: the deciding check, why it does not count,
  // and the next step that settles it.
  const pending = [...pendingChecks].find(([, state]) => state === 'failed') || [...pendingChecks][0];
  if (pending) {
    const [command, state] = pending;
    lines.push(state === 'failed'
      ? `Check failed — check: ${safe(command)}. Why: it ran and failed. Next: fix what it reports, then rerun: ${safe(command)}.`
      : `Check pending — check: ${safe(command)}. Why: it passed, then an edit landed after it, so the pass covered the old files. Next: rerun it on the final files: ${safe(command)}.`);
  } else {
    const why = {
      timed_out: 'the project check timed out instead of finishing',
      runner_error: 'the project check could not run to completion',
      failed: 'a project check failed during this turn',
      passed: 'a check passed, but the turn was interrupted before the whole task concluded',
      declined: 'the project check was not approved, so it never ran',
      stale: 'a project check passed before the last edit, so the pass covered the old files',
    }[verification] || 'no project check result was recorded';
    lines.push(`Check pending — check: the project check. Why: ${why}. Next: rerun the project check on the final files.`);
  }
  return lines;
}
