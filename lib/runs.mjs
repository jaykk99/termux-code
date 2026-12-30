/**
 * D6 headless and background runs.
 *
 * Every headless run owns `.termux-code/runs/<runId>/`:
 *   run.json      durable status: state, pid, completion state, exit code
 *   final.json    the final result object (completion state included)
 *   report.md     copy of the task report written for this run
 *   stream.jsonl  detached child's stream-JSON stdout
 *   stderr.log    detached child's progress and errors
 *
 * A detached start spawns an unref'd child with its own stdio files and
 * returns the run id at once. The child keeps the run alive after the parent
 * exits; wait/status/tasks/stop read and update the same run.json.
 */
import { promises as fs } from 'node:fs';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { redactAllSecrets } from './secret-guard.mjs';
import { writeFileAtomic } from './atomic-write.mjs';

export const RUNS_DIR = '.termux-code/runs';
export const RUN_ID_RE = /^run-[A-Za-z0-9-]{6,80}$/;
const TERMINAL = new Set(['completed', 'stopped', 'failed']);
const RECORD_LIMIT = 128 * 1024;

function clean(value, max = 400) {
  return redactAllSecrets(String(value ?? '')).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

export function newRunId(now = Date.now()) {
  const stamp = new Date(now).toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
  return `run-${stamp}-${randomBytes(3).toString('hex')}`;
}

export function isRunId(value) {
  return RUN_ID_RE.test(String(value ?? ''));
}

export function runsRoot(root) {
  return path.join(path.resolve(root), '.termux-code', 'runs');
}

export function runDir(root, runId) {
  if (!isRunId(runId)) throw new Error(`invalid run id ${JSON.stringify(runId)}`);
  return path.join(runsRoot(root), runId);
}

async function writeJsonAtomic(file, data) {
  const payload = JSON.stringify(data, null, 2) + '\n';
  if (Buffer.byteLength(payload) > RECORD_LIMIT) throw new Error('run record too large');
  await writeFileAtomic(file, payload, { mode: 0o600 });
}

export async function readRunRecord(root, runId) {
  if (!isRunId(runId)) return null;
  try {
    const raw = await fs.readFile(path.join(runDir(root, runId), 'run.json'), 'utf8');
    if (raw.length > RECORD_LIMIT) return null;
    const record = JSON.parse(raw);
    if (!record || record.id !== runId || typeof record !== 'object') return null;
    return record;
  } catch {
    return null;
  }
}

export async function updateRunRecord(root, runId, patch = {}) {
  if (!isRunId(runId)) return null;
  const existing = await readRunRecord(root, runId).catch(() => null);
  const base = existing || { version: 1, id: runId, startedAt: new Date().toISOString() };
  const record = {
    ...base,
    ...patch,
    id: runId,
    updatedAt: new Date().toISOString(),
  };
  if (record.task !== undefined) record.task = clean(record.task, 500);
  if (record.error !== undefined && record.error !== null) record.error = clean(record.error, 500);
  await writeJsonAtomic(path.join(runDir(root, runId), 'run.json'), record);
  return record;
}

export async function createRunRecord({
  root, runId = null, task = '', cwd = root, detached = false, sessionId = null,
  pid = process.pid, state = 'running', completionState = null, exitCode = null,
} = {}) {
  const id = runId && isRunId(runId) ? runId : newRunId();
  const existing = await readRunRecord(root, id).catch(() => null);
  return updateRunRecord(root, id, {
    version: 1,
    task: task || existing?.task || '',
    cwd: path.resolve(cwd || root),
    detached: detached === true || existing?.detached === true,
    pid: pid ?? existing?.pid ?? null,
    state: state || existing?.state || 'running',
    completionState: completionState ?? existing?.completionState ?? null,
    exitCode: exitCode ?? existing?.exitCode ?? null,
    sessionId: sessionId ?? existing?.sessionId ?? null,
    startedAt: existing?.startedAt || new Date().toISOString(),
  });
}

export async function listRuns(root, { limit = 100 } = {}) {
  const dir = runsRoot(root);
  let names = [];
  try { names = await fs.readdir(dir, { withFileTypes: true }); } catch { return []; }
  const out = [];
  for (const ent of names) {
    if (!ent.isDirectory() || !isRunId(ent.name)) continue;
    const record = await readRunRecord(root, ent.name);
    if (record) out.push(record);
    if (out.length >= limit * 2) break;
  }
  return out
    .sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')) || String(b.id).localeCompare(String(a.id)))
    .slice(0, limit);
}

export function isTerminalRun(record) {
  return Boolean(record && TERMINAL.has(record.state));
}

function pidAlive(pid) {
  const n = Number(pid);
  if (!Number.isInteger(n) || n <= 0) return false;
  try { process.kill(n, 0); return true; } catch (err) { return err?.code === 'EPERM'; }
}

/**
 * Start a detached run and return the run id immediately. The child gets the
 * same CLI args (minus --detach) plus --run-id <id> --detach-child so it
 * records its result in the same run directory.
 */
export function startDetachedRun({
  root = process.cwd(), binPath, argv = [], task = '', env = process.env,
  cwd = root, sessionId = null,
} = {}) {
  if (!binPath) throw new Error('binPath is required');
  const id = newRunId();
  const dir = runDir(root, id);
  const startedAt = new Date().toISOString();
  return (async () => {
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    await updateRunRecord(root, id, {
      version: 1, task: clean(task, 500), cwd: path.resolve(cwd || root),
      detached: true, state: 'running', completionState: null, exitCode: null,
      pid: null, sessionId, startedAt,
    });
    const outFd = await fs.open(path.join(dir, 'stream.jsonl'), 'a', 0o600);
    const errFd = await fs.open(path.join(dir, 'stderr.log'), 'a', 0o600);
    const childArgs = [
      ...argv.filter((a) => a !== '--detach' && !String(a).startsWith('--detach=')),
      '--run-id', id, '--detach-child', '--headless',
    ];
    if (!argv.some((a) => a === '--output-format' || String(a).startsWith('--output-format=') || a === '--json')) {
      childArgs.push('--output-format', 'stream-json');
    }
    let child;
    let spawnError = null;
    let spawnSettled = null;
    const spawnReady = new Promise((resolve) => { spawnSettled = resolve; });
    try {
      child = spawn(process.execPath, [binPath, ...childArgs], {
        cwd: path.resolve(cwd || root),
        env: {
          ...env,
          TERMUX_CODE_RUN_ID: id,
          TERMUX_CODE_DETACHED_RUN: '1',
          TERMUX_CODE_NO_UPDATE: '1',
          TERMUX_CODE_NO_HOT_UPDATE: '1',
        },
        detached: true,
        stdio: ['ignore', outFd.fd, errFd.fd],
      });
      // Listen immediately: a fast spawn failure must never be an unhandled
      // 'error' event while the run record is still being written. The
      // listeners are attached before any await so a 'spawn' event that
      // fires during the fd close is never missed.
      child.on('error', (err) => { spawnError = err; spawnSettled?.(); });
      child.once('spawn', () => spawnSettled?.());
    } finally {
      await outFd.close().catch(() => {});
      await errFd.close().catch(() => {});
    }
    await Promise.race([spawnReady, new Promise((resolve) => setTimeout(resolve, 1000))]);
    const failed = () => updateRunRecord(root, id, {
      state: 'failed', completionState: 'not_started', exitCode: 1,
      error: 'detached child could not start',
    });
    if (spawnError) return failed();
    const record = await updateRunRecord(root, id, {
      pid: child.pid ?? null,
      state: 'running',
      detached: true,
    });
    if (spawnError) return failed();
    child.unref();
    return record;
  })();
}

export async function waitForRun(root, runId, { timeoutMs = 300_000, pollMs = 100 } = {}) {
  const started = Date.now();
  for (;;) {
    const record = await readRunRecord(root, runId);
    if (!record) return { ok: false, error: `no run ${runId} in .termux-code/runs` };
    if (isTerminalRun(record)) return { ok: true, record };
    if (record.pid && !pidAlive(record.pid)) {
      // Give the child a final moment to write its terminal record.
      await new Promise((r) => setTimeout(r, pollMs * 2));
      const after = await readRunRecord(root, runId);
      if (after && isTerminalRun(after)) return { ok: true, record: after };
      const failed = await updateRunRecord(root, runId, {
        state: 'failed', completionState: after?.completionState || 'partial', exitCode: 1,
        error: 'run process ended without writing a final state',
      });
      return { ok: true, record: failed };
    }
    if (Date.now() - started >= timeoutMs) {
      return { ok: false, error: `timed out waiting for run ${runId} (${Math.round(timeoutMs / 1000)}s)`, record };
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

export async function stopRun(root, runId, { timeoutMs = 20_000, pollMs = 100 } = {}) {
  const record = await readRunRecord(root, runId);
  if (!record) return { ok: false, error: `no run ${runId} in .termux-code/runs` };
  if (isTerminalRun(record)) return { ok: true, record, alreadyStopped: true };
  const pid = Number(record.pid);
  if (!Number.isInteger(pid) || pid <= 0) {
    return { ok: false, error: `run ${runId} has no pid to stop`, record };
  }
  let sent = false;
  try { process.kill(pid, 'SIGTERM'); sent = true; } catch (err) {
    if (err?.code !== 'ESRCH') return { ok: false, error: `could not signal run ${runId}: ${err?.code || err?.message || 'error'}`, record };
  }
  const waited = await waitForRun(root, runId, { timeoutMs, pollMs });
  if (!waited.ok) return waited;
  return { ok: true, sent, record: waited.record };
}

export async function finalizeRun({
  root, runId = null, state = 'completed', completionState = 'partial',
  exitCode = 1, finalPayload = null, reportText = null, reportPath = null,
  error = null, sessionId = null, checkpointFile = null,
} = {}) {
  if (!runId || !isRunId(runId)) return null;
  const dir = runDir(root, runId);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const existing = await readRunRecord(root, runId).catch(() => null);
  const final = {
    ...(finalPayload && typeof finalPayload === 'object' ? finalPayload : {}),
    runId,
    state,
    completionState,
    exitCode,
    ...(error ? { error: clean(error, 500) } : {}),
    finishedAt: new Date().toISOString(),
  };
  await writeJsonAtomic(path.join(dir, 'final.json'), final);
  let report = reportText;
  if (typeof report !== 'string') {
    const candidate = reportPath || path.join(path.resolve(root), '.termux-code', 'last-report.md');
    try { report = await fs.readFile(candidate, 'utf8'); } catch { report = null; }
  }
  if (!report) {
    report = [
      `# Run ${runId}`,
      '',
      `Task: ${existing?.task || '(unknown)'}`,
      `State: ${state}`,
      `Completion state: ${completionState}`,
      `Exit code: ${exitCode}`,
      `Finished: ${final.finishedAt}`,
      error ? `Error: ${clean(error, 500)}` : '',
      '',
    ].filter(Boolean).join('\n') + '\n';
  }
  await writeFileAtomic(path.join(dir, 'report.md'), report, { mode: 0o600 });
  return updateRunRecord(root, runId, {
    state,
    completionState,
    exitCode,
    finishedAt: final.finishedAt,
    error: error ? clean(error, 500) : null,
    sessionId: sessionId ?? existing?.sessionId ?? null,
    checkpointFile: checkpointFile ?? existing?.checkpointFile ?? null,
    finalFile: path.join(dir, 'final.json'),
    reportFile: path.join(dir, 'report.md'),
  });
}

/** A rewind makes a prior verified run partial; keep the run record honest. */
export async function markRunRewound(root, runId, info = {}) {
  if (!runId || !isRunId(runId)) return null;
  const record = await readRunRecord(root, runId);
  if (!record) return null;
  const updated = await updateRunRecord(root, runId, {
    state: record.state === 'running' ? record.state : 'stopped',
    completionState: 'partial',
    exitCode: record.exitCode ?? 1,
    rewoundTo: clean(info.target || '', 120) || null,
    rewoundAt: new Date().toISOString(),
  });
  try {
    const file = path.join(runDir(root, runId), 'final.json');
    const raw = JSON.parse(await fs.readFile(file, 'utf8'));
    const next = {
      ...raw,
      completionState: 'partial',
      completion: raw.completion && typeof raw.completion === 'object'
        ? { ...raw.completion, state: 'partial', verified: false }
        : raw.completion,
      rewoundTo: clean(info.target || '', 120) || null,
      rewoundAt: updated.rewoundAt,
    };
    await writeJsonAtomic(file, next);
  } catch { /* no final yet or unreadable: run.json still carries partial */ }
  return updated;
}

export function formatRunLine(record = {}) {
  const task = clean(record.task || '', 90);
  const state = record.state || 'unknown';
  const completion = record.completionState || '-';
  const pid = record.pid ? ` pid ${record.pid}` : '';
  return `${record.id} · ${state} · completion ${completion}${pid} · ${task || '(no task)'}`;
}

function exitCodeOfRecord(record) {
  if (Number.isInteger(Number(record?.exitCode))) return Number(record.exitCode);
  return record?.completionState === 'verified' ? 0 : 1;
}

async function rootFromArgs(args = []) {
  let root = process.cwd();
  for (let i = 0; i < args.length; i++) {
    if ((args[i] === '-C' || args[i] === '--cwd' || args[i] === '--root') && args[i + 1]) {
      root = path.resolve(args[i + 1]);
      i += 1;
    } else if (String(args[i]).startsWith('--cwd=') || String(args[i]).startsWith('--root=')) {
      root = path.resolve(String(args[i]).split('=').slice(1).join('='));
    }
  }
  return root;
}

export async function runStatusCli({ root = process.cwd(), args = [], stdout = process.stdout } = {}) {
  const workspace = await rootFromArgs(args);
  const id = args.find((a) => !String(a).startsWith('-'));
  const asJson = args.includes('--json');
  if (!id) {
    stdout.write('Usage: termux-code status <runId>\n');
    return 2;
  }
  const record = await readRunRecord(workspace, id);
  if (!record) {
    stdout.write(`No run ${id} in .termux-code/runs\n`);
    return 1;
  }
  if (asJson) stdout.write(JSON.stringify(record) + '\n');
  else {
    const lines = [
      `run: ${record.id}`,
      `state: ${record.state || 'unknown'}`,
      `completion state: ${record.completionState || '-'}`,
      `exit code: ${record.exitCode ?? '-'}`,
      `pid: ${record.pid ?? '-'}`,
      `task: ${clean(record.task || '', 300)}`,
      `started: ${record.startedAt || '-'}`,
      `updated: ${record.updatedAt || '-'}`,
      ...(record.error ? [`error: ${clean(record.error, 300)}`] : []),
    ];
    stdout.write(lines.join('\n') + '\n');
  }
  return 0;
}

export async function waitRunCli({ root = process.cwd(), args = [], stdout = process.stdout } = {}) {
  const workspace = await rootFromArgs(args);
  const id = args.find((a) => !String(a).startsWith('-'));
  if (!id) {
    stdout.write('Usage: termux-code wait <runId> [--timeout seconds]\n');
    return 2;
  }
  let timeoutMs = 300_000;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--timeout' && args[i + 1]) { timeoutMs = Math.max(100, Number(args[i + 1]) * 1000 || timeoutMs); i += 1; }
    else if (String(args[i]).startsWith('--timeout=')) { timeoutMs = Math.max(100, Number(String(args[i]).split('=')[1]) * 1000 || timeoutMs); }
  }
  const result = await waitForRun(workspace, id, { timeoutMs });
  if (!result.ok) {
    stdout.write(JSON.stringify({ ok: false, runId: id, error: result.error }) + '\n');
    return 1;
  }
  let final = null;
  try {
    final = JSON.parse(await fs.readFile(path.join(runDir(workspace, id), 'final.json'), 'utf8'));
  } catch { final = null; }
  stdout.write(JSON.stringify(final || result.record) + '\n');
  return exitCodeOfRecord(result.record);
}

export async function stopRunCli({ root = process.cwd(), args = [], stdout = process.stdout } = {}) {
  const workspace = await rootFromArgs(args);
  const id = args.find((a) => !String(a).startsWith('-'));
  if (!id) {
    stdout.write('Usage: termux-code stop <runId>\n');
    return 2;
  }
  const result = await stopRun(workspace, id);
  if (!result.ok) {
    stdout.write(JSON.stringify({ ok: false, runId: id, error: result.error, state: result.record?.state || null }) + '\n');
    return 1;
  }
  stdout.write(JSON.stringify({
    ok: true, runId: id, state: result.record.state,
    completionState: result.record.completionState || null,
    exitCode: result.record.exitCode ?? null,
    alreadyStopped: result.alreadyStopped === true,
  }) + '\n');
  return 0;
}

export async function tasksCli({ root = process.cwd(), args = [], stdout = process.stdout } = {}) {
  const workspace = await rootFromArgs(args);
  const runs = await listRuns(workspace);
  if (args.includes('--json')) {
    stdout.write(JSON.stringify({ runs }) + '\n');
    return 0;
  }
  if (!runs.length) {
    stdout.write('No background or in-flight runs.\n');
    return 0;
  }
  stdout.write(runs.map(formatRunLine).join('\n') + '\n');
  return 0;
}
