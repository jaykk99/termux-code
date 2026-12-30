/**
 * Export guard: refuse a rewrite that drops an exported name another file
 * still imports. Returns the dropped names and their importers so the model
 * can repair the real module instead of replacing it with a smaller one.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';

const SKIP_DIRS = new Set(['node_modules', '.git', '.termux-code', 'dist', 'build']);
const CODE_EXT = /\.(?:mjs|cjs|js)$/i;

export function exportedNames(source) {
  const text = String(source ?? '');
  const names = new Set();
  for (const m of text.matchAll(/\bexport\s+(?:async\s+)?(?:function|class|const|let|var)\s+([A-Za-z_$][\w$]*)/g)) {
    names.add(m[1]);
  }
  for (const m of text.matchAll(/\bexport\s*\{([^}]*)\}/g)) {
    for (const part of m[1].split(',')) {
      const item = part.trim();
      if (!item) continue;
      const asMatch = /^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/.exec(item);
      names.add(asMatch ? asMatch[2] : item);
    }
  }
  if (/\bexport\s+default\b/.test(text)) names.add('default');
  return names;
}

function resolveImport(fromRel, spec) {
  if (!spec || !/^\.{1,2}\//.test(spec)) return null;
  const joined = path.posix.normalize(path.posix.join(path.posix.dirname(fromRel), spec));
  if (joined.startsWith('..')) return null;
  return joined;
}

export function importedNames(fromRel, source) {
  const text = String(source ?? '');
  const out = new Map();
  const add = (spec, names) => {
    const target = resolveImport(fromRel, spec);
    if (!target) return;
    if (!out.has(target)) out.set(target, new Set());
    for (const name of names) if (name) out.get(target).add(name);
  };
  const parseList = (list) => list.split(',').map((part) => {
    const item = part.trim();
    if (!item) return '';
    const asMatch = /^(?:[A-Za-z_$][\w$]*|type\s+[A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/.exec(item);
    if (asMatch) return asMatch[1];
    return /^type\s+/.test(item) ? '' : item;
  }).filter(Boolean);
  for (const m of text.matchAll(/\bimport\s+([^;'\n]+?)\s+from\s+['"]([^'"]+)['"]/g)) {
    const clause = m[1];
    const spec = m[2];
    const names = [];
    const braces = /\{([^}]*)\}/.exec(clause);
    if (braces) names.push(...parseList(braces[1]));
    const def = /^\s*([A-Za-z_$][\w$]*)\s*(?:,|$)/.exec(clause);
    if (def && !/^\s*\{/.test(clause)) names.push('default');
    add(spec, names);
  }
  for (const m of text.matchAll(/\bexport\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g)) {
    add(m[2], parseList(m[1]));
  }
  return out;
}

function normalizeRel(p) {
  return String(p ?? '').replace(/\\/g, '/').replace(/^\.\//, '');
}

async function walkCode(root, rel = '', out = [], limit = 120) {
  if (out.length >= limit) return out;
  let entries;
  try { entries = await fs.readdir(path.join(root, rel), { withFileTypes: true }); } catch { return out; }
  for (const entry of entries) {
    if (out.length >= limit) break;
    const child = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) await walkCode(root, child, out, limit);
    } else if (entry.isFile() && CODE_EXT.test(entry.name)) {
      out.push(child);
    }
  }
  return out;
}

/**
 * Check whether writing nextContent over rel would drop an export that
 * another workspace file imports. Existing files only; new files are free.
 */
export async function checkExportDrop({ root, rel, nextContent } = {}) {
  const target = normalizeRel(rel);
  if (!root || !target || !CODE_EXT.test(target)) return { ok: true, dropped: [] };
  const abs = path.join(path.resolve(root), target);
  let before = '';
  try { before = await fs.readFile(abs, 'utf8'); } catch { return { ok: true, dropped: [] }; }
  const oldExports = exportedNames(before);
  if (!oldExports.size) return { ok: true, dropped: [] };
  const newExports = exportedNames(nextContent);
  const removed = new Set([...oldExports].filter((name) => !newExports.has(name)));
  if (!removed.size) return { ok: true, dropped: [] };
  const files = await walkCode(path.resolve(root));
  const dropped = new Map();
  for (const file of files) {
    if (normalizeRel(file) === target) continue;
    let text;
    try { text = await fs.readFile(path.join(path.resolve(root), file), 'utf8'); } catch { continue; }
    const imports = importedNames(normalizeRel(file), text);
    for (const [specTarget, names] of imports) {
      const resolved = CODE_EXT.test(specTarget) ? specTarget
        : [`.mjs`, `.js`, `.cjs`].map((ext) => specTarget + ext).find((candidate) => {
          return files.map(normalizeRel).includes(candidate);
        });
      if (normalizeRel(resolved || specTarget) !== target) continue;
      for (const name of names) {
        if (!removed.has(name)) continue;
        if (!dropped.has(name)) dropped.set(name, new Set());
        dropped.get(name).add(file);
      }
    }
  }
  if (!dropped.size) return { ok: true, dropped: [] };
  const list = [...dropped].map(([name, importers]) => ({ name, importers: [...importers].sort() }));
  const reason = `rewriting ${target} would drop export${list.length > 1 ? 's' : ''} ${list.map((d) => `"${d.name}" (imported by ${d.importers.join(', ')})`).join(', ')}. Keep the export in the file and fix the code; nothing was written.`;
  return { ok: false, dropped: list, reason };
}
