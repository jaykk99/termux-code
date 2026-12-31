/**
 * Round 31: split a small multi-file build into 3-5 green slices.
 *
 * Each slice writes code and ends with a real passing test. A slice that ends
 * done/verified with a passing test counts on its own; a failed slice is named
 * with its real reason and is not counted. Budgets are per slice and overall.
 * Pure planning/formatting helpers; the CLI owns turn calls and test runs.
 */
import fs from 'node:fs';
import path from 'node:path';

export const SLICE_BUDGET_DEFAULT_MS = 480_000;
export const OVERALL_WALL_DEFAULT_MS = 1_800_000;
export const SLICE_MIN_MS = 5_000;
export const SLICE_MAX_MS = 3_600_000;
export const OVERALL_MAX_MS = 7_200_000;
export const SLICE_COUNT = 6;
export const SLICE_DEFAULT_COUNT = 1;
export const SLICE_MIN_COUNT = 3;
export const SLICE_MAX_COUNT = 6;
export const SLICE_TARGET_NEW_LINES = 600;

function positiveMs(value, fallback, lo, hi) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.max(lo, Math.min(hi, Math.round(n)));
}

/** Per-slice and overall wall budgets. CLI seconds win; env is milliseconds. */
export function resolveSliceBudgets({ args = {}, env = process.env } = {}) {
  const sliceArgs = args?.sliceBudget;
  const overallArgs = args?.overallWall;
  const perSliceMs = sliceArgs !== null && sliceArgs !== undefined && sliceArgs !== ''
    ? positiveMs(Number(sliceArgs) * 1000, SLICE_BUDGET_DEFAULT_MS, SLICE_MIN_MS, SLICE_MAX_MS)
    : positiveMs(env?.TERMUX_CODE_SLICE_BUDGET_MS, SLICE_BUDGET_DEFAULT_MS, SLICE_MIN_MS, SLICE_MAX_MS);
  const overallMs = overallArgs !== null && overallArgs !== undefined && overallArgs !== ''
    ? positiveMs(Number(overallArgs) * 1000, OVERALL_WALL_DEFAULT_MS, SLICE_MIN_MS, OVERALL_MAX_MS)
    : positiveMs(env?.TERMUX_CODE_OVERALL_WALL_MS, OVERALL_WALL_DEFAULT_MS, SLICE_MIN_MS, OVERALL_MAX_MS);
  return { perSliceMs, overallMs: Math.max(overallMs, perSliceMs) };
}

export function sliceMsLabel(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return '';
  const totalSec = Math.round(n / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return sec ? `${min}m${sec}s` : `${min}m`;
}

/** Extract deliverable filenames named in the prompt. */
export function extractPromptFiles(prompt) {
  const text = String(prompt ?? '');
  const out = [];
  const add = (raw) => {
    const f = String(raw || '').replace(/^[`'"(]+|[`'".,;:)]+$/g, '').replace(/^\.\//, '');
    if (!f || f.includes('..') || /^node:/.test(f)) return;
    if (/(?:^|\/)(?:node_modules|\.termux-code|\.git)\//.test(f)) return;
    if (!out.includes(f)) out.push(f);
  };
  const re = /(?:^|[\s`'"(])((?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+\.(?:mjs|js|json|md|html|css|py|sh|ya?ml))(?=$|[\s`'".,;:)])/g;
  for (const m of text.matchAll(re)) add(m[1]);
  return out;
}

function splitItems(raw) {
  const items = String(raw ?? '')
    .split(/;\s*/)
    .map((s) => s.replace(/^[-*+]\s*/, '').replace(/\s+/g, ' ').replace(/[.;]+$/, '').trim())
    .filter((s) => s.length > 1);
  return [...new Set(items)];
}

function splitExports(prompt, testFile) {
  const text = String(prompt ?? '');
  const m = /\b(?:exporting|must export|export):/i.exec(text);
  if (!m) return [];
  let after = text.slice(m.index + m[0].length);
  const testAt = after.search(/\n\s*(?:tests?\/[^\n]*?|\S+\.test\.\S+)\s+must use/i);
  if (testAt > 0) after = after.slice(0, testAt);
  else {
    const cut = after.indexOf(testFile);
    if (cut > 0) after = after.slice(0, cut);
  }
  return splitItems(after.replace(/\n+/g, ' ')).slice(0, 12);
}

function chunkBalanced(items, count) {
  const out = Array.from({ length: count }, () => []);
  if (!items.length) return out;
  let cursor = 0;
  for (let i = 0; i < count; i += 1) {
    const leftItems = items.length - cursor;
    const leftBuckets = count - i;
    const take = Math.ceil(leftItems / leftBuckets);
    out[i] = items.slice(cursor, cursor + take);
    cursor += take;
  }
  return out;
}

function sliceFiles(prompt, files, sourceFile, testFile, packageFile, readmeFile, index, total) {
  const keep = [];
  if (index === 0 && packageFile) keep.push(packageFile);
  if (index === 1 && packageFile) keep.push(packageFile);
  keep.push(sourceFile, testFile);
  if (index === total - 1 && readmeFile) keep.push(readmeFile);
  return [...new Set(keep)].filter((f) => files.includes(f) || [sourceFile, testFile, packageFile, readmeFile].includes(f));
}

function slicePrompt({ prompt, index, total, title, exports, files, sourceFile, testFile, packageFile, readmeFile, testCount, testCommand }) {
  const testLabel = testCount ? `The original task asks for ${testCount} tests in ${testFile}. ` : '';
  const original = String(prompt ?? '').trim()
    .replace(/\bOnly create these (?:four|three|five|\d+) files:/gi, 'Final task uses these files:')
    .replace(/\bCreate exactly (?:three|four|five|\d+) files:/gi, 'Final task uses these files:');
  // Round 37: one larger slice per request. The original task already names
  // the files and tests, so keep the wrapper short; a long wrapper pushed the
  // prompt over AbliteratedAI's 3,500-character trial limit.
  if (total === 1) {
    return [
      `Round 33 slice 1 of 1: ${title}. Write source and test in ONE batched reply, then run the test and make it pass. End it only when code is written and a real test passes. Keep this slice focused: write at most about ${SLICE_TARGET_NEW_LINES} new source and test lines.`,
      '',
      'Original task:',
      original,
    ].join('\n');
  }
  const lines = [];
  lines.push(`Round 33 slice ${index + 1} of ${total}: ${title}.`);
  lines.push('Work only on this slice. End it only when code is written and a real test passes.');
  lines.push(`Keep this slice focused: write at most about ${SLICE_TARGET_NEW_LINES} new source and test lines.`);
  lines.push(`Files for this slice: ${files.join(', ')}.`);
  if (exports.length) lines.push(`This slice's exports: ${exports.join('; ')}.`);
  else lines.push('Complete the remaining exports and behavior from the original task for this slice.');
  if (index === 0) {
    lines.push(`Create ${packageFile ? `${packageFile}, ` : ''}${sourceFile} with only the exports above, then ${testFile} with tests for them. Run "${testCommand}" with bash and make it pass before you answer.`);
    lines.push('Do not write the README or later exports yet.');
  } else if (index < total - 1) {
    lines.push(`Keep the earlier working code and passing tests. Extend ${sourceFile} with the exports above and add tests for them in ${testFile}. Do not delete or weaken existing tests. Run "${testCommand}" with bash and make it pass before you answer.`);
    lines.push('Do not write the README yet.');
  } else {
    lines.push(`Keep the earlier working code and passing tests. Finish ${sourceFile} with the exports above and complete ${testFile} so it meets the original test requirements. ${testLabel}Do not delete or weaken existing tests.${readmeFile ? ` Write ${readmeFile}.` : ''}`);
    lines.push(`Run "${testCommand}" with bash and make every test pass before you answer.`);
  }
  lines.push('Write source and test in ONE batched reply (multiple write_file calls together), then run the test. package.json is already scaffolded; do not spend a step on it alone.');
  lines.push('If a file from an earlier slice is missing, create it now. If a write or edit is blocked, use write_file for that file.');
  lines.push('');
  lines.push('Original task (all requirements still apply):');
  lines.push(original);
  return lines.join('\n');
}

/**
 * Plan time slicing for a deliverable build: 3 slices, each ends with code and
 * a passing test. Returns null for prompts without a source and test file.
 */
export function buildSlicePlan(prompt, { sliceCount = SLICE_COUNT } = {}) {
  const text = String(prompt ?? '');
  const files = extractPromptFiles(text);
  const sourceFile = files.find((f) => /^src\//.test(f) && /\.(?:mjs|js|ts)$/.test(f) && !/\.test\./.test(f))
    || files.find((f) => /\.(?:mjs|js)$/.test(f) && !/\.test\./.test(f) && !/config/.test(f));
  const testFile = files.find((f) => /\.test\.(?:mjs|js)$/.test(f))
    || files.find((f) => /^tests?\//.test(f) && /\.(?:mjs|js)$/.test(f));
  if (!sourceFile || !testFile || sourceFile === testFile) return null;
  if (/\b(?:fix|repair|debug)\b/i.test(text) && !/\b(?:build|create|implement from scratch|new app|new project)\b/i.test(text)) return null; // fix task is one turn, not 6 slices
  const packageFile = files.find((f) => /(?:^|\/)package\.json$/.test(f)) || null;
  const readmeFile = files.find((f) => /(?:^|\/)README\.md$/i.test(f)) || null;
  const exportItems = splitExports(text, testFile);
  // Round 37: spend a scarce daily request pool on fewer, larger slices.
  // Default is one full slice per prompt; an explicit sliceCount still splits
  // the work for callers that ask for it.
  const n = Number(sliceCount) > 0 && sliceCount !== SLICE_COUNT ? Math.max(1, Math.min(SLICE_MAX_COUNT, Math.round(Number(sliceCount)))) : SLICE_DEFAULT_COUNT;
  const chunks = chunkBalanced(exportItems, n);
  const titles = ['core API and first passing test', 'extend API and tests', 'finish CLI, full tests and docs', 'harden remaining behavior', 'final checks and docs', 'last checks and docs'];
  const testCountMatch = text.match(/(?:exactly\s+)?(\d+)\s+tests?\b/i);
  const testCount = testCountMatch ? Number(testCountMatch[1]) : null;
  const testCommand = `node --test ${testFile}`;
  const slices = Array.from({ length: n }, (_, index) => {
    const title = titles[index] || `slice ${index + 1}`;
    const sliceExports = chunks[index] || [];
    const sFiles = sliceFiles(text, files, sourceFile, testFile, packageFile, readmeFile, index, n);
    return {
      index: index + 1,
      total: n,
      title,
      exports: sliceExports,
      files: sFiles,
      sourceFile,
      testFile,
      packageFile,
      readmeFile,
      testCommand,
      prompt: slicePrompt({
        prompt: text, index, total: n, title, exports: sliceExports, files: sFiles,
        sourceFile, testFile, packageFile, readmeFile, testCount, testCommand,
      }),
    };
  });
  return {
    prompt: text,
    files,
    sourceFile,
    testFile,
    packageFile,
    readmeFile,
    testCommand,
    exports: exportItems,
    testCount,
    newLineTarget: SLICE_TARGET_NEW_LINES,
    slices,
  };
}

export function sliceStartLine({ plan, perSliceMs, overallMs } = {}) {
  const count = Array.isArray(plan?.slices) ? plan.slices.length : 0;
  const newLines = Number(plan?.newLineTarget || SLICE_TARGET_NEW_LINES);
  return `Slices: ${count} planned · per-slice budget ${sliceMsLabel(perSliceMs)} · overall wall ${sliceMsLabel(overallMs)} · max ${newLines} new lines/slice`;
}

/** Count lines in workspace files, matching wc -l (newline count). */
function workspaceTextFiles(root) {
  const texts = {};
  const skip = new Set(['.termux-code', '.git', 'node_modules', '.cache', 'coverage', 'dist']);
  const walk = (dir, rel) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (skip.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      const r = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(full, r);
      else if (entry.isFile()) {
        try {
          const text = fs.readFileSync(full, 'utf8');
          if (!text.includes('\0')) texts[r] = text;
        } catch { /* unreadable file is skipped */ }
      }
    }
  };
  walk(root, '');
  return texts;
}

/** Count lines in workspace files, matching wc -l (newline count). */
export function workspaceLineCounts(root) {
  const texts = workspaceTextFiles(root);
  const byFile = {};
  let total = 0;
  for (const [file, text] of Object.entries(texts)) {
    const lines = (text.match(/\n/g) || []).length;
    byFile[file] = lines;
    total += lines;
  }
  return { total, byFile };
}

/** Workspace file text snapshot for per-slice added-line counting. */
export function workspaceSnapshots(root) {
  return workspaceTextFiles(root);
}

/** Lines present after a slice that were not present before it (multiset). */
export function addedLinesBetween(before = {}, after = {}) {
  let added = 0;
  for (const [file, text] of Object.entries(after || {})) {
    if (before?.[file] === text) continue;
    const count = new Map();
    for (const line of String(before?.[file] || '').split('\n')) count.set(line, (count.get(line) || 0) + 1);
    for (const line of String(text || '').split('\n')) {
      const left = count.get(line) || 0;
      if (left > 0) count.set(line, left - 1);
      else added += 1;
    }
  }
  return added;
}

/** Parse node:test summary lines; a real pass needs >=1 pass and 0 fail. */
export function parseTestOutput(output, exitCode = 0) {
  const text = String(output ?? '');
  const val = (name) => {
    const m = text.match(new RegExp(`(?:ℹ|#)\\s*${name}\\s+(\\d+)`, 'i'));
    return m ? Number(m[1]) : null;
  };
  const tests = val('tests');
  const pass = val('pass');
  const fail = val('fail');
  if (pass === null) return { tests: tests ?? 0, pass: 0, fail: fail ?? 0, ok: false, timedOut: false };
  return { tests: tests ?? pass + (fail || 0), pass, fail: fail ?? 0, ok: Number(exitCode) === 0 && pass > 0 && (fail || 0) === 0, timedOut: false };
}

export function testResultLabel(test) {
  if (!test) return 'not run';
  if (test.timedOut) return 'timed out';
  if (test.skipped) return 'not run';
  const counts = `${test.tests ?? test.pass ?? 0} test${(test.tests ?? test.pass ?? 0) === 1 ? '' : 's'}${test.fail ? `, ${test.fail} failed` : ''}`;
  return `${test.ok ? 'passed' : 'failed'} (${counts})`;
}

export function changedFilesBetween(before = {}, after = {}) {
  const names = new Set([...Object.keys(before || {}), ...Object.keys(after || {})]);
  return [...names].filter((name) => before?.[name] !== after?.[name]).sort();
}

/** Added lines restricted to the given files (used to detect empty slices). */
export function addedLinesForFiles(before = {}, after = {}, files = []) {
  const want = new Set((Array.isArray(files) ? files : []).filter(Boolean));
  const pick = (map) => {
    const out = {};
    for (const name of want) if (map && Object.prototype.hasOwnProperty.call(map, name)) out[name] = map[name];
    return out;
  };
  return addedLinesBetween(pick(before), pick(after));
}

function relativeFailureFile(raw, { root = '', testFile = '' } = {}) {
  let file = String(raw || '').replace(/^file:\/\//, '').replace(/\\/g, '/');
  if (root && path.isAbsolute(file)) {
    const rel = path.relative(root, file);
    if (rel && !rel.startsWith('..')) file = rel;
  }
  file = file.replace(/^\.\//, '');
  if (testFile && (file === testFile || file.endsWith(`/${testFile}`))) return testFile;
  const testsAt = file.indexOf('/tests/');
  if (testsAt >= 0) file = file.slice(testsAt + 1);
  else {
    const srcAt = file.indexOf('/src/');
    if (srcAt >= 0) file = file.slice(srcAt + 1);
  }
  return file;
}

function caretColumn(text) {
  const lines = String(text || '').split('\n');
  for (let i = 1; i < lines.length; i += 1) {
    if (/^\s*\^\s*$/.test(lines[i])) {
      const col = lines[i].indexOf('^') + 1;
      return col > 0 ? col : null;
    }
  }
  return null;
}

function firstLocation(text, opts) {
  const m = /(?:file:\/\/)?([^\s()"']+\.(?:mjs|js|cjs|ts)):(\d+)(?::(\d+))?/.exec(String(text || ''));
  if (!m) return { file: relativeFailureFile('', opts), line: null, column: null };
  const column = m[3] ? Number(m[3]) : caretColumn(text);
  return { file: relativeFailureFile(m[1], opts), line: Number(m[2]), column };
}

/**
 * Parse a node:test failure into file, line, error kind and expected/actual.
 * A syntax error is reported first so the next repair step fixes that file.
 */
export function parseTestFailure(output, opts = {}) {
  const text = String(output ?? '');
  const fallbackFile = relativeFailureFile(opts.testFile || '', opts);
  const syntax = /\bSyntaxError\b/.test(text);
  const assertion = /\bAssertionError\b/.test(text) || /\bexpected\b[^\n]*\bbut got\b/im.test(text) || (/^\s*actual:/m.test(text) && /^\s*expected:/m.test(text));
  const location = firstLocation(text, opts);
  const messageMatch = text.match(/^\s*((?:[A-Za-z]*Error)(?:\s*\[[^\]]+\])?):\s*(.+)$/m);
  const message = messageMatch ? messageMatch[2].trim().slice(0, 240) : '';
  let expected = null;
  let actual = null;
  const actualLine = text.match(/^\s*actual:\s*(.+)$/m);
  const expectedLine = text.match(/^\s*expected:\s*(.+)$/m);
  if (actualLine) actual = actualLine[1].trim().slice(0, 160);
  if (expectedLine) expected = expectedLine[1].trim().slice(0, 160);
  const expGot = text.match(/expected\s+(.+?)\s+but got\s+([^\n]+)/i);
  if (expGot) {
    if (!expected) expected = expGot[1].trim().slice(0, 160);
    if (!actual) actual = expGot[2].trim().slice(0, 160);
  }
  const nameMatch = text.match(/^\s*✖\s+(?!failing tests\b)(.+?)(?:\s+\(\d+(?:\.\d+)?ms\))?\s*$/m);
  const testName = nameMatch ? nameMatch[1].trim().slice(0, 160) : '';
  const kind = syntax ? 'syntax' : assertion ? 'assertion' : 'runtime';
  return {
    kind,
    file: location.file || fallbackFile,
    line: location.line,
    column: location.column ?? null,
    testName,
    expected,
    actual,
    message: message || (syntax ? 'SyntaxError' : assertion ? 'assertion failed' : 'test failed'),
  };
}

/** Top instruction for the next step in the same slice: fix the failure first. */
export function buildRepairPrompt({ slice, failure, attempt = 1, maxAttempts = 3 } = {}) {
  const f = failure || {};
  const file = f.file || slice?.testFile || 'test file';
  const at = f.line ? `${file}:${f.line}${f.column ? `:${f.column}` : ''}` : file;
  const lines = [];
  if (f.kind === 'syntax') {
    lines.push(`REPAIR STEP ${attempt} of ${maxAttempts} — TOP INSTRUCTION: Fix the syntax error in ${at} first, before any new code.`);
  } else if (f.kind === 'assertion') {
    lines.push(`REPAIR STEP ${attempt} of ${maxAttempts} — TOP INSTRUCTION: Fix the failing assertion in ${at} first: expected ${f.expected ?? '(see error)'}, actual ${f.actual ?? '(see error)'}.`);
  } else {
    lines.push(`REPAIR STEP ${attempt} of ${maxAttempts} — TOP INSTRUCTION: Fix the failing test in ${at} first: ${f.message || 'test failed'}.`);
  }
  lines.push(`Slice ${slice?.index ?? 1}/${slice?.total ?? 3} repair: ${slice?.title || 'slice'}.`);
  lines.push(`File: ${at}`);
  lines.push(`Error kind: ${f.kind || 'runtime'}`);
  if (f.testName) lines.push(`Test: ${f.testName}`);
  if (f.expected !== null && f.expected !== undefined) lines.push(`Expected: ${f.expected}`);
  if (f.actual !== null && f.actual !== undefined) lines.push(`Actual: ${f.actual}`);
  if (f.message) lines.push(`Error: ${f.message}`);
  if (f.kind === 'syntax') {
    lines.push(`Fix ${file} first, before any new code. Do not add new features until "${slice?.testCommand || 'the test'}" passes.`);
  } else {
    lines.push('Fix the code or the test so this failure passes. Do not weaken or delete existing tests.');
  }
  lines.push(`Run "${slice?.testCommand || 'the test'}" with bash and make it pass before you answer.`);
  if (slice?.files?.length) lines.push(`Files for this slice: ${slice.files.join(', ')}.`);
  lines.push('Keep earlier working code and tests. Original task still applies.');
  return lines.join('\n');
}

/** One printed line per repair step: step, file, error kind, result. */
export function repairLine({ sliceIndex = 1, sliceTotal = 3, attempt = 1, maxAttempts = 3, failure = {}, result = 'failed' } = {}) {
  const f = failure || {};
  const at = `${f.file || 'test file'}${f.line ? `:${f.line}${f.column ? `:${f.column}` : ''}` : ''}`;
  const detail = f.kind === 'assertion' && (f.expected !== null || f.actual !== null)
    ? ` · expected ${f.expected ?? '?'}, actual ${f.actual ?? '?'}`
    : '';
  return `[repair] slice ${sliceIndex}/${sliceTotal} step ${attempt}/${maxAttempts} · ${at} · ${f.kind || 'runtime'} · result: ${result}${detail}`;
}

/** Deterministic assert-import fixer for `X is not a function` test errors. */
export function fixAssertImportText(text, failure = {}) {
  const src = String(text ?? '');
  const message = `${failure?.message || ''} ${failure?.testName || ''}`;
  if (/assert is not defined/.test(message) && !/from\s+['"]node:assert/.test(src)) {
    return { changed: true, content: "import assert from 'node:assert/strict';\n" + src, detail: 'added missing assert import' };
  }
  const m = message.match(/([A-Za-z_$][\w$]*)\s+is not a function/);
  const fn = m ? m[1] : '';
  if (!fn) return { changed: false, content: src, detail: '' };
  const strictNames = new Set(['assertStrict', 'strictEqual', 'deepStrictEqual']);
  let out = src;
  const details = [];
  out = out.replace(/import\s+([^;]*?)\s+from\s+(['"])node:assert\2\s*;?/g, (whole, clause, q) => {
    const names = [...clause.matchAll(/[A-Za-z_$][\w$]*/g)].map((x) => x[0]);
    const relevant = strictNames.has(fn)
      ? names.includes(fn) || names.some((n) => strictNames.has(n))
      : names.includes(fn);
    if (!relevant) return whole;
    details.push('node:assert -> node:assert/strict');
    return `import ${clause} from ${q}node:assert/strict${q};`;
  });
  out = out.replace(/import\s*\{([^}]*)\}\s*from\s*(['"])node:test\2\s*;?/g, (whole, list, q) => {
    const names = list.split(',').map(s=>s.trim()).filter(Boolean);
    if (!names.includes('assert')) return whole;
    details.push('removed assert from node:test import');
    const rest = names.filter(n=>n!=='assert');
    return rest.length ? `import { ${rest.join(', ')} } from ${q}node:test${q};` : '';
  });
  const ctor = new RegExp(`^[ \\t]*const\\s+${fn}\\s*=\\s*assert\\.strict\\s*;?[ \\t]*\\n?`, 'm');
  if (ctor.test(out)) {
    out = out.replace(ctor, '');
    const imp = new RegExp(`import\\s+${fn}\\s+from\\s+['"]node:assert/strict['"]`);
    if (!imp.test(out)) out = `import ${fn} from 'node:assert/strict';\n` + out;
    details.push(`const ${fn} = assert.strict -> import ${fn} from node:assert/strict`);
  }
  const aliasStrict = new RegExp(`^[ \\t]*const\\s+${fn}\\s*=\\s*assert\\.(strictEqual|deepStrictEqual)\\s*;?[ \\t]*\\n?`, 'm');
  const aliasM = aliasStrict.exec(out);
  if (aliasM) {
    out = out.replace(aliasStrict, '');
    const orig = aliasM[1];
    out = `import { ${orig} as ${fn} } from 'node:assert/strict';\n` + out;
    details.push(`const ${fn} = assert.${orig} -> import { ${orig} as ${fn} } from node:assert/strict`);
  }
  if (!details.length) return { changed: false, content: src, detail: '' };
  return { changed: out !== src, content: out, detail: [...new Set(details)].join('; ') };
}

/** Named exports found in a source file for the mechanical smoke test. */
export function extractModuleExports(sourceText) {
  const text = String(sourceText ?? '');
  const seen = new Set();
  const out = [];
  const add = (raw, kind) => {
    const name = String(raw ?? '').trim();
    if (!/^[A-Za-z_$][\w$]*$/.test(name) || name === 'default' || seen.has(name)) return;
    seen.add(name);
    out.push({ name, kind });
  };
  for (const m of text.matchAll(/export\s+(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/g)) add(m[1], 'function');
  for (const m of text.matchAll(/export\s+class\s+([A-Za-z_$][\w$]*)/g)) add(m[1], 'class');
  for (const m of text.matchAll(/export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g)) add(m[1], 'value');
  for (const m of text.matchAll(/export\s*\{([^}]*)\}/g)) {
    for (const part of m[1].split(',')) {
      const spec = part.trim();
      if (!spec) continue;
      const pieces = spec.split(/\s+as\s+/);
      add(pieces[pieces.length - 1], 'value');
    }
  }
  return out;
}

/** One import and one node:test smoke test per export, built mechanically. */
export function buildSmokeTestContent({ sourceFile, testFile, exports = [] } = {}) {
  const names = (Array.isArray(exports) ? exports : [])
    .map((e) => (typeof e === 'string' ? { name: e, kind: 'value' } : e))
    .filter((e) => e && /^[A-Za-z_$][\w$]*$/.test(String(e.name || '')));
  if (!names.length) return null;
  const testDir = path.posix.dirname(String(testFile || 'tests/x.test.js').replace(/\\/g, '/'));
  let rel = path.posix.relative(testDir, String(sourceFile || 'src/x.mjs').replace(/\\/g, '/'));
  if (!rel.startsWith('.')) rel = './' + rel;
  const lines = [
    "import { test } from 'node:test';",
    "import assert from 'node:assert/strict';",
    `import { ${names.map((n) => n.name).join(', ')} } from '${rel}';`,
    '',
  ];
  for (const n of names) {
    lines.push(`test('smoke: ${n.name} is exported', () => {`);
    if (n.kind === 'function' || n.kind === 'class') lines.push(`  assert.equal(typeof ${n.name}, 'function');`);
    else lines.push(`  assert.notEqual(${n.name}, undefined);`);
    lines.push('});', '');
  }
  return lines.join('\n') + '\n';
}

/** Prompt for the syntax fixer: whole-file rewrite of one file only. */
export function buildSyntaxRewritePrompt({ slice, failure } = {}) {
  const f = failure || {};
  const file = f.file || slice?.testFile || 'file';
  const at = `${file}:${f.line ?? '?'}:${f.column ?? '?'}`;
  return [
    `SYNTAX FIXER — whole-file rewrite of ONE file only.`,
    `Syntax error at ${at}: ${f.message || 'SyntaxError'}.`,
    `Rewrite the whole file ${file} only. Do not edit any other file. Do not add new features.`,
    `Keep the behavior this slice needs. Run "node --check ${file}" and "node --test ${slice?.testFile || 'the test file'}" with bash and make the test pass before you answer.`,
    slice?.files?.length ? `Files for this slice: ${slice.files.join(', ')}.` : '',
    'Original task still applies.',
  ].filter(Boolean).join('\n');
}

/** One printed line per deterministic fixer: name, file, before and after. */
export function fixerLine({ name = 'fixer', file = 'file', before = 'failed', after = 'failed', detail = '', check = '' } = {}) {
  const extras = [detail, check ? `check ${check}` : ''].filter(Boolean).join(' · ');
  return `[fixer] ${name} · ${file} · before ${before || 'failed'} · after ${after || 'failed'}${extras ? ` · ${extras}` : ''}`;
}

/**
 * Round 34 honest counting: count final lines on disk once per file.
 *
 * A run counts files it created or changed only when at least one slice is
 * counted (truth bar). A rewrite replaces that file's earlier count; it never
 * adds. Non-counted slices keep lines 0. N can never be larger than M.
 */
export function reconcileCountedLines({ results = [], finalFiles = {}, changedFiles = null } = {}) {
  const rows = (Array.isArray(results) ? results : []).map((r) => ({ ...r, lines: 0 }));
  const finalLines = {};
  let workspaceLines = 0;
  for (const [file, text] of Object.entries(finalFiles || {})) {
    const n = (String(text ?? '').match(/\n/g) || []).length;
    finalLines[file] = n;
    workspaceLines += n;
  }
  const runChanged = new Set(Array.isArray(changedFiles) ? changedFiles : []);
  for (const r of rows) {
    for (const f of (Array.isArray(r.changedFiles) ? r.changedFiles : [])) runChanged.add(f);
  }
  const countedIdx = rows.map((r, i) => (r.counted === true ? i : -1)).filter((i) => i >= 0);
  const countedSet = new Set();
  if (countedIdx.length) {
    for (const file of Object.keys(finalLines).sort()) {
      if (runChanged.size && !runChanged.has(file)) continue;
      countedSet.add(file);
    }
  }
  const fileSlice = new Map();
  for (const file of [...countedSet].sort()) {
    let owner = countedIdx[countedIdx.length - 1];
    for (const i of countedIdx) {
      if (Array.isArray(rows[i].changedFiles) && rows[i].changedFiles.includes(file)) owner = i;
    }
    fileSlice.set(file, rows[owner]?.index ?? null);
    rows[owner].lines += finalLines[file] || 0;
  }
  const files = Object.keys(finalLines).sort().map((file) => ({
    path: file,
    finalLines: finalLines[file],
    counted: countedSet.has(file),
    slice: countedSet.has(file) ? fileSlice.get(file) : null,
  }));
  const countedLines = [...countedSet].reduce((n, file) => n + (finalLines[file] || 0), 0);
  return { results: rows, files, countedLines, workspaceLines };
}

/** Per-file lines, exact total line and separate attempted line. */
export function countedLinesLines({ files = [], countedLines = 0, workspaceLines = 0, attemptedLines = workspaceLines } = {}) {
  const lines = [];
  for (const f of files) {
    lines.push(`  [lines] ${f.path} · final ${f.finalLines} · counted ${f.counted ? 'yes' : 'no'}${f.counted && f.slice ? ` (slice ${f.slice})` : ''}`);
  }
  lines.push(`Counted lines: ${countedLines} (workspace files: ${workspaceLines})`);
  lines.push(`Attempted lines: ${attemptedLines} (separate; not added to counted lines)`);
  return lines;
}

export function slicesSummaryLines(results = []) {
  const rows = Array.isArray(results) ? results : [];
  const counted = rows.filter((r) => r && r.counted === true);
  const countedLines = counted.reduce((n, r) => n + (Number(r.lines) || 0), 0);
  const lines = [`Slices: ${rows.length} planned · ${counted.length} counted · ${countedLines} counted lines`];
  for (const r of rows) {
    const outcome = r.counted ? 'counted (done/verified)' : `not counted (${r.reason || 'failed'})`;
    const lineCount = r.counted ? (Number(r.lines) || 0) : 0;
    const files = Array.isArray(r.files) && r.files.length ? r.files.join(', ') : 'none';
    const repairs = Number(r.repairs?.length ?? r.repairs ?? 0) || 0;
    const fixerNames = (Array.isArray(r.fixers) ? r.fixers : []).map((f) => (typeof f === 'string' ? f : f?.name)).filter(Boolean);
    lines.push(`  slice ${r.index}/${r.total} | ${outcome} | lines ${lineCount} | repairs ${repairs} | test ${r.testLabel || testResultLabel(r.test)} | files ${files} | ${r.title || 'slice'} | fixers ${fixerNames.length ? fixerNames.join(', ') : 'none'}`);
  }
  return lines;
}

/**
 * Round 36: per-step route re-pick from gate-passing routes and slice resume.
 *
 * Gate-passing routes keep their gate ms. Before every step the fastest
 * route with the fewest failures (zero failures first) is picked. A failed
 * step increments that route's failure count; after 2 failures the route is
 * dropped for the rest of the run. The slice keeps its files and resumes
 * after a failed step instead of restarting.
 */
export const SLICE_STEP_FIRST_BYTE_MS = 300_000;
export const GATE_ROUTE_DROP_FAILURES = 2;

/** AbliteratedAI routes lead the pick order while they have not failed. */
export function gateRoutePriority(value = {}) {
  const model = value?.model && typeof value.model === 'object' ? value.model : value;
  return String(model?.provider ?? '').trim().toLowerCase() === 'abliteratedai' ? 0 : 1;
}

/** Build run-level gate route state from passing gate rows; AbliteratedAI first, then fastest. */
export function createGateRouteState(rows = []) {
  const routes = (Array.isArray(rows) ? rows : [])
    .filter((r) => r && r.ok === true && r.model)
    .map((r) => ({
      name: r.name || `${r.model?.provider || '?'}/${r.model?.id || '?'}`,
      model: r.model,
      gateMs: Number(r.ms) || 0,
      failures: 0,
      dropped: false,
      lastFailure: '',
      lastResult: '',
      lastMs: 0,
    }))
    .sort((a, b) => gateRoutePriority(a) - gateRoutePriority(b) || a.gateMs - b.gateMs);
  return { routes };
}

/** Pick a live gate-passing route. AbliteratedAI leads while it has zero
 *  failures; after a failure it falls through to the existing gate-ms order.
 *  Routes with zero failures always go before once-failed routes. */
export function pickGateRoute(routes = []) {
  const live = (Array.isArray(routes) ? routes : [])
    .filter((r) => r && !r.dropped && Number(r.failures || 0) < GATE_ROUTE_DROP_FAILURES);
  live.sort((a, b) => {
    const fa = Number(a.failures) || 0;
    const fb = Number(b.failures) || 0;
    if (fa !== fb) return fa - fb;
    if (fa === 0) {
      const pa = gateRoutePriority(a);
      const pb = gateRoutePriority(b);
      if (pa !== pb) return pa - pb;
    }
    return (Number(a.gateMs) || 0) - (Number(b.gateMs) || 0);
  });
  return live[0] || null;
}

/** Record one failed step on a route; drop it for the rest of the run at 2. */
export function recordGateStepFailure(routes = [], routeName = '', reason = '') {
  const route = (Array.isArray(routes) ? routes : []).find((r) => r && r.name === routeName);
  if (!route || route.dropped) return { route: route || null, dropped: false, failures: route?.failures || 0 };
  route.failures = (Number(route.failures) || 0) + 1;
  route.lastFailure = String(reason || 'step failed');
  route.lastResult = 'failed';
  if (route.failures >= GATE_ROUTE_DROP_FAILURES) {
    route.dropped = true;
    return { route, dropped: true, failures: route.failures, reason: route.lastFailure };
  }
  return { route, dropped: false, failures: route.failures };
}

/** One line per step: slice, step, route, ms and result. */
export function sliceStepLine({ sliceIndex = 1, step = 1, route = 'none', ms = 0, result = 'unknown' } = {}) {
  return `[step] slice ${sliceIndex} step ${step} · route ${route} · ${Math.max(0, Math.round(Number(ms) || 0))}ms · ${result}`;
}

/** Exact resume line printed when a slice continues after a failed step. */
export function sliceResumeLine({ step = 1, route = 'none', reason = 'step failed' } = {}) {
  return `slice resumed after step ${step} (route ${route} failed: ${reason})`;
}

/** Prompt that continues the same slice from files already on disk. */
export function buildSliceResumePrompt({ slice = {}, step = 1, route = 'none', reason = 'step failed' } = {}) {
  const files = Array.isArray(slice.files) && slice.files.length ? slice.files.join(', ') : 'this slice files';
  return [
    `slice resumed after step ${step} (route ${route} failed: ${reason})`,
    'Continue the same slice from the files already on disk. Do not restart and do not delete or rewrite working files from scratch.',
    `Keep the files already written and finish the remaining work for slice ${slice.index || 1} of ${slice.total || 1}: ${slice.title || 'current slice'}.`,
    `Files for this slice: ${files}.`,
    `Write or update only what is needed so the independent test passes. Re-run the slice test if ${slice.testFile || 'the test file'} exists and report its real result.`,
    'End only when code is written and the real test passes.',
  ].join('\n');
}
