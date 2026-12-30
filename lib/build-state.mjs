/**
 * Durable build plan + landed-module state.
 *
 * The task checkpoint remembers progress, but a build also needs its ordered
 * file plan and the modules that actually landed on disk, persisted while the
 * run is still going. If the process is killed after some modules land, the
 * next run reads this file, names the next unfinished module, and resumes from
 * there instead of restarting or re-authoring the build.
 */
import { constants, promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { redactAllSecrets as redactSecrets } from './secret-guard.mjs';

export const BUILD_STATE_PATH = '.termux-code/build-state.json';
export const BUILD_STATE_VERSION = 1;
export const BUILD_STATE_LIMIT = 65536;
const MAX_PLAN = 200;
const MAX_LANDED = 200;
const PHASES = new Set(['planned', 'generated', 'verified', 'incomplete']);

function cleanPath(value) {
  return String(value ?? '').replace(/\\/g, '/').replace(/^\.\//, '').trim().slice(0, 200);
}

function planList(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map(cleanPath).filter(Boolean))].slice(0, MAX_PLAN);
}

function landedList(value) {
  const raw = Array.isArray(value) ? value : Object.values(value || {});
  const byPath = new Map();
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const p = cleanPath(entry.path);
    if (!p) continue;
    byPath.set(p, { path: p, lines: Math.max(0, Math.floor(Number(entry.lines) || 0)) });
  }
  return [...byPath.values()].slice(0, MAX_LANDED);
}

/** Build a normalized state record; `next` is the first planned module not landed. */
export function makeBuildState({
  prompt = '', targetLines = null, minModules = 0, plan = [], landed = [],
  phase = 'planned', specAuthored = false, updated = null,
} = {}) {
  const cleanPlan = planList(plan);
  const planSet = new Set(cleanPlan);
  // Only planned modules count as landed modules; side files written during
  // the build must not inflate the landed count or the line total.
  const cleanLanded = landedList(landed).filter((m) => !planSet.size || planSet.has(m.path));
  const landedPaths = new Set(cleanLanded.map((m) => m.path));
  const next = cleanPlan.find((p) => !landedPaths.has(p)) || null;
  const target = Number(targetLines);
  const mods = Number(minModules);
  return {
    version: BUILD_STATE_VERSION,
    updated: updated || new Date().toISOString(),
    prompt: redactSecrets(String(prompt ?? '')).slice(0, 2000),
    targetLines: Number.isFinite(target) && target > 0 ? Math.round(target) : null,
    minModules: Number.isFinite(mods) && mods > 0 ? Math.floor(mods) : 0,
    plan: cleanPlan,
    landed: cleanLanded,
    next,
    phase: PHASES.has(phase) ? phase : 'planned',
    specAuthored: specAuthored === true,
  };
}

export function mergeBuildState(state = {}, updates = {}) {
  return makeBuildState({
    prompt: updates.prompt ?? state.prompt ?? '',
    targetLines: updates.targetLines ?? state.targetLines ?? null,
    minModules: updates.minModules ?? state.minModules ?? 0,
    plan: updates.plan ?? state.plan ?? [],
    landed: updates.landed ?? state.landed ?? [],
    phase: updates.phase ?? state.phase ?? 'planned',
    specAuthored: updates.specAuthored ?? state.specAuthored ?? false,
  });
}

function validState(value, workspace = null) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  if (value.version !== BUILD_STATE_VERSION) return null;
  if (workspace !== null && value.workspace && value.workspace !== workspace) return null;
  const base = makeBuildState({
    prompt: typeof value.prompt === 'string' ? value.prompt : '',
    targetLines: value.targetLines,
    minModules: value.minModules,
    plan: value.plan,
    landed: value.landed,
    phase: value.phase,
    specAuthored: value.specAuthored === true,
    updated: typeof value.updated === 'string' ? value.updated.slice(0, 40) : null,
  });
  if (workspace !== null) base.workspace = workspace;
  return base;
}

export function buildStatePath(root) {
  return path.join(path.resolve(root), BUILD_STATE_PATH);
}

/** Atomic, owned-file write; returns the path written or null. */
export async function writeBuildState(root, state, { workspace = path.resolve(root) } = {}) {
  const dir = path.join(workspace, '.termux-code');
  const file = buildStatePath(workspace);
  const record = validState({ ...state, version: BUILD_STATE_VERSION }, workspace)
    || makeBuildState(state);
  record.workspace = workspace;
  const payload = JSON.stringify(record, null, 2) + '\n';
  if (Buffer.byteLength(payload) > BUILD_STATE_LIMIT) return null;
  const tmp = path.join(dir, `.${path.basename(file)}.${randomUUID()}.tmp`);
  try {
    await fs.mkdir(dir, { recursive: true });
    const stat = await fs.lstat(dir);
    if (!stat.isDirectory()) return null;
    const handle = await fs.open(tmp, 'wx', 0o600);
    try {
      await handle.writeFile(payload, 'utf8');
      await handle.sync().catch(() => {});
    } finally {
      await handle.close();
    }
    const existing = await fs.readFile(file, 'utf8').catch(() => null);
    if (existing !== null) await fs.writeFile(`${file}.bak`, existing, { mode: 0o600 }).catch(() => {});
    await fs.rename(tmp, file);
    return file;
  } catch {
    await fs.unlink(tmp).catch(() => {});
    return null;
  }
}

/** Drop landed modules that no longer exist after a rewind; next run re-lands them honestly. */
export async function reconcileBuildStateAfterRewind(root) {
  const state = await readBuildState(root);
  if (!state) return null;
  const landed = [];
  for (const mod of state.landed || []) {
    try {
      await fs.access(path.join(path.resolve(root), mod.path));
      landed.push(mod);
    } catch { /* file was undone by rewind: not landed now */ }
  }
  const changed = landed.length !== (state.landed || []).length;
  const next = makeBuildState({
    prompt: state.prompt, targetLines: state.targetLines, minModules: state.minModules, plan: state.plan,
    landed, phase: changed ? 'planned' : state.phase, specAuthored: state.specAuthored,
  });
  await writeBuildState(root, next);
  return next;
}

/** Read the durable state; a missing/corrupt/foreign record reads as null. */
export async function readBuildState(root) {
  const workspace = path.resolve(root);
  const file = buildStatePath(workspace);
  let handle;
  try {
    handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > BUILD_STATE_LIMIT) return null;
    const bytes = Buffer.alloc(BUILD_STATE_LIMIT + 1);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead > BUILD_STATE_LIMIT) return null;
    return validState(JSON.parse(bytes.subarray(0, bytesRead).toString('utf8')), workspace);
  } catch {
    return null;
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}

export function buildStateProgressLine(state) {
  if (!state) return '';
  const plan = (state.plan || []).length;
  const inPlan = state.plan?.length
    ? (state.landed || []).filter((m) => state.plan.includes(m.path))
    : (state.landed || []);
  const landed = inPlan.length;
  const lines = inPlan.reduce((sum, m) => sum + (Number(m.lines) || 0), 0);
  const next = state.next || (state.phase === 'verified' ? 'verified' : plan ? 'verify landed build' : 'author spec');
  const complete = state.phase === 'verified' && !state.next ? 'verified' : 'partial';
  const lead = complete === 'verified' ? 'Progress' : 'Progress (not a completed result)';
  return `${lead}: ${landed}/${plan || landed} module(s) landed (${lines} lines) · completion state: ${complete} · next: ${next} · phase: ${state.phase}`;
}

export function buildStateResumeNote(state) {
  if (!state) return '';
  const plan = (state.plan || []).filter(Boolean);
  const landed = (state.landed || []).filter((m) => m && m.path);
  if (!plan.length && !landed.length) return '';
  const landedNames = landed.map((m) => `${m.path} (${Number(m.lines) || 0} lines)`).join(', ');
  const next = state.next
    ? `Next unfinished module: ${state.next}.`
    : state.phase === 'generated' || state.phase === 'verified'
      ? 'Every planned module has landed; run the build verification (tests + smoke) next.'
      : 'Every planned module has landed; verify the build before finishing.';
  return '[Build state] Durable file plan (in build order): ' +
    (plan.length ? plan.join(' -> ') : '(not recorded; use landed modules)') + '. ' +
    (landed.length
      ? `Landed modules (${landed.length}, ${landed.reduce((n, m) => n + (Number(m.lines) || 0), 0)} lines): ${landedNames}. `
      : 'No modules landed yet. ') +
    `${next} Do not restart the build or rewrite landed modules; resume at the next unfinished module. ` +
    'Module by module, test each as it lands, integration last. Never shrink the build to a stub.';
}
