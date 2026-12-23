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
import { createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import os from 'node:os';
import path from 'node:path';
import { resolveSafe, readBufferNoFollow } from './safe-path.mjs';
import { redactDeep, redactAllSecrets } from './secret-guard.mjs';
import { formatExternalEffectsNotice, normalizeExternalEffects } from './recovery-effects.mjs';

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
  for (const name of names.slice(0, limit)) {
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
  return out.sort((a, b) => String(a.at).localeCompare(String(b.at)) || String(a.id).localeCompare(String(b.id)));
}

/** Drop the oldest snapshots until both the count and byte caps fit. */
export async function pruneCheckpoints(sessionId, { home = os.homedir(), maxCount = CHECKPOINT_MAX_COUNT, maxBytes = CHECKPOINT_MAX_BYTES } = {}) {
  const all = await listCheckpoints(sessionId, { home });
  const base = sessionDir(sessionId, home);
  const dropped = [];
  let total = await dirSize(path.join(base, 'blobs'));
  for (const m of all) total += await dirSize(path.join(base, 'snapshots', m.id));
  let keep = [...all];
  while (keep.length > maxCount) {
    const old = keep.shift();
    total -= await dirSize(path.join(base, 'snapshots', old.id));
    dropped.push(old.id);
    await fs.rm(path.join(base, 'snapshots', old.id), { recursive: true, force: true });
  }
  while (keep.length && total > maxBytes) {
    const old = keep.shift();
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
  enabled = true, externalEffects = [],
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
      try { await fs.access(blob); } catch { await fs.writeFile(blob, buf, { mode: 0o600 }); }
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
        await fs.writeFile(path.join(snap, 'conversation.gz'), gzipSync(body), { mode: 0o600 });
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
      todos: Array.isArray(todos) ? todos.slice(0, 50) : null,
      messageCount,
      conversationFile,
      files,
      total: bytes,
      externalEffects: normalizeExternalEffects(externalEffects),
      outsideEffectsWarning: formatExternalEffectsNotice(externalEffects),
    };
    await fs.writeFile(path.join(snap, 'manifest.json'), JSON.stringify(manifest), { mode: 0o600 });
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
      const tmp = `${target}.rewind-${process.pid}-${Date.now().toString(36)}`;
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

/**
 * Rewind files and conversation to before `turn`. For each path, the earliest
 * snapshot at or after the target turn is its pre-image; a path that did not
 * exist then is deleted. Conversation comes from the earliest target-turn
 * snapshot, so the user's request itself is the last message kept.
 */
export async function rewindTo(sessionId, turn, { root, home = os.homedir(), mode = 'both' } = {}) {
  if (!['code', 'chat', 'both'].includes(mode)) return { ok: false, error: 'Unknown rewind mode.' };
  const manifests = await listCheckpoints(sessionId, { home, root });
  const target = Number(turn);
  const inRange = manifests.filter((m) => Number(m.turn) >= target).sort((a, b) => String(a.at).localeCompare(String(b.at)) || String(a.id).localeCompare(String(b.id)));
  if (!inRange.length) return { ok: false, error: `No checkpoint for turn ${target}.` };
  const firstByPath = new Map();
  for (const m of inRange) {
    for (const f of m.files || []) if (!firstByPath.has(f.path)) firstByPath.set(f.path, f);
  }
  const atTarget = manifests.filter((m) => Number(m.turn) === target).sort((a, b) => String(a.at).localeCompare(String(b.at)));
  if (!atTarget.length) return { ok: false, error: `No checkpoint for turn ${target}.` };
  const conversation = mode === 'code' ? null : await readConversation(atTarget[0], home);
  const todos = mode === 'code' ? null : atTarget[0].todos ?? null;
  if (mode === 'chat') {
    if (!conversation) return { ok: false, error: 'No saved conversation for this turn.' };
    return { ok: true, summary: 'Restored conversation.', turn: target, conversation, todos, restored: [], deleted: [], failed: [] };
  }
  const effects = normalizeExternalEffects(inRange.flatMap((m) => Array.isArray(m.externalEffects) ? m.externalEffects : []));
  const manifest = {
    id: `rewind-${target}`,
    session: safeSession(sessionId),
    root: path.resolve(root || manifests[0].root),
    files: [...firstByPath.values()],
    externalEffects: effects,
  };
  const result = await restoreCheckpoint(manifest, { root, home });
  return { ...result, turn: target, conversation, todos, externalEffects: effects, outsideEffectsWarning: formatExternalEffectsNotice(effects) };
}

export function formatCheckpointList(manifests = [], { limit = 20 } = {}) {
  return manifests.slice(-limit).map((m) => {
    const files = (m.files || []).map((f) => f.path);
    const shown = files.slice(0, 5).join(', ') + (files.length > 5 ? ` (+${files.length - 5})` : '');
    return `${m.id} · ${m.at?.slice(0, 19) || '?'} · turn ${m.turn} · ${m.tool} · ${shown || 'no files'}`;
  });
}
