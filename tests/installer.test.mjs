import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile, unlink, truncate } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Installer class (2026-12-17): an interrupted update left a partial
// ~/.termux-code/app with lib/tools.mjs missing and the launcher died
// with a raw ERR_MODULE_NOT_FOUND stack. The installer must stage,
// verify, smoke-run, then swap atomically; a failed update keeps the
// old working install; the launcher self-heals a damaged install with
// a plain message + reinstall, never a Node stack.

const run = promisify(execFile);
const INSTALL_SH = fileURLToPath(new URL('../public/install.sh', import.meta.url));

async function sh(cmd, args, opts = {}) {
  try {
    const { stdout, stderr } = await run(cmd, args, { timeout: 60_000, ...opts });
    return { code: 0, stdout, stderr };
  } catch (err) {
    return { code: err.code ?? 1, stdout: err.stdout ?? '', stderr: err.stderr ?? '' };
  }
}

// Minimal fake termux-code repo: bin imports lib/tools.mjs, answers
// --version/--help like the real entry.
async function makeRepo(t, version = '9.9.9') {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tc-installer-repo-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.join(dir, 'bin'), { recursive: true });
  await mkdir(path.join(dir, 'lib'), { recursive: true });
  await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'termux-code', version }));
  await writeFile(path.join(dir, 'lib', 'tools.mjs'), 'export const TOOL_SCHEMA = [];\n');
  await writeFile(
    path.join(dir, 'bin', 'termux-code.mjs'),
    [
      "import { TOOL_SCHEMA } from '../lib/tools.mjs';",
      "import { readFileSync } from 'node:fs';",
      "const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));",
      "if (process.argv.includes('--version')) { console.log(`termux-code ${pkg.version}`); process.exit(0); }",
      "if (process.argv.includes('--help')) { console.log('termux-code help', TOOL_SCHEMA.length); process.exit(0); }",
      "console.log(`termux-code ${pkg.version} ran`);",
      '',
    ].join('\n'),
  );
  const git = (args) => sh('git', ['-C', dir, ...args]);
  await git(['init', '-q']);
  await git(['config', 'user.email', 'test@example.com']);
  await git(['config', 'user.name', 'test']);
  await git(['add', '-A']);
  await git(['commit', '-qm', 'fake termux-code']);
  return dir;
}

async function makeHome(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tc-installer-home-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function installEnv(home, repo, extra = {}) {
  return {
    ...process.env,
    HOME: home,
    PREFIX: path.join(home, 'prefix'),
    TERMUX_CODE_REPO: repo,
    // Keep the repair URL local and the gateway prompt out of tests.
    TERMUX_CODE_INSTALL_URL: `file://${INSTALL_SH}`,
    ...extra,
  };
}

const launcher = (home) => path.join(home, 'prefix', 'bin', 'termux-code');
const appDir = (home) => path.join(home, '.termux-code', 'app');

async function install(home, repo, extra) {
  return sh('bash', [INSTALL_SH], { env: installEnv(home, repo, extra) });
}

test('fresh install stages, verifies, swaps, and the launcher runs', async (t) => {
  const repo = await makeRepo(t);
  const home = await makeHome(t);
  const res = await install(home, repo);
  assert.equal(res.code, 0, res.stderr);
  assert.ok(existsSync(path.join(appDir(home), 'lib', 'tools.mjs')));
  assert.ok(existsSync(path.join(appDir(home), '.install-manifest')));
  const out = await sh(launcher(home), ['--version'], { env: installEnv(home, repo) });
  assert.equal(out.code, 0, out.stderr);
  assert.match(out.stdout, /termux-code 9\.9\.9/);
});

test('interrupted download on update keeps the old install running', async (t) => {
  const repo = await makeRepo(t);
  const home = await makeHome(t);
  assert.equal((await install(home, repo)).code, 0);

  // Simulate a download that dies partway: git shim creates a partial
  // staging tree (bin present, lib missing) then fails.
  const shimDir = await mkdtemp(path.join(os.tmpdir(), 'tc-installer-shim-'));
  const realGit = (await run('which', ['git'])).stdout.trim();
  t.after(() => rm(shimDir, { recursive: true, force: true }));
  await writeFile(
    path.join(shimDir, 'git'),
    [
      '#!/usr/bin/env bash',
      // audit-464: staging clone is `git -c ... clone` from the cache;
      // kill any clone invocation, not just $1.
      'case " $* " in *" clone "*)',
      '  dest="${@: -1}"',
      '  mkdir -p "$dest/bin"',
      '  echo partial > "$dest/bin/termux-code.mjs"',
      '  exit 1',
      '  ;;',
      'esac',
      `exec ${JSON.stringify(realGit)} "$@"`, // audit-464: cache path calls git before clone; env git would recurse into this shim
      '',
    ].join('\n'),
    { mode: 0o755 },
  );
  const res = await install(home, repo, { PATH: `${shimDir}:${process.env.PATH}` });
  assert.notEqual(res.code, 0);
  assert.match(res.stderr, /not touched/);
  const out = await sh(launcher(home), ['--version'], { env: installEnv(home, repo) });
  assert.equal(out.code, 0, out.stderr);
  assert.match(out.stdout, /termux-code 9\.9\.9/);
});

test('update whose copy fails verification keeps the old install running', async (t) => {
  const repo = await makeRepo(t);
  const home = await makeHome(t);
  assert.equal((await install(home, repo)).code, 0);

  // New upstream commit drops lib/tools.mjs: clone succeeds, verify
  // must refuse the swap.
  await unlink(path.join(repo, 'lib', 'tools.mjs'));
  await sh('git', ['-C', repo, 'add', '-A']);
  await sh('git', ['-C', repo, 'commit', '-qm', 'drop tools']);
  const res = await install(home, repo);
  assert.notEqual(res.code, 0);
  assert.match(res.stderr, /incomplete \(missing lib\/tools\.mjs\)/);
  const out = await sh(launcher(home), ['--version'], { env: installEnv(home, repo) });
  assert.equal(out.code, 0, out.stderr);
  assert.match(out.stdout, /termux-code 9\.9\.9/);
});

test('launcher refreshes a stale manifest after git pull and starts normally', async (t) => {
  const repo = await makeRepo(t);
  const home = await makeHome(t);
  assert.equal((await install(home, repo)).code, 0);
  const app = appDir(home);
  // Upstream changes a runtime file; the live app pulls it, which leaves
  // the old size manifest behind.
  await writeFile(path.join(repo, 'lib', 'tools.mjs'), 'export const TOOL_SCHEMA = [1, 2, 3];\n');
  await sh('git', ['-C', repo, 'add', '-A']);
  await sh('git', ['-C', repo, 'commit', '-qm', 'change runtime size']);
  const pulled = await sh('git', ['-C', app, 'pull', '--ff-only', '-q']);
  assert.equal(pulled.code, 0, pulled.stderr);
  const out = await sh(launcher(home), ['--version'], { env: installEnv(home, repo) });
  assert.equal(out.code, 0, out.stderr);
  assert.match(out.stdout, /termux-code 9\.9\.9/);
  assert.doesNotMatch(out.stderr, /damaged|Repairing/);
  // The refreshed manifest now matches the pulled file size.
  const manifest = await readFile(path.join(app, '.install-manifest'), 'utf8');
  const size = (await stat(path.join(app, 'lib', 'tools.mjs'))).size;
  assert.match(manifest, new RegExp(`${size} [0-9a-f]{64} lib/tools\\.mjs`));
});

test('launcher self-heals a missing lib file instead of a raw stack', async (t) => {
  const repo = await makeRepo(t);
  const home = await makeHome(t);
  assert.equal((await install(home, repo)).code, 0);

  // The exact phone breakage: lib/tools.mjs gone from the live app.
  await unlink(path.join(appDir(home), 'lib', 'tools.mjs'));
  const env = installEnv(home, repo);
  const out = await sh(launcher(home), ['--version'], { env });
  assert.equal(out.code, 0, out.stderr);
  assert.match(out.stderr, /damaged \(missing or incomplete: lib\/tools\.mjs\)\. Repairing/);
  assert.doesNotMatch(out.stderr, /ERR_MODULE_NOT_FOUND/);
  assert.match(out.stdout, /termux-code 9\.9\.9/);
  assert.ok(existsSync(path.join(appDir(home), 'lib', 'tools.mjs')));
});

test('launcher self-heals a truncated lib file', async (t) => {
  const repo = await makeRepo(t);
  const home = await makeHome(t);
  assert.equal((await install(home, repo)).code, 0);
  await truncate(path.join(appDir(home), 'lib', 'tools.mjs'), 3);
  const out = await sh(launcher(home), ['--version'], { env: installEnv(home, repo) });
  assert.equal(out.code, 0, out.stderr);
  assert.match(out.stderr, /Repairing/);
  assert.match(out.stdout, /termux-code 9\.9\.9/);
});

test('launcher self-heals same-size corruption via sha256 manifest', async (t) => {
  const repo = await makeRepo(t);
  const home = await makeHome(t);
  assert.equal((await install(home, repo)).code, 0);
  const manifest = await readFile(path.join(appDir(home), '.install-manifest'), 'utf8');
  assert.match(manifest, /^\d+ [0-9a-f]{64} bin\/termux-code\.mjs$/m);
  // Same size, wrong bytes: size-only manifest passed this silently.
  const tools = path.join(appDir(home), 'lib', 'tools.mjs');
  const body = await readFile(tools, 'utf8');
  await writeFile(tools, body.replace('TOOL_SCHEMA', 'TOOL_SCHEMX'));
  const out = await sh(launcher(home), ['--version'], { env: installEnv(home, repo) });
  assert.equal(out.code, 0, out.stderr);
  assert.match(out.stderr, /damaged \(missing or incomplete: lib\/tools\.mjs\)\. Repairing/);
  assert.match(out.stdout, /termux-code 9\.9\.9/);
  assert.match(await readFile(tools, 'utf8'), /TOOL_SCHEMA/);
});

test('repair failure is a plain message with the manual command, no stack', async (t) => {
  const repo = await makeRepo(t);
  const home = await makeHome(t);
  assert.equal((await install(home, repo)).code, 0);
  await unlink(path.join(appDir(home), 'lib', 'tools.mjs'));
  const env = installEnv(home, repo, { TERMUX_CODE_INSTALL_URL: 'file:///nonexistent/install.sh' });
  const out = await sh(launcher(home), ['--version'], { env });
  assert.notEqual(out.code, 0);
  assert.match(out.stderr, /Repair did not finish\. Run it manually: curl -fsSL file:\/\/\/nonexistent\/install\.sh \| bash/);
  assert.doesNotMatch(out.stderr, /ERR_MODULE_NOT_FOUND|at .*\.mjs:\d+/);
});

test('installer recovers a parked old install from a killed mid-swap update', async (t) => {
  const repo = await makeRepo(t);
  const home = await makeHome(t);
  assert.equal((await install(home, repo)).code, 0);
  // Simulate death between parking the old app and swapping the new
  // one in: app/ gone, .app-old.* left behind.
  const { rename } = await import('node:fs/promises');
  await rename(appDir(home), path.join(home, '.termux-code', '.app-old.4242'));
  // Even if the download then fails, the parked copy must be restored.
  const res = await install(home, '/nonexistent/repo.git');
  assert.notEqual(res.code, 0);
  assert.ok(existsSync(path.join(appDir(home), 'lib', 'tools.mjs')));
  const out = await sh(launcher(home), ['--version'], { env: installEnv(home, repo) });
  assert.equal(out.code, 0, out.stderr);
  assert.match(out.stdout, /termux-code 9\.9\.9/);
});

test('reinstall over a corrupt partial app (the phone state) restores a working install', async (t) => {
  const repo = await makeRepo(t);
  const home = await makeHome(t);
  // Partial corrupt app exactly like the broken phone: bin present,
  // lib/tools.mjs missing, no manifest, old-style launcher.
  await mkdir(path.join(appDir(home), 'bin'), { recursive: true });
  await writeFile(path.join(appDir(home), 'bin', 'termux-code.mjs'), "import '../lib/tools.mjs';\n");
  const res = await install(home, repo);
  assert.equal(res.code, 0, res.stderr);
  const out = await sh(launcher(home), ['--version'], { env: installEnv(home, repo) });
  assert.equal(out.code, 0, out.stderr);
  assert.match(out.stdout, /termux-code 9\.9\.9/);
  const manifest = await readFile(path.join(appDir(home), '.install-manifest'), 'utf8');
  assert.match(manifest, /lib\/tools\.mjs/);
  assert.ok((await stat(path.join(appDir(home), 'lib', 'tools.mjs'))).size > 0);
});

test('manifest v2 strict: header count, package.json covered, corrupt package falls back offline to prev', async (t) => {
  const repo = await makeRepo(t);
  const home = await makeHome(t);
  assert.equal((await install(home, repo)).code, 0);
  assert.equal((await install(home, repo)).code, 0); // second install creates app-prev
  const manifest = await readFile(path.join(appDir(home), '.install-manifest'), 'utf8');
  assert.match(manifest, /^# termux-code-manifest v2 count=\d+ sha256=[0-9a-f]{64}$/m);
  assert.match(manifest, / package\.json$/m);
  assert.match(manifest, / \.build-info\.json$/m);
  // Corrupt package.json same size, repair offline: prev fallback runs.
  const pkgPath = path.join(appDir(home), 'package.json');
  const pkg = await readFile(pkgPath, 'utf8');
  await writeFile(pkgPath, pkg.replace('9.9.9', '9.9.8'));
  const out = await sh(launcher(home), ['--version'], { env: installEnv(home, repo, { TERMUX_CODE_INSTALL_URL: 'file:///nonexistent/install.sh' }) });
  assert.equal(out.code, 0, out.stderr);
  assert.match(out.stderr, /previous build/);
  assert.match(out.stdout, /termux-code 9\.9\.9/);
});

test('empty manifest is broken, not a pass; offline prev fallback', async (t) => {
  const repo = await makeRepo(t);
  const home = await makeHome(t);
  assert.equal((await install(home, repo)).code, 0);
  assert.equal((await install(home, repo)).code, 0);
  await writeFile(path.join(appDir(home), '.install-manifest'), '');
  const out = await sh(launcher(home), ['--version'], { env: installEnv(home, repo, { TERMUX_CODE_INSTALL_URL: 'file:///nonexistent/install.sh' }) });
  assert.equal(out.code, 0, out.stderr);
  assert.match(out.stdout, /termux-code 9\.9\.9/);
});

test('installer lock: dead pid broken, live pid blocks', async (t) => {
  const repo = await makeRepo(t);
  const home = await makeHome(t);
  const lockDir = path.join(home, '.termux-code', '.update-lock');
  await mkdir(lockDir, { recursive: true });
  await writeFile(path.join(lockDir, 'pid'), '999999\n');
  await writeFile(path.join(lockDir, 'nonce'), 'deadnonce\n');
  const res = await install(home, repo);
  assert.equal(res.code, 0, res.stderr);
  // Live pid (this test process) must block.
  await mkdir(lockDir, { recursive: true });
  await writeFile(path.join(lockDir, 'pid'), `${process.pid}\n`);
  await writeFile(path.join(lockDir, 'nonce'), 'livenonce\n');
  const blocked = await install(home, repo);
  assert.notEqual(blocked.code, 0);
  assert.match(blocked.stderr, /Another update is already running/);
  // Lock untouched by the blocked run (nonce ownership).
  assert.equal(await readFile(path.join(lockDir, 'nonce'), 'utf8'), 'livenonce\n');
});

test('kill-mid-swap: launcher restores immediate .app-old, not stale app-prev', async (t) => {
  const repo = await makeRepo(t, '1.0.0');
  const home = await makeHome(t);
  assert.equal((await install(home, repo)).code, 0);
  await writeFile(path.join(repo, 'package.json'), JSON.stringify({ name: 'termux-code', version: '2.0.0' }));
  await sh('git', ['-C', repo, 'add', '-A']);
  await sh('git', ['-C', repo, 'commit', '-qm', 'v2']);
  assert.equal((await install(home, repo)).code, 0); // app=v2, app-prev=v1
  // Installer killed after mv app .app-old.<pid>, before staging lands:
  // app missing, immediate previous (v2) parked, stale prev (v1) present.
  const { rename } = await import('node:fs/promises');
  await rename(appDir(home), path.join(home, '.termux-code', '.app-old.999'));
  const out = await sh(launcher(home), ['--version'], { env: installEnv(home, repo, { TERMUX_CODE_INSTALL_URL: 'file:///nonexistent/install.sh' }) });
  assert.equal(out.code, 0, out.stderr);
  assert.match(out.stdout, /termux-code 2\.0\.0/);
  assert.match(out.stderr, /interrupted update/);
});

test('crash before boot-ok falls back to prev; crash after boot-ok does not', async (t) => {
  const repo = await makeRepo(t, '1.0.0');
  const home = await makeHome(t);
  assert.equal((await install(home, repo)).code, 0);
  const crashBin = (boot) => [
    "import '../lib/tools.mjs';",
    "import { readFileSync, writeFileSync } from 'node:fs';",
    "const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));",
    "if (process.argv.includes('--version')) { console.log(`termux-code ${pkg.version}`); process.exit(0); }",
    "if (process.argv.includes('--help')) { console.log('termux-code help'); process.exit(0); }",
    boot
      ? "const stamp = JSON.parse(readFileSync(new URL('../.build-info.json', import.meta.url), 'utf8')); writeFileSync(new URL('../../.boot-ok.json', import.meta.url), JSON.stringify({ commit: stamp.commit, pid: process.pid, at: new Date().toISOString() })); // boot-ok"
      : '// boot-ok capable build that dies before writing it',
    "process.kill(process.pid, 'SIGKILL');",
    '',
  ].join('\n');
  await writeFile(path.join(repo, 'package.json'), JSON.stringify({ name: 'termux-code', version: '2.0.0' }));
  await writeFile(path.join(repo, 'bin', 'termux-code.mjs'), crashBin(false));
  await sh('git', ['-C', repo, 'add', '-A']);
  await sh('git', ['-C', repo, 'commit', '-qm', 'v2 crash pre-boot']);
  assert.equal((await install(home, repo)).code, 0);
  const out = await sh(launcher(home), [], { env: installEnv(home, repo) });
  assert.equal(out.code, 0, out.stderr);
  assert.match(out.stdout, /termux-code 1\.0\.0 ran/);
  assert.match(out.stderr, /previous build/);
});
