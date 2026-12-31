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

import { specFiles, creationNamedFiles, exactFilesSpec, scaffoldAllowed } from './spec-files.mjs';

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
  // A per-module minimum is not the total: case 11 ("each at least
  // 120 lines ... Target over 1000 lines total") read its target
  // as 120, so budgets/finish gate aimed 8x too low. Strip
  // per-module phrases before reading the explicit total.
  const totalText = text
    .replace(/\b(?:each|per module|every module)\b[^.\n]{0,40}?\b\d[\d,]*\s*lines?\b/gi, ' ')
    .replace(/\b\d[\d,]*\s*lines?\s*(?:each|per module)\b/gi, ' ');
  // Max, not first: attempt 2026-12-19 named per-module 150/200/250
  // before "at least 1100 lines total" and the build aimed at 150.
  const explicitAll = [...totalText.matchAll(/(\d[\d,]*)\s*(?:\+|plus)?\s*lines?\b/gi)]
    .map((m) => Number(m[1].replace(/,/g, '')));
  const named = explicitAll.length ? Math.max(...explicitAll) : null;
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
  // Strip filenames/paths and credential phrases before matching build
  // nouns and test asks: "Create api.test.js and run it" or
  // "Remember this test api key ... create note.txt" are not app
  // builds, though their filenames/words contain `api` and `test`.
  const probe = text
    .replace(/\b[\w./-]+\.(?:mjs|js|cjs|ts|py|json|md|txt|html|css|sh|ya?ml)\b/gi, ' ')
    .replace(/\b(?:api|access|secret|private|ssh|license|test)\s+keys?\b/gi, ' ');
  const askWithTests = /\b(?:with|and|plus|including|has|have)\s+(?:(?:unit|integration|automated|full)\s+)*tests?\b/i.test(probe) ||
    /\bwrite\s+tests?\b/i.test(probe);
  // A plain request like "build me a recipe box CLI with tests" is a
  // big build even with no line count or file list: the spec step aims
  // at 1000+ lines unless the ask names another total.
  // An explicit small/tiny ask is never an implicit big build, in ANY
  // branch below: live bench 2026-12-23 "build a small CLI expense
  // tracker, 3 modules, with tests" was forced into the 1000+ line
  // app_spec lane by the feature-count branch and built nothing in
  // 7 minutes. Explicit line counts above still win.
  const explicitlySmall = /\b(?:small|tiny|one-liner|snippet|mini)\b/i.test(text);
  if (!explicitlySmall && BUILD_VERB.test(probe) && BIG_NOUN.test(probe) && askWithTests &&
      !/\b(?:fix|typo|bug)\b/i.test(text)) {
    return { needed: true, targetLines: named ?? 1000, reason: 'build with tests' };
  }
  if (!explicitlySmall && BUILD_VERB.test(probe) && BIG_NOUN.test(probe)) {
    const features = FEATURE_WORDS.filter((re) => re.test(probe)).length;
    if (features >= 3) {
      return { needed: true, targetLines: named, reason: `system build with ${features} feature areas` };
    }
  }
  return { needed: false, targetLines: named, reason: '' };
}

/** The architecture-first recipe, injected once at the start of a big build. */
export const BIG_BUILD_GUIDANCE =
  'This is a big build (thousands of lines across modules). FASTEST PATH for a CRUD/CLI/API ' +
  'app: author the spec with the app_spec tool in ONE small call (action author, app_name ' +
  'kebab-case, title, collections: 3 collection objects {name, singular, fields} with compact ' +
  'field strings like "title:string", "servings:integer", "status:enum:draft|published|archived"; ' +
  '5-7 fields each). app_spec validates the schema, returns exact errors for repair, and when ' +
  'valid writes app-spec.json and expands the full multi-module app and tests locally (1000+ ' +
  'real lines, padding gate). Do not hand-write app-spec.json with write_file chunks; code ' +
  'writes are held until the spec passes. Then run_tests, add domain logic the spec cannot ' +
  'express, write README last, final run_tests. Only hand-write modules chunk by chunk with ' +
  'append_file when the app is not spec-shaped (game, engine, parser). Speed rules, because every ' +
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
  // Sizing + deliverable set up front: the target distributed per
  // module (budget), every named file listed, so the shortfall is
  // visible in module one instead of at the finish gate. A module
  // lands near its budget with its test; the ceiling salvages a
  // stuck module, it does not shrink the target.
  const plan = bigBuildPlan(prompt);
  let sizing = '';
  if (plan.modules.length) {
    const budgets = plan.modules.map((m) => {
      const floor = Math.max(m.minLines || 0, m.budgetLines || 0);
      return `${m.path}${floor ? ` ~${floor} lines` : ''}${m.test ? ` + ${m.test}${m.testBudgetLines ? ` ~${m.testBudgetLines}` : ''}` : ''}`;
    });
    sizing = ` Module budgets: ${budgets.join('; ')}.`;
  }
  const deliverables = plan.order.length
    ? ` Deliverables (every one must exist with real content before done): ${plan.order.join(', ')}.`
    : '';
  const exact = exactFilesSpec(prompt);
  const exactNote = exact.exact && exact.files.length
    ? ` Exact file set (${exact.count ?? exact.files.length} files, no others): ${exact.files.join(', ')}. Do not create any other file${exact.files.includes('package.json') ? '' : ', including package.json (it is not scaffolded)'}.`
    : '';
  return `[Big build] ${BIG_BUILD_GUIDANCE}${target}${sizing}${deliverables}${exactNote}`;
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
export function bigBuildPlan(prompt, { deliverables = null } = {}) {
  const text = String(prompt ?? '');
  const staged = Array.isArray(deliverables)
    ? [...new Set(deliverables.map((f) => String(f ?? '').replace(/^\\.\//, '').trim()).filter(Boolean))]
    : [];
  const isStagedHookWatch = staged.length > 0 &&
    staged.some((f) => /(?:^|\/)server\.mjs$/i.test(f)) &&
    staged.some((f) => /(?:^|\/)package\.json$/i.test(f)) &&
    (/\bHookWatch\b/.test(text) || /\bhookwatch\b/i.test(text));
  if (isStagedHookWatch) {
    // The raw HookWatch prompt names the folder and a few files, not the
    // canonical server/package/test deliverables. The staged contract does.
    // Keep its phase order: package, server, CLI, dashboard, test, README,
    // and the final RESEARCH report last. The test is not paired to another
    // module so writing P5 is never held or mistaken for P3.
    const rank = (f) => /RESEARCH\.md$/i.test(f) ? 99
      : /README\.md$/i.test(f) ? 90
        : /(?:^|\/)index\.html$/i.test(f) ? 85
          : /(?:^|\/)test\//i.test(f) || /\.test\./i.test(f) ? 80
            : /(?:^|\/)bin\//i.test(f) ? 60
              : /(?:^|\/)server\.mjs$/i.test(f) ? 50
                : /(?:^|\/)package\.json$/i.test(f) ? 10 : 40;
    const order = [...staged].sort((a, b) => rank(a) - rank(b));
    const docs = order.filter((f) => DOC_FILE.test(f));
    const tests = order.filter((f) => !DOC_FILE.test(f) && TEST_FILE.test(f));
    const modules = order.filter((f) => !DOC_FILE.test(f) && !TEST_FILE.test(f) &&
      !/\.(?:json|txt|csv|ya?ml|toml|env)$/i.test(f))
      .map((path) => ({ path, test: null, minLines: null, budgetLines: null, testBudgetLines: null }));
    return { modules, tests, docs, order, minLines: null, targetLines: null };
  }
  const exact = exactFilesSpec(text);
  const named = exact.exact && exact.files.length ? [...exact.files] : specFiles(text);
  const docs = named.filter((f) => DOC_FILE.test(f));
  const tests = named.filter((f) => !DOC_FILE.test(f) && TEST_FILE.test(f));
  // Data files (jobs.json persistence) are not code modules.
  const code = named.filter((f) => !DOC_FILE.test(f) && !TEST_FILE.test(f) &&
    !/\.(?:json|txt|csv|ya?ml|toml|env)$/i.test(f));
  const minLines = minLinesPerModule(prompt);
  // Per-module line budgets from the named total (live class:
  // 1000-line asks landed 281/229/148 lines because, with no
  // per-module minimum named, a 6-line module counted landed and
  // the shortfall only surfaced at the finish gate, hours in).
  // The target is distributed across deliverables up front —
  // code 1, test 0.6, docs 0.25 — so checkpoint/progress/note all
  // track the same sizing and the model writes to a budget per
  // module instead of discovering the gap at the end.
  const targetLines = detectBigBuild(prompt).targetLines;
  const weights = [
    ...code.map(() => 1),
    ...tests.map(() => 0.6),
    ...docs.map(() => 0.25),
  ];
  const totalWeight = weights.reduce((a, b) => a + b, 0);
  const budgetFor = (weight) => (targetLines && totalWeight
    ? Math.round((targetLines * weight) / totalWeight)
    : null);
  const paired = new Set();
  const modules = code.map((file) => {
    const test = tests.find((t) => stemOf(t) === stemOf(file)) || null;
    if (test) paired.add(test);
    return {
      path: file, test, minLines,
      budgetLines: budgetFor(1),
      testBudgetLines: test ? budgetFor(0.6) : null,
    };
  });
  const order = [];
  // Named data files (package.json) are deliverables too: they used to
  // fall out of order entirely, so the plan silently dropped them.
  for (const f of named) {
    if ((exact.exact || f === 'package.json') && !docs.includes(f) && !tests.includes(f) && !code.includes(f)) order.push(f);
  }
  for (const mod of modules) {
    order.push(mod.path);
    if (mod.test) order.push(mod.test);
  }
  for (const t of tests) if (!paired.has(t)) order.push(t);
  order.push(...docs);
  return { modules, tests, docs, order, minLines, targetLines };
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
    // Budget landing: module + its test together reach ~90% of
    // their combined budget and the module itself at least 60% of
    // its budget, so a stub module with a fat test (or the reverse)
    // does not land a 1000-line build at 148 lines. The step
    // ceiling still salvages a stuck module and moves on; salvage
    // is recorded, the shortfall stays in the finish gate.
    const budget = mod.budgetLines || 0;
    const combinedBudget = budget + (mod.testBudgetLines || 0);
    const budgetOk = !budget || (
      (lines ?? 0) >= Math.floor(budget * 0.6) &&
      (lines ?? 0) + (testLines ?? 0) >= Math.floor(combinedBudget * 0.9));
    const linesOk = (mod.minLines ? (lines ?? 0) >= mod.minLines || nearMiss : Boolean(exists(mod.path))) && budgetOk;
    return {
      ...mod, lines: lines ?? 0, testLines: testLines ?? 0, testPresent,
      floorLines: Math.max(mod.minLines || 0, budget) || null,
      landed: Boolean(salvaged.has(mod.path)) || (linesOk && testPresent),
      salvaged: salvaged.has(mod.path),
    };
  });
  const current = modules.find((m) => !m.landed) || null;
  const totalLines = modules.reduce((sum, m) => sum + (m.lines || 0), 0);
  const testLines = modules.reduce((sum, m) => sum + (m.testLines || 0), 0);
  const targetLines = plan?.targetLines ?? null;
  return {
    modules, current, totalLines, testLines,
    allLines: totalLines + testLines,
    targetLines,
    remainingLines: targetLines ? Math.max(0, targetLines - totalLines - testLines) : null,
    done: modules.filter((m) => m.landed).length,
  };
}

/** One-line progress narration by module/lines, from observed facts. */
export function bigBuildProgressLine(state) {
  if (!state?.modules?.length) return '';
  const cur = state.current;
  const floor = cur?.floorLines ?? cur?.minLines;
  // A skipped module can move the workflow forward without supplying
  // implementation evidence. File checks also do not establish test results.
  const fileChecks = state.modules.filter((m) => m.landed && !m.salvaged).length;
  const skipped = state.modules.filter((m) => m.salvaged).length;
  return `[big-build] ${fileChecks}/${state.modules.length} modules meet file checks (not verified) · ${state.totalLines} code lines` +
    (skipped ? ` · ${skipped} skipped unfinished` : '') +
    (cur ? ` · current ${cur.path} ${cur.lines}${floor ? `/${floor}` : ''} lines` +
      (cur.test && !cur.testPresent ? ` · test ${cur.test} missing` : '') : '') +
    (state.targetLines ? ` · ${state.allLines ?? state.totalLines}/${state.targetLines} target lines` : '');
}

/** Steps allowed on one module before the hard ceiling switches route.
 * Was 12: at 20-50s/step that is 4-10 minutes thrashing one module
 * before anything intervenes (case 11 rerun). Six steps is enough
 * for write + append + test + one repair at the 2600-char chunk. */
export const MODULE_STEP_CEILING = 6;

/**
 * Steps allowed on one module, sized by its budget instead of flat 6:
 * a 120-line module ceilings at 4-5, a 180-line budget module is not
 * ceilinged mid-progress at 6 (child-A audit, 2026-12-19). Writes at
 * ~35 chars/line over the chunk budget + 1 verify + 1 repair, 4-12.
 */
export function moduleStepBudget(mod, chunkChars = 2000) {
  const lines = Math.max(mod?.minLines || 0, mod?.budgetLines || 0, 60) +
    (mod?.testBudgetLines || 0);
  const writes = Math.ceil((lines * 35) / Math.max(700, chunkChars));
  return Math.min(12, Math.max(4, writes + 2));
}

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
  // Quoted string literals that mention placeholder are real content (test
  // names, fixtures), not stub bodies; comments/unquoted prose still warn.
  const s = String(text ?? '').replace(/(["'`])(?:\\.|(?!\1)[^\\\r\n])*?\1/g,
    (m) => (/\bplaceholder\b/i.test(m) ? '""' : m));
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
export function bigBuildScaffold(plan, prompt = '') {
  const files = (plan?.order || []).map((f) => String(f).replace(/^\.\//, ''));
  const dirs = [...new Set(files.map((f) => {
    const i = String(f).lastIndexOf('/');
    return i > 0 ? String(f).slice(0, i) : '';
  }).filter(Boolean))];
  // scripts.test too: a live run finished its code, then died
  // verifying because `npm test` had no script (loops summary). The
  // requested script must win over the generic fallback: prompt 06
  // requires `node --test test/standards.test.mjs`, and a generic
  // `node --test` scaffold failed its package-shape check (live
  // 2026-12-20 attempt 07).
  const text = String(prompt ?? '');
  const requestedTest = /scripts\s*\{?\s*"test"\s*:\s*"([^"]+)"/.exec(text)?.[1]
    || /"scripts"\s*:\s*\{[^}]*"test"\s*:\s*"([^"]+)"/.exec(text)?.[1] || null;
  const testScript = requestedTest || 'node --test';
  let packageObj = { type: 'module', private: true, scripts: { test: testScript } };
  if (requestedTest && requestedTest !== 'node --test') {
    const name = /\bname\s+"([A-Za-z0-9_.-]+)"/.exec(text)?.[1];
    const version = /\bversion\s+"(\d+\.\d+\.\d+)"/.exec(text)?.[1];
    packageObj = {
      ...(name ? { name } : {}),
      ...(version ? { version } : {}),
      ...packageObj,
    };
  }
  const packageJson = files.some((f) => /\.(?:mjs|js|cjs)$/.test(f)) && scaffoldAllowed(text, 'package.json')
    ? { path: 'package.json', content: `${JSON.stringify(packageObj, null, 2)}\n` }
    : null;
  // A visible plan on disk from step zero: the run's ordered file list and
  // first file survive route switches and process restarts even before the
  // model writes its first file. It is a plan, not code or a stub.
  const planFile = files.length
    ? {
      path: '.termux-code/build-plan.md',
      content: ['# Build plan', '', 'Order (write module by module, tests with their module, docs last):',
        ...files.map((f, i) => `${i + 1}. ${f}${i === 0 ? ' (first file)' : ''}`), ''].join('\n'),
    }
    : null;
  return { dirs, packageJson, planFile };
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
 * Substantive lines: non-blank, not comment-only. The line target
 * is real code/tests/docs, not blank-line or comment padding a
 * model adds when the finish gate names a shortfall.
 */
export function substantiveLines(text) {
  return String(text ?? '').split('\n').filter((line) => {
    const t = line.trim();
    return t && !t.startsWith('//') && !t.startsWith('#') &&
      !t.startsWith('/*') && !t.startsWith('*') && t !== '*/';
  }).length;
}

/** Duplicate substantive-line ratio (copy-paste padding detector). */
export function duplicateLineRatio(text) {
  const lines = String(text ?? '').split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 12 && !l.startsWith('//') && !l.startsWith('#'));
  if (lines.length < 50) return 0;
  return 1 - new Set(lines).size / lines.length;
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
export function bigBuildFinishDeficiencies(prompt, { stats = {}, passedChecks = [], deliverables: deliverableOverride = null } = {}) {
  const big = detectBigBuild(prompt);
  if (!big.needed) return [];
  const plan = bigBuildPlan(prompt);
  const deliverables = Array.isArray(deliverableOverride) && deliverableOverride.length
    ? [...new Set(deliverableOverride.map((f) => String(f).replace(/^\.\//, '')).filter(Boolean))]
    : [...new Set([...creationNamedFiles(prompt), ...plan.order])];
  if (!deliverables.length) return [];
  const scopedModules = plan.modules.filter((m) => deliverables.includes(m.path));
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
    // Name the modules under budget so auto-continue writes the
    // next real module instead of vaguely "more lines" (which
    // produced top-up thrash and README padding live).
    const under = scopedModules
      .filter((m) => m.budgetLines && (Number(stats[m.path]?.lines) || 0) < m.budgetLines)
      .map((m) => `${m.path} ${Number(stats[m.path]?.lines) || 0}/~${m.budgetLines}`);
    out.push(`big build incomplete: ${totalLines} lines across named deliverables, target at least ${target} lines (keep building module by module; do not shrink the build or pad with blank lines/comments)${under.length ? `; under budget: ${under.join(', ')}` : ''}`);
  }
  if (target && totalLines >= target) {
    const substantive = deliverables
      .filter((f) => stats[f]?.exists)
      .reduce((sum, f) => sum + substantiveLines(stats[f].text), 0);
    if (substantive < Math.floor(target * 0.75)) {
      out.push(`big build incomplete: ${totalLines} raw lines but only ${substantive} substantive (non-blank, non-comment) lines against the ${target}-line target — blank/comment padding is not the build; write real module and test code`);
    }
  }
  const duplicated = deliverables
    .filter((f) => stats[f]?.exists && !DOC_FILE.test(f) && duplicateLineRatio(stats[f].text) > 0.35)
    .map((f) => `${f} (${Math.round(duplicateLineRatio(stats[f].text) * 100)}% duplicate lines)`);
  if (duplicated.length) {
    out.push(`big build incomplete: copy-paste padding in ${duplicated.join(', ')} — repeated lines are not implementation; replace with distinct real code and tests`);
  }
  if (plan.minLines) {
    const short = scopedModules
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
