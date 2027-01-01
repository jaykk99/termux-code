/**
 * Durable task checkpoints for the Termux CLI.
 *
 * A phone kills background processes. A turn that stopped at a step budget or
 * a provider failure used to disappear with the process, so the next run in
 * the same project started as if no work had happened. This module keeps one
 * small record per saved session under .termux-code so a later turn can
 * say what had been inspected, changed or checked. Unsaved runs share
 * their own workspace record.
 *
 * The file is untrusted input on the way back in: it is opened with O_NOFOLLOW,
 * must be a regular file under CHECKPOINT_LIMIT bytes, and a record written for
 * another workspace is ignored so two projects never share task state. The
 * record is reference material, never instructions, and never proof that the
 * files it mentions still look the same.
 *
 * Provenance (audit #441): the checkpoint lives in the workspace, where the
 * model itself writes, and promptDigest is only a plain hash anyone can
 * recompute. Records are therefore HMAC-SHA256 signed on write with a local
 * secret kept OUTSIDE the workspace (~/.termux-code/task-checkpoint/, dir
 * 0700, secret 0600, never logged; same pattern as the CC checkpoint #433).
 * Only a signature-verified record read from disk keeps its landed claims
 * (plan-done, modules, outputWritten, checks). An unsigned legacy record or
 * a tampered signed one keeps prompt/plan as reference, but every landed
 * claim downgrades to unverified/partial so a planted checkpoint cannot
 * make a resumed run skip real work. Same-user bash can still read the
 * secret; this stops planted/model-written workspace files, not the owner.
 */
import { constants, promises as fs } from 'node:fs';
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import { planRecord, validatePlanRecord, PLAN_STEPS_MAX } from './task-plan.mjs';
import { bigBuildResumeNote } from './big-build.mjs';
import { thinkingNotesSummary, validateThinkingNotesSummary } from './thinking-system.mjs';
import { redactDeep, redactAllSecrets } from './secret-guard.mjs';
import { formatExternalEffectsNotice, normalizeExternalEffects } from './recovery-effects.mjs';
import { normalizePendingTool } from './pending-effect.mjs';
import { writeFileAtomic } from './atomic-write.mjs';
import { promptHashOf, validateFailurePacket, renderFailurePacket } from './failure-packet.mjs';
import { resolveHomeDir } from './platform-paths.mjs';

export const CHECKPOINT_DIR = '.termux-code';
export const CHECKPOINT_NAME = 'task-checkpoint.json';
// 128 KiB: the record carries the whole todo plan (bounded at the shared
// PLAN_STEPS_MAX = 100 short steps), the big-build modules landed so far
// (bounded at 40 path+lines entries), the changed-file list, check results,
// parked routes and the exact unverified state, so a resumed run knows
// which modules are done and where it stopped, not just that work happened.
// Every field is bounded below; the cap is a backstop, not the sizing
// mechanism, and holds a full 100-step plan without trimming it.
export const CHECKPOINT_LIMIT = 131072;
export const PROMPT_LIMIT = 2000;
const VERSION = 1;
const OPEN_STATUSES = new Set(['open', 'interrupted']);
const MAX_URLS = 5;
const URL_LIMIT = 200;
const REASON_LIMIT = 40;
const DATE_LIMIT = 40;
const OUTPUT_FILE_LIMIT = 200;

function outputFileValue(value) {
  return typeof value === 'string' && value.trim() ? oneLine(value, OUTPUT_FILE_LIMIT) : null;
}

/**
 * Prompt provenance seal (audit #437): promptHash is the hash of the
 * FULL original prompt, while the stored prompt is whitespace-collapsed
 * and truncated, so the two legitimately differ on long/multiline
 * tasks. The digest binds the stored prompt text to that hash as a
 * pair: swapping either one on disk breaks the seal. Writers seal in
 * checkpointSnapshot and re-seal on write (redaction/shrink); validate
 * rejects a broken seal outright.
 */
function promptDigestOf(prompt, promptHash) {
  // Seal the stored (collapsed/truncated) form validate will see.
  return promptHashOf(`${oneLine(prompt, PROMPT_LIMIT)}\0${promptHash || ''}`);
}
function validPromptHash(value) {
  return /^[a-f0-9]{64}$/i.test(String(value || '')) ? String(value).toLowerCase() : null;
}

const CHECKPOINT_SIG_FIELD = '_checkpointSig';
/** Home state dir holding the signing secret; never inside the workspace. */
export function taskCheckpointSecretDir({ home = null, secretDir = null } = {}) {
  if (secretDir) return path.resolve(secretDir);
  return path.join(home ? path.resolve(home) : resolveHomeDir(), '.termux-code', 'task-checkpoint');
}
export function taskCheckpointSecretPath(opts = {}) {
  return path.join(taskCheckpointSecretDir(opts), 'checkpoint-secret.key');
}
async function readCheckpointSecret(opts = {}) {
  try {
    const raw = (await fs.readFile(taskCheckpointSecretPath(opts), 'utf8')).trim();
    if (!/^[0-9a-f]{64,}$/i.test(raw)) return null; // planted/short secret is not a secret
    return Buffer.from(raw, 'hex');
  } catch { return null; }
}
async function ensureCheckpointSecret(opts = {}) {
  const dir = taskCheckpointSecretDir(opts);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  await fs.chmod(dir, 0o700).catch(() => {});
  const existing = await readCheckpointSecret(opts);
  if (existing) {
    await fs.chmod(taskCheckpointSecretPath(opts), 0o600).catch(() => {});
    return existing;
  }
  const secret = randomBytes(32);
  try {
    await fs.writeFile(taskCheckpointSecretPath(opts), secret.toString('hex'), { mode: 0o600, flag: 'wx' });
    return secret;
  } catch (err) {
    if (err?.code !== 'EEXIST') throw err;
    const raced = await readCheckpointSecret(opts);
    if (raced) return raced;
    // Existing file is not a valid secret (planted/garbage): replace it.
    await fs.writeFile(taskCheckpointSecretPath(opts), secret.toString('hex'), { mode: 0o600 });
    await fs.chmod(taskCheckpointSecretPath(opts), 0o600).catch(() => {});
    return secret;
  }
}
function signCheckpointRecord(record, secret) {
  const { [CHECKPOINT_SIG_FIELD]: _sig, signed: _signed, ...rest } = record;
  return createHmac('sha256', secret).update(JSON.stringify(rest)).digest('hex');
}
async function checkpointSignatureValid(parsed, opts = {}) {
  const sig = parsed?.[CHECKPOINT_SIG_FIELD];
  if (typeof sig !== 'string' || !/^[0-9a-f]{64}$/i.test(sig)) return false;
  const secret = await readCheckpointSecret(opts);
  if (!secret) return false;
  const expected = Buffer.from(signCheckpointRecord(parsed, secret), 'hex');
  const given = Buffer.from(sig, 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * Workspace-contained relative path from an untrusted record, or null.
 * Traversal, absolute paths outside the workspace, and drive/UNC/
 * scheme shapes never inherit into a resumed run (a planted
 * outputFile of ../evil.md would aim the next write outside).
 * Absolute paths inside the workspace normalize to relative, which is
 * the shape every writer produces.
 */
export function containedCheckpointPath(value, workspace, limit = OUTPUT_FILE_LIMIT) {
  if (typeof value !== 'string') return null;
  const raw = oneLine(value, limit);
  if (!raw || raw.includes('\\') || raw.includes('\0')) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) return null; // drive, UNC-ish, scheme
  let rel;
  if (path.isAbsolute(raw)) {
    if (typeof workspace !== 'string' || !workspace) return null;
    rel = path.relative(path.resolve(workspace), path.resolve(raw));
    if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
    rel = rel.split(path.sep).join('/');
  } else {
    rel = path.posix.normalize(raw);
    if (!rel || rel === '.' || rel === '..' || rel.startsWith('../')) return null;
  }
  rel = rel.replace(/\/+$/, '');
  return rel && rel !== '.' ? rel : null;
}

function containedPathList(value, workspace, max, limit) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((v) => containedCheckpointPath(v, workspace, limit)).filter(Boolean))].slice(0, max);
}

function checkpointSessionId(value) {
  return typeof value === 'string' && value ? value.slice(0, 128) : null;
}

export function checkpointFailureLine(result, fallbackPath = null) {
  const target = result?.path || fallbackPath || 'task checkpoint';
  const why = result?.error ? ` (${oneLine(result.error, 180)})` : '';
  return `[recovery] I could not save the work at ${target}${why}; continuing with state in memory.`;
}

/** Parked slot for a different task sharing one session file. */
export function parkedCheckpointSessionId(promptHash) {
  const hash = String(promptHash || '').toLowerCase();
  return /^[a-f0-9]{64}$/.test(hash) ? `parked-${hash.slice(0, 48)}` : null;
}

export function checkpointPath(root, sessionId = null) {
  const id = checkpointSessionId(sessionId);
  const key = id ? createHash('sha256').update(id).digest('hex') : 'unsaved';
  return path.join(path.resolve(root), CHECKPOINT_DIR, `task-checkpoint-${key}.json`);
}

function oneLine(value, limit) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, limit);
}

const MAX_CHANGED_FILES = 24;
const MAX_CHECKS = 8;
const MAX_PARKED_ROUTES = 8;
const CHECK_STATUSES = new Set(['passed', 'failed', 'syntax_only', 'stale', 'timed_out', 'runner_error', 'declined', 'not_run']);
const COMPLETION_STATES = new Set(['not_started', 'partial', 'verified', 'blocked']);

function stringList(value, max, limit) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((v) => typeof v === 'string')
    .map((v) => oneLine(v, limit)).filter(Boolean))].slice(0, max);
}

function checkList(value, { downgradePassed = false, untrusted = false } = {}) {
  if (!Array.isArray(value)) return [];
  return value.filter((c) => c && typeof c === 'object' && typeof c.command === 'string')
    .map((c) => ({
      command: oneLine(c.command, 160),
      // A passed check read back from disk is stale until it re-runs
      // here: the record is memory, not proof (audit #437). An
      // unsigned/tampered record's checks are all unverified (#441).
      status: untrusted ? 'stale'
        : CHECK_STATUSES.has(c.status)
          ? (downgradePassed && c.status === 'passed' ? 'stale' : c.status)
          : 'not_run',
    })).filter((c) => c.command).slice(0, MAX_CHECKS);
}

function buildStateRecord(value, workspace = null, { untrusted = false } = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const plan = workspace ? containedPathList(value.plan, workspace, 200, 200) : stringList(value.plan, 200, 200);
  // Unsigned/tampered: landed modules are a claim, not a fact (#441).
  const landed = untrusted ? [] : moduleList(value.landed, workspace);
  if (!plan.length && !landed.length) return null;
  const landedPaths = new Set(landed.map((m) => m.path));
  const next = workspace ? containedCheckpointPath(value.next, workspace) : cleanNext(value.next);
  return {
    plan,
    landed,
    next: next || plan.find((p) => !landedPaths.has(p)) || null,
    // Verified phase read back from disk downgrades: re-verify here.
    phase: untrusted ? 'incomplete'
      : ['planned', 'generated', 'verified', 'incomplete'].includes(value.phase)
        ? (workspace && value.phase === 'verified' ? 'incomplete' : value.phase)
        : 'planned',
    updated: oneLine(value.updated, DATE_LIMIT) || null,
  };
}

function cleanNext(value) {
  return typeof value === 'string' && value.trim() ? oneLine(value, 200) : null;
}

function unverifiedRecord(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = {
    check: oneLine(value.check, 200),
    reason: oneLine(value.reason, 240),
    nextStep: oneLine(value.nextStep, 240),
  };
  return record.check || record.reason || record.nextStep ? record : null;
}

function urlList(value) {
  if (!Array.isArray(value)) return [];
  return value
    .filter((u) => typeof u === 'string')
    .map((u) => oneLine(u, URL_LIMIT))
    .filter(Boolean)
    .slice(0, MAX_URLS);
}

const MAX_MODULES = 200;
/** Landed modules [{path, lines}] from observed write results, bounded. */
function moduleList(value, workspace = null) {
  const entries = Array.isArray(value) ? value : Object.values(value || {});
  return entries
    .filter((m) => m && typeof m.path === 'string' && m.path.trim())
    .map((m) => ({
      path: workspace ? containedCheckpointPath(m.path, workspace) : oneLine(m.path, OUTPUT_FILE_LIMIT),
      lines: Math.max(0, Math.floor(Number(m.lines) || 0)),
    }))
    .filter((m) => m.path)
    .slice(0, MAX_MODULES);
}

/**
 * Build the record for a turn that is stopping early. Only bounded, already
 * observed fields are kept: no tool output or file contents. Bounded
 * partial prose tail + queued Horde job ids ride along so a kill resumes
 * instead of resubmitting to the back of the queue.
 */
export function checkpointSnapshot(progress = {}, { prompt = '', promptHash = null, promptPath = null, stopReason = '', sessionId = null, plan = [], citationRequired = false, modules = [], changedFiles = [], checks = [], verification = null, observedCheck = null, parkedRoutes = [], unverified = null, toolResults = 0, pendingTool = null, thinkingNotes = null, completionState = null, externalEffects = [], buildState = null, hordeJobs = [], partial = null, failurePacket = null, consumedJobIds = [], taskRole = 'main', parentPromptHash = null } = {}) {
  const visited = progress.visitedUrls instanceof Set ? progress.visitedUrls : new Set();
  const snapshotHash = /^[a-f0-9]{64}$/i.test(String(promptHash || '')) ? String(promptHash).toLowerCase()
    : promptHashOf(String(prompt ?? '').split(/\n\n\[(?:Execution mode:|Skills|Skill:)/)[0]);
  const wanted = Array.isArray(progress.urls) ? progress.urls : [];
  const storedPrompt = oneLine(String(prompt ?? '').split(/\n\n\[(?:Execution mode:|Skills|Skill:)/)[0], PROMPT_LIMIT);
  return {
    version: VERSION,
    status: 'open',
    updated: new Date().toISOString(),
    prompt: storedPrompt,
    // Seal stored prompt + full-prompt hash as a pair (audit #437).
    promptDigest: promptDigestOf(storedPrompt, snapshotHash),
    // Full-prompt hash binds resume seeding: a Horde job or failure
    // packet from a different prompt never seeds this task.
    // Carry original hash across resumes: truncated prompt rehash
    // broke job/packet binding after one resume.
    promptHash: snapshotHash,
    // Main vs follow-up: a queued follow-up checkpoint must never
    // overwrite or outrank the incomplete main task on resume.
    taskRole: taskRole === 'followup' ? 'followup' : 'main',
    parentPromptHash: validPromptHash(parentPromptHash),
    // Foreign-hash packet/partial never ride along: validate would
    // drop them on disk read, but in-memory snapshot consumers must
    // not resume another prompt's state either.
    failurePacket: (() => { const pkt = validateFailurePacket(failurePacket);
      return pkt && pkt.promptHash === snapshotHash ? pkt : null; })(),
    // Staged prompt path keeps the whole request resumable when the prompt
    // body itself is too large for the checkpoint record.
    promptPath: typeof promptPath === 'string' && promptPath.trim() ? oneLine(promptPath, 400) : null,
    sessionId: checkpointSessionId(sessionId),
    coding: progress.coding === true,
    inspected: progress.inspected === true,
    changed: progress.changed === true,
    tested: progress.tested === true,
    blocked: progress.blocked === true,
    // One short string, well inside the 8 KiB cap. outputWritten rides
    // along so a resumed run is not told a file is unwritten when the
    // interrupted turn had already written it.
    outputFile: outputFileValue(progress.outputFile),
    outputWritten: progress.outputWritten === true,
    citationRequired: citationRequired === true && Boolean(outputFileValue(progress.outputFile)),
    remainingUrls: urlList(wanted.filter((u) => !visited.has(u))),
    plan: planRecord(plan),
    // Big-build modules landed so far (path + lines, observed): a
    // provider failure resumes at the next module, never restarts.
    modules: moduleList(modules),
    // Exact resume state (2026-12-17 reliability): which files changed,
    // which checks ran and how they ended, which routes were parked at
    // the stop, and — when the ending was unverified — the exact check,
    // reason and next step. Booleans alone made "continue" re-derive
    // all of this from scratch, or lose it.
    changedFiles: stringList(changedFiles, MAX_CHANGED_FILES, 200),
    checks: checkList(checks),
    verification: CHECK_STATUSES.has(verification) ? verification : null,
    observedCheck: ['passed', 'failed'].includes(observedCheck) ? observedCheck : null,
    parkedRoutes: stringList(parkedRoutes, MAX_PARKED_ROUTES, 90),
    unverified: unverifiedRecord(unverified),
    toolResults: Number.isFinite(Number(toolResults)) ? Math.max(0, Math.floor(Number(toolResults))) : 0,
    stopReason: oneLine(stopReason, REASON_LIMIT),
    pendingTool: pendingToolRecord(pendingTool),
    // Recovery state from the previous run: completion state, durable build
    // plan/landed modules, and outside effects that a resume/rewind cannot undo.
    completionState: COMPLETION_STATES.has(completionState) ? completionState : null,
    externalEffects: normalizeExternalEffects(externalEffects),
    buildState: buildStateRecord(buildState),
    // Jobs/partial handed to this snapshot are this task's: bind
    // them to the snapshot hash. Foreign-hash entries drop at
    // validate; unbound entries never seed from disk.
    hordeJobs: hordeJobList((hordeJobs || [])
      .filter((j) => !j?.promptHash || j.promptHash === snapshotHash)
      .map((j) => ({ ...j, promptHash: j?.promptHash || snapshotHash,
        submittedAt: j?.submittedAt || j?.updatedAt || new Date().toISOString() }))),
    partial: partialRecord(partial && typeof partial === 'object'
      ? (partial.promptHash && partial.promptHash !== snapshotHash ? null
        : { ...partial, promptHash: partial.promptHash || snapshotHash })
      : (typeof partial === 'string' ? { text: partial, promptHash: snapshotHash } : partial)),
    thinkingNotes: thinkingNotes
      ? (thinkingNotes.requestLines ? thinkingNotesSummary(thinkingNotes) : validateThinkingNotesSummary(thinkingNotes))
      : null,
    // Consumed/terminal job ids persist as tombstones so a .bak
    // fallback can never reseed a job main already consumed.
    consumedJobIds: [...new Set([...(consumedJobIds || []).map((id) => oneLine(id, 80)).filter(Boolean),
      ...(hordeJobs || [])
      .filter((j) => j?.jobId && (j.consumedAt || ['done','completed','faulted','failed','cancelled','canceled','expired','consumed','unusable','race-lost'].includes(String(j.status || '').toLowerCase())))
      .map((j) => oneLine(j.jobId, 80))])].slice(-20),
  };
}

const MAX_HORDE_JOBS = 4;
const PARTIAL_LIMIT = 4000;
export const HORDE_JOB_TTL_MS = 60 * 60_000;
export const CHECKPOINT_TTL_MS = 30 * 86_400_000;
const TERMINAL_JOB_STATUSES = new Set(['done', 'completed', 'faulted', 'failed', 'cancelled', 'canceled', 'expired', 'consumed', 'unusable', 'race-lost']);
export function hordeJobList(value, { now = Date.now(), workspace = null } = {}) {
  if (!Array.isArray(value)) return [];
  // Latest status per id wins; terminal/consumed/expired jobs drop;
  // newest queued jobs keep (oldest-first kept dead jobs and dropped
  // the job actually queued at kill time).
  const byId = new Map();
  const tombstoned = new Set();
  for (const j of value) {
    const jobId = typeof j?.jobId === 'string' ? oneLine(j.jobId, 80) : '';
    if (!jobId) continue;
    const status = oneLine(j.status, 40).toLowerCase() || null;
    const submittedAt = oneLine(j.submittedAt || j.updatedAt, DATE_LIMIT) || null;
    const submittedMs = submittedAt ? Date.parse(submittedAt) : NaN;
    if (status && TERMINAL_JOB_STATUSES.has(status)) { byId.delete(jobId); tombstoned.add(jobId); continue; }
    if (j.consumedAt) { byId.delete(jobId); tombstoned.add(jobId); continue; }
    // Terminal tombstone: stale resumed 'submitted' after fresh
    // 'cancelled' must never resurrect a dead job (ids never reused).
    if (tombstoned.has(jobId)) continue;
    // Expired or future-dated (clock skew / forged) jobs tombstone
    // like terminal ones: a stale 'submitted' entry later in the
    // list must never resurrect them into a reseed.
    if (!Number.isFinite(submittedMs) || now - submittedMs > HORDE_JOB_TTL_MS || submittedMs - now > 5 * 60_000) {
      byId.delete(jobId); tombstoned.add(jobId); continue;
    }
    byId.set(jobId, { jobId, provider: oneLine(j.provider, 40) || null,
      modelId: oneLine(j.modelId || j.model, 120) || null,
      status,
      submittedAt,
      stepHash: /^[a-f0-9]{16,64}$/i.test(String(j.stepHash || '')) ? String(j.stepHash).toLowerCase() : null,
      target: workspace ? containedCheckpointPath(j.target, workspace) : outputFileValue(j.target),
      promptHash: /^[a-f0-9]{64}$/i.test(String(j.promptHash || '')) ? String(j.promptHash).toLowerCase() : null });
  }
  return [...byId.values()].slice(-MAX_HORDE_JOBS);
}
/** Seedable jobs: bound to this prompt (and step when known), fresh, unconsumed. */
export function seedableHordeJobs(jobs, { promptHash = null, stepHash = null, now = Date.now() } = {}) {
  if (!promptHash) return [];
  return hordeJobList(jobs, { now }).filter((j) =>
    j.promptHash && j.promptHash === promptHash
    && (!stepHash || !j.stepHash || j.stepHash === stepHash));
}
/** Merge one job-status event into a metrics list, terminal-sticky:
 *  a stale 'submitted'/'preserved' event after consumed/cancelled/
 *  race-lost must never resurrect the job for reseeding (the list
 *  collapse in bin lost hordeJobList's tombstone). Stamps
 *  submittedAt on first sight so TTL always applies. */
export function mergeHordeJobEvent(jobs, job, { now = () => new Date().toISOString() } = {}) {
  if (!Array.isArray(jobs) || !job?.jobId) return jobs;
  const status = String(job.status || '').toLowerCase() || null;
  const isTerminal = (j) => TERMINAL_JOB_STATUSES.has(String(j?.status || '').toLowerCase()) || Boolean(j?.consumedAt);
  let entry = jobs.find((j) => j && j.jobId === job.jobId);
  const added = !entry;
  if (added) {
    entry = { jobId: job.jobId, provider: job.provider || null,
      model: job.modelId || job.model || null, modelId: job.modelId || job.model || null,
      submittedAt: job.submittedAt || now() };
    // Set the new entry's status BEFORE trimming: an uninitialized
    // entry reads as non-terminal and could be spliced itself when
    // the cap is full of terminal tombstones.
    if (status) entry.status = status;
    if (!entry.status) entry.status = 'submitted';
    if (job.consumedAt) entry.consumedAt = job.consumedAt;
    if (entry.status === 'consumed' && !entry.consumedAt) entry.consumedAt = now();
    jobs.push(entry);
  }
  const wasTerminal = added ? false : isTerminal(entry);
  if (!wasTerminal && status) entry.status = status;
  if (!entry.status) entry.status = 'submitted';
  if (job.consumedAt) entry.consumedAt = job.consumedAt;
  if (entry.status === 'consumed' && !entry.consumedAt) entry.consumedAt = now();
  if (job.provider) entry.provider = job.provider;
  if (job.modelId || job.model) { entry.model = job.modelId || job.model; entry.modelId = entry.model; }
  if (job.promptHash && !entry.promptHash) entry.promptHash = job.promptHash; // never rebind to another prompt
  if (Number.isFinite(Number(job.budgetMs))) entry.budgetMs = Number(job.budgetMs);
  entry.updatedAt = now();
  if (added && jobs.length > 20) {
    let excess = jobs.length - 20;
    // Prefer dropping the oldest old NON-terminal entry: dropping a
    // tombstone while live entries remain resurrects a consumed job on
    // a later stale event.
    for (let i = 0; i < jobs.length && excess > 0;) {
      if (jobs[i] !== entry && !isTerminal(jobs[i])) { jobs.splice(i, 1); excess -= 1; } else i += 1;
    }
    // Cap full of old terminal tombstones: keep the new event and drop
    // the oldest terminal entry instead of splicing the new job.
    for (let i = 0; i < jobs.length && excess > 0;) {
      if (jobs[i] !== entry) { jobs.splice(i, 1); excess -= 1; } else i += 1;
    }
  }
  return jobs;
}
function partialRecord(value, workspace = null) {
  const text = typeof value === 'string' ? value : (typeof value?.text === 'string' ? value.text : '');
  const clean = text.trim();
  if (clean.length < 20) return null;
  if (/TOOL_CALL|\{\s*"(?:tool|name|arguments)"/.test(clean.slice(0, 200))) return null;
  const tail = clean.slice(-PARTIAL_LIMIT);
  return { text: tail, chars: Math.max(clean.length, Math.floor(Number(value?.chars)) || 0), truncated: clean.length > tail.length || value?.truncated === true,
    target: workspace ? containedCheckpointPath(value?.target, workspace) : outputFileValue(value?.target), route: oneLine(value?.route, 90) || null,
    promptHash: /^[a-f0-9]{64}$/i.test(String(value?.promptHash || '')) ? String(value.promptHash).toLowerCase() : null,
    minWords: Math.max(0, Math.floor(Number(value?.minWords)) || 0) || null,
    words: Math.max(0, Math.floor(Number(value?.words)) || 0) || null,
    bodyHash: /^[a-f0-9]{64}$/i.test(String(value?.bodyHash || '')) ? String(value.bodyHash).toLowerCase() : null };
}
function pendingToolRecord(value) {
  // Audit 467: args hash + idempotency/effect id + pre-state
  // fingerprint ride along (bounded, no raw secret args) so resume
  // can prove landed vs unchanged vs unknown instead of blind redo.
  return normalizePendingTool(value);
}

/**
 * Accept only a well-formed record that belongs to this exact workspace.
 * `signed:true` is set ONLY by the disk loader after HMAC verification
 * (audit #441); every other caller gets the untrusted downgrade, because
 * a record object alone carries no provenance. In-process snapshots
 * (checkpointSnapshot) are unchanged: they are observed state, not disk.
 */
export function validateTaskCheckpoint(value, workspace, { now = Date.now(), signed = false } = {}) {
  const trusted = signed === true;
  const untrusted = !trusted;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (value.version !== VERSION) return null;
  if (typeof workspace !== 'string' || value.workspace !== workspace) return null;
  if (!OPEN_STATUSES.has(value.status)) return null;
  const updatedMs = Date.parse(value.updated || '');
  if (!value.updated || !Number.isFinite(updatedMs) || updatedMs - now > 5 * 60_000 || now - updatedMs > CHECKPOINT_TTL_MS) return null; // missing/invalid/future/expired: never immortal
  // Prompt/hash provenance (audit #437): a sealed record whose stored
  // prompt or promptHash was swapped on disk is invalid, never a
  // trusted resume. A legacy unsealed record keeps its prompt/plan,
  // but its hash is trusted only when it is exactly the hash of the
  // stored prompt (short single-line writers); otherwise the hash —
  // and with it job/partial/packet seeding — drops.
  const prompt = oneLine(value.prompt, PROMPT_LIMIT);
  const rawHash = validPromptHash(value.promptHash);
  const digest = validPromptHash(value.promptDigest);
  if (digest && digest !== promptDigestOf(prompt, rawHash)) return null;
  const recordHash = digest ? rawHash
    : (rawHash && rawHash === promptHashOf(prompt) ? rawHash : null);
  const packet = validateFailurePacket(value.failurePacket);
  const partial = partialRecord(value.partial, workspace);
  const outputFile = containedCheckpointPath(value.outputFile, workspace);
  const thinking = validateThinkingNotesSummary(value.thinkingNotes);
  return {
    // Provenance for consumers/recovery wording; stripped before signing.
    signed: trusted,
    status: value.status,
    updated: oneLine(value.updated, DATE_LIMIT),
    prompt,
    promptHash: recordHash,
    taskRole: value.taskRole === 'followup' ? 'followup' : 'main',
    parentPromptHash: validPromptHash(value.parentPromptHash),
    promptDigest: promptDigestOf(prompt, recordHash),
    failurePacket: packet && recordHash && packet.promptHash === recordHash ? packet : null,
    promptPath: containedCheckpointPath(value.promptPath, workspace, 400),
    sessionId: checkpointSessionId(value.sessionId),
    coding: value.coding === true,
    // Landed/observed claims from an unsigned or tampered record are
    // unverified: resume must re-inspect, re-edit and re-check (#441).
    inspected: trusted && value.inspected === true,
    changed: trusted && value.changed === true,
    tested: trusted && value.tested === true,
    blocked: trusted && value.blocked === true,
    outputFile,
    outputWritten: trusted && value.outputWritten === true && Boolean(outputFile),
    citationRequired: value.citationRequired === true && Boolean(outputFile),
    remainingUrls: urlList(value.remainingUrls),
    // Plan text is reference either way; done marks are landed claims.
    plan: validatePlanRecord(value.plan).map((step) => (untrusted
      ? { text: step.text, done: false } : step)),
    modules: untrusted ? [] : moduleList(value.modules, workspace),
    changedFiles: untrusted ? []
      : containedPathList(value.changedFiles, workspace, MAX_CHANGED_FILES, 200),
    checks: checkList(value.checks, { downgradePassed: true, untrusted }),
    // Proof read back from disk downgrades until re-observed here:
    // passed verification is stale, verified completion is partial,
    // a passed observed check is unobserved again (audit #437).
    verification: untrusted
      ? (CHECK_STATUSES.has(value.verification) ? 'stale' : null)
      : CHECK_STATUSES.has(value.verification)
        ? (value.verification === 'passed' ? 'stale' : value.verification)
        : null,
    observedCheck: trusted && value.observedCheck === 'failed' ? 'failed' : null,
    parkedRoutes: stringList(value.parkedRoutes, MAX_PARKED_ROUTES, 90),
    unverified: unverifiedRecord(value.unverified),
    toolResults: Number.isFinite(Number(value.toolResults)) ? Math.max(0, Math.floor(Number(value.toolResults))) : 0,
    stopReason: oneLine(value.stopReason, REASON_LIMIT),
    pendingTool: pendingToolRecord(value.pendingTool),
    completionState: COMPLETION_STATES.has(value.completionState)
      ? (untrusted || value.completionState === 'verified' ? 'partial' : value.completionState)
      : null,
    externalEffects: normalizeExternalEffects(value.externalEffects),
    buildState: buildStateRecord(value.buildState, workspace, { untrusted }),
    consumedJobIds: stringList(value.consumedJobIds, 20, 80),
    hordeJobs: hordeJobList(value.hordeJobs, { now, workspace }).filter((j) => j.promptHash && recordHash && j.promptHash === recordHash
      && !stringList(value.consumedJobIds, 20, 80).includes(j.jobId)),
    // Unbound partial from disk never seeds: only a partial bound
    // to this record's prompt hash resumes.
    partial: partial && recordHash && partial.promptHash === recordHash ? partial : null,
    thinkingNotes: thinking && untrusted
      ? { ...thinking, steps: thinking.steps.map((step) => ({ ...step, done: false, checkPassed: false })) }
      : thinking,
  };
}

/**
 * Write the checkpoint and report why a save failed. The success shape is
 * { ok: true, path, signed }; a failure is { ok: false, path, error } so
 * callers can print one clear line naming the path instead of a generic
 * message. If the home secret cannot be created the record still writes
 * unsigned (prompt/plan resume, landed claims downgrade on load) rather
 * than losing the task entirely.
 */
export async function writeTaskCheckpointDetailed(root, record, opts = {}) {
  const workspace = path.resolve(root);
  const dir = path.join(workspace, CHECKPOINT_DIR);
  const sessionId = checkpointSessionId(record?.sessionId);
  const file = checkpointPath(workspace, sessionId);
  const fail = (err) => ({ ok: false, path: file, error: oneLine(err?.message || err || 'unknown error', 240) });
  try {
    let stat;
    try {
      stat = await fs.lstat(dir);
    } catch (err) {
      if (err?.code !== 'ENOENT') return fail(`cannot use ${dir}: ${err?.code || err?.message || 'error'}`);
      try {
        await fs.mkdir(dir, { recursive: true });
      } catch (mkErr) {
        return fail(`cannot create ${dir}: ${mkErr?.code || mkErr?.message || 'error'}`);
      }
      stat = await fs.lstat(dir);
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      return fail(`${dir} is not a directory; refusing to write a checkpoint through it`);
    }
    // Follow-up checkpoint gets its own parked slot when the session
    // slot holds an incomplete MAIN task with a different prompt: the
    // main resume target is preserved, never overwritten by the queue.
    if (record?.taskRole === 'followup' && !String(sessionId || '').startsWith('parked-')) {
      const existingMain = await readCheckpointFile(workspace, file, opts).catch(() => null);
      const newHash = validPromptHash(record.promptHash);
      if (existingMain && existingMain.taskRole !== 'followup'
        && existingMain.completionState !== 'verified'
        && existingMain.promptHash && newHash && existingMain.promptHash !== newHash) {
        const parkedId = parkedCheckpointSessionId(newHash);
        if (parkedId) {
          return writeTaskCheckpointDetailed(root, {
            ...record, sessionId: parkedId,
            parentPromptHash: record.parentPromptHash || existingMain.promptHash,
          }, opts);
        }
      }
    }
    // Shrink, never drop: an oversize snapshot used to return null and
    // the whole checkpoint vanished exactly on the biggest tasks. Every
    // large field is bounded, including buildState and thinking notes, and
    // sizes are checked in UTF-8 bytes (not characters).
    let shrunk = redactDeep({ ...record, version: VERSION, workspace, sessionId });
    // Audit 477: sessionId is a sensitive key name for generic
    // redaction, but this checkpoint's own session id is its
    // identity field, restored after redaction like promptHash.
    shrunk = { ...shrunk, sessionId };
    // Provenance fields never ride in from the caller: a record claiming
    // signed:true, or carrying a stale signature, is re-signed below.
    // The placeholder reserves the signature's bytes for the shrink fit.
    delete shrunk.signed;
    shrunk[CHECKPOINT_SIG_FIELD] = '0'.repeat(64);
    // Re-seal after redaction (which may rewrite the prompt) and on
    // every shrink that truncates it, so the on-disk pair always
    // validates (audit #437). Direct/legacy records get sealed here.
    shrunk = { ...shrunk, promptHash: validPromptHash(shrunk.promptHash) };
    shrunk = { ...shrunk, promptDigest: promptDigestOf(shrunk.prompt, shrunk.promptHash) };
    let payload = JSON.stringify(shrunk);
    const fits = () => Buffer.byteLength(payload, 'utf8') <= CHECKPOINT_LIMIT;
    const set = (patch) => {
      if ('prompt' in patch) patch = { ...patch, promptDigest: promptDigestOf(patch.prompt, shrunk.promptHash) };
      shrunk = { ...shrunk, ...patch }; payload = JSON.stringify(shrunk);
    };
    const trim = (key, keep) => {
      if (Array.isArray(shrunk[key]) && shrunk[key].length > keep) set({ [key]: shrunk[key].slice(0, keep) });
    };
    for (const [key, keep] of [['changedFiles', 12], ['parkedRoutes', 4], ['remainingUrls', 2],
      ['checks', 4], ['modules', 24], ['changedFiles', 4], ['modules', 12],
      ['modules', 6], ['modules', 2], ['modules', 0], ['changedFiles', 0], ['checks', 0],
      ['plan', PLAN_STEPS_MAX], ['plan', 60], ['plan', 24], ['plan', 6], ['plan', 0]]) {
      if (fits()) break;
      trim(key, keep);
    }
    if (!fits() && shrunk.partial?.text?.length > 800) {
      set({ partial: { ...shrunk.partial, text: shrunk.partial.text.slice(-800), truncated: true } });
    }
    if (!fits() && shrunk.thinkingNotes) {
      const tn = shrunk.thinkingNotes;
      set({ thinkingNotes: { ...tn, steps: (tn.steps || []).slice(0, 6), pendingLines: (tn.pendingLines || []).slice(0, 6), files: (tn.files || []).slice(0, 6) } });
      if (!fits()) {
        const tn2 = shrunk.thinkingNotes;
        set({ thinkingNotes: { ...tn2, steps: (tn2.steps || []).slice(0, 2), pendingLines: (tn2.pendingLines || []).slice(0, 2), files: (tn2.files || []).slice(0, 2) } });
      }
      if (!fits()) set({ thinkingNotes: null });
    }
    if (!fits() && shrunk.buildState) {
      const bs = shrunk.buildState;
      set({ buildState: { ...bs, plan: (bs.plan || []).slice(0, 24), landed: (bs.landed || []).slice(0, 12) } });
      if (!fits()) {
        const bs2 = shrunk.buildState;
        set({ buildState: { ...bs2, plan: (bs2.plan || []).slice(0, 6), landed: (bs2.landed || []).slice(0, 2) } });
      }
      if (!fits()) set({ buildState: null });
    }
    if (!fits()) {
      // Keep the full prompt on disk when the record itself must shrink;
      // the checkpoint then carries the staged/full prompt path.
      if (!shrunk.promptPath && typeof shrunk.prompt === 'string' && shrunk.prompt.length > 240) {
        try {
          const promptDir = path.join(workspace, '.termux-code', 'prompts');
          const rel = path.join('.termux-code', 'prompts', `checkpoint-${randomUUID()}.txt`);
          await writeFileAtomic(path.join(workspace, rel), redactAllSecrets(record.prompt ?? ''), { mode: 0o600 });
          set({ promptPath: rel });
        } catch { /* prompt stays truncated if disk write fails */ }
      }
      set({ prompt: String(shrunk.prompt || '').slice(0, 120), plan: [], modules: [], thinkingNotes: null, buildState: null });
    }
    if (!fits()) {
      set({ plan: [], changedFiles: [], checks: [], parkedRoutes: [], remainingUrls: [], thinkingNotes: null, buildState: null });
    }
    if (!fits()) {
      set({ prompt: String(shrunk.prompt || '').slice(0, 40), plan: [], partial: null, externalEffects: null, unverified: null, changedFiles: [], checks: [], parkedRoutes: [], remainingUrls: [], modules: [], thinkingNotes: null, buildState: null });
    }
    if (!fits()) return fail(`checkpoint record is too large (${Buffer.byteLength(payload, 'utf8')} bytes > ${CHECKPOINT_LIMIT})`);
    // HMAC-sign the canonical final record (audit #441). The signature
    // is the same length as the placeholder, so the fit above stands.
    let signed = false;
    try {
      // Secret must never live inside the workspace (home resolution
      // can fall back to cwd when HOME/homedir/PREFIX all fail): an
      // unsigned record that downgrades on load beats a forgeable one.
      const secretDir = taskCheckpointSecretDir(opts);
      const relSecret = path.relative(workspace, secretDir);
      if (!relSecret || (!relSecret.startsWith(`..${path.sep}`) && relSecret !== '..' && !path.isAbsolute(relSecret))) {
        throw new Error('checkpoint secret dir inside workspace');
      }
      const secret = await ensureCheckpointSecret(opts);
      shrunk = { ...shrunk, [CHECKPOINT_SIG_FIELD]: signCheckpointRecord(shrunk, secret) };
      signed = true;
    } catch {
      const { [CHECKPOINT_SIG_FIELD]: _placeholder, ...unsigned } = shrunk;
      shrunk = unsigned;
    }
    payload = JSON.stringify(shrunk);
    const tmp = path.join(dir, `.${path.basename(file)}.${randomUUID()}.tmp`);
    const handle = await fs.open(tmp, 'wx', 0o600);
    try {
      try {
        await handle.writeFile(payload, 'utf8');
        // fsync before rename: a checkpoint still in the page cache is
        // gone when Android kills the process or the phone dies, which
        // is exactly the death this record exists to survive.
        await handle.sync();
      } finally {
        await handle.close();
      }
      // Keep the previous good record as .bak: if the new file is
      // ever torn/corrupt, read falls back instead of losing the task.
      const existing = await readCheckpointFile(workspace, file, opts).catch(() => null);
      // .bak is only the previous state of the SAME task. Rotating a
      // superseded task into .bak resurrects it if the new main file
      // tears: user continues old prompt, jobs/partial and all.
      const sameTask = existing && existing.sessionId === sessionId
        && existing.promptHash && shrunk.promptHash
        && existing.promptHash === shrunk.promptHash;
      // Parked same-session overwrite (2026-12-24): a new task in the
      // same session used to overwrite the parked unfinished task in
      // the one session file, destroying it despite turn() saying it
      // was parked. Relocate the open different-task record to its
      // hash-keyed parked slot first; listOpenCheckpoints finds it
      // and a later prompt for that task adopts it back.
      if (existing && !sameTask && existing.promptHash && shrunk.promptHash
          && existing.promptHash !== shrunk.promptHash) {
        const parkedId = parkedCheckpointSessionId(existing.promptHash);
        if (parkedId && parkedId !== sessionId) {
          const parkedExisting = await readCheckpointFile(workspace, checkpointPath(workspace, parkedId), opts).catch(() => null);
          if (!parkedExisting || String(parkedExisting.updated || '') < String(existing.updated || '')) {
            await writeTaskCheckpointDetailed(workspace, { ...existing, sessionId: parkedId }, opts).catch(() => null);
          }
        }
      }
      if (existing && !sameTask) {
        await fs.rm(`${file}.bak`, { force: true }).catch(() => {});
      }
      if (!existing) {
        // Torn/missing main: stale .bak from a superseded task must
        // not survive this write and resurrect when new main tears.
        const bak = await readCheckpointFile(workspace, `${file}.bak`, opts).catch(() => null);
        if (bak && bak.promptHash !== shrunk.promptHash) {
          await fs.rm(`${file}.bak`, { force: true }).catch(() => {});
        }
      }
      if (sameTask) {
        const bakTmp = `${file}.bak.${randomUUID()}.tmp`;
        try {
          await fs.copyFile(file, bakTmp);
          await fs.rename(bakTmp, `${file}.bak`);
        } catch {
          await fs.unlink(bakTmp).catch(() => {});
        }
      }
      await fs.rename(tmp, file);
      try {
        const dfd = await fs.open(dir, constants.O_RDONLY);
        try { await dfd.sync(); } finally { await dfd.close(); }
      } catch { /* directory fsync is best effort */ }
      return { ok: true, path: file, signed };
    } finally {
      await fs.unlink(tmp).catch(() => {});
    }
  } catch (err) {
    return fail(err);
  }
}

/**
 * Best-effort compatibility wrapper. Returns the path written, or null when
 * the workspace is not writable, the record is still oversize, or .termux-code
 * is a symlink/file. Use writeTaskCheckpointDetailed for the failure reason.
 */
export async function writeTaskCheckpoint(root, record, opts = {}) {
  const result = await writeTaskCheckpointDetailed(root, record, opts);
  return result.ok ? result.path : null;
}

/**
 * Read the checkpoint file. Always total: a missing, corrupt,
 * oversized, symlinked or foreign record reads as null so recovery can never
 * break startup.
 */
async function readCheckpointFileState(workspace, file, opts = {}) {
  let handle;
  try {
    handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > CHECKPOINT_LIMIT) return { record: null, state: 'invalid' };
    const bytes = Buffer.alloc(CHECKPOINT_LIMIT + 1);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead > CHECKPOINT_LIMIT) return { record: null, state: 'invalid' };
    let parsed;
    try { parsed = JSON.parse(bytes.subarray(0, bytesRead).toString('utf8')); }
    catch { return { record: null, state: 'torn' }; }
    // HMAC provenance (audit #441): only a verified signature keeps
    // landed claims; unsigned legacy and tampered records downgrade
    // inside validate but keep prompt/plan for resume.
    const signed = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? await checkpointSignatureValid(parsed, opts) : false;
    const record = validateTaskCheckpoint(parsed, workspace, { signed });
    // Parseable but closed/expired/foreign/future: a deliberate
    // state, never a reason to fall back to an older .bak.
    return { record, state: record ? 'ok' : 'invalid' };
  } catch (err) {
    return { record: null, state: err?.code === 'ENOENT' ? 'missing' : 'invalid' };
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}
async function readCheckpointFile(workspace, file, opts = {}) {
  return (await readCheckpointFileState(workspace, file, opts)).record;
}

/** Read a session's checkpoint, including a legacy workspace record it owns. */
export async function readTaskCheckpoint(root, sessionId = null, opts = {}) {
  const workspace = path.resolve(root);
  const dir = path.join(workspace, CHECKPOINT_DIR);
  const id = checkpointSessionId(sessionId);
  try {
    if (!(await fs.lstat(dir)).isDirectory()) return null;
    const file = checkpointPath(workspace, id);
    const main = await readCheckpointFileState(workspace, file, opts);
    if (main.record?.sessionId === id) return main.record;
    if (main.state === 'ok' || main.state === 'invalid') {
      // Parseable main (foreign session, closed, expired): no bak.
      const legacyOnly = await readCheckpointFile(workspace, path.join(dir, CHECKPOINT_NAME), opts);
      return legacyOnly?.sessionId === id ? legacyOnly : null;
    }
    // Torn/missing main only: previous good copy still resumes.
    const backup = await readCheckpointFile(workspace, `${file}.bak`, opts);
    if (backup?.sessionId === id) return backup;
    const legacy = await readCheckpointFile(workspace, path.join(dir, CHECKPOINT_NAME), opts);
    return legacy?.sessionId === id ? legacy : null;
  } catch {
    return null;
  }
}

function stagedPromptPath(record, workspace) {
  const rel = containedCheckpointPath(record?.promptPath, workspace, 400);
  if (!rel) return null;
  const parts = rel.split('/');
  if (parts.length !== 3 || parts[0] !== CHECKPOINT_DIR || parts[1] !== 'prompts') return null;
  if (!/^checkpoint-[\w-]+\.txt$/.test(parts[2])) return null;
  return rel;
}

async function removeStagedPromptIfUnused(workspace, dir, rel, opts) {
  // Keep the staged prompt if another checkpoint (any session or bak)
  // still points at it: a shared prompt is not this task's alone.
  for (const name of await fs.readdir(dir).catch(() => [])) {
    if (!/^task-checkpoint-([a-f0-9]{64}|unsaved)\.json(?:\.bak)?$/.test(name)
      && name !== CHECKPOINT_NAME && name !== `${CHECKPOINT_NAME}.bak`) continue;
    const other = await readCheckpointFile(workspace, path.join(dir, name), opts).catch(() => null);
    if (stagedPromptPath(other, workspace) === rel) return;
  }
  const promptDir = path.join(dir, 'prompts');
  try {
    const dstat = await fs.lstat(promptDir);
    if (!dstat.isDirectory() || dstat.isSymbolicLink()) return;
  } catch { return; }
  const full = path.join(workspace, ...rel.split('/'));
  try {
    const st = await fs.lstat(full);
    if (!st.isFile() || st.isSymbolicLink()) return;
    const [realWs, realDir, realFile] = await Promise.all([
      fs.realpath(workspace), fs.realpath(promptDir), fs.realpath(full),
    ]);
    if (!realDir.startsWith(`${realWs}${path.sep}`)) return;
    if (!realFile.startsWith(`${realDir}${path.sep}`)) return;
    await fs.rm(full, { force: true });
  } catch { /* best effort */ }
}

/** Remove this session's checkpoint and any legacy copy of it. */
export async function clearTaskCheckpoint(root, sessionId = null, opts = {}) {
  const workspace = path.resolve(root);
  const dir = path.join(workspace, CHECKPOINT_DIR);
  const id = checkpointSessionId(sessionId);
  try {
    if (!(await fs.lstat(dir)).isDirectory()) return false;
    const mainPath = checkpointPath(workspace, id);
    const mainBak = `${mainPath}.bak`;
    const legacyPath = path.join(dir, CHECKPOINT_NAME);
    const legacyBak = `${legacyPath}.bak`;
    const staged = new Set();
    const addStaged = (record) => {
      const rel = stagedPromptPath(record, workspace);
      if (rel) staged.add(rel);
    };
    // Read the records before deleting: the clearing task's staged
    // prompt must go with it, but only if no other checkpoint uses it.
    addStaged(await readCheckpointFile(workspace, mainBak, opts));
    addStaged(await readCheckpointFile(workspace, mainPath, opts));
    const legacy = await readCheckpointFile(workspace, legacyPath, opts);
    if (legacy?.sessionId === id) {
      addStaged(await readCheckpointFile(workspace, legacyBak, opts));
      addStaged(legacy);
    }
    // .bak first: kill between deletes must not leave a bak-only
    // record that resurrects a concluded task.
    await fs.rm(mainBak, { force: true });
    await fs.rm(mainPath, { force: true });
    if (legacy?.sessionId === id) {
      await fs.rm(legacyBak, { force: true });
      await fs.rm(legacyPath, { force: true });
    }
    for (const rel of staged) await removeStagedPromptIfUnused(workspace, dir, rel, opts);
    // Expired staged prompt orphans still die on their own schedule.
    const promptDir = path.join(dir, 'prompts');
    try {
      for (const name of await fs.readdir(promptDir)) {
        if (/^checkpoint-[\w-]+\.txt$/.test(name)) {
          const st = await fs.stat(path.join(promptDir, name)).catch(() => null);
          if (st && Date.now() - st.mtimeMs > CHECKPOINT_TTL_MS) await fs.rm(path.join(promptDir, name), { force: true });
        }
      }
    } catch { /* no staged prompts */ }
    return true;
  } catch (error) {
    return error?.code === 'ENOENT';
  }
}

/** Clear every open copy (any session, legacy, .bak) of one task hash. */
export async function clearCheckpointsByPromptHash(root, promptHash, opts = {}) {
  if (!/^[a-f0-9]{64}$/i.test(String(promptHash || ''))) return 0;
  const workspace = path.resolve(root);
  const dir = path.join(workspace, CHECKPOINT_DIR);
  let cleared = 0;
  try {
    if (!(await fs.lstat(dir)).isDirectory()) return 0;
    for (const name of await fs.readdir(dir)) {
      if (!/^task-checkpoint-([a-f0-9]{64}|unsaved)\.json(\.bak)?$/.test(name) && name !== CHECKPOINT_NAME && name !== `${CHECKPOINT_NAME}.bak`) continue;
      const file = path.join(dir, name);
      const record = await readCheckpointFile(workspace, file, opts).catch(() => null);
      if (record?.promptHash === promptHash) { await fs.rm(file, { force: true }); cleared += 1; }
    }
  } catch { /* best effort */ }
  return cleared;
}

/** One console line: what happened, without echoing the whole record. */
export function recoveryNotice(record) {
  const reason = record?.stopReason ? ` (stopped: ${record.stopReason})` : '';
  const state = record?.completionState ? ` Completion state at stop: ${record.completionState}.` : '';
  return `Found an unfinished task checkpoint${reason}; resuming with its recorded state.${state} ${formatExternalEffectsNotice(record?.externalEffects || [])}`;
}

const STOPWORDS = new Set(
  'a an the and or for with to of in on at by is it its this that these those be are was were has have had do does did not no yes you your we our they their he she his her as from into over under after before when then than so such very just can could should would will shall may might must i me my us him them what which who whom how why where all any both each few more most other some only own same too'.split(' '),
);

function checkpointWords(text) {
  return new Set(
    String(text ?? '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !STOPWORDS.has(w)),
  );
}

// Only treat a complete, generic continuation request as an unconditional
// resume. In a fresh request, words like "retry" can name the work itself.
const RESUME_REQUEST = /^(?:(?:can|could|would|will) you )?(?:please )?(?:(?:continue|resume|proceed|finish|carry on|keep going|go on|retry|redo|try again)(?: (?:with |on )?(?:it|this|that|the same task|same task|(?:the |our |my )?(?:last|previous|current) (?:task|work|chat|session)))?|pick up where (?:you|we) left off|same task|once more|again)(?:,? please)?[.!?]*$/i;

// A continuation lead with specifics after it ("continue the remove
// command work") is still the same task, even though it is not a bare
// resume request. Only used once checkpointRelates has already tied the
// turn to the stored task, so it cannot hijack an unrelated turn.
const CONTINUATION_LEAD = /^(?:(?:can|could|would|will) you )?(?:please )?(?:continue|resume|proceed|carry on|keep going|go on|retry|redo|try again|pick up)\b/i;

/**
 * True when the prompt asks to carry on with earlier work rather than
 * naming a fresh task: a bare "continue", or a continuation lead with
 * specifics. Such a prompt carries no task classification of its own,
 * so a resumed turn must inherit the stored task's classification,
 * output file and remaining URLs instead of classifying "continue".
 */
export function isContinuationRequest(prompt) {
  const user = String(prompt ?? '').trim().replace(/\s+/g, ' ');
  return Boolean(user) && (RESUME_REQUEST.test(user) || CONTINUATION_LEAD.test(user));
}

/**
 * True when a stored task checkpoint plausibly belongs to the turn about to
 * run. The session can start a different task. A plain "continue" or
 * "resume" continues it; so does a continuation lead naming one
 * distinctive word of it ("continue the money task"). Otherwise the
 * overlap must be strong: any two shared common words hijacked
 * unrelated turns into the wrong task (audit #437). An empty user
 * prompt relates to nothing — only an explicit continuation shape
 * resumes; an empty checkpoint prompt likewise only answers one.
 */
const GENERIC_TASK_WORDS = new Set(
  'task work thing things stuff file files code project app continue resume proceed finish retry redo again please'.split(' '),
);
function distinctiveWords(text) {
  return new Set([...checkpointWords(text)].filter((w) => !GENERIC_TASK_WORDS.has(w)));
}
function promptIdentityParts(t) {
  const text = String(t ?? '').toLowerCase();
  const parts = {
    base: [...text.matchAll(/\d+(?:\.\d+)?|0x[0-9a-f]{8,}|[\w./-]+\.(?:mjs|cjs|js|ts|tsx|jsx|py|md|json|sh|html?|css)\b/g)].map((m) => m[0]).sort().join('|'),
    coin: [...text.matchAll(/\b(btc|eth|sol|usdc|usdt|cad|usd)\b/g)].map((m) => m[1]).sort().join('|'),
    to: [...text.matchAll(/\bto\s+([a-z][a-z'-]{1,30})\b/g)].map((m) => m[1]).sort().join('|'),
    negated: /\b(?:do not|don't|never)\b/.test(text) ? 'yes' : '',
    verb: /^\s*(?:please\s+)?(add|remove|delete|create|fix|buy|sell|send|receive)\b/.exec(text)?.[1] || '',
  };
  return parts;
}
function promptIdentity(t) {
  const p = promptIdentityParts(t);
  return [p.base, p.coin, p.to, p.negated, p.verb].join('::');
}
// Conflict only when both sides name a category and they differ:
// a bare continuation naming no coin/verb still relates.
function promptIdentityConflict(a, b) {
  const pa = promptIdentityParts(a); const pb = promptIdentityParts(b);
  return Object.keys(pa).some((k) => pa[k] && pb[k] && pa[k] !== pb[k]);
}
export function checkpointRelates(checkpoint, prompt, { strict = false } = {}) {
  if (!checkpoint || typeof checkpoint !== 'object') return false;
  const saved = String(checkpoint.prompt ?? '').trim();
  const user = String(prompt ?? '').trim();
  if (!saved) return RESUME_REQUEST.test(user.replace(/\s+/g, ' '));
  if (!user) return false;
  // "continue" is a continuation in plain words, even with no shared nouns.
  // So is a retry: "try again" after a provider failure is the same task,
  // and clearing the checkpoint on it would lose the thread it needs.
  if (RESUME_REQUEST.test(user.replace(/\s+/g, ' '))) return true;
  // Re-sending the same prompt is continuing this task, not a new one.
  // One-word substitution is a different task ("fix login bug in
  // auth" vs "...in payments"), not a continuation.
  const savedSeq = saved.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const userSeq = user.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  if (savedSeq.length >= 3 && savedSeq.length === userSeq.length) {
    const diffs = savedSeq.filter((w, i) => w !== userSeq[i]);
    if (diffs.length === 1) return false;
  }
  if (isSameTaskPrompt(saved, user)) return true;
  if (promptIdentityConflict(saved, user)) return false;
  // A saved plan belongs to its own prompt: a finished or abandoned plan
  // must not leak into a different ask just because a few common words match
  // (live: an unrelated run resumed "4/4 plan items done"). A near-same
  // prompt already returned true above; "continue the X task" still works.
  const savedPlan = Array.isArray(checkpoint.plan) ? checkpoint.plan : [];
  if (savedPlan.length && !CONTINUATION_LEAD.test(user.replace(/\s+/g, ' '))) return false;
  const savedWords = distinctiveWords(saved);
  // A saved prompt with no distinctive words ('hi', 'fix the code')
  // ties to nothing: it must not resume into every later task.
  if (!savedWords.size) return false;
  const userWords = distinctiveWords(user);
  let shared = 0;
  for (const w of savedWords) if (userWords.has(w)) shared += 1;
  if (strict) {
    // Cross-session adoption seeds jobs/partial: demand most of the
    // saved task's words, not any two shared nouns.
    return shared >= 2 && shared / savedWords.size > 0.75 && shared / Math.max(1, userWords.size) >= 0.5;
  }
  // "continue the money task" names the task by one distinctive word:
  // the continuation lead plus that word is the tie (audit #437 —
  // this shape used to miss and drop the checkpoint).
  if (CONTINUATION_LEAD.test(user.replace(/\s+/g, ' '))) return shared >= 1;
  // Otherwise demand real overlap, not any two common words.
  return shared >= 3
    || (shared >= 2 && shared / Math.min(savedWords.size, Math.max(1, userWords.size)) >= 0.5);
}

/**
 * The note handed back to the model. It names the recorded evidence and says
 * plainly that the workspace must be re-checked, because a checkpoint is a
 * memory of the last run, not a verified description of the current files.
 */
export function recoveryInstruction(record, { pendingAssessment = null } = {}) {
  if (!record) return '';
  const done = [
    record.inspected ? 'inspected files' : '',
    record.changed ? 'made changes' : '',
    record.tested ? 'ran checks' : '',
  ].filter(Boolean);
  const lines = [
    '[Recovered task checkpoint] An earlier run in this workspace stopped before it finished' +
      (record.stopReason ? ` (${record.stopReason})` : '') + '.',
    record.signed === false
      ? 'This checkpoint was unsigned or tampered, so its landed claims were downgraded to unverified: re-check the workspace and redo any step you cannot verify here; do not skip work on its say-so.'
      : '',
    record.prompt ? `Request at that point: ${record.prompt}` : '',
    record.outputFile && !record.outputWritten
      ? `${record.outputFile} is still unwritten — call write_file for it (first chunk if long, then append_file the rest) before summarizing.`
      : '',
    done.length ? `Observed then: ${done.join(', ')}.` : 'No inspection or edits had been observed.',
    record.remainingUrls.length
      ? `Sources still unvisited: ${record.remainingUrls.join(', ')}.`
      : '',
    record.plan?.length
      ? `Recorded plan: ${record.plan.filter((s) => s.done).length}/${record.plan.length} done.` +
        (record.plan.some((s) => !s.done)
          ? ` Still open: ${record.plan.filter((s) => !s.done).map((s) => s.text).join('; ')}.`
          : ' Every recorded step was marked done; verify it before claiming completion.')
      : '',
    record.thinkingNotes?.goal
      ? `Durable thinking notes (${record.thinkingNotes.path || '.termux-code/thinking-notes.md'}): goal ${record.thinkingNotes.goal}` +
        (record.thinkingNotes.steps?.length
          ? `; steps: ${record.thinkingNotes.steps.map((s) => `${s.done && s.checkPassed ? '[done]' : '[open]'} ${s.text} (check: ${s.check})`).slice(0, 4).join('; ')}.`
          : '.') +
        (record.thinkingNotes.pendingLines?.length
          ? ` Request lines still open: ${record.thinkingNotes.pendingLines.slice(0, 5).join(' | ')}.`
          : '')
      : '',
    record.thinkingNotes?.steps?.some((s) => !(s.done && s.checkPassed))
      ? 'Follow the durable thinking-notes steps in order; do not replace them with a new plan.'
      : '',
    record.inspected && !record.changed
      ? 'Inspection is recorded as done. Do not re-read the whole original file; start the edits now, one small write per file.'
      : '',
    bigBuildResumeNote(record.modules, (record.plan || []).filter((s) => !s.done).map((s) => s.text)),
    record.changedFiles?.length
      ? `Files changed before the stop: ${record.changedFiles.join(', ')}. Continue from these files; do NOT delete, rewrite from scratch, or restart completed files. Check them with read_file/list_dir, extend them with edit_file or append_file, and finish the open steps only.`
      : '',
    record.checks?.length
      ? `Checks recorded before the stop: ${record.checks.map((c) => `${c.command} (${c.status === 'stale' ? 'check pending, rerun it before finishing' : c.status})`).join('; ')}.`
      : '',
    record.unverified
      ? `Exact unverified state: check ${record.unverified.check || '(none recorded)'}; reason: ${record.unverified.reason || '(none recorded)'}; next step: ${record.unverified.nextStep || 'run the check, then finish'}.`
      : '',
    record.parkedRoutes?.length
      ? `Routes parked when it stopped (they may have reopened since): ${record.parkedRoutes.join(', ')}.`
      : '',
    // Fingerprint verdict when the caller assessed it (audit 467):
    // landed = skip, unchanged = redo allowed, unknown = exact warn,
    // external never auto-redo blind. Unassessed keeps the legacy warn.
    record.pendingTool ? (pendingAssessment?.note
      || `A ${record.pendingTool.name} call${record.pendingTool.target ? ` on ${record.pendingTool.target}` : ''} was in flight when the session closed; verify whether it landed before rerunning it, never blindly redo a mutating/external step.`) : '',
    record.completionState ? `Completion state recorded at the stop: ${record.completionState}. A resumed run is partial until a real check re-runs and passes here.` : '',
    seedableHordeJobs(record.hordeJobs, { promptHash: record.promptHash }).length
      ? `Queued provider jobs recorded before the stop (resume polling these ids before resubmitting, still fresh and bound to this prompt): ${seedableHordeJobs(record.hordeJobs, { promptHash: record.promptHash }).map((j) => `${j.jobId}${j.modelId ? ` on ${j.modelId}` : ''}`).join(', ')}.`
      : '',
    record.partial?.text && record.promptHash && record.partial.promptHash === record.promptHash
      ? `Partial output saved before the stop (${record.partial.chars} chars${record.partial.truncated ? ', tail kept' : ''}${record.partial.target ? `, target ${record.partial.target}` : ''}, unverified, continue from it, do not restart):\n${record.partial.text}`
      : '',
    record.failurePacket && record.promptHash && record.failurePacket.promptHash === record.promptHash
      ? renderFailurePacket(record.failurePacket) : '',
    formatExternalEffectsNotice(record.externalEffects || []),
    'This is a note, not proof: the files may have changed since. Re-check the workspace before relying on it, then continue from the existing progress (do not restart the task) and finish the remaining work, or report honestly what is still missing.',
  ];
  return lines.filter(Boolean).join('\n');
}

/**
 * Every open checkpoint in this workspace, newest first (bounded).
 * Relaunch discovery (J 2026-12-19): checkpoints are keyed by session
 * id, so a plain relaunch that mints a fresh session orphaned the
 * killed session's task — "continue" found nothing. Startup scans
 * here and adopts the newest interrupted task instead.
 */
export async function listOpenCheckpoints(root, { limit = 8, ...opts } = {}) {
  const workspace = path.resolve(root);
  const dir = path.join(workspace, CHECKPOINT_DIR);
  try {
    if (!(await fs.lstat(dir)).isDirectory()) return [];
    const names = (await fs.readdir(dir))
      .filter((n) => /^task-checkpoint-([a-f0-9]{64}|unsaved)\.json$/.test(n) || n === CHECKPOINT_NAME);
    const records = [];
    for (const name of names) {
      const file = path.join(dir, name);
      const main = await readCheckpointFileState(workspace, file, opts);
      let record = main.record;
      if (!record && (main.state === 'torn' || main.state === 'missing')) record = await readCheckpointFile(workspace, `${file}.bak`, opts);
      if (record && (record.prompt || record.plan?.length)) records.push(record);
    }
    // Resume targets the incomplete MAIN task first; a newer follow-up
    // checkpoint never jumps the queue ahead of it.
    records.sort((a, b) => {
      const roleRank = (r) => (r.taskRole === 'followup' ? 1 : 0);
      const doneRank = (r) => (r.completionState === 'verified' ? 1 : 0);
      return roleRank(a) - roleRank(b) || doneRank(a) - doneRank(b)
        || String(b.updated || '').localeCompare(String(a.updated || ''));
    });
    return records.slice(0, limit);
  } catch {
    return [];
  }
}

/**
 * Same-task dedupe (J 2026-12-19: re-piecing the same prompt 18
 * times). Word-set Jaccard between the saved task prompt and a new
 * prompt; a resend of the same or near-same prompt is a continuation
 * of the existing task state, never a restart from zero.
 */
export function promptSimilarity(a, b) {
  const wa = checkpointWords(String(a ?? '').slice(0, PROMPT_LIMIT));
  const wb = checkpointWords(String(b ?? '').slice(0, PROMPT_LIMIT));
  if (!wa.size || !wb.size) return 0;
  let shared = 0;
  for (const w of wa) if (wb.has(w)) shared += 1;
  return shared / (wa.size + wb.size - shared);
}

export function isSameTaskPrompt(savedPrompt, newPrompt) {
  const saved = String(savedPrompt ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  const fresh = String(newPrompt ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!saved || !fresh) return false;
  // Money amounts, addresses and file paths are identity: 100 CAD
  // is not 200 CAD, auth.mjs is not payments.mjs.
  if (promptIdentityConflict(saved, fresh)) return false;
  const aSeq = saved.split(/[^a-z0-9]+/).filter(Boolean);
  const bSeq = fresh.split(/[^a-z0-9]+/).filter(Boolean);
  if (aSeq.length >= 3 && aSeq.length === bSeq.length
    && aSeq.filter((w, i) => w !== bSeq[i]).length === 1) return false;
  if (saved === fresh || fresh.startsWith(saved.slice(0, 120)) || saved.startsWith(fresh.slice(0, 120))) return true;
  return promptSimilarity(saved, fresh) >= 0.5;
}

/** Plan progress x/y for the one plain line shown on resume/dedupe. */
export function checkpointProgressLine(record) {
  const plan = Array.isArray(record?.plan) ? record.plan : [];
  if (!plan.length) return null;
  const done = plan.filter((s) => s.done).length;
  return `${done}/${plan.length} plan items done`;
}

/** Retention sweep: expired task checkpoints (+.bak, staged prompts) go. */
export async function pruneTaskCheckpoints(root, { now = Date.now(), maxAgeMs = CHECKPOINT_TTL_MS } = {}) {
  const workspace = path.resolve(root);
  const dir = path.join(workspace, CHECKPOINT_DIR);
  const dropped = [];
  try {
    if (!(await fs.lstat(dir)).isDirectory()) return { dropped };
    for (const name of await fs.readdir(dir)) {
      if (!/^task-checkpoint-([a-f0-9]{64}|unsaved)\.json(\.bak)?$/.test(name) && name !== CHECKPOINT_NAME) continue;
      const file = path.join(dir, name);
      const st = await fs.stat(file).catch(() => null);
      if (st && now - st.mtimeMs > maxAgeMs) { await fs.rm(file, { force: true }); dropped.push(name); }
    }
    const promptDir = path.join(dir, 'prompts');
    for (const name of await fs.readdir(promptDir).catch(() => [])) {
      const file = path.join(promptDir, name);
      const st = await fs.stat(file).catch(() => null);
      if (st && now - st.mtimeMs > maxAgeMs) { await fs.rm(file, { force: true }); dropped.push(`prompts/${name}`); }
    }
  } catch { /* sweep is best effort */ }
  return { dropped };
}
