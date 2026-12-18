/**
 * Big builds: thousands of lines across modules, on routes whose one
 * reply carries ~40-100 lines (see lib/large-write.mjs).
 *
 * Evidence (2026-12-17, ~/workspace/tc10c/max-lines-2026-12-17/run.log):
 * an inventory-app build ran 11m46s and ended EXIT 1 "no provider
 * answered" with src/app.mjs at 91 lines, verify.mjs at 40 and the test
 * file empty. One-file-at-a-time writing with no architecture, no
 * per-module checkpoint and no per-module test means a provider failure
 * late in the run strands a stub, and the next run restarts instead of
 * resuming at the next module.
 *
 * The shape that survives small replies and flaky routes:
 *   1. Architecture first: a file plan (module, interface/exports,
 *      dependencies, its test) recorded in the todo list before code.
 *   2. Module by module: each module written in append_file chunks,
 *      syntax-checked and unit-tested as it lands, before the next.
 *   3. Integration last: entry point wiring the modules, then the full
 *      suite / independent run.
 *   4. Checkpoint per module: landed files + lines are recorded as
 *      they land, so a provider failure resumes at the next module and
 *      never restarts or shrinks the build to fit one reply.
 * This module is the pure detection/guidance/reporting seam; the turn
 * loop (bin/termux-code.mjs) injects the note, checkpoints landed
 * modules and narrates module + lines.
 */

import { specFiles, creationNamedFiles } from './spec-files.mjs';

const BUILD_VERB = /\b(?:build|create|write|implement|develop|make|rewrite|refactor|migrate|port|rebuild)\b/i;
const BIG_NOUN = /\b(?:app|application|system|platform|service|program|project|manager|tool|cli|api|server|game|engine|library)\b/i;
const FEATURE_WORDS = [
  /\btests?\b/i, /\bcli\b/i, /\bapi\b/i, /\bui\b|\binterface\b/i,
  /\bdatabase\b|\bstorage\b|\bpersistence\b/i, /\bauth\w*\b/i,
  /\breports?\b/i, /\bsearch\b/i, /\bimport\b|\bexport\b/i,
  /\bmodules?\b/i, /\bcommands?\b/i, /\bvalidation\b/i,
];

/**
 * Is this a big build (thousands of lines / many modules), and what
 * line target did it name? Explicit size wins; otherwise a build verb
 * + a system-sized noun + several feature areas. Guidance-only: a
 * false positive costs one architecture note, a false negative costs
 * the 91-line stub ending above, so the bar is deliberately reachable.
 */
export function detectBigBuild(prompt) {
  const text = String(prompt ?? '');
  if (!text.trim()) return { needed: false, targetLines: null, reason: '' };
  const explicit = /(\d[\d,]*)\s*(?:\+|plus)?\s*lines?\b/i.exec(text);
  const named = explicit ? Number(explicit[1].replace(/,/g, '')) : null;
  if (named !== null && named >= 400) {
    return { needed: true, targetLines: named, reason: `${named} lines named` };
  }
  if (/\bthousands?\s+of\s+lines\b|\bmulti[- ]module\b|\bmultiple\s+modules\b/i.test(text)) {
    return { needed: true, targetLines: named, reason: 'thousands of lines / multi-module named' };
  }
  // Named module/file counts are a big build whatever the verb:
  // "refactor into 8 modules", "split across 12 files".
  const modules = /(\d+)\s*(?:modules?|files?)\b/i.exec(text);
  if (modules && Number(modules[1]) >= 6 && BUILD_VERB.test(text)) {
    return { needed: true, targetLines: named, reason: `${modules[1]} modules/files named` };
  }
  if (BUILD_VERB.test(text) && BIG_NOUN.test(text)) {
    const features = FEATURE_WORDS.filter((re) => re.test(text)).length;
    if (features >= 3) {
      return { needed: true, targetLines: named, reason: `system build with ${features} feature areas` };
    }
  }
  return { needed: false, targetLines: named, reason: '' };
}

/** The architecture-first recipe, injected once at the start of a big build. */
export const BIG_BUILD_GUIDANCE =
  'This is a big build (thousands of lines across modules). Speed rules, because every ' +
  'model step costs 20-50s of queue: directories and package.json are already scaffolded ' +
  'locally, the build order below IS the plan — do not spend a step on todo_write, planning ' +
  'prose, listing directories, or reading files you just wrote. Start writing module one ' +
  'in your first reply. Batch independent writes in ONE reply: the module chunk and its ' +
  'test chunk together (multiple tool calls per reply run back to back locally), but the ' +
  'TOTAL content in one reply stays under ~2000 characters or the reply truncates and ' +
  'nothing lands. ' +
  'Order is code module, then its tests, module by module; README/docs LAST, after every ' +
  'code and test module exists (live battery 2026-12-18 case 11: README reached 113 lines ' +
  'while the first module sat at 34 with a syntax error, no tests, 1800s timeout). ' +
  '(2) Build module by module in dependency order: write_file the first chunk, append_file ' +
  'the rest (~2000 characters per chunk, a whole small module per chunk), and verify ONCE ' +
  'per module: one command running its syntax check and its tests together, then move on. ' +
  'No re-reads, no repeat checks of a passing module. A module near its line minimum with ' +
  'a real test counts as landed; do not burn steps topping up a few lines. ' +
  '(3) No stubs: no TODO/FIXME/' +
  'placeholder/not-implemented bodies — every module is complete, working code when you ' +
  'move on. (4) Integration last: the entry point wiring the modules together, then the ' +
  'full test suite and an independent run of the real thing. (5) If a provider failure or ' +
  'cut-off interrupts you, resume at the next unfinished module from the checkpoint — ' +
  'never restart finished modules and never shrink the build to fit one reply. ' +
  'Report per file at the end: every file with its final line count, the total, and ' +
  'which checks passed.';

/** The start-of-turn note for a detected big build, or null. */
export function bigBuildNote(prompt) {
  const big = detectBigBuild(prompt);
  if (!big.needed) return null;
  const target = big.targetLines ? ` Target: about ${big.targetLines} lines total.` : '';
  return `[Big build] ${BIG_BUILD_GUIDANCE}${target}`;
}

/** Per-module line minimum the ask named ("each at least 120 lines"). */
export function minLinesPerModule(prompt) {
  const m = /\b(?:each|per module|every module)\b[^.\n]{0,40}?\b(?:at least|minimum|min\.?|>=?)\s*(\d+)\s*lines?/i
    .exec(String(prompt ?? '')) ||
    /\b(?:at least|minimum)\s*(\d+)\s*lines?\s*(?:each|per module)/i.exec(String(prompt ?? ''));
  return m ? Number(m[1]) : null;
}

const DOC_FILE = /(?:^|\/)readme[^/]*$|\.md$/i;
const TEST_FILE = /\.test\.(?:mjs|cjs|js)$|(?:^|\/)test[s]?\//i;
const stemOf = (file) => String(file).split('/').pop()
  .replace(/\.test\.(?:mjs|cjs|js)$/i, '').replace(/\.[a-z]+$/i, '').toLowerCase();

/**
 * Ordered module plan from the named files: code module, then its
 * paired test, in prompt order; unpaired tests after code; docs
 * (README/*.md) last. Case 11 named 8 code modules, 6 tests and a
 * README — the run wrote README second and never reached a test.
 * Returns { modules: [{ path, test, minLines }], tests, docs, order }
 * where order is every file in build order.
 */
export function bigBuildPlan(prompt) {
  const named = specFiles(String(prompt ?? ''));
  const docs = named.filter((f) => DOC_FILE.test(f));
  const tests = named.filter((f) => !DOC_FILE.test(f) && TEST_FILE.test(f));
  // Data files (jobs.json persistence) are not code modules.
  const code = named.filter((f) => !DOC_FILE.test(f) && !TEST_FILE.test(f) &&
    !/\.(?:json|txt|csv|ya?ml|toml|env)$/i.test(f));
  const minLines = minLinesPerModule(prompt);
  const paired = new Set();
  const modules = code.map((file) => {
    const test = tests.find((t) => stemOf(t) === stemOf(file)) || null;
    if (test) paired.add(test);
    return { path: file, test, minLines };
  });
  const order = [];
  for (const mod of modules) {
    order.push(mod.path);
    if (mod.test) order.push(mod.test);
  }
  for (const t of tests) if (!paired.has(t)) order.push(t);
  order.push(...docs);
  return { modules, tests, docs, order, minLines };
}

/**
 * Module checkpoint state from observed lines + existing files.
 * A module is landed only at/above its line minimum (when named)
 * with its paired test present. `linesOf(file)` returns observed
 * lines or null; `exists(file)` disk truth. Pure and scriptable.
 */
export function moduleCheckpointState(plan, { linesOf = () => null, exists = () => false, salvaged = new Set() } = {}) {
  const modules = (plan?.modules || []).map((mod) => {
    const lines = linesOf(mod.path);
    // An empty test file is not a test (case 11 rerun: test/models
    // landed at 0 lines and counted present while the build thrashed).
    const testLines = mod.test ? linesOf(mod.test) : null;
    const testPresent = mod.test
      ? Boolean(exists(mod.test)) && (testLines === null || testLines > 0)
      : true;
    // Near-miss landing: 117/120 lines with a real test burned 12+
    // steps topping up 3 lines in the case 11 rerun. Within 10% (or
    // 10 lines) of the minimum is landed; the report still names the
    // true line count, nothing is padded or faked.
    const nearMiss = mod.minLines
      ? (lines ?? 0) >= Math.min(mod.minLines - 10, Math.floor(mod.minLines * 0.9)) && (lines ?? 0) > 0
      : false;
    const linesOk = mod.minLines ? (lines ?? 0) >= mod.minLines || nearMiss : Boolean(exists(mod.path));
    return {
      ...mod, lines: lines ?? 0, testPresent,
      landed: Boolean(salvaged.has(mod.path)) || (linesOk && testPresent),
      salvaged: salvaged.has(mod.path),
    };
  });
  const current = modules.find((m) => !m.landed) || null;
  const totalLines = modules.reduce((sum, m) => sum + (m.lines || 0), 0);
  return { modules, current, totalLines, done: modules.filter((m) => m.landed).length };
}

/** One-line progress narration by module/lines, from observed facts. */
export function bigBuildProgressLine(state) {
  if (!state?.modules?.length) return '';
  const cur = state.current;
  return `[big-build] ${state.done}/${state.modules.length} modules landed · ${state.totalLines} code lines` +
    (cur ? ` · current ${cur.path} ${cur.lines}${cur.minLines ? `/${cur.minLines}` : ''} lines` +
      (cur.test && !cur.testPresent ? ` · test ${cur.test} missing` : '') : ' · all modules landed');
}

/** Steps allowed on one module before the hard ceiling switches route.
 * Was 12: at 20-50s/step that is 4-10 minutes thrashing one module
 * before anything intervenes (case 11 rerun). Six steps is enough
 * for write + append + test + one repair at the 2600-char chunk. */
export const MODULE_STEP_CEILING = 6;

/**
 * Stub markers in written code: the shapes a shrunk-to-fit build leaves
 * behind. Worded as a warning in the write result, not a refusal —
 * a TODO in a README is legitimate; a TODO body in a module that was
 * supposed to land complete is the failure this names.
 */
const STUB_PATTERNS = [
  [/\bTODO\b/, 'TODO'],
  [/\bFIXME\b/, 'FIXME'],
  [/not[ -]implemented/i, 'not implemented'],
  [/throw new Error\(['"`](?:not implemented|TODO|stub)/i, 'throw not-implemented'],
  [/\bplaceholder\b/i, 'placeholder'],
  [/\/\/\s*\.\.\.\s*(?:rest|more|remaining|implementation)/i, '"... rest" elision comment'],
  [/\bpass\s*#\s*(?:todo|implement)/i, 'pass # todo'],
];
export function stubMarkers(text) {
  const s = String(text ?? '');
  return STUB_PATTERNS.filter(([re]) => re.test(s)).map(([, label]) => label);
}

/** Warning line for a write result carrying stub markers, or ''. */
export function stubWarning(text, path = '') {
  const found = stubMarkers(text);
  if (!found.length) return '';
  return `\nStub markers in ${path || 'this write'} (${found.join(', ')}): a module is not done with placeholder bodies. ` +
    'Replace them with the real implementation (append_file/edit_file in chunks) before moving to the next module.';
}

/**
 * Per-file line report from observed write results (metrics.fileLines):
 * every file, its final lines, and the total. The closing report for a
 * big build, from tool evidence — never the model's claim.
 */
export function bigBuildReport(fileLines = {}) {
  const entries = Object.values(fileLines || {})
    .filter((f) => f && f.path && Number.isFinite(f.lines))
    .sort((a, b) => b.lines - a.lines);
  if (!entries.length) return '';
  const total = entries.reduce((sum, f) => sum + f.lines, 0);
  const shown = entries.slice(0, 12).map((f) => `${f.path} ${f.lines}`).join(', ');
  const more = entries.length > 12 ? `, +${entries.length - 12} more files` : '';
  return `Lines: ${total} total across ${entries.length} file${entries.length === 1 ? '' : 's'} (${shown}${more})`;
}

/**
 * Resume instruction from a checkpoint's landed modules: what is done,
 * what is next, and the never-restart rule. `modules` is
 * [{ path, lines }], `openSteps` the plan's unfinished items.
 */
export function bigBuildResumeNote(modules = [], openSteps = []) {
  const landed = (Array.isArray(modules) ? modules : []).filter((m) => m && m.path);
  if (!landed.length) return '';
  const total = landed.reduce((sum, m) => sum + (Number(m.lines) || 0), 0);
  const done = landed.map((m) => `${m.path} (${m.lines} lines)`).join(', ');
  const next = (Array.isArray(openSteps) ? openSteps : []).filter(Boolean).slice(0, 3);
  return (
    `Modules already landed before the interruption (${total} lines total): ${done}. ` +
    'Do not rewrite or restart them; verify each still passes its check, then continue ' +
    (next.length ? `with the next unfinished module: ${next.join('; ')}. ` : 'with the next unfinished module from the file plan. ') +
    'Keep building module by module in append_file chunks, testing each as it lands, ' +
    'integration last. Never shrink the build to a stub.'
  );
}

/**
 * Deterministic local scaffold for a big build: directories for every
 * planned file, plus package.json {type:module} when the plan is
 * .mjs and none exists. The model used to spend its first steps on
 * mkdir/package boilerplate at 20-50s a step; this is local, instant,
 * and contains no code, so nothing is faked or stubbed. Returns
 * { dirs, packageJson } for the turn loop to create.
 */
export function bigBuildScaffold(plan) {
  const files = plan?.order || [];
  const dirs = [...new Set(files.map((f) => {
    const i = String(f).lastIndexOf('/');
    return i > 0 ? String(f).slice(0, i) : '';
  }).filter(Boolean))];
  const packageJson = files.some((f) => /\.mjs$/.test(f))
    ? { path: 'package.json', content: '{\n  "type": "module",\n  "private": true\n}\n' }
    : null;
  return { dirs, packageJson };
}

/**
 * Does a passed check command actually cover every named test file?
 * `node test/store.test.mjs` passing says nothing about
 * test/models.test.mjs (live 2026-12-18: that single-file pass
 * concluded a 148/1000-line build verified while independent
 * `node --test` failed, describe not defined). Full-suite shapes
 * (node --test with no file args, npm test, a test directory) cover
 * all; naming files covers exactly those files.
 */
export function checkCoversTestFiles(command, testFiles = []) {
  const cmd = String(command ?? '');
  if (!testFiles.length) return true;
  if (/\bnpm\s+(?:run\s+)?test\b|\byarn\s+test\b|\bpnpm\s+test\b/.test(cmd)) return true;
  const nodeTest = /\bnode\s+--test\b([^\n;|&]*)/.exec(cmd);
  if (nodeTest) {
    const args = nodeTest[1].trim().split(/\s+/).filter((a) => a && !a.startsWith('-'));
    if (!args.length) return true;
    return testFiles.every((f) => args.some((a) =>
      a === f || a === f.replace(/\/[^/]+$/, '') || a === f.replace(/\/[^/]+$/, '/') ||
      f.startsWith(a.replace(/\/?$/, '/'))));
  }
  // Direct node <testfile> runs cover only the files named.
  return testFiles.every((f) => cmd.includes(f));
}

/**
 * Finish gate for a big build (false-finish class, 2026-12-18):
 * every named deliverable exists non-empty, no stub markers in code,
 * the named line target is met by the deliverables on disk, per-
 * module minimums hold, and a passed check covers ALL named test
 * files. `stats` = { [path]: { exists, lines, text } } from disk,
 * `passedChecks` = commands recorded passed after the last edit
 * (stale passes already filtered by the caller). Returns deficiency
 * strings; empty means the build may conclude verified. Partial is
 * never verified: callers auto-continue on these, then stop honest
 * incomplete with them as Not done yet.
 */
export function bigBuildFinishDeficiencies(prompt, { stats = {}, passedChecks = [] } = {}) {
  const big = detectBigBuild(prompt);
  if (!big.needed) return [];
  const plan = bigBuildPlan(prompt);
  const deliverables = [...new Set([...creationNamedFiles(prompt), ...plan.order])];
  if (!deliverables.length) return [];
  const out = [];
  const missing = [];
  const empty = [];
  let totalLines = 0;
  for (const file of deliverables) {
    const s = stats[file];
    if (!s?.exists) { missing.push(file); continue; }
    const lines = Number(s.lines) || 0;
    totalLines += lines;
    if (!lines || !String(s.text ?? '').trim()) empty.push(file);
  }
  if (missing.length) {
    out.push(`big build incomplete: named deliverable(s) missing: ${missing.join(', ')} (write every named file with real content; a passing check on part of the build is not done)`);
  }
  if (empty.length) {
    out.push(`big build incomplete: named deliverable(s) empty: ${empty.join(', ')} (an empty file is not a deliverable)`);
  }
  const stubbed = deliverables
    .filter((f) => stats[f]?.exists && !DOC_FILE.test(f))
    .map((f) => ({ f, markers: stubMarkers(stats[f].text) }))
    .filter((x) => x.markers.length);
  if (stubbed.length) {
    out.push(`big build incomplete: placeholder/stub markers remain in ${stubbed.map((x) => `${x.f} (${x.markers.join(', ')})`).join(', ')} (replace with real implementation)`);
  }
  const target = big.targetLines;
  if (target && totalLines < target) {
    out.push(`big build incomplete: ${totalLines} lines across named deliverables, target at least ${target} lines (keep building module by module; do not shrink the build or pad with blank lines/comments)`);
  }
  if (plan.minLines) {
    const short = plan.modules
      .filter((m) => stats[m.path]?.exists && (Number(stats[m.path].lines) || 0) < plan.minLines)
      .map((m) => `${m.path} ${Number(stats[m.path].lines) || 0}/${plan.minLines}`);
    if (short.length) {
      out.push(`big build incomplete: module(s) under the named ${plan.minLines}-line minimum: ${short.join(', ')}`);
    }
  }
  const testFiles = deliverables.filter((f) => TEST_FILE.test(f));
  if (testFiles.length && !missing.some((f) => testFiles.includes(f))) {
    const covered = (passedChecks || []).some((cmd) => checkCoversTestFiles(cmd, testFiles)) ||
      testFiles.every((f) => (passedChecks || []).some((cmd) => checkCoversTestFiles(cmd, [f])));
    if (!covered) {
      out.push(`big build incomplete: no passed check covers all named test files (${testFiles.join(', ')}); run the full suite (node --test) against the final files and fix until it passes — one test file passing is not the suite`);
    }
  }
  return out;
}
