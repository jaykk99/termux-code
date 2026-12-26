/**
 * Subagent v2 runner: batch execution in isolated worktrees, a small
 * concurrency cap, summaries only to the parent, and background tasks whose
 * results arrive later (listed by /tasks).
 */
import { promises as fs } from 'node:fs';
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

export const MAX_SUBAGENT_CONCURRENCY = 3;
export const DEFAULT_SUBAGENT_CONCURRENCY = 2;
export const SUBAGENT_SUMMARY_LIMIT = 4000;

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
    if (added.ok) return { ok: true, path: target, isolated: true, repo: info.repo, kind: 'git-worktree' };
  }
  try {
    await copyFallback(workspace, target);
    return { ok: true, path: target, isolated: true, repo: null, kind: 'temp-copy' };
  } catch (err) {
    await fs.rm(target, { recursive: true, force: true }).catch(() => {});
    return { ok: false, path: workspace, isolated: false, reason: err?.message || 'could not create worktree', repo: null };
  }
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
async function detectWorktreeChanges(wt, root, exec) {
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
      try {
        await onEvent?.({ type: 'start', id, job, worktree: wt });
        if (!job.prompt) throw new Error('subagent prompt is empty');
        const raw = await runOne({ ...job, id }, { worktree: wt, index: i, isolated: wt.ok ? wt.path : root });
        let summary = typeof raw === 'string' ? raw : String(raw?.summary ?? raw?.text ?? '');
        summary = summary.trim().slice(0, summaryLimit) || 'The sub-agent returned nothing.';
        const worktreeChanges = await detectWorktreeChanges(wt, root, exec);
        const worktreeWarning = worktreeChanges.length
          ? `Isolated worktree changes were not merged into the parent workspace: ${worktreeChanges.slice(0, 8).join(', ')}${worktreeChanges.length > 8 ? ` (+${worktreeChanges.length - 8} more)` : ''}. Copy them from the subagent or ask for the work to be re-run without an isolated worktree.`
          : null;
        results[i] = { index: i, agent: job.agent, summary, ok: true, worktree: wt.ok ? wt.path : null, kind: wt.kind || 'root', worktreeChanges, worktreeWarning };
        await onEvent?.({ type: 'stop', id, job, summary, ok: true, worktree: wt });
      } catch (err) {
        const summary = `Sub-agent failed: ${String(err?.message || err).slice(0, 500)}`;
        results[i] = { index: i, agent: job.agent, summary, ok: false, error: String(err?.message || err).slice(0, 1000), worktree: wt.ok ? wt.path : null, kind: wt.kind || 'root' };
        await onEvent?.({ type: 'stop', id, job, summary, ok: false, error: results[i].error, worktree: wt });
      } finally {
        if (wt.ok && wt.isolated) await cleanupIsolatedWorktree(wt, { exec, prune: false }).catch(() => {});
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

/**
 * In-memory background task registry. start() returns at once; results are
 * delivered later through onDone and drainCompleted(); /tasks reads list().
 */
export function createTaskManager({ runOne, root = process.cwd(), concurrency = DEFAULT_SUBAGENT_CONCURRENCY, worktrees = true, onEvent = null, onDone = null } = {}) {
  const tasks = new Map();
  const waiters = new Map();
  const maxKeep = 50;
  const prune = () => {
    if (tasks.size <= maxKeep) return;
    for (const [id, t] of tasks) {
      if (t.status !== 'running' && tasks.size > maxKeep) tasks.delete(id);
    }
  };
  const manager = {
    start(job = {}) {
      const id = `t-${randomUUID().replace(/-/g, '').slice(0, 10)}`;
      const task = {
        id, status: 'running', agent: job.agent || null,
        prompt: String(job.prompt || '').slice(0, 160), summary: null, error: null,
        startedAt: new Date().toISOString(), finishedAt: null, delivered: false,
      };
      tasks.set(id, task);
      const work = runSubagentBatch({ jobs: [job], runOne, root, concurrency: 1, worktrees, onEvent })
        .then((batch) => {
          const r = batch.results[0];
          task.status = r?.ok ? 'done' : 'failed';
          task.summary = r?.summary || '';
          task.error = r?.error || null;
          task.worktreeChanges = r?.worktreeChanges || [];
          task.worktreeWarning = r?.worktreeWarning || null;
          if (r?.worktreeWarning) task.summary = `${task.summary}\n\nWarning: ${r.worktreeWarning}`;
        })
        .catch((err) => {
          task.status = 'failed';
          task.error = String(err?.message || err);
          task.summary = `Sub-agent failed: ${task.error}`;
        })
        .finally(async () => {
          task.finishedAt = new Date().toISOString();
          try { await onDone?.(task); } catch { /* a notify must never break the task */ }
          const w = waiters.get(id);
          if (w) { waiters.delete(id); w(task); }
          prune();
        });
      task.promise = work;
      return { id, status: task.status, label: task.agent || 'subagent' };
    },
    get(id) { return tasks.get(id) || null; },
    list() { return [...tasks.values()].map(({ promise, ...t }) => ({ ...t })); },
    async wait(id) {
      const task = tasks.get(id);
      if (!task) return null;
      if (task.status !== 'running') return { ...task };
      return new Promise((resolve) => waiters.set(id, (done) => resolve({ ...done })));
    },
    drainCompleted() {
      const out = [];
      for (const t of tasks.values()) {
        if (t.status !== 'running' && !t.delivered) {
          t.delivered = true;
          out.push({ ...t });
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
    const state = t.status === 'done' ? 'done' : t.status === 'failed' ? 'failed' : 'running';
    const tail = t.summary ? ` — ${t.summary.replace(/\s+/g, ' ').slice(0, 100)}` : '';
    return `${t.id} ${state} ${name}${tail}`;
  }).join('\n');
}

export { runExec };
