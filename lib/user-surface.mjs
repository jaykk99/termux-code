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
  const clean = redactErrorText(raw)
    .replace(/<[^>]*>/g, ' ')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean || looksLikeMarkup(clean)) return fallback;
  return clean.length > max ? clean.slice(0, max - 1) + '…' : clean;
}

/** Safe user-facing failure line for any thrown value. */
export function safeFailureLine(err, { ctx = {}, action = '', fallback = GENERIC_FAILURE, max = 240 } = {}) {
  if (err && typeof err === 'object' && looksLikeMarkup(err.message)) {
    return action ? `${action}: ${fallback}` : fallback;
  }
  const line = sanitizeSurfaceLine(explainError(err, ctx), { fallback, max });
  return action ? `${action}: ${line}` : line;
}

/** Write raw technical detail to the workspace log only. Never throws. */
export function logFailureDetail(workspace, label, err, { max = 8000 } = {}) {
  try {
    const dir = path.join(workspace || process.cwd(), '.termux-code', 'logs');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const raw = err && typeof err === 'object'
      ? (err.stack || err.message || String(err))
      : String(err ?? '');
    const detail = redactAllSecrets(redactErrorText(raw)).slice(0, max);
    const file = path.join(dir, 'errors.log');
    fs.appendFileSync(file, `${new Date().toISOString()} [${String(label || 'error').replace(/[^\w.-]+/g, '_')}] ${detail}\n`, { encoding: 'utf8', mode: 0o600 });
    return file;
  } catch {
    return null;
  }
}

export { GENERIC_FAILURE };
