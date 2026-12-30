/**
 * Custom slash commands: Markdown prompt files invoked as `/name args`.
 *
 *   <project>/.termux-code/commands/review.md   (this project)
 *   ~/.termux-code/commands/review.md           (every project)
 *
 * A project command shadows a user command with the same name. A command may
 * not shadow a built-in; the CLI passes the built-in names in `reserved`.
 *
 * Front matter is optional and deliberately small:
 *
 *   ---
 *   description: Review the current diff
 *   argument-hint: <path>
 *   allowed-tools: read_file, grep, bash
 *   ---
 *   Review @$1 and report only real problems.
 *
 * Body substitutions:
 *   $ARGUMENTS       the raw text after the command name
 *   $1 .. $9         quote-aware argument tokens ('' when absent)
 *   !command         kept as literal text: command files are shell-free and
 *                    never execute a shell line
 *   @path            the contents of a workspace-relative file
 *
 * `allowedTools` is the parsed allow-list, or `[]` when the file did not ask
 * for one (the caller treats an empty list as "no restriction", not "none").
 *
 * Loading is total: a missing folder, an unreadable file, bad front matter or
 * an invalid name is reported in `rejected` and never throws. Expansion is
 * total too: missing files become a visible marker, never an exception.
 */
import { constants as fsConstants, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pluginCommandSources } from './plugins.mjs';

const STATE_DIR = '.termux-code';
const NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const MAX_FILE_BYTES = 100 * 1024;
const MAX_TOTAL_INCLUDE = 400 * 1024;

/* ---------- front matter ---------- */

function unquote(value) {
  const v = String(value ?? '').trim();
  if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) {
    return v.slice(1, -1);
  }
  return v;
}

/**
 * Parse the optional --- block. Returns metadata, the body without it, and an
 * `error` only when a front matter block was opened but never closed.
 */
export function parseCommandFile(text) {
  const src = String(text ?? '');
  const out = { description: '', argumentHint: '', allowedTools: [], body: src.trim() };
  if (!/^---\r?\n/.test(src)) return out;
  const close = src.indexOf('\n---', 4);
  if (close === -1) return { ...out, error: 'front matter has no closing ---' };
  const rawMeta = src.slice(src.indexOf('\n') + 1, close);
  let body = src.slice(close + 4);
  body = body.replace(/^[ \t]*\r?\n/, '').trim();
  out.body = body;

  const lines = rawMeta.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const m = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!m) continue;
    const key = m[1].toLowerCase();
    let value = m[2].trim();
    // A YAML-ish list: `allowed-tools:` then `  - read_file` lines.
    if (!value) {
      const items = [];
      while (i + 1 < lines.length && /^\s*-\s+/.test(lines[i + 1])) {
        items.push(unquote(lines[++i].replace(/^\s*-\s+/, '')));
      }
      if (items.length) value = items.join(',');
    }
    if (key === 'description') out.description = unquote(value).slice(0, 240);
    else if (key === 'argument-hint' || key === 'argument_hint' || key === 'argumenthint') {
      out.argumentHint = unquote(value).slice(0, 120);
    } else if (key === 'allowed-tools' || key === 'allowed_tools' || key === 'allowedtools') {
      out.allowedTools = String(value)
        .replace(/^\[|\]$/g, '')
        .split(/[,\s]+/)
        .map((s) => unquote(s).trim())
        .filter(Boolean)
        .slice(0, 50);
    }
  }
  return out;
}

/* ---------- loading ---------- */

async function readCommandFile(file, name, scope, reserved, commands, rejected) {
  if (!NAME_RE.test(name)) {
    rejected.push({ name, file, reason: 'invalid-name' });
    return;
  }
  if (reserved.has(name.toLowerCase())) {
    rejected.push({ name, file, reason: 'built-in' });
    return;
  }
  let raw;
  try {
    raw = await fs.readFile(file, 'utf8');
  } catch {
    rejected.push({ name, file, reason: 'unreadable' });
    return;
  }
  const parsed = parseCommandFile(raw);
  if (parsed.error) {
    rejected.push({ name, file, reason: 'front-matter' });
    return;
  }
  commands.push({
    name,
    description: parsed.description || firstProseLine(parsed.body),
    argumentHint: parsed.argumentHint,
    allowedTools: parsed.allowedTools,
    body: parsed.body,
    file,
    scope,
  });
}

async function readCommandSource(source, scope, reserved) {
  const commands = [];
  const rejected = [];
  const target = path.resolve(source);
  let stat;
  try { stat = await fs.stat(target); } catch { return { commands, rejected }; }
  if (stat.isFile()) {
    if (/\.md$/i.test(target)) {
      await readCommandFile(target, path.basename(target).replace(/\.md$/i, ''), scope, reserved, commands, rejected);
    }
    return { commands, rejected };
  }
  if (!stat.isDirectory()) return { commands, rejected };
  let entries;
  try {
    entries = await fs.readdir(target, { withFileTypes: true });
  } catch {
    return { commands, rejected };
  }
  for (const entry of entries) {
    if (!entry.isFile() || !/\.md$/i.test(entry.name)) continue;
    const name = entry.name.replace(/\.md$/i, '');
    await readCommandFile(path.join(target, entry.name), name, scope, reserved, commands, rejected);
  }
  return { commands, rejected };
}

async function readCommandDir(dir, scope, reserved) {
  return readCommandSource(dir, scope, reserved);
}

function firstProseLine(body) {
  const line = String(body ?? '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith('#') && !l.startsWith('!') && !l.startsWith('@'));
  return (line || '').slice(0, 160);
}

/**
 * Load user then project commands. Project overrides user for the same name
 * (case-insensitively); a rejected project file does not remove a valid user
 * command.
 *
 * @param {string} root workspace
 * @param {{home?:string, reserved?:string[]}} opts built-in names to reject
 * @returns {Promise<{commands:Array, rejected:Array}>}
 */
export async function loadCommands(root, { home = os.homedir(), reserved = [] } = {}) {
  const reservedSet = new Set(
    (reserved || []).map((n) => String(n).replace(/^\//, '').toLowerCase()).filter(Boolean)
  );
  const user = await readCommandDir(path.join(home, STATE_DIR, 'commands'), 'user', reservedSet);
  const project = await readCommandDir(path.join(path.resolve(root), STATE_DIR, 'commands'), 'project', reservedSet);
  const pluginResult = await pluginCommandSources(root, { home }).catch(() => ({ sources: [], warnings: [] }));
  const plugin = { commands: [], rejected: [] };
  for (const src of pluginResult.sources || []) {
    const found = await readCommandSource(src.dir, src.scope || `plugin:${src.plugin || 'plugin'}`, reservedSet);
    plugin.commands.push(...found.commands);
    plugin.rejected.push(...found.rejected);
  }

  const byName = new Map();
  const userNames = new Set(user.commands.map((c) => c.name.toLowerCase()));
  for (const c of user.commands) byName.set(c.name.toLowerCase(), c);
  // Plugins are additive: a plugin command never replaces a user or project
  // command (and built-in names were rejected above).
  for (const c of plugin.commands) {
    const key = c.name.toLowerCase();
    if (userNames.has(key)) {
      plugin.rejected.push({ name: c.name, file: c.file, reason: 'shadowed' });
      continue;
    }
    if (!byName.has(key)) byName.set(key, c);
  }
  for (const c of project.commands) byName.set(c.name.toLowerCase(), c); // project wins
  return {
    commands: [...byName.values()].sort((a, b) => a.name.localeCompare(b.name)),
    rejected: [...user.rejected, ...plugin.rejected, ...project.rejected],
    warnings: pluginResult.warnings || [],
  };
}

/* ---------- expansion ---------- */

/** Quote-aware argument split: `"two words"` is one token. */
export function tokenizeArgs(input) {
  const src = String(input ?? '');
  const tokens = [];
  let cur = '';
  let quote = null;
  let started = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else if (ch === '\\' && quote === '"' && i + 1 < src.length) {
        cur += src[++i];
      } else {
        cur += ch;
      }
      started = true;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      started = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (started) {
        tokens.push(cur);
        cur = '';
        started = false;
      }
      continue;
    }
    if (ch === '\\' && i + 1 < src.length) {
      cur += src[++i];
      started = true;
      continue;
    }
    cur += ch;
    started = true;
  }
  if (started) tokens.push(cur);
  return tokens;
}

function substitute(text, args, tokens) {
  return String(text ?? '').replace(/\$(ARGUMENTS|[1-9])(?!\d)/g, (_, key) => {
    if (key === 'ARGUMENTS') return String(args ?? '');
    return tokens[Number(key) - 1] ?? '';
  });
}

/**
 * Include a workspace-relative file. Traversal outside root, absolute paths,
 * directories and unreadable files all become markers, never exceptions.
 */
async function includeFile(rel, root, budget) {
  const cleaned = String(rel).replace(/^["'(]+|["'),.;:]+$/g, '');
  if (!cleaned) return '[missing file: ]';
  if (path.isAbsolute(cleaned)) return `[blocked path: ${cleaned}]`;
  const abs = path.resolve(root, cleaned);
  const relative = path.relative(path.resolve(root), abs);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
    return `[blocked path: ${cleaned}]`;
  }
  if (budget.remaining <= 0) return `[include limit reached: ${cleaned}]`;
  // Reject symlinks at every component, not just the final file: a symlinked
  // directory inside the workspace must not expose files outside it through
  // @path includes.
  let cur = path.resolve(root);
  let stat = null;
  for (const part of relative.split(path.sep)) {
    cur = path.join(cur, part);
    try {
      stat = await fs.lstat(cur);
    } catch {
      return `[missing file: ${cleaned}]`;
    }
    if (stat.isSymbolicLink()) return `[blocked path: ${cleaned}]`;
  }
  if (!stat?.isFile()) return `[not a file: ${cleaned}]`;
  const room = Math.min(MAX_FILE_BYTES, budget.remaining);
  let handle;
  try {
    handle = await fs.open(abs, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
    const opened = await handle.stat();
    if (!opened.isFile()) return `[not a file: ${cleaned}]`;
    const buf = Buffer.alloc(Math.max(1, Math.min(room, Math.max(1, room))));
    const { bytesRead } = await handle.read(buf, 0, room, 0);
    const text = buf.subarray(0, bytesRead).toString('utf8');
    budget.remaining -= bytesRead;
    return opened.size > room ? `${text}\n[truncated: ${cleaned}]` : text;
  } catch {
    return `[unreadable file: ${cleaned}]`;
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}

/** Clear line shown when a command file clashes with a built-in or fails to load. */
export function commandClashNote(name, clash) {
  if (!clash) return '';
  const clean = String(name ?? '').replace(/^\//, '');
  if (clash.reason === 'built-in') {
    return `The command name /${clean} is reserved by a built-in command. Rename ${clash.file} to use a different name.`;
  }
  if (clash.reason === 'shadowed') {
    return `The plugin command /${clean} (${clash.file}) was skipped because a user command already uses that name.`;
  }
  return `Command ${clash.file} could not be loaded (${clash.reason}).`;
}

/**
 * Expand a command body into the prompt sent to the model.
 *
 * Command files are shell-free: a `!` line is kept as literal text and is
 * never handed to a shell. Substitutions and `@file` includes are applied to
 * every line.
 *
 * @returns {Promise<{prompt:string, allowedTools:string[]}>}
 */
export async function expandCommand(command, args = '', { root = process.cwd() } = {}) {
  const tokens = tokenizeArgs(args);
  const lines = String(command?.body ?? '').split(/\r?\n/);
  const output = [];
  const budget = { remaining: MAX_TOTAL_INCLUDE };

  for (const line of lines) {
    let text = substitute(line, args, tokens);
    // @file includes: at the start of the line or after whitespace / '('.
    const pieces = [];
    let last = 0;
    const re = /(^|[\s(])@([^\s)]+)/g;
    let m;
    while ((m = re.exec(text)) !== null) {
      pieces.push(text.slice(last, m.index));
      pieces.push(m[1]);
      pieces.push(await includeFile(m[2], root, budget));
      last = m.index + m[0].length;
    }
    pieces.push(text.slice(last));
    text = pieces.join('');
    output.push(text);
  }

  return {
    prompt: output.join('\n').trim(),
    allowedTools: Array.isArray(command?.allowedTools) ? [...command.allowedTools] : [],
  };
}
