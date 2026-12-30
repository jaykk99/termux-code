/**
 * Audit 455 (audit-451 next tier):
 * 1. subagent-v2 timing flake: the parallel test asserted a wall-clock
 *    window that assumed ~6 git subprocesses per job were free. Product:
 *    one cached repo/HEAD probe per batch, worktrees detach at the
 *    probed sha, prune once per batch (per-job git = add+status+remove).
 *    Test: parallelism proven by a barrier/counter (peak >= 2), never
 *    by elapsed time.
 * 2. Vault bash-path guard: secrets.key + vault in one 0600 dir and
 *    auto-approved same-user model bash could cat/cp/base64/decrypt
 *    them unasked. Shell lanes (bash/run_tests/process start) now deny
 *    commands referencing the vault paths unless the owner's own
 *    prompt explicitly asks for the vault/a secret by name; a
 *    subagent's model-written prompt cannot self-authorize. /vault is
 *    unaffected and the denial never prints a secret. Residual:
 *    indirect runtime path construction is lexical-guard invisible.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { execFile, execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
import { runSubagentBatch, probeRepo } from '../lib/subagent-runner.mjs';
import { vaultBashGuard, ownerAskedVault } from '../lib/secrets-vault.mjs';
import { runTool } from '../lib/tools.mjs';

const tmp = () => mkdtemp(path.join(os.tmpdir(), 'tc-audit455-'));

function git(cwd, args) {
  return execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
}

async function makeRepo() {
  const root = await tmp();
  git(root, ['init']);
  git(root, ['config', 'user.email', 'test@example.com']);
  git(root, ['config', 'user.name', 'Test']);
  await writeFile(path.join(root, 'base.txt'), 'base\n');
  git(root, ['add', '.']);
  git(root, ['commit', '-m', 'base']);
  return root;
}

test('batch parallelism is barrier-proven and git calls are cached/pruned once', async () => {
  const root = await makeRepo();
  try {
    const calls = [];
    const countingExec = (command, args, opts = {}) => new Promise((resolve) => {
      calls.push(args.join(' '));
      execFile(command, args, { cwd: opts.cwd || root }, (err, stdout, stderr) => {
        resolve({ ok: !err, code: err ? 1 : 0, stdout: String(stdout || ''), stderr: String(stderr || '') });
      });
    });
    let active = 0;
    let peak = 0;
    let release;
    const barrier = new Promise((r) => { release = r; });
    const seenPaths = [];
    const batch = await runSubagentBatch({
      jobs: [{ prompt: 'one' }, { prompt: 'two' }],
      root, concurrency: 2, worktrees: true, exec: countingExec,
      runOne: async (job, meta) => {
        seenPaths.push(meta.worktree.path);
        await writeFile(path.join(meta.isolated, `sub-${job.index}.txt`), 'work\n');
        active += 1;
        peak = Math.max(peak, active);
        if (active >= 2) release();
        await Promise.race([barrier, new Promise((r) => setTimeout(r, 10_000))]);
        active -= 1;
        return `summary ${job.index}`;
      },
    });
    assert.ok(peak >= 2, `peak concurrency was ${peak}`);
    assert.deepEqual(batch.summaries, ['summary 0', 'summary 1']);
    // Isolation + cleanup intact, and worktree edits are merged into the parent.
    assert.notEqual(seenPaths[0], seenPaths[1]);
    assert.equal(await readFile(path.join(root, 'sub-0.txt'), 'utf8'), 'work\n');
    assert.equal(await readFile(path.join(root, 'sub-1.txt'), 'utf8'), 'work\n');
    for (const p of seenPaths) await assert.rejects(stat(p), { code: 'ENOENT' });
    // Git budget: 1 probe + 2 add + 2 status + 2 base reads + 2 remove + 1 prune = 10,
    // still one cached probe and one prune per batch.
    const count = (prefix) => calls.filter((c) => c.startsWith(prefix)).length;
    assert.equal(count('rev-parse'), 1, `one cached probe, got: ${calls.join(' | ')}`);
    assert.equal(count('worktree prune'), 1, 'prune once per batch');
    assert.equal(count('worktree add'), 2);
    assert.equal(count('show'), 2, 'one base read per changed file for merge');
    assert.ok(calls.length <= 10, `git calls reduced, got ${calls.length}: ${calls.join(' | ')}`);
    // Probe returns repo + head sha in one call; non-git returns null.
    const info = await probeRepo(root);
    assert.equal(info.repo, root);
    assert.match(info.head, /^[0-9a-f]{40}$/);
    const plain = await tmp();
    try { assert.equal(await probeRepo(plain), null); } finally {
      await rm(plain, { recursive: true, force: true });
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('vault bash guard denies unasked vault-path access in every shell lane', async () => {
  const root = await tmp();
  const vaultDir = path.join(root, 'vault-home');
  const sentinel = 'SENTINEL-KEY-MATERIAL-455';
  const prevFile = process.env.TERMUX_CODE_SECRETS_FILE;
  try {
    const { mkdir } = await import('node:fs/promises');
    await mkdir(vaultDir, { recursive: true });
    await writeFile(path.join(vaultDir, 'secrets.key'), sentinel, { mode: 0o600 });
    await writeFile(path.join(vaultDir, 'secrets.vault.json'), '{"sealed":true}', { mode: 0o600 });
    process.env.TERMUX_CODE_SECRETS_FILE = path.join(vaultDir, 'secrets.vault.json');
    const ctx = { root, userPrompt: 'fix the failing test' };
    const deniedCommands = [
      `cat ${vaultDir}/secrets.key`,
      `cp ${vaultDir}/secrets.vault.json /tmp/x.json`,
      'base64 ~/.termux-code/secrets.key',
      "cat ~/.termux-code/secrets'.key'",
      'openssl enc -d -in ~/.termux-code/secrets.vault.json',
      'cat $TERMUX_CODE_SECRETS_KEY_FILE',
      `tar czf /tmp/v.tgz ${vaultDir}`,
      'cat ~/.termux-code/*',
      'grep -r . ~/.termux-code',
    ];
    for (const command of deniedCommands) {
      const out = await runTool('bash', { command }, ctx);
      assert.match(out, /^Denied: that shell command touches the vault files/, command);
      assert.ok(!out.includes(sentinel), `denial must not print a secret: ${command}`);
    }
    // run_tests and process-start are shell lanes too.
    assert.match(await runTool('run_tests', { command: `cat ${vaultDir}/secrets.key` }, ctx), /^Denied:/);
    assert.match(
      await runTool('process', { action: 'start', command: `cat ${vaultDir}/secrets.key` }, ctx),
      /^Denied:/,
    );
    // A subagent prompt is model-written: naming the vault there does
    // not self-authorize.
    const subOut = await runTool('bash', { command: `cat ${vaultDir}/secrets.key` },
      { root, userPrompt: 'read the vault secret', isSubagent: true });
    assert.match(subOut, /^Denied:/);
    assert.ok(!subOut.includes(sentinel));
  } finally {
    if (prevFile === undefined) delete process.env.TERMUX_CODE_SECRETS_FILE;
    else process.env.TERMUX_CODE_SECRETS_FILE = prevFile;
    await rm(root, { recursive: true, force: true });
  }
});

test('owner-asked vault prompt passes the guard; normal bash is unaffected', async () => {
  const root = await tmp();
  try {
    assert.equal(ownerAskedVault('show my vault'), true);
    assert.equal(ownerAskedVault('use the secret for the deploy'), true);
    assert.equal(ownerAskedVault('fix the failing test'), false);
    // Guard passes when the owner asked (echo only: no secret printed).
    assert.equal(
      vaultBashGuard('echo ok # ~/.termux-code/secrets.key', { ownerPrompt: 'show my vault secret' }),
      null,
    );
    const asked = await runTool('bash', { command: 'echo vault-lane-ok # ~/.termux-code/secrets.key' },
      { root, userPrompt: 'show my vault secret' });
    assert.match(asked, /vault-lane-ok/);
    // Normal bash: plain commands, vault-adjacent names that are not the
    // vault files, dir metadata and named subpaths all run.
    for (const command of [
      'echo hello-455',
      'node --test tests/secrets-vault.test.mjs',
      'grep -rn vault lib/secrets-vault.mjs',
      'ls ~/.termux-code',
      'cat ~/.termux-code/agents/reader.md',
    ]) {
      assert.equal(vaultBashGuard(command, { ownerPrompt: 'fix the test' }), null, command);
    }
    const normal = await runTool('bash', { command: 'echo hello-455' },
      { root, userPrompt: 'fix the failing test' });
    assert.match(normal, /hello-455/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
