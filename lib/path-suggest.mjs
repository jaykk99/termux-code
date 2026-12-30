/**
 * Did-you-mean for a path that does not exist, plus the one safe repair.
 *
 * A model that invents or misremembers a path ("src/app.js" when the
 * file is "src/app.mjs", "src/app.mjs" when it moved to "lib/app.mjs")
 * used to get a bare "does not exist" plus a hint, then guess again —
 * sometimes a stream of variants, each printed as a fresh error
 * (live 2026-12-17, J: "a bunch of read file not found errors").
 * The hint only ever looked in the asked folder, so a wrong-folder
 * guess never named the real file, and a missing parent folder got
 * no listing at all, just "list_dir shows what is here".
 *
 * Now one bounded walk of the workspace (no symlinks followed, hidden
 * and build-output folders skipped, capped entries/depth) answers
 * three things:
 *   repair     — exactly one strong match (same file name elsewhere,
 *                same stem in the asked folder, case/separator-only
 *                difference, one-letter typo in the asked folder).
 *                A read may be repaired to it; a write/edit never is
 *                (that could overwrite a file the model did not name).
 *   candidates — several strong matches: named, never guessed between.
 *   hint       — the actual listing of the nearest folder that does
 *                exist, so the next step can copy a real path instead
 *                of guessing another variant.
 * Everything returned is workspace-relative and built from the walk,
 * so a repair cannot escape the workspace; callers still run it
 * through resolveSafe (the symlink gate) before touching it.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { suggestToolNames } from './tool-suggest.mjs';

const MAX_LISTED = 12;
const MAX_WALK_ENTRIES = 4000;
const MAX_WALK_DEPTH = 6;
const SKIP_DIRS = new Set(['node_modules', '.git', '.next', 'dist', 'build', '.cache']);

/** Normalise the asked path for matching, or null when it cannot be a
 *  workspace-relative path at all (absolute, `..`, NUL, empty). */
function askedPath(rel) {
  const asked = String(rel ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  if (!asked || asked === '.' || asked.startsWith('/') || asked.includes('\0')) return null;
  if (asked.split('/').includes('..')) return null;
  return asked;
}

function squashed(name) {
  return String(name ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function stem(name) {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

/** Levenshtein distance, capped: only "is it 1?" matters here. */
function withinOneEdit(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++edits > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else { i++; j++; }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

/** Bounded workspace walk: relative paths of files and folders.
 *  Symlinks are never followed or listed as candidates — a repair
 *  must land on a real in-workspace path, and resolveSafe would
 *  refuse a link anyway. Hidden entries are skipped so a guess can
 *  never be repaired onto a dotfile the model did not name. */
const walkCache = new Map(); // root -> { at, result } — a burst of misses walks once

async function walkWorkspace(root) {
  const cached = walkCache.get(root);
  if (cached && Date.now() - cached.at < 1500) return cached.result;
  const files = [];
  const dirs = [];
  let seen = 0;
  const queue = [['', 0]];
  while (queue.length && seen < MAX_WALK_ENTRIES) {
    const [dirRel, depth] = queue.shift();
    let entries;
    try {
      entries = await fs.readdir(dirRel ? path.join(root, dirRel) : root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (++seen > MAX_WALK_ENTRIES) break;
      if (e.name.startsWith('.') || e.isSymbolicLink()) continue;
      const rel = dirRel ? `${dirRel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name)) continue;
        dirs.push(rel);
        if (depth < MAX_WALK_DEPTH) queue.push([rel, depth + 1]);
      } else if (e.isFile()) {
        files.push(rel);
      }
    }
  }
  const result = { files, dirs };
  walkCache.set(root, { at: Date.now(), result });
  if (walkCache.size > 4) walkCache.delete(walkCache.keys().next().value);
  return result;
}

/** Entries of one folder for a listing hint, or null when unreadable. */
async function listFolder(root, dirRel) {
  try {
    const entries = await fs.readdir(dirRel ? path.join(root, dirRel) : root, { withFileTypes: true });
    return entries
      .filter((e) => !e.name.startsWith('.') && !e.isSymbolicLink())
      .map((e) => (e.isDirectory() ? `${e.name}/` : e.name))
      .sort();
  } catch {
    return null;
  }
}

/**
 * Everything known about a missing path: { repair, candidates, hint }.
 * repair is a workspace-relative path only when exactly one strong
 * match exists; candidates lists the strong matches when there are
 * several; hint is one sentence for the model (leading space, as
 * before, so callers can append it to their error line).
 * kind: 'file' (default), 'dir', or 'any' — what the caller wanted.
 * Never throws: a hint must not fail a tool.
 */
export async function missingPathInfo(root, rel, { kind = 'file' } = {}) {
  const empty = { repair: null, candidates: [], hint: '' };
  try {
    const asked = askedPath(rel);
    if (!asked || !root) return empty;
    const parent = path.posix.dirname(asked) === '.' ? '' : path.posix.dirname(asked);
    const base = path.posix.basename(asked);
    const { files, dirs } = await walkWorkspace(root);
    const pool = kind === 'dir' ? dirs : kind === 'any' ? [...files, ...dirs] : files;

    // Strong matches: strong enough that exactly one of them is the
    // file the model plainly meant. Anything weaker is a suggestion.
    const strong = new Set();
    for (const candidate of pool) {
      if (candidate === asked) continue;
      const candParent = path.posix.dirname(candidate) === '.' ? '' : path.posix.dirname(candidate);
      const candBase = path.posix.basename(candidate);
      const sameParent = candParent === parent;
      if (candBase.toLowerCase() === base.toLowerCase()) strong.add(candidate);
      else if (sameParent && stem(candBase).toLowerCase() === stem(base).toLowerCase()) strong.add(candidate);
      else if (sameParent && squashed(candBase) === squashed(base) && squashed(base)) strong.add(candidate);
      else if (sameParent && base.length >= 5 && withinOneEdit(candBase.toLowerCase(), base.toLowerCase())) strong.add(candidate);
    }
    const candidates = [...strong].sort();
    if (candidates.length === 1) {
      return { repair: candidates[0], candidates, hint: ` Did you mean: ${candidates[0]}?` };
    }
    if (candidates.length > 1) {
      const shown = candidates.slice(0, 6).join(', ');
      const more = candidates.length > 6 ? `, and ${candidates.length - 6} more` : '';
      return {
        repair: null,
        candidates,
        hint: ` Closest real paths: ${shown}${more}. Use one exact path from this list; do not guess another variant.`,
      };
    }

    // No strong match: name close names in the asked folder when it
    // exists, else the actual listing of the nearest folder that
    // does — the model copies a real path instead of guessing again.
    let ancestor = parent;
    for (;;) {
      const names = await listFolder(root, ancestor);
      if (names) {
        if (ancestor === parent && names.length) {
          const close = suggestToolNames(base, names.map((n) => n.replace(/\/$/, '')), 3)
            .map((n) => (parent ? `${parent}/${n}` : n));
          if (close.length) return { repair: null, candidates: [], hint: ` Did you mean: ${close.join(', ')}?` };
        }
        if (!names.length) {
          return { repair: null, candidates: [], hint: ` ${ancestor || '.'} is empty; list_dir "." shows what is here.` };
        }
        const shown = names.slice(0, MAX_LISTED).join(', ');
        const more = names.length > MAX_LISTED ? `, and ${names.length - MAX_LISTED} more` : '';
        const missing = parent && ancestor !== parent
          ? ` The folder ${parent} does not exist either;`
          : '';
        return {
          repair: null,
          candidates: [],
          hint: `${missing} ${ancestor || '.'} contains: ${shown}${more}. Use an exact name from this listing; do not guess another variant.`,
        };
      }
      // The ancestor may be a file (parent-is-a-file writes): say so
      // plainly instead of claiming the folder does not exist.
      if (ancestor) {
        const stat = await fs.lstat(path.join(root, ancestor)).catch(() => null);
        if (stat?.isFile()) {
          return {
            repair: null,
            candidates: [],
            hint: ` ${ancestor} is a file, not a folder, so nothing can live under it. Pick a path in a real folder (list_dir "." shows what is here).`,
          };
        }
        if (stat?.isSymbolicLink()) return empty;
      }
      if (!ancestor) return empty;
      ancestor = path.posix.dirname(ancestor) === '.' ? '' : path.posix.dirname(ancestor);
    }
  } catch {
    return empty;
  }
}

/**
 * One hint sentence for a missing workspace-relative path, or '' when
 * nothing useful can be said. Never throws: a hint must not fail a tool.
 *
 * @param {string} root workspace root (absolute)
 * @param {string} rel the path the model asked for (workspace-relative)
 */
export async function missingPathHint(root, rel, opts = {}) {
  return (await missingPathInfo(root, rel, opts)).hint;
}
