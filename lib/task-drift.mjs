/**
 * Task-drift guard (J, 2026-12-17): "sometimes it doesn't know what
 * task it's actually doing, like it gets caught up in something else."
 *
 * The spec anchor (lib/spec-files.mjs) pinned deliverables once, as a
 * user note at turn start. Twenty tool results later it was buried:
 * nothing in the live context said what the task was, which
 * deliverables were still open, or that a side quest was a side
 * quest. Finish gates caught drift at the end; the steps were already
 * spent.
 *
 * This module keeps the anchor pinned and judges drift while it
 * happens:
 *   - taskAnchor() extracts the goal, named deliverables, pinned
 *     values/commands and the check from the original prompt.
 *   - withTaskAnchor() rewrites a marked block in the system message
 *     every step (same pattern as runtime planning), so the verbatim
 *     ask and the open deliverables are always in context, never
 *     buried under tool output.
 *   - driftStep() flags a step that serves no named deliverable:
 *     writing an unrelated file while a named one is missing, or
 *     researching on after work has started / past a small allowance.
 *     The caller caps the streak, re-anchors, escalates the route on
 *     repeat drift, and records side work in metrics for the report.
 *
 * Pure functions only. No tool, permission or provider decisions.
 */
import { creationNamedFiles, updateNamedFiles, specLiterals, specCommands } from './spec-files.mjs';
import { isTestFilePath } from './verify.mjs';

const START = '\n\n<!-- termux-code:task-anchor:start -->\n';
const END = '\n<!-- termux-code:task-anchor:end -->';
const ANCHOR_RE = /\n\n<!-- termux-code:task-anchor:start -->\n[\s\S]*?\n<!-- termux-code:task-anchor:end -->/g;

const oneLine = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** The pinned task: verbatim ask, deliverables, values, commands, check. */
export function taskAnchor(prompt, { outputFile = null, checkCommand = null } = {}) {
  const text = String(prompt ?? '').split(/\n\n\[(?:Execution mode:|Skills|Skill:)/)[0].trim();
  const deliverables = [...new Set([
    ...creationNamedFiles(text),
    ...updateNamedFiles(text),
    ...(outputFile ? [outputFile] : []),
  ])];
  return {
    prompt: text.slice(0, 1200),
    goal: oneLine(text, 140),
    deliverables,
    literals: specLiterals(text),
    commands: specCommands(text),
    checkCommand: checkCommand || null,
  };
}

/**
 * Rewrite the anchor block in the system message for this step.
 * `doneFiles` are deliverables observed written; `openPlan` names the
 * current plan step. The verbatim ask rides along so a model deep in
 * tool output still sees the actual task, not its drifted version.
 */
export function withTaskAnchor(system, anchor, { doneFiles = [], openPlan = null, verified = false } = {}) {
  const base = String(system ?? '').replace(ANCHOR_RE, '');
  if (!anchor?.prompt) return base;
  const done = new Set(doneFiles);
  const lines = [
    '[Task anchor — this is the task, every step]',
    `Original ask, verbatim: ${anchor.prompt}`,
  ];
  if (anchor.deliverables.length) {
    lines.push('Deliverables: ' + anchor.deliverables
      .map((f) => `${f} (${done.has(f) ? 'written' : 'still open'})`).join(', ') + '.');
  }
  if (anchor.literals.length) lines.push(`Exact values: ${anchor.literals.join(', ')}.`);
  if (anchor.commands.length) lines.push(`Exact commands: ${anchor.commands.join(', ')}.`);
  if (anchor.checkCommand) lines.push(`Check that proves it: ${anchor.checkCommand}.`);
  if (openPlan) lines.push(`Current step (work ONLY this step): ${oneLine(openPlan, 140)}.`);
  // Stay-on-task contract (J 2026-12-24): done criteria + evidence
  // rule re-anchored every step, tiny. A step/deliverable is done
  // only with tool evidence (read back, test output, live probe);
  // model prose is never evidence, and facts (numbers, paths, URLs,
  // prices, names) must come from tool output or the ask verbatim.
  const open = anchor.deliverables.filter((f) => !done.has(f));
  lines.push(`Done means: ${anchor.deliverables.length ? `every deliverable written and read back${anchor.checkCommand ? ` and ${anchor.checkCommand} passing` : ' and its check passing'}` : 'the ask answered from tool evidence'}${verified ? ' — check evidence: PASSED' : ' — check evidence: not yet'}.`);
  if (open.length) lines.push(`Not done yet: ${open.join(', ')}. Do not claim these done.`);
  lines.push('Evidence rule: never state a number, path, URL, price, name, or test result that did not appear in tool output or the original ask. If you do not have it from a tool, get it with a tool or say unverified.');
  lines.push('Before every write, re-read the Deliverables above and confirm the exact target path. Before claiming done, verify each item against the original ask; an unproven item means keep working.');
  lines.push('If the same tool call fails twice, do not repeat it: read the exact error and change approach.');
  lines.push('Work that does not serve a deliverable above is side work: do not start it. If you are in a side quest, stop and return to the next open deliverable.');
  return base + START + lines.join('\n') + END;
}

const WRITE_TOOLS = new Set(['write_file', 'append_file', 'edit_file', 'multi_edit', 'apply_patch']);
const RESEARCH_TOOLS = new Set(['web_search', 'fetch_url']);
// Files a task legitimately touches without naming them: project
// config, docs, ignore files. Writing these is not drift by itself.
const SUPPORT_FILE = /(^|\/)(package\.json|package-lock\.json|README(\.md)?|\.gitignore|tsconfig\.json|pyproject\.toml|requirements\.txt|Makefile)$/i;

const stemOf = (p) => String(p ?? '').split('/').pop().replace(/\.[^.]+$/, '').toLowerCase();

/**
 * Judge one step's calls against the anchor. Returns
 * { drift, sideWork: [{what, why}], reason } — drift only when the
 * step served no named deliverable and did side work instead:
 *   - writing a file that is not a deliverable, its test, or a
 *     support file, while a deliverable is still missing;
 *   - research after a deliverable was already written, or past
 *     four research steps with deliverables still missing (the
 *     research-how allowance; gathering forever is the rabbit hole).
 * Reads, greps, checks, todos and shell work are never drift here:
 * exploring the project is how the deliverable gets built.
 */
export function driftStep({ calls = [], anchor, changedFiles = [], researchSteps = 0 } = {}) {
  const deliverables = anchor?.deliverables ?? [];
  if (!deliverables.length || !calls.length) return { drift: false, served: false, sideWork: [], reason: null };
  const changed = new Set(changedFiles);
  const missing = deliverables.filter((f) => !changed.has(f));
  if (!missing.length) return { drift: false, served: true, sideWork: [], reason: null };
  const serves = (path) => {
    const p = String(path ?? '').replace(/^\.\//, '');
    if (!p) return false;
    if (deliverables.includes(p) || SUPPORT_FILE.test(p)) return true;
    if (isTestFilePath(p) && deliverables.some((d) => stemOf(d) === stemOf(p).replace(/\.(test|spec)$/, ''))) return true;
    // A helper beside a deliverable in the same directory can serve
    // it; only flag writes elsewhere or with an unrelated stem when
    // the deliverable names a directory.
    return false;
  };
  const sideWork = [];
  let served = false;
  const mentionsDeliverable = (text) => deliverables.some((d) =>
    String(text ?? '').includes(d) || String(text ?? '').includes(d.split('/').pop()));
  for (const call of calls) {
    const argsText = JSON.stringify(call.args ?? {});
    if (WRITE_TOOLS.has(call.name)) {
      const path = call.args?.path;
      if (serves(path)) served = true;
      else if (path) sideWork.push({ what: String(path), why: 'file is not a named deliverable' });
    } else if (RESEARCH_TOOLS.has(call.name)) {
      const anyWritten = deliverables.some((f) => changed.has(f));
      if (anyWritten || researchSteps > 4) {
        sideWork.push({ what: call.name, why: anyWritten
          ? 'research after deliverable work started, with deliverables still open'
          : 'research past the allowance with deliverables still open' });
      } else served = true;
    } else if (['read_file', 'read_range', 'read_files', 'grep', 'glob', 'outline'].includes(call.name)) {
      // Reading the side file it invented is the drift continuing,
      // not exploration: live 2026-12-17 fs_utils.mjs was read and
      // re-read for 20 steps while src/store.mjs never existed, and
      // each read reset every streak guard. Only reading a named
      // deliverable (or its directory) serves the task.
      if (mentionsDeliverable(argsText)) served = true;
      else if (changed.size && [...changed].some((f) => !deliverables.includes(f) && argsText.includes(f))) {
        sideWork.push({ what: call.name, why: 're-reading side work while deliverables are still open' });
      }
    } else if (call.name === 'todo_write' || call.name === 'todo') {
      // A plan anchored on the side file is drift with a checklist:
      // the live run's plan was 4/4 done on fs_utils.mjs alone.
      if (mentionsDeliverable(argsText)) served = true;
      else sideWork.push({ what: call.name, why: 'plan names no deliverable' });
    } else if (call.name === 'bash' || call.name === 'run_tests') {
      if (mentionsDeliverable(argsText) || /node --test|npm test|pytest|py_compile/.test(argsText)) served = true;
      else if ([...changed].some((f) => !deliverables.includes(f) && argsText.includes(f))) {
        sideWork.push({ what: call.name, why: 'checking side work while deliverables are still open' });
      }
    }
    // Anything else is neutral: neither drift nor progress, so it
    // must not reset the drift streak.
  }
  if (served || !sideWork.length) return { drift: false, served, sideWork: [], reason: null };
  return {
    drift: true,
    served: false,
    sideWork,
    reason: `step served no named deliverable; still open: ${missing.join(', ')}`,
  };
}

/** The re-anchor handed back when drift is capped. */
export function driftNote({ anchor, missing = [], sideWork = [] } = {}) {
  const side = sideWork.map((s) => s.what).join(', ');
  return `[Task drift] That step was side work (${side}), not the task. ` +
    `Back to your task: ${anchor?.goal || 'the original ask'}. ` +
    `Next unfinished deliverable: ${missing[0] || 'the check'}. ` +
    `Your next tool call must serve it directly — write or edit ${missing[0] || 'the deliverable'}, ` +
    'or run its check. Do not research, read unrelated files, or fix unasked things first.';
}
