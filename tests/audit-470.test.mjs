/**
 * Audit 470 (audit-467 rank4 residual): pending patch/multi/download.
 * apply_patch, multi_edit and download_file recorded expectedHash
 * null (apply_patch target empty), so a landed effect always
 * assessed unknown on resume. Now: patch +++ paths parsed, hunks
 * simulated bounded per file; multi_edit simulated sequentially;
 * download expectedExists + size/mtime/hash delta. Landed = skip,
 * unchanged = redo allowed, partial/foreign = unknown never-auto.
 * No raw content or secret stored. Venice never tested.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildPendingTool, assessPendingTool, normalizePendingTool } from '../lib/pending-effect.mjs';
import { checkpointSnapshot, writeTaskCheckpoint, readTaskCheckpoint } from '../lib/task-checkpoint.mjs';

const tmp = () => mkdtemp(path.join(os.tmpdir(), 'tc-audit470-'));
const SECRET = 'hunter2-secret-value';

const PATCH = [
  '--- a/one.txt', '+++ b/one.txt', '@@ -1,2 +1,2 @@', ' alpha', '-beta', '+BETA',
  '--- a/two.txt', '+++ b/two.txt', '@@ -1 +1 @@', '-gamma', '+GAMMA',
  '--- /dev/null', '+++ b/three.txt', '@@ -0,0 +1 @@', '+created',
  '--- a/gone.txt', '+++ /dev/null', '@@ -1 +0,0 @@', '-bye',
  '',
].join('\n');

async function seedPatch(root) {
  await writeFile(path.join(root, 'one.txt'), 'alpha\nbeta\n');
  await writeFile(path.join(root, 'two.txt'), 'gamma\n');
  await writeFile(path.join(root, 'gone.txt'), 'bye\n');
}
async function landPatch(root) {
  await writeFile(path.join(root, 'one.txt'), 'alpha\nBETA\n');
  await writeFile(path.join(root, 'two.txt'), 'GAMMA\n');
  await writeFile(path.join(root, 'three.txt'), 'created\n');
  await unlink(path.join(root, 'gone.txt'));
}

test('apply_patch multi-file: target + per-file expected, landed skip, checkpoint round-trips', async () => {
  const root = await tmp();
  try {
    await seedPatch(root);
    const pending = await buildPendingTool(
      { name: 'apply_patch', args: { patch: PATCH, password: SECRET } }, { root });
    assert.ok(pending.target.includes('one.txt') && pending.target.includes('three.txt'),
      `target not empty: ${pending.target}`);
    assert.equal(pending.fileSetComplete, true);
    assert.equal(pending.expectedComplete, true);
    assert.equal(pending.files.length, 4);
    for (const f of pending.files) {
      assert.ok(f.preState, f.path);
      assert.ok(f.expectedHash || f.expectedExists === false, `${f.path} expected derivable`);
    }
    assert.ok(!JSON.stringify(pending).includes(SECRET), 'raw secret never stored');
    assert.ok(!JSON.stringify(pending).includes('BETA'), 'raw patch content never stored, hashes only');
    // Unchanged before it lands: redo allowed.
    const before = await assessPendingTool(pending, { root });
    assert.equal(before.state, 'unchanged');
    assert.equal(before.redo, 'allowed');
    // Lands, then kill before pending clears: skip, via checkpoint.
    await landPatch(root);
    await writeTaskCheckpoint(root, checkpointSnapshot({ coding: true }, {
      prompt: 'apply the patch', sessionId: 's470', pendingTool: pending,
    }));
    const recovered = await readTaskCheckpoint(root, 's470');
    assert.deepEqual(recovered.pendingTool.files, pending.files);
    assert.equal(recovered.pendingTool.target, pending.target);
    const verdict = await assessPendingTool(recovered.pendingTool, { root });
    assert.equal(verdict.state, 'landed');
    assert.equal(verdict.redo, 'skip');
    assert.match(verdict.note, /Effect already landed/);
    assert.match(verdict.note, /Skip redoing it/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('apply_patch partial or foreign change: unknown never-auto with per-file tags', async () => {
  const root = await tmp();
  try {
    await seedPatch(root);
    const pending = await buildPendingTool({ name: 'apply_patch', args: { patch: PATCH } }, { root });
    // Only one file landed (kill mid write phase).
    await writeFile(path.join(root, 'one.txt'), 'alpha\nBETA\n');
    const partial = await assessPendingTool(pending, { root });
    assert.equal(partial.state, 'unknown');
    assert.equal(partial.redo, 'never-auto');
    assert.match(partial.note, /one\.txt \[landed\]/);
    assert.match(partial.note, /two\.txt \[unchanged\]/);
    assert.match(partial.note, /Never auto-redo it blind/);
    // Foreign change instead of the patch.
    await seedPatch(root);
    await writeFile(path.join(root, 'two.txt'), 'someone else\n');
    const foreign = await assessPendingTool(pending, { root });
    assert.equal(foreign.state, 'unknown');
    assert.equal(foreign.redo, 'never-auto');
    assert.match(foreign.note, /two\.txt \[changed\]/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('apply_patch rename + repeat entry compose; unparseable/outside never landed', async () => {
  const root = await tmp();
  try {
    await writeFile(path.join(root, 'old.txt'), 'alpha\nbeta\n');
    const patch = [
      '--- a/old.txt', '+++ b/new.txt', '@@ -1,2 +1,2 @@', ' alpha', '-beta', '+BETA',
      '--- a/new.txt', '+++ b/new.txt', '@@ -1,2 +1,2 @@', '-alpha', '+ALPHA', ' BETA',
      '',
    ].join('\n');
    const pending = await buildPendingTool({ name: 'apply_patch', args: { patch } }, { root });
    assert.equal(pending.expectedComplete, true);
    await writeFile(path.join(root, 'new.txt'), 'ALPHA\nBETA\n');
    await unlink(path.join(root, 'old.txt'));
    assert.equal((await assessPendingTool(pending, { root })).state, 'landed');

    const bad = await buildPendingTool(
      { name: 'apply_patch', args: { patch: '*** Begin Patch\n*** Update File: old.txt\n@@\n-alpha\n+ALPHA\n*** End Patch' } },
      { root });
    assert.ok(bad.target.includes('old.txt'), 'alt-format target still named');
    assert.equal(bad.fileSetComplete, false);
    assert.equal(bad.expectedComplete, false);
    assert.equal((await assessPendingTool(bad, { root })).state, 'unknown');

    const outside = await buildPendingTool(
      { name: 'apply_patch', args: { patch: '--- a/../escape.txt\n+++ b/../escape.txt\n@@ -1 +1 @@\n-a\n+b\n' } },
      { root });
    assert.equal(outside.fileSetComplete, false);
    assert.equal((await assessPendingTool(outside, { root })).state, 'unknown');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('multi_edit sequential simulation: landed skip, unchanged redo, foreign unknown', async () => {
  const root = await tmp();
  try {
    await writeFile(path.join(root, 'm.txt'), 'alpha beta gamma\n');
    // Second edit only matches the first edit's output: sequential.
    const call = { name: 'multi_edit', args: { path: 'm.txt', password: SECRET, edits: [
      { old_string: 'alpha beta', new_string: 'alpha BETA' },
      { old_string: 'BETA gamma', new_string: 'BETA GAMMA' },
    ] } };
    const pending = await buildPendingTool(call, { root });
    assert.equal(pending.target, 'm.txt');
    assert.equal(pending.expectedComplete, true);
    assert.match(pending.expectedHash, /^[a-f0-9]{64}$/);
    assert.equal(pending.files.length, 1);
    assert.ok(!JSON.stringify(pending).includes(SECRET));
    assert.ok(!JSON.stringify(pending).includes('GAMMA'), 'raw edit content never stored');
    assert.equal((await assessPendingTool(pending, { root })).state, 'unchanged');
    assert.equal((await assessPendingTool(pending, { root })).redo, 'allowed');
    await writeFile(path.join(root, 'm.txt'), 'alpha BETA GAMMA\n');
    const landed = await assessPendingTool(pending, { root });
    assert.equal(landed.state, 'landed');
    assert.equal(landed.redo, 'skip');
    await writeFile(path.join(root, 'm.txt'), 'foreign\n');
    const foreign = await assessPendingTool(pending, { root });
    assert.equal(foreign.state, 'unknown');
    assert.equal(foreign.redo, 'never-auto');
    // replace_all + identical no-op edits are derivable too.
    await writeFile(path.join(root, 'm.txt'), 'x x keep\n');
    const all = await buildPendingTool({ name: 'multi_edit', args: { path: 'm.txt', edits: [
      { old_string: 'x', new_string: 'y', replace_all: true },
      { old_string: 'keep', new_string: 'keep' },
    ] } }, { root });
    assert.equal(all.expectedComplete, true);
    await writeFile(path.join(root, 'm.txt'), 'y y keep\n');
    assert.equal((await assessPendingTool(all, { root })).state, 'landed');
    // A missing anchor is not derivable: changed state stays unknown.
    const missing = await buildPendingTool({ name: 'multi_edit', args: { path: 'm.txt', edits: [
      { old_string: 'not there', new_string: 'z' },
    ] } }, { root });
    assert.equal(missing.expectedComplete, false);
    assert.equal(missing.expectedHash, null);
    await writeFile(path.join(root, 'm.txt'), 'changed anyway\n');
    assert.equal((await assessPendingTool(missing, { root })).state, 'unknown');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('download_file: expectedExists, no expected size/hash = changed unknown (471), unchanged redo, vanished unknown', async () => {
  const root = await tmp();
  try {
    const call = { name: 'download_file', args: { url: 'https://example.com/f.bin?token=abc123secret', path: 'dl/f.bin' } };
    const pending = await buildPendingTool(call, { root });
    assert.equal(pending.target, 'dl/f.bin');
    assert.equal(pending.expectedExists, true);
    assert.equal(pending.expectedHash, null, 'remote content not derivable');
    assert.equal(pending.files[0].preState.exists, false);
    assert.ok(!JSON.stringify(pending).includes('abc123secret'), 'url secret never stored');
    // Not landed yet: still missing = unchanged, redo allowed.
    const before = await assessPendingTool(pending, { root });
    assert.equal(before.state, 'unchanged');
    assert.equal(before.redo, 'allowed');
    // Audit 471 supersedes delta-landed: with no expected size/hash
    // a new file may be truncated, so changed = unknown temp-compare.
    const { mkdir } = await import('node:fs/promises');
    await mkdir(path.join(root, 'dl'), { recursive: true });
    await writeFile(path.join(root, 'dl/f.bin'), 'payload-bytes');
    const landed = await assessPendingTool(pending, { root });
    assert.equal(landed.state, 'unknown');
    assert.equal(landed.redo, 'never-auto');
    assert.match(landed.note, /downloading to a temp file and comparing/);

    // Overwrite delta without expected values is likewise unknown;
    // identical fingerprint = unchanged, vanished = unknown.
    const again = await buildPendingTool(call, { root });
    assert.equal(again.files[0].preState.exists, true);
    assert.equal((await assessPendingTool(again, { root })).state, 'unchanged');
    await writeFile(path.join(root, 'dl/f.bin'), 'different-size-payload');
    assert.equal((await assessPendingTool(again, { root })).state, 'unknown');
    const third = await buildPendingTool(call, { root });
    await unlink(path.join(root, 'dl/f.bin'));
    const vanished = await assessPendingTool(third, { root });
    assert.equal(vanished.state, 'unknown');
    assert.equal(vanished.redo, 'never-auto');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('tampered per-file records normalize bounded and never prove landed', async () => {
  const root = await tmp();
  try {
    await writeFile(path.join(root, 'a.txt'), 'base\n');
    const pending = await buildPendingTool({ name: 'multi_edit', args: { path: 'a.txt', edits: [
      { old_string: 'base', new_string: 'changed' },
    ] } }, { root });
    await writeFile(path.join(root, 'a.txt'), 'changed\n');
    assert.equal((await assessPendingTool(pending, { root })).state, 'landed');
    // Conflicting duplicate path: file set no longer complete.
    const forged = normalizePendingTool({ ...pending, files: [
      ...pending.files,
      { ...pending.files[0], expectedHash: '0'.repeat(64) },
    ] });
    assert.equal(forged.fileSetComplete, false);
    assert.equal((await assessPendingTool(forged, { root })).state, 'unknown');
    // Oversized file list truncates and loses completeness.
    const many = normalizePendingTool({ ...pending, files: Array.from({ length: 40 }, (_, i) => ({
      path: `f${i}.txt`, preState: null, expectedHash: null, expectedExists: null,
    })) });
    assert.equal(many.files.length, 32);
    assert.equal(many.fileSetComplete, false);
    // Legacy record without files still assesses via the old path.
    const legacy = { ...pending };
    delete legacy.files; delete legacy.fileSetComplete; delete legacy.expectedComplete;
    assert.equal((await assessPendingTool(legacy, { root })).state, 'landed');
  } finally { await rm(root, { recursive: true, force: true }); }
});
