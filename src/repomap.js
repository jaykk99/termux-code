// Lightweight, cached repository map so the model can orient itself with fewer tool calls.

import fs from 'node:fs';
import path from 'node:path';

const IGNORE_DIRS = new Set(['node_modules', '.git', '.termux-code', 'dist', 'build', '.next', '.cache', 'coverage']);
const SOURCE_EXTS = new Set(['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.py', '.go', '.rs', '.java', '.rb', '.sh']);
const MAX_FILES = 60;
const MAX_FILE_BYTES = 64 * 1024;
const TTL_MS = 15_000;

const cache = new Map();

function walk(dir, out, rootDir, limit) {
  if (out.length >= limit) return;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (out.length >= limit) return;
    if (IGNORE_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out, rootDir, limit);
    else if (entry.isFile() && SOURCE_EXTS.has(path.extname(entry.name))) {
      out.push(path.relative(rootDir, full));
    }
  }
}

function extractSymbols(relPath, text) {
  const symbols = [];
  const ext = path.extname(relPath);
  if (ext === '.py') {
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)|^\s*class\s+([A-Za-z_]\w*)/);
      if (m) symbols.push((m[2] ? 'class ' : 'fn ') + (m[1] || m[2]));
      if (symbols.length >= 6) break;
    }
    return symbols;
  }
  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    const m = line.match(
      /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(function\*?|class|const|let|var|def|func|fn)\s+([A-Za-z_$][\w$]*)/
    );
    if (m) {
      const kind = m[1] === 'class' ? 'class' : m[1] === 'function' || m[1] === 'function*' || m[1] === 'func' || m[1] === 'fn' ? 'fn' : null;
      if (kind && (kind === 'class' || line.includes('(') || /=\s*(async\s*)?(\(|function)/.test(line) || m[1] === 'const')) {
        symbols.push(`${kind} ${m[2]}`);
      }
    }
    if (symbols.length >= 6) break;
  }
  return symbols;
}

export function invalidateRepoMap() {
  cache.clear();
}

/**
 * Build (or reuse) a compact workspace overview: paths, line counts, and key symbols.
 */
export function buildRepoMap(rootDir, { maxChars = 1800, force = false } = {}) {
  const key = path.resolve(rootDir);
  const hit = cache.get(key);
  if (!force && hit && Date.now() - hit.at < TTL_MS) return hit.text;

  const files = [];
  walk(key, files, key, MAX_FILES);
  files.sort();

  const lines = [];
  for (const rel of files) {
    let buf;
    try {
      buf = fs.readFileSync(path.join(key, rel));
    } catch {
      continue;
    }
    if (buf.length > MAX_FILE_BYTES || buf.includes(0)) continue;
    const text = buf.toString('utf8');
    const lineCount = text.split(/\r?\n/).length;
    const symbols = extractSymbols(rel, text);
    lines.push(`- ${rel} (${lineCount} lines)${symbols.length ? `: ${symbols.join(', ')}` : ''}`);
  }

  let text = lines.length
    ? lines.join('\n')
    : '(no source files found yet)';

  if (text.length > maxChars) {
    text = `${text.slice(0, maxChars)}\n... [map truncated]`;
  }
  if (files.length >= MAX_FILES) {
    text += `\n... [showing first ${MAX_FILES} files]`;
  }

  cache.set(key, { text, at: Date.now() });
  return text;
}
