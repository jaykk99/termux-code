/**
 * Subagent v2 runner: batch execution in isolated worktrees, a small
 * concurrency cap, summaries only to the parent, and background tasks whose
 * results arrive later (listed by /tasks).
 */
import { promises as fs, mkdirSync, readdirSync, readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

export const MAX_SUBAGENT_CONCURRENCY = 3;
export const DEFAULT_SUBAGENT_CONCURRENCY = 2;
export const SUBAGENT_SUMMARY_LIMIT = 4000;
const TASK_DIR = path.join('.termux-code', 'tasks');
const mergeLocks = new Map();

function withMergeLock(root, fn) {
  const key = path.resolve(root || '.');
  const prev = mergeLocks.get(key) || Promise.resolve();
  const run = prev.catch(() => {}).then(fn);
  const chained = run.catch(() => {});
  mergeLocks.set(key, chained);
  return run.finally(() => { if (mergeLocks.get(key) === chained) mergeLocks.delete(key); });
}

async function snapshotDigests(root) {
  const files = await listTree(root);
  const out = {};
  for (const rel of files) {
    const d = await fileDigest(root, rel);
    if (d) out[rel] = d;
  }
  return out;
}

function runExec(command, args, { cwd = process.cwd(), timeoutMs = 60_000 } = {}) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let child;
    try {
      child = spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      resolve({ ok: false, code: null, stdout: '', stderr: err?.message || String(err) });
      return;
    }
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, timeoutMs);
    child.stdout?.on('data', (c) => { if (stdout.length < 200_000) stdout += c; });
    child.stderr?.on('data', (c) => { if (stderr.length < 200_000) stderr += c; });
    child.on('error', (err) => { clearTimeout(timer); resolve({ ok: false, code: null, stdout, stderr: stderr || err.message }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ ok: code === 0, code, stdout, stderr }); });
  });
}

function safeId(value) {
  return String(value || randomUUID()).replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 48) || randomUUID().slice(0, 8);
}

async function copyFallback(root, target) {
  await fs.cp(root, target, {
    recursive: true,
    filter: (src) => {
      const rel = path.relative(root, src);
      if (!rel) return true;
      const first = rel.split(path.sep)[0];
      return !['.git', 'node_modules', '.termux-code'].includes(first);
    },
  });
}

/**
 * Probe repo + HEAD in ONE git subprocess. A batch probes once and shares
 * the result with every job (audit-455): per-job rev-parse pairs made the
 * parallel batch pay ~6 git subprocesses per job, so wall-clock overlap
 * depended on git being free. Returns {repo, head} or null (non-git
 * workspace, or a repo with no commit yet: both get the temp-copy path).
 */
export async function probeRepo(root, { exec = runExec } = {}) {
  const workspace = path.resolve(root || '.');
  const probe = await exec('git', ['rev-parse', '--show-toplevel', '--verify', 'HEAD'], { cwd: workspace })
    .catch(() => null);
  if (!probe?.ok) return null;
  const [repo, head] = String(probe.stdout || '').trim().split('\n').map((s) => s.trim());
  return repo && head ? { repo, head } : null;
}

/**
 * Create an isolated worktree for a subagent. Real git repositories get a
 * detached `git worktree`; a non-git workspace gets an isolated temporary copy.
 * `repoInfo` is a cached probeRepo() result (pass null for a known non-git
 * workspace); omit it to probe here. Returns {ok, path, isolated, reason?, repo?}.
 */
export async function createIsolatedWorktree(root, id, { home = os.homedir(), exec = runExec, repoInfo } = {}) {
  const workspace = path.resolve(root || '.');
  const info = repoInfo === undefined ? await probeRepo(workspace, { exec }) : repoInfo;
  const base = path.join(os.tmpdir(), 'termux-code-subagents');
  await fs.mkdir(base, { recursive: true, mode: 0o700 });
  const target = path.join(base, `${safeId(id)}-${randomUUID().slice(0, 8)}`);
  if (info?.repo && info?.head) {
    // Detach at the probed HEAD sha, not the moving HEAD ref: every job in
    // a batch starts from the same base even if the parent commits mid-run.
    const added = await exec('git', ['worktree', 'add', '--detach', target, info.head], { cwd: info.repo });
    if (added.ok) return { ok: true, path: target, isolated: true, repo: info.repo, kind: 'git-worktree', baseHead: info.head };
  }
  try {
    const baseDigests = await snapshotDigests(workspace).catch(() => null);
    await copyFallback(workspace, target);
    return { ok: true, path: target, isolated: true, repo: null, kind: 'temp-copy', baseDigests };
  } catch (err) {
    await fs.rm(target, { recursive: true, force: true }).catch(() => {});
    return { ok: false, path: workspace, isolated: false, reason: err?.message || 'could not create worktree', repo: null };
  }
}

/**
 * Remove old orphan worktree folders left by a crashed or killed session.
 * Worktrees kept for unresolved conflicts stay for 24 hours, then are pruned.
 */
export async function cleanupOrphanWorktrees(root, {
  exec = runExec, baseDir = path.join(os.tmpdir(), 'termux-code-subagents'),
  maxAgeMs = 24 * 60 * 60 * 1000, now = Date.now(),
} = {}) {
  const removed = [];
  let entries = [];
  try { entries = await fs.readdir(baseDir, { withFileTypes: true }); } catch { entries = []; }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(baseDir, entry.name);
    let stat;
    try { stat = await fs.lstat(dir); } catch { continue; }
    if (!stat.isDirectory() || stat.isSymbolicLink()) continue;
    if (now - stat.mtimeMs < maxAgeMs) continue;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    removed.push(dir);
  }
  const info = await probeRepo(root, { exec }).catch(() => null);
  let pruned = false;
  if (info?.repo) {
    const res = await exec('git', ['worktree', 'prune'], { cwd: info.repo }).catch(() => null);
    pruned = Boolean(res?.ok);
  }
  return { removed, pruned };
}

export async function cleanupIsolatedWorktree(info, { exec = runExec, prune = true } = {}) {
  if (!info?.ok || !info.isolated || !info.path) return { ok: true };
  if (info.kind === 'git-worktree' && info.repo) {
    const removed = await exec('git', ['worktree', 'remove', '--force', info.path], { cwd: info.repo });
    // Batches pass prune:false and prune once after all jobs (audit-455);
    // a standalone cleanup still prunes its own stale registration.
    if (prune) await exec('git', ['worktree', 'prune'], { cwd: info.repo }).catch(() => {});
    if (removed.ok) return { ok: true };
  }
  await fs.rm(info.path, { recursive: true, force: true }).catch(() => {});
  return { ok: true };
}

function cleanJob(job, index) {
  if (typeof job === 'string') return { index, prompt: job, context: '', agent: null, background: false };
  const j = job && typeof job === 'object' ? job : {};
  return {
    index,
    prompt: String(j.prompt ?? j.task ?? '').trim(),
    context: String(j.context ?? '').trim(),
    agent: j.agent ? String(j.agent) : null,
    background: j.background === true,
    // Audit 478: opaque per-turn Venice guest scope captured at
    // spawn. Preserved by reference so a background job that runs
    // into the NEXT user turn spends its own turn's one guest
    // call, never the next turn's.
    guestAttempted: (j.guestAttempted && typeof j.guestAttempted === 'object') ? j.guestAttempted : null,
    signal: j.signal || null,
  };
}

async function listTree(dir, limit = 400) {
  const out = [];
  const walk = async (rel) => {
    if (out.length >= limit) return;
    let entries;
    try { entries = await fs.readdir(path.join(dir, rel), { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (out.length >= limit) return;
      if (entry.isSymbolicLink()) continue;
      const next = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (['.git', 'node_modules', '.termux-code'].includes(entry.name)) continue;
        await walk(next);
      } else if (entry.isFile()) {
        out.push(next);
      }
    }
  };
  await walk('');
  return out.sort();
}

async function fileDigest(dir, rel) {
  try {
    const file = path.join(dir, rel);
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.size > 512 * 1024) return null;
    return createHash('sha256').update(await fs.readFile(file)).digest('hex');
  } catch {
    return null;
  }
}

/** What an isolated subagent changed, so the parent is not told 'done' silently. */
export async function detectWorktreeChanges(wt, root, exec = runExec) {
  if (!wt?.ok || !wt.isolated || !wt.path) return [];
  if (wt.kind === 'git-worktree') {
    const status = await exec('git', ['status', '--porcelain', '-z', '--untracked-files=all'], { cwd: wt.path, timeoutMs: 10_000 }).catch(() => null);
    if (status?.ok) {
      const parts = String(status.stdout || '').split('\0').filter(Boolean);
      const out = [];
      for (let i = 0; i < parts.length; i += 1) {
        const entry = parts[i];
        const code = entry.slice(0, 2);
        const rel = entry.slice(3);
        if (code.includes('R') || code.includes('C')) i += 1;
        if (rel && !out.includes(rel)) out.push(rel);
        if (out.length >= 50) break;
      }
      return out;
    }
  }
  try {
    const base = path.resolve(root || '.');
    const other = path.resolve(wt.path);
    const [a, b] = await Promise.all([listTree(base), listTree(other)]);
    const names = [...new Set([...a, ...b])].sort();
    const changed = [];
    for (const rel of names) {
      const [ha, hb] = await Promise.all([fileDigest(base, rel), fileDigest(other, rel)]);
      if (ha !== hb) changed.push(rel);
      if (changed.length >= 50) break;
    }
    return changed;
  } catch {
    return [];
  }
}

function bufferDigest(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

async function readMaybe(file) {
  try {
    const st = await fs.lstat(file);
    if (st.isSymbolicLink() || !st.isFile()) return { missing: true };
    return { buffer: await fs.readFile(file), missing: false };
  } catch (err) {
    if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return { missing: true };
    return { error: err?.message || String(err), missing: false };
  }
}

function sameRead(a, b) {
  if (a.missing && b.missing) return true;
  if (a.missing || b.missing) return false;
  return Boolean(a.buffer && b.buffer && a.buffer.equals(b.buffer));
}

function insideRoot(root, rel) {
  const clean = String(rel || '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (!clean || clean.startsWith('/') || clean.split('/').includes('..')) return null;
  const abs = path.resolve(root, clean);
  return abs === root || abs.startsWith(root + path.sep) ? abs : null;
}

async function gitBaseFile(wt, rel, exec) {
  const res = await exec('git', ['show', `${wt.baseHead}:${rel}`], { cwd: wt.repo, timeoutMs: 10_000 }).catch(() => null);
  if (!res) return { error: 'git show failed' };
  if (!res.ok) return { missing: true };
  return { buffer: Buffer.from(String(res.stdout || ''), 'utf8'), missing: false };
}

/**
 * Merge an isolated worktree's changes back into the parent workspace.
 * Safe changes are copied (or deleted); a path the parent also changed since
 * the base is reported as a conflict and left untouched. The caller keeps
 * the worktree when conflicts exist so no version is lost.
 */
export async function mergeIsolatedWorktreeChanges(wt, root, { exec = runExec } = {}) {
  const parentRoot = path.resolve(root || '.');
  if (!wt?.ok || !wt.isolated || !wt.path) {
    return { merged: [], deleted: [], conflicts: [], kept: false, worktreeChanges: [] };
  }
  return withMergeLock(parentRoot, async () => {
    const worktreeChanges = await detectWorktreeChanges(wt, parentRoot, exec);
    const merged = [];
    const deleted = [];
    const conflicts = [];
    for (const rel of worktreeChanges) {
      const wtAbs = insideRoot(wt.path, rel);
      const parentAbs = insideRoot(parentRoot, rel);
      if (!wtAbs || !parentAbs) { conflicts.push(rel); continue; }
      const wtRead = await readMaybe(wtAbs);
      const parentRead = await readMaybe(parentAbs);
      if (wtRead.error || parentRead.error) { conflicts.push(rel); continue; }
      let parentUnchanged = false;
      if (wt.kind === 'git-worktree' && wt.baseHead && wt.repo) {
        const baseRead = await gitBaseFile(wt, rel, exec);
        if (baseRead.error) { conflicts.push(rel); continue; }
        parentUnchanged = sameRead(parentRead, baseRead);
      } else {
        const baseDigest = wt.baseDigests ? (wt.baseDigests[rel] ?? null) : null;
        const parentDigest = parentRead.missing ? null : bufferDigest(parentRead.buffer);
        parentUnchanged = parentDigest === baseDigest;
      }
      if (wtRead.missing) {
        if (parentRead.missing) continue;
        if (parentUnchanged) {
          await fs.rm(parentAbs, { force: true });
          deleted.push(rel);
        } else {
          conflicts.push(rel);
        }
        continue;
      }
      if (!parentRead.missing && sameRead(parentRead, wtRead)) continue;
      if (parentUnchanged) {
        await fs.mkdir(path.dirname(parentAbs), { recursive: true });
        await fs.writeFile(parentAbs, wtRead.buffer);
        merged.push(rel);
      } else {
        conflicts.push(rel);
      }
    }
    return { merged, deleted, conflicts, kept: conflicts.length > 0, worktreeChanges };
  });
}

/** Run several subagent jobs at the same time, at most `concurrency` (capped at 3). */
export async function runSubagentBatch({
  jobs = [], runOne, concurrency = DEFAULT_SUBAGENT_CONCURRENCY, root = process.cwd(),
  worktrees = true, onEvent = null, summaryLimit = SUBAGENT_SUMMARY_LIMIT, exec = runExec,
} = {}) {
  if (typeof runOne !== 'function') throw new Error('runSubagentBatch needs a runOne function.');
  const list = (Array.isArray(jobs) ? jobs : [jobs]).map(cleanJob);
  const limit = Math.max(1, Math.min(Number(concurrency) || DEFAULT_SUBAGENT_CONCURRENCY, MAX_SUBAGENT_CONCURRENCY));
  const results = new Array(list.length);
  // One repo/HEAD probe for the whole batch, shared by every job; the
  // per-job git cost left is worktree add + status + remove (audit-455).
  const repoInfo = worktrees && list.length ? await probeRepo(root, { exec }) : null;
  let usedGitWorktree = false;
  let cursor = 0;
  const worker = async () => {
    for (;;) {
      const i = cursor;
      cursor += 1;
      if (i >= list.length) return;
      const job = list[i];
      const id = `sub-${i + 1}-${randomUUID().slice(0, 8)}`;
      let wt = { ok: true, path: path.resolve(root), isolated: false, kind: 'root' };
      if (worktrees) wt = await createIsolatedWorktree(root, id, { exec, repoInfo });
      if (wt.kind === 'git-worktree') usedGitWorktree = true;
      let keepWorktree = false;
      const applyWorktree = async () => {
        const merge = await mergeIsolatedWorktreeChanges(wt, root, { exec });
        const conflicts = merge.conflicts || [];
        const changed = [...(merge.merged || []), ...(merge.deleted || [])];
        keepWorktree = conflicts.length > 0;
        const warning = conflicts.length
          ? `Isolated worktree changes hit conflicts and were not merged: ${conflicts.slice(0, 8).join(', ')}${conflicts.length > 8 ? ` (+${conflicts.length - 8} more)` : ''}. The parent kept its own version; the worktree was kept at ${wt.path} with the subagent's copy.`
          : null;
        return { merged: merge.merged || [], deleted: merge.deleted || [], conflicts, changed, warning, kept: keepWorktree };
      };
      try {
        await onEvent?.({ type: 'start', id, job, worktree: wt });
        if (!job.prompt) throw new Error('subagent prompt is empty');
        const raw = await runOne({ ...job, id }, { worktree: wt, index: i, isolated: wt.ok ? wt.path : root, signal: job.signal || null });
        let summary = typeof raw === 'string' ? raw : String(raw?.summary ?? raw?.text ?? '');
        summary = summary.trim().slice(0, summaryLimit) || 'The sub-agent returned nothing.';
        const worktreeMerge = await applyWorktree();
        const worktreeChanges = worktreeMerge.changed;
        const worktreeWarning = worktreeMerge.warning;
        results[i] = {
          index: i, agent: job.agent, summary, ok: true, worktree: wt.ok ? wt.path : null, kind: wt.kind || 'root',
          worktreeChanges, worktreeMerged: worktreeMerge.merged, worktreeDeleted: worktreeMerge.deleted,
          worktreeConflicts: worktreeMerge.conflicts, worktreeWarning, worktreeKept: worktreeMerge.kept,
        };
        await onEvent?.({ type: 'stop', id, job, summary, ok: true, worktree: wt });
      } catch (err) {
        const summary = `Sub-agent failed: ${String(err?.message || err).slice(0, 500)}`;
        let worktreeMerge = { changed: [], merged: [], deleted: [], conflicts: [], warning: null, kept: false };
        try { worktreeMerge = await applyWorktree(); } catch { /* keep the original error */ }
        results[i] = {
          index: i, agent: job.agent, summary, ok: false, error: String(err?.message || err).slice(0, 1000),
          worktree: wt.ok ? wt.path : null, kind: wt.kind || 'root',
          worktreeChanges: worktreeMerge.changed, worktreeMerged: worktreeMerge.merged, worktreeConflicts: worktreeMerge.conflicts,
          worktreeWarning: worktreeMerge.warning, worktreeKept: worktreeMerge.kept,
        };
        await onEvent?.({ type: 'stop', id, job, summary, ok: false, error: results[i].error, worktree: wt });
      } finally {
        if (wt.ok && wt.isolated && !keepWorktree) await cleanupIsolatedWorktree(wt, { exec, prune: false }).catch(() => {});
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, Math.max(1, list.length)) }, () => worker()));
  // Prune stale worktree registrations once per batch, not once per job.
  if (usedGitWorktree && repoInfo?.repo) {
    await exec('git', ['worktree', 'prune'], { cwd: repoInfo.repo }).catch(() => {});
  }
  return { results: results.filter(Boolean), summaries: results.filter(Boolean).map((r) => r.summary), concurrency: limit };
}

/** Format batch summaries for the parent. The parent never sees transcripts. */
export function formatBatchSummaries(result) {
  const rows = result?.results || [];
  if (!rows.length) return 'No subagent tasks were run.';
  const lines = [`Subagent batch: ${rows.length} summaries`];
  for (const r of rows) {
    lines.push('', `### ${r.agent || `task ${r.index + 1}`}${r.ok ? '' : ' (failed)'}`, r.summary);
    if (r.worktreeWarning) lines.push('', `_Warning: ${r.worktreeWarning}_`);
  }
  return lines.join('\n');
}

function taskFolder(root) {
  return path.join(path.resolve(root || '.'), TASK_DIR);
}

function taskSnapshot(task) {
  const { promise, _controller, ...rest } = task || {};
  return { ...rest };
}

function taskFile(root, id) {
  return path.join(taskFolder(root), `${safeId(id)}.json`);
}

function persistTask(root, task) {
  try {
    const dir = taskFolder(root);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = taskFile(root, task.id);
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(taskSnapshot(task), null, 2) + '\n', { mode: 0o600 });
    renameSync(tmp, file);
  } catch { /* task persistence is best effort; never break the job */ }
}

function removeTaskFile(root, id) {
  try { unlinkSync(taskFile(root, id)); } catch { /* already gone */ }
}

function loadPersistedTasks(root) {
  const dir = taskFolder(root);
  let names = [];
  try { names = readdirSync(dir).filter((n) => n.endsWith('.json')); } catch { return []; }
  const out = [];
  for (const name of names) {
    try {
      const task = JSON.parse(readFileSync(path.join(dir, name), 'utf8'));
      if (!task || typeof task !== 'object' || !task.id) continue;
      if (task.status === 'running') {
        task.status = 'interrupted';
        task.error = task.error || 'interrupted when the previous process ended';
        task.finishedAt = task.finishedAt || new Date().toISOString();
        task.delivered = false;
      }
      out.push(task);
    } catch { /* ignore a corrupt task file */ }
  }
  out.sort((a, b) => String(a.startedAt || '').localeCompare(String(b.startedAt || '')));
  return out;
}

/**
 * Durable background task registry. Every state change is saved under
 * `<root>/.termux-code/tasks/<id>.json`. A task that was running when a
 * process died is loaded as `interrupted` and can be resumed; start() returns
 * at once; results arrive later through onDone and drainCompleted(); /tasks
 * reads list().
 */
export function createTaskManager({ runOne, root = process.cwd(), concurrency = DEFAULT_SUBAGENT_CONCURRENCY, worktrees = true, onEvent = null, onDone = null } = {}) {
  const tasks = new Map();
  const waiters = new Map();
  const maxKeep = 50;
  const prune = () => {
    const finished = [...tasks.values()].filter((t) => t.status !== 'running');
    if (tasks.size <= maxKeep) return;
    for (const t of finished) {
      if (tasks.size <= maxKeep) break;
      tasks.delete(t.id);
      removeTaskFile(root, t.id);
    }
  };
  for (const loaded of loadPersistedTasks(root)) {
    tasks.set(loaded.id, loaded);
    if (loaded.status === 'interrupted') persistTask(root, loaded);
  }
  const launch = (task, job) => {
    const controller = new AbortController();
    task._controller = controller;
    persistTask(root, task);
    const work = runSubagentBatch({
      jobs: [{ ...job, signal: controller.signal }], runOne, root, concurrency: 1, worktrees, onEvent,
    })
      .then((batch) => {
        if (task.status === 'cancelled') return;
        const r = batch.results[0];
        task.status = r?.ok ? 'done' : 'failed';
        task.summary = r?.summary || '';
        task.error = r?.error || null;
        task.worktreeChanges = r?.worktreeChanges || [];
        task.worktreeMerged = r?.worktreeMerged || [];
        task.worktreeConflicts = r?.worktreeConflicts || [];
        task.worktreeWarning = r?.worktreeWarning || null;
        task.worktree = r?.worktree || null;
        task.worktreeKept = r?.worktreeKept === true;
        if (r?.worktreeWarning) task.summary = `${task.summary}\n\nWarning: ${r.worktreeWarning}`;
      })
      .catch((err) => {
        if (task.status === 'cancelled') return;
        task.status = 'failed';
        task.error = String(err?.message || err);
        task.summary = `Sub-agent failed: ${task.error}`;
      })
      .finally(async () => {
        task._controller = null;
        if (!task.finishedAt) task.finishedAt = new Date().toISOString();
        persistTask(root, task);
        const snapshot = taskSnapshot(task);
        try { await onDone?.(snapshot); } catch { /* a notify must never break the task */ }
        const w = waiters.get(task.id);
        if (w) { waiters.delete(task.id); w(snapshot); }
        prune();
      });
    task.promise = work;
    return work;
  };
  const manager = {
    start(job = {}) {
      const id = `t-${randomUUID().replace(/-/g, '').slice(0, 10)}`;
      const task = {
        id, status: 'running', agent: job.agent || null,
        prompt: String(job.prompt || '').slice(0, 160),
        promptText: String(job.prompt || '').slice(0, 16_000),
        context: String(job.context || '').slice(0, 4_000),
        summary: null, error: null,
        startedAt: new Date().toISOString(), finishedAt: null, delivered: false,
      };
      tasks.set(id, task);
      persistTask(root, task);
      launch(task, job);
      prune();
      return { id, status: task.status, label: task.agent || 'subagent' };
    },
    get(id) { const t = tasks.get(id); return t ? taskSnapshot(t) : null; },
    status(id) { const t = tasks.get(id); return t ? taskSnapshot(t) : null; },
    list() { return [...tasks.values()].map(taskSnapshot); },
    async wait(id) {
      const task = tasks.get(id);
      if (!task) return null;
      if (task.status !== 'running') return taskSnapshot(task);
      return new Promise((resolve) => waiters.set(id, (done) => resolve(taskSnapshot(done))));
    },
    cancel(id) {
      const task = tasks.get(id);
      if (!task) return null;
      if (task.status !== 'running') return taskSnapshot(task);
      task.status = 'cancelled';
      task.error = 'cancelled by user';
      task.summary = task.summary || 'Cancelled by user.';
      task.finishedAt = new Date().toISOString();
      try { task._controller?.abort(); } catch { /* already ended */ }
      persistTask(root, task);
      const w = waiters.get(id);
      if (w) { waiters.delete(id); w(taskSnapshot(task)); }
      return taskSnapshot(task);
    },
    resume(id) {
      const task = tasks.get(id);
      if (!task) return null;
      if (task.status === 'running') return { id, status: 'running', label: task.agent || 'subagent' };
      const job = {
        prompt: task.promptText || task.prompt || '',
        context: task.context || '',
        agent: task.agent || null,
      };
      task.status = 'running';
      task.error = null;
      task.summary = null;
      task.finishedAt = null;
      task.delivered = false;
      task.startedAt = new Date().toISOString();
      task.worktreeWarning = null;
      task.worktreeConflicts = [];
      persistTask(root, task);
      launch(task, job);
      return { id, status: 'running', label: task.agent || 'subagent' };
    },
    resumeInterrupted() {
      return [...tasks.values()].filter((t) => t.status === 'interrupted').map((t) => manager.resume(t.id)).filter(Boolean);
    },
    drainCompleted() {
      const out = [];
      for (const t of tasks.values()) {
        if (t.status !== 'running' && !t.delivered) {
          t.delivered = true;
          persistTask(root, t);
          out.push(taskSnapshot(t));
        }
      }
      return out;
    },
    pendingCount() {
      let n = 0;
      for (const t of tasks.values()) if (t.status === 'running') n += 1;
      return n;
    },
  };
  return manager;
}

export function formatTaskList(tasks = []) {
  if (!tasks.length) return 'No subagent tasks yet.';
  return tasks.map((t) => {
    const name = t.agent ? `${t.agent}` : 'subagent';
    const state = ['done', 'failed', 'cancelled', 'interrupted'].includes(t.status) ? t.status : 'running';
    const tail = t.summary ? ` — ${t.summary.replace(/\s+/g, ' ').slice(0, 100)}` : '';
    return `${t.id} ${state} ${name}${tail}`;
  }).join('\n');
}

export { runExec };
