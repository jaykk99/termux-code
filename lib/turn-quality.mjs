/**
 * Turn-quality controls for a real model on multi-step work.
 *
 * These are deliberately small, deterministic messages the loop can inject
 * from observed state (tool calls, failures, repeated reads), never from the
 * model's own prose. They are pure so tests can pin the wording and the
 * conditions without a provider.
 */

import { missingCommandRecovery, suggestToolFix, unsupportedCommandOption } from './errors.mjs';
import { MAX_SINGLE_WRITE_CHARS, SAFE_CHUNK_CHARS } from './large-write.mjs';

/** How many times the failure retry nudge may fire in one turn. The loop
 * (bin/termux-code.mjs) counts; the nudge itself only renders the attempt
 * it is given. Past this, the model has had its diagnoses — repeating the
 * same nudge again just burns steps. */
export const MAX_RETRY_NUDGES = 3;

export const PLAN_FIRST_NUDGE =
  'Before changing anything, write a short plan with todo_write: 3-6 concrete steps ' +
  '(inspect, implement, verify). Then work the steps in order and mark each done only ' +
  'when an observed result proves it. Do not describe the plan without recording it.';

export const MUTATING_TOOLS = new Set([
  'write_file', 'append_file', 'edit_file', 'multi_edit', 'apply_patch', 'delete_file', 'move_file', 'bash', 'run_tests',
]);

/** True when this batch would change files before any plan exists. */
export function needsPlanFirst({ enabled = false, coding = false, step = 0, planSteps = [], toolCalls = [] } = {}) {
  if (!enabled || !coding || (planSteps || []).length) return false;
  const calls = Array.isArray(toolCalls) ? toolCalls : [];
  // Reading a file first is fine; the gate is about acting before planning.
  // A todo write is only a plan when it actually carries steps.
  const planned = calls.some((c) =>
    (c?.name === 'todo' && c?.args?.action === 'write' && Array.isArray(c?.args?.items) && c.args.items.length > 0) ||
    (c?.name === 'todo_write' && Array.isArray(c?.args?.items) && c.args.items.length > 0));
  if (planned) return false;
  return calls.some((c) => MUTATING_TOOLS.has(c?.name));
}

/**
 * Refuse a single oversized write before it reaches disk. A truncated reply
 * leaves a half file that later steps then "fix"; write_file + append_file
 * chunks are recoverable and fit a small output cap. The limit sits where
 * even the native 4,096-token reply cap truncates, so the refusal fires
 * before truncation does — the old 24,000 never did. Returns '' when allowed.
 */
export function largeWriteRefusal(chars, { limit = MAX_SINGLE_WRITE_CHARS } = {}) {
  if (!Number.isFinite(chars) || chars <= limit) return '';
  return `Large write refused: ${chars} characters is over the ${limit}-character single-write limit; ` +
    'one reply cannot carry that much and would be cut off mid-write. Nothing was written. ' +
    `Write the first chunk with write_file (at most ~${SAFE_CHUNK_CHARS} characters, ending at a line boundary), ` +
    `then append_file each next chunk of at most ~${SAFE_CHUNK_CHARS} characters until the file is complete. ` +
    'Do not shrink it to a stub to make it fit.';
}

/** The retry instruction for a failed tool, excluding deliberate refusals. */
export const POLICY_REFUSAL = /^(?:Blocked by a project hook|Tool "[^"]+" is not available|Plan mode is on|Permission denied|Destructive step not run|.+ is excluded by \.termux-code\/config|Command not allowed by \.termux-code\/config|Large write refused)/;

/** A retry instruction that carries the actual failure text.
 *
 * Escalates with `attempt` (1-based, capped by MAX_RETRY_NUDGES in the
 * loop): the first nudge is the generic "try a different approach"; from
 * the second on it names the exact failing call and appends the most
 * likely fix for that failure from lib/errors.mjs, so a model that keeps
 * calling failing tools step after step gets a fresh diagnosis instead
 * of the raw error text again. From the third on it also says not to
 * repeat an approach that already failed. Attempt 1 renders exactly
 * what it always did.
 */
export function retryDifferentApproach(failure, { changed = [], read = [], attempt = 1 } = {}) {
  const n = Math.max(1, Math.floor(Number(attempt) || 1));
  const result = String(failure?.result ?? '').trim().slice(0, 1200);
  const name = failure?.name || 'the last tool';
  const rejected = ['bash', 'run_tests'].includes(name) ? unsupportedCommandOption(result) : null;
  const dependency = ['bash', 'run_tests'].includes(name) ? missingCommandRecovery(result) : '';
  const learned = [
    changed.length ? `Files already changed: ${changed.slice(0, 8).join(', ')}.` : '',
    read.length ? `Files already inspected: ${read.slice(0, 8).join(', ')}.` : '',
  ].filter(Boolean).join(' ');
  // From the second nudge on, name the exact call that failed and the
  // most likely fix for it. The identifying argument (path, command,
  // pattern, URL) is what the model needs to stop repeating the call.
  let escalation = '';
  if (n >= 2) {
    const args = failure?.args || {};
    const target = args.path ?? args.command ?? args.pattern ?? args.url ?? args.file ?? '';
    const call = target ? `${name}(${JSON.stringify(String(target).slice(0, 120))})` : `${name}(…)`;
    const fix = suggestToolFix({ name, result, args });
    escalation = `\nThe failing call was ${call}.${fix ? ` Most likely fix: ${fix}` : ''}`;
  }
  if (n >= 3) {
    escalation += `\nThis is attempt ${n} on the same failure. Do not repeat any approach that already failed; use the fix above, or say what blocks the task.`;
  }
  return (
    `The last tool (${name}) failed and you have not recovered from it. Do not claim success and do not repeat the same call. ` +
    `Read this error, then try a different approach or different arguments: ${result || '(no error text)'}` +
    (rejected ? `\nCheck the exact subcommand's --help or its local argument parser through normal permissions. Remove or replace ${rejected} only after checking the supported options; do not guess another flag.` : '') +
    (dependency ? `\n${dependency}` : '') +
    (learned ? `\n${learned}` : '') +
    escalation +
    '\nIf the task truly cannot be completed, say exactly what blocked it and what you tried.'
  );
}

export const VERIFY_BEFORE_FINISH_NUDGE =
  'This task produced or changed an artifact, but no verification has passed. Before the final answer, ' +
  'run a check that exercises what you built (the project test command, a node/python run, or a small ' +
  'assertion script), read its output, and only then finish. A check that only exercises mock data is ' +
  'not verification of real behaviour; verify against the real thing. If no check is possible, say so ' +
  'and name what remains unverified.';

/** One duplicate-read note, with the step it was first seen. */
export function alreadyReadNote(step) {
  return `\n\n[You have already seen this file at step ${step}; nothing in it has changed since. ` +
    'Use what you have, or read a different file instead of the same one again.]';
}

export const PARALLEL_READS_NOTE =
  '\n\n[Several independent files are being read one step at a time. ' +
  'Ask for the next set of unrelated reads in one step so they can run together.]';

/** Large writes are more likely to be truncated by a small model output cap. */
export function largeWriteNote(chars, { limit = MAX_SINGLE_WRITE_CHARS } = {}) {
  if (!Number.isFinite(chars) || chars <= limit) return '';
  return `\n\n[Large single write: ${chars} characters. Check that the file reached disk completely; ` +
    `for files this size write the first chunk with write_file and append_file the rest in chunks of at most ~${SAFE_CHUNK_CHARS} characters so a truncated reply cannot leave a half file.]`;
}

/** Stable key for "the same read" (path plus range). */
export function readKey(call) {
  if (!call || !['read_file', 'read_files', 'read_range'].includes(call.name)) return null;
  const a = call.args || {};
  const target = a.path ?? a.paths ?? '';
  return `${call.name}:${typeof target === 'string' ? target : JSON.stringify(target)}:${a.offset ?? ''}:${a.limit ?? ''}`;
}
