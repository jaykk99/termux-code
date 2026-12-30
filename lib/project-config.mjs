/**
 * Project-local configuration: `<workspace>/.termux-code/config`.
 *
 * The file is untrusted input. It is opened with O_NOFOLLOW when possible,
 * must be a regular file under a hard size cap, and every value is bounded
 * and validated. A missing, corrupt, oversized or symlinked file reads as
 * the defaults; loading a project config must never break startup.
 *
 * Schema (unknown keys are ignored):
 *   {
 *     "allowed_commands": ["npm test", "git status"],
 *     "excluded_paths": ["node_modules", "dist", "*.min.js"],
 *     "require_reads": true,
 *     "max_steps": 40
 *   }
 *
 * allowed_commands: command prefixes permitted for bash. Empty means all.
 * excluded_paths: workspace-relative paths/globs tools must skip.
 * require_reads: refuse edits to existing files that were not read first.
 * max_steps: optional per-turn tool-step ceiling.
 */
import { constants, promises as fs } from 'node:fs';
import path from 'node:path';

export const PROJECT_CONFIG_DIR = '.termux-code';
export const PROJECT_CONFIG_NAME = 'config';
export const PROJECT_CONFIG_LIMIT = 64 * 1024;

export const DEFAULT_PROJECT_CONFIG = Object.freeze({
  allowed_commands: Object.freeze([]),
  excluded_paths: Object.freeze([]),
  // Claude-Code-style: edits require a prior read by default;
  // explicit require_reads:false in project config opts out.
  require_reads: true,
  max_steps: null,
});

const MAX_COMMANDS = 100;
const MAX_EXCLUDES = 200;
const MAX_COMMAND_LEN = 200;
const MAX_PATH_LEN = 300;

function asString(value, max) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

/** Workspace-relative only: no absolute paths, drive letters, ~ or `..`. */
export function normalizeExcludedPath(value) {
  const raw = asString(value, MAX_PATH_LEN).replace(/\\/g, '/');
  if (!raw) return null;
  if (raw.startsWith('/') || raw.startsWith('~') || /^[A-Za-z]:/.test(raw)) return null;
  if (raw.includes('\0')) return null;
  const parts = [];
  for (const part of raw.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') return null;
    parts.push(part);
  }
  if (!parts.length) return null;
  return parts.join('/').replace(/\/+$/, '');
}

function validCommand(value) {
  const cmd = asString(value, MAX_COMMAND_LEN);
  if (!cmd) return null;
  if (cmd.includes('\0') || cmd.includes('\n') || cmd.includes('\r')) return null;
  return cmd;
}

/** Merge an untrusted parsed object over the defaults, with every field bounded. */
export function mergeProjectConfig(value) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const commands = Array.isArray(source.allowed_commands)
    ? [...new Set(source.allowed_commands.map(validCommand).filter(Boolean))].slice(0, MAX_COMMANDS)
    : [];
  const excluded = Array.isArray(source.excluded_paths)
    ? [...new Set(source.excluded_paths.map(normalizeExcludedPath).filter(Boolean))].slice(0, MAX_EXCLUDES)
    : [];
  const steps = Number(source.max_steps);
  const maxSteps = Number.isInteger(steps) && steps > 0 && steps <= 200 ? steps : null;
  return {
    allowed_commands: commands,
    excluded_paths: excluded,
    require_reads: source.require_reads !== false,
    max_steps: maxSteps,
  };
}

export function projectConfigPath(root) {
  return path.join(path.resolve(root), PROJECT_CONFIG_DIR, PROJECT_CONFIG_NAME);
}

/** Read and validate the project config. Always total: failures return defaults. */
export async function loadProjectConfig(root) {
  let handle;
  try {
    handle = await fs.open(
      projectConfigPath(root),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > PROJECT_CONFIG_LIMIT) return mergeProjectConfig(null);
    const buf = Buffer.alloc(stat.size + 1);
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
    if (bytesRead > PROJECT_CONFIG_LIMIT) return mergeProjectConfig(null);
    const parsed = JSON.parse(buf.subarray(0, bytesRead).toString('utf8'));
    return mergeProjectConfig(parsed);
  } catch {
    return mergeProjectConfig(null);
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}

/** True when the command may run. An empty allow-list allows everything. */
export function isCommandAllowed(config, command) {
  const list = Array.isArray(config?.allowed_commands) ? config.allowed_commands : [];
  if (!list.length) return true;
  const cmd = typeof command === 'string' ? command.trim() : '';
  if (!cmd) return false;
  return list.some((prefix) => {
    if (typeof prefix !== 'string' || !prefix) return false;
    if (cmd === prefix) return true;
    return cmd.startsWith(prefix) && /[\s;&|]/.test(cmd.charAt(prefix.length));
  });
}

function globToRegExp(pattern) {
  let src = '^';
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        src += '.*';
        i++;
      } else {
        src += '[^/]*';
      }
    } else if (ch === '?') src += '[^/]';
    else src += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(src + '$');
}

/**
 * True when a workspace-relative path is excluded. Directory prefixes exclude
 * everything below them; a pattern with `*` is matched as a glob.
 */
export function isPathExcluded(config, relPath) {
  const list = Array.isArray(config?.excluded_paths) ? config.excluded_paths : [];
  if (!list.length) return false;
  const rel = normalizeExcludedPath(relPath);
  if (!rel) return false;
  return list.some((entry) => {
    if (typeof entry !== 'string' || !entry) return false;
    if (rel === entry || rel.startsWith(entry + '/')) return true;
    if (/[*?]/.test(entry)) {
      try {
        return globToRegExp(entry).test(rel);
      } catch {
        return false;
      }
    }
    return false;
  });
}
