/**
 * Prompt-level shortcuts: `!command` runs a shell command and `@path` pulls a
 * file into the next request. Both are deliberately local operations — no
 * model call happens just to decide what the user meant.
 */

import { promises as fs, readdirSync } from 'node:fs';
import path from 'node:path';
import { resolveSafe } from './safe-path.mjs';

export const MENTION_LIMIT = 24_000;

/** `!git status` → "git status"; anything else → null. */
export function parseShellPrompt(input) {
  const text = String(input ?? '').trimStart();
  const m = text.match(/^!\s*([\s\S]+)$/);
  return m ? m[1].trim() : null;
}

/** `@src/app.js explain` → { path: 'src/app.js', rest: 'explain' }. */
export function parseFileMention(input) {
  const text = String(input ?? '');
  const m = text.match(/^@([^\s]+)(?:\s+([\s\S]*))?$/);
  return m ? { path: m[1], rest: (m[2] || '').trim() } : null;
}

/** Read a mentioned file and turn it into a normal user prompt. */
export async function expandFileMention(input, root, { maxChars = MENTION_LIMIT } = {}) {
  const parsed = parseFileMention(input);
  if (!parsed) return null;
  const absolute = await resolveSafe(root, parsed.path);
  const stat = await fs.stat(absolute);
  if (!stat.isFile()) throw new Error(`${parsed.path} is not a file`);
  const raw = await fs.readFile(absolute, 'utf8');
  const truncated = raw.length > maxChars;
  const body = truncated ? raw.slice(0, maxChars) + '\n… [file truncated; read it with read_file for the rest]' : raw;
  return {
    path: path.relative(root, absolute).replace(/\\/g, '/') || parsed.path,
    bytes: raw.length,
    truncated,
    prompt: [
      `File: ${parsed.path}`,
      '```',
      body,
      '```',
      parsed.rest || 'Explain what this file does and the parts that matter.',
    ].join('\n'),
  };
}

const SKIP_DIRS = new Set(['.git', 'node_modules', '.termux-code', 'dist', 'build', 'out', 'target']);

/** Synchronous, bounded repo walk used by Tab completion in the line editor. */
export function fileCompletions(prefix = '', root = process.cwd(), { limit = 60 } = {}) {
  const base = String(prefix || '').replace(/\\/g, '/').replace(/^\.\//, '');
  const out = [];
  const walk = (dir, rel) => {
    if (out.length >= limit) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.startsWith('.') && entry.name !== '.env.example') continue;
      const next = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(path.join(dir, entry.name), next);
      } else if (!base || next.startsWith(base)) {
        out.push(next);
        if (out.length >= limit) return;
      }
    }
  };
  walk(root, '');
  return out;
}

/** Insert the common prefix (or the single match) for an `@` token at cursor. */
export function completeFileMention(line, cursor, root = process.cwd(), { limit = 60 } = {}) {
  const before = String(line ?? '').slice(0, cursor);
  const m = before.match(/(^|\s)@([^\s]*)$/);
  if (!m) return null;
  const prefix = m[2];
  const matches = fileCompletions(prefix, root, { limit });
  if (!matches.length) return null;
  let insert;
  if (matches.length === 1) insert = matches[0] + ' ';
  else {
    let common = matches[0];
    for (const item of matches.slice(1)) {
      let i = 0;
      while (i < common.length && i < item.length && common[i] === item[i]) i += 1;
      common = common.slice(0, i);
    }
    if (common.length <= prefix.length) return { text: line, cursor, matches, unchanged: true };
    insert = common;
  }
  const after = String(line ?? '').slice(cursor);
  const next = before.slice(0, before.length - prefix.length) + insert + after;
  return { text: next, cursor: before.length - prefix.length + insert.length, matches };
}
