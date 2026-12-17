/**
 * Per-chat manifest.txt and AGENTS.md.
 *
 * J puts a manifest (or an AGENTS.md) in a chat and it belongs to THAT
 * chat: it is standing context for the rest of the conversation, a new
 * chat starts without it, and resuming the same chat brings its own back.
 * It is never written to the workspace root unless the prompt explicitly
 * asks for the file there (the CLI handles that case separately).
 *
 * Storage: sidecar files beside the session JSONL in the sessions dir,
 *   <session-id>.manifest.txt
 *   <session-id>.AGENTS.md
 *   <session-id>.pending-chat-file   ("manifest" | "agents", set-then-paste)
 * Keyed by session id, so isolation between chats is structural: a
 * different chat has a different id and cannot see another chat's files.
 * Deleting/pruning a session deletes its sidecars (lib/sessions.mjs).
 *
 * Recognition is deliberately conservative. A chat file is recognised
 * only when the message is headed/labelled with the name and carries
 * content, is an explicit set/save instruction with content, or is the
 * pasted-file shape an @file mention expands to. Merely mentioning
 * manifest.txt or AGENTS.md inside a task sentence saves nothing.
 *
 * Recognised forms (dictation variants included: "manifest TXT",
 * "manifest text", "manifest dot txt", "agent MD", "agents MD"):
 *   manifest.txt            <- heading line, content follows
 *   manifest TXT:           <- heading line, content follows
 *   AGENTS.md               <- heading line, content follows
 *   ```manifest.txt ... ``` <- fenced block labelled with the name
 *   set manifest TXT: <content>
 *   set agent MD            <- then the NEXT message is the content
 *   save this as manifest.txt: <content>
 *   here is the manifest.txt: <content>
 *   @manifest.txt           <- expanded "File: manifest.txt" block
 * Text after a fenced block is kept as the task for the same turn.
 * A heading with unfenced content takes the rest of the message as the
 * content, so a pasted manifest is saved whole.
 */
import { constants, promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export const CHAT_FILE_LIMIT = 12_000;

export const CHAT_FILES = Object.freeze({
  manifest: Object.freeze({ kind: 'manifest', file: 'manifest.txt', sidecar: 'manifest.txt' }),
  agents: Object.freeze({ kind: 'agents', file: 'AGENTS.md', sidecar: 'AGENTS.md' }),
});

const SESSION_ID = /^[a-zA-Z0-9_-]{1,64}$/;
const PENDING_SIDECAR = 'pending-chat-file';

/* ---------- storage ---------- */

export function chatFilePath(sessionsDir, sessionId, kind) {
  if (!SESSION_ID.test(String(sessionId || ''))) return null;
  const spec = CHAT_FILES[kind];
  if (!spec) return null;
  return path.join(sessionsDir, `${sessionId}.${spec.sidecar}`);
}

function pendingPath(sessionsDir, sessionId) {
  if (!SESSION_ID.test(String(sessionId || ''))) return null;
  return path.join(sessionsDir, `${sessionId}.${PENDING_SIDECAR}`);
}

async function readBounded(file) {
  if (!file) return null;
  let handle;
  try {
    handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = await handle.stat();
    if (!stat.isFile()) return null;
    const bytes = Buffer.alloc(CHAT_FILE_LIMIT * 4 + 1);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    const text = bytes.subarray(0, bytesRead).toString('utf8').slice(0, CHAT_FILE_LIMIT).trim();
    return text || null;
  } catch (err) {
    if (['ENOENT', 'EACCES', 'EPERM', 'ELOOP', 'EISDIR'].includes(err?.code)) return null;
    throw err;
  } finally {
    if (handle) await handle.close();
  }
}

/** This chat's saved files: { manifest, agents, pending } (nulls when none). */
export async function loadChatFiles(sessionsDir, sessionId) {
  const empty = { manifest: null, agents: null, pending: null, pendingWorkspaceFile: false };
  if (!sessionId) return empty;
  const [manifest, agents, pendingRaw] = await Promise.all([
    readBounded(chatFilePath(sessionsDir, sessionId, 'manifest')),
    readBounded(chatFilePath(sessionsDir, sessionId, 'agents')),
    readBounded(pendingPath(sessionsDir, sessionId)),
  ]);
  const pendingMatch = /^(manifest|agents)(:workspace)?$/.exec(pendingRaw || '');
  return {
    manifest,
    agents,
    pending: pendingMatch ? pendingMatch[1] : null,
    pendingWorkspaceFile: Boolean(pendingMatch?.[2]),
  };
}

async function writeAtomic(file, text) {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${randomUUID()}.tmp`);
  const handle = await fs.open(tmp, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(text, 'utf8');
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
 * Save one chat file for this session only. Content is capped at
 * CHAT_FILE_LIMIT characters; the result says whether it was truncated.
 */
export async function saveChatFile(sessionsDir, sessionId, kind, content) {
  const file = chatFilePath(sessionsDir, sessionId, kind);
  if (!file) throw new Error('No saved chat to attach this file to.');
  const raw = String(content ?? '').trim();
  const truncated = raw.length > CHAT_FILE_LIMIT;
  const text = truncated ? raw.slice(0, CHAT_FILE_LIMIT).trim() : raw;
  if (!text) throw new Error('Nothing to save: the content was empty.');
  await writeAtomic(file, text + '\n');
  return { kind, file: CHAT_FILES[kind].file, chars: text.length, truncated, text };
}

/** Remove one chat file for this session only. True when one existed. */
export async function clearChatFile(sessionsDir, sessionId, kind) {
  const file = chatFilePath(sessionsDir, sessionId, kind);
  if (!file) return false;
  try {
    await fs.unlink(file);
    return true;
  } catch (err) {
    if (err?.code === 'ENOENT') return false;
    throw err;
  }
}

export async function savePendingChatFile(sessionsDir, sessionId, kind, { workspaceFile = false } = {}) {
  const file = pendingPath(sessionsDir, sessionId);
  if (!file || !CHAT_FILES[kind]) return false;
  await writeAtomic(file, kind + (workspaceFile ? ':workspace' : '') + '\n');
  return true;
}

export async function clearPendingChatFile(sessionsDir, sessionId) {
  const file = pendingPath(sessionsDir, sessionId);
  if (!file) return false;
  try {
    await fs.unlink(file);
    return true;
  } catch (err) {
    if (err?.code === 'ENOENT') return false;
    throw err;
  }
}

/** Fork: the fork is a continuation of the same conversation, so it
 *  starts with copies of the source chat's files and then diverges. */
export async function copyChatFiles(sessionsDir, fromId, toId) {
  const files = await loadChatFiles(sessionsDir, fromId);
  for (const kind of ['manifest', 'agents']) {
    if (files[kind]) await saveChatFile(sessionsDir, toId, kind, files[kind]);
  }
  if (files.pending) await savePendingChatFile(sessionsDir, toId, files.pending, { workspaceFile: files.pendingWorkspaceFile });
  return files;
}

/** Session deletion takes its chat files with it. */
export async function deleteChatFiles(sessionsDir, sessionId) {
  await Promise.all([
    clearChatFile(sessionsDir, sessionId, 'manifest').catch(() => false),
    clearChatFile(sessionsDir, sessionId, 'agents').catch(() => false),
    clearPendingChatFile(sessionsDir, sessionId).catch(() => false),
  ]);
}

/* ---------- prompt section ---------- */

const SECTION_START = '<!-- termux-code:chat-files:start -->';
const SECTION_END = '<!-- termux-code:chat-files:end -->';

/**
 * Standing-context section for the system prompt ('' when this chat has
 * neither file). Precedence, plainly: the workspace AGENTS.md still
 * loads as the project brief; this chat's AGENTS.md layers after it and
 * wins where they conflict, for this chat only. This chat's
 * manifest.txt is the spec/standing context for this chat; a workspace
 * manifest.txt is not auto-loaded and is not touched.
 */
export function chatFilesNote(files) {
  const parts = [];
  if (files?.manifest) {
    parts.push(
      `## This chat's manifest.txt (saved for this chat only)\n` +
      'Standing context/spec for this conversation. Follow it for the rest of this chat. ' +
      'It does not carry into a new chat, and it is not the workspace manifest.txt file; ' +
      'do not write it to the workspace unless the user asks for the file there.\n\n' +
      files.manifest
    );
  }
  if (files?.agents) {
    parts.push(
      `## This chat's AGENTS.md (saved for this chat only)\n` +
      'Standing instructions for this conversation. The workspace AGENTS.md (project brief above) ' +
      'still applies; where the two conflict, this chat\'s AGENTS.md wins for this chat only. ' +
      'It does not carry into a new chat, and it is not the workspace AGENTS.md file; ' +
      'do not write it to the workspace unless the user asks for the file there.\n\n' +
      files.agents
    );
  }
  if (!parts.length) return '';
  return `\n\n${SECTION_START}\n${parts.join('\n\n')}\n${SECTION_END}`;
}

/** Replace the chat-files section in a system prompt, never duplicate it. */
export function withChatFiles(system, files) {
  const base = String(system ?? '').replace(
    new RegExp(`\\n\\n${SECTION_START.replace(/[.*+?^${'{}'}()|[\\]\\\\]/g, '\\$&')}\\n[\\s\\S]*?\\n${SECTION_END.replace(/[.*+?^${'{}'}()|[\\]\\\\]/g, '\\$&')}`, 'g'),
    '',
  );
  const note = chatFilesNote(files);
  return note ? base + note : base;
}

/** One plain status line per file, for /status and /context. */
export function chatFileStatusLines(files) {
  const line = (kind) => {
    const text = files?.[kind];
    const name = CHAT_FILES[kind].file;
    return text
      ? `${name}: saved for this chat (${text.length} chars)`
      : `${name}: none for this chat`;
  };
  const lines = [line('manifest'), line('agents')];
  if (files?.pending) {
    lines.push(`waiting for the ${CHAT_FILES[files.pending].file} content: paste it as the next message`);
  }
  return lines;
}

/* ---------- recognition ---------- */

// Name spellings, longest first so "manifest dot txt" wins over "manifest".
// Non-capturing on purpose: this source is embedded in larger patterns and
// named/capturing groups would shift every outer capture index.
const NAME_SRC = String.raw`(?:manifest(?:\.txt|\s+dot\s+txt|\s+txt|\s+text)|agents?(?:\.md|\s+dot\s+md|\s+md))`;

function kindFromName(name) {
  const text = String(name ?? '').trim().replace(/^\.\//, '');
  if (/^manifest\b/i.test(text) || /^manifest\./i.test(text)) return 'manifest';
  if (/^agents?\b/i.test(text) || /^agents?\./i.test(text)) return 'agents';
  return null;
}

/** Strip one surrounding fenced block, returning { content, rest }. */
function unfence(text) {
  const src = String(text ?? '');
  const m = src.match(/^\s*```[^\n]*\n([\s\S]*?)\n?```[ \t]*\n?([\s\S]*)$/);
  if (!m) return { content: src.trim(), rest: '' };
  return { content: m[1].trim(), rest: m[2].trim() };
}

const FILLER_REST = /^(?:use (?:this|it)(?: for this chat)?|for this chat|here (?:it )?is|this is (?:it|the one)|thanks|thank you)[.!]?$/i;

function cleanRest(rest) {
  const lines = String(rest ?? '').split('\n');
  while (lines.length && (!lines[0].trim() || FILLER_REST.test(lines[0].trim()))) lines.shift();
  while (lines.length && (!lines.at(-1).trim() || FILLER_REST.test(lines.at(-1).trim()))) lines.pop();
  const text = lines.join('\n').trim();
  return FILLER_REST.test(text) ? '' : text;
}

function makeSet(kind, content, { rest = '', workspaceFile = false, via = '' } = {}) {
  const text = String(content ?? '').trim();
  if (!text) return null;
  return { kind, content: text, rest: cleanRest(rest), workspaceFile, via };
}

/**
 * Parse a user message for chat-file intent. Returns null for an
 * ordinary message (including a passing mention of either filename),
 * or one of:
 *   { type: 'set', sets: [{ kind, content, workspaceFile, via }], rest }
 *   { type: 'pending', kind }        set named, content comes next message
 *   { type: 'show', kind }           "show manifest TXT"
 *   { type: 'clear', kind }          "clear agent MD"
 *   { type: 'cancel-pending' }       only when a pending set is open
 * `rest` is task text from the same message to run after saving.
 */
export function parseChatFileInput(input, { pending = null, pendingWorkspaceFile = false } = {}) {
  const src = String(input ?? '');
  const trimmed = src.trim();
  if (!trimmed) return null;

  // An open set-then-paste: the next ordinary message IS the content.
  // A slash command or a fresh set instruction cancels/replaces it
  // (handled by the caller seeing those shapes first), and a plain
  // cancel word drops it.
  if (pending && CHAT_FILES[pending]) {
    if (/^(?:cancel|never ?mind|forget it|no|stop)[.!]?$/i.test(trimmed)) {
      return { type: 'cancel-pending', kind: pending };
    }
    // Shapes with their own meaning below (bare name, show/clear, a set
    // command, a labelled/@file block, a slash command) are not paste
    // content; they replace or cancel the pending set instead.
    const ownShape =
      trimmed.startsWith('/') ||
      looksLikeSetCommand(trimmed) ||
      new RegExp(String.raw`^#{0,3}\s*(?:\./)?(?:${NAME_SRC})\s*:?[.!]?$`, 'i').test(trimmed) ||
      new RegExp(String.raw`^(?:show|clear|remove|delete)\s+(?:the\s+|my\s+)?(?:chat\s+)?(?:${NAME_SRC})[.!]?$`, 'i').test(trimmed) ||
      /^file:\s/i.test(trimmed) ||
      Boolean(matchLabelledFences(src));
    if (!ownShape) {
      const { content, rest } = unfence(trimmed);
      const set = makeSet(pending, content, { rest, workspaceFile: pendingWorkspaceFile, via: 'set-then-paste' });
      if (set) return { type: 'set', sets: [set], rest: set.rest };
    }
  }

  // The name alone as the whole message ("manifest TXT"): paste next.
  const bare = trimmed.match(new RegExp(String.raw`^#{0,3}\s*(?:\./)?(${NAME_SRC})\s*:?[.!]?$`, 'i'));
  if (bare) {
    const kind = kindFromName(bare[1]);
    if (kind) return { type: 'pending', kind, workspaceFile: false };
  }

  // "show manifest TXT" / "clear agent MD" as the whole message.
  const showClear = trimmed.match(
    new RegExp(String.raw`^(show|clear|remove|delete)\s+(?:the\s+|my\s+)?(?:chat\s+)?(${NAME_SRC})[.!]?$`, 'i'),
  );
  if (showClear) {
    const kind = kindFromName(showClear[2]);
    if (kind) return { type: showClear[1].toLowerCase() === 'show' ? 'show' : 'clear', kind };
  }

  // Explicit set/save, anchored at the start (dictation-friendly):
  //   set manifest TXT: <content>   set agent MD   (content next message)
  //   save this as manifest.txt: <content>
  //   write this to ./manifest.txt in the workspace: <content>
  const setMatch = matchSetCommand(trimmed);
  if (setMatch) {
    const { kind, tail, workspaceFile } = setMatch;
    if (!tail.trim() || /^[\s.:=]+$/.test(tail) || /^(?:please|thanks|thank you)[.!]?$/i.test(tail.trim())) {
      return { type: 'pending', kind, workspaceFile };
    }
    const { content, rest } = unfence(tail);
    const set = makeSet(kind, content, { rest, workspaceFile, via: 'set' });
    if (set) return { type: 'set', sets: [set], rest: set.rest };
    return { type: 'pending', kind, workspaceFile };
  }

  // Labelled fenced blocks anywhere in the message, one per kind:
  //   manifest.txt:\n```...```   or   ```manifest.txt ... ```
  //   File: manifest.txt\n```...```  (the @file mention expansion)
  const fenced = matchLabelledFences(src);
  if (fenced) return fenced;

  // Headed content: the first line is just the name (optional markdown
  // heading marks / colon), the rest of the message is the content.
  // No "set" needed: "manifest TXT\n<content>" saves as-is.
  const headed = trimmed.match(
    new RegExp(String.raw`^#{0,3}\s*(?:\./)?(${NAME_SRC})\s*:?[ \t]*\n([\s\S]+)$`, 'i'),
  );
  if (headed) {
    const kind = kindFromName(headed[1]);
    const { content, rest } = unfence(headed[2]);
    const set = kind && makeSet(kind, content, { rest, via: 'headed' });
    if (set) return { type: 'set', sets: [set], rest: set.rest };
  }

  // "here is the manifest.txt:" / "this is my agent MD:" + content.
  const hereIs = trimmed.match(
    new RegExp(
      String.raw`^(?:here(?:'s| is)|this is)\s+(?:the\s+|my\s+)?(${NAME_SRC})\s*:\s*\n?([\s\S]+)$`,
      'i',
    ),
  );
  if (hereIs) {
    const kind = kindFromName(hereIs[1]);
    const { content, rest } = unfence(hereIs[2]);
    const set = kind && makeSet(kind, content, { rest, via: 'here-is' });
    if (set) return { type: 'set', sets: [set], rest: set.rest };
  }

  return null;
}

function looksLikeSetCommand(trimmed) {
  return Boolean(matchSetCommand(trimmed));
}

function matchSetCommand(trimmed) {
  // set [the|my] NAME [in the workspace|as a file here] [:|to|=] <content>
  let m = trimmed.match(
    new RegExp(
      String.raw`^(?:please\s+|can you\s+|could you\s+)?set\s+(?:the\s+|my\s+)?(${NAME_SRC})\b` +
      String.raw`(\s+(?:in|to)\s+(?:the\s+)?(?:workspace|repo|project|folder|here)\b|\s+as\s+a\s+file(?:\s+here)?\b)?` +
      String.raw`\s*(?::|=|to\b)?[ \t]*\n?([\s\S]*)$`,
      'i',
    ),
  );
  if (m) {
    const kind = kindFromName(m[1]);
    if (kind) return { kind, tail: m[3] ?? '', workspaceFile: Boolean(m[2]) };
  }
  // save/use/treat/keep this as [the] NAME [:] <content>
  m = trimmed.match(
    new RegExp(
      String.raw`^(?:please\s+)?(?:save|use|treat|keep)\s+this\s+as\s+(?:the\s+|my\s+)?(${NAME_SRC})\b` +
      String.raw`(\s+(?:in|to)\s+(?:the\s+)?(?:workspace|repo|project|folder|here)\b)?` +
      String.raw`\s*(?::|=)?[ \t]*\n?([\s\S]*)$`,
      'i',
    ),
  );
  if (m) {
    const kind = kindFromName(m[1]);
    if (kind) return { kind, tail: m[3] ?? '', workspaceFile: Boolean(m[2]) };
  }
  // write/save/put/create this to|as|in ./NAME in the workspace|here [:] <content>
  // The workspace marker is required: without it this is the per-chat save
  // above, and the workspace file is never touched by accident.
  m = trimmed.match(
    new RegExp(
      String.raw`^(?:please\s+)?(?:write|save|put|create)\s+(?:this\s+)?(?:to|as|in)\s+(?:\./)?(${NAME_SRC})\b` +
      String.raw`\s+(?:in\s+(?:the\s+)?(?:workspace|repo|project|folder)|here)\b\s*(?::|=)?[ \t]*\n?([\s\S]*)$`,
      'i',
    ),
  );
  if (m) {
    const kind = kindFromName(m[1]);
    if (kind) return { kind, tail: m[2] ?? '', workspaceFile: true };
  }
  return null;
}

function matchLabelledFences(src) {
  const sets = [];
  const seen = new Set();
  let rest = src;
  // File: NAME / NAME: label line, then a fenced block.
  const labelRe = new RegExp(
    String.raw`^[ \t]*(?:file:\s*)?(?:\./)?(${NAME_SRC})[ \t]*:?[ \t]*\n` +
    String.raw`[ \t]*\`\`\`[^\n]*\n([\s\S]*?)\n?\`\`\`[ \t]*$`,
    'gim',
  );
  rest = rest.replace(labelRe, (whole, name, body) => {
    const kind = kindFromName(name);
    if (!kind || seen.has(kind)) return whole;
    const set = makeSet(kind, body, { via: 'labelled-block' });
    if (!set) return whole;
    seen.add(kind);
    sets.push(set);
    return '';
  });
  // Fence whose info string names the file: ```manifest.txt / ```file=AGENTS.md
  const fenceRe = /^[ \t]*```[ \t]*(?:file=)?([^\s`]+)[ \t]*\n([\s\S]*?)\n?```[ \t]*$/gim;
  rest = rest.replace(fenceRe, (whole, info, body) => {
    const nameMatch = String(info).match(new RegExp(`^(?:\\./)?(${NAME_SRC})$`, 'i'));
    const kind = nameMatch && kindFromName(nameMatch[1]);
    if (!kind || seen.has(kind)) return whole;
    const set = makeSet(kind, body, { via: 'labelled-block' });
    if (!set) return whole;
    seen.add(kind);
    sets.push(set);
    return '';
  });
  if (!sets.length) return null;
  // The @file expansion appends a default "explain" request; that is a
  // task to run, not filler, so it survives as rest.
  return { type: 'set', sets, rest: cleanRest(rest) };
}
