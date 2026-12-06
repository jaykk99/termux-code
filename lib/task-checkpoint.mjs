/**
 * Durable task checkpoints for the Termux CLI.
 *
 * A phone kills background processes. A turn that stopped at a step budget or
 * a provider failure used to disappear with the process, so the next run in
 * the same project started as if no work had happened. This module keeps one
 * small record per workspace under .termux-code/task-checkpoint.json so a
 * later turn can say what had been inspected, changed or checked.
 *
 * The file is untrusted input on the way back in: it is opened with O_NOFOLLOW,
 * must be a regular file under CHECKPOINT_LIMIT bytes, and a record written for
 * another workspace is ignored so two projects never share task state. The
 * record is reference material, never instructions, and never proof that the
 * files it mentions still look the same.
 */
import { constants, promises as fs } from 'node:fs';
import path from 'node:path';
import { planRecord, validatePlanRecord } from './task-plan.mjs';

export const CHECKPOINT_DIR = '.termux-code';
export const CHECKPOINT_NAME = 'task-checkpoint.json';
// 8 KiB: the record now carries the todo plan (bounded at 20 short steps) so
// a resumed run knows which steps were done, not just that work happened.
export const CHECKPOINT_LIMIT = 8192;
export const PROMPT_LIMIT = 240;
const VERSION = 1;
const OPEN_STATUSES = new Set(['open', 'interrupted']);
const MAX_URLS = 5;
const URL_LIMIT = 200;
const REASON_LIMIT = 40;
const DATE_LIMIT = 40;

export function checkpointPath(root) {
  return path.join(path.resolve(root), CHECKPOINT_DIR, CHECKPOINT_NAME);
}

function oneLine(value, limit) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, limit);
}

function urlList(value) {
  if (!Array.isArray(value)) return [];
  return value
    .filter((u) => typeof u === 'string')
    .map((u) => oneLine(u, URL_LIMIT))
    .filter(Boolean)
    .slice(0, MAX_URLS);
}

/**
 * Build the record for a turn that is stopping early. Only bounded, already
 * observed fields are kept: no tool output, no model prose, no file contents.
 */
export function checkpointSnapshot(progress = {}, { prompt = '', stopReason = '', sessionId = null, plan = [] } = {}) {
  const visited = progress.visitedUrls instanceof Set ? progress.visitedUrls : new Set();
  const wanted = Array.isArray(progress.urls) ? progress.urls : [];
  return {
    version: VERSION,
    status: 'open',
    updated: new Date().toISOString(),
    prompt: oneLine(prompt, PROMPT_LIMIT),
    // Which session left this behind (null = no session). A checkpoint is
    // per-session, not just per-workspace: a run in another session must
    // never resume it, and a stale record from an old session must never
    // hijack a new run (live 2026-12-02: an autopilot run resumed a
    // one-shot's unfinished checkpoint and did that job instead).
    sessionId: typeof sessionId === 'string' && sessionId ? sessionId.slice(0, 128) : null,
    coding: progress.coding === true,
    inspected: progress.inspected === true,
    changed: progress.changed === true,
    tested: progress.tested === true,
    blocked: progress.blocked === true,
    remainingUrls: urlList(wanted.filter((u) => !visited.has(u))),
    plan: planRecord(plan),
    stopReason: oneLine(stopReason, REASON_LIMIT),
  };
}

/** Accept only a well-formed record that belongs to this exact workspace. */
export function validateTaskCheckpoint(value, workspace) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (value.version !== VERSION) return null;
  if (typeof workspace !== 'string' || value.workspace !== workspace) return null;
  if (!OPEN_STATUSES.has(value.status)) return null;
  return {
    status: value.status,
    updated: oneLine(value.updated, DATE_LIMIT),
    prompt: oneLine(value.prompt, PROMPT_LIMIT),
    sessionId: typeof value.sessionId === 'string' && value.sessionId ? value.sessionId.slice(0, 128) : null,
    coding: value.coding === true,
    inspected: value.inspected === true,
    changed: value.changed === true,
    tested: value.tested === true,
    blocked: value.blocked === true,
    remainingUrls: urlList(value.remainingUrls),
    plan: validatePlanRecord(value.plan),
    stopReason: oneLine(value.stopReason, REASON_LIMIT),
  };
}

/**
 * Best-effort write. Returns the path written, or null when the workspace is
 * not writable, the record would exceed the size limit, or .termux-code is a
 * symlink or file we must not write through.
 */
export async function writeTaskCheckpoint(root, record) {
  const workspace = path.resolve(root);
  const dir = path.join(workspace, CHECKPOINT_DIR);
  try {
    let stat;
    try {
      stat = await fs.lstat(dir);
    } catch (err) {
      if (err?.code !== 'ENOENT') return null;
      await fs.mkdir(dir, { recursive: true });
      stat = await fs.lstat(dir);
    }
    if (!stat.isDirectory()) return null;
    const payload = JSON.stringify({ ...record, version: VERSION, workspace });
    if (Buffer.byteLength(payload) > CHECKPOINT_LIMIT) return null;
    const tmp = path.join(dir, `.${CHECKPOINT_NAME}.tmp`);
    await fs.writeFile(tmp, payload, 'utf8');
    await fs.rename(tmp, path.join(dir, CHECKPOINT_NAME));
    return path.join(dir, CHECKPOINT_NAME);
  } catch {
    return null;
  }
}

/**
 * Read the checkpoint for this workspace. Always total: a missing, corrupt,
 * oversized, symlinked or foreign record reads as null so recovery can never
 * break startup.
 */
export async function readTaskCheckpoint(root) {
  const workspace = path.resolve(root);
  let handle;
  try {
    handle = await fs.open(checkpointPath(workspace), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > CHECKPOINT_LIMIT) return null;
    const bytes = Buffer.alloc(CHECKPOINT_LIMIT + 1);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead > CHECKPOINT_LIMIT) return null;
    return validateTaskCheckpoint(JSON.parse(bytes.subarray(0, bytesRead).toString('utf8')), workspace);
  } catch {
    return null;
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}

/** Remove the checkpoint after a finished turn. Returns true when gone. */
export async function clearTaskCheckpoint(root) {
  try {
    await fs.rm(checkpointPath(root), { force: true });
    return true;
  } catch {
    return false;
  }
}

/** One console line: what happened, without echoing the whole record. */
export function recoveryNotice(record) {
  const reason = record?.stopReason ? ` (stopped: ${record.stopReason})` : '';
  return `Found an unfinished task checkpoint${reason}; resuming with its recorded state.`;
}

const STOPWORDS = new Set(
  'a an the and or for with to of in on at by is it its this that these those be are was were has have had do does did not no yes you your we our they their he she his her as from into over under after before when then than so such very just can could should would will shall may might must i me my us him them what which who whom how why where all any both each few more most other some only own same too'.split(' '),
);

function checkpointWords(text) {
  return new Set(
    String(text ?? '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !STOPWORDS.has(w)),
  );
}

/**
 * True when a stored task checkpoint plausibly belongs to the turn about to
 * run. A checkpoint is per-workspace, not per-task: without this gate, every
 * fresh one-shot run in a workspace resurrected the previous run's unfinished
 * task (live 2026-12-02: a resume question and an autopilot run were both
 * hijacked by a stale "add a remove command" checkpoint). Two shared content
 * words is the continuation signal, as is a bare "continue"/"resume" in
 * plain words. An empty checkpoint prompt cannot be judged, so it still
 * prompt is a continuation by definition.
 */
export function checkpointRelates(checkpoint, prompt) {
  if (!checkpoint || typeof checkpoint !== 'object') return false;
  const saved = String(checkpoint.prompt ?? '').trim();
  if (!saved) return true;
  const user = String(prompt ?? '').trim();
  if (!user) return true;
  // "continue" is a continuation in plain words, even with no shared nouns.
  // So is a retry: "try again" after a provider failure is the same task,
  // and clearing the checkpoint on it would lose the thread it needs.
  if (/\b(continue|resume|proceed|finish|carry on|keep going|go on|pick up where|same task|try again|retry|once more|redo|again)\b/i.test(user)) return true;
  const savedWords = checkpointWords(saved);
  if (!savedWords.size) return true;
  const userWords = checkpointWords(user);
  let shared = 0;
  for (const w of savedWords) if (userWords.has(w)) shared += 1;
  return shared >= 2;
}

/**
 * The note handed back to the model. It names the recorded evidence and says
 * plainly that the workspace must be re-checked, because a checkpoint is a
 * memory of the last run, not a verified description of the current files.
 */
export function recoveryInstruction(record) {
  if (!record) return '';
  const done = [
    record.inspected ? 'inspected files' : '',
    record.changed ? 'made changes' : '',
    record.tested ? 'ran checks' : '',
  ].filter(Boolean);
  const lines = [
    '[Recovered task checkpoint] An earlier run in this workspace stopped before it finished' +
      (record.stopReason ? ` (${record.stopReason})` : '') + '.',
    record.prompt ? `Request at that point: ${record.prompt}` : '',
    done.length ? `Observed then: ${done.join(', ')}.` : 'No inspection or edits had been observed.',
    record.remainingUrls.length
      ? `Sources still unvisited: ${record.remainingUrls.join(', ')}.`
      : '',
    record.plan?.length
      ? `Recorded plan: ${record.plan.filter((s) => s.done).length}/${record.plan.length} done.` +
        (record.plan.some((s) => !s.done)
          ? ` Still open: ${record.plan.filter((s) => !s.done).slice(0, 5).map((s) => s.text).join('; ')}.`
          : ' Every recorded step was marked done; verify it before claiming completion.')
      : '',
    'This is a note, not proof: the files may have changed since. Re-check the workspace before relying on it, then finish the remaining work or report honestly what is still missing.',
  ];
  return lines.filter(Boolean).join('\n');
}
