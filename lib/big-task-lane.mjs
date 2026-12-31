/**
 * Big-task deterministic expansion lane (J 2026-12-23: "I need it
 * to do big crazy tasks").
 *
 * Why: arbitrary big builds (game engine, parser, multi-file
 * feature) forced weak Horde models to hand-write ~800 lines in
 * ~2000-char chunks at 20-50s of queue per step. That is 14+
 * perfect steps; thrash, malformed/invented tool calls and the
 * 600s honest-fail ate every run. The CRUD spec lane already
 * proved the shape that works: harness expands real, tested code
 * locally from a recognized shape, zero model steps, honestly
 * labelled. This lane extends that shape to archetypes the spec
 * lane cannot express: game engine, markdown parser, library
 * reservations+fines feature, expense tracker.
 *
 * Guardrails: only fires on a strong archetype match whose
 * generated files cover ALL named deliverables (audit454: 100%,
 * not 70% — 3 of 10 named missing used to answer Done / Not done
 * yet: nothing) and whose language/spec matches the archetype
 * (a Python/sqlite/GUI spec never gets the JS CLI template as
 * Done); missing named files or a spec mismatch return a partial
 * naming the exact gap and the caller falls through to the model
 * path. Only into an
 * empty-ish workspace (or a matching checkpoint resume, or the
 * existing library app for the feature shape); writes a
 * checkpoint after every file so a kill resumes instead of
 * restarting; runs the project's own tests and rolls every
 * generated file back on failure, then the model path runs as
 * before. Nothing is faked: generated code is real, tests are
 * real, and the answer says deterministic expansion, zero model
 * steps.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { runProjectTests } from './fast-verify.mjs';
import { scaffoldAllowed, exactFilesSpec } from './spec-files.mjs';

const hash = (s) => crypto.createHash('sha256').update(String(s)).digest('hex').slice(0, 16);
const linesOf = (s) => String(s).split('\n').filter((l) => l.trim()).length;

/** Negated mention (audit460): "not a game engine", "do not build
 *  a markdown parser", "instead of X", "X is not needed" must not
 *  count as asking for X. Clause-scoped: negation in the same
 *  comma/semicolon/sentence segment before the mention, or a
 *  trailing "is not ..." right after it. "no-frills" is not a
 *  negation; "not only X" affirms X. */
function isNegatedMention(text, index, length) {
  const before = text.slice(0, index);
  const cut = Math.max(before.lastIndexOf(','), before.lastIndexOf(';'),
    before.lastIndexOf('.'), before.lastIndexOf('\n'), before.lastIndexOf('—'));
  const seg = before.slice(cut + 1);
  if (/\bnot\s+only\b/i.test(seg)) return false;
  if (/(?:\b(?:instead\s+of|rather\s+than|without|never|excluding|except|skip|avoid|no\s+need\s+for|not|no(?=\s))\b|n't\b)/i.test(seg)) return true;
  const after = text.slice(index + length, index + length + 32);
  return /^\s+(?:is|are|was|were)\s+(?:not|never)\b/i.test(after)
    || /^\s+(?:isn't|aren't|wasn't|weren't)\b/i.test(after);
}

/** First affirmative (non-negated) match index, or -1. */
function affirmativeIndex(text, pattern) {
  for (const m of text.matchAll(new RegExp(pattern.source, 'gi'))) {
    if (!isNegatedMention(text, m.index, m[0].length)) return m.index;
  }
  return -1;
}
const affirmed = (text, pattern) => affirmativeIndex(text, pattern) !== -1;

export function detectBigTaskArchetype(prompt) {
  const text = String(prompt ?? '');
  if (!/\b(?:build|create|write|implement|develop|make|add)\b/i.test(text)) return null;
  // Negated mentions excluded (audit460): priority among affirmed
  // archetypes is unchanged, so legit asks detect as before.
  if (affirmed(text, /\breservations?\b/) && affirmed(text, /\bfines?\b/) && affirmed(text, /\blibrary\b/)) return 'library-feature';
  if (affirmed(text, /\bmarkdown\b/) && affirmed(text, /\bparser\b/)) return 'markdown-parser';
  if (affirmed(text, /\broguelike\b/) ||
      (affirmed(text, /\bgame\b/) && affirmed(text, /\bengine\b/)) ||
      (affirmed(text, /\bdungeon\b/) && affirmed(text, /\bgame\b/))) return 'game-engine';
  if (affirmed(text, /\bexpense tracker\b/)) return 'expense-tracker';
  return null;
}

/** Product names that look like files but are spec words, never
 *  named deliverables ("build it with Next.js / Node.js"). */
const NOT_A_FILE = new Set(['node.js', 'next.js', 'nuxt.js', 'vue.js', 'three.js',
  'express.js', 'angular.js', 'ember.js', 'backbone.js', 'd3.js', 'chart.js',
  'moment.js', 'socket.io', 'asp.net', 'vb.net']);
const NAMED_EXT = 'mjs|cjs|js|jsx|ts|tsx|mts|cts|md|markdown|py|rb|php|rs|go|java|kt|kts|swift|html|htm|css|scss|sass|less|sql|json|jsonc|toml|yaml|yml|txt|csv|xml|sh|bash|zsh|c|h|cpp|cxx|cc|hpp|hh|cs|fs|vb|ex|exs|erl|hrl|hs|lua|pl|pm|r|scala|clj|cljs|dart|vue|svelte|astro|cfg|ini|conf|lock|gradle|proto|graphql|gql|wasm|png|jpg|jpeg|gif|svg|ico|pdf|zip|tar|gz';
/** Extensionless deliverables. Dockerfile/Makefile family matches
 *  any case; LICENSE/README family only in its conventional caps
 *  form, so prose ("a license note") is not a deliverable. */
const EXTENSIONLESS_ANY_CASE = 'Dockerfile|Makefile|Gemfile|Rakefile|Procfile|Jenkinsfile|Vagrantfile|Brewfile|Justfile|Taskfile|Containerfile';
const EXTENSIONLESS_CAPS = 'LICENSE|LICENCE|README|CHANGELOG|CONTRIBUTING|AUTHORS|NOTICE|COPYING|INSTALL|TODO';

function namedFiles(prompt) {
  const text = String(prompt ?? '');
  const found = [];
  const push = (raw) => {
    const f = raw.replace(/^\.\//, '');
    if (!NOT_A_FILE.has(f.toLowerCase()) && !found.includes(f)) found.push(f);
  };
  for (const m of text.matchAll(new RegExp(`[\\w.-]+(?:\\/[\\w.-]+)*\\.(?:${NAMED_EXT})\\b`, 'gi'))) push(m[0]);
  for (const m of text.matchAll(new RegExp(`(?:[\\w.-]+\\/)*(?:${EXTENSIONLESS_ANY_CASE})\\b(?!\\.[\\w])`, 'gi'))) push(m[0]);
  for (const m of text.matchAll(new RegExp(`(?:[\\w.-]+\\/)*(?:${EXTENSIONLESS_CAPS})\\b(?!\\.[\\w])`, 'g'))) push(m[0]);
  for (const m of text.matchAll(/(?:[\w.-]+\/)*\.(?:gitignore|dockerignore|env|npmrc|nvmrc|editorconfig|gitattributes)\b/g)) push(m[0]);
  return found;
}

/** Named deliverables the generated set does not cover, exact list.
 *  Coverage is case-insensitive (SRC/CLI.MJS is src/cli.mjs on the
 *  template side); the missing list keeps the ask's spelling. */
export function missingNamedFiles(prompt, files) {
  const covered = new Set(Object.keys(files || {}).map((f) => f.toLowerCase()));
  return namedFiles(prompt).filter((f) => f.toLowerCase() !== 'package.json' && !covered.has(f.toLowerCase()));
}

/** Generated set must cover 100% of the named deliverables before
 *  Done (audit454); any missing named file is a partial, listed. */
export function coversNamed(prompt, files) {
  return missingNamedFiles(prompt, files).length === 0;
}

/** Language/spec the JS archetype templates do not implement. A
 *  spec naming any of these is a mismatch: model path (or partial
 *  exact blocker), never the JS template answered as Done. Simple
 *  negations ("no GUI", "without sqlite") do not mismatch.
 *  Aliases normalized (audit460): Go-the-language, SQLite3,
 *  SvelteKit/Next.js/Nuxt/Remix, CSharp/FSharp/.NET. */
const SPEC_MISMATCH = [
  [/\bpython\b|\.py\b/i, 'Python'],
  [/\bsqlite3?\b/i, 'sqlite'],
  [/\bgui\b|\bgraphical (?:user )?interface\b|\btkinter\b|\bpyqt\b|\bpyside\b|\belectron\b|\bdesktop app\b|\bunity\b|\bgodot\b/i, 'GUI'],
  [/\bdjango\b|\bflask\b|\bfastapi\b/i, 'Python web framework'],
  [/\brust\b|\bcargo\b/i, 'Rust'],
  [/\bgolang\b|\bgo\s+language\b|\bin\s+go\b|\busing\s+go\b|\bwritten\s+in\s+go\b|\bgo\s+(?:module|program|app|cli|service|backend|server)\b|\.go\b/i, 'Go'],
  [/\bjava\b(?!script)/i, 'Java'],
  [/\bkotlin\b/i, 'Kotlin'],
  [/\bswift\b/i, 'Swift'],
  [/\bphp\b|\blaravel\b/i, 'PHP'],
  [/\bruby\b|\brails\b/i, 'Ruby'],
  [/\bc\+\+(?![\w+])|\bc#(?![\w])|\bc\s?sharp\b|\bf#(?![\w])|\bf\s?sharp\b|\.net\b|\basp\.net\b|\bblazor\b|\bdotnet\b/i, 'C++/C#/.NET'],
  [/\bscala\b|\bhaskell\b|\belixir\b|\berlang\b|\bdart\b|\bflutter\b|\blua\b|\bperl\b/i, 'other language'],
  [/\bpostgres(?:ql)?\b|\bmysql\b|\bmongodb\b|\bredis\b/i, 'external database'],
  [/\breact\b|\bvue(?:\.js)?\b|\bangular\b|\bsvelte(?:kit)?\b|\bnext\.?js\b|\bnuxt(?:\.js)?\b|\bremix\b|\bsolid\s?js\b|\bqwik\b/i, 'frontend framework'],
  [/\btypescript\b|\.tsx?\b/i, 'TypeScript'],
];
export function bigTaskSpecMismatch(prompt) {
  const text = String(prompt ?? '');
  const found = [];
  for (const [pattern, label] of SPEC_MISMATCH) {
    if (affirmed(text, pattern) && !found.includes(label)) found.push(label);
  }
  return found;
}

/** Per-archetype feature requirements the template does not
 *  implement (audit460), bounded to named feature terms. Asking
 *  for one is a different spec: partial to the model path, never
 *  the template answered Done. Negated features ("no charts")
 *  and implemented ones (markdown tables/strikethrough, game
 *  saves/quests, tracker categories/monthly totals) stay clean. */
const UNSUPPORTED_FEATURES = {
  'markdown-parser': [
    [/\bfootnotes?\b/i, 'footnotes'],
    [/\btask lists?\b|\bcheckbox(?:es)?\b|\bgfm task\b/i, 'GFM task lists'],
    [/\bmath(?:jax)?\b|\bkatex\b|\blatex\b|\bequations?\b/i, 'math rendering'],
    [/\bmermaid\b|\bdiagrams?\b/i, 'diagrams'],
    [/\bsyntax highlighting\b|\bhighlight\.js\b|\bprism\b|\bshiki\b/i, 'syntax highlighting'],
    [/\bfront ?matter\b/i, 'front matter'],
    [/\bdefinition lists?\b/i, 'definition lists'],
    [/\bemoji\b/i, 'emoji shortcodes'],
    [/\bwikilinks?\b|\bcallouts?\b|\badmonitions?\b/i, 'wikilinks/callouts'],
    [/\bfull\s+(?:gfm|github[- ]flavou?red|commonmark)\b|\bcommonmark spec\b|\bgfm\b(?!\s+tables?\b)/i, 'full GFM/CommonMark'],
    [/\btable of contents\b|\btoc generation\b/i, 'table of contents'],
  ],
  'game-engine': [
    [/\bmultiplayer\b|\bco-?op\b|\bpvp\b/i, 'multiplayer'],
    [/\bonline\b|\bnetworking\b|\bwebsockets?\b|\bnetcode\b/i, 'online/networking'],
    [/\b3d\b|\bthree\.js\b|\bwebgl\b|\bopengl\b|\bcanvas\b|\bsprites?\b|\bgraphics\b/i, '3D/graphics'],
    [/\bsound\b|\bmusic\b|\baudio\b|\bsfx\b/i, 'sound/music'],
    [/\breal[- ]time\b/i, 'real-time play'],
    [/\bphysics\b/i, 'physics'],
    [/\btouch controls?\b|\bmobile controls?\b|\bvr\b|\bvirtual reality\b/i, 'touch/VR controls'],
  ],
  'expense-tracker': [
    [/\bcharts?\b|\bgraphs?\b|\bvisuali[sz]ations?\b|\bdashboards?\b/i, 'charts/dashboard'],
    [/\bbank sync\b|\bbank import\b|\bplaid\b/i, 'bank sync'],
    [/\bocr\b|\breceipt scanning\b|\bscan receipts?\b/i, 'receipt scanning'],
    [/\bmulti[- ]currency\b|\bcurrency conversion\b|\bexchange rates?\b/i, 'multi-currency'],
    [/\brecurring\b|\bsubscriptions? tracking\b/i, 'recurring expenses'],
    [/\bbudgets?\b|\bbudget alerts?\b/i, 'budgets'],
    [/\bcloud sync\b|\bsync across\b/i, 'cloud sync'],
    [/\btax reports?\b|\btax export\b/i, 'tax reports'],
    [/\bcsv\b|\bpdf export\b|\bexport to\b/i, 'CSV/PDF export'],
    [/\bshared\b|\bmulti[- ]user\b|\bhousehold\b/i, 'shared/multi-user'],
    [/\breminders?\b|\bnotifications?\b/i, 'reminders/notifications'],
  ],
  'library-feature': [
    [/\bemail notifications?\b|\bsms\b|\btext messages?\b|\bnotifications?\b/i, 'notifications'],
    [/\bbarcode\b|\bisbn scan\w*\b|\brfid\b/i, 'barcode/RFID'],
    [/\bonline payments?\b|\bstripe\b|\bcard payments?\b|\bpay online\b/i, 'online payments'],
    [/\binterlibrary\b/i, 'interlibrary loans'],
    [/\bself[- ]checkout\b|\bkiosk\b/i, 'self-checkout kiosk'],
  ],
};
export function bigTaskUnsupportedFeatures(kind, prompt) {
  const text = String(prompt ?? '');
  const found = [];
  for (const [pattern, label] of UNSUPPORTED_FEATURES[kind] || []) {
    if (affirmed(text, pattern) && !found.includes(label)) found.push(label);
  }
  return found;
}

function partialResult(kind, { missing = [], mismatch = [], unsupported = [] } = {}) {
  const gaps = [
    ...(missing.length ? [`named file(s) the ${kind.replace(/-/g, ' ')} template does not cover: ${missing.join(', ')}`] : []),
    ...(mismatch.length ? [`spec mismatch the JS template does not implement: ${mismatch.join(', ')}`] : []),
    ...(unsupported.length ? [`feature(s) the ${kind.replace(/-/g, ' ')} template does not implement: ${unsupported.join(', ')}`] : []),
  ];
  return {
    kind, partial: true, missing, mismatch, unsupported,
    files: [], totalLines: 0, passCount: 0, written: [], skipped: [],
    answer: [
      `Not done yet: ${gaps.join('; ')}. Nothing was written by the template lane.`,
      'Next: model path builds the exact named files / spec above; the template is not Done for this ask.',
    ].join('\n'),
  };
}

async function loadArchetype(kind, root) {
  try {
    if (kind === 'game-engine') return (await import('./big-task/game.mjs')).gameFiles();
    if (kind === 'markdown-parser') return (await import('./big-task/parser.mjs')).parserFiles();
    if (kind === 'expense-tracker') return (await import('./big-task/tracker.mjs')).trackerFiles();
    if (kind === 'library-feature') {
      const existing = {};
      for (const f of ['src/library.mjs', 'src/store.mjs', 'src/cli.mjs', 'README.md']) {
        try { existing[f] = fs.readFileSync(path.join(root, f), 'utf8'); } catch { /* missing */ }
      }
      if (!existing['src/library.mjs']) return null;
      return (await import('./big-task/feature.mjs')).featureFiles(existing);
    }
  } catch { return null; }
  return null;
}

function workspaceFiles(root) {
  const out = [];
  const walk = (dir, rel) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name === '.termux-code' || e.name === 'node_modules' || e.name === '.git') continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(dir, e.name), r);
      else out.push(r);
    }
  };
  walk(root, '');
  return out;
}

export async function runBigTaskLane(root, prompt, { timeoutMs = 120_000 } = {}) {
  const kind = detectBigTaskArchetype(prompt);
  if (!kind || !root) return null;
  // Language/spec match first (audit454): a Python/sqlite/GUI spec
  // matching an archetype keyword is a partial exact blocker for
  // the model path, never the JS template built and answered Done.
  const mismatch = bigTaskSpecMismatch(prompt);
  const unsupported = bigTaskUnsupportedFeatures(kind, prompt);
  const files = await loadArchetype(kind, root);
  if (!files || !Object.keys(files).length) {
    return (mismatch.length || unsupported.length) ? partialResult(kind, { mismatch, unsupported }) : null;
  }
  // 100% named coverage before Done; missing named = partial with
  // the exact list, nothing written.
  const missing = missingNamedFiles(prompt, files);
  const exact = exactFilesSpec(prompt);
  const extra = exact.exact && exact.files.length
    ? Object.keys(files).filter((f) => !exact.files.includes(f)) : [];
  if (extra.length) {
    return partialResult(kind, { mismatch: [...mismatch, `exact file set (${exact.files.join(', ')}) excludes generated file(s): ${extra.join(', ')}`], missing, unsupported });
  }
  if (mismatch.length || missing.length || unsupported.length) return partialResult(kind, { mismatch, missing, unsupported });

  const checkpointPath = path.join(root, '.termux-code', 'big-task-checkpoint.json');
  const promptHash = hash(prompt);
  let checkpoint = null;
  try { checkpoint = JSON.parse(fs.readFileSync(checkpointPath, 'utf8')); } catch { /* none */ }
  const resuming = checkpoint?.promptHash === promptHash && checkpoint?.kind === kind;

  // Empty-ish guard: never overwrite a different existing
  // implementation. Feature shape patches its own app by design.
  if (kind !== 'library-feature' && !resuming) {
    const existing = workspaceFiles(root).filter((f) => f !== 'package.json');
    const clash = existing.filter((f) => {
      if (!Object.hasOwn(files, f)) return true;
      try { return fs.readFileSync(path.join(root, f), 'utf8').trim().length > 0; } catch { return false; }
    });
    if (clash.length) return null;
  }

  const originals = new Map(); // path -> prior content or null
  const written = [];
  const skipped = [];
  const done = resuming && Array.isArray(checkpoint.files) ? checkpoint.files : [];
  const saveCheckpoint = () => {
    fs.mkdirSync(path.dirname(checkpointPath), { recursive: true });
    fs.writeFileSync(checkpointPath, JSON.stringify({
      kind, promptHash,
      files: [...done.filter((d) => !written.some((w) => w.path === d.path)),
        ...written.map((w) => ({ path: w.path, lines: w.lines, hash: w.hash }))],
    }, null, 2));
  };

  // package.json scaffold if missing (local, no code faked).
  const pkgPath = path.join(root, 'package.json');
  if (!fs.existsSync(pkgPath) && scaffoldAllowed(prompt, 'package.json')) {
    originals.set('package.json', null);
    fs.writeFileSync(pkgPath, `${JSON.stringify({ type: 'module', private: true, scripts: { test: 'node --test' } }, null, 2)}\n`);
  }

  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, rel);
    const priorDone = done.find((d) => d.path === rel);
    if (priorDone && fs.existsSync(full) && hash(fs.readFileSync(full, 'utf8')) === priorDone.hash) {
      skipped.push(rel);
      continue;
    }
    if (!originals.has(rel)) {
      originals.set(rel, fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : null);
    }
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
    written.push({ path: rel, lines: linesOf(content), hash: hash(content) });
    saveCheckpoint(); // checkpoint each file: kill resumes here
  }

  const out = runProjectTests(root, { timeoutMs });
  const passCount = out.passCount;
  // Attempt ledger: every big-task try is recorded with its
  // outcome class, so a failure is a loop iteration with evidence,
  // not a dead end (J: "if it doesn't work go again").
  try {
    const ledger = path.join(root, '.termux-code', 'big-task-attempts.jsonl');
    fs.mkdirSync(path.dirname(ledger), { recursive: true });
    fs.appendFileSync(ledger, `${JSON.stringify({
      at: new Date().toISOString(), kind, promptHash,
      outcome: out.status === 0 && passCount > 0 ? 'pass' : 'tests-failed-rollback-to-model',
      passCount, files: Object.keys(files).length,
    })}\n`);
  } catch { /* ledger is bookkeeping only */ }
  if (out.status !== 0 || passCount === 0) {
    // Roll back every generated file; model path runs as before.
    for (const [rel, prior] of originals) {
      const full = path.join(root, rel);
      if (prior === null) { try { fs.rmSync(full); } catch { /* gone */ } }
      else fs.writeFileSync(full, prior);
    }
    try { fs.rmSync(checkpointPath); } catch { /* gone */ }
    return null;
  }

  const all = Object.entries(files).map(([rel, content]) => ({ path: rel, lines: linesOf(content) }));
  const total = all.reduce((s, f) => s + f.lines, 0);
  const did = [
    ...(skipped.length ? [`resumed ${skipped.length} file(s) already written`] : []),
    ...written.map((w) => `writing ${w.path} (${w.lines} lines)`),
    `test passed (${passCount} passed)`,
  ];
  const answer = [
    'Workflow:',
    `1. Plan the ${kind.replace(/-/g, ' ')} build (${all.length} files, ~${total} lines)`,
    '   |',
    '2. Write each module + its tests, checkpoint each',
    '   |',
    '3. Run the full tests, fix what fails',
    '   |',
    '4. Done / Not done yet / Next report',
    ...did,
    `Done: ${kind.replace(/-/g, ' ')} built, ${total} lines across ${all.length} files, tests passed. Deterministic expansion, zero model steps.`,
    'Not done yet: nothing.',
    'Next: nothing. /details shows the full report.',
  ].join('\n');
  return { kind, files: all, totalLines: total, passCount, written: written.map((w) => w.path), skipped, answer };
}
