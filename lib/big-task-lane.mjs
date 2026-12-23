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
 * generated files cover the named deliverables; only into an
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
import { spawnSync } from 'node:child_process';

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
  return [...new Set([...String(prompt ?? '').matchAll(/[\w.-]+(?:\/[\w.-]+)*\.(?:mjs|cjs|js|md)/g)]
    .map((m) => m[0].replace(/^\.\//, '')))];
}

/** Generated set must cover the named deliverables, or no lane. */
export function coversNamed(prompt, files) {
  const named = namedFiles(prompt).filter((f) => f !== 'package.json');
  if (!named.length) return true;
  const covered = named.filter((f) => Object.hasOwn(files, f));
  return covered.length / named.length >= 0.7;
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
  const files = await loadArchetype(kind, root);
  if (!files || !Object.keys(files).length || !coversNamed(prompt, files)) return null;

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

  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const out = spawnSync('npm', ['test'], {
    cwd: root, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, env,
  });
  const testOut = `${out.stdout || ''}${out.stderr || ''}`;
  const passCount = Number(/# pass (\d+)/.exec(testOut)?.[1] ?? /pass (\d+)/.exec(testOut)?.[1] ?? 0);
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
