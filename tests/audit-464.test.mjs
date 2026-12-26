import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Audit 464 (rank5 update clone cost): every /update fresh-cloned the
// whole tree depth-1 into staging, fetched the pinned sha again, and
// recloned from zero on retry. Now a cached bare repo takes a
// depth-1 delta fetch, staging is a local checkout of the cache,
// corrupt/missing cache falls back to a fresh clone that reseeds,
// retry resumes against the same cache, and the cache is pruned /
// size-capped. Pinned shape, manifest sha256, smoke, atomic swap,
// app-prev rollback and the .update-failed marker stay.

const run = promisify(execFile);
const INSTALL_SH = fileURLToPath(new URL('../public/install.sh', import.meta.url));
const REAL_GIT = (await run('which', ['git'])).stdout.trim();

async function sh(cmd, args, opts = {}) {
  try {
    const { stdout, stderr } = await run(cmd, args, { timeout: 60_000, ...opts });
    return { code: 0, stdout, stderr };
  } catch (err) {
    return { code: err.code ?? 1, stdout: err.stdout ?? '', stderr: err.stderr ?? '' };
  }
}

async function makeRepo(t, version = '1.0.0') {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tc-a464-repo-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.join(dir, 'bin'), { recursive: true });
  await mkdir(path.join(dir, 'lib'), { recursive: true });
  await writeFile(path.join(dir, 'lib', 'tools.mjs'), 'export const TOOL_SCHEMA = [];\n');
  await writeFile(path.join(dir, 'lib', 'big.bin'), randomBytes(2_500_000));
  await bump(dir, version);
  const git = (args) => sh('git', ['-C', dir, ...args]);
  await git(['init', '-q', '-b', 'main']);
  await git(['config', 'user.email', 'test@example.com']);
  await git(['config', 'user.name', 'test']);
  await git(['add', '-A']);
  await git(['commit', '-qm', `v${version}`]);
  return dir;
}

async function bump(dir, version, { smokeFail = false } = {}) {
  await writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'termux-code', version }));
  await writeFile(
    path.join(dir, 'bin', 'termux-code.mjs'),
    [
      "import { TOOL_SCHEMA } from '../lib/tools.mjs';",
      "import { readFileSync } from 'node:fs';",
      "const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));",
      smokeFail
        ? "if (process.argv.includes('--version')) { console.log('broken build'); process.exit(1); }"
        : "if (process.argv.includes('--version')) { console.log(`termux-code ${pkg.version}`); process.exit(0); }",
      "if (process.argv.includes('--help')) { console.log('termux-code help', TOOL_SCHEMA.length); process.exit(0); }",
      "console.log(`termux-code ${pkg.version} ran`);",
      '',
    ].join('\n'),
  );
}

async function commitBump(dir, version, opts) {
  await bump(dir, version, opts);
  await sh('git', ['-C', dir, 'add', '-A']);
  await sh('git', ['-C', dir, 'commit', '-qm', `v${version}`]);
}

async function makeHome(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tc-a464-home-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

// Git shim: logs every invocation, optionally fails the first cache
// fetch, then execs real git. Proves which route an update took.
async function makeShim(t, { failFirstCacheFetch = false } = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tc-a464-shim-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const log = path.join(dir, 'git.log');
  await writeFile(
    path.join(dir, 'git'),
    [
      '#!/usr/bin/env bash',
      `printf '%s\\n' "$*" >> ${JSON.stringify(log)}`,
      ...(failFirstCacheFetch
        ? [
            `case "$*" in *".repo-cache.git"*" fetch "*)`,
            `  if [ ! -e ${JSON.stringify(path.join(dir, 'failed-once'))} ]; then`,
            `    touch ${JSON.stringify(path.join(dir, 'failed-once'))}; exit 1; fi ;;`,
            'esac',
          ]
        : []),
      `exec ${JSON.stringify(REAL_GIT)} "$@"`,
      '',
    ].join('\n'),
    { mode: 0o755 },
  );
  return { dir, log, read: async () => (existsSync(log) ? readFile(log, 'utf8') : '') };
}

function installEnv(home, repo, extra = {}) {
  return {
    ...process.env,
    HOME: home,
    PREFIX: path.join(home, 'prefix'),
    TERMUX_CODE_REPO: repo,
    TERMUX_CODE_INSTALL_URL: `file://${INSTALL_SH}`,
    VENICE_GUEST_ENDPOINT: 'http://127.0.0.1:9',
    ...extra,
  };
}

const install = (home, repo, extra) => sh('bash', [INSTALL_SH], { env: installEnv(home, repo, extra) });
const launcher = (home) => path.join(home, 'prefix', 'bin', 'termux-code');
const base = (home) => path.join(home, '.termux-code');
const cacheDir = (home) => path.join(base(home), '.repo-cache.git');

async function dirBytes(dir) {
  let total = 0;
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    total += e.isDirectory() ? await dirBytes(p) : (await stat(p)).size;
  }
  return total;
}

test('audit-464: second update is a cache delta fetch, not a fresh clone', async (t) => {
  const repo = await makeRepo(t, '1.0.0');
  const home = await makeHome(t);
  assert.equal((await install(home, repo)).code, 0);
  assert.ok(existsSync(path.join(cacheDir(home), 'HEAD')), 'first install seeds the bare cache');
  const cacheBefore = await dirBytes(cacheDir(home));
  assert.ok(cacheBefore > 2_000_000, `cache holds the big blob (${cacheBefore})`);

  await commitBump(repo, '2.0.0');
  const shim = await makeShim(t);
  const res = await install(home, repo, { PATH: `${shim.dir}:${process.env.PATH}` });
  assert.equal(res.code, 0, res.stderr);
  const log = await shim.read();
  assert.match(log, /\.repo-cache\.git fetch --depth 1/, 'delta fetch into the cache');
  assert.doesNotMatch(log, new RegExp(`clone --depth 1 --quiet ${repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`), 'no fresh clone from the remote');
  const cacheAfter = await dirBytes(cacheDir(home));
  assert.ok(cacheAfter - cacheBefore < 400_000, `unchanged 2.5MB blob not retransferred (cache ${cacheBefore} -> ${cacheAfter})`);

  const out = await sh(launcher(home), ['--version'], { env: installEnv(home, repo) });
  assert.match(out.stdout, /termux-code 2\.0\.0/);
  // Swapped-in app is self-contained: no alternates into the cache,
  // origin points back at the real repo for pull/repair.
  assert.ok(!existsSync(path.join(base(home), 'app', '.git', 'objects', 'info', 'alternates')));
  const origin = await sh('git', ['-C', path.join(base(home), 'app'), 'remote', 'get-url', 'origin']);
  assert.equal(origin.stdout.trim(), repo);
  assert.ok(!existsSync(path.join(base(home), '.update-failed')));
});

test('audit-464: corrupt cache falls back to fresh clone and reseeds', async (t) => {
  const repo = await makeRepo(t, '1.0.0');
  const home = await makeHome(t);
  assert.equal((await install(home, repo)).code, 0);

  // Corrupt the cache: drop its packs so connectivity check fails.
  const packDir = path.join(cacheDir(home), 'objects', 'pack');
  for (const f of await readdir(packDir)) await rm(path.join(packDir, f), { force: true });

  await commitBump(repo, '2.0.0');
  const shim = await makeShim(t);
  const res = await install(home, repo, { PATH: `${shim.dir}:${process.env.PATH}` });
  assert.equal(res.code, 0, res.stderr);
  assert.match(await shim.read(), /clone --depth 1 --quiet/, 'fresh-clone fallback ran');
  const out = await sh(launcher(home), ['--version'], { env: installEnv(home, repo) });
  assert.match(out.stdout, /termux-code 2\.0\.0/);

  // Reseeded cache serves the next update as a delta again.
  await commitBump(repo, '3.0.0');
  const shim2 = await makeShim(t);
  assert.equal((await install(home, repo, { PATH: `${shim2.dir}:${process.env.PATH}` })).code, 0);
  assert.match(await shim2.read(), /\.repo-cache\.git fetch --depth 1/);
  const out3 = await sh(launcher(home), ['--version'], { env: installEnv(home, repo) });
  assert.match(out3.stdout, /termux-code 3\.0\.0/);
});

test('audit-464: smoke-fail update rolls back, writes failed marker, next good clears it', async (t) => {
  const repo = await makeRepo(t, '1.0.0');
  const home = await makeHome(t);
  assert.equal((await install(home, repo)).code, 0);
  await commitBump(repo, '2.0.0');
  assert.equal((await install(home, repo)).code, 0); // app=2.0.0 app-prev=1.0.0

  await commitBump(repo, '3.0.0', { smokeFail: true });
  const res = await install(home, repo);
  assert.notEqual(res.code, 0);
  assert.match(res.stderr, /startup check/);
  const marker = await readFile(path.join(base(home), '.update-failed'), 'utf8');
  assert.match(marker, /startup check/);
  const out = await sh(launcher(home), ['--version'], { env: installEnv(home, repo) });
  assert.equal(out.code, 0, out.stderr);
  assert.match(out.stdout, /termux-code 2\.0\.0/, 'old install untouched');
  assert.ok(existsSync(path.join(base(home), 'app-prev', 'bin', 'termux-code.mjs')), 'rollback copy kept');

  await commitBump(repo, '4.0.0');
  assert.equal((await install(home, repo)).code, 0);
  assert.ok(!existsSync(path.join(base(home), '.update-failed')), 'marker cleared on success');
  const out4 = await sh(launcher(home), ['--version'], { env: installEnv(home, repo) });
  assert.match(out4.stdout, /termux-code 4\.0\.0/);
});

test('audit-464: retry resumes against the same cache, never reclones from zero', async (t) => {
  const repo = await makeRepo(t, '1.0.0');
  const home = await makeHome(t);
  assert.equal((await install(home, repo)).code, 0);
  await writeFile(path.join(cacheDir(home), 'SENTINEL'), 'keep\n');

  await commitBump(repo, '2.0.0');
  const shim = await makeShim(t, { failFirstCacheFetch: true });
  const res = await install(home, repo, { PATH: `${shim.dir}:${process.env.PATH}` });
  assert.equal(res.code, 0, res.stderr);
  assert.match(res.stdout + res.stderr, /resuming from the update cache/);
  const log = await shim.read();
  const cacheFetches = log.split('\n').filter((l) => l.includes('.repo-cache.git') && l.includes(' fetch '));
  assert.ok(cacheFetches.length >= 2, `fetch retried (${cacheFetches.length})`);
  assert.doesNotMatch(log, new RegExp(`clone --depth 1 --quiet ${repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`), 'no from-zero reclone');
  assert.equal(await readFile(path.join(cacheDir(home), 'SENTINEL'), 'utf8'), 'keep\n', 'cache not wiped');
  const out = await sh(launcher(home), ['--version'], { env: installEnv(home, repo) });
  assert.match(out.stdout, /termux-code 2\.0\.0/);
});
