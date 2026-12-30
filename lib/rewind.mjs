/**
 * Rewind checkpoints: per-session, content-addressed pre-images of the files
 * a mutating tool call is about to touch.
 *
 * Layout under ~/.termux-code/checkpoints/<session>/:
 *   blobs/<sha256>                 one copy per distinct content
 *   snapshots/<id>/manifest.json   tool, turn, paths, hashes, conversation
 *   snapshots/<id>/conversation.gz messages as they were at the turn
 *
 * A checkpoint stores only the affected paths, not the tree. A file that did
 * not exist is recorded as `existed: false`, so restoring deletes it. Blobs
 * are shared, so a file that did not change between snapshots costs one hash.
 * The store is capped by count and bytes; the oldest snapshots are dropped
 * and the create result says how many. Restores are per-file atomic (write a
 * sibling temp file, then rename; or unlink for a file that did not exist).
 *
 * The conversation snapshot is bounded and gzip-compressed. A manifest is
 * untrusted on the way back in: ids and paths are validated, and every target
 * is resolved through lib/safe-path.mjs so a edited manifest cannot write
 * outside the workspace.
 */
import { constants, promises as fs } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { writeFileAtomic } from './atomic-write.mjs';
import { gzipSync, gunzipSync } from 'node:zlib';
import os from 'node:os';
import path from 'node:path';
import { resolveSafe, readBufferNoFollow } from './safe-path.mjs';
import { redactDeep, redactAllSecrets } from './secret-guard.mjs';
import { formatExternalEffectsNotice, normalizeExternalEffects } from './recovery-effects.mjs';
import { readBuildState, reconcileBuildStateAfterRewind } from './build-state.mjs';
import { readTaskCheckpoint, writeTaskCheckpoint } from './task-checkpoint.mjs';
import { markRunRewound } from './runs.mjs';

export const CHECKPOINT_DIR = 'checkpoints';
export const CHECKPOINT_MAX_COUNT = 40;
export const CHECKPOINT_MAX_BYTES = 32 * 1024 * 1024;
export const CHECKPOINT_FILE_LIMIT = 4 * 1024 * 1024;
export const CHECKPOINT_FILES_MAX = 300;
export const CHECKPOINT_CONVERSATION_LIMIT = 2 * 1024 * 1024;

const IGNORE = new Set(['.git', 'node_modules', '.termux-code', '.next', 'dist', 'build', 'out', 'target', '.cache']);
const SESSION_RE = /^[A-Za-z0-9_-]{1,64}$/;
const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const HASH_RE = /^[a-f0-9]{64}$/;

/** config knob: checkpoints: false or {enabled:false,...}; maxCount/maxBytes. */
export function checkpointSettings(config = {}) {
  const raw = config?.checkpoints;
  const enabled = raw !== false && config?.checkpointEnabled !== false && raw?.enabled !== false;
  const positive = (v, fallback) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.floor(Number(v)) : fallback);
  return {
    enabled,
    maxCount: positive(raw?.maxCount ?? config?.checkpointMaxCount, CHECKPOINT_MAX_COUNT),
    maxBytes: positive(raw?.maxBytes ?? config?.checkpointMaxBytes, CHECKPOINT_MAX_BYTES),
  };
}

export function checkpointRoot(home = os.homedir()) {
  return path.join(home, '.termux-code', CHECKPOINT_DIR);
}

function safeSession(sessionId) {
  const id = String(sessionId || 'no-session');
  return SESSION_RE.test(id) ? id : 'no-session';
}

export function sessionDir(sessionId, home = os.homedir()) {
  return path.join(checkpointRoot(home), safeSession(sessionId));
}

function hashOf(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function oneLine(value, limit = 300) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, limit);
}

/** Existing regular files under the workspace, bounded, never through a link. */
async function workspaceFiles(root, limit = CHECKPOINT_FILES_MAX) {
  const out = [];
  const walk = async (dir, depth) => {
    if (out.length >= limit || depth > 8) return;
    let entries;
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const ent of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (out.length >= limit) return;
      if (ent.isSymbolicLink() || IGNORE.has(ent.name) || ent.name.startsWith('.')) continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) await walk(full, depth + 1);
      else if (ent.isFile()) out.push(path.relative(root, full).split(path.sep).join('/'));
    }
  };
  await walk(root, 0);
  return out;
}

/** Shell writes we can name: redirects, tee, cp/mv/rm/touch/sed -i targets. */
export function bashMutates(command) {
  const cmd = String(command ?? '');
  return /(?:^|[^>])>{1,2}\s*[^\s&|]/.test(cmd) ||
    /(?:^|[\s;&|])(?:rm|mv|cp|install|touch|mkdir|rmdir|truncate|chmod|chown|ln|tee)\b/.test(cmd) ||
    /\bsed\s+-i\b/.test(cmd) ||
    /\bgit\s+(?:checkout|reset|clean|apply|restore|stash|merge|rebase|pull|switch)\b/.test(cmd) ||
    /\b(?:npm|pnpm|yarn|bun)\s+(?:install|add|remove|update|upgrade)\b/.test(cmd) ||
    /\bpip(?:3)?\s+install\b/.test(cmd) ||
    /\b(?:python|python3|node|perl|ruby)\s+-[ec]\b/.test(cmd) ||
    /\bdd\s+of=/.test(cmd);
}

function bashTargets(command) {
  const out = new Set();
  const cmd = String(command ?? '');
  for (const m of cmd.matchAll(/(?:^|[^>])>{1,2}\s*([^\s;&|()]+)/g)) out.add(m[1]);
  const words = cmd.split(/\s+/);
  for (let i = 0; i < words.length; i += 1) {
    const w = words[i];
    if (w === 'tee') {
      for (let j = i + 1; j < words.length && !words[j].startsWith('|'); j += 1) if (!words[j].startsWith('-')) out.add(words[j]);
    } else if (['rm', 'touch', 'mkdir', 'rmdir', 'truncate'].includes(path.basename(w))) {
      for (let j = i + 1; j < words.length; j += 1) {
        if (words[j].startsWith('-')) continue;
        if (/[;&|]/.test(words[j])) break;
        out.add(words[j]);
      }
    } else if (['mv', 'cp', 'install'].includes(path.basename(w))) {
      const args = [];
      for (let j = i + 1; j < words.length && !/[;&|]/.test(words[j]); j += 1) if (!words[j].startsWith('-')) args.push(words[j]);
      if (args.length >= 2) out.add(args[args.length - 1]);
    } else if (w === 'sed' && words[i + 1]?.startsWith('-i')) {
      for (let j = i + 2; j < words.length; j += 1) if (!words[j].startsWith('-') && !/^['"]?s[/|]/.test(words[j])) out.add(words[j]);
    }
  }
  return [...out].filter((p) => p && !p.startsWith('-') && !/^https?:/.test(p)).slice(0, 50);
}

/** Paths a tool call can change, plus whether an unknown shell/MCP call needs a bounded sweep. */
export function affectedPaths(name, args = {}) {
  const clean = (p) => String(p ?? '').replace(/\\/g, '/').replace(/^\.\//, '');
  const paths = new Set();
  if (['write_file', 'append_file', 'edit_file', 'multi_edit', 'delete_file', 'make_dir'].includes(name) && args?.path) paths.add(clean(args.path));
  if (Array.isArray(args?.paths)) for (const p of args.paths) paths.add(clean(p));
  if (name === 'move_file') {
    if (args?.from) paths.add(clean(args.from));
    if (args?.to) paths.add(clean(args.to));
  }
  if (name === 'download_file' && args?.path) paths.add(clean(args.path));
  if (name === 'apply_patch') {
    const patch = String(args?.patch ?? '');
    for (const m of patch.matchAll(/^\+\+\+\s+(?:b\/)?([^\t\n]+)/gm)) {
      const p = m[1].trim();
      if (p && p !== '/dev/null') paths.add(clean(p));
    }
  }
  if (name === 'bash' && args?.command) for (const p of bashTargets(args.command)) paths.add(clean(p));
  const mutatingShell = name === 'bash' && bashMutates(args?.command);
  return {
    paths: [...paths].filter((p) => p && !p.startsWith('/') && !p.split('/').includes('..')),
    // An unparseable writing shell command is the only broad sweep: a
    // read-only bash (git status, ls) snapshots nothing. MCP tools can write
    // through an API we cannot see, so their call gets a bounded sweep.
    sweep: /^mcp__/.test(String(name)) || (mutatingShell && !paths.size),
  };
}

function uid() {
  return `${Date.now().toString(36)}-${process.hrtime.bigint().toString(36).slice(-5)}`;
}

async function dirSize(dir) {
  let total = 0;
  try {
    for (const ent of await fs.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) total += await dirSize(full);
      else if (ent.isFile()) total += (await fs.stat(full)).size;
    }
  } catch { /* missing is zero */ }
  return total;
}

export async function listCheckpoints(sessionId, { home = os.homedir(), root = null, limit = 200 } = {}) {
  const dir = path.join(sessionDir(sessionId, home), 'snapshots');
  let names;
  try { names = await fs.readdir(dir); } catch { return []; }
  const out = [];
  for (const name of names) { // sort first, limit after: newest never arbitrarily excluded
    if (!ID_RE.test(name)) continue;
    try {
      const raw = await fs.readFile(path.join(dir, name, 'manifest.json'), 'utf8');
      if (raw.length > 256 * 1024) continue;
      const manifest = JSON.parse(raw);
      if (manifest?.id !== name || !Array.isArray(manifest.files)) continue;
      if (root && path.resolve(manifest.root) !== path.resolve(root)) continue;
      out.push(manifest);
    } catch { /* half-written checkpoint is not listed */ }
  }
  return out.sort((a, b) => String(a.at).localeCompare(String(b.at)) || String(a.id).localeCompare(String(b.id))).slice(-limit);
}

/** Pin a manifest as the verified green state; prune never drops it. */
export async function markCheckpointGreen(sessionId, id, { home = os.homedir(), check = null } = {}) {
  const file = path.join(sessionDir(sessionId, home), 'snapshots', String(id), 'manifest.json');
  try {
    const manifest = JSON.parse(await fs.readFile(file, 'utf8'));
    if (manifest?.id !== String(id)) return { ok: false, error: 'manifest mismatch' };
    manifest.green = true;
    manifest.greenCheck = check ? String(check).slice(0, 200) : null;
    manifest.greenAt = new Date().toISOString();
    await writeFileAtomic(file, JSON.stringify(manifest), { mode: 0o600 });
    return { ok: true, id: manifest.id, green: true };
  } catch (err) { return { ok: false, error: err?.message || String(err) }; }
}

/** Drop the oldest snapshots until both the count and byte caps fit. */
export async function pruneCheckpoints(sessionId, { home = os.homedir(), maxCount = CHECKPOINT_MAX_COUNT, maxBytes = CHECKPOINT_MAX_BYTES } = {}) {
  const all = await listCheckpoints(sessionId, { home });
  const base = sessionDir(sessionId, home);
  const dropped = [];
  let total = await dirSize(path.join(base, 'blobs'));
  for (const m of all) total += await dirSize(path.join(base, 'snapshots', m.id));
  let keep = [...all];
  const droppable = () => keep.findIndex((m, i) => !m.green && i < keep.length - 1);
  while (keep.length > maxCount && droppable() >= 0) {
    const old = keep.splice(droppable(), 1)[0];
    total -= await dirSize(path.join(base, 'snapshots', old.id));
    dropped.push(old.id);
    await fs.rm(path.join(base, 'snapshots', old.id), { recursive: true, force: true });
  }
  while (keep.length && total > maxBytes && droppable() >= 0) {
    const old = keep.splice(droppable(), 1)[0];
    total -= await dirSize(path.join(base, 'snapshots', old.id));
    dropped.push(old.id);
    await fs.rm(path.join(base, 'snapshots', old.id), { recursive: true, force: true });
  }
  if (dropped.length) {
    // Blobs are shared; only remove one nothing else references.
    const referenced = new Set();
    for (const m of keep) for (const f of m.files || []) if (f.existed && HASH_RE.test(f.hash)) referenced.add(f.hash);
    const blobs = path.join(base, 'blobs');
    let names = [];
    try { names = await fs.readdir(blobs); } catch { /* none */ }
    for (const name of names) {
      if (!referenced.has(name)) await fs.rm(path.join(blobs, name), { force: true }).catch(() => {});
    }
    total = await dirSize(path.join(base, 'blobs'));
    for (const m of keep) total += await dirSize(path.join(base, 'snapshots', m.id));
  }
  return { dropped, kept: keep.length, bytes: total };
}

/**
 * Snapshot the pre-images for one mutating call. Returns
 * {ok,id,files,dropped,note} or {ok:false,reason}. Never throws.
 */
export async function createCheckpoint({
  root, sessionId = 'no-session', home = os.homedir(), tool = 'unknown', args = {},
  conversation = null, turn = 0, turnLabel = '', todos = null, maxCount = CHECKPOINT_MAX_COUNT, maxBytes = CHECKPOINT_MAX_BYTES,
  enabled = true, externalEffects = [], module = null, stepId = null, runId = null, green = false, greenCheck = null,
} = {}) {
  if (!enabled) return { ok: false, reason: 'disabled' };
  if (!root) return { ok: false, reason: 'no workspace' };
  const workspace = path.resolve(root);
  const affected = affectedPaths(tool, args);
  let rels = affected.paths;
  if (affected.sweep) rels = await workspaceFiles(workspace);
  if (!rels.length) return { ok: false, reason: 'no affected files' };

  const base = sessionDir(sessionId, home);
  const id = uid();
  const snap = path.join(base, 'snapshots', id);
  const blobDir = path.join(base, 'blobs');
  try {
    await fs.mkdir(path.join(snap), { recursive: true });
    await fs.mkdir(blobDir, { recursive: true });
    const files = [];
    let bytes = 0;
    for (const rel of rels.slice(0, CHECKPOINT_FILES_MAX)) {
      let full;
      try { full = await resolveSafe(workspace, rel); } catch { continue; }
      let stat;
      try { stat = await fs.lstat(full); } catch (err) {
        if (err?.code === 'ENOENT') files.push({ path: rel, existed: false, hash: null, size: 0 });
        continue;
      }
      if (!stat.isFile() || stat.size > CHECKPOINT_FILE_LIMIT) continue;
      let buf;
      try { buf = await readBufferNoFollow(full); } catch { continue; }
      const hash = hashOf(buf);
      const blob = path.join(blobDir, hash);
      let reuse = false;
      try {
        const existing = await fs.readFile(blob);
        reuse = existing.length === buf.length && createHash('sha256').update(existing).digest('hex') === hash;
      } catch { reuse = false; }
      if (!reuse) await writeFileAtomic(blob, buf, { mode: 0o600 });
      bytes += buf.length;
      files.push({ path: rel, existed: true, hash, size: buf.length });
    }
    if (!files.length) {
      await fs.rm(snap, { recursive: true, force: true });
      return { ok: false, reason: 'no regular files to snapshot' };
    }
    let conversationFile = null;
    let messageCount = null;
    if (Array.isArray(conversation)) {
      const body = Buffer.from(JSON.stringify(redactDeep(conversation)), 'utf8');
      messageCount = conversation.length;
      if (body.length <= CHECKPOINT_CONVERSATION_LIMIT) {
        await writeFileAtomic(path.join(snap, 'conversation.gz'), gzipSync(body), { mode: 0o600 });
        conversationFile = 'conversation.gz';
      }
    }
    const manifest = {
      id,
      at: new Date().toISOString(),
      session: safeSession(sessionId),
      root: workspace,
      tool,
      args: oneLine(redactAllSecrets(JSON.stringify(redactDeep(args ?? {}))), 400),
      turn,
      turnLabel: oneLine(turnLabel, 160),
      module: oneLine(module || args?.path || args?.command || args?.action || tool, 160) || String(tool || 'unknown'),
      stepId: oneLine(stepId || `turn-${Number(turn) || 0}`, 120),
      ...(runId ? { runId: oneLine(runId, 100) } : {}),
      todos: Array.isArray(todos) ? todos.slice(0, 50) : null,
      messageCount,
      conversationFile,
      files,
      total: bytes,
      ...(green ? { green: true, greenCheck: greenCheck ? String(greenCheck).slice(0, 200) : null, greenAt: new Date().toISOString() } : {}),
      externalEffects: normalizeExternalEffects(externalEffects),
      outsideEffectsWarning: formatExternalEffectsNotice(externalEffects),
    };
    await writeFileAtomic(path.join(snap, 'manifest.json'), JSON.stringify(manifest), { mode: 0o600 });
    const pruned = await pruneCheckpoints(sessionId, { home, maxCount, maxBytes });
    return {
      ok: true,
      id,
      files,
      dropped: pruned.dropped,
      note: pruned.dropped.length ? `Dropped ${pruned.dropped.length} old checkpoint(s) to stay under the ${maxCount} checkpoint / ${Math.round(maxBytes / (1024 * 1024))} MB cap.` : '',
      manifest,
    };
  } catch (err) {
    await fs.rm(snap, { recursive: true, force: true }).catch(() => {});
    return { ok: false, reason: err?.message || String(err) };
  }
}

async function readConversation(manifest, home = os.homedir()) {
  if (!manifest?.conversationFile) return null;
  const file = path.join(sessionDir(manifest.session, home), 'snapshots', manifest.id, 'conversation.gz');
  try {
    const raw = await fs.readFile(file);
    if (raw.length > CHECKPOINT_CONVERSATION_LIMIT * 2) return null;
    const parsed = JSON.parse(gunzipSync(raw).toString('utf8'));
    return Array.isArray(parsed) ? parsed : null;
  } catch { return null; }
}

/** Restore one snapshot's files. Exact report, per-file atomic writes. */
export async function restoreCheckpoint(manifest, { root, home = os.homedir() } = {}) {
  if (!manifest || !Array.isArray(manifest.files)) return { ok: false, error: 'bad checkpoint' };
  const workspace = path.resolve(root || manifest.root);
  const base = sessionDir(manifest.session, home);
  const restored = [];
  const deleted = [];
  const unchanged = [];
  const failed = [];
  for (const entry of manifest.files) {
    try {
      const target = await resolveSafe(workspace, entry.path);
      if (!entry.existed) {
        try {
          const st = await fs.lstat(target);
          if (st.isFile()) { await fs.unlink(target); deleted.push(entry.path); } else failed.push({ path: entry.path, reason: 'not a regular file' });
        } catch (err) {
          if (err?.code === 'ENOENT') unchanged.push(entry.path);
          else throw err;
        }
        continue;
      }
      if (!HASH_RE.test(String(entry.hash))) { failed.push({ path: entry.path, reason: 'bad hash' }); continue; }
      const blob = path.join(base, 'blobs', entry.hash);
      let buf;
      try { buf = await fs.readFile(blob); } catch { failed.push({ path: entry.path, reason: 'missing blob' }); continue; }
      if (hashOf(buf) !== entry.hash) { failed.push({ path: entry.path, reason: 'blob hash mismatch' }); continue; }
      let current = null;
      try { current = await readBufferNoFollow(target); } catch (err) { if (err?.code !== 'ENOENT') throw err; }
      if (current && hashOf(current) === entry.hash) { unchanged.push(entry.path); continue; }
      await fs.mkdir(path.dirname(target), { recursive: true });
      const tmp = `${target}.rewind-${process.pid}-${randomUUID()}`;
      await fs.writeFile(tmp, buf, { mode: 0o600, flag: 'wx' });
      try { await fs.rename(tmp, target); } catch (err) { await fs.rm(tmp, { force: true }).catch(() => {}); throw err; }
      restored.push(entry.path);
    } catch (err) {
      failed.push({ path: entry.path, reason: err?.message || String(err) });
    }
  }
  const conversation = await readConversation(manifest, home);
  return {
    ok: failed.length === 0,
    restored,
    deleted,
    unchanged,
    failed,
    conversation,
    manifest,
    summary: `restored ${restored.length}, deleted ${deleted.length}, unchanged ${unchanged.length}` +
      (failed.length ? `, failed ${failed.length}` : ''),
    outsideEffectsWarning: formatExternalEffectsNotice(manifest.externalEffects || []),
    externalEffects: normalizeExternalEffects(manifest.externalEffects || []),
  };
}

/** Turns present in this session, newest last, with every path they touched. */
export function checkpointTurns(manifests = []) {
  const byTurn = new Map();
  for (const m of manifests) {
    const key = Number(m.turn) || 0;
    const current = byTurn.get(key) || { turn: key, at: m.at, label: m.turnLabel || '', files: new Set(), ids: [] };
    current.at = m.at || current.at;
    if (m.turnLabel) current.label = m.turnLabel;
    current.ids.push(m.id);
    for (const f of m.files || []) current.files.add(f.path);
    byTurn.set(key, current);
  }
  return [...byTurn.values()].sort((a, b) => a.turn - b.turn)
    .map((t) => ({ ...t, files: [...t.files] }));
}

const REWIND_OUTSIDE_WARNING = 'Rewind cannot undo outside effects: network calls, installs, git pushes, money actions, started servers, or files written outside the launch folder.';

function rewindWarning(effects = []) {
  const list = normalizeExternalEffects(effects);
  if (!list.length) return REWIND_OUTSIDE_WARNING;
  return formatExternalEffectsNotice(list);
}

async function currentHashOf(workspace, rel) {
  try {
    const full = await resolveSafe(workspace, rel);
    const stat = await fs.lstat(full);
    if (!stat.isFile()) return { exists: true, regular: false, hash: null };
    const buf = await readBufferNoFollow(full);
    return { exists: true, regular: true, hash: hashOf(buf) };
  } catch (err) {
    if (err?.code === 'ENOENT') return { exists: false, regular: false, hash: null };
    return { exists: true, regular: false, hash: null };
  }
}

async function recordRewindLog(sessionId, entry, { home = os.homedir() } = {}) {
  try {
    const base = sessionDir(sessionId, home);
    const file = path.join(base, 'rewinds.json');
    let log = [];
    try {
      const raw = JSON.parse(await fs.readFile(file, 'utf8'));
      if (Array.isArray(raw)) log = raw;
    } catch { /* first rewind */ }
    log.push({ at: new Date().toISOString(), ...entry });
    await fs.mkdir(base, { recursive: true });
    await writeFileAtomic(file, JSON.stringify(log.slice(-50)), { mode: 0o600 });
  } catch { /* log is best effort; rewind result still stands */ }
}

/**
 * D7 file-level rewind with preview and landed-work protection.
 *
 * `target` is a checkpoint id or a turn number. For each path, the earliest
 * snapshot at or after the target is its pre-image. A path that durable build
 * state calls landed AND a later checkpoint touched is kept. A path outside
 * build state that a later checkpoint touched is also kept and reported.
 * dryRun returns the exact plan without writing anything.
 */
export async function rewindTo(sessionId, target, {
  root, home = os.homedir(), mode = 'both', dryRun = false, checkpointId = null,
  runId = null, buildState = undefined, rollback = false,
} = {}) {
  if (!['code', 'chat', 'both'].includes(mode)) return { ok: false, error: 'Unknown rewind mode.' };
  const manifests = await listCheckpoints(sessionId, { home, root });
  if (!manifests.length) return { ok: false, error: 'No rewind checkpoints for this session yet.' };
  const sorted = [...manifests].sort((a, b) => String(a.at).localeCompare(String(b.at)) || String(a.id).localeCompare(String(b.id)));
  const wanted = checkpointId ?? target;
  const wantedText = String(wanted ?? '').trim();
  const targetIdMatch = sorted.find((m) => m.id === wantedText);
  let targetIndex = -1;
  let targetGroup = [];
  let targetAnchor = null;
  let turnTarget = null;
  if (targetIdMatch) {
    targetIndex = sorted.indexOf(targetIdMatch);
    targetGroup = [targetIdMatch];
    targetAnchor = targetIdMatch;
  } else {
    const turn = Number(wantedText);
    if (!Number.isFinite(turn) || wantedText === '') return { ok: false, error: `No checkpoint ${JSON.stringify(wantedText)}.` };
    turnTarget = turn;
    targetGroup = sorted.filter((m) => Number(m.turn) === turn);
    if (!targetGroup.length) return { ok: false, error: `No checkpoint for turn ${turn}.` };
    targetAnchor = targetGroup[targetGroup.length - 1];
    targetIndex = sorted.indexOf(targetAnchor);
  }
  if (targetIndex < 0 || !targetAnchor) return { ok: false, error: `No checkpoint ${JSON.stringify(wantedText)}.` };
  const workspace = path.resolve(root || targetAnchor.root || sorted[0].root);
  const targetAt = String(targetAnchor.at || '');
  const targetPositions = new Set(targetGroup.map((m) => sorted.indexOf(m)));
  const inRange = sorted.slice(Math.min(...targetPositions));
  const later = sorted.filter((m, idx) => idx > targetIndex && !targetPositions.has(idx));
  // For a turn target that contains several same-turn snapshots, snapshots
  // after the target turn are the protected "later" set.
  const laterForTurn = turnTarget !== null
    ? sorted.filter((m) => Number(m.turn) > turnTarget)
    : later;
  const laterManifests = laterForTurn;
  const firstByPath = new Map();
  for (const m of inRange) {
    for (const f of m.files || []) if (!firstByPath.has(f.path)) firstByPath.set(f.path, f);
  }
  const laterPaths = new Map();
  for (const m of laterManifests) {
    for (const f of m.files || []) {
      if (!laterPaths.has(f.path)) laterPaths.set(f.path, []);
      laterPaths.get(f.path).push(m.id);
    }
  }
  const state = buildState !== undefined ? buildState : await readBuildState(workspace);
  const landedSet = new Set((state?.landed || []).map((m) => String(m?.path || '')).filter(Boolean));
  const conversation = mode === 'code' ? null : await readConversation(targetAnchor, home);
  const todos = mode === 'code' ? null : targetAnchor.todos ?? null;
  if (mode === 'chat' && !conversation) return { ok: false, error: 'No saved conversation for this turn.' };
  if (mode === 'chat') {
    return {
      ok: true, dryRun: Boolean(dryRun), session: safeSession(sessionId),
      target: targetAnchor.id, turn: Number(targetAnchor.turn) || 0, targetAt,
      module: targetAnchor.module || targetAnchor.turnLabel || null,
      stepId: targetAnchor.stepId || null,
      summary: 'Restored conversation.', conversation, todos,
      restore: [], delete: [], unchanged: [], kept: [], leftOutsideBuildState: [],
      restored: dryRun ? [] : [], deleted: [], failed: [],
      externalEffects: [], outsideEffectsWarning: rewindWarning([]),
      completionState: null, buildState: state || null,
    };
  }
  const restore = [];
  const del = [];
  const unchanged = [];
  const kept = [];
  const restoreEntries = [];
  const deleteEntries = [];
  for (const [rel, entry] of firstByPath.entries()) {
    const current = await currentHashOf(workspace, rel);
    const desiredHash = entry.existed ? entry.hash : null;
    const same = entry.existed ? (current.exists && current.regular && current.hash === desiredHash) : !current.exists;
    const laterIds = laterPaths.get(rel) || [];
    // Explicit rollback restores the first pre-image even when later
    // checkpoints touched the file (that touch is the regression).
    if (!rollback && laterIds.length && landedSet.has(rel)) {
      kept.push({ path: rel, reason: 'landed module from a later checkpoint', checkpoints: laterIds });
      continue;
    }
    if (!rollback && laterIds.length && !landedSet.has(rel)) {
      kept.push({ path: rel, reason: 'outside build state, changed after target checkpoint', checkpoints: laterIds });
      continue;
    }
    if (same) { unchanged.push(rel); continue; }
    if (entry.existed) { restore.push(rel); restoreEntries.push(entry); }
    else { del.push(rel); deleteEntries.push(entry); }
  }
  // Files outside build state modified after the target checkpoint, even if
  // no later snapshot named them, are left in place and reported.
  const leftOutsideBuildState = [];
  const targetMs = Date.parse(targetAt);
  if (Number.isFinite(targetMs)) {
    for (const rel of await workspaceFiles(workspace)) {
      if (firstByPath.has(rel) || landedSet.has(rel) || laterPaths.has(rel)) continue;
      try {
        const full = await resolveSafe(workspace, rel);
        const stat = await fs.stat(full);
        if (stat.mtimeMs > targetMs) leftOutsideBuildState.push(rel);
      } catch { /* vanished or unsafe: ignore */ }
    }
  }
  const taskSessionKey = safeSession(sessionId);
  const taskSession = taskSessionKey === 'no-session' ? null : sessionId;
  const preTask = await readTaskCheckpoint(workspace, taskSession).catch(() => null);
  const preUnsaved = taskSession === null ? null : await readTaskCheckpoint(workspace, null).catch(() => null);
  const effects = normalizeExternalEffects([
    ...inRange.flatMap((m) => Array.isArray(m.externalEffects) ? m.externalEffects : []),
    ...(preTask?.externalEffects || []),
    ...(preUnsaved?.externalEffects || []),
  ]);
  const warning = rewindWarning(effects);
  const baseResult = {
    ok: true,
    dryRun: Boolean(dryRun),
    session: safeSession(sessionId),
    target: targetAnchor.id,
    turn: Number(targetAnchor.turn) || 0,
    targetAt,
    module: targetAnchor.module || targetAnchor.turnLabel || null,
    stepId: targetAnchor.stepId || null,
    filesTouched: [...new Set(inRange.flatMap((m) => (m.files || []).map((f) => f.path)))],
    restore,
    delete: del,
    unchanged,
    kept,
    leftOutsideBuildState,
    conversation,
    todos,
    externalEffects: effects,
    outsideEffectsWarning: warning,
    completionState: dryRun ? (state?.phase === 'verified' ? 'verified' : 'partial') : 'partial',
    buildState: state || null,
    restored: [],
    deleted: [],
    failed: [],
  };
  if (dryRun) {
    baseResult.summary = `dry run: would restore ${restore.length}, delete ${del.length}, keep ${kept.length}, unchanged ${unchanged.length}`;
    return baseResult;
  }
  // Apply only the allowed candidate files; protected paths stay untouched.
  const manifest = {
    id: `rewind-${targetAnchor.id}`,
    session: safeSession(sessionId),
    root: workspace,
    files: [...restoreEntries, ...deleteEntries],
    externalEffects: effects,
  };
  const restored = await restoreCheckpoint(manifest, { root: workspace, home });
  const reconciled = await reconcileBuildStateAfterRewind(workspace).catch(() => state || null);
  const completionState = 'partial';
  let checkpointUpdated = null;
  try {
    const seenKeys = new Set();
    const candidates = [taskSession, taskSession === null ? null : null];
    for (const key of candidates) {
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      const existing = key === taskSession ? preTask : preUnsaved;
      if (!existing) continue;
      const nextBuild = reconciled || existing.buildState || null;
      const nextModule = reconciled?.next || null;
      const updated = {
        ...existing,
        updated: new Date().toISOString(),
        stopReason: 'rewound',
        completionState,
        buildState: nextBuild,
        unverified: {
          check: 'rewind',
          reason: `rewound to checkpoint ${targetAnchor.id}; earlier files were restored and the task is partial until a real check passes`,
          nextStep: nextModule ? `resume at the next unfinished module: ${nextModule}` : 'resume, re-check the workspace, and finish the remaining work',
        },
        externalEffects: normalizeExternalEffects([...(existing.externalEffects || []), ...effects]),
      };
      checkpointUpdated = await writeTaskCheckpoint(workspace, updated) || checkpointUpdated;
    }
  } catch { /* checkpoint consistency is best effort; build state is authoritative */ }
  const runToMark = runId || targetAnchor.runId || null;
  if (runToMark) await markRunRewound(workspace, runToMark, { target: targetAnchor.id }).catch(() => null);
  await recordRewindLog(sessionId, {
    target: targetAnchor.id, turn: Number(targetAnchor.turn) || 0,
    restore: [...restore], delete: [...del], kept: kept.map((k) => k.path),
    leftOutsideBuildState: [...leftOutsideBuildState], completionState, runId: runToMark,
  }, { home });
  return {
    ...baseResult,
    ...restored,
    conversation,
    todos,
    restore,
    delete: del,
    kept,
    leftOutsideBuildState,
    target: targetAnchor.id,
    summary: restored.summary,
    outsideEffectsWarning: restored.outsideEffectsWarning || warning,
    completionState,
    buildState: reconciled || state || null,
    checkpointFile: checkpointUpdated,
    runId: runToMark,
  };
}

/** One line per checkpoint: id, timestamp, module/step id, tool and files. */
export function formatRewindList(manifests = [], { limit = 20 } = {}) {
  return manifests.slice(-limit).map((m) => {
    const files = (m.files || []).map((f) => f.path);
    const shown = files.slice(0, 6).join(', ') + (files.length > 6 ? ` (+${files.length - 6})` : '');
    const module = m.module || m.turnLabel || m.tool || '(unknown)';
    const step = m.stepId || `turn ${m.turn}`;
    return `${m.id} · ${String(m.at || '').slice(0, 19) || '?'} · module ${module} · step ${step} · files: ${shown || 'no files'}`;
  });
}

/** Short numbered picker for the phone: the number is the turn number. */
export function formatRewindPicker(manifests = [], { limit = 10 } = {}) {
  const shown = manifests.slice(-limit);
  return shown.map((m, i) => {
    const turn = Number.isFinite(Number(m.turn)) && Number(m.turn) > 0 ? Number(m.turn) : i + 1;
    const module = String(m.module || m.turnLabel || m.tool || 'checkpoint').replace(/\s+/g, ' ').trim();
    const short = module.length > 18 ? `${module.slice(0, 17)}…` : module;
    const files = Array.isArray(m.files) ? m.files.length : 0;
    return `${turn}) ${short} · ${files} file${files === 1 ? '' : 's'}`;
  });
}

/** Resolve a picker answer by exact id or by turn number only (never by list index). */
export function resolveRewindPick(manifests = [], value = '') {
  const picked = String(value ?? '').trim();
  if (!picked) return null;
  const byId = manifests.find((m) => m.id === picked);
  if (byId) return byId;
  if (!/^\d+$/.test(picked)) return null;
  const n = Number(picked);
  const matches = manifests.filter((m) => Number(m.turn) === n);
  return matches.length ? matches[matches.length - 1] : null;
}

export function formatRewindPreview(result = {}) {
  const lines = [];
  const target = result.target || '?';
  const when = String(result.targetAt || '').slice(0, 19) || '?';
  lines.push(`rewind preview${result.dryRun ? ' (dry run)' : ''} — target ${target} at ${when} · module ${result.module || '-'} · step ${result.stepId || '-'}`);
  lines.push(`would change (${(result.restore || []).length + (result.delete || []).length}):`);
  for (const p of result.restore || []) lines.push(`  restore ${p}`);
  for (const p of result.delete || []) lines.push(`  delete ${p}`);
  if (!(result.restore || []).length && !(result.delete || []).length) lines.push('  (none)');
  const unchanged = result.unchanged || [];
  lines.push(`unchanged (${unchanged.length})${unchanged.length ? ': ' + unchanged.join(', ') : ''}`);
  const kept = result.kept || [];
  lines.push(`kept (${kept.length}):`);
  for (const k of kept) {
    const ids = Array.isArray(k.checkpoints) && k.checkpoints.length ? ` (${k.checkpoints.join(', ')})` : '';
    lines.push(`  left ${k.path} — ${k.reason}${ids}`);
  }
  if (!kept.length) lines.push('  (none)');
  const left = result.leftOutsideBuildState || [];
  lines.push(`left outside build state (${left.length})${left.length ? ': ' + left.join(', ') : ''}`);
  lines.push(`outside effects: ${result.outsideEffectsWarning || REWIND_OUTSIDE_WARNING}`);
  lines.push(`completion state after rewind: ${result.completionState || 'partial'}`);
  return lines.join('\n');
}

export function formatCheckpointList(manifests = [], { limit = 20 } = {}) {
  return formatRewindList(manifests, { limit });
}
