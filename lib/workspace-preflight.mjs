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
 * Caps keep it honest on small-context Horde rungs: at most 40 files
 * listed, file bodies only when the workspace is small, total note
 * ~7000 chars. Anything bigger returns null and the model explores
 * as before. Test execution is the project's own test command, the
 * same one the agent would run under auto-approve; a deny rule on
 * run_tests/bash is honoured by the caller passing runTests=false.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const SKIP_DIRS = new Set(['node_modules', '.git', '.termux-code', 'dist', 'build', 'coverage', '__pycache__']);
const SOURCE_EXT = /\.(?:mjs|cjs|js|ts|tsx|jsx|py|rs|go|java|rb|php|c|cpp|h|css|html|json|ya?ml|toml|sh|md)$/i;
export const PREFLIGHT_MAX_FILES = 40;
export const PREFLIGHT_MAX_CHARS = 7000;
const PER_FILE_CHARS = 2500;

export function listWorkspaceFiles(root, max = PREFLIGHT_MAX_FILES) {
  const out = [];
  const walk = (dir, rel) => {
    if (out.length > max) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (out.length > max) return;
      if (e.name.startsWith('.') && e.name !== '.gitignore') continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) walk(path.join(dir, e.name), r); }
      else if (e.isFile()) out.push(r);
    }
  };
  walk(root, '');
  return out;
}

/** The project's own test command, or null. Never invents one. */
export function discoverTestCommand(root, files) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    if (typeof pkg.scripts?.test === 'string' && pkg.scripts.test.trim() &&
        !/no test specified/i.test(pkg.scripts.test)) return 'npm test';
  } catch { /* no package.json */ }
  if (files.some((f) => /(?:^|\/)(?:test|tests|__tests__)\//.test(f) || /\.test\.(?:mjs|cjs|js)$/.test(f))) {
    return 'node --test';
  }
  return null;
}

/**
 * Build the preflight note, or null when the workspace is too big or
 * empty for it to help. `named` = files the prompt mentions (read
 * first). `runTests` false skips test execution (deny rule).
 */
export function workspacePreflight(root, { prompt = '', runTests = true, timeoutMs = 60_000 } = {}) {
  if (!root) return null;
  const files = listWorkspaceFiles(root);
  if (files.length > PREFLIGHT_MAX_FILES) return null;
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
    if (/package\.json/.test(prompt) && !fs.existsSync(path.join(root, 'package.json'))) {
      fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: path.basename(root), version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n');
      made.push('package.json');
    }
    const order = namedPaths.length ? ` Write in this order, one file per reply at most: ${namedPaths.join(', ')}.` : '';
    return { note: `[Local preflight: this directory was empty; already scaffolded locally: ${made.join(', ') || 'nothing needed'}. Do NOT web-search, list, glob, mkdir, or plan.${order} Start writing code in your FIRST reply, tests included, then run the tests once and finish with the Done report when they pass.]`, files: made, testCommand: null };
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
    const clipped = body.length > PER_FILE_CHARS ? `${body.slice(0, PER_FILE_CHARS)}\n... [clipped]` : body;
    const block = `\n--- ${f} ---\n${clipped}`;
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
  return { note: lines.join('\n'), files, testCommand };
}
