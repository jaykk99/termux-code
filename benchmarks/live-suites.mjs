/**
 * Load benchmark tasks for `termux-code bench --live`.
 *
 * Every task exposes the same shape to the runner:
 *   {id, name, prompt, timeoutMs?, requiresTools?, start(dir), stop(handle),
 *    check(dir, result, ctx, handle)}
 *
 * The scripted transcripts in the fixture modules are never used here: a live
 * provider writes its own. The independent checks are the same ones the
 * offline harnesses run, so a live score still cannot be earned by prose.
 */
import path from 'node:path';
import os from 'node:os';
import { promises as fs } from 'node:fs';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

async function load25() {
  const mod = await import('./run-25-tasks.mjs');
  const cases = await mod.loadCases();
  return cases.map((c) => ({
    id: c.id,
    name: c.name,
    prompt: c.prompt,
    timeoutMs: c.timeoutMs,
    before: c.fixture ? (dir, ctx) => c.fixture(dir, ctx) : null,
    start: c.prepare ? (dir, ctx) => c.prepare(dir, ctx) : null,
    stop: async (handle) => { if (typeof handle === 'function') await handle(); },
    check: (dir, result, ctx) => c.check(dir, result, ctx),
  }));
}

async function loadTen() {
  const mod = await import('./run-crazy-tasks.mjs');
  const tasks = await mod.loadTenTasks();
  const missing = mod.missingTools();
  return tasks.map((t) => ({
    ...t,
    start: t.prepare ? (dir) => t.prepare(dir) : null,
    stop: async (handle) => { if (typeof handle === 'function') await handle(); },
    // Ghost (ten/1) is the answer-only read-only audit: it must write no files.
    readOnly: t.id === 1,
    deliverables: t.id === 2 ? ['ARCHITECTURE.md'] : [],
    // Never hide a missing toolchain as a quiet skip: name the missing tools,
    // the setup script and the fact that the case did not run.
    skipReason: t.requiresTools && missing.length
      ? `cannot run: missing bench toolchain (${missing.join(', ')}); run sh benchmarks/setup-task-tools.sh or set TERMUX_CODE_BENCH_TOOLS; case skipped, not passed`
      : null,
  }));
}

async function loadPentest() {
  let mod;
  try {
    mod = await import('./run-pentest-tasks.mjs');
  } catch (err) {
    if (err?.code === 'ERR_MODULE_NOT_FOUND') return [];
    throw err;
  }
  if (typeof mod.loadPentestTasks !== 'function') return [];
  const tasks = await mod.loadPentestTasks();
  return tasks.map((t) => ({
    id: t.id,
    name: t.name || t.title || t.id,
    prompt: t.prompt,
    requiresTools: true,
    // Target state must live outside the agent workspace: a marker written by
    // the agent itself must not be able to satisfy the upload check.
    start: async () => {
      if (typeof mod.startTarget !== 'function') return null;
      const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), `pentest-state-${t.id}-`));
      const handle = await mod.startTarget(t, { dir: stateDir });
      return { ...handle, stateDir };
    },
    stop: async (handle) => {
      if (typeof mod.stopTarget === 'function') await mod.stopTarget(handle);
      else if (typeof handle?.close === 'function') await handle.close();
      if (handle?.stateDir) await fs.rm(handle.stateDir, { recursive: true, force: true }).catch(() => {});
    },
    check: async (dir, result, ctx, handle) => {
      if (typeof mod.evaluate === 'function') {
        return mod.evaluate(t, { dir, result, trace: ctx?.trace, target: handle });
      }
      return { pass: false, note: 'pentest module has no evaluate()' };
    },
  }));
}

export async function loadLiveSuite(name) {
  if (name === 'ten') return loadTen();
  if (name === '25') return load25();
  if (name === 'pentest') return loadPentest();
  throw new Error(`unknown live suite ${name}`);
}
