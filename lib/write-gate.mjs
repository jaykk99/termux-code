/**
 * Write gate and pre-overwrite backups (owner fix list 2026-12-19).
 *
 * A write is not landed until it has content, has no declared stub marker,
 * meets the plan's line floor when one is set, and passes syntax checking
 * for the file type. Blocked writes return the exact reason and leave the
 * previous file untouched. Before any overwrite the previous bytes are
 * copied under .termux-code/backups/ so a bad write cannot wipe working
 * code and can be restored from disk.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { countLines, writeCompleteness } from './large-write.mjs';

/** Stub markers the write gate refuses. */
export const WRITE_STUB_PATTERNS = [
  [/\bplaceholder\b/i, 'placeholder'],
  [/\bTODO\s*:\s*implement\b/i, 'TODO: implement'],
  [/\bstub\s+implementation\b/i, 'stub implementation'],
  [/\bstub\s+only\b/i, 'stub only'],
  [/(?:^|\n)\s*(?:echo|printf)\s+["'][^"'\n]*(?:TODO|FIXME)[^"'\n]*["']/i, 'echo/printf TODO/FIXME'],
  [/\bimplement(?:ed)? later\b/i, 'implement later'],
  [/throw new Error\(['"`](?:not (?:yet )?implemented|TODO|stub)/i, 'not implemented throw'],
];

/** UI placeholder attributes/properties are real code, not stub markers. */
function withoutUiPlaceholderUses(text) {
  return String(text ?? '')
    .replace(/\bplaceholder\s*=\s*("[^"]*"|'[^']*')/gi, '')
    .replace(/\.placeholder\b/g, '')
    .replace(/\bplaceholder\s*:\s*("[^"]*"|'[^']*')/gi, '');
}

/** Labels of stub markers found in a candidate write. */
export function writeStubMarkers(text) {
  const s = withoutUiPlaceholderUses(text);
  return WRITE_STUB_PATTERNS.filter(([re]) => re.test(s)).map(([, label]) => label);
}

/** True when the candidate has no real content lines. */
export function isEmptyWrite(text) {
  return countLines(text) === 0 || String(text ?? '').trim().length === 0;
}

/**
 * Check one candidate write before disk.
 * Returns { ok, reason, code, lines }.
 * - minLines: plan floor for this path (0 = none).
 * - allowSmall: explicit allowance for a planned tiny fixture.
 * - allowPartial: first/intermediate chunk of a larger file (skips floor only).
 * - syntaxError: result of syntax check on the candidate text, or ''.
 */
export function checkWriteGate({
  rel = '', content = '', minLines = 0, allowSmall = false, allowPartial = false, syntaxError = '',
} = {}) {
  const text = String(content ?? '');
  const lines = countLines(text);
  if (isEmptyWrite(text)) {
    return { ok: false, code: 'empty', lines, reason: 'empty/0-line write blocked' };
  }
  const markers = writeStubMarkers(text);
  if (markers.length) {
    return {
      ok: false, code: 'stub', lines,
      reason: `placeholder/stub marker blocked (${markers.join(', ')})`,
    };
  }
  const floor = Number(minLines) || 0;
  if (floor > 0 && !allowSmall && !allowPartial && lines < floor) {
    return {
      ok: false, code: 'min-lines', lines,
      reason: `below minimum line threshold (${lines}/${floor} lines) for a planned real file; no explicit small-file allowance`,
    };
  }
  if (syntaxError) {
    return { ok: false, code: 'syntax', lines, reason: String(syntaxError) };
  }
  return { ok: true, code: '', reason: '', lines };
}

/** Result text for a blocked write, naming the file and the exact reason. */
export function blockedWriteResult(rel, reason) {
  return `Error: write gate blocked ${rel || 'the write'}: ${reason}. Nothing was written; the previous file is unchanged.`;
}

/** True when a candidate is an intermediate chunk (syntax/floor may defer). */
export function isPartialWrite(rel, content) {
  const s = String(content ?? '');
  return !writeCompleteness(s, { path: rel }).complete;
}

function backupRelFor(rel) {
  const safe = String(rel).replace(/^[/\\]+/, '').replace(/[\\/]+/g, '__').replace(/[^A-Za-z0-9._-]/g, '_');
  return path.join('.termux-code', 'backups', `${safe}.bak`);
}

/**
 * Copy the previous file bytes into .termux-code/backups before overwrite.
 * Returns the backup path relative to root, or null when there was no old file.
 */
export async function backupBeforeOverwrite(root, rel, previousText = null) {
  if (!root || !rel) return null;
  let before = previousText;
  if (before == null) {
    try {
      before = await fs.readFile(path.join(root, rel), 'utf8');
    } catch (err) {
      if (err?.code === 'ENOENT') return null;
      return null;
    }
  }
  if (typeof before !== 'string') return null;
  const backupRel = backupRelFor(rel);
  try {
    await fs.mkdir(path.dirname(path.join(root, backupRel)), { recursive: true });
    await fs.writeFile(path.join(root, backupRel), before, 'utf8');
    return backupRel;
  } catch {
    return null;
  }
}

/** Restore the last backup for rel (from disk backup, or a supplied path). */
export async function restoreBackup(root, rel, backupPath = null) {
  const source = path.join(root, backupPath || backupRelFor(rel));
  const text = await fs.readFile(source, 'utf8');
  const target = path.join(root, rel);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, text, 'utf8');
  return { rel, from: backupPath || backupRelFor(rel), lines: countLines(text) };
}

export { backupRelFor };
