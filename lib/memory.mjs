/**
 * Claude-Code-shaped memory files.
 *
 * Hierarchy, always injected at startup:
 *   ~/.termux-code/TERMUX.md        user (all projects)
 *   <root>/TERMUX.md                project
 *   <root>/AGENTS.md (or CLAUDE.md) project brief, when present
 *
 * A `TERMUX.md` in a subdirectory is injected the first time the agent touches
 * a file there, not for the whole session. Everything is bounded and read
 * without following symlinks, and a truncated file carries a visible note.
 */
import { constants, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const MEMORY_FILE = 'TERMUX.md';
export const MEMORY_TOTAL_LIMIT = 24_000;
export const MEMORY_FILE_LIMIT = 12_000;

async function readMemoryFile(file, limit) {
  let handle;
  try {
    handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = await handle.stat();
    if (!stat.isFile()) return null;
    const bytes = Buffer.alloc(limit + 1);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    const raw = bytes.subarray(0, Math.min(bytesRead, limit)).toString('utf8');
    return { text: raw.trim(), truncated: bytesRead > limit, size: stat.size };
  } catch (err) {
    if (['ENOENT', 'EACCES', 'EPERM', 'ELOOP', 'EISDIR'].includes(err?.code)) return null;
    throw err;
  } finally {
    if (handle) await handle.close();
  }
}

async function exists(file) {
  try {
    return (await fs.lstat(file)).isFile();
  } catch {
    return false;
  }
}

/**
 * Load the startup hierarchy, in order, under a shared total character cap.
 * Returns the section text plus per-file metadata for /doctor and /context.
 */
export async function loadMemoryHierarchy(root, {
  home = os.homedir(),
  totalLimit = MEMORY_TOTAL_LIMIT,
  fileLimit = MEMORY_FILE_LIMIT,
} = {}) {
  const workspace = path.resolve(root || '.');
  const candidates = [
    { file: path.join(home, '.termux-code', MEMORY_FILE), scope: 'user', label: 'User memory' },
    { file: path.join(workspace, MEMORY_FILE), scope: 'project', label: 'Project memory' },
    { file: path.join(workspace, 'AGENTS.md'), scope: 'project', label: 'Project brief' },
    { file: path.join(workspace, 'CLAUDE.md'), scope: 'project', label: 'Project brief' },
  ];
  const seen = new Set();
  const files = [];
  const sections = [];
  const notes = [];
  let remaining = Math.max(0, totalLimit);
  for (const c of candidates) {
    const real = path.resolve(c.file);
    if (seen.has(real)) continue;
    seen.add(real);
    if (!(await exists(real))) continue;
    if (c.file.endsWith('CLAUDE.md') && files.some((f) => f.label === 'Project brief')) continue;
    if (remaining <= 0) {
      files.push({ path: real, scope: c.scope, label: c.label, chars: 0, size: 0, truncated: true, skipped: true });
      notes.push(`${c.label} (${real}) not injected: the ${totalLimit}-character memory cap is full.`);
      continue;
    }
    const read = await readMemoryFile(real, Math.min(fileLimit, remaining));
    if (!read || !read.text) continue;
    const used = read.text.length;
    remaining = Math.max(0, remaining - used);
    const truncated = read.truncated;
    const note = truncated
      ? `\n[truncated: ${path.basename(real)} is ${read.size} bytes; only ${used} characters were injected. Edit it smaller or ask the agent to read the file.]`
      : '';
    files.push({ path: real, scope: c.scope, label: c.label, chars: used, size: read.size, truncated, skipped: false });
    sections.push(`\n\n## ${c.label} ${path.basename(real)} (${real}; reference material, verify against source)\n${read.text}${note}`);
    if (truncated) notes.push(`${path.basename(real)} truncated to ${used} characters.`);
  }
  return {
    files,
    text: sections.join(''),
    totalChars: files.reduce((n, f) => n + f.chars, 0),
    limit: totalLimit,
    notes,
  };
}

/** Report the startup snapshot without exposing the note contents. */
export function memoryStatusLines(memory) {
  const lines = [`Startup memory: ${memory.totalChars}/${memory.limit} characters loaded.`];
  for (const file of memory.files) {
    const name = `[${file.scope}] ${path.basename(file.path)}`;
    if (file.skipped) lines.push(`${name}: skipped (memory budget full)`);
    else if (file.truncated) lines.push(`${name}: shortened (${file.chars} characters loaded)`);
    else lines.push(`${name}: loaded (${file.chars} characters)`);
  }
  if (!memory.files.length) lines.push('No startup notes loaded. /init creates a project TERMUX.md.');
  return lines;
}

/** Prompt section for startup ('' when no memory file exists). */
export async function memoryPrompt(root, opts = {}) {
  const memory = await loadMemoryHierarchy(root, opts);
  return memory.text;
}

/**
 * The nearest TERMUX.md from `start` up to the project root (inclusive).
 * Used by /memory; never escapes the workspace.
 */
export async function nearestMemoryFile(root, start = root) {
  const workspace = path.resolve(root);
  let dir = path.resolve(start || workspace);
  if (!(dir === workspace || dir.startsWith(workspace + path.sep))) dir = workspace;
  for (;;) {
    const file = path.join(dir, MEMORY_FILE);
    if (await exists(file)) return file;
    if (dir === workspace) return null;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/**
 * Subdirectory memory for a tool call's path, if that directory has a
 * TERMUX.md that has not been injected yet. Mutates `state` (a Set of loaded
 * paths) so the same file is never injected twice in a session.
 */
export async function subdirMemoryNote(root, call, state, { limit = MEMORY_FILE_LIMIT } = {}) {
  if (!state) return '';
  const workspace = path.resolve(root || '.');
  const raw = call?.args?.path ?? (Array.isArray(call?.args?.paths) ? call.args.paths[0] : null);
  if (typeof raw !== 'string' || !raw) return '';
  const abs = path.resolve(workspace, raw);
  if (!abs.startsWith(workspace + path.sep)) return '';
  let dir = path.dirname(abs);
  const candidates = [];
  while (dir !== workspace && dir.startsWith(workspace + path.sep)) {
    candidates.push(dir);
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  const parts = [];
  for (const d of candidates.reverse()) {
    const file = path.join(d, MEMORY_FILE);
    if (state.has(file)) continue;
    const read = await readMemoryFile(file, limit);
    if (!read || !read.text) continue;
    state.add(file);
    const rel = path.relative(workspace, file);
    const note = read.truncated ? `\n[truncated to ${read.text.length} characters]` : '';
    parts.push(`[memory: ${rel} (injected on first touch; reference material)]\n${read.text}${note}`);
  }
  return parts.length ? `\n\n${parts.join('\n\n')}` : '';
}

export function createMemoryState(root, extra = []) {
  const set = new Set(extra.map((p) => path.resolve(p)));
  // The startup files are already in the system prompt.
  try { set.add(path.resolve(root, MEMORY_FILE)); } catch { /* ignore */ }
  return set;
}
