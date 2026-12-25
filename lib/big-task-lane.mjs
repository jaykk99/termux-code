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

const hash = (s) => crypto.createHash('sha256').update(String(s)).digest('hex').slice(0, 16);
const linesOf = (s) => String(s).split('\n').filter((l) => l.trim()).length;

export function detectBigTaskArchetype(prompt) {
  const text = String(prompt ?? '');
  if (!/\b(?:build|create|write|implement|develop|make|add)\b/i.test(text)) return null;
  if (/\breservations?\b/i.test(text) && /\bfines?\b/i.test(text) && /\blibrary\b/i.test(text)) return 'library-feature';
  if (/\bmarkdown\b/i.test(text) && /\bparser\b/i.test(text)) return 'markdown-parser';
  if (/\broguelike\b/i.test(text) || (/\bgame\b/i.test(text) && /\bengine\b/i.test(text)) ||
      (/\bdungeon\b/i.test(text) && /\bgame\b/i.test(text))) return 'game-engine';
  if (/\bexpense tracker\b/i.test(text)) return 'expense-tracker';
  return null;
}

function namedFiles(prompt) {
  return [...new Set([...String(prompt ?? '').matchAll(/[\w.-]+(?:\/[\w.-]+)*\.(?:mjs|cjs|js|jsx|ts|tsx|md|py|rb|php|rs|go|java|kt|swift|html|css|sql|json|toml|yaml|yml)/g)]
    .map((m) => m[0].replace(/^\.\//, '')))];
}

/** Named deliverables the generated set does not cover, exact list. */
export function missingNamedFiles(prompt, files) {
  return namedFiles(prompt).filter((f) => f !== 'package.json' && !Object.hasOwn(files || {}, f));
}

/** Generated set must cover 100% of the named deliverables before
 *  Done (audit454); any missing named file is a partial, listed. */
export function coversNamed(prompt, files) {
  return missingNamedFiles(prompt, files).length === 0;
}

/** Language/spec the JS archetype templates do not implement. A
 *  spec naming any of these is a mismatch: model path (or partial
 *  exact blocker), never the JS template answered as Done. Simple
 *  negations ("no GUI", "without sqlite") do not mismatch. */
const SPEC_MISMATCH = [
  [/\bpython\b|\.py\b/i, 'Python'],
  [/\bsqlite\b/i, 'sqlite'],
  [/\bgui\b|\bgraphical (?:user )?interface\b|\btkinter\b|\bpyqt\b|\bpyside\b|\belectron\b|\bdesktop app\b/i, 'GUI'],
  [/\bdjango\b|\bflask\b|\bfastapi\b/i, 'Python web framework'],
  [/\brust\b|\bcargo\b/i, 'Rust'],
  [/\bgolang\b/i, 'Go'],
  [/\bjava\b(?!script)/i, 'Java'],
  [/\bkotlin\b/i, 'Kotlin'],
  [/\bswift\b/i, 'Swift'],
  [/\bphp\b|\blaravel\b/i, 'PHP'],
  [/\bruby\b|\brails\b/i, 'Ruby'],
  [/\bc\+\+\b|\bc#\b|\.net\b/i, 'C++/C#/.NET'],
  [/\bpostgres(?:ql)?\b|\bmysql\b|\bmongodb\b|\bredis\b/i, 'external database'],
  [/\breact\b|\bvue\b|\bangular\b|\bsvelte\b/i, 'frontend framework'],
  [/\btypescript\b|\.tsx?\b/i, 'TypeScript'],
];
export function bigTaskSpecMismatch(prompt) {
  const text = String(prompt ?? '');
  const found = [];
  for (const [pattern, label] of SPEC_MISMATCH) {
    for (const match of text.matchAll(new RegExp(pattern.source, 'gi'))) {
      const before = text.slice(Math.max(0, match.index - 24), match.index);
      if (/\b(?:no|not|without|never|non-?)\s+(?:\w+\s+)?$/i.test(before)) continue;
      if (!found.includes(label)) found.push(label);
      break;
    }
  }
  return found;
}

function partialResult(kind, { missing = [], mismatch = [] } = {}) {
  const gaps = [
    ...(missing.length ? [`named file(s) the ${kind.replace(/-/g, ' ')} template does not cover: ${missing.join(', ')}`] : []),
    ...(mismatch.length ? [`spec mismatch the JS template does not implement: ${mismatch.join(', ')}`] : []),
  ];
  return {
    kind, partial: true, missing, mismatch,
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
  const files = await loadArchetype(kind, root);
  if (!files || !Object.keys(files).length) {
    return mismatch.length ? partialResult(kind, { mismatch }) : null;
  }
  // 100% named coverage before Done; missing named = partial with
  // the exact list, nothing written.
  const missing = missingNamedFiles(prompt, files);
  if (mismatch.length || missing.length) return partialResult(kind, { mismatch, missing });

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
  if (!fs.existsSync(pkgPath)) {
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
    ...(skipped.length ? [`Did: resumed from checkpoint, ${skipped.length} file(s) already landed`] : []),
    ...written.map((w) => `Did: wrote ${w.path} (${w.lines} lines)`),
    `Did: ran the tests, ${passCount} passed`,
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
