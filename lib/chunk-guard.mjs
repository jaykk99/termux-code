/**
 * Append-chunk corruption guard (live 2026-12-17).
 *
 * Chunked writing (write_file chunk 1, append_file the rest) failed two
 * ways in one verification run:
 *  - jobs/test/store.test.mjs: a second WHOLE test file was appended
 *    after the first (duplicate imports from a different path, a second
 *    describe('Store')), tests failed on the bogus import, and the
 *    model misdiagnosed it as an import-path problem instead of a seam.
 *  - search/research.md: chunks glued with no newline
 *    (".../nodejs/LTS## Current LTS Version"), a duplicated conclusion,
 *    and the run exited 0 unverified.
 *
 * This module is pure text analysis + repair, called by the write tools
 * BEFORE anything lands:
 *  - repairChunk() fixes the safe seams (missing newline at the join,
 *    literal \n seams, glued Markdown headings, identical duplicate
 *    imports) and reports every repair with its line number.
 *  - It REJECTS a chunk that would corrupt an existing file: a second
 *    file appended to a complete one (chunk starts with imports the
 *    file already has), a duplicate const/let/class declaration, or a
 *    chunk that is a near-copy of what is already on disk. The reject
 *    message names the exact seam line so the model fixes the seam,
 *    not the import path.
 *  - seamIssuesInText() finds the same corruption in a file already on
 *    disk, for the test-failure diagnosis aid: when a check fails, the
 *    result names the seam/duplicate location in the referenced file.
 */
import { writeCompleteness } from './large-write.mjs';

const JS_EXTS = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx']);
const MD_EXTS = new Set(['.md', '.markdown', '.txt', '.rst']);

export function extOf(path) {
  const m = /\.([A-Za-z0-9]+)$/.exec(String(path ?? ''));
  return m ? '.' + m[1].toLowerCase() : '';
}
export const isJsPath = (p) => JS_EXTS.has(extOf(p));
export const isMdPath = (p) => MD_EXTS.has(extOf(p));

function lineOf(text, index) {
  let n = 1;
  for (let i = 0; i < index && i < text.length; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
}
const normLine = (s) => String(s).trim().replace(/\s+/g, ' ');

/** Import statements (JS + Python), with 1-based line numbers. */
export function importsIn(text, path = '') {
  const out = [];
  const lines = String(text ?? '').split('\n');
  lines.forEach((line, i) => {
    const t = line.trim();
    const js = /^import\s+(?:[^'"]+\s+from\s+)?['"]([^'"]+)['"]/.exec(t) ||
      /^(?:const|let|var)\s+[^=]+=\s*require\(\s*['"]([^'"]+)['"]\s*\)/.exec(t);
    const py = /^(?:from\s+([\w.]+)\s+import\b|import\s+([\w.,\s]+))/.exec(t);
    if (isJsPath(path) || !path) {
      if (js) out.push({ line: i + 1, text: normLine(t), source: js[1] });
    }
    if (extOf(path) === '.py' && py) {
      out.push({ line: i + 1, text: normLine(t), source: py[1] || py[2].trim() });
    }
  });
  return out;
}

/** Top-level const/let/class declarations (redeclaration = SyntaxError). */
export function declarationsIn(text) {
  const out = [];
  String(text ?? '').split('\n').forEach((line, i) => {
    const m = /^(?:export\s+)?(?:default\s+)?(const|let|class)\s+([A-Za-z_$][\w$]*)/.exec(line);
    if (m) out.push({ line: i + 1, kind: m[1], name: m[2] });
  });
  return out;
}

/** describe/test/it block names, for duplicate-suite detection. */
export function suitesIn(text) {
  const out = [];
  String(text ?? '').split('\n').forEach((line, i) => {
    const m = /^\s*(describe|test|it)\s*\(\s*(['"`])((?:(?!\2).)*)\2/.exec(line);
    if (m) out.push({ line: i + 1, kind: m[1], name: m[3] });
  });
  return out;
}

/**
 * Corruption already present in a whole file: duplicate imports,
 * duplicate declarations, duplicate suites, glued Markdown headings,
 * literal \n seams. Returns [{kind, line, detail}].
 */
export function seamIssuesInText(text, path = '') {
  const s = String(text ?? '');
  const issues = [];
  const seenImport = new Map();
  for (const imp of importsIn(s, path)) {
    if (seenImport.has(imp.text)) {
      issues.push({ kind: 'duplicate-import', line: imp.line, detail: `duplicate import at line ${imp.line} (first at line ${seenImport.get(imp.text)}): ${imp.text}` });
    } else seenImport.set(imp.text, imp.line);
  }
  const seenDecl = new Map();
  for (const d of declarationsIn(s)) {
    if (seenDecl.has(d.name)) {
      issues.push({ kind: 'duplicate-declaration', line: d.line, detail: `duplicate declaration of ${d.name} at line ${d.line} (first at line ${seenDecl.get(d.name)}) — a second copy of the file was likely appended` });
    } else seenDecl.set(d.name, d.line);
  }
  const seenSuite = new Map();
  for (const suite of suitesIn(s)) {
    const key = `${suite.kind}:${suite.name}`;
    if (suite.kind === 'describe' && seenSuite.has(key)) {
      issues.push({ kind: 'duplicate-suite', line: suite.line, detail: `duplicate describe('${suite.name}') at line ${suite.line} (first at line ${seenSuite.get(key)}) — a second test file was likely appended after the first` });
    } else if (!seenSuite.has(key)) seenSuite.set(key, suite.line);
  }
  // Imports appearing after substantial code + an earlier import block:
  // the classic second-file seam.
  const imps = importsIn(s, path);
  if (imps.length > 1) {
    const lines = s.split('\n');
    for (const imp of imps.slice(1)) {
      const between = lines.slice(imps[0].line, imp.line - 1).filter((l) => l.trim() && !/^\s*(import|export\s*\{|\/\/)/.test(l));
      if (between.length >= 5 && imp.line - imps[0].line > 10) {
        issues.push({ kind: 'import-seam', line: imp.line, detail: `import at line ${imp.line} (${imp.text}) appears after ${between.length} lines of code — this is the seam where a second file/chunk was appended; the failure is the seam, not this import's path` });
      }
    }
  }
  if (isMdPath(path) || !path) {
    for (const m of s.matchAll(/[^\s#](#{1,6})\s+\S/g)) {
      // Skip code fences' contents crudely: a glued heading has prose/URL before it.
      issues.push({ kind: 'glued-heading', line: lineOf(s, m.index), detail: `glued Markdown heading at line ${lineOf(s, m.index)}: "...${s.slice(Math.max(0, m.index - 24), m.index + 24).replace(/\n/g, ' ')}..." (missing newline before ${m[1]})` });
    }
  }
  for (const m of s.matchAll(/\\n(?=#{1,6}\s|import\s|export\s|describe\s*\(|function\s|const\s|class\s)/g)) {
    issues.push({ kind: 'literal-newline-seam', line: lineOf(s, m.index), detail: `literal \\n seam at line ${lineOf(s, m.index)} (the two characters backslash-n instead of a newline)` });
  }
  return issues.sort((a, b) => a.line - b.line);
}

/** Repair glued Markdown headings + literal \n seams inside text. */
export function repairSeamsInText(text, path = '') {
  const repairs = [];
  let s = String(text ?? '');
  // Literal \n before a heading/statement starter is a seam, not content.
  s = s.replace(/\\n(?=#{1,6}\s|import\s|export\s|describe\s*\(|function\s|const\s|class\s)/g, (m, offset) => {
    repairs.push(`literal \\n seam at line ${lineOf(s, offset)} turned into a real newline`);
    return '\n';
  });
  if (isMdPath(path)) {
    // ".../LTS## Current" / "File finished.## Conclusion": heading glued
    // to the previous chunk. Only when the hashes follow a non-space,
    // non-hash char and a heading word follows — "#tag" prose untouched.
    s = s.replace(/([^\s#])(#{1,6})(\s+[A-Z])/g, (m, before, hashes, rest, offset) => {
      repairs.push(`glued heading at line ${lineOf(s, offset)} split onto its own line (${hashes}${rest.trim()}...)`);
      return `${before}\n\n${hashes}${rest}`;
    });
    // Literal \n anywhere in prose markdown is a chunk seam.
    if (/\\n/.test(s) && !s.includes('```')) {
      const n = (s.match(/\\n/g) || []).length;
      s = s.replace(/\\n/g, '\n');
      repairs.push(`${n} literal \\n seam(s) turned into real newlines`);
    }
  }
  return { text: s, repairs };
}

/** Remove identical duplicate import lines (keep the first). */
export function dedupeImports(text, path = '', alreadyPresent = new Set()) {
  const seen = new Set(alreadyPresent);
  const repairs = [];
  const kept = [];
  String(text ?? '').split('\n').forEach((line, i) => {
    const t = normLine(line);
    const isImport = importsIn(line, path).length > 0;
    if (isImport && seen.has(t)) {
      repairs.push(`duplicate import dropped at chunk line ${i + 1}: ${t}`);
      return;
    }
    if (isImport) seen.add(t);
    kept.push(line);
  });
  return { text: kept.join('\n'), repairs };
}

function overlapRatio(before, chunk) {
  const norm = (s) => new Set(String(s).split('\n').map(normLine).filter((l) => l.length > 3));
  const a = norm(before);
  const b = [...norm(chunk)];
  if (!b.length || !a.size) return 0;
  return b.filter((l) => a.has(l)).length / b.length;
}

/**
 * Guard one append chunk against the existing file content.
 * Returns { ok:true, chunk, repairs[] } or { ok:false, error } where
 * error names the exact seam line and the fix. Nothing here writes.
 */
export function guardAppendChunk({ path = '', before = '', chunk = '' } = {}) {
  const repairs = [];
  let next = String(chunk ?? '');
  const beforeText = String(before ?? '');
  const seamLine = beforeText ? beforeText.split('\n').length : 1;

  // Exact duplicate chunk (loop class, 2026-12-18): the same chunk
  // appended again — often under the near-copy size floor — grows
  // the file with a second copy and counted as write progress, so
  // every loop guard reset. A chunk already present verbatim as a
  // contiguous block is a repeat, not a continuation.
  const trimmedChunk = next.trim();
  if (beforeText.trim() && trimmedChunk.length >= 40 && beforeText.includes(trimmedChunk)) {
    return { ok: false, error: `append_file rejected: this exact chunk is already in ${path} (seam at line ${seamLine}) — appending it again would duplicate it. Nothing was written. Append only the NEW lines that are not already there, verify the file, or use edit_file for a change.` };
  }

  // A chunk that is mostly a copy of what is already on disk is a
  // restart, not a continuation (the store.test.mjs failure).
  if (beforeText.trim() && next.trim().length > 120 && overlapRatio(beforeText, next) >= 0.7) {
    return { ok: false, error: `append_file rejected: this chunk is a near-copy of ${path} already on disk (seam at line ${seamLine}) — appending it would duplicate the file. Nothing was written. Read the file, then append only the NEW lines that are not already there, or use edit_file for a change.` };
  }

  // Second whole file appended to a complete file: chunk opens with
  // imports while the file already has imports and balanced/complete.
  const chunkImports = importsIn(next, path);
  const beforeImports = importsIn(beforeText, path);
  const firstCode = next.split('\n').find((l) => l.trim() && !l.trim().startsWith('//'));
  const chunkStartsWithImport = Boolean(firstCode && importsIn(firstCode, path).length);
  const beforeComplete = beforeText.trim() && writeCompleteness(beforeText, { path }).complete;
  if (beforeComplete && beforeImports.length && chunkStartsWithImport) {
    const dupSuites = suitesIn(next).filter((s) => s.kind === 'describe' &&
      suitesIn(beforeText).some((b) => b.kind === 'describe' && b.name === s.name));
    return { ok: false, error: `append_file rejected: ${path} is already a complete file (${seamLine} lines, imports at line ${beforeImports[0].line}) and this chunk starts with another import (${normLine(firstCode)}) at the seam, line ${seamLine + 1}${dupSuites.length ? `, and repeats describe('${dupSuites[0].name}')` : ''} — that appends a second whole file after the first and corrupts it. Nothing was written. The existing file stays valid: append only new code that belongs after line ${seamLine} (no import block), or edit_file the part that must change.` };
  }

  // Duplicate const/let/class declaration = guaranteed SyntaxError.
  const beforeDecls = new Map(declarationsIn(beforeText).map((d) => [d.name, d.line]));
  for (const d of declarationsIn(next)) {
    if (beforeDecls.has(d.name)) {
      return { ok: false, error: `append_file rejected: chunk redeclares ${d.kind} ${d.name} (chunk line ${d.line}, seam at line ${seamLine + d.line - 1} of ${path}; first declared at line ${beforeDecls.get(d.name)}). Appending it would corrupt the valid file with a duplicate-declaration SyntaxError. Nothing was written. Rename the new declaration or edit the existing one instead.` };
    }
  }

  // Safe repairs: literal seams / glued headings inside the chunk,
  // identical duplicate imports, missing newline at the join.
  const seamRepair = repairSeamsInText(next, path);
  next = seamRepair.text;
  repairs.push(...seamRepair.repairs);
  const deduped = dedupeImports(next, path, new Set(beforeImports.map((i) => i.text)));
  next = deduped.text;
  repairs.push(...deduped.repairs);
  if (beforeText && !beforeText.endsWith('\n') && next && !next.startsWith('\n')) {
    const chunkHead = next.trimStart();
    const statementStart = /^(#{1,6}\s|import\s|export\s|describe\s*\(|test\s*\(|it\s*\(|function\s|const\s|let\s|var\s|class\s|[-*]\s|\d+[.)]\s)/.test(chunkHead);
    const beforeEndsSentence = /[.!?;:}>\])"']$/.test(beforeText.trimEnd());
    if (statementStart || beforeEndsSentence || isMdPath(path)) {
      next = '\n' + next;
      repairs.push(`missing newline at the seam (line ${seamLine}) inserted so the chunk does not glue onto the previous line`);
    }
  }
  return { ok: true, chunk: next, repairs };
}

/**
 * Guard a full write_file/edit result: repair seams + duplicate imports
 * in place (the write still lands; a syntax error in genuinely new code
 * stays the model's to fix, as before). Returns { text, repairs, issues }.
 */
export function guardWholeText({ path = '', text = '' } = {}) {
  const seamRepair = repairSeamsInText(text, path);
  const deduped = dedupeImports(seamRepair.text, path);
  return {
    text: deduped.text,
    repairs: [...seamRepair.repairs, ...deduped.repairs],
    issues: seamIssuesInText(deduped.text, path),
  };
}

/**
 * Diagnosis aid for a failed check/test run: find workspace files named
 * in the failure output and report seam corruption in them, so the
 * model fixes the seam instead of chasing an import path.
 * `readFile(rel)` returns text or null. Pure apart from that callback.
 */
export async function diagnoseSeamFailure(output, readFile) {
  const text = String(output ?? '');
  if (!/error|fail|Cannot find|SyntaxError|ERR_/i.test(text)) return '';
  const candidates = new Set();
  for (const m of text.matchAll(/(?:^|[\s('"])((?:[\w.-]+\/)*[\w.-]+\.(?:mjs|cjs|js|ts|tsx|jsx|py|md))\b/gm)) {
    if (!m[1].includes('node_modules')) candidates.add(m[1]);
  }
  const notes = [];
  for (const rel of [...candidates].slice(0, 6)) {
    let body = null;
    try { body = await readFile(rel); } catch { body = null; }
    if (!body) continue;
    const issues = seamIssuesInText(body, rel)
      .filter((i) => ['duplicate-import', 'duplicate-declaration', 'duplicate-suite', 'import-seam', 'glued-heading', 'literal-newline-seam'].includes(i.kind));
    for (const issue of issues.slice(0, 4)) notes.push(`${rel}: ${issue.detail}`);
  }
  if (!notes.length) return '';
  return `[seam diagnosis] The failure is likely append-chunk corruption, not the import path or the test logic:\n${notes.map((n) => `- ${n}`).join('\n')}\nFix the seam: remove the duplicated second copy / repair the glued line in that file (read it first), then rerun the check.`;
}
