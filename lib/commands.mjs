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
 *   !command         a line whose first non-space character is `!` runs that
 *                    shell command in the workspace and is replaced by its
 *                    output; the model never sees the `!` line itself
 *   @path            the contents of a workspace-relative file
 *
 * `allowedTools` is the parsed allow-list, or `[]` when the file did not ask
 * for one (the caller treats an empty list as "no restriction", not "none").
 *
 * Loading is total: a missing folder, an unreadable file, bad front matter or
 * an invalid name is reported in `rejected` and never throws. Expansion is
 * total too: missing files become a visible marker, never an exception.
 */
import { promises as fs } from 'node:fs';
import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

const STATE_DIR = '.termux-code';
const NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const MAX_FILE_BYTES = 100 * 1024;
const MAX_TOTAL_INCLUDE = 400 * 1024;
const DEFAULT_HOOK_TIMEOUT_MS = 30_000;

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

async function readCommandDir(dir, scope, reserved) {
  const commands = [];
  const rejected = [];
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return { commands, rejected };
  }
  for (const entry of entries) {
    if (!entry.isFile() || !/\.md$/i.test(entry.name)) continue;
    const name = entry.name.replace(/\.md$/i, '');
    const file = path.join(dir, entry.name);
    if (!NAME_RE.test(name)) {
      rejected.push({ name, file, reason: 'invalid-name' });
      continue;
    }
    if (reserved.has(name.toLowerCase())) {
      rejected.push({ name, file, reason: 'built-in' });
      continue;
    }
    let raw;
    try {
      raw = await fs.readFile(file, 'utf8');
    } catch {
      rejected.push({ name, file, reason: 'unreadable' });
      continue;
    }
    const parsed = parseCommandFile(raw);
    if (parsed.error) {
      rejected.push({ name, file, reason: 'front-matter' });
      continue;
    }
    const description = parsed.description || firstProseLine(parsed.body);
    commands.push({
      name,
      description,
      argumentHint: parsed.argumentHint,
      allowedTools: parsed.allowedTools,
      body: parsed.body,
      file,
      scope,
    });
  }
  return { commands, rejected };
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

  const byName = new Map();
  for (const c of user.commands) byName.set(c.name.toLowerCase(), c);
  for (const c of project.commands) byName.set(c.name.toLowerCase(), c); // project wins
  return {
    commands: [...byName.values()].sort((a, b) => a.name.localeCompare(b.name)),
    rejected: [...user.rejected, ...project.rejected],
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

function hookTimeout(policy) {
  const wanted = Number(policy?.hookMs) > 0 ? Number(policy.hookMs) : DEFAULT_HOOK_TIMEOUT_MS;
  const max = Number(policy?.hookMaxMs) > 0 ? Number(policy.hookMaxMs) : 120_000;
  return Math.max(1, Math.min(wanted, max));
}

function defaultRun(command, { cwd, timeoutMs }) {
  return new Promise((resolve) => {
    execFile('sh', ['-c', command], {
      cwd,
      timeout: timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      env: process.env,
    }, (error, stdout, stderr) => {
      resolve({
        code: error ? (typeof error.code === 'number' ? error.code : 1) : 0,
        stdout: String(stdout || ''),
        stderr: String(stderr || ''),
        timedOut: Boolean(error?.killed),
      });
    });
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
  let stat;
  try {
    stat = await fs.stat(abs);
  } catch {
    return `[missing file: ${cleaned}]`;
  }
  if (!stat.isFile()) return `[not a file: ${cleaned}]`;
  const room = Math.min(MAX_FILE_BYTES, budget.remaining);
  if (stat.size > room) {
    budget.remaining -= room;
    let text = '';
    try {
      const handle = await fs.open(abs, 'r');
      try {
        const buf = Buffer.alloc(room);
        const { bytesRead } = await handle.read(buf, 0, room, 0);
        text = buf.subarray(0, bytesRead).toString('utf8');
      } finally {
        await handle.close().catch(() => {});
      }
    } catch {
      return `[unreadable file: ${cleaned}]`;
    }
    return `${text}\n[truncated: ${cleaned}]`;
  }
  try {
    const text = await fs.readFile(abs, 'utf8');
    budget.remaining -= Buffer.byteLength(text);
    return text;
  } catch {
    return `[unreadable file: ${cleaned}]`;
  }
}

/**
 * Expand a command body into the prompt sent to the model.
 *
 * `!` lines are executed first (left to right) in `root`, with a bounded
 * timeout; their stdout+stderr replaces the line. Substitutions and `@file`
 * includes are applied to the remaining lines, so an argument or an included
 * file can never turn into an executable `!` line.
 *
 * @returns {Promise<{prompt:string, allowedTools:string[]}>}
 */
export async function expandCommand(command, args = '', { root = process.cwd(), run = defaultRun, policy = null } = {}) {
  const tokens = tokenizeArgs(args);
  const timeoutMs = hookTimeout(policy);
  const lines = String(command?.body ?? '').split(/\r?\n/);
  const output = [];
  const budget = { remaining: MAX_TOTAL_INCLUDE };

  for (const line of lines) {
    const indent = line.match(/^\s*/)?.[0] ?? '';
    const trimmed = line.slice(indent.length);
    if (trimmed.startsWith('!')) {
      const cmd = substitute(trimmed.slice(1), args, tokens).trim();
      if (!cmd) {
        output.push('');
        continue;
      }
      let result;
      try {
        result = await run(cmd, { cwd: root, timeoutMs });
      } catch (err) {
        result = { code: 1, stdout: '', stderr: String(err?.message || err) };
      }
      const text = [result?.stdout, result?.stderr].filter(Boolean).join('\n').trim();
      const failed = Number(result?.code) !== 0;
      const bodyOut = text || (failed ? `[command failed: exit ${result?.code ?? 1}]` : '');
      output.push(bodyOut ? indent + bodyOut.replace(/\n/g, '\n' + indent) : '');
      continue;
    }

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
