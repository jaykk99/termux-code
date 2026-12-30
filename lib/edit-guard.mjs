/**
 * Read-before-edit bookkeeping and diff previews.
 *
 * Claude-Code-style editing is only safe when the model has actually seen
 * the current contents of a file: an exact-string edit written against a
 * remembered older version silently overwrites whatever changed in between.
 * The tool layer records every file it hands to the model (path + SHA-256 of
 * the contents) and checks that record again before a write. Enforcement is
 * opt-in (`requireReads`) so the tools stay usable directly in tests and by
 * callers that intentionally write from scratch.
 *
 * The diff preview here is deliberately small: enough context for the person
 * at the terminal (or the model reading the result) to see what changed,
 * bounded in lines and characters. It is not a patch generator.
 */
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';

/** Resolved path -> { hash, size, at }. Per process, like a coding session. */
const READS = new Map();

export function fingerprint(text) {
  return createHash('sha256').update(String(text), 'utf8').digest('hex');
}

/** Remember that the model has seen this exact content. */
export function recordRead(file, text) {
  READS.set(file, { hash: fingerprint(text), size: Buffer.byteLength(String(text)), at: Date.now() });
}

/** Forget a file (deleted or no longer valid as a read basis). */
export function forgetRead(file) {
  READS.delete(file);
}

/** True when this exact path was read in this process. */
export function wasRead(file) {
  return READS.has(file);
}

/** Test seam: drop all bookkeeping. */
export function clearReads() {
  READS.clear();
}

async function currentText(file) {
  try {
    return await fs.readFile(file, 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return null;
    throw err;
  }
}

/**
 * Check a write target against the read record.
 *
 * Returns { ok: true, before } where `before` is the current text (null for a
 * new file), or { ok: false, error } with a message the model can act on.
 * With requireReads off this only reads the current contents for a preview.
 */
export async function checkWriteTarget(file, { requireReads = false, displayPath = file, before } = {}) {
  let current;
  if (before !== undefined) current = before;
  else {
    try {
      current = await currentText(file);
    } catch (err) {
      const why = err?.code === 'EISDIR'
        ? 'that path is a folder, not a file. Next: write a file inside it, or pick another path'
        : err?.code === 'EACCES' || err?.code === 'EPERM'
          ? 'permission denied. Next: check the owner with ls -ld, or write inside the workspace home'
          : `the current contents could not be read (${err?.code || 'error'}). Next: list_dir the parent and use the real path`;
      return { ok: false, error: `Could not read ${displayPath} before writing: ${why}. Nothing was written.` };
    }
  }
  if (current === null) return { ok: true, before: null }; // create: nothing to have read
  if (!requireReads) return { ok: true, before: current };
  const seen = READS.get(file);
  if (!seen) {
    return {
      ok: false,
      error: `Refusing to edit ${displayPath}: it has not been read in this session. Call read_file on it first, then retry with the exact current text.`,
    };
  }
  if (seen.hash !== fingerprint(current)) {
    return {
      ok: false,
      error: `Refusing to edit ${displayPath}: it changed since it was read. Call read_file again and base the edit on what is on disk now.`,
    };
  }
  return { ok: true, before: current };
}

/** Record the post-write contents, so the next edit in this step is valid. */
export function recordWrite(file, text) {
  recordRead(file, text);
}

function splitLines(text) {
  const s = String(text ?? '');
  return s === '' ? [] : s.split('\n');
}

/**
 * A compact unified-diff-style preview of one file change.
 *
 * Shows two context lines around the changed region, caps the removed and
 * added lines, and says plainly when it truncated. Creating or deleting a
 * file renders as all-added / all-removed.
 */
export function diffPreview(before, after, { label = '', created = false, deleted = false, maxLines = 40, maxChars = 4000 } = {}) {
  const a = splitLines(before);
  const b = splitLines(after);
  if (a.join('\n') === b.join('\n')) return '';

  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;

  const context = 2;
  const aStart = Math.max(0, pre - context);
  const aEnd = Math.min(a.length, a.length - suf + context);
  const bStart = aStart;
  const bEnd = Math.min(b.length, b.length - suf + context);

  const removed = a.slice(pre, a.length - suf);
  const added = b.slice(pre, b.length - suf);
  const body = [];
  const push = (line) => {
    if (body.length < maxLines) body.push(line);
  };

  for (let i = aStart; i < pre; i++) push(' ' + a[i]);
  const room = Math.max(0, maxLines - body.length - (aEnd > a.length - suf ? aEnd - (a.length - suf) : 0));
  const half = Math.max(1, Math.floor(room / 2));
  const removedShown = removed.slice(0, half);
  const addedShown = added.slice(0, Math.max(1, room - removedShown.length));
  for (const line of removedShown) push('-' + line);
  for (const line of addedShown) push('+' + line);
  if (removedShown.length < removed.length || addedShown.length < added.length) {
    push(`… [diff truncated: ${removed.length} line(s) removed, ${added.length} added]`);
  }
  const tailStart = Math.max(pre, a.length - suf);
  for (let i = tailStart; i < aEnd; i++) push(' ' + a[i]);

  const header =
    `--- ${created || !label ? (created ? '/dev/null' : 'before') : 'a/' + label}\n` +
    `+++ ${deleted || !label ? (deleted ? '/dev/null' : 'after') : 'b/' + label}\n` +
    `@@ -${a.length ? aStart + 1 : 0},${aEnd - aStart} +${b.length ? bStart + 1 : 0},${bEnd - bStart} @@`;
  let out = `${header}\n${body.join('\n')}`;
  if (out.length > maxChars) {
    const cut = out.lastIndexOf('\n', maxChars);
    out = out.slice(0, cut > 0 ? cut : maxChars) + '\n… [diff truncated to fit]';
  }
  return out;
}

/** Join per-file previews with one bound over the whole result. */
export function joinPreviews(parts, { maxChars = 9000 } = {}) {
  const out = [];
  let used = 0;
  for (const part of parts.filter(Boolean)) {
    if (used + part.length + 2 > maxChars) {
      out.push('… [more file changes not shown]');
      break;
    }
    out.push(part);
    used += part.length + 2;
  }
  return out.join('\n\n');
}
