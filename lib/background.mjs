/**
 * Background processes for the Termux agent.
 *
 * A dev server or a long render has to outlive the tool call that started it,
 * while the agent keeps working. Each job is launched detached with stdout and
 * stderr redirected to a log under `.termux-code/proc/`, and recorded in a
 * small registry in the same folder.
 *
 * Safety is about ownership, not content: stop() only signals a PID it finds
 * in this workspace's registry, whose kernel start time still matches the one
 * recorded at launch. That prevents a recycled PID (or another workspace's
 * job) from being killed. The agent process itself is never a target.
 *
 * The signal goes to the job's own process group, not just the shell
 * wrapper: `sh -c 'node server.js'` forks, so killing only the shell left
 * the server holding its port while stop reported success (live
 * 2026-12-12). The group is the job's own tree — detached at launch, so
 * its id is the recorded PID — and it is only signalled after the leader's
 * start time verifies, or, when the leader already exited, when the
 * remaining members started with the job.
 */

import { promises as fs, constants as fsConstants } from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { writeFileAtomic } from './atomic-write.mjs';
import { randomUUID } from 'node:crypto';
import { shellEnvForRuntime } from './proxy.mjs';

export const PROC_DIR = '.termux-code/proc';
export const REGISTRY_NAME = 'registry.json';
export const MAX_JOBS = 32;
export const MAX_COMMAND = 4000;
export const MAX_LABEL = 80;
export const MAX_LOG_CHARS = 12_000;
const REGISTRY_LIMIT = 64 * 1024;
const STOP_GRACE_MS = 1500;
const KILL_GRACE_MS = 700;

const ID_RE = /^p-[a-f0-9]{8}$/;

/** Termux has no /bin/sh; use the same shell convention as the bash tool. */
export function backgroundShell(env = process.env) {
  const prefix = env.PREFIX || '';
  if (prefix.startsWith('/') && prefix.endsWith('/usr')) return path.join(prefix, 'bin', 'sh');
  if (env.SHELL && path.isAbsolute(env.SHELL)) return env.SHELL;
  return '/bin/sh';
}

function procDir(root) {
  return path.join(path.resolve(root), PROC_DIR);
}

function logPathFor(root, id) {
  return path.join(procDir(root), `${id}.log`);
}

function oneLine(value, limit) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, limit);
}

async function ensureProcDir(root) {
  const dir = procDir(root);
  let stat;
  try {
    stat = await fs.lstat(dir);
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    stat = await fs.lstat(dir);
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`${PROC_DIR} is not a directory; refusing to write process state through it.`);
  }
  return dir;
}

/**
 * Start time of a live PID from /proc (field 22), or null when /proc is not
 * readable. Comparing it at stop() time is what makes PID reuse harmless.
 */
async function procStartTime(pid) {
  try {
    const text = await fs.readFile(`/proc/${pid}/stat`, 'utf8');
    const close = text.lastIndexOf(')');
    if (close < 0) return null;
    const fields = text.slice(close + 2).trim().split(/\s+/);
    // fields[0] is field 3 (state); starttime is field 22.
    return fields[19] || null;
  } catch {
    return null;
  }
}

function signalAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

/** Live members of a process group, from /proc. Empty without /proc. */
async function groupMembers(pgid) {
  if (process.platform === 'win32') return [];
  let names;
  try {
    names = await fs.readdir('/proc');
  } catch {
    return [];
  }
  const members = [];
  for (const name of names) {
    if (!/^\d+$/.test(name)) continue;
    try {
      const text = await fs.readFile(`/proc/${name}/stat`, 'utf8');
      const close = text.lastIndexOf(')');
      if (close < 0) continue;
      const fields = text.slice(close + 2).trim().split(/\s+/);
      // fields[0] is field 3 (state); pgrp is field 5, starttime field 22.
      if (Number(fields[2]) === pgid) members.push({ pid: Number(name), startTime: fields[19] || null });
    } catch { /* exited mid-scan */ }
  }
  return members;
}

/**
 * Group members that plausibly belong to this job: started at or shortly
 * after the leader. A recycled group id would hold unrelated, much younger
 * processes, so those never count as the job.
 */
async function jobGroupMembers(entry) {
  const leaderStart = Number(entry?.startTime);
  if (!Number.isFinite(leaderStart)) return [];
  const members = await groupMembers(entry.pid);
  // starttime is clock ticks since boot (usually 100/s): 30 minutes of them.
  return members.filter((m) => {
    const start = Number(m.startTime);
    return Number.isFinite(start) && start >= leaderStart && start - leaderStart <= 30 * 60 * 100;
  });
}

async function entryRunning(entry) {
  if (!entry || !Number.isInteger(entry.pid) || entry.pid <= 1) return false;
  if (signalAlive(entry.pid)) {
    const now = await procStartTime(entry.pid);
    if (entry.startTime && now && now !== entry.startTime) return false;
    return true;
  }
  // The shell wrapper can exit while the server it forked keeps the port.
  // That job is still running in every way that matters to its owner.
  return (await jobGroupMembers(entry)).length > 0;
}

/** Signal the job's whole tree; fall back to the leader alone. */
function signalJob(entry, sig) {
  if (process.platform !== 'win32') {
    try {
      process.kill(-entry.pid, sig);
      return;
    } catch (err) {
      if (err?.code === 'ESRCH') throw err;
      // Group signal refused (no such group yet, permissions): leader next.
    }
  }
  process.kill(entry.pid, sig);
}

function validateEntry(raw, workspace) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (typeof raw.id !== 'string' || !ID_RE.test(raw.id)) return null;
  if (raw.workspace !== workspace) return null;
  if (!Number.isInteger(raw.pid) || raw.pid <= 1 || raw.pid === process.pid) return null;
  if (typeof raw.command !== 'string' || !raw.command.trim()) return null;
  const log = path.join(procDir(workspace), `${raw.id}.log`);
  return {
    id: raw.id,
    pid: raw.pid,
    command: oneLine(raw.command, MAX_COMMAND),
    label: oneLine(raw.label || '', MAX_LABEL),
    log,
    logRel: path.posix.join(PROC_DIR, `${raw.id}.log`),
    started: typeof raw.started === 'string' ? raw.started.slice(0, 40) : '',
    startTime: typeof raw.startTime === 'string' ? raw.startTime.slice(0, 40) : null,
    workspace,
  };
}

async function readRegistry(root) {
  const workspace = path.resolve(root);
  const file = path.join(procDir(workspace), REGISTRY_NAME);
  let handle;
  try {
    handle = await fs.open(file, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > REGISTRY_LIMIT) return [];
    const buf = Buffer.alloc(REGISTRY_LIMIT + 1);
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
    if (bytesRead > REGISTRY_LIMIT) return [];
    const data = JSON.parse(buf.subarray(0, bytesRead).toString('utf8'));
    if (!data || data.version !== 1 || !Array.isArray(data.jobs)) return [];
    return data.jobs.map((j) => validateEntry(j, workspace)).filter(Boolean).slice(-MAX_JOBS);
  } catch {
    return [];
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}

let writeChain = Promise.resolve();

function writeRegistry(root, jobs) {
  const workspace = path.resolve(root);
  // Recover from an earlier failed write so one error cannot poison every
  // later registry update in this process.
  writeChain = writeChain.catch(() => {}).then(async () => {
    await ensureProcDir(workspace);
    const payload = JSON.stringify({
      version: 1,
      workspace,
      jobs: jobs.slice(-MAX_JOBS).map((j) => ({
        id: j.id,
        pid: j.pid,
        command: j.command,
        label: j.label,
        started: j.started,
        startTime: j.startTime,
        workspace,
      })),
    });
    if (Buffer.byteLength(payload) > REGISTRY_LIMIT) throw new Error('Background registry is full.');
    const dir = procDir(workspace);
    await writeFileAtomic(path.join(dir, REGISTRY_NAME), payload, { mode: 0o600 });
  });
  return writeChain;
}

function publicJob(entry, running) {
  return {
    id: entry.id,
    pid: entry.pid,
    running,
    command: entry.command,
    label: entry.label,
    log: entry.logRel,
    started: entry.started,
  };
}

/**
 * Launch a detached command. Returns { id, pid, log, command }; the log is
 * workspace-relative. Throws for an empty/oversized command or an unusable
 * proc directory.
 */
export async function startBackground(root, command, { label = '', env = process.env } = {}) {
  if (typeof command !== 'string' || !command.trim()) throw new Error('A background command is required.');
  const cmd = command.trim();
  if (cmd.length > MAX_COMMAND) throw new Error(`Background command is longer than ${MAX_COMMAND} characters.`);
  const workspace = path.resolve(root);
  await ensureProcDir(workspace);

  let jobs = await readRegistry(workspace);
  if (jobs.length >= MAX_JOBS) {
    // Drop entries whose process is gone before refusing a new job; never
    // silently forget a job that is still running (that would orphan it).
    const alive = [];
    for (const j of jobs) if (await entryRunning(j)) alive.push(j);
    jobs = alive;
    if (jobs.length >= MAX_JOBS) throw new Error(`Too many running background jobs (${MAX_JOBS}). Stop one first.`);
  }
  const id = `p-${randomUUID().replace(/-/g, '').slice(0, 8)}`;
  const log = logPathFor(workspace, id);
  const fd = await fs.open(log, 'a', 0o600);
  let child;
  let spawnError = null;
  try {
    child = spawn(backgroundShell(env), ['-c', cmd], {
      cwd: workspace,
      // Loopback direct: a background dev server / its health checks
      // must not inherit an HTTP_PROXY route to 127.0.0.1.
      env: { ...shellEnvForRuntime(env), TERMUX_CODE_BACKGROUND: '1' },
      detached: true,
      stdio: ['ignore', fd.fd, fd.fd],
    });
  } catch (err) {
    await fd.close().catch(() => {});
    await fs.rm(log, { force: true }).catch(() => {});
    throw err;
  }
  if (child) {
    // Attach before the pid check: a missing shell emits 'error' on the next
    // tick and an unhandled error event would kill the CLI.
    child.on('error', (err) => { spawnError = err; });
    await new Promise((resolve) => {
      child.once('spawn', resolve);
      child.once('error', resolve);
      setTimeout(resolve, 1000).unref?.();
    });
  }
  await fd.close().catch(() => {});
  if (spawnError) {
    await fs.rm(log, { force: true }).catch(() => {});
    throw new Error(`The shell could not start: ${spawnError.code || spawnError.message || 'spawn error'}`);
  }
  if (!child?.pid) {
    await fs.rm(log, { force: true }).catch(() => {});
    throw new Error('The shell did not start.');
  }
  child.unref();

  const entry = {
    id,
    pid: child.pid,
    command: oneLine(cmd, MAX_COMMAND),
    label: oneLine(label, MAX_LABEL),
    log,
    logRel: path.posix.join(PROC_DIR, `${id}.log`),
    started: new Date().toISOString(),
    startTime: await procStartTime(child.pid),
    workspace,
  };
  await writeRegistry(workspace, [...jobs, entry]);
  return { id, pid: child.pid, log: entry.logRel, command: entry.command };
}

/** Jobs started in this workspace, oldest first, each with a live check. */
export async function listBackground(root) {
  const workspace = path.resolve(root);
  const jobs = await readRegistry(workspace);
  const out = [];
  for (const entry of jobs) out.push(publicJob(entry, await entryRunning(entry)));
  return out;
}

/** Last maxChars of one job's log. Throws when the id is not in the registry. */
export async function backgroundLogs(root, id, { maxChars = MAX_LOG_CHARS } = {}) {
  const workspace = path.resolve(root);
  if (typeof id !== 'string' || !ID_RE.test(id)) throw new Error(`Unknown background job ${JSON.stringify(id)}.`);
  const jobs = await readRegistry(workspace);
  const entry = jobs.find((j) => j.id === id);
  if (!entry) throw new Error(`Unknown background job ${id}.`);
  const limit = Math.max(200, Math.min(Number(maxChars) || MAX_LOG_CHARS, MAX_LOG_CHARS));
  let handle;
  try {
    handle = await fs.open(entry.log, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
    const stat = await handle.stat();
    if (!stat.isFile()) return '';
    const start = Math.max(0, stat.size - limit * 2);
    const length = stat.size - start;
    const buf = Buffer.alloc(length);
    await handle.read(buf, 0, length, start);
    const text = buf.toString('utf8');
    return text.length > limit ? text.slice(-limit) : text;
  } catch (err) {
    if (err?.code === 'ENOENT') return '';
    throw err;
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}

/**
 * Stop a job this workspace started. SIGTERM, a short grace period, then
 * SIGKILL. Returns { id, stopped, wasRunning }; throws for an unknown id or a
 * PID whose start time no longer matches (recycled PID).
 */
export async function stopBackground(root, id) {
  const workspace = path.resolve(root);
  if (typeof id !== 'string' || !ID_RE.test(id)) throw new Error(`Unknown background job ${JSON.stringify(id)}.`);
  const jobs = await readRegistry(workspace);
  const entry = jobs.find((j) => j.id === id);
  if (!entry) throw new Error(`Unknown background job ${id}.`);
  if (entry.pid === process.pid) throw new Error('Refusing to signal the agent process.');

  const running = await entryRunning(entry);
  if (!running) return { id, stopped: false, wasRunning: false };

  try {
    signalJob(entry, 'SIGTERM');
  } catch (err) {
    if (err?.code === 'ESRCH') return { id, stopped: false, wasRunning: false };
    throw err;
  }
  const deadline = Date.now() + STOP_GRACE_MS;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 100));
    if (!(await entryRunning(entry))) return { id, stopped: true, wasRunning: true };
  }
  try {
    signalJob(entry, 'SIGKILL');
  } catch (err) {
    if (err?.code !== 'ESRCH') throw err;
  }
  const killDeadline = Date.now() + KILL_GRACE_MS;
  while (Date.now() < killDeadline && (await entryRunning(entry))) {
    await new Promise((r) => setTimeout(r, 50));
  }
  return { id, stopped: true, wasRunning: true };
}

/** Format one job as a single line for the tool result. */
/** Lines the /tasks command shows for recorded background jobs. */
export async function backgroundTaskLines(root) {
  const jobs = await listBackground(root);
  return jobs.map((job) => 'bg ' + describeJob(job));
}

export function describeJob(job) {
  const state = job.running ? 'running' : 'exited';
  const name = job.label ? `${job.label} ` : '';
  return `${job.id} ${state} pid ${job.pid} · ${name}${job.command} · log ${job.log}`;
}
