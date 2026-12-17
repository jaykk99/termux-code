/**
 * Workspace path safety, shared by lib/tools.mjs and lib/frontier.mjs.
 *
 * A lexical containment check is not enough: stat/readFile/writeFile follow
 * symlinks, so a link inside the workspace pointing outside it (a file link
 * at ~/.ssh, a directory link at the workspace root) used to be read or
 * written straight through, contradicting the README claim that paths
 * escaping the workspace are rejected. Two places already refused links
 * before this module existed — frontier.mjs delete_file (lstat) and
 * project-context.mjs MEMORY.md (O_NOFOLLOW) — and the file tools now
 * match them.
 *
 * resolveSafe(root, rel) does both checks: the lexical containment the old
 * local resolve() did, then an lstat of every path component below the
 * workspace root, refusing any symlink. A missing tail is fine (a file
 * about to be created); only components that exist are checked.
 *
 * readFileNoFollow / writeFileNoFollow additionally open the final
 * component with O_NOFOLLOW, so a link swapped in between the check and
 * the open fails with ELOOP instead of being followed. The helpers are
 * the only file access the tool layer should use for model-supplied paths.
 */
import { constants, promises as fs } from 'node:fs';
import path from 'node:path';

export function resolveLexical(root, rel = '.') {
  const full = path.resolve(root, rel);
  const bounded = full === root || full.startsWith(root + path.sep);
  if (!bounded) throw new Error(`Path is outside the workspace: ${rel}. Use a path relative to the workspace root (list_dir "." shows what is here); absolute paths and .. cannot be used.`);
  return full;
}

export async function resolveSafe(root, rel = '.') {
  const full = resolveLexical(root, rel);
  const parts = path.relative(root, full).split(path.sep).filter(Boolean);
  let cur = root;
  for (const part of parts) {
    cur = path.join(cur, part);
    let st;
    try {
      st = await fs.lstat(cur);
    } catch (e) {
      if (e.code === 'ENOENT') break;
      throw e;
    }
    if (st.isSymbolicLink()) {
      throw new Error(`Path is a symlink and will not be followed: ${rel}. Use the real file it points at, inside the workspace (list_dir shows the names).`);
    }
  }
  return full;
}

/** Read a file without following a final-component symlink (ELOOP). */
export async function readFileNoFollow(file) {
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    return await handle.readFile('utf8');
  } finally {
    await handle.close();
  }
}

/** Read a file's raw bytes without following a final-component symlink. */
export async function readBufferNoFollow(file) {
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    return await handle.readFile();
  } finally {
    await handle.close();
  }
}

/** Write a file without following a final-component symlink (ELOOP). */
export async function writeFileNoFollow(file, data) {
  const handle = await fs.open(
    file,
    constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW,
    0o666,
  );
  try {
    // No encoding argument: strings default to utf8, Buffers pass through.
    await handle.writeFile(data);
  } finally {
    await handle.close();
  }
}

/** Append to a file without following a final-component symlink (ELOOP).
 * Creates the file when missing, like writeFileNoFollow. */
export async function appendFileNoFollow(file, data) {
  const handle = await fs.open(
    file,
    constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | constants.O_NOFOLLOW,
    0o666,
  );
  try {
    await handle.writeFile(data);
  } finally {
    await handle.close();
  }
}
