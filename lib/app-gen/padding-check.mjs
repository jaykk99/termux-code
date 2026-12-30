// Strict padding checker: stricter than lib/big-build.mjs finish gate.
// Existing gate: substantive >=75% of target, exact duplicate >0.35 fails,
// stub markers fail. This adds comment/blank ratios, normalized and
// structural duplicates, repeated 3-line blocks, cross-file copies,
// trivial getters / one-line functions, empty bodies, long-line stuffing,
// per-module floors, and a test-assertion floor. Pure, no I/O.

export const PADDING_LIMITS = Object.freeze({
  exactDuplicateRatio: 0.20,      // big-build allows 0.35
  normalizedDuplicateRatio: 0.30, // strings/numbers blanked
  structuralDuplicateRatio: 0.55, // identifiers also blanked (templates)
  repeatedBlockRatio: 0.25,       // repeated 3-line shingles
  crossFileDuplicateRatio: 0.15,  // same line in >1 code file
  commentRatio: 0.25,             // comment / (comment + substantive)
  blankRatio: 0.20,
  trivialFunctionRatio: 0.35,     // <=1 body line, of all functions
  trivialGetterMax: 12,
  longLineRatio: 0.02,            // lines >200 chars (minified stuffing)
  minModuleSubstantive: 50,
  minModules: 6,
  maxModuleShare: 0.40,           // one fat file is not multi-module
  minTestShare: 0.12,             // test substantive / code substantive
  minAssertionsPerModule: 5,
});

const STUB_PATTERNS = [
  [/\bTODO\b/, 'TODO'],
  [/\bFIXME\b/, 'FIXME'],
  [/\bXXX\b/, 'XXX'],
  [/not[ -]implemented/i, 'not implemented'],
  [/throw new Error\(['"`](?:not implemented|TODO|stub)/i, 'throw not-implemented'],
  [/\bplaceholder\b/i, 'placeholder'],
  [/\/\/\s*\.\.\.\s*(?:rest|more|remaining|implementation)/i, 'elision comment'],
  [/\bpass\s*#\s*(?:todo|implement)/i, 'pass # todo'],
  [/^\s*\/\/\s*(?:code|logic|implementation) (?:goes )?here\b/im, 'code-here comment'],
];

const isComment = (t) => t.startsWith('//') || t.startsWith('#') ||
  t.startsWith('/*') || t.startsWith('*') || t === '*/';
const isBraceOnly = (t) => /^[{}()[\];,]+$/.test(t);

export function classifyLines(text) {
  const lines = String(text ?? '').split('\n');
  // A trailing newline makes a phantom last line; drop exactly one.
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  let blank = 0, comment = 0, substantive = 0, braceOnly = 0, longLines = 0;
  for (const line of lines) {
    const t = line.trim();
    if (!t) blank++;
    else if (isComment(t)) comment++;
    else { substantive++; if (isBraceOnly(t)) braceOnly++; }
    if (line.length > 200) longLines++;
  }
  return { raw: lines.length, blank, comment, substantive, braceOnly, longLines, lines };
}

function dupRatio(items) {
  if (items.length < 20) return 0;
  return 1 - new Set(items).size / items.length;
}

const substantiveTrimmed = (lines) => lines.map((l) => l.trim())
  .filter((t) => t.length > 12 && !isComment(t) && !isBraceOnly(t));

export function normalizedLine(t) {
  return t.replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g, "''")
    .replace(/\b\d+(?:\.\d+)?\b/g, '0').replace(/\s+/g, ' ');
}
export function structuralLine(t) {
  return normalizedLine(t).replace(/[A-Za-z_$][\w$]*/g, '_');
}

function repeatedBlockRatio(lines) {
  const seq = lines.map((l) => l.trim()).filter((t) => t && !isComment(t));
  if (seq.length < 30) return 0;
  const shingles = [];
  for (let i = 0; i + 2 < seq.length; i++) shingles.push(seq.slice(i, i + 3).join('\n'));
  return dupRatio(shingles);
}

// Function-ish declarations: named functions, methods, arrow consts.
function functionStats(text) {
  const lines = String(text ?? '').split('\n');
  let total = 0, trivial = 0, trivialGetters = 0, emptyBodies = 0;
  const decl = /(?:^|\s)(?:async\s+)?(?:function\s+(\w+)|(?:const|let|var)\s+(\w+)\s*=\s*(?:async\s*)?(?:\([^)]*\)|\w+)\s*=>|(\w+)\s*\([^)]*\)\s*\{)/;
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (isComment(t) || /^(?:if|for|while|switch|catch|return|else)\b/.test(t)) continue;
    const m = decl.exec(t);
    if (!m) continue;
    const name = m[1] || m[2] || m[3] || '';
    if (['if', 'for', 'while', 'switch', 'catch'].includes(name)) continue;
    total++;
    // One-line body on the declaration line itself. Body starts at
    // the last ') {' / '=> {' so destructured params and object
    // literals containing a one-line method are not misread.
    let body = [];
    const bodyStart = Math.max(t.lastIndexOf(') {'), t.lastIndexOf('=> {'));
    const arrowExpr = bodyStart === -1 ? /=>\s*(.+?);?$/.exec(t) : null;
    const rest = bodyStart !== -1
      ? t.slice(bodyStart + 3).replace(/}[;\s}]*$/, '').trim() : '';
    if (rest) body = [rest];
    else if (arrowExpr) body = [arrowExpr[1].trim()].filter(Boolean);
    else {
      let depth = 0, started = false;
      for (let j = i; j < Math.min(lines.length, i + 60); j++) {
        const lt = lines[j].trim();
        depth += (lt.match(/\{/g) || []).length - (lt.match(/\}/g) || []).length;
        if (lt.includes('{')) started = true;
        if (j > i && lt && !isComment(lt) && !isBraceOnly(lt)) body.push(lt);
        if (started && depth <= 0) break;
      }
    }
    if (body.length === 0) emptyBodies++;
    if (body.length <= 1) {
      trivial++;
      if (/^(?:get|set)[A-Z_]/.test(name) || /^return\s+(?:this\.)?[\w.$[\]]+;?$/.test(body[0] || '')) trivialGetters++;
    }
  }
  return { total, trivial, trivialGetters, emptyBodies };
}

export function analyzeFile(path, text) {
  const c = classifyLines(text);
  const sub = substantiveTrimmed(c.lines);
  const fns = functionStats(text);
  const stubs = STUB_PATTERNS.filter(([re]) => re.test(String(text ?? ''))).map(([, l]) => l);
  const assertions = (String(text ?? '').match(/\bassert(?:\.\w+)?\s*\(|\bexpect\s*\(/g) || []).length;
  return {
    path, raw: c.raw, blank: c.blank, comment: c.comment, substantive: c.substantive,
    braceOnly: c.braceOnly,
    commentRatio: c.comment + c.substantive ? c.comment / (c.comment + c.substantive) : 0,
    blankRatio: c.raw ? c.blank / c.raw : 0,
    exactDuplicateRatio: dupRatio(sub),
    normalizedDuplicateRatio: dupRatio(sub.map(normalizedLine)),
    structuralDuplicateRatio: dupRatio(sub.map(structuralLine)),
    repeatedBlockRatio: repeatedBlockRatio(c.lines),
    longLineRatio: c.raw ? c.longLines / c.raw : 0,
    functions: fns.total, trivialFunctions: fns.trivial,
    trivialFunctionRatio: fns.total ? fns.trivial / fns.total : 0,
    trivialGetters: fns.trivialGetters, emptyBodies: fns.emptyBodies,
    stubs, assertions, lines: sub,
  };
}

const isTest = (p) => /\.test\.(?:mjs|cjs|js)$|(?:^|\/)tests?\//i.test(p);
const isDoc = (p) => /\.md$/i.test(p) || /(?:^|\/)readme/i.test(p);
const isData = (p) => /\.(?:json|txt|csv|ya?ml|toml|env)$/i.test(p);
const pct = (r) => Math.round(r * 100) + '%';

/**
 * files: [{path, text}]. Options override PADDING_LIMITS plus
 * targetCodeLines (substantive code lines required, tests excluded).
 * Returns {ok, deficiencies, perFile, totals}. Docs are reported but
 * never counted toward code and never gated for duplicates.
 */
export function checkPadding(files, options = {}) {
  const limits = { ...PADDING_LIMITS, ...options };
  const perFile = files.map((f) => analyzeFile(f.path, f.text));
  const code = perFile.filter((f) => !isTest(f.path) && !isDoc(f.path) && !isData(f.path));
  const tests = perFile.filter((f) => isTest(f.path));
  const deficiencies = [];
  const sum = (arr, k) => arr.reduce((s, f) => s + f[k], 0);
  const totals = {
    codeModules: code.length, testFiles: tests.length,
    codeRaw: sum(code, 'raw'), codeSubstantive: sum(code, 'substantive'),
    codeBlank: sum(code, 'blank'), codeComment: sum(code, 'comment'),
    testRaw: sum(tests, 'raw'), testSubstantive: sum(tests, 'substantive'),
    assertions: sum(tests, 'assertions'),
    trivialGetters: sum(code, 'trivialGetters'),
  };
  if (code.length < limits.minModules) {
    deficiencies.push(`only ${code.length} code modules, need at least ${limits.minModules}`);
  }
  if (limits.targetCodeLines && totals.codeSubstantive < limits.targetCodeLines) {
    deficiencies.push(`${totals.codeSubstantive} substantive code lines, target ${limits.targetCodeLines} (tests/comments/blanks do not count)`);
  }
  for (const f of [...code, ...tests]) {
    if (f.stubs.length) deficiencies.push(`${f.path}: stub markers (${f.stubs.join(', ')})`);
    if (f.emptyBodies) deficiencies.push(`${f.path}: ${f.emptyBodies} empty function bodies`);
    if (f.exactDuplicateRatio > limits.exactDuplicateRatio) {
      deficiencies.push(`${f.path}: ${pct(f.exactDuplicateRatio)} exact duplicate lines (limit ${pct(limits.exactDuplicateRatio)})`);
    }
    if (f.normalizedDuplicateRatio > limits.normalizedDuplicateRatio) {
      deficiencies.push(`${f.path}: ${pct(f.normalizedDuplicateRatio)} normalized duplicate lines (limit ${pct(limits.normalizedDuplicateRatio)})`);
    }
    if (f.structuralDuplicateRatio > limits.structuralDuplicateRatio) {
      deficiencies.push(`${f.path}: ${pct(f.structuralDuplicateRatio)} structural duplicate lines (limit ${pct(limits.structuralDuplicateRatio)})`);
    }
    if (f.repeatedBlockRatio > limits.repeatedBlockRatio) {
      deficiencies.push(`${f.path}: ${pct(f.repeatedBlockRatio)} repeated 3-line blocks (limit ${pct(limits.repeatedBlockRatio)})`);
    }
    if (f.commentRatio > limits.commentRatio) {
      deficiencies.push(`${f.path}: comment ratio ${pct(f.commentRatio)} (limit ${pct(limits.commentRatio)})`);
    }
    if (f.blankRatio > limits.blankRatio) {
      deficiencies.push(`${f.path}: blank ratio ${pct(f.blankRatio)} (limit ${pct(limits.blankRatio)})`);
    }
    if (f.longLineRatio > limits.longLineRatio) {
      deficiencies.push(`${f.path}: ${pct(f.longLineRatio)} lines over 200 chars (stuffed lines)`);
    }
    if (!isTest(f.path) && f.functions >= 8 && f.trivialFunctionRatio > limits.trivialFunctionRatio) {
      deficiencies.push(`${f.path}: ${pct(f.trivialFunctionRatio)} trivial one-line functions (limit ${pct(limits.trivialFunctionRatio)})`);
    }
  }
  for (const f of code) {
    if (f.substantive < limits.minModuleSubstantive) {
      deficiencies.push(`${f.path}: ${f.substantive} substantive lines, under ${limits.minModuleSubstantive}-line module floor`);
    }
    if (totals.codeSubstantive && f.substantive / totals.codeSubstantive > limits.maxModuleShare) {
      deficiencies.push(`${f.path}: ${pct(f.substantive / totals.codeSubstantive)} of all code in one module (limit ${pct(limits.maxModuleShare)})`);
    }
  }
  if (totals.trivialGetters > limits.trivialGetterMax) {
    deficiencies.push(`${totals.trivialGetters} trivial getters/setters across code (limit ${limits.trivialGetterMax})`);
  }
  // Cross-file copy: substantive line appearing in 2+ code files.
  const seenIn = new Map();
  for (const f of code) for (const line of new Set(f.lines)) {
    seenIn.set(line, (seenIn.get(line) || 0) + 1);
  }
  const allCodeLines = code.reduce((s, f) => s + f.lines.length, 0);
  const copied = [...seenIn.values()].filter((n) => n > 1).length;
  totals.crossFileDuplicateRatio = allCodeLines ? copied / Math.max(1, seenIn.size) : 0;
  if (totals.crossFileDuplicateRatio > limits.crossFileDuplicateRatio) {
    deficiencies.push(`${pct(totals.crossFileDuplicateRatio)} of distinct code lines appear in multiple modules (limit ${pct(limits.crossFileDuplicateRatio)})`);
  }
  if (totals.codeSubstantive && totals.testSubstantive / totals.codeSubstantive < limits.minTestShare) {
    deficiencies.push(`test substantive lines are ${pct(totals.testSubstantive / totals.codeSubstantive)} of code (floor ${pct(limits.minTestShare)})`);
  }
  if (totals.assertions < code.length * limits.minAssertionsPerModule) {
    deficiencies.push(`${totals.assertions} test assertions for ${code.length} modules (floor ${code.length * limits.minAssertionsPerModule})`);
  }
  for (const f of perFile) delete f.lines;
  return { ok: deficiencies.length === 0, deficiencies, perFile, totals, limits };
}

export function formatPaddingReport(result) {
  const rows = result.perFile.map((f) =>
    `${f.path}: raw=${f.raw} substantive=${f.substantive} blank=${f.blank} comment=${f.comment} ` +
    `dup=${pct(f.exactDuplicateRatio)}/${pct(f.normalizedDuplicateRatio)}/${pct(f.structuralDuplicateRatio)} ` +
    `block=${pct(f.repeatedBlockRatio)} fns=${f.functions} trivial=${f.trivialFunctions} getters=${f.trivialGetters}`);
  const t = result.totals;
  rows.push(`TOTAL code: ${t.codeModules} modules raw=${t.codeRaw} substantive=${t.codeSubstantive} blank=${t.codeBlank} comment=${t.codeComment}`);
  rows.push(`TOTAL tests: ${t.testFiles} files raw=${t.testRaw} substantive=${t.testSubstantive} assertions=${t.assertions}`);
  rows.push(`cross-file duplicate ratio=${pct(t.crossFileDuplicateRatio || 0)}`);
  rows.push(result.ok ? 'PADDING CHECK: PASS' : 'PADDING CHECK: FAIL\n' + result.deficiencies.map((d) => ' - ' + d).join('\n'));
  return rows.join('\n');
}
