/**
 * Turn-quality controls for a real model on multi-step work.
 *
 * These are deliberately small, deterministic messages the loop can inject
 * from observed state (tool calls, failures, repeated reads), never from the
 * model's own prose. They are pure so tests can pin the wording and the
 * conditions without a provider.
 */

import { installHint, missingCommandRecovery, missingShellCommand, suggestToolFix, unsupportedCommandOption } from './errors.mjs';
import { MAX_SINGLE_WRITE_CHARS, SAFE_CHUNK_CHARS } from './large-write.mjs';

/** How many times the failure retry nudge may fire in one turn. The loop
 * (bin/termux-code.mjs) counts; the nudge itself only renders the attempt
 * it is given. Past this, the model has had its diagnoses — repeating the
 * same nudge again just burns steps. */
export const MAX_RETRY_NUDGES = 3;

export const PLAN_FIRST_NUDGE =
  'Before changing anything (before your first tool call), plan first from the original prompt: list the deliverables, ' +
  'the check that proves each one, and the order to do them in. Record that pinned checklist with todo_write ' +
  '(3-8 short steps, for example: reading the files, building each deliverable, running the checks, reporting the result). ' +
  'Then work the steps in order and mark each done only when an observed result proves it. ' +
  'Before every write, re-read the deliverable list; before claiming done, verify each item against the original prompt text. ' +
  'Do not describe the plan without recording it.';

/** Guard text pinned before a write call: exact file check + deliverable re-read. */
export function beforeWriteReminder({ path = '', deliverables = [] } = {}) {
  const list = (Array.isArray(deliverables) ? deliverables : []).slice(0, 8);
  return `[Before write] Exact target path: ${path || '(missing path; check the exact workspace path before writing)'}. ` +
    (list.length ? `Re-read the pinned deliverables: ${list.join(' | ')}. ` : 'Re-read the original prompt deliverables. ') +
    'Write only the next open deliverable; do not write a side file.';
}

/** Guard text for the finish check: each prompt item needs observed proof. */
export function verifyEachItemReminder(deliverables = []) {
  const list = (Array.isArray(deliverables) ? deliverables : []).slice(0, 12);
  if (!list.length) return 'Before claiming done, re-read the original prompt and verify each requested item against observed files, checks or fetched pages.';
  return `Before claiming done, verify each prompt item against the original prompt text: ${list.join(' | ')}. ` +
    'An item without observed proof is not done; continue working on it in this run.';
}

export const MUTATING_TOOLS = new Set([
  'write_file', 'append_file', 'edit_file', 'multi_edit', 'apply_patch', 'delete_file', 'move_file', 'bash', 'run_tests',
]);

/** True when this batch would change files before any plan exists. */
export function needsPlanFirst({ enabled = false, coding = false, step = 0, planSteps = [], toolCalls = [] } = {}) {
  if (!enabled || !coding || (planSteps || []).length) return false;
  const calls = Array.isArray(toolCalls) ? toolCalls : [];
  // The plan belongs before the first tool call, not only before a write.
  // A todo write is only a plan when it actually carries steps.
  const planned = calls.some((c) =>
    (c?.name === 'todo' && c?.args?.action === 'write' && Array.isArray(c?.args?.items) && c.args.items.length > 0) ||
    (c?.name === 'todo_write' && Array.isArray(c?.args?.items) && c.args.items.length > 0));
  if (planned) return false;
  return calls.some((c) => c && typeof c.name === 'string' && c.name !== 'checkpoint');
}

/**
 * Refuse a single oversized write before it reaches disk. A truncated reply
 * leaves a half file that later steps then "fix"; write_file + append_file
 * chunks are recoverable and fit a small output cap. The limit sits where
 * even the native 4,096-token reply cap truncates, so the refusal fires
 * before truncation does — the old 24,000 never did. Returns '' when allowed.
 */
export function largeWriteRefusal(chars, { limit = MAX_SINGLE_WRITE_CHARS, chunkChars = SAFE_CHUNK_CHARS } = {}) {
  if (!Number.isFinite(chars) || chars <= limit) return '';
  const chunk = Math.max(400, Number(chunkChars) || SAFE_CHUNK_CHARS);
  return `Large write refused: ${chars} characters is over the ${limit}-character single-write limit; ` +
    'one reply cannot carry that much and would be cut off mid-write. Nothing was written. ' +
    `Write the first chunk with write_file (at most ~${chunk} characters, ending at a line boundary), ` +
    `then append_file each next chunk of at most ~${chunk} characters until the file is complete. ` +
    'Do not shrink it to a stub to make it fit.';
}

/** The retry instruction for a failed tool, excluding deliberate refusals. */
export const POLICY_REFUSAL = /^(?:Blocked by a project hook|Tool "[^"]+" is not available|Plan mode is on|Permission denied|Destructive step not run|.+ is excluded by \.termux-code\/config|Command not allowed by \.termux-code\/config|Large write refused)/;

/**
 * Immediate recovery guidance appended to a failed shell/tool result before
 * it goes back to the model (2026-12-21). The model sees the real error AND
 * the concrete fix to try (wrong flag, missing binary/pkg install, wrong
 * path, permission, syntax, timeout) on every provider route, so one failed
 * command never ends the task. Returns '' when there is nothing to add.
 */
export function toolFailureGuidance({ name = '', result = '', args = {}, env = process.env } = {}) {
  const text = String(result ?? '').trim();
  if (!text) return '';
  const isShell = name === 'bash' || name === 'run_tests';
  const advice = [];
  const add = (line) => {
    const value = String(line ?? '').trim();
    if (value && !advice.includes(value)) advice.push(value);
  };
  if (isShell) {
    const exitMatch = /^exit (\d+)\r?(?:\n|$)/.exec(text);
    const code = exitMatch ? Number(exitMatch[1]) : null;
    if (/^Command timed out after /i.test(text)) {
      add('Timeout: narrow the command, raise timeout_s within the tool limit, or run a long job with the process tool, then retry; do not rerun it unchanged.');
    } else if (/^Command interrupted/i.test(text)) {
      add('The command was interrupted; rerun it if the task still needs it.');
    } else if (code === 127) {
      const missing = missingShellCommand(text) ||
        String(args?.command ?? '').trim().split(/\s+/)[0]?.split('/').pop() || 'the command';
      const dep = missingCommandRecovery(text, env);
      const install = installHint(missing);
      if (dep) add(dep);
      else if (install) add(`Wrong or missing binary: check \`command -v ${missing}\`; if missing install it with \`${install}\` (auto-approved), check \`command -v ${missing}\` again, then retry.`);
      else add(`Wrong or missing binary: check the name with \`command -v ${missing}\`; on Termux install it with \`pkg install -y <package>\`, then retry.`);
    } else {
      if (code === 126) add('Permission denied running that file: make it executable (chmod +x) or start it with its interpreter (sh/node), then retry.');
      const rejected = unsupportedCommandOption(text);
      if (rejected) add(`Wrong option ${rejected}: check that subcommand's --help and replace or remove ${rejected} with a supported flag, then retry.`);
      if (/no such file or directory|cannot find|ENOENT|not such file/i.test(text) && /[/\\.]/.test(text)) {
        add('Wrong path: use list_dir (or ls) to find the exact path, then retry with it; create the file if it is missing.');
      }
      if (/permission denied|EACCES|EPERM|operation not permitted/i.test(text)) {
        add('Permission denied: work inside $HOME or fix permissions on the exact path, then retry; do not repeat the same path unchanged.');
      }
      if (/syntaxerror|unexpected token|syntax check failed|parse error|invalid syntax/i.test(text)) {
        add('Syntax error: read the exact file and line in the error, fix that line, run the syntax check, then retry.');
      }
      if (/assertion|expected .*actual|test failed|failing tests|not ok/i.test(text)) {
        add('The check failed: read the failing test/output, fix the implementation or code it names, and rerun the same check; do not weaken tests.');
      }
    }
  }
  const fix = suggestToolFix({ name, result: text, args });
  if (fix) add(fix);
  if (!advice.length) {
    add(isShell
      ? 'Read the error output, fix the cause, then rerun the command; do not repeat it unchanged.'
      : 'Read the error, fix the call or file, then retry this tool; do not repeat the same failed call.');
  }
  return `\n[Recovery] ${advice.join(' ')}`;
}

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
export function largeWriteNote(chars, { limit = MAX_SINGLE_WRITE_CHARS, chunkChars = SAFE_CHUNK_CHARS } = {}) {
  if (!Number.isFinite(chars) || chars <= limit) return '';
  const chunk = Math.max(400, Number(chunkChars) || SAFE_CHUNK_CHARS);
  return `\n\n[Large single write: ${chars} characters. Check that the file reached disk completely; ` +
    `for files this size write the first chunk with write_file and append_file the rest in chunks of at most ~${chunk} characters so a truncated reply cannot leave a half file.]`;
}

/** Stable key for "the same read" (path plus range). */
export function readKey(call) {
  if (!call || !['read_file', 'read_files', 'read_range'].includes(call.name)) return null;
  const a = call.args || {};
  const target = a.path ?? a.paths ?? '';
  return `${call.name}:${typeof target === 'string' ? target : JSON.stringify(target)}:${a.offset ?? ''}:${a.limit ?? ''}`;
}
