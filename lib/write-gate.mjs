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
    .replace(/\bplaceholder\s*:\s*("[^"]*"|'[^']*')/gi, '')
    // A quoted string literal that mentions placeholder, such as a test name
    // or fixture value, is real content, not a stub marker (live P4 test file
    // was blocked for this). Comments and unquoted prose still match below.
    .replace(/(["'`])(?:\\.|(?!\1)[^\\\r\n])*?\1/g, (m) => (/placeholder/i.test(m) ? '""' : m));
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
 * Real-content floor for a file the build step actually needs. A 1-byte or
 * one-line stub passes syntax checks but is not the deliverable (live run 6:
 * hookwatch/index.html was the single byte `1`). Partial chunks only need one
 * non-trivial line; a complete write must clear the same floor the phase gate
 * uses for that file type.
 */
export function requiredFileStubReason(rel, content, { partial = false } = {}) {
  const text = String(content ?? '');
  const body = text.trim();
  const bytes = Buffer.byteLength(text, 'utf8');
  const lines = countLines(text);
  if (isEmptyWrite(text) || lines < 1 || !body) {
    return `empty/0-line write blocked (${bytes} byte(s)); the step needs a real file`;
  }
  if (body.length < 20) {
    return `stub write blocked: ${bytes} byte(s), ${lines} line(s), under one non-trivial line; the step needs real file content`;
  }
  if (partial) return '';
  const name = String(rel || '').replace(/\\/g, '/');
  if (/\.html?$/i.test(name)) {
    if (!/<[a-z][\s\S]*>/i.test(body) || body.length < 80) {
      return `stub write blocked: ${bytes} byte(s) HTML without a real tag/body (needs an HTML tag and at least 80 characters)`;
    }
    return '';
  }
  if (/\.md$/i.test(name)) {
    if (body.length < 80) return `stub write blocked: ${bytes} byte(s), a real Markdown deliverable needs at least 80 characters`;
    return '';
  }
  if (/\.json$/i.test(name)) {
    if (body.length < 20) return `stub write blocked: ${bytes} byte(s), a real JSON file needs actual content`;
    try {
      const parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !Object.keys(parsed).length) {
        return `stub write blocked: empty JSON object`;
      }
    } catch {
      // JSON syntax is checked/reported by the syntax gate below.
    }
    return '';
  }
  if (/\.(?:mjs|cjs|js|ts)$/i.test(name)) {
    if (body.length < 60) return `stub write blocked: ${bytes} byte(s), a real ${name.endsWith('.mjs') ? 'module' : 'file'} needs at least 60 characters`;
    if (!/(?:\bexport\b|\bimport\b|\bfunction\b|\bclass\b|=>|\bconst\b|\blet\b|createServer|addEventListener)/.test(body)) {
      return `stub write blocked: ${bytes} byte(s), no real JavaScript code found`;
    }
  }
  return '';
}

/**
 * Round-9 t6: the prompt said "Write exactly NEEDLE-7Q9Z-4421 into a file
 * named answer.txt". The model wrote that exact 17-byte token and the write
 * gate blocked it as a stub, then the retry failed as a text-only reply and
 * P1 failed on a slow Horde queue. A short file is real content when the
 * user request itself asks for that exact content at that path.
 */
export function exactRequestedContent(rel, content, userPrompt) {
  const body = String(content ?? '').trim();
  const prompt = String(userPrompt ?? '');
  if (!body || body.length > 200 || !prompt) return false;
  const name = String(rel || '').replace(/\\/g, '/');
  const base = name.split('/').pop();
  if (!name || !(prompt.includes(name) || (base && prompt.includes(base)))) return false;
  const esc = body.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`\\bwrite\\s+exactly\\s+[\`"']?${esc}[\\s\`"']`, 'i').test(prompt);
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
  required = false, requirement = '',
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
  if (required && !allowSmall) {
    const stub = requiredFileStubReason(rel, text, { partial: allowPartial });
    if (stub) {
      const need = requirement
        ? `; real requirement for ${rel || 'the file'}: ${String(requirement).replace(/\s+/g, ' ').trim().slice(0, 600)}`
        : `; write the real ${rel || 'file'} content for this step, not a stub`;
      return { ok: false, code: 'stub', lines, reason: `${stub}${need}` };
    }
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
