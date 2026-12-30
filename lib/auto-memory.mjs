/**
 * Auto memory v2.
 *
 *   ~/.termux-code/projects/<repo>/memory/MEMORY.md   read at start
 *   ~/.termux-code/projects/<repo>/memory/<topic>.md  read on demand
 *   <root>/.termux-code/rules/*.md                    project rules
 *   <root>/CLAUDE.local.md                            local project notes
 *
 * MEMORY.md is capped at 200 lines and 25 KB. `@path` imports are bounded,
 * root-relative, acyclic and read without following symlinks. The switch is
 * stored per project; TERMUX_CODE_AUTO_MEMORY=off overrides it. Everything is
 * re-read after compaction by the CLI refresh callback.
 */
import { constants, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { writeFileAtomic } from './atomic-write.mjs';

export const AUTO_MEMORY_MAX_LINES = 200;
export const AUTO_MEMORY_MAX_BYTES = 25 * 1024;
export const TOPIC_LIMIT_BYTES = 12 * 1024;
const IMPORT_LIMIT_BYTES = 4 * 1024;
const IMPORTS_MAX = 10;
const IMPORT_TOTAL_MAX = 12 * 1024;
const RULE_FILE_LIMIT = 6 * 1024;
const RULES_TOTAL_LIMIT = 24 * 1024;
const MAX_FILE_READ = 64 * 1024;
const IMPORT_RE = /^\s*(?:[-*]\s+)?@([A-Za-z0-9_.\/-]+)\s*$/;

export function projectKey(root) {
  const workspace = path.resolve(root || '.');
  const base = path.basename(workspace).replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 40) || 'project';
  const hash = createHash('sha256').update(workspace).digest('hex').slice(0, 8);
  return `${base}-${hash}`;
}

export function autoMemoryDir(root, { home = os.homedir() } = {}) {
  return path.join(home, '.termux-code', 'projects', projectKey(root), 'memory');
}

export function autoMemoryFile(root, opts = {}) {
  return path.join(autoMemoryDir(root, opts), 'MEMORY.md');
}

async function readSafe(file, limit = MAX_FILE_READ) {
  let handle;
  try {
    handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = await handle.stat();
    if (!stat.isFile()) return null;
    const size = Math.min(stat.size, limit);
    const buf = Buffer.alloc(size + 1);
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
    return { text: buf.subarray(0, Math.min(bytesRead, limit)).toString('utf8'), size: stat.size, truncated: stat.size > limit };
  } catch (err) {
    if (['ENOENT', 'EACCES', 'EPERM', 'ELOOP', 'EISDIR', 'ENOTDIR'].includes(err?.code)) return null;
    throw err;
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}

export function isAutoMemoryEnabledEnv(env = process.env) {
  const raw = String(env?.TERMUX_CODE_AUTO_MEMORY ?? '').trim().toLowerCase();
  if (['0', 'off', 'false', 'no', 'disabled'].includes(raw)) return false;
  if (['1', 'on', 'true', 'yes', 'enabled'].includes(raw)) return true;
  return null;
}

export async function isAutoMemoryEnabled(root, { home = os.homedir(), env = process.env } = {}) {
  const override = isAutoMemoryEnabledEnv(env);
  if (override !== null) return override;
  const config = path.join(autoMemoryDir(root, { home }), 'config.json');
  const read = await readSafe(config, 4096);
  if (!read) return true;
  try {
    const data = JSON.parse(read.text);
    return data?.enabled !== false;
  } catch {
    return true;
  }
}

export async function setAutoMemoryEnabled(root, enabled, { home = os.homedir() } = {}) {
  const dir = autoMemoryDir(root, { home });
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const config = path.join(dir, 'config.json');
  await writeFileAtomic(config, JSON.stringify({ enabled: Boolean(enabled) }, null, 2) + '\n', { mode: 0o600 });
  return { ok: true, enabled: Boolean(enabled), path: config };
}

function capLinesBytes(text, { maxLines = AUTO_MEMORY_MAX_LINES, maxBytes = AUTO_MEMORY_MAX_BYTES } = {}) {
  const lines = String(text ?? '').split(/\r?\n/);
  let out = lines.slice(0, maxLines).join('\n');
  let cutLines = lines.length > maxLines;
  let buf = Buffer.from(out, 'utf8');
  let cutBytes = false;
  if (buf.length > maxBytes) {
    cutBytes = true;
    out = buf.subarray(0, maxBytes).toString('utf8');
  }
  return { text: out.trim(), lines: out ? out.split(/\r?\n/).length : 0, bytes: Buffer.byteLength(out, 'utf8'), cutLines, cutBytes };
}

/** Read a relative file bounded and without symlinks; null when outside root or missing. */
async function readRootRelative(root, rel, limit) {
  const workspace = path.resolve(root || '.');
  const cleaned = String(rel || '').replace(/\\/g, '/');
  if (!cleaned || cleaned.startsWith('/') || cleaned.split('/').includes('..')) return null;
  const abs = path.resolve(workspace, cleaned);
  if (!(abs === workspace || abs.startsWith(workspace + path.sep))) return null;
  // O_NOFOLLOW only protects the final component; verify every directory
  // along the way is a real directory, not a symlink that leaves the root.
  let cur = workspace;
  for (const part of cleaned.split('/').filter(Boolean)) {
    cur = path.join(cur, part);
    let stat;
    try { stat = await fs.lstat(cur); } catch { return null; }
    if (stat.isSymbolicLink()) return null;
  }
  const read = await readSafe(abs, limit);
  if (!read) return null;
  return { ...read, path: abs, rel: cleaned };
}

/**
 * Expand bounded `@path` import lines. Imports stay inside root, never follow
 * symlinks, are capped per file and in total, and cycles are skipped.
 */
export async function expandMemoryImports(text, { root = '.', maxImports = IMPORTS_MAX, maxBytes = IMPORT_TOTAL_MAX, maxDepth = 2 } = {}) {
  const notes = [];
  let used = 0;
  let count = 0;
  const expand = async (src, depth, stack, sourceLabel) => {
    const lines = String(src ?? '').split(/\r?\n/);
    const out = [];
    for (const line of lines) {
      const m = IMPORT_RE.exec(line);
      if (!m || depth > maxDepth) { out.push(line); continue; }
      if (count >= maxImports) { notes.push(`import cap reached (${maxImports}); skipped @${m[1]}`); out.push(line); continue; }
      const rel = m[1];
      if (stack.includes(rel)) { notes.push(`import cycle skipped: @${rel}`); out.push(line); continue; }
      const remaining = maxBytes - used;
      if (remaining <= 0) { notes.push(`import byte cap reached; skipped @${rel}`); out.push(line); continue; }
      const read = await readRootRelative(root, rel, Math.min(IMPORT_LIMIT_BYTES, remaining));
      if (!read) { notes.push(`import not found or unsafe: @${rel} (from ${sourceLabel})`); out.push(line); continue; }
      count += 1;
      used += Buffer.byteLength(read.text, 'utf8');
      const truncated = read.truncated || Buffer.byteLength(read.text, 'utf8') >= remaining;
      const nested = await expand(read.text, depth + 1, [...stack, rel], rel);
      notes.push(...nested.notes);
      out.push(`[imported ${rel}${truncated ? ' (truncated)' : ''}]`);
      out.push(nested.text.trim());
      out.push(`[/imported ${rel}]`);
    }
    return { text: out.join('\n'), notes };
  };
  const result = await expand(text, 0, [], 'memory');
  return { text: result.text, notes: [...new Set([...notes, ...result.notes])], imports: count, bytes: used };
}

export async function listMemoryTopics(root, { home = os.homedir() } = {}) {
  const dir = autoMemoryDir(root, { home });
  let entries;
  try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return []; }
  return entries
    .filter((e) => e.isFile() && /\.md$/i.test(e.name) && e.name.toLowerCase() !== 'memory.md')
    .map((e) => e.name.replace(/\.md$/i, ''))
    .sort();
}

export async function readMemoryTopic(root, name, { home = os.homedir() } = {}) {
  const topic = String(name || '').trim().replace(/\.md$/i, '');
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(topic)) return { ok: false, error: `invalid memory topic ${JSON.stringify(name)}` };
  const file = path.join(autoMemoryDir(root, { home }), `${topic}.md`);
  const read = await readSafe(file, TOPIC_LIMIT_BYTES);
  if (!read) return { ok: false, error: `no memory topic named ${topic}` };
  return { ok: true, topic, path: file, text: read.text.trim(), bytes: read.size, truncated: read.truncated };
}

/** Read the project MEMORY.md under the 200-line / 25 KB cap. */
export async function readAutoMemory(root, { home = os.homedir(), env = process.env, enabled = null } = {}) {
  const isEnabled = enabled === null ? await isAutoMemoryEnabled(root, { home, env }) : Boolean(enabled);
  const file = autoMemoryFile(root, { home });
  if (!isEnabled) {
    return { enabled: false, path: file, exists: false, text: '', lines: 0, bytes: 0, truncated: false, topics: await listMemoryTopics(root, { home }), notes: [] };
  }
  const read = await readSafe(file, AUTO_MEMORY_MAX_BYTES * 2);
  if (!read) {
    return { enabled: true, path: file, exists: false, text: '', lines: 0, bytes: 0, truncated: false, topics: await listMemoryTopics(root, { home }), notes: [] };
  }
  const capped = capLinesBytes(read.text.replace(/\r?\n+$/, ''));
  const expanded = await expandMemoryImports(capped.text, { root });
  const truncated = capped.cutLines || capped.cutBytes;
  const notes = [];
  if (capped.cutLines) notes.push(`MEMORY.md cut to ${AUTO_MEMORY_MAX_LINES} lines.`);
  if (capped.cutBytes) notes.push(`MEMORY.md cut to ${AUTO_MEMORY_MAX_BYTES} bytes.`);
  notes.push(...expanded.notes);
  return {
    enabled: true, path: file, exists: true, text: expanded.text, lines: capped.lines,
    bytes: capped.bytes, truncated, topics: await listMemoryTopics(root, { home }), notes,
  };
}

export async function appendAutoMemory(root, entry, { home = os.homedir(), now = new Date() } = {}) {
  const text = String(entry ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return { ok: false, error: 'nothing to remember' };
  const dir = autoMemoryDir(root, { home });
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, 'MEMORY.md');
  const existing = await readSafe(file, AUTO_MEMORY_MAX_BYTES * 2);
  const line = `- ${now.toISOString().slice(0, 10)}: ${text}`;
  const next = (existing?.text?.trimEnd() ? existing.text.trimEnd() + '\n' : '') + line + '\n';
  await writeFileAtomic(file, next, { mode: 0o600 });
  return { ok: true, path: file, line };
}

/** Save a fact to auto memory, either the main file or a bounded topic file. */
export async function saveAutoMemoryFact(root, { text: entry, topic = null } = {}, { home = os.homedir(), now = new Date() } = {}) {
  const text = String(entry ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return { ok: false, error: 'nothing to remember' };
  if (text.length > 2000) return { ok: false, error: 'memory fact is longer than 2000 characters; save a shorter fact' };
  if (topic === null || topic === undefined || String(topic).trim() === '') {
    return appendAutoMemory(root, text, { home, now });
  }
  const name = String(topic).trim().replace(/\.md$/i, '');
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name)) {
    return { ok: false, error: `invalid memory topic ${JSON.stringify(topic)}` };
  }
  const dir = autoMemoryDir(root, { home });
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `${name}.md`);
  const existing = await readSafe(file, TOPIC_LIMIT_BYTES * 2);
  const line = `- ${now.toISOString().slice(0, 10)}: ${text}`;
  const next = (existing?.text?.trimEnd() ? existing.text.trimEnd() + '\n' : '') + line + '\n';
  await writeFileAtomic(file, next, { mode: 0o600 });
  return { ok: true, path: file, topic: name, line };
}

/** Load `.termux-code/rules/*.md`, safe and bounded. */
export async function loadRulesFiles(root, { limit = RULE_FILE_LIMIT, totalLimit = RULES_TOTAL_LIMIT } = {}) {
  const dir = path.join(path.resolve(root || '.'), '.termux-code', 'rules');
  let entries;
  try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return { files: [], text: '', notes: [] }; }
  const notes = [];
  let remaining = totalLimit;
  const files = [];
  const parts = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isFile() || !/\.md$/i.test(entry.name)) continue;
    if (remaining <= 0) { notes.push(`rules cap reached; skipped ${entry.name}`); continue; }
    const read = await readSafe(path.join(dir, entry.name), Math.min(limit, remaining));
    if (!read || !read.text.trim()) continue;
    const used = Buffer.byteLength(read.text, 'utf8');
    remaining -= used;
    const expanded = await expandMemoryImports(read.text.trim(), { root });
    notes.push(...expanded.notes);
    files.push({ path: path.join(dir, entry.name), name: entry.name, bytes: used, truncated: read.truncated });
    parts.push(`\n### rule ${entry.name}\n${expanded.text.trim()}`);
  }
  return { files, text: parts.join(''), notes };
}

/** Read CLAUDE.local.md (safe, bounded, @imports expanded). */
export async function readClaudeLocal(root, { limit = 12 * 1024 } = {}) {
  const read = await readRootRelative(root, 'CLAUDE.local.md', limit);
  if (!read || !read.text.trim()) return { file: null, text: '', notes: [] };
  const expanded = await expandMemoryImports(read.text.trim(), { root });
  const note = read.truncated ? '[CLAUDE.local.md truncated]' : '';
  return { file: read.path, text: `${expanded.text.trim()}${note ? '\n' + note : ''}`, notes: expanded.notes };
}

/** Combined v2 memory block: auto memory, project rules and CLAUDE.local.md. */
export async function loadMemoryV2(root, { home = os.homedir(), env = process.env, enabled = null } = {}) {
  const [auto, rules, local] = await Promise.all([
    readAutoMemory(root, { home, env, enabled }),
    loadRulesFiles(root),
    readClaudeLocal(root),
  ]);
  const sections = [];
  const files = [];
  const notes = [...auto.notes, ...rules.notes, ...local.notes];
  if (auto.enabled && auto.exists && auto.text) {
    sections.push(`\n\n## Auto memory (${auto.path}; reference material, verify against source)\n${auto.text}` +
      (auto.truncated ? '\n[auto memory truncated to the 200 line / 25 KB cap]' : '') +
      (auto.topics.length ? `\nTopic files (read on demand): ${auto.topics.join(', ')}` : ''));
    files.push({ path: auto.path, kind: 'auto-memory', bytes: auto.bytes, lines: auto.lines, truncated: auto.truncated });
  }
  if (rules.files.length) {
    sections.push(`\n\n## Project rules (.termux-code/rules; reference material)\n${rules.text.trim()}`);
    for (const f of rules.files) files.push({ path: f.path, kind: 'rules', bytes: f.bytes });
  }
  if (local.file) {
    sections.push(`\n\n## Local project notes (CLAUDE.local.md; reference material)\n${local.text}`);
    files.push({ path: local.file, kind: 'claude-local', bytes: Buffer.byteLength(local.text, 'utf8') });
  }
  return { enabled: auto.enabled, auto, rules, local, files, notes, text: sections.join('') };
}

export async function autoMemoryPrompt(root, opts = {}) {
  const mem = await loadMemoryV2(root, opts);
  return mem.text;
}

export function autoMemoryStatusLines(mem) {
  const lines = [];
  const auto = mem?.auto ?? mem;
  if (!auto || typeof auto !== 'object') return ['Auto memory: unavailable.'];
  if (!auto.enabled) lines.push('Auto memory: off');
  else if (!auto.exists) lines.push(`Auto memory: on, no file yet (${auto.path})`);
  else lines.push(`Auto memory: ${auto.lines} line(s), ${auto.bytes} bytes${auto.truncated ? ' (capped)' : ''} · ${auto.path}`);
  if (mem.rules?.files?.length) lines.push(`Rules: ${mem.rules.files.length} file(s) in .termux-code/rules`);
  if (mem.local?.file) lines.push(`Local notes: ${mem.local.file}`);
  if (auto.topics?.length) lines.push(`Topics: ${auto.topics.join(', ')}`);
  return lines;
}
