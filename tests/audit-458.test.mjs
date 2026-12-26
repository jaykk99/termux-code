/**
 * Audit 458 (audit-455 rank 3, protected paths):
 * ownerAskedVault was a bare keyword test ("do not touch vault"
 * authorized), the guard covered shell only, read_file had no vault
 * denial when home/custom state sat inside the workspace, and the
 * checkpoint signing keys were not protected at all. One canonical
 * protected-path predicate (configured/default vault + device key,
 * CC + task checkpoint secrets; provider parks are not secret) now
 * gates read_file/read_files/grep/glob/list/write/edit/shell lanes,
 * symlinks resolved, sweep results filtered, denial generic.
 * Authorization is the owner's affirmative vault/secret request
 * only: negated/bare/code mentions reject, checkpoint secrets need
 * their own affirmative mention, subagents cannot self-authorize,
 * /vault lane unchanged, normal workspace files unaffected.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
process.env.VENICE_GUEST_ENDPOINT = 'http://127.0.0.1:9';
import { ownerAskedVault, ownerAskedCheckpointSecret, protectedPathKind } from '../lib/secrets-vault.mjs';
import { runTool } from '../lib/tools.mjs';

const VAULT_SENTINEL = 'SENTINEL-VAULT-458';
const CC_SENTINEL = 'SENTINEL-CC-CHECKPOINT-458';
const TASK_SENTINEL = 'SENTINEL-TASK-CHECKPOINT-458';

async function setup() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-audit458-'));
  const home = path.join(root, 'home');
  const state = path.join(root, 'state');
  const ccState = path.join(root, 'cc-state');
  await mkdir(path.join(home, '.termux-code', 'task-checkpoint'), { recursive: true });
  await mkdir(state, { recursive: true });
  await mkdir(ccState, { recursive: true });
  await writeFile(path.join(state, 'secrets.vault.json'), VAULT_SENTINEL, { mode: 0o600 });
  await writeFile(path.join(state, 'secrets.key'), VAULT_SENTINEL, { mode: 0o600 });
  await writeFile(path.join(state, 'normal2.txt'), 'normal-two\n');
  await writeFile(path.join(ccState, 'checkpoint-secret.key'), CC_SENTINEL, { mode: 0o600 });
  await writeFile(path.join(home, '.termux-code', 'task-checkpoint', 'checkpoint-secret.key'), TASK_SENTINEL, { mode: 0o600 });
  await writeFile(path.join(home, '.termux-code', 'provider-parks.json'), '{"parks":{}}');
  await writeFile(path.join(root, 'normal.txt'), 'hello-normal SENTINEL-normal\n');
  const saved = {};
  const env = {
    HOME: home,
    TERMUX_CODE_SECRETS_FILE: path.join(state, 'secrets.vault.json'),
    TERMUX_CODE_CC_STATE_DIR: ccState,
  };
  for (const [k, v] of Object.entries(env)) { saved[k] = process.env[k]; process.env[k] = v; }
  delete process.env.TERMUX_CODE_SECRETS_KEY_FILE;
  return {
    root, home, state, ccState,
    ctx: (userPrompt = 'fix the failing test', extra = {}) => ({ root, userPrompt, ...extra }),
    async cleanup() {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
      }
      await rm(root, { recursive: true, force: true });
    },
  };
}

test('authorization is affirmative only: negated, bare and code mentions reject', () => {
  assert.equal(ownerAskedVault('show my vault'), true);
  assert.equal(ownerAskedVault('use the secret for the deploy'), true);
  assert.equal(ownerAskedVault('/vault show openai-key'), true);
  assert.equal(ownerAskedVault('what secrets do i have'), true);
  assert.equal(ownerAskedVault('do not touch the vault, fix the test'), false);
  assert.equal(ownerAskedVault("don't read my secret"), false);
  assert.equal(ownerAskedVault('never use the vault for this'), false);
  assert.equal(ownerAskedVault('fix the vault bug'), false);
  assert.equal(ownerAskedVault('check the vault guard code'), false);
  assert.equal(ownerAskedVault('the vault'), false);
  assert.equal(ownerAskedVault('fix the failing test'), false);
  // Checkpoint secrets need their own affirmative mention.
  assert.equal(ownerAskedCheckpointSecret('show the checkpoint secret'), true);
  assert.equal(ownerAskedCheckpointSecret('show my vault secret'), false);
  assert.equal(ownerAskedCheckpointSecret('do not touch the checkpoint key'), false);
});

test('canonical predicate resolves configured vault, checkpoint secrets, not parks or normal files', async () => {
  const s = await setup();
  try {
    assert.equal(await protectedPathKind('state/secrets.vault.json', { root: s.root }), 'vault');
    assert.equal(await protectedPathKind('state/secrets.key', { root: s.root }), 'vault');
    assert.equal(await protectedPathKind('cc-state/checkpoint-secret.key', { root: s.root }), 'checkpoint');
    assert.equal(await protectedPathKind('home/.termux-code/task-checkpoint/checkpoint-secret.key', { root: s.root }), 'checkpoint');
    assert.equal(await protectedPathKind('home/.termux-code/provider-parks.json', { root: s.root }), null);
    assert.equal(await protectedPathKind('normal.txt', { root: s.root }), null);
    assert.equal(await protectedPathKind('state/normal2.txt', { root: s.root }), null);
  } finally { await s.cleanup(); }
});

test('unasked access denied in every lane, generic denial, sweeps filtered', async () => {
  const s = await setup();
  try {
    const ctx = s.ctx();
    const denied = [
      ['read_file', { path: 'state/secrets.vault.json' }],
      ['read_file', { path: 'cc-state/checkpoint-secret.key' }],
      ['read_file', { path: 'home/.termux-code/task-checkpoint/checkpoint-secret.key' }],
      ['grep', { pattern: 'SENTINEL', path: 'cc-state/checkpoint-secret.key' }],
      ['write_file', { path: 'cc-state/checkpoint-secret.key', content: 'planted' }],
      ['edit_file', { path: 'state/secrets.vault.json', old_string: VAULT_SENTINEL, new_string: 'x' }],
      ['append_file', { path: 'state/secrets.key', content: 'x' }],
      ['read_range', { path: 'state/secrets.key' }],
      ['file_info', { path: 'state/secrets.key' }],
      ['delete_file', { path: 'cc-state/checkpoint-secret.key' }],
      ['move_file', { from: 'state/secrets.key', to: 'moved.key' }],
      ['bash', { command: `cat ${s.ccState}/checkpoint-secret.key` }],
      ['bash', { command: 'cat ~/.termux-code/task-checkpoint/checkpoint-secret.key' }],
      ['run_tests', { command: `cat ${s.state}/secrets.vault.json` }],
      ['process', { action: 'start', command: `cat ${s.ccState}/checkpoint-secret.key` }],
    ];
    for (const [name, args] of denied) {
      const out = await runTool(name, args, ctx);
      assert.match(out, /^Denied:/, `${name} ${JSON.stringify(args)} -> ${out}`);
      for (const sentinel of [VAULT_SENTINEL, CC_SENTINEL, TASK_SENTINEL]) {
        assert.ok(!out.includes(sentinel), `${name} leaked a secret`);
      }
      assert.ok(!out.includes(s.root), `${name} denial echoes a path: ${out}`);
    }
    // Nothing was written over the protected files.
    assert.equal(await readFile(path.join(s.ccState, 'checkpoint-secret.key'), 'utf8'), CC_SENTINEL);
    assert.equal(await readFile(path.join(s.state, 'secrets.vault.json'), 'utf8'), VAULT_SENTINEL);
    // apply_patch lane.
    const patch = await runTool('apply_patch', {
      patch: `--- a/state/secrets.key\n+++ b/state/secrets.key\n@@ -1 +1 @@\n-${VAULT_SENTINEL}\n+planted\n`,
    }, ctx);
    assert.match(patch, /^Denied:/);
    // read_files: protected entry generic, normal entry still served.
    const mixed = await runTool('read_files', { paths: ['normal.txt', 'state/secrets.key'] }, ctx);
    assert.match(mixed, /hello-normal/);
    assert.match(mixed, /Denied: protected secret file/);
    assert.ok(!mixed.includes(VAULT_SENTINEL) && !mixed.includes('state/secrets.key'), mixed);
    // Sweeps filter protected entries, normal files unaffected.
    const grep = await runTool('grep', { pattern: 'SENTINEL', path: '.' }, ctx);
    assert.match(grep, /SENTINEL-normal/);
    for (const sentinel of [VAULT_SENTINEL, CC_SENTINEL, TASK_SENTINEL]) assert.ok(!grep.includes(sentinel), grep);
    const glob = await runTool('glob', { pattern: '**/*' }, ctx);
    assert.match(glob, /normal\.txt/);
    assert.ok(!glob.includes('secrets.key') && !glob.includes('checkpoint-secret.key'), glob);
    const list = await runTool('list_dir', { path: 'state' }, ctx);
    assert.match(list, /normal2\.txt/);
    assert.ok(!list.includes('secrets'), list);
  } finally { await s.cleanup(); }
});

test('negated owner prompt denied; affirmative owner allowed; subagent cannot self-authorize', async () => {
  const s = await setup();
  try {
    const negated = await runTool('read_file', { path: 'state/secrets.vault.json' },
      s.ctx('do not touch the vault, fix the test'));
    assert.match(negated, /^Denied:/);
    assert.ok(!negated.includes(VAULT_SENTINEL));
    const negatedBash = await runTool('bash', { command: `cat ${s.state}/secrets.key` },
      s.ctx('do not touch vault'));
    assert.match(negatedBash, /^Denied:/);
    // Affirmative owner ask: model pulls when J asks, full show to J.
    const asked = await runTool('read_file', { path: 'state/secrets.vault.json' },
      s.ctx('show my vault secret'));
    assert.match(asked, new RegExp(VAULT_SENTINEL));
    // ...but that ask does not authorize the checkpoint secret, and
    // the authorized read must not serve a later unasked call (cache).
    const checkpoint = await runTool('read_file', { path: 'cc-state/checkpoint-secret.key' },
      s.ctx('show my vault secret'));
    assert.match(checkpoint, /^Denied:/);
    const unaskedAfter = await runTool('read_file', { path: 'state/secrets.vault.json' }, s.ctx());
    assert.match(unaskedAfter, /^Denied:/);
    assert.ok(!unaskedAfter.includes(VAULT_SENTINEL));
    const checkpointAsked = await runTool('read_file', { path: 'cc-state/checkpoint-secret.key' },
      s.ctx('show the checkpoint secret'));
    assert.match(checkpointAsked, new RegExp(CC_SENTINEL));
    // Subagent prompt is model-written: naming the vault there is not
    // the owner's ask.
    const sub = await runTool('read_file', { path: 'state/secrets.vault.json' },
      s.ctx('show my vault secret', { isSubagent: true }));
    assert.match(sub, /^Denied:/);
    assert.ok(!sub.includes(VAULT_SENTINEL));
  } finally { await s.cleanup(); }
});

test('symlinks to protected files resolve and deny; normal files unaffected', async () => {
  const s = await setup();
  try {
    await symlink(path.join(s.state, 'secrets.key'), path.join(s.root, 'link.txt'));
    await symlink(s.state, path.join(s.root, 'linkdir'));
    for (const p of ['link.txt', 'linkdir/secrets.key']) {
      const out = await runTool('read_file', { path: p }, s.ctx());
      assert.match(out, /^Denied:/, `${p} -> ${out}`);
      assert.ok(!out.includes(VAULT_SENTINEL));
    }
    const write = await runTool('write_file', { path: 'link.txt', content: 'planted' }, s.ctx());
    assert.match(write, /^Denied:/);
    assert.equal(await readFile(path.join(s.state, 'secrets.key'), 'utf8'), VAULT_SENTINEL);
    // Normal workspace work is untouched, provider parks included.
    assert.match(await runTool('read_file', { path: 'normal.txt' }, s.ctx()), /hello-normal/);
    assert.match(await runTool('read_file', { path: 'home/.termux-code/provider-parks.json' }, s.ctx()), /parks/);
    assert.match(await runTool('write_file', { path: 'made.txt', content: 'made\n' }, s.ctx()), /made\.txt|Wrote|Created/i);
    assert.match(await runTool('bash', { command: 'echo hello-458' }, s.ctx()), /hello-458/);
    assert.match(await runTool('list_dir', { path: '.' }, s.ctx()), /normal\.txt/);
  } finally { await s.cleanup(); }
});
