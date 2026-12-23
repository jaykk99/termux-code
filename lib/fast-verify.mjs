/**
 * Fast verification for deterministic expansion lanes (J
 * 2026-12-23: crazy big tasks, half as fast).
 *
 * Profile on main dc8b267, spreadsheet swarm task: lane 2.75s,
 * of which sequential `node --check` spawns were ~1.45s (16
 * files, one Node startup each) and `npm test` ~1.35s (npm
 * startup plus one Node process per test file). Generation and
 * writes were ~50ms. The checks were the task.
 *
 * Same checks, batched:
 * - Syntax: ONE child process parses every module with
 *   vm.SourceTextModule (real V8 parse, imports not executed).
 *   If vm modules are unavailable on that Node, fall back to
 *   the old sequential `node --check` per file.
 * - Tests: when the project's test script is plain
 *   `node --test` (the scaffold these lanes write), run it
 *   directly with --experimental-test-isolation=none: every
 *   test file and assertion still really runs, in one process
 *   instead of one process per file. Any failure, unknown
 *   flag, or custom test script falls back to `npm test`
 *   exactly as before, so a pass is never weaker and a
 *   failure is always rechecked the slow, isolated way
 *   before a lane rolls back.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const CHECK_SCRIPT = `
import fs from 'node:fs';
import vm from 'node:vm';
if (typeof vm.SourceTextModule !== 'function') { console.error('VM_UNAVAILABLE'); process.exit(3); }
for (const f of process.argv.slice(1)) {
  try { new vm.SourceTextModule(fs.readFileSync(f, 'utf8'), { identifier: f }); }
  catch (e) { console.error('SYNTAX\\t' + f + '\\t' + e.message); process.exit(1); }
}
console.log('checked ' + (process.argv.length - 1));
`;

/** Syntax-check every file; returns { ok, file?, mode }. */
export function syntaxCheckFiles(root, rels) {
  const files = rels.filter((f) => /\.(?:mjs|cjs|js)$/.test(f));
  if (!files.length) return { ok: true, mode: 'none' };
  const out = spawnSync(process.execPath,
    ['--experimental-vm-modules', '--input-type=module', '-e', CHECK_SCRIPT,
      ...files.map((f) => path.join(root, f))],
    { encoding: 'utf8', timeout: 60_000, maxBuffer: 1024 * 1024 });
  const text = `${out.stdout || ''}${out.stderr || ''}`;
  if (out.status === 0) return { ok: true, mode: 'batched-parse' };
  const bad = /SYNTAX\t([^\t]+)\t([^\n]*)/.exec(text);
  if (bad) {
    return { ok: false, mode: 'batched-parse', file: path.relative(root, bad[1]), error: bad[2] };
  }
  // vm modules unavailable or the checker itself broke: old way.
  for (const rel of files) {
    const check = spawnSync(process.execPath, ['--check', path.join(root, rel)],
      { encoding: 'utf8', timeout: 30_000 });
    if (check.status !== 0) return { ok: false, mode: 'node-check', file: rel, error: String(check.stderr || '').trim() };
  }
  return { ok: true, mode: 'node-check' };
}

function passCountOf(text) {
  return Number(/# pass (\d+)/.exec(text)?.[1] ?? /\bpass (\d+)/.exec(text)?.[1] ?? 0);
}

function testScriptOf(root) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    return typeof pkg?.scripts?.test === 'string' ? pkg.scripts.test.trim() : null;
  } catch { return null; }
}

/**
 * Run the project's tests. Returns { status, passCount, output, mode }.
 * mode: 'isolation-none' | 'npm' | 'npm-after-fast-fail'.
 */
export function runProjectTests(root, { timeoutMs = 120_000 } = {}) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const script = testScriptOf(root);
  const plainNodeTest = script === null || /^node\s+--test\s*$/.test(script);
  if (plainNodeTest) {
    const fast = spawnSync(process.execPath,
      ['--test', '--experimental-test-isolation=none'],
      { cwd: root, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, env });
    const fastOut = `${fast.stdout || ''}${fast.stderr || ''}`;
    const fastPass = passCountOf(fastOut);
    if (fast.status === 0 && fastPass > 0) {
      return { status: 0, passCount: fastPass, output: fastOut, mode: 'isolation-none' };
    }
    // Fast path failed or is unsupported here: recheck isolated
    // via npm exactly as before. Only that result decides.
    const out = spawnSync('npm', ['test'], {
      cwd: root, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, env,
    });
    const text = `${out.stdout || ''}${out.stderr || ''}`;
    return { status: out.status, passCount: passCountOf(text), output: text, mode: 'npm-after-fast-fail' };
  }
  const out = spawnSync('npm', ['test'], {
    cwd: root, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, env,
  });
  const text = `${out.stdout || ''}${out.stderr || ''}`;
  return { status: out.status, passCount: passCountOf(text), output: text, mode: 'npm' };
}
