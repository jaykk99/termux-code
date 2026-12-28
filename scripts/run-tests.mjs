#!/usr/bin/env node
/**
 * Bounded suite runner. Plain `node --test <200 files>` defaults to
 * one child process per core with no per-test timeout: on a small
 * VM (1.5 CPU quota, 4 reported cores) dozens of CLI-spawning test
 * files thrash, individual tests stretch to minutes, and one hung
 * test (long-turn repeated-promises under load) eats the whole run
 * with no name attached. Cap concurrency, cap each test, and probe
 * flag support so Node 20 (no --test-concurrency) still runs.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const args = process.argv.slice(2);
const files = args.length ? args : pkg.testFiles;
if (!Array.isArray(files) || !files.length) {
  console.error('run-tests: no test files (package.json testFiles missing)');
  process.exit(2);
}

function flagSupported(flag) {
  const probe = path.join(os.tmpdir(), `tc-flag-probe-${process.pid}.test.mjs`);
  fs.writeFileSync(probe, "import {test} from 'node:test'; test('probe', () => {});\n");
  try {
    const r = spawnSync(process.execPath, ['--test', flag, probe], { encoding: 'utf8', timeout: 30_000 });
    return r.status === 0;
  } catch { return false; } finally { fs.rmSync(probe, { force: true }); }
}

if (!args.length) {
  const listed = new Set(files);
  const orphans = fs.readdirSync(path.join(root, 'tests'))
    .filter((f) => f.endsWith('.test.mjs'))
    .map((f) => `tests/${f}`)
    .filter((f) => !listed.has(f));
  if (orphans.length) {
    console.error(`run-tests: orphan test files not in package.json testFiles: ${orphans.join(', ')}`);
    process.exit(2);
  }
}

const concurrency = Number(process.env.TEST_CONCURRENCY) ||
  (process.env.GITHUB_ACTIONS ? 4 : 2);
const timeoutMs = Number(process.env.TEST_TIMEOUT_MS) || 300_000;
const flags = [];
if (flagSupported(`--test-concurrency=${concurrency}`)) flags.push(`--test-concurrency=${concurrency}`);
if (flagSupported(`--test-timeout=${timeoutMs}`)) flags.push(`--test-timeout=${timeoutMs}`);

// Isolate the suite from the user's real ~/.termux-code state: every test
// child gets a fresh temp HOME. TERMUX_CODE_REAL_HOME lets the guard test
// prove the isolation without touching the real home.
const realHome = process.env.HOME || process.env.USERPROFILE || os.homedir();
const testHome = fs.mkdtempSync(path.join(os.tmpdir(), 'tc-test-home-'));
const cleanupHome = () => { try { fs.rmSync(testHome, { recursive: true, force: true }); } catch { /* best effort */ } };
const childEnv = {
  ...process.env,
  HOME: testHome,
  TERMUX_CODE_TEST_HOME: '1',
  TERMUX_CODE_REAL_HOME: realHome,
};
const child = spawn(process.execPath, ['--test', ...flags, ...files], {
  cwd: root, stdio: 'inherit', env: childEnv,
});
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => { cleanupHome(); child.kill(sig); });
}
process.on('exit', cleanupHome);
child.on('close', (code, signal) => {
  cleanupHome();
  if (signal) { process.kill(process.pid, signal); return; }
  process.exit(code ?? 1);
});
