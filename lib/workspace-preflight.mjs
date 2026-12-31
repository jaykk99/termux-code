/**
 * Workspace preflight: do the exploration locally, before step 1.
 *
 * Live bench 2026-12-23 (main dd99eae): a slugify fix spent its only
 * tool call on `find` for test files ~2m40s in and never read the
 * source; a rename took 18 steps / 415s, most of them glob/read/
 * re-check. Every exploration step costs a 30-160s free-model queue
 * wait, so exploration the machine can do itself must not be a model
 * step. For a coding task in a small workspace this collects, locally
 * and deterministically: the file list, the contents of the small
 * source/test files (named files first), and the test command result
 * when one is discoverable. The turn loop injects it once; the model
 * starts with the fix/edit in its first reply.
 *
 * Caps keep it honest on small-context Horde rungs: total note
 * ~7000 chars. Small workspaces list everything; large repos (the
 * Claude Code case: hundreds of files) get relevance-ranked context
 * instead of nothing: files scored locally by prompt tokens, named
 * paths, symbol definitions, test pairing and git-modified state,
 * top bodies included with the reason each was picked. Test
 * execution is the project's own test command, the
 * same one the agent would run under auto-approve; a deny rule on
 * run_tests/bash is honoured by the caller passing runTests=false.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { scaffoldAllowed } from './spec-files.mjs';

const SKIP_DIRS = new Set(['node_modules', '.git', '.termux-code', 'dist', 'build', 'coverage', '__pycache__']);
const SOURCE_EXT = /\.(?:mjs|cjs|js|ts|tsx|jsx|py|rs|go|java|rb|php|c|cpp|h|css|html|json|ya?ml|toml|sh|md)$/i;
export const PREFLIGHT_MAX_FILES = 40;
export const PREFLIGHT_MAX_CHARS = 7000;
export const PREFLIGHT_START = '<!-- termux-code:preflight:start -->';
export const PREFLIGHT_END = '<!-- termux-code:preflight:end -->';
/** Wrap a note so prompt compaction can find and preserve it. */
export function wrapPreflightNote(note) {
  const body = String(note ?? '');
  return body.includes(PREFLIGHT_START) ? body : `${PREFLIGHT_START}\n${body}\n${PREFLIGHT_END}`;
}
/** Remove any preflight block (stale bodies must not stack per turn). */
export function stripWorkspacePreflight(system) {
  return String(system ?? '')
    .replace(/\n*<!-- termux-code:preflight:start -->[\s\S]*?<!-- termux-code:preflight:end -->\n*/g, '\n')
    .trimEnd();
}
/** Fold the note into the head system text, replacing any stale block.
 *  Head-system placement is what compaction/session/gateway preserve;
 *  preservedSystemContext extracts the marked block on small routes. */
export function withWorkspacePreflight(system, note) {
  const base = stripWorkspacePreflight(system);
  return [base, wrapPreflightNote(note)].filter(Boolean).join('\n\n');
}
const PER_FILE_CHARS = 2500;

export function listWorkspaceFiles(root, max = PREFLIGHT_MAX_FILES) {
  const out = [];
  let scanned = 0;
  const walk = (dir, rel) => {
    if (out.length > max || scanned > 8000) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      scanned += 1;
      if (out.length > max || scanned > 8000) return;
      if (e.name.startsWith('.') && e.name !== '.gitignore') continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(path.join(dir, e.name), r); }
      else if (e.isFile()) out.push(r);
    }
  };
  walk(root, '');
  return out;
}

const STOP = new Set('the a an and or to of in on for with fix add make update change please this that it is are be should when from into tests test file files code'.split(' '));
export function promptTokens(prompt) {
  const raw = String(prompt).replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().match(/[a-z][a-z0-9]{2,}/g) || [];
  return [...new Set(raw.filter((t) => !STOP.has(t)))].slice(0, 24);
}
function gitModified(root) {
  try {
    const out = spawnSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8', timeout: 3000 });
    if (out.status !== 0) return new Set();
    return new Set(out.stdout.split('\n').map((l) => l.slice(3).trim()).filter(Boolean));
  } catch { return new Set(); }
}
/**
 * Rank files in a large repo by local relevance to the prompt.
 * Deterministic, zero model steps. Returns [{file, score, reasons}]
 * best first; bodies are read only for scoring small source files.
 */
export function rankRelevantFiles(root, files, prompt = '') {
  const tokens = promptTokens(prompt);
  // Exact identifiers as written (camelCase/snake_case): defining the
  // exact symbol beats any amount of common-token matching.
  const symbols = [...new Set(String(prompt).match(/\b[A-Za-z_$][A-Za-z0-9_$]{2,}\b/g) || [])]
    .filter((w) => /[A-Z_$]/.test(w.slice(1)) || w.includes('_')).slice(0, 16);
  const modified = gitModified(root);
  const candidates = files.filter((f) => SOURCE_EXT.test(f) && !/(?:^|\/)(?:package-lock\.json|.*\.min\.(?:js|css))$/.test(f));
  const bodies = new Map();
  const bodyOf = (f) => {
    if (!bodies.has(f)) {
      let body = null;
      try {
        const full = path.join(root, f);
        if (fs.statSync(full).size <= 60_000) {
          const raw = fs.readFileSync(full, 'utf8');
          if (!raw.includes('\0')) body = raw;
        }
      } catch { /* unreadable: path scoring only */ }
      bodies.set(f, body);
    }
    return bodies.get(f);
  };
  // IDF: a token in half the repo (handler, config) is weak evidence;
  // a token in two files is strong. Weight = log(1 + N/df).
  const df = new Map(tokens.map((t) => [t, 0]));
  for (const f of candidates) {
    const body = bodyOf(f);
    const hay = `${f.toLowerCase()}\n${(body || '').toLowerCase()}`;
    for (const t of tokens) if (hay.includes(t)) df.set(t, df.get(t) + 1);
  }
  const idf = (t) => Math.log(1 + candidates.length / Math.max(1, df.get(t) || 0));
  const scored = [];
  for (const f of candidates) {
    const lower = f.toLowerCase();
    let score = 0; const reasons = [];
    if (prompt.includes(f) || prompt.includes(path.basename(f))) { score += 100; reasons.push('named in prompt'); }
    for (const t of tokens) if (lower.includes(t)) { score += 6 * idf(t); reasons.push(`path matches "${t}"`); }
    if (modified.has(f)) { score += 25; reasons.push('git-modified'); }
    if (/(?:^|\/)(?:test|tests|__tests__)\//.test(f) || /\.test\./.test(f)) score += 2;
    const body = bodyOf(f);
    if (body) {
      const bl = body.toLowerCase();
      for (const sym of symbols) {
        if (new RegExp(`(?:function|class|const|let|var|def|export)[^\\n]{0,40}\\b${sym.replace(/[$]/g, '\\$')}\\b`).test(body)) {
          score += 80; reasons.push(`defines exact symbol "${sym}"`);
        } else if (body.includes(sym)) { score += 20; reasons.push(`uses exact symbol "${sym}"`); }
      }
      for (const t of tokens) {
        if (new RegExp(`(?:function|class|const|let|var|export)[^\\n]{0,40}\\b${t}\\b`).test(bl)) { score += 10 * idf(t); reasons.push(`defines "${t}"`); }
        else if (bl.includes(t)) score += 1.5 * idf(t);
      }
    }
    if (score > 0) scored.push({ file: f, score: Math.round(score * 10) / 10, reasons: [...new Set(reasons)].slice(0, 3) });
  }
  // Import graph (2026-12-23 slice 5): a relevant file pulls in what
  // it imports and what imports it. Token ranking alone misses the
  // helper a named file depends on when the prompt never mentions
  // its name, and the model then spends queue steps discovering it.
  try {
    const fileSet = new Set(files);
    const edges = new Map(); // file -> [imported files]
    for (const f of files) {
      if (!/\.(?:mjs|cjs|js|ts|tsx|jsx|py)$/.test(f)) continue;
      const body = bodyOf(f);
      if (!body) continue;
      const deps = [];
      for (const m of body.matchAll(/(?:from\s+|import\s*\(\s*|require\s*\(\s*|import\s+)['"](\.[^'"]+)['"]/g)) {
        const base = path.posix.normalize(path.posix.join(path.posix.dirname(f), m[1]));
        for (const cand of [base, `${base}.mjs`, `${base}.js`, `${base}.ts`, `${base}/index.mjs`, `${base}/index.js`]) {
          if (fileSet.has(cand) && cand !== f) { deps.push(cand); break; }
        }
      }
      if (deps.length) edges.set(f, [...new Set(deps)]);
    }
    const byFile0 = new Map(scored.map((s) => [s.file, s]));
    const boost = (file, score, reason) => {
      const hit = byFile0.get(file);
      if (hit) { hit.score += score; if (!hit.reasons.includes(reason)) hit.reasons.push(reason); }
      else {
        const entry = { file, score, reasons: [reason] };
        scored.push(entry); byFile0.set(file, entry);
      }
    };
    for (const s of [...scored].sort((a, b) => b.score - a.score).slice(0, 12)) {
      for (const dep of edges.get(s.file) || []) boost(dep, 35, `imported by ${s.file}`);
      for (const [from, deps] of edges) {
        if (deps.includes(s.file)) boost(from, 30, `imports ${s.file}`);
      }
    }
    for (const s of scored) s.reasons = [...new Set(s.reasons)].slice(0, 3);
  } catch { /* graph is best-effort; token ranking stands */ }
  // Pair tests with their source: a relevant source pulls its test in.
  const byFile = new Map(scored.map((s) => [s.file, s]));
  for (const s of [...scored]) {
    const stem = path.basename(s.file).replace(/\.(?:test|spec)\./, '.').replace(/\.[^.]+$/, '');
    for (const f of files) {
      if (f !== s.file && path.basename(f).includes(stem) && /\.test\.|(?:^|\/)tests?\//.test(f) && !byFile.has(f)) {
        const entry = { file: f, score: Math.max(1, s.score - 5), reasons: [`test for ${s.file}`] };
        scored.push(entry); byFile.set(f, entry);
      }
    }
  }
  return scored.sort((a, b) => b.score - a.score || a.file.localeCompare(b.file));
}


/**
 * Relevant slice of a long file: windows around prompt-token matches
 * and definitions, instead of the head (imports/license) the model
 * does not need. Fights the 2-4k context window: same char budget,
 * the lines that matter. Falls back to head when nothing matches.
 */
export function relevantSlice(body, prompt = '', maxChars = PER_FILE_CHARS) {
  const text = String(body ?? '');
  if (text.length <= maxChars) return text;
  const tokens = promptTokens(prompt);
  if (!tokens.length) return `${text.slice(0, maxChars)}\n... [clipped]`;
  const lines = text.split('\n');
  const hits = new Set();
  lines.forEach((line, i) => {
    const lower = line.toLowerCase();
    if (tokens.some((t) => lower.includes(t))) {
      for (let k = Math.max(0, i - 3); k <= Math.min(lines.length - 1, i + 6); k++) hits.add(k);
    }
  });
  if (!hits.size) return `${text.slice(0, maxChars)}\n... [clipped]`;
  const out = [];
  let used = 0; let prev = -2;
  for (const i of [...hits].sort((a, b) => a - b)) {
    if (i > prev + 1) out.push(`... [lines ${prev + 2}-${i} skipped]`);
    const line = `${i + 1}: ${lines[i]}`;
    if (used + line.length > maxChars && out.length > 2) break;
    out.push(line); used += line.length + 1; prev = i;
  }
  return out.join('\n');
}

/** Exported symbol outline, one line, so the model sees the API surface. */
export function symbolOutline(body) {
  const names = [...String(body ?? '').matchAll(/export\s+(?:async\s+)?(?:function|class|const|let|var)\s+([A-Za-z_$][\w$]*)/g)]
    .map((m) => m[1]);
  return [...new Set(names)].slice(0, 24);
}

/** The project's own test command, or null. Never invents one. */
export function discoverTestCommand(root, files) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    if (typeof pkg.scripts?.test === 'string' && pkg.scripts.test.trim() &&
        !/no test specified/i.test(pkg.scripts.test)) return 'npm test';
  } catch { /* no package.json */ }
  // Bare `node --test` discovers recursively: in a polluted root
  // (/tmp full of bench dirs) preflight ran every temp test on the
  // machine for 60s before step 1 (long-turn hang, 2026-12-24).
  // Only shallow project tests count, and name them explicitly.
  const shallow = files.filter((f) =>
    /^(?:tests?|__tests__)\/[^/]+\.test\.(?:mjs|cjs|js)$/.test(f) ||
    /^[^/]+\.test\.(?:mjs|cjs|js)$/.test(f));
  if (shallow.length) return `node --test ${shallow.slice(0, 20).join(' ')}`;
  return null;
}

function runTestsNote(root, files, runTests, timeoutMs) {
  const testCommand = runTests ? discoverTestCommand(root, files) : null;
  if (!testCommand) return { testCommand: null, block: null };
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const out = spawnSync('sh', ['-c', testCommand], { cwd: root, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 1024 * 1024, env });
  const body = `${out.stdout || ''}${out.stderr || ''}`.trim();
  const tail = body.length > 1800 ? body.slice(-1800) : body;
  return { testCommand, block: `\n--- ${testCommand} (already run locally) exit ${out.status ?? 'timeout'} ---\n${tail || '(no output)'}` };
}

function largeRepoPreflight(root, files, { prompt, runTests, timeoutMs }) {
  const ranked = rankRelevantFiles(root, files, prompt);
  if (!ranked.length) return null;
  const dirs = {};
  for (const f of files) { const d = f.includes('/') ? f.split('/')[0] : '.'; dirs[d] = (dirs[d] || 0) + 1; }
  const tree = Object.entries(dirs).sort((a, b) => b[1] - a[1]).slice(0, 12).map(([d, n]) => `${d}/ (${n})`).join(', ');
  const lines = [
    '[Local preflight, already done for you, zero model steps. This is a large repo; the files below were ranked locally as most relevant to the task, with the reason each was picked. Do NOT spend steps listing files or globbing. Read only if a needed file is missing below, start the fix/edit in your FIRST reply, batch independent edits, then run the relevant tests once and finish with the Done report.]',
    `Repo: ${files.length} files. Top areas: ${tree}`,
    `Most relevant: ${ranked.slice(0, 15).map((r) => `${r.file} (${r.reasons.join('; ') || 'token match'})`).join(' | ')}`,
  ];
  let used = lines.join('\n').length;
  const included = [];
  for (const r of ranked.slice(0, 10)) {
    if (used > PREFLIGHT_MAX_CHARS) break;
    let body;
    try {
      const full = path.join(root, r.file);
      if (fs.statSync(full).size > 60_000) continue;
      body = fs.readFileSync(full, 'utf8');
    } catch { continue; }
    if (body.includes('\0')) continue;
    const clipped = relevantSlice(body, prompt);
    const outline = symbolOutline(body);
    const block = `\n--- ${r.file}${outline.length ? ` (exports: ${outline.join(', ')})` : ''} ---\n${clipped}`;
    if (used + block.length > PREFLIGHT_MAX_CHARS && included.length) continue;
    lines.push(block); included.push(r.file); used += block.length;
  }
  const { testCommand, block } = runTestsNote(root, files, runTests, timeoutMs);
  if (block) lines.push(block);
  return { note: wrapPreflightNote(lines.join('\n')), files: included, testCommand, ranked: ranked.slice(0, 15), totalFiles: files.length };
}

/**
 * Build the preflight note. Small workspaces list everything, large
 * repos get relevance-ranked context, empty dirs get scaffolded.
 * `runTests` false skips test execution (deny rule).
 */
export function workspacePreflight(root, { prompt = '', runTests = true, timeoutMs = 60_000 } = {}) {
  if (!root) return null;
  const allFiles = listWorkspaceFiles(root, 2000);
  if (allFiles.length > PREFLIGHT_MAX_FILES) return largeRepoPreflight(root, allFiles, { prompt, runTests, timeoutMs });
  const files = allFiles;
  if (!files.length) {
    // Empty dir build: scaffold locally (dirs + package.json when the
    // prompt names it) so no model step is spent on mkdir/ls/search
    // thrash (bench 2026-12-23 t2: ls x9, mkdir x3, npm search).
    const namedPaths = [...new Set([...String(prompt).matchAll(/[\w.-]+(?:\/[\w.-]+)+\.(?:mjs|cjs|js|json|md)/g)].map((m) => m[0]))];
    const made = [];
    for (const f of namedPaths) {
      const dir = path.dirname(path.join(root, f));
      if (dir !== root) { fs.mkdirSync(dir, { recursive: true }); made.push(path.relative(root, dir) + '/'); }
    }
    if (/package\.json/.test(prompt) && scaffoldAllowed(prompt, 'package.json') && !fs.existsSync(path.join(root, 'package.json'))) {
      fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: path.basename(root), version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n');
      made.push('package.json');
    }
    const order = namedPaths.length ? ` Write in this order, one file per reply at most: ${namedPaths.join(', ')}.` : '';
    return { note: wrapPreflightNote(`[Local preflight: this directory was empty; already scaffolded locally: ${made.join(', ') || 'nothing needed'}. Do NOT web-search, list, glob, mkdir, or plan.${order} Start writing code in your FIRST reply, tests included, then run the tests once and finish with the Done report when they pass.]`), files: made, testCommand: null };
  }
  const named = files.filter((f) => prompt.includes(f) || prompt.includes(path.basename(f)));
  const source = files.filter((f) => SOURCE_EXT.test(f) && !/(?:^|\/)package-lock\.json$/.test(f));
  const ordered = [...new Set([...named, ...source])];
  const lines = [
    '[Local preflight, already done for you, zero model steps. Do NOT spend steps listing files, globbing, or reading the files below. Start with the fix/edit/write in your FIRST reply, batch independent edits in one reply, then run the tests once. When the tests pass and the named deliverables exist, finish immediately with the Done report: no re-reads, no repeat checks, no todo thrash.]',
    `Files (${files.length}): ${files.join(', ')}`,
  ];
  let used = lines.join('\n').length;
  for (const f of ordered) {
    if (used > PREFLIGHT_MAX_CHARS) break;
    let body;
    try {
      const full = path.join(root, f);
      if (fs.statSync(full).size > 20_000) continue;
      body = fs.readFileSync(full, 'utf8');
    } catch { continue; }
    if (body.includes('\0')) continue;
    const clipped = relevantSlice(body, prompt);
    const outline = symbolOutline(body);
    const block = `\n--- ${f}${outline.length ? ` (exports: ${outline.join(', ')})` : ''} ---\n${clipped}`;
    if (used + block.length > PREFLIGHT_MAX_CHARS && named.length && !named.includes(f)) continue;
    lines.push(block);
    used += block.length;
  }
  const testCommand = runTests ? discoverTestCommand(root, files) : null;
  if (testCommand) {
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const out = spawnSync('sh', ['-c', testCommand], {
      cwd: root, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 1024 * 1024, env,
    });
    const body = `${out.stdout || ''}${out.stderr || ''}`.trim();
    const tail = body.length > 1800 ? body.slice(-1800) : body;
    lines.push(`\n--- ${testCommand} (already run locally) exit ${out.status ?? 'timeout'} ---\n${tail || '(no output)'}`);
  }
  return { note: wrapPreflightNote(lines.join('\n')), files, testCommand };
}
