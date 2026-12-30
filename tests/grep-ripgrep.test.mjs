/**
 * Tests for the grep tool's ripgrep fast path (lib/tools.mjs:
 * searchWithRipgrep) and its silent fallback to the Node walk.
 *
 * Two kinds of tests live here:
 * - hermetic ones, driven by a stub `rg` on PATH through the ctx.rgSpawn
 *   seam (they run everywhere, even where ripgrep is not installed);
 * - live ones, driven by the real rg binary, skipped when rg is absent.
 * Run: node --test tests/grep-ripgrep.test.mjs
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { runTool, searchWithRipgrep } from '../lib/tools.mjs';

let hasRg = false;
try {
  execFileSync('rg', ['--version'], { stdio: 'ignore' });
  hasRg = true;
} catch { /* live rg tests skip */ }

let root;
const approve = async () => true;
const ctx = () => ({ root, approve });
/** A spawn that fails the way a missing rg binary does: forces the Node grep walk. */
const noRg = () => {
  const err = new Error('spawn rg ENOENT');
  err.code = 'ENOENT';
  throw err;
};

before(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-grep-rg-'));
  await fs.mkdir(path.join(root, 'sub'), { recursive: true });
  await fs.mkdir(path.join(root, 'node_modules'), { recursive: true });
  await fs.mkdir(path.join(root, '.git'), { recursive: true });
  await fs.writeFile(path.join(root, 'real.txt'), 'a needle in a haystack\nsecond line\n');
  await fs.writeFile(path.join(root, 'sub', 'deep.txt'), 'the needle is deep\n');
  await fs.writeFile(path.join(root, 'node_modules', 'nm.txt'), 'needle in node_modules\n');
  await fs.writeFile(path.join(root, '.hidden.txt'), 'needle hidden\n');
  await fs.writeFile(path.join(root, '.git', 'config'), 'needle in git dir\n');
  await fs.writeFile(path.join(root, 'example.js'), 'items[0].name\nitems0xname\n');
  await fs.writeFile(path.join(root, 'ignored.txt'), 'ignored needle\n');
  await fs.writeFile(path.join(root, '.gitignore'), 'ignored.txt\n');
  await fs.writeFile(path.join(root, 'blob.bin'), Buffer.concat([Buffer.from('needle'), Buffer.from([0, 1, 2])]));
  await fs.writeFile(path.join(root, 'huge.txt'), 'needle ' + 'x'.repeat(1_100_000));
  await fs.writeFile(path.join(root, 'text'), 'needle\n'.repeat(205));
});

after(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

/** A stub rg: logs one argv entry per line, then runs the given shell body. */
async function stubRg(body) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-fake-rg-'));
  const log = path.join(dir, 'argv.log');
  await fs.writeFile(log, ''); // exists even when the stub never runs
  await fs.writeFile(path.join(dir, 'rg'), `#!/usr/bin/env sh\n: > "${log}"\nfor a in "$@"; do printf '%s\\n' "$a" >> "${log}"; done\n${body}\n`);
  await fs.chmod(path.join(dir, 'rg'), 0o755);
  const rgSpawn = (cmd, args, opts) => spawn(cmd, args, {
    ...opts,
    env: { ...process.env, PATH: dir + path.delimiter + process.env.PATH },
  });
  return { dir, log, rgSpawn };
}

async function readArgv(log) {
  return (await fs.readFile(log, 'utf8')).split('\n').filter(Boolean);
}

/** Sorted hit lines, so the rg path and the Node walk compare exactly. */
function sortedLines(out) {
  return out.split('\n').filter((l) => l && !l.startsWith('Partial search')).sort();
}

describe('ripgrep fast path (stub rg)', () => {
  it('runs rg with a safe argv array, never a shell', async () => {
    const stub = await stubRg('printf \'real.txt:1: a needle in a haystack\\n\'');
    try {
      const out = await runTool('grep', { pattern: 'foo; rm -rf /', literal: true }, { root, approve, rgSpawn: stub.rgSpawn });
      assert.match(out, /real\.txt:1: a needle in a haystack/);
      const argv = await readArgv(stub.log);
      // The stub logs "$@" — the argv array after the `rg` command itself.
      assert.equal(argv[0], '--no-config');
      // The pattern rides as one argv entry after -e, behind a -- separator
      // from the target: a leading dash or shell metacharacter cannot escape.
      const e = argv.indexOf('-e');
      assert.ok(e !== -1, argv.join(' '));
      assert.equal(argv[e + 1], 'foo; rm -rf /');
      assert.ok(argv.includes('--fixed-strings'), argv.join(' '));
      assert.equal(argv[argv.length - 2], '--');
      assert.equal(argv[argv.length - 1], '.');
      assert.ok(argv.includes('--no-follow'), argv.join(' '));
      assert.ok(argv.includes('--no-ignore'), argv.join(' '));
      assert.ok(argv.includes('--no-config'), argv.join(' '));
    } finally { await fs.rm(stub.dir, { recursive: true, force: true }); }
  });

  it('passes a leading-dash pattern as data, not an option', async () => {
    const stub = await stubRg('printf \'real.txt:1: dash\\n\'');
    try {
      const out = await runTool('grep', { pattern: '-e', literal: true }, { root, approve, rgSpawn: stub.rgSpawn });
      assert.match(out, /real\.txt:1: dash/);
      const argv = await readArgv(stub.log);
      assert.deepEqual(argv.slice(argv.indexOf('-e')), ['-e', '-e', '--', '.']);
    } finally { await fs.rm(stub.dir, { recursive: true, force: true }); }
  });

  it('invalid regex retries literal locally, never via rg', async () => {
    const stub = await stubRg('exit 0');
    try {
      const out = await runTool('grep', { pattern: '[' }, { root, approve, rgSpawn: stub.rgSpawn });
      assert.match(out, /literal-text matches|Invalid regular expression/);
      assert.equal((await readArgv(stub.log)).length, 0);
    } finally { await fs.rm(stub.dir, { recursive: true, force: true }); }
  });

  it('returns No matches on rg exit 1 instead of falling back', async () => {
    const stub = await stubRg('exit 1');
    try {
      assert.equal(await runTool('grep', { pattern: 'zzz-absent-zzz' }, { root, approve, rgSpawn: stub.rgSpawn }), 'No matches.');
    } finally { await fs.rm(stub.dir, { recursive: true, force: true }); }
  });

  it('caps output at 200 matches on the rg path', async () => {
    const stub = await stubRg('i=1; while [ $i -le 205 ]; do printf \'text:%s: needle\\n\' "$i"; i=$((i+1)); done');
    try {
      const out = await runTool('grep', { pattern: 'needle', path: 'text' }, { root, approve, rgSpawn: stub.rgSpawn });
      assert.match(out, /Partial search: 200-match limit reached/);
      assert.match(out, /text:200: needle/);
      assert.doesNotMatch(out, /text:201:/);
    } finally { await fs.rm(stub.dir, { recursive: true, force: true }); }
  });

  it('kills a hung rg at the deadline and keeps partial hits', async () => {
    const stub = await stubRg('printf \'real.txt:1: a needle in a haystack\\n\'; sleep 30');
    try {
      const started = Date.now();
      const result = await searchWithRipgrep({
        root, dir: root, pattern: 'needle', literal: false,
        deadline: Date.now() + 300, spawnImpl: stub.rgSpawn,
      });
      const elapsed = Date.now() - started;
      assert.ok(elapsed < 10_000, `hung rg took ${elapsed}ms`);
      assert.ok(result, 'a timed-out rg must still return partial hits, not null');
      assert.match(result.hits.join('\n'), /real\.txt:1: a needle in a haystack/);
      assert.match(result.limits.join('; '), /time limit reached/);
    } finally { await fs.rm(stub.dir, { recursive: true, force: true }); }
  });
});

describe('fallback to the Node walk', () => {
  it('falls back silently when rg is absent', async () => {
    const out = await runTool('grep', { pattern: 'needle' }, { root, approve, rgSpawn: noRg });
    assert.match(out, /real\.txt:1: a needle in a haystack/);
    assert.match(out, /sub[/\\]deep\.txt:1: the needle is deep/);
    assert.doesNotMatch(out, /node_modules/);
  });

  it('falls back silently when rg exits non-zero', async () => {
    const stub = await stubRg('echo "rg: something broke" >&2; exit 2');
    try {
      const out = await runTool('grep', { pattern: 'needle' }, { root, approve, rgSpawn: stub.rgSpawn });
      assert.match(out, /real\.txt:1: a needle in a haystack/);
      assert.match(out, /sub[/\\]deep\.txt:1: the needle is deep/);
      assert.doesNotMatch(out, /something broke/);
    } finally { await fs.rm(stub.dir, { recursive: true, force: true }); }
  });

  it('single-file size and binary answers survive on the fallback too', async () => {
    assert.match(await runTool('grep', { pattern: 'needle', path: 'huge.txt' }, { root, approve, rgSpawn: noRg }), /not searched.*size limit/);
    assert.match(await runTool('grep', { pattern: 'needle', path: 'blob.bin' }, { root, approve, rgSpawn: noRg }), /not searched.*binary/);
  });
});

describe('ripgrep fast path (real rg)', { skip: !hasRg }, () => {
  it('returns the same matches as the Node walk, regex and literal', async () => {
    // Every case here has at most 200 matches total: past the cap the two
    // paths return different 200-subsets (traversal order differs), which
    // the tool never promised to keep identical.
    for (const args of [
      { pattern: 'haystack|deep' },
      { pattern: 'items\\[\\d+\\]\\.name' },
      { pattern: 'ITEMS[0].NAME', literal: true },
      { pattern: 'needle', path: 'sub' },
      { pattern: 'needle', path: 'real.txt' },
    ]) {
      const viaRg = await runTool('grep', args, ctx());
      const viaNode = await runTool('grep', args, { root, approve, rgSpawn: noRg });
      assert.deepEqual(sortedLines(viaRg), sortedLines(viaNode), JSON.stringify(args));
    }
  });

  it('honours the same exclusions as the Node walk', async () => {
    const out = await runTool('grep', { pattern: 'needle' }, ctx());
    assert.match(out, /real\.txt:1: a needle in a haystack/);
    assert.match(out, /sub[/\\]deep\.txt:1: the needle is deep/);
    assert.doesNotMatch(out, /node_modules/);
    assert.doesNotMatch(out, /\.hidden\.txt/);
    assert.doesNotMatch(out, /\.git/);
    assert.doesNotMatch(out, /blob\.bin/);
    assert.doesNotMatch(out, /huge\.txt/);
    // The Node walk never reads .gitignore, so neither does the rg path:
    // a .gitignore-listed file is still searched.
    assert.match(out, /ignored\.txt:1: ignored needle/);
  });

  it('keeps the single-file size and binary answers', async () => {
    assert.match(await runTool('grep', { pattern: 'needle', path: 'huge.txt' }, ctx()), /not searched.*size limit/);
    assert.match(await runTool('grep', { pattern: 'needle', path: 'blob.bin' }, ctx()), /not searched.*binary/);
  });

  it('caps output at 200 matches', async () => {
    const out = await runTool('grep', { pattern: 'needle', path: 'text' }, ctx());
    assert.match(out, /Partial search: 200-match limit reached/);
    assert.match(out, /text:200: needle/);
    assert.doesNotMatch(out, /text:201:/);
  });

  it('does not follow symlinks out of the tree or into cycles', async () => {
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-grep-rg-out-'));
    try {
      await fs.writeFile(path.join(outside, 'secret.txt'), 'needle outside the workspace\n');
      await fs.symlink(path.join(outside, 'secret.txt'), path.join(root, 'linked.txt'));
      await fs.symlink(root, path.join(root, 'sub', 'cycle'));
      const started = Date.now();
      const out = await runTool('grep', { pattern: 'needle' }, ctx());
      assert.ok(Date.now() - started < 10_000, 'grep hung on a symlink');
      assert.ok(!out.includes('outside the workspace'), out);
      assert.ok(!out.includes('linked.txt'), out);
    } finally {
      await fs.rm(outside, { recursive: true, force: true });
      await fs.rm(path.join(root, 'linked.txt'), { force: true });
      await fs.rm(path.join(root, 'sub', 'cycle'), { force: true });
    }
  });

  it('returns promptly over a tree containing a FIFO', async () => {
    execFileSync('mkfifo', [path.join(root, 'apipe')]);
    try {
      const started = Date.now();
      const out = await runTool('grep', { pattern: 'needle' }, ctx());
      const elapsed = Date.now() - started;
      assert.ok(elapsed < 10_000, `grep took ${elapsed}ms over a FIFO tree — the hang is back`);
      assert.match(out, /real\.txt:1: a needle in a haystack/);
    } finally { await fs.rm(path.join(root, 'apipe'), { force: true }); }
  });

  it('searches the whole tree past 4,000 files instead of reporting a cap', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-grep-rg-cap-'));
    try {
      for (let offset = 0; offset < 4001; offset += 64) {
        await Promise.all(Array.from({ length: Math.min(64, 4001 - offset) }, (_, i) =>
          fs.writeFile(path.join(dir, 'file-' + (offset + i)), 'ordinary content')));
      }
      // The Node walk would stop at 4,000 files and say so; rg scans the
      // whole tree in milliseconds, so no partial notice is due.
      assert.equal(await runTool('grep', { pattern: 'missing-marker' }, { root: dir, approve }), 'No matches.');
    } finally { await fs.rm(dir, { recursive: true, force: true }); }
  });
});
