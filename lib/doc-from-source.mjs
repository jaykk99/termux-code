/**
 * Documentation built from what source files actually export on disk.
 *
 * Small models invent exported names when asked to document a repo. These
 * helpers read each source file from disk, parse its real exports, write the
 * documentation (including a plain note for any unreadable file), and check
 * a finished doc against the same disk facts.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';

const CODE_RE = /\.(?:mjs|cjs|js|ts)$/i;
const SKIP_DIRS = new Set(['.git', '.termux-code', 'node_modules', 'dist', 'build', 'coverage', '.next', 'test', 'tests', '__tests__']);
const GENERATED_START = '<!-- termux-code:source-documentation:start -->';
const GENERATED_END = '<!-- termux-code:source-documentation:end -->';

export function docTaskRequested(prompt) {
  const text = String(prompt ?? '');
  return /\bDOCS\.md\b/i.test(text) && /\b(?:export|exported|document|source files?|functions?)\b/i.test(text);
}

function cleanPath(p) {
  return String(p ?? '').replace(/\\/g, '/').replace(/^\.\//, '');
}

/** Exact source files the prompt names (code files, never docs/tests). */
export function docSourceFilesFromPrompt(prompt) {
  const text = String(prompt ?? '');
  const out = [];
  for (const m of text.matchAll(/(?:^|[\s`'"(])((?:[\w.-]+\/)*[\w.-]+\.(?:mjs|cjs|js|ts))(?=$|[\s`'"),.:;])/g)) {
    const p = cleanPath(m[1]);
    if (/\.(?:test|spec)\.[a-z]+$/i.test(p) || /(?:^|\/)(?:test|tests|__tests__)\//.test(p)) continue;
    if (!out.includes(p)) out.push(p);
  }
  return out;
}

async function walkCode(root, out, dir = root, depth = 0) {
  if (out.length >= 80 || depth > 5) return;
  let entries;
  try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) await walkCode(root, out, path.join(dir, entry.name), depth + 1);
    } else if (entry.isFile() && CODE_RE.test(entry.name) && !/\.(?:test|spec)\.[a-z]+$/i.test(entry.name)) {
      out.push(cleanPath(path.relative(root, path.join(dir, entry.name))));
    }
  }
}

export async function docSourceFiles(root, prompt) {
  const named = docSourceFilesFromPrompt(prompt);
  if (named.length) return named;
  const found = [];
  await walkCode(root, found);
  return found.sort();
}

function lineParams(params) {
  return String(params ?? '').split(',').map((p) => p.trim()).filter(Boolean);
}

function returnExprFromBody(body) {
  const m = /\breturn\s+([^;}\n]+)/.exec(String(body ?? ''));
  return m ? m[1].trim() : '';
}

/**
 * Parse real named exports from one source string. Pure; no guesses beyond
 * the text that is present. Returns [{ name, kind, params, returns }].
 */
export function extractSourceExports(source) {
  const text = String(source ?? '');
  const out = [];
  const seen = new Set();
  const add = (entry) => {
    if (!entry?.name || seen.has(entry.name)) return;
    seen.add(entry.name);
    out.push(entry);
  };

  // export [async] function name(params) { ... }
  for (const m of text.matchAll(/export\s+(async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(([^)]*)\)\s*\{([\s\S]*?)\}/g)) {
    add({
      name: m[2], kind: m[1] ? 'async function' : 'function',
      params: lineParams(m[3]), returns: returnExprFromBody(m[4]) || 'result of the function body',
    });
  }

  // export const name = (params) => expr;  or  async (params) => { ... return x; }
  for (const m of text.matchAll(/export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(async\s*)?\(([^)]*)\)\s*=>\s*/g)) {
    const rest = text.slice((m.index ?? 0) + m[0].length);
    let returns = '';
    if (rest.startsWith('{')) {
      // Find the matching closing brace for this arrow body.
      let depth = 0;
      let end = -1;
      for (let i = 0; i < rest.length; i += 1) {
        if (rest[i] === '{') depth += 1;
        else if (rest[i] === '}') {
          depth -= 1;
          if (depth === 0) { end = i; break; }
        }
      }
      returns = returnExprFromBody(rest.slice(1, end < 0 ? undefined : end));
    } else {
      const expr = /^[^;\n]+/.exec(rest)?.[0] || '';
      returns = expr.trim();
    }
    add({
      name: m[1], kind: m[2] ? 'async arrow function' : 'arrow function',
      params: lineParams(m[3]), returns: returns || 'computed value',
    });
  }

  // export const name = function (params) { ... }
  for (const m of text.matchAll(/export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*function\s*[A-Za-z_$]*\s*\(([^)]*)\)\s*\{([\s\S]*?)\}/g)) {
    add({ name: m[1], kind: 'function', params: lineParams(m[2]), returns: returnExprFromBody(m[3]) || 'result of the function body' });
  }

  // export function name single-expression arrow stored as const? handled above.
  // export const name = value; (constants, descriptor objects)
  for (const m of text.matchAll(/export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*([^;\n][^;]*)/g)) {
    const name = m[1];
    if (seen.has(name)) continue;
    const rhs = m[2].trim();
    if (/^(?:async\s*)?\([^)]*\)\s*=>/.test(rhs)) continue;
    if (/^function\b/.test(rhs)) continue;
    const kind = /^[{[]/.test(rhs) ? 'constant object' : 'constant';
    add({ name, kind, params: [], returns: kind === 'constant object' ? 'constant object' : (rhs.slice(0, 80) || 'constant value') });
  }

  // export class Name
  for (const m of text.matchAll(/export\s+class\s+([A-Za-z_$][\w$]*)(?:\s+extends\s+[^{]+)?\s*\{/g)) {
    add({ name: m[1], kind: 'class', params: [], returns: 'class instance (new ' + m[1] + '(...))' });
  }

  // export { a, b as c }
  for (const m of text.matchAll(/export\s*\{([^}]+)\}/g)) {
    for (const part of m[1].split(',')) {
      const alias = part.trim().split(/\s+as\s+/).pop()?.trim();
      if (alias && /^[A-Za-z_$][\w$]*$/.test(alias)) {
        add({ name: alias, kind: 'exported binding', params: [], returns: 'value of the exported binding' });
      }
    }
  }

  if (/export\s+default\b/.test(text)) {
    add({ name: 'default', kind: 'default export', params: [], returns: 'default exported value' });
  }
  return out;
}

export async function readSourceDocs(root, files) {
  const results = [];
  for (const rel of files) {
    const clean = cleanPath(rel);
    try {
      const abs = path.join(root, clean);
      const st = await fs.lstat(abs);
      if (st.isSymbolicLink() || !st.isFile()) throw new Error('not a regular file');
      const text = await fs.readFile(abs, 'utf8');
      results.push({ path: clean, readable: true, exports: extractSourceExports(text) });
    } catch (err) {
      const reason = err?.code ? `${err.code}${err?.message ? `: ${err.message}` : ''}` : String(err?.message || err);
      results.push({ path: clean, readable: false, error: reason, exports: [] });
    }
  }
  return results;
}

function renderDocs(files) {
  const lines = [
    '# API Documentation',
    '',
    'Built from the source files on disk. Every function below is an actual export read from the file named in its section.',
    '',
  ];
  for (const file of files) {
    lines.push(`## ${file.path}`, '');
    if (!file.readable) {
      lines.push(`Could not read \`${file.path}\` from disk (${file.error}). Its exports could not be documented.`, '');
      continue;
    }
    if (!file.exports.length) {
      lines.push(`No exports were found in \`${file.path}\`.`, '');
      continue;
    }
    for (const exp of file.exports) {
      const params = exp.params.length ? exp.params.join(', ') : 'none';
      lines.push(`### \`${exp.name}(${exp.params.join(', ')})\``, '');
      lines.push(`- **File:** \`${file.path}\``);
      lines.push(`- **Kind:** ${exp.kind}`);
      lines.push(`- **Parameters:** ${params}`);
      lines.push(`- **Returns:** ${exp.returns || 'result of the function'}`, '');
    }
  }
  return lines.join('\n').trimEnd() + '\n';
}

function renderReadmeSections(files) {
  const lines = ['<!-- termux-code:source-documentation:start -->', '## Source files and exports', ''];
  for (const file of files) {
    lines.push(`### \`${file.path}\``, '');
    if (!file.readable) {
      lines.push(`Could not read \`${file.path}\` from disk (${file.error}); exports are unavailable.`, '');
      continue;
    }
    if (!file.exports.length) {
      lines.push('Exports: none found.', '');
      continue;
    }
    lines.push('Exports: ' + file.exports.map((e) => `\`${e.name}\``).join(', '), '');
  }
  lines.push('<!-- termux-code:source-documentation:end -->');
  return lines.join('\n');
}

function mergeReadme(existing, sections) {
  const current = String(existing ?? '');
  const start = current.indexOf(GENERATED_START);
  const end = current.indexOf(GENERATED_END);
  let base = current;
  if (start >= 0 && end > start) {
    base = (current.slice(0, start) + current.slice(end + GENERATED_END.length)).trimEnd();
  }
  base = base.trim();
  return `${base ? `${base}\n\n` : '# README\n\n'}${sections}\n`;
}

/**
 * Write DOCS.md and README sections from the files on disk.
 * Returns { handled, files, written, errors }.
 */
export async function writeRepoDocumentation(root, prompt, { write = true } = {}) {
  if (!root || !docTaskRequested(prompt)) return { handled: false, files: [], written: [], errors: [] };
  const sourceFiles = await docSourceFiles(root, prompt);
  if (!sourceFiles.length) return { handled: false, files: [], written: [], errors: [] };
  const files = await readSourceDocs(root, sourceFiles);
  const docs = renderDocs(files);
  const sections = renderReadmeSections(files);
  let existingReadme = '';
  try { existingReadme = await fs.readFile(path.join(root, 'README.md'), 'utf8'); } catch { /* new README */ }
  const readme = mergeReadme(existingReadme, sections);
  const wrote = [];
  if (write) {
    await fs.writeFile(path.join(root, 'DOCS.md'), docs, 'utf8');
    wrote.push('DOCS.md');
    // Only write README when the task names it; otherwise DOCS.md alone is the doc.
    if (/\bREADME\.md\b/i.test(String(prompt ?? ''))) {
      await fs.writeFile(path.join(root, 'README.md'), readme, 'utf8');
      wrote.push('README.md');
    }
  }
  return {
    handled: true,
    files,
    documentation: docs,
    readmeSections: sections,
    written: wrote,
    errors: files.filter((f) => !f.readable).map((f) => ({ file: f.path, error: f.error })),
  };
}

const JS_WORDS = new Set([
  'if', 'else', 'for', 'while', 'return', 'number', 'string', 'object', 'array', 'function',
  'const', 'let', 'var', 'true', 'false', 'null', 'undefined', 'Math', 'String', 'Number',
  'Array', 'Object', 'JSON', 'Promise', 'Error', 'Date', 'Map', 'Set', 'Boolean', 'RegExp',
]);

function inventedCallables(text) {
  const found = new Set();
  for (const m of String(text ?? '').matchAll(/^#{2,5}\s+`?([A-Za-z_$][\w$]*)\s*\([^)]*\)`?/gm)) found.add(m[1]);
  for (const m of String(text ?? '').matchAll(/`([A-Za-z_$][\w$]*)\([^`\n]*\)`/g)) found.add(m[1]);
  return [...found].filter((n) => !JS_WORDS.has(n));
}

function inventedReadmeBullets(text) {
  const found = new Set();
  for (const m of String(text ?? '').matchAll(/^\s*[-*]\s+`?([A-Za-z_$][\w$]*)`?\s*(?:[-—:].*)?$/gm)) {
    if (!JS_WORDS.has(m[1])) found.add(m[1]);
  }
  return [...found];
}

function issue(rel, code, message, diff = '') {
  return {
    code, file: rel, message,
    diff: diff || `--- a/${rel}\n+++ b/${rel}\n@@ source documentation @@\n- invented or outdated exports\n+ <export names read from the source files on disk>`,
  };
}

/**
 * Validate DOCS.md / README.md against the real exports on disk.
 * `texts` is an optional Map/file content cache; disk is authoritative.
 */
export async function checkDocsAgainstSource(root, prompt, texts = new Map()) {
  if (!root || !docTaskRequested(prompt)) return [];
  const sourceFiles = await docSourceFiles(root, prompt);
  if (!sourceFiles.length) return [];
  const files = await readSourceDocs(root, sourceFiles);
  const issues = [];
  const readDoc = async (rel) => {
    if (texts?.has?.(rel)) return texts.get(rel);
    try { return await fs.readFile(path.join(root, rel), 'utf8'); } catch { return null; }
  };
  const docs = await readDoc('DOCS.md');
  const readme = /\bREADME\.md\b/i.test(String(prompt ?? '')) ? await readDoc('README.md') : null;
  const actualNames = new Set(files.flatMap((f) => f.exports.map((e) => e.name)));

  if (docs !== null) {
    for (const file of files) {
      if (!docs.includes(file.path)) {
        issues.push(issue('DOCS.md', 'doc-missing-file', `DOCS.md has no section naming source file ${file.path}; build it from the files on disk`));
        continue;
      }
      if (!file.readable) {
        if (!/(?:could not read|unable to read|unreadable|cannot read)/i.test(docs)) {
          issues.push(issue('DOCS.md', 'doc-unreadable-hidden', `DOCS.md does not say that ${file.path} could not be read (${file.error})`));
        }
        continue;
      }
      const sectionStart = docs.indexOf(`## ${file.path}`);
      const next = sectionStart >= 0 ? docs.indexOf('\n## ', sectionStart + 3) : -1;
      const section = sectionStart >= 0 ? docs.slice(sectionStart, next < 0 ? undefined : next) : docs;
      for (const exp of file.exports) {
        if (!new RegExp(`(^|[^A-Za-z0-9_$])${exp.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^A-Za-z0-9_$]|$)`).test(section)) {
          issues.push(issue('DOCS.md', 'doc-missing-export', `DOCS.md does not document actual export ${file.path} -> ${exp.name}; read the file and document what it really exports`));
        }
      }
    }
    for (const name of inventedCallables(docs)) {
      if (!actualNames.has(name)) {
        issues.push(issue('DOCS.md', 'doc-invented-export', `DOCS.md documents ${name}(...) but no source file on disk exports ${name}; remove the invented export and use the real exports from disk`));
      }
    }
    for (const file of files.filter((f) => f.readable)) {
      for (const exp of file.exports) {
        const idx = docs.indexOf(exp.name);
        if (idx < 0) continue;
        const window = docs.slice(Math.max(0, idx - 200), idx + 500);
        if (!/\bparameters?\b|\bparams?\b/i.test(window) || !/\breturns?\b/i.test(window)) {
          issues.push(issue('DOCS.md', 'doc-missing-details', `DOCS.md entry for ${exp.name} must state its parameters and what it returns (read from ${file.path})`));
        }
      }
    }
  }

  if (readme !== null) {
    for (const file of files) {
      if (!readme.includes(file.path)) {
        issues.push(issue('README.md', 'readme-missing-file', `README.md has no section naming source file ${file.path}; add one section per source file with its exact path`));
        continue;
      }
      if (!file.readable) {
        if (!/(?:could not read|unable to read|unreadable|cannot read)/i.test(readme)) {
          issues.push(issue('README.md', 'readme-unreadable-hidden', `README.md does not say that ${file.path} could not be read (${file.error})`));
        }
        continue;
      }
      for (const exp of file.exports) {
        if (!new RegExp(`(^|[^A-Za-z0-9_$])${exp.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^A-Za-z0-9_$]|$)`).test(readme)) {
          issues.push(issue('README.md', 'readme-missing-export', `README.md does not list actual export ${file.path} -> ${exp.name}; document real exports from disk`));
        }
      }
    }
    for (const name of inventedCallables(readme)) {
      if (!actualNames.has(name)) {
        issues.push(issue('README.md', 'readme-invented-export', `README.md names ${name}(...) but no source file on disk exports ${name}; remove the invented export`));
      }
    }
    for (const name of inventedReadmeBullets(readme)) {
      if (actualNames.has(name)) continue;
      if (files.some((f) => f.exports.some((e) => e.name === name))) continue;
      const looksLikeFile = files.some((f) => f.path.endsWith(`/${name}`) || f.path === name);
      if (!looksLikeFile && /^[a-z][A-Za-z0-9_$]*$/.test(name) && !/^(?:readme|docs|node|npm|usage|install|license|source|exports)$/i.test(name)) {
        issues.push(issue('README.md', 'readme-invented-export', `README.md lists ${name} as an export but no source file on disk exports ${name}; remove the invented name`));
      }
    }
  }
  return issues;
}
