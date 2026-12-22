/**
 * Safe screen surface for failures.
 *
 * Raw provider bodies, stack text and Node internals never go to stdout or
 * stderr. Known failures pass through the error catalogue; unknown failures
 * collapse to one generic line. The technical detail goes only to
 * `.termux-code/logs/errors.log` with secret-shaped values redacted.
 */
import fs from 'node:fs';
import path from 'node:path';
import { explainError, redactErrorText } from './errors.mjs';
import { redactAllSecrets } from './secret-guard.mjs';

const GENERIC_FAILURE = 'The request failed.';

/** True when text looks like markup rather than a human failure line. */
export function looksLikeMarkup(text) {
  return /<(?:!doctype|html|head|body|script|style|div|span|p|pre|title|h[1-6]|table|form|meta|link)\b/i
    .test(String(text ?? ''));
}

/** One safe screen line: no markup, no control characters, bounded length. */
export function sanitizeSurfaceLine(text, { max = 240, fallback = GENERIC_FAILURE } = {}) {
  const raw = String(text ?? '');
  if (!raw.trim() || looksLikeMarkup(raw)) return fallback;
  const clean = redactAllSecrets(redactErrorText(raw))
    .replace(/<[^>]*>/g, ' ')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean || looksLikeMarkup(clean)) return fallback;
  return clean.length > max ? clean.slice(0, max - 1) + '…' : clean;
}

/** Safe user-facing failure line for any thrown value. */
export function safeFailureLine(err, { ctx = {}, action = '', fallback = GENERIC_FAILURE, max = 240 } = {}) {
  const line = err && typeof err === 'object' && looksLikeMarkup(err.message)
    ? fallback
    : explainError(err, ctx);
  return sanitizeSurfaceLine(action ? `${action}: ${line}` : line, { fallback, max });
}

/** Write redacted technical detail inside the workspace only. Never throws.
 * Reject pre-existing linked directories/files and nonregular files.
 * This is not a sandbox against concurrent directory replacement.
 */
export function logFailureDetail(workspace, label, err, { max = 8000 } = {}) {
  let fd;
  try {
    const root = fs.realpathSync(workspace || process.cwd());
    let dir = root;
    for (const component of ['.termux-code', 'logs']) {
      dir = path.join(dir, component);
      try { fs.mkdirSync(dir, { mode: 0o700 }); }
      catch (e) { if (e.code !== 'EEXIST') throw e; }
      const st = fs.lstatSync(dir);
      if (!st.isDirectory() || st.isSymbolicLink() || fs.realpathSync(dir) !== dir) return null;
    }
    const raw = err && typeof err === 'object'
      ? (err.stack || err.message || String(err))
      : String(err ?? '');
    const detail = redactAllSecrets(redactErrorText(raw)).slice(0, max);
    const file = path.join(dir, 'errors.log');
    const { O_WRONLY, O_CREAT, O_APPEND, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
    if (!O_NOFOLLOW) return null; // no unsafe fallback on unsupported runtimes
    fd = fs.openSync(file, O_WRONLY | O_CREAT | O_APPEND | O_NOFOLLOW | O_NONBLOCK, 0o600);
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1) return null;
    if (st.mode & 0o077) fs.fchmodSync(fd, 0o600);
    fs.appendFileSync(fd, `${new Date().toISOString()} [${String(label || 'error').replace(/[^\w.-]+/g, '_')}] ${detail}\n`, { encoding: 'utf8' });
    return file;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* best effort */ } }
  }
}

export { GENERIC_FAILURE };
