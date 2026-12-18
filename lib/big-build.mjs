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

import { specFiles } from './spec-files.mjs';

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
  'This is a big build (thousands of lines across modules). Work architecture-first, ' +
  'never as one giant file: (1) First record a file plan with todo_write — one item per ' +
  'module naming its path, its interface/exports, what it depends on, and its test file. ' +
  'Order is code module, then its tests, module by module; README/docs LAST, after every ' +
  'code and test module exists (live battery 2026-12-18 case 11: README reached 113 lines ' +
  'while the first module sat at 34 with a syntax error, no tests, 1800s timeout). ' +
  '(2) Build module by module in dependency order: write_file the first chunk, append_file ' +
  'the rest (~1400 characters per chunk), and as each module lands run its syntax check and ' +
  'its own real tests before starting the next module. A module under its line minimum or ' +
  'without its test is not landed; the checkpoint after each module records lines + test. ' +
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
    const testPresent = mod.test ? Boolean(exists(mod.test)) : true;
    const linesOk = mod.minLines ? (lines ?? 0) >= mod.minLines : Boolean(exists(mod.path));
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
  // Routing treats a skipped module as landed so it can move on. That is
  // not implementation evidence, and mere file presence says nothing
  // about whether tests ran. Keep those distinctions in the display.
  const fileChecks = state.modules.filter((m) => m.landed && !m.salvaged).length;
  const skipped = state.modules.filter((m) => m.salvaged).length;
  return `[big-build] ${fileChecks}/${state.modules.length} modules meet file checks (not verified) · ${state.totalLines} code lines` +
    (skipped ? ` · ${skipped} skipped unfinished` : '') +
    (cur ? ` · current ${cur.path} ${cur.lines}${cur.minLines ? `/${cur.minLines}` : ''} lines` +
      (cur.test && !cur.testPresent ? ` · test ${cur.test} missing` : '') : '');
}

/** Steps allowed on one module before the hard ceiling switches route. */
export const MODULE_STEP_CEILING = 12;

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
