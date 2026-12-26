import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runTool } from '../lib/tools.mjs';
import { runFrontierTool } from '../lib/frontier.mjs';
import { commandLocalScan, buildPendingTool } from '../lib/pending-effect.mjs';
import { isTrivialCheckScript, detectVerifyCommand } from '../lib/verify.mjs';
import { stageBigPrompt } from '../lib/prompt-input.mjs';
import { phaseCheckpointPath, writePhaseCheckpoint } from '../lib/phase-checkpoint.mjs';
import { isRelevantProgressWrite } from '../lib/loop-breaker.mjs';

// Audit 484: guardPath for apply_patch + frontier mutators/restore,
// pending-effect execution env assignments, trivial inline checks,
// phase checkpoint baseDir escape, outside absolute progress writes.

const yes = async () => true;
const excluded = (p) => (String(p).startsWith('secret/')
  ? `${p} is excluded by .termux-code/config (excluded_paths).`
  : null);

test('484 tool guard: apply_patch enforces guardPath on old and new paths', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-audit484-patch-'));
  try {
    await mkdir(path.join(root, 'secret'), { recursive: true });
    await writeFile(path.join(root, 'secret', 'app.txt'), 'safe\n');
    await writeFile(path.join(root, 'public.txt'), 'public\n');
    const ctx = { root, approve: yes, guardPath: excluded };

    const modify = await runTool('apply_patch', {
      patch: '--- a/secret/app.txt\n+++ b/secret/app.txt\n@@ -1 +1 @@\n-safe\n+pwned\n',
    }, ctx);
    assert.match(modify, /excluded|Nothing was written/i);
    assert.equal(await readFile(path.join(root, 'secret', 'app.txt'), 'utf8'), 'safe\n');

    const create = await runTool('apply_patch', {
      patch: '--- /dev/null\n+++ b/secret/new.txt\n@@ -0,0 +1 @@\n+pwned\n',
    }, ctx);
    assert.match(create, /excluded|Nothing was written/i);
    await assert.rejects(stat(path.join(root, 'secret', 'new.txt')));

    const rename = await runTool('apply_patch', {
      patch: '--- a/secret/app.txt\n+++ b/public-moved.txt\n@@ -1 +1 @@\n-safe\n+public\n',
    }, ctx);
    assert.match(rename, /excluded|Nothing was written/i, 'old excluded path blocks a rename');
    assert.equal(await readFile(path.join(root, 'secret', 'app.txt'), 'utf8'), 'safe\n');
    await assert.rejects(stat(path.join(root, 'public-moved.txt')));
    assert.equal(await readFile(path.join(root, 'public.txt'), 'utf8'), 'public\n');

    const allowed = await runTool('apply_patch', {
      patch: '--- a/public.txt\n+++ b/public.txt\n@@ -1 +1 @@\n-public\n+changed\n',
    }, ctx);
    assert.match(allowed, /Patched public\.txt/);
    assert.equal(await readFile(path.join(root, 'public.txt'), 'utf8'), 'changed\n');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('484 frontier guard: mutators and checkpoint restore honor guardPath', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-audit484-frontier-'));
  try {
    await mkdir(path.join(root, 'secret'), { recursive: true });
    await writeFile(path.join(root, 'secret', 'app.txt'), 'workspace\n');
    await writeFile(path.join(root, 'public.txt'), 'public\n');
    const ctx = { root, approve: yes, guardPath: excluded };

    const mkdirOut = await runFrontierTool('make_dir', { path: 'secret/newdir' }, ctx);
    assert.match(mkdirOut, /excluded/i);
    await assert.rejects(stat(path.join(root, 'secret', 'newdir')));

    const delOut = await runFrontierTool('delete_file', { path: 'secret/app.txt' }, ctx);
    assert.match(delOut, /excluded/i);
    assert.equal(await readFile(path.join(root, 'secret', 'app.txt'), 'utf8'), 'workspace\n');

    const moveOut = await runFrontierTool('move_file', { from: 'public.txt', to: 'secret/moved.txt' }, ctx);
    assert.match(moveOut, /excluded/i);
    assert.equal(await readFile(path.join(root, 'public.txt'), 'utf8'), 'public\n');
    await assert.rejects(stat(path.join(root, 'secret', 'moved.txt')));
    const moveSrcOut = await runFrontierTool('move_file', { from: 'secret/app.txt', to: 'public-out.txt' }, ctx);
    assert.match(moveSrcOut, /excluded/i);
    await assert.rejects(stat(path.join(root, 'public-out.txt')));

    const dlOut = await runFrontierTool('download_file', {
      url: 'https://example.invalid/file.txt', path: 'secret/download.txt',
    }, ctx);
    assert.match(dlOut, /excluded/i);
    await assert.rejects(stat(path.join(root, 'secret', 'download.txt')));

    const cpDir = path.join(root, '.termux-code', 'checkpoints', 'cp1');
    await mkdir(path.join(cpDir, 'files', 'secret'), { recursive: true });
    await writeFile(path.join(cpDir, 'files', 'secret', 'app.txt'), 'snapshot\n');
    await writeFile(path.join(cpDir, 'manifest.json'), JSON.stringify({
      id: 'cp1', at: '2026-12-26T00:00:00.000Z',
      files: [{ path: 'secret/app.txt', size: 9 }], total: 9, truncated: false,
    }));
    const restoreOut = await runFrontierTool('checkpoint', { action: 'restore', id: 'cp1' }, ctx);
    assert.match(restoreOut, /excluded|cancelled/i);
    assert.equal(await readFile(path.join(root, 'secret', 'app.txt'), 'utf8'), 'workspace\n');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('484 pending: execution env assignments are not stripped and allowed', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-audit484-env-'));
  try {
    await writeFile(path.join(root, 'check.mjs'), 'export const x = 1;\n');
    await writeFile(path.join(root, 'check.sh'), 'echo ok\n');
    for (const cmd of [
      'BASH_ENV=/tmp/evil.sh bash check.sh',
      'NODE_OPTIONS=--require=/tmp/evil.cjs node check.mjs',
      'NODE_PATH=/tmp/evil node check.mjs',
      'PATH=/tmp/evil:$PATH cp check.mjs copy.mjs',
      'LD_PRELOAD=/tmp/evil.so cp check.mjs copy.mjs',
      'LD_LIBRARY_PATH=/tmp/evil cp check.mjs copy.mjs',
      'PYTHONPATH=/tmp/evil python3 check.py',
      'ENV=/tmp/evil.sh sh check.sh',
      'GIT_DIR=/tmp/evil git status',
      'FOO=1 BASH_ENV=/tmp/evil.sh bash check.sh',
    ]) {
      const scan = await commandLocalScan(cmd, root);
      assert.equal(scan.ok, false, `${cmd} must not be provably local: ${scan.reason}`);
    }
    const pending = await buildPendingTool({
      name: 'bash', args: { command: 'BASH_ENV=/tmp/evil.sh bash check.sh' },
    }, { root });
    assert.equal(pending.localEffectProvable, false);
    for (const cmd of [
      'FOO=bar cp check.mjs copy.mjs',
      'FOO=bar echo hi > out.txt',
      'NODE_ENV=test node check.mjs',
    ]) {
      const scan = await commandLocalScan(cmd, root);
      assert.equal(scan.ok, true, `${cmd} benign assignment stays provable: ${scan.reason}`);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('484 verify: inline fs/print scripts are trivial, real test APIs stay non-trivial', async () => {
  for (const script of [
    'node -e "require(\'fs\'); console.log(\'1 test passed\')"',
    'node -e "import(\'node:fs\').then(()=>console.log(\'1 test passed\'))"',
    'node -p "console.log(\'1 test passed\')"',
    'node -e"require(\'fs\');console.log(\'1 test passed\')"',
    'NODE_ENV=test node -e "require(\'assert\'); console.log(\'Tests: 4 passed, 4 total\')"',
    'python3 -c "print(\'1 test passed\')"',
  ]) assert.equal(isTrivialCheckScript(script), true, script);
  for (const script of [
    'node --test',
    'node tests/run.mjs',
    'python -m pytest -q',
    'node -e "require(\'assert\'); console.log(\'Tests: 4 passed, 4 total\')"',
    'node -e "import test from \'node:test\'; test(\'x\', () => {})"',
  ]) assert.equal(isTrivialCheckScript(script), false, script);

  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-audit484-verify-'));
  try {
    await writeFile(path.join(root, 'package.json'), JSON.stringify({
      scripts: { test: 'node -e "require(\'fs\'); console.log(\'1 test passed\')"' },
    }));
    assert.equal(await detectVerifyCommand(root), null, 'fake inline summary script is not a check');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('484 checkpoints: baseDir cannot escape .termux-code', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-audit484-base-'));
  try {
    const prompt = `Build this inside ./../ for the owner.\n${'word '.repeat(3000)}`;
    const ctx = await stageBigPrompt(prompt, root);
    assert.ok(ctx, 'big prompt staged');
    assert.notEqual(ctx.baseDir, '..');
    assert.ok(!ctx.baseDir.includes('/'), `staged baseDir stays a folder name: ${ctx.baseDir}`);

    const codeRoot = path.join(root, '.termux-code');
    for (const bad of ['..', '.', '../escape', '..\\escape', '/tmp/escape']) {
      const p = phaseCheckpointPath(root, bad);
      const rel = path.relative(codeRoot, p);
      assert.ok(rel && !rel.startsWith('..') && !path.isAbsolute(rel),
        `${bad} checkpoint stays under .termux-code: ${p}`);
      assert.notEqual(p, path.join(root, 'checkpoint.json'));
    }
    const saved = await writePhaseCheckpoint(root, {
      promptSha: 'a'.repeat(64), baseDir: '..', phase: 'P1',
    });
    assert.ok(saved.path.startsWith('.termux-code/'), saved.path);
    await assert.rejects(stat(path.join(root, 'checkpoint.json')));
    const saved2 = await writePhaseCheckpoint(root, {
      promptSha: 'a'.repeat(64), baseDir: '../escape', phase: 'P2',
    });
    assert.ok(saved2.path.startsWith('.termux-code/'), saved2.path);
    await assert.rejects(stat(path.join(root, 'escape', 'checkpoint.json')));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('484 loop breaker: outside absolute suffix write is not task progress', () => {
  assert.equal(isRelevantProgressWrite('/tmp/evil/src/store.mjs', ['src/store.mjs']), false);
  assert.equal(isRelevantProgressWrite('/tmp/evil/tests/app.test.mjs', ['src/app.mjs']), false);
  assert.equal(isRelevantProgressWrite('evil/src/store.mjs', ['src/store.mjs']), false);
  assert.equal(isRelevantProgressWrite('src/store.mjs', ['src/store.mjs']), true);
  assert.equal(isRelevantProgressWrite(path.join(process.cwd(), 'src/store.mjs'), ['src/store.mjs']), true);
});
