/**
 * Multi-session conversation persistence for termux-code.
 *
 * /clear used to throw the whole conversation away. This module keeps every
 * session on disk as JSONL under ~/.termux-code/sessions/, so the CLI can
 * resume, list, rename, delete and export past conversations.
 *
 * File layout per session <id>.jsonl:
 *   line 1: {"type":"meta","id","title","created","updated"}
 *   rest:   {"type":"msg","role","content",...} — one message per line
 *
 * JSONL means a corrupt line can't take the whole session with it: bad lines
 * are skipped on load, good ones survive. Messages are written with an
 * atomic rename so a killed process can't leave a half-written file.
 *
 * Tool-result messages can get large; append() compacts a session when it
 * passes MAX_MESSAGES by dropping the oldest messages and leaving a short
 * placeholder note, keeping the most recent turns intact. This is lossy on
 * purpose — the alternative is unbounded disk growth on a phone.
 */

import { constants, promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { isOrphanedStart } from './history.mjs';
import { workspaceFromProjectInstructions } from './project-context.mjs';
import { restoreTodos } from './todo.mjs';
import { deleteChatFiles } from './chat-files.mjs';
import { redactDeep, redactAllSecrets } from './secret-guard.mjs';
import { withFileLock } from './file-lock.mjs';

const META_TYPE = 'meta';
const MSG_TYPE = 'msg';
const MAX_MESSAGES = 400; // compact above this many messages
const KEEP_RECENT = 200; // keep this many after compaction
const SESSION_ID = /^[a-zA-Z0-9_-]{1,64}$/;
const READ_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const MAX_ARCHIVE_ENTRIES = 512;
const MAX_ARCHIVE_TRANSCRIPTS = 32;
const MAX_ARCHIVE_SESSIONS = 6;
const MAX_ARCHIVE_BYTES = 256 * 1024;
const MAX_META_BYTES = 32 * 1024;
const MAX_LEGACY_SYSTEM_BYTES = 48 * 1024;

/**
 * Numbered view of a session list. `split N` sessions keep their own number
 * N (what /split and /split list call them); other sessions take the free
 * numbers in list order so /sessions and /session N always agree.
 */
export function numberedSessions(sessions = []) {
  const list = Array.isArray(sessions) ? sessions : [];
  const used = new Set();
  const explicit = new Map();
  for (const s of list) {
    const m = /^\s*split\s+(\d+)\b/i.exec(String(s?.title ?? ''));
    if (!m) continue;
    const n = Number(m[1]);
    if (Number.isInteger(n) && n > 0 && !used.has(n)) {
      used.add(n);
      explicit.set(s, n);
    }
  }
  let next = 1;
  return list.map((session) => {
    if (explicit.has(session)) return { session, number: explicit.get(session) };
    while (used.has(next)) next += 1;
    used.add(next);
    return { session, number: next };
  });
}

export class SessionStore {
  constructor(dir, { workspace } = {}) {
    this.dir = dir;
    this.workspace = typeof workspace === 'string' && workspace ? path.resolve(workspace) : null;
  }

  sessionPath(id) {
    if (!SESSION_ID.test(id)) throw new Error('Bad session id.');
    return path.join(this.dir, `${id}.jsonl`);
  }

  async ensureDir() {
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
  }

  /** Create a session. Returns the meta record. */
  async create(title = 'untitled', id = null, workspace = null) {
    await this.ensureDir();
    const now = new Date().toISOString();
    // A caller that already named the session (one-shot --session <id>) keeps
    // its id: minting a fresh one silently dropped the requested id, so a
    // resume by that id found nothing and the run's work was orphaned.
    const wanted = typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(id) ? id : null;
    // Audit 479: the returned meta is displayed/persisted by callers;
    // a secret-shaped create title must be redacted in the return
    // value too, not only in the file _writeAll redacts.
    const meta = { id: wanted ?? randomUUID().slice(0, 8), title: redactAllSecrets(String(title ?? '')).slice(0, 80) || 'untitled', created: now, updated: now };
    const scope = this.workspace ?? (typeof workspace === 'string' && path.isAbsolute(workspace) ? path.resolve(workspace) : null);
    if (scope) meta.workspace = scope;
    await this._writeAll(meta, []);
    return meta;
  }

  async _writeAll(meta, messages) {
    const file = this.sessionPath(meta.id);
    // Audit 478: secret-shaped text never persists verbatim —
    // redact on write as well as on restore (defense in depth).
    const lines = [JSON.stringify({ type: META_TYPE, ...redactDeep(meta) })];
    for (const m of messages) lines.push(JSON.stringify({ type: MSG_TYPE, ...redactDeep(m) }));
    const tmp = path.join(this.dir, `.${meta.id}.${randomUUID()}.tmp`);
    const handle = await fs.open(tmp, 'wx', 0o600);
    try {
      try {
        await handle.writeFile(lines.join('\n') + '\n', 'utf8');
        await handle.chmod(0o600);
      } finally {
        await handle.close();
      }
      await fs.rename(tmp, file);
    } finally {
      await fs.unlink(tmp).catch(() => {});
    }
  }

  /**
   * Archive a full transcript before compaction rewrites the live history.
   * The suffix is deliberately not `.jsonl`, so list()/resume never mistake
   * an archive for a second session. Returns the archive path.
   */
  async archive(id, messages, { label = 'precompact', meta = null } = {}) {
    await this.ensureDir();
    const base = this.sessionPath(id);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const target = `${base}.${label}-${stamp}.bak`;
    const lines = [JSON.stringify({ type: META_TYPE, archived: true, ...redactDeep(meta || { id }) })];
    for (const m of messages || []) lines.push(JSON.stringify({ type: MSG_TYPE, ...redactDeep(m) }));
    await fs.writeFile(target, lines.join('\n') + '\n', { encoding: 'utf8', mode: 0o600 });
    return target;
  }

  /**
   * Load a session. Returns { meta, messages } or null when the file is
   * missing. Corrupt message lines are skipped, never fatal.
   */
  async load(id) {
    const file = this.sessionPath(id);
    let handle;
    try {
      handle = await fs.open(file, READ_FLAGS);
      if (!(await handle.stat()).isFile()) throw new Error(`Not a regular session file: ${id}`);
      return parseSessionText(id, await handle.readFile('utf8'));
    } catch (err) {
      if (err?.code === 'ENOENT') return null;
      throw err;
    } finally {
      if (handle) await handle.close();
    }
  }

  /** Append messages to a session, compacting when it grows too large. */
  async append(id, newMessages) {
    this.sessionPath(id);
    return withFileLock(path.join(this.dir, `.${id}.lock`), async () => {
      const loaded = await this.load(id);
      if (!loaded) throw new Error(`Session not found: ${id}`);
      const messages = [...loaded.messages, ...newMessages.filter(Boolean)];
      const compacted = compact(messages);
      const meta = updatedSessionMeta(loaded, this.workspace);
      await this._writeAll(meta, compacted);
      return { meta, messages: compacted };
    });
  }

  /** Replace the whole message list (used after a turn mutates in place). */
  async save(id, messages, extraMeta = {}) {
    this.sessionPath(id);
    return withFileLock(path.join(this.dir, `.${id}.lock`), async () => {
      const loaded = await this.load(id);
      if (!loaded) throw new Error(`Session not found: ${id}`);
      const meta = updatedSessionMeta(loaded, this.workspace, extraMeta);
      if (Array.isArray(meta.todos)) meta.todos = restoreTodos(meta.todos);
      await this._writeAll(meta, compact(messages));
      return meta;
    });
  }

  /** Bounded automatic lookup of other conversations from this workspace. */
  async recentWorkspaceSessions({ excludeId, workspace = this.workspace } = {}) {
    if (typeof workspace !== 'string' || !path.isAbsolute(workspace)) return [];
    const scope = path.resolve(workspace);
    const candidates = [];
    for await (const { id, file } of archiveFiles(this.dir, excludeId, MAX_ARCHIVE_ENTRIES)) {
      const stat = await fs.lstat(file).catch(() => null);
      if (stat?.isFile() && stat.size <= MAX_ARCHIVE_BYTES) candidates.push({ id, file, mtime: stat.mtimeMs });
    }
    candidates.sort((a, b) => b.mtime - a.mtime);
    const recent = [];
    const budget = { transcripts: MAX_ARCHIVE_TRANSCRIPTS };
    for (const { id, file } of candidates) {
      const session = await readWorkspaceSession(id, file, scope, budget).catch(() => null);
      if (session?.messages.some((message) => message.role === 'user' || message.role === 'assistant')) {
        recent.push(session);
        recent.sort((a, b) => String(b.meta.updated || '').localeCompare(String(a.meta.updated || '')));
        if (recent.length > MAX_ARCHIVE_SESSIONS) recent.pop();
      }
      if (budget.transcripts === 0) break;
    }
    return recent;
  }

  /** List sessions, most recently updated first. */
  async list() {
    await this.ensureDir();
    const files = await fs.readdir(this.dir);
    const out = [];
    for (const f of files) {
      if (!f.endsWith('.jsonl')) continue;
      const id = f.slice(0, -6);
      try {
        const loaded = await this.load(id);
        if (loaded) out.push({
          ...loaded.meta,
          messages: loaded.messages.length,
          turns: loaded.messages.filter((m) => m.role === 'user').length,
        });
      } catch {
        // unreadable session: report it rather than hiding it
        out.push({ id, title: '(unreadable)', created: null, updated: null, messages: 0 });
      }
    }
    out.sort((a, b) => String(b.updated || '').localeCompare(String(a.updated || '')));
    return out;
  }

  /** Local-only topic suggestions. Read bounded headers, never transcript bodies. */
  async related(query, workspace = this.workspace, excludeId = null) {
    if (typeof workspace !== 'string' || !path.isAbsolute(workspace)) return [];
    const wanted = topicWords(query);
    if (wanted.size < 2) return [];
    const scope = path.resolve(workspace);
    const candidates = [];
    for await (const { id, file } of archiveFiles(this.dir, excludeId, 128)) {
      let fd;
      try {
        fd = await fs.open(file, READ_FLAGS);
        const stat = await fd.stat();
        if (!stat.isFile()) continue;
        const { header: meta } = await readSessionHeader(fd, stat.size);
        if (meta?.workspace !== scope || typeof meta.title !== 'string' || meta.title === 'untitled') continue;
        // Audit 479: related() reads the raw header; a legacy/crafted
        // secret-shaped title must not surface in suggestions.
        const title = redactAllSecrets(meta.title).replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ' ').slice(0, 80);
        const titleWords = topicWords(title);
        const score = [...wanted].filter(w => titleWords.has(w)).length;
        if (score >= 2) candidates.push({ id, title, score, updated: typeof meta.updated === 'string' ? meta.updated : '' });
      } catch {
        // Concurrent removals and corrupt headers don't block the current chat.
      } finally {
        if (fd) await fd.close().catch(() => {});
      }
    }
    return candidates.sort((a, b) => b.score - a.score || b.updated.localeCompare(a.updated))
      .slice(0, 3).map(({ id, title }) => ({ id, title }));
  }

  async rename(id, title) {
    this.sessionPath(id);
    return withFileLock(path.join(this.dir, `.${id}.lock`), async () => {
      const loaded = await this.load(id);
      if (!loaded) throw new Error(`Session not found: ${id}`);
      // Rename must not bump `updated`: resume picks the most recently
      // updated session, so renaming an old session used to hijack the
      // next startup and bury the conversation Jay was actually in.
      const meta = { ...loaded.meta, title: redactAllSecrets(String(title ?? '')).slice(0, 80)
        || redactAllSecrets(String(loaded.meta.title ?? '')).slice(0, 80) || 'untitled' };
      await this._writeAll(meta, loaded.messages);
      return meta;
    });
  }

  /**
   * Copy a session into a new one and leave the source untouched. A fork is
   * how a branch of work starts without losing the conversation that led to
   * it: the new session gets its own JSONL, its own id and a parentId, and
   * the two evolve independently from there.
   */
  async fork(sourceId, title = null) {
    const source = await this.load(sourceId);
    if (!source) throw new Error(`Session not found: ${sourceId}`);
    await this.ensureDir();
    const now = new Date().toISOString();
    // Audit 480: the DEFAULT fork title inherits the source meta
    // title — redact + strip control/bidi in this branch too, not
    // only an explicit fork title. Load already redacts legacy
    // headers; the return value must not depend on that alone.
    const cleanTitle = (t) => redactAllSecrets(String(t ?? '')
      .replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ' ')).trim();
    const wanted = typeof title === 'string' && title.trim()
      ? cleanTitle(title).slice(0, 80)
      : `${cleanTitle(source.meta.title) || 'untitled'} (fork)`;
    const meta = {
      id: randomUUID().slice(0, 8),
      title: wanted.slice(0, 80),
      created: now,
      updated: now,
      parentId: source.meta.id,
    };
    if (Object.hasOwn(source.meta, 'workspace')) meta.workspace = source.meta.workspace;
    if (Array.isArray(source.meta.todos)) meta.todos = source.meta.todos;
    if (Array.isArray(source.meta.files)) meta.files = source.meta.files;
    if (Array.isArray(source.meta.baseline)) meta.baseline = source.meta.baseline;
    if (typeof source.meta.baseHead === 'string') meta.baseHead = source.meta.baseHead;
    await this._writeAll(meta, source.messages);
    return meta;
  }

  async delete(id) {
    try {
      await fs.unlink(this.sessionPath(id));
      // The chat's manifest.txt / AGENTS.md sidecars belong to this
      // session only; they go with it, never to another chat.
      await deleteChatFiles(this.dir, id);
      return true;
    } catch (err) {
      if (err?.code === 'ENOENT') return false;
      throw err;
    }
  }

  /**
   * Drop sessions older than maxAgeMs, but always keep at least keepN of
   * the most recent ones. Returns the number removed.
   */
  async prune({ maxAgeMs = 30 * 24 * 3600 * 1000, keepN = 20 } = {}) {
    const sessions = await this.list();
    const cutoff = Date.now() - maxAgeMs;
    let removed = 0;
    for (const [i, s] of sessions.entries()) {
      if (i < keepN) continue;
      const updated = s.updated ? Date.parse(s.updated) : 0;
      if (updated < cutoff && (await this.delete(s.id))) removed++;
    }
    return removed;
  }

  /** Newest session with at least one real (non-system) message, for resume. */
  async newestNonEmpty() {
    const sessions = await this.list();
    for (const s of sessions) {
      const loaded = await this.load(s.id);
      if (loaded && loaded.messages.some((m) => m.role !== 'system')) return loaded;
    }
    return null;
  }

  /** Export a session as a readable Markdown transcript. */
  async exportMarkdown(id) {
    const loaded = await this.load(id);
    if (!loaded) throw new Error(`Session not found: ${id}`);
    const lines = [`# ${redactAllSecrets(String(loaded.meta.title ?? 'untitled'))}`, '', `_exported ${new Date().toISOString()}_`, ''];
    for (const m of loaded.messages) {
      if (m.role === 'system') continue;
      const who = m.role === 'user' ? 'User' : m.role === 'assistant' ? 'Assistant' : m.role;
      lines.push(`## ${who}`, '');
      lines.push(renderContent(m.content));
      lines.push('');
    }
    return lines.join('\n');
  }
}

function parseSessionRecord(line) {
  try {
    const record = JSON.parse(line);
    return record && typeof record === 'object' && !Array.isArray(record) ? record : null;
  } catch {
    return null;
  }
}

function parseSessionText(id, text) {
  let meta = null;
  const messages = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const record = parseSessionRecord(line);
    if (record?.type === META_TYPE && !meta) {
      meta = {
        id,
        // Audit 478: a crafted/legacy session file must not
        // restore secret-shaped title/todos/files/messages into
        // context, screen, export or later persistence.
        title: typeof record.title === 'string' && record.title ? redactAllSecrets(record.title) : 'untitled',
        created: typeof record.created === 'string' ? record.created : null,
        updated: typeof record.updated === 'string' ? record.updated : null,
      };
      if (Object.hasOwn(record, 'workspace')) {
        meta.workspace = typeof record.workspace === 'string' && path.isAbsolute(record.workspace)
          ? record.workspace : null;
      }
      if (typeof record.parentId === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(record.parentId)) meta.parentId = record.parentId;
      if (Array.isArray(record.todos)) meta.todos = restoreTodos(redactDeep(record.todos));
      if (Array.isArray(record.files)) meta.files = record.files.filter((p) => typeof p === 'string' && p && !p.includes('\0')).map((p) => redactAllSecrets(p)).slice(0, 500);
      if (Array.isArray(record.baseline)) meta.baseline = record.baseline.filter((p) => typeof p === 'string' && p).map((p) => redactAllSecrets(p)).slice(0, 500);
      if (typeof record.baseHead === 'string' && /^[0-9a-f]{7,64}$/.test(record.baseHead)) meta.baseHead = record.baseHead;
    } else if (record?.type === MSG_TYPE) {
      const { type, ...message } = record;
      messages.push(redactDeep(message));
    }
  }
  return { meta: meta ?? { id, title: 'untitled', created: null, updated: null }, messages };
}

function recordedProjectWorkspace(messages) {
  return workspaceFromProjectInstructions(messages.find((message) => message.role === 'system')?.content);
}

function updatedSessionMeta(loaded, workspace, extraMeta = {}) {
  // Preserve monotonic updates when multiple writes share one millisecond.
  const prev = Date.parse(loaded.meta.updated || 0) || 0;
  const meta = { ...loaded.meta, ...extraMeta, updated: new Date(Math.max(Date.now(), prev + 1)).toISOString() };
  if (loaded.meta.workspace === null) {
    meta.workspace = null;
  } else if (workspace) {
    const recorded = recordedProjectWorkspace(loaded.messages);
    const previous = loaded.meta.workspace ?? recorded ?? (loaded.messages.length ? null : workspace);
    // Explicit resumes can keep talking across projects. Retain the transcript
    // but exclude those mixed sessions from automatic workspace context.
    meta.workspace = previous === workspace && (!recorded || recorded === workspace) ? workspace : null;
  }
  return meta;
}

async function* archiveFiles(dir, excludeId, maxFiles) {
  let directory;
  try {
    directory = await fs.opendir(dir);
  } catch (err) {
    if (err?.code === 'ENOENT') return;
    throw err;
  }
  let entries = 0;
  let files = 0;
  for await (const entry of directory) {
    if (++entries > MAX_ARCHIVE_ENTRIES) break;
    if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue;
    const id = entry.name.slice(0, -6);
    if (id === excludeId || !SESSION_ID.test(id)) continue;
    yield { id, file: path.join(dir, entry.name) };
    if (++files === maxFiles) break;
  }
}

async function readAtMost(handle, bytes, position = 0) {
  const buffer = Buffer.alloc(bytes);
  let used = 0;
  while (used < bytes) {
    const { bytesRead } = await handle.read(buffer, used, bytes - used, position + used);
    if (!bytesRead) break;
    used += bytesRead;
  }
  return buffer.subarray(0, used);
}

async function readSessionHeader(handle, size) {
  let prefix = await readAtMost(handle, Math.min(size, 4096));
  let end = prefix.indexOf(10);
  if (end === -1 && prefix.length < size) {
    const rest = await readAtMost(handle, Math.min(size, MAX_META_BYTES) - prefix.length, prefix.length);
    prefix = Buffer.concat([prefix, rest]);
    end = prefix.indexOf(10);
  }
  const record = end === -1 ? null : parseSessionRecord(prefix.subarray(0, end).toString('utf8'));
  return { header: record?.type === META_TYPE ? record : null, prefix, end };
}

async function readWorkspaceSession(id, file, workspace, budget) {
  const handle = await fs.open(file, READ_FLAGS);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > MAX_ARCHIVE_BYTES) return null;
    const { header, prefix, end } = await readSessionHeader(handle, stat.size);
    if (!header) return null;
    if (Object.hasOwn(header, 'workspace')) {
      if (header.workspace !== workspace) return null;
    } else {
      const systemStart = end + 1;
      let systemBytes = prefix.subarray(systemStart);
      let systemEnd = systemBytes.indexOf(10);
      if (systemEnd === -1 && prefix.length < stat.size) {
        systemBytes = await readAtMost(handle, Math.min(stat.size - systemStart, MAX_LEGACY_SYSTEM_BYTES), systemStart);
        systemEnd = systemBytes.indexOf(10);
      }
      if (systemEnd === -1) return null;
      const system = parseSessionRecord(systemBytes.subarray(0, systemEnd).toString('utf8'));
      if (system?.type !== MSG_TYPE || recordedProjectWorkspace([system]) !== workspace) return null;
    }
    budget.transcripts--;
    const bytes = await readAtMost(handle, stat.size + 1);
    if (bytes.length !== stat.size) return null;
    const session = parseSessionText(id, bytes.toString('utf8'));
    const recorded = recordedProjectWorkspace(session.messages);
    if (Object.hasOwn(session.meta, 'workspace') ? session.meta.workspace !== workspace : recorded !== workspace) return null;
    return recorded && recorded !== workspace ? null : session;
  } finally {
    await handle.close();
  }
}

const COMMON_TOPIC_WORDS = new Set(('about again also another could doing from going have help just keep latest like make more other please same should start still test than that them then there these they thing this what when where which while with work would your continue issue something next need chat tasks project code termux').split(' '));

function topicWords(value) {
  return new Set((String(value ?? '').slice(0, 1024).toLowerCase().match(/[a-z0-9][a-z0-9_-]{2,}/g) || [])
    .filter(w => !COMMON_TOPIC_WORDS.has(w) && !/^\d+$/.test(w)));
}

function renderContent(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((b) => {
        if (typeof b === 'string') return b;
        if (b?.type === 'text') return b.text;
        if (b?.type === 'tool_use') return `[tool ${b.name}] ${JSON.stringify(b.input).slice(0, 500)}`;
        if (b?.type === 'tool_result') return `[tool result] ${String(b.content).slice(0, 500)}`;
        return JSON.stringify(b).slice(0, 500);
      })
      .join('\n');
  }
  return JSON.stringify(content).slice(0, 1000);
}

/**
 * Drop old messages when a session passes MAX_MESSAGES. Keeps the system
 * prompt (index 0) and the most recent KEEP_RECENT messages; the middle
 * is dropped and replaced by a placeholder note the model can still see
 * as context. The kept window is aligned to an exchange boundary: it
 * never starts with a tool result whose assistant call was dropped,
 * because providers reject orphaned tool messages and a resumed session
 * would then fail every turn.
 */
export function compact(messages) {
  if (messages.length <= MAX_MESSAGES) return messages;
  const head = messages[0]?.role === 'system' ? [messages[0]] : [];
  const recent = messages.slice(-KEEP_RECENT);
  while (recent.length && isOrphanedStart(recent[0])) recent.shift();
  const dropped = messages.length - head.length - recent.length;
  if (dropped <= 0) return messages;
  const toolCalls = messages
    .slice(head.length, messages.length - recent.length)
    .filter((m) => m.role === 'tool' || (m.role === 'user' && Array.isArray(m.content)))
    .length;
  const note = {
    role: 'user',
    content: `[session compacted: ${dropped} older messages dropped (${toolCalls} tool exchanges). Continuing from recent context.]`,
  };
  return [...head, note, ...recent];
}

/**
 * Derive a readable title from the first user message. Falls back to the
 * model label when there is nothing to title from yet.
 */
export function deriveTitle(messages, fallback = 'untitled') {
  const first = messages.find((m) => m.role === 'user' && typeof m.content === 'string' && m.content.trim());
  if (!first) return fallback;
  const line = redactAllSecrets(first.content.trim().split('\n')[0]);
  return line.length > 60 ? line.slice(0, 57) + '...' : line;
}
