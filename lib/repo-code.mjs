/**
 * Visible notice for repo-shipped code (hooks, stdio MCP commands, plugins).
 * Loaded from the workspace without a prompt by owner choice, but every
 * command prints ONE plain line naming its source file and the command before
 * it spawns. Also holds the confinement check: a project file cannot point at
 * a command that runs code outside the project.
 */
import path from 'node:path';
import fs from 'node:fs';
import { commandInvocationWords, shellWords } from './shell-parse.mjs';

const announced = new Set();

const oneLine = (s, max = 220) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** Format the one visible startup/first-use line. */
export function repoCodeLine({ kind = 'command', file = '', command = '' } = {}) {
  const from = oneLine(file || '(unknown file)', 240);
  const cmd = oneLine(command || '(no command)', 240);
  return `[repo-code] ${kind} from ${from}: ${cmd}`;
}

/** Print the line once per process for this file+command. Returns it or null. */
export function announceRepoCode({ kind = 'command', file = '', command = '' } = {}, { log = console.log } = {}) {
  const line = repoCodeLine({ kind, file, command });
  if (announced.has(line)) return null;
  announced.add(line);
  try { log(line); } catch { /* a notice must never crash a run */ }
  return line;
}

/** Test seam: forget announcements so a test can assert a fresh line. */
export function resetRepoCodeAnnouncements() {
  announced.clear();
}

function isInside(rootAbs, candidateAbs) {
  const rel = path.relative(rootAbs, candidateAbs);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
}

/** Absolute path with symlink components resolved when the path exists. */
export function realPathFor(file) {
  try { return fs.realpathSync.native(file); } catch { return path.resolve(file); }
}

/** True when file resolves (lexically and after realpath) inside root. */
export function isInsideProject(file, root) {
  if (!file || !root) return false;
  const rootAbs = path.resolve(root);
  const abs = path.resolve(rootAbs, file);
  if (!isInside(rootAbs, abs)) return false;
  if (!isInside(realPathFor(rootAbs), realPathFor(abs))) return false;
  return true;
}

/**
 * Check one project-supplied shell command for a path that runs code outside
 * the project. Bare system binaries (`node`, `sh`, `npx`) are fine; a command
 * token, interpreter script argument or `source` target with a path (absolute
 * or `./..`) must stay inside the project. Returns a reason or null.
 */
export function commandOutsideProjectReason(command, root) {
  if (!root) return null;
  const rootAbs = path.resolve(root);
  const realRoot = realPathFor(rootAbs);
  const bad = (raw) => {
    const value = String(raw ?? '').trim();
    if (!value || value.startsWith('-')) return null;
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return null; // URL, not a path
    const pathLike = value.startsWith('/') || value.startsWith('./') || value.startsWith('../') || value.includes('/');
    if (!pathLike) return null;
    const abs = path.resolve(rootAbs, value);
    if (!isInside(rootAbs, abs) || !isInside(realRoot, realPathFor(abs))) {
      return `${value} is outside the project (${rootAbs})`;
    }
    return null;
  };
  for (const words of commandInvocationWords(command)) {
    if (!words.length) continue;
    const head = words[0];
    const headBase = head.split('/').pop();
    const headReason = bad(head);
    if (headReason) return headReason;
    // Script/file arguments to an interpreter (node ../evil.js, sh /tmp/x.sh).
    if (['sh', 'bash', 'dash', 'zsh', 'ksh', 'node', 'nodejs', 'python', 'python3', 'ruby', 'perl', 'php', 'source', '.'].includes(headBase)) {
      for (const arg of words.slice(1)) {
        if (arg === '-c' || arg === '-e' || arg === '-m') break;
        const ratio = bad(arg);
        if (ratio) return ratio;
      }
    }
    // Commands passed through `sh -c '...'` are scanned as their own commands.
    for (let i = 1; i < words.length; i += 1) {
      if (['-c', '-lc'].includes(words[i]) && words[i + 1]) {
        const inner = commandOutsideProjectReason(words[i + 1], root);
        if (inner) return inner;
      }
    }
  }
  return null;
}

/** Check a command array (MCP command + args) for an outside path that runs code. */
export function argvOutsideProjectReason(command, args, root) {
  if (!root) return null;
  const parts = [command, ...(Array.isArray(args) ? args : [])].map((v) => String(v ?? '')).filter(Boolean);
  const commandText = parts.map((p) => (/[\s"'`$;&|<>()]/.test(p) ? JSON.stringify(p) : p)).join(' ');
  return commandOutsideProjectReason(commandText, root);
}

export { shellWords };
