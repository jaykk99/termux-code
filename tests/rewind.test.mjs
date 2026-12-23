/**
 * Rewind checkpoints: per-call snapshots, content-addressed blobs, exact
 * restore, deletion of files that did not exist, caps/prune and rewind across
 * a turn boundary (files plus conversation).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, access } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  createCheckpoint, listCheckpoints, restoreCheckpoint, rewindTo, pruneCheckpoints,
  checkpointTurns, affectedPaths, checkpointSettings, sessionDir, bashMutates,
} from '../lib/rewind.mjs';

async function sandbox() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tc-rewind-root-'));
  const home = await mkdtemp(path.join(os.tmpdir(), 'tc-rewind-home-'));
  return { root, home, done: () => Promise.all([rm(root, { recursive: true, force: true }), rm(home, { recursive: true, force: true })]) };
}

async function snap(s, { tool = 'edit_file', args = { path: 'a.txt' }, turn = 1, conversation = null, todos = null } = {}) {
  return createCheckpoint({ root: s.root, home: s.home, sessionId: 's1', tool, args, turn, turnLabel: 'do work', conversation, todos });
}

test('restores a changed file byte for byte and reports exactly what changed', async () => {
  const s = await sandbox();
  try {
    const file = path.join(s.root, 'a.txt');
    await writeFile(file, 'original\x00bytes\n');
    const made = await snap(s);
    assert.equal(made.ok, true);
    await writeFile(file, 'changed\n');
    const result = await restoreCheckpoint(made.manifest, { root: s.root, home: s.home });
    assert.equal(result.ok, true);
    assert.deepEqual(result.restored, ['a.txt']);
    assert.equal(result.summary, 'restored 1, deleted 0, unchanged 0');
    assert.deepEqual(await readFile(file), Buffer.from('original\x00bytes\n'));
  } finally { await s.done(); }
});

test('a file that did not exist is deleted on restore, and an unchanged file costs no new blob', async () => {
  const s = await sandbox();
  try {
    const made = await createCheckpoint({
      root: s.root, home: s.home, sessionId: 's1', tool: 'write_file',
      args: { path: 'new.txt' }, turn: 1,
    });
    assert.equal(made.files[0].existed, false);
    await writeFile(path.join(s.root, 'new.txt'), 'created\n');
    const restored = await restoreCheckpoint(made.manifest, { root: s.root, home: s.home });
    assert.deepEqual(restored.deleted, ['new.txt']);
    await assert.rejects(access(path.join(s.root, 'new.txt')));

    await writeFile(path.join(s.root, 'same.txt'), 'same\n');
    await createCheckpoint({ root: s.root, home: s.home, sessionId: 's1', tool: 'edit_file', args: { path: 'same.txt' }, turn: 2 });
    await createCheckpoint({ root: s.root, home: s.home, sessionId: 's1', tool: 'edit_file', args: { path: 'same.txt' }, turn: 3 });
    const blobs = await readdir(path.join(sessionDir('s1', s.home), 'blobs'));
    assert.equal(blobs.length, 1, 'identical contents share one blob');
  } finally { await s.done(); }
});

test('restore is per-file atomic: no temp file remains, and a missing blob is reported', async () => {
  const s = await sandbox();
  try {
    await writeFile(path.join(s.root, 'a.txt'), 'before\n');
    const made = await snap(s);
    await writeFile(path.join(s.root, 'a.txt'), 'after\n');
    const ok = await restoreCheckpoint(made.manifest, { root: s.root, home: s.home });
    assert.equal(ok.ok, true);
    const names = await readdir(s.root);
    assert.equal(names.some((n) => n.includes('.rewind-')), false);

    const broken = { ...made.manifest, files: [{ path: 'a.txt', existed: true, hash: 'f'.repeat(64), size: 1 }] };
    const bad = await restoreCheckpoint(broken, { root: s.root, home: s.home });
    assert.equal(bad.ok, false);
    assert.equal(bad.failed[0].reason, 'missing blob');
  } finally { await s.done(); }
});

test('caps drop the oldest checkpoint and prune removes old snapshots', async () => {
  const s = await sandbox();
  try {
    await writeFile(path.join(s.root, 'a.txt'), 'one\n');
    const made = [];
    for (let i = 0; i < 5; i += 1) {
      made.push(await createCheckpoint({
        root: s.root, home: s.home, sessionId: 's1', tool: 'edit_file', args: { path: 'a.txt' }, turn: i + 1,
        maxCount: 2, maxBytes: 10 * 1024 * 1024,
      }));
    }
    assert.ok(made.at(-1).dropped.length > 0);
    assert.match(made.at(-1).note, /Dropped/);
    assert.equal((await listCheckpoints('s1', { home: s.home })).length, 2);
    const pruned = await pruneCheckpoints('s1', { home: s.home, maxCount: 1 });
    assert.equal(pruned.kept, 1);
  } finally { await s.done(); }
});

test('rewind restores every path changed after the chosen turn and its conversation', async () => {
  const s = await sandbox();
  try {
    const a = path.join(s.root, 'a.txt');
    const b = path.join(s.root, 'b.txt');
    await writeFile(a, 'A0\n');
    const conversation1 = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'turn one' }];
    await createCheckpoint({
      root: s.root, home: s.home, sessionId: 's1', tool: 'edit_file', args: { path: 'a.txt' },
      turn: 10, turnLabel: 'turn one', conversation: conversation1, todos: [{ content: 'one', status: 'in_progress' }],
    });
    await writeFile(a, 'A1\n');
    const conversation2 = [...conversation1, { role: 'assistant', content: 'changed a' }, { role: 'user', content: 'turn two' }];
    await createCheckpoint({
      root: s.root, home: s.home, sessionId: 's1', tool: 'write_file', args: { path: 'b.txt' },
      turn: 20, turnLabel: 'turn two', conversation: conversation2,
    });
    await writeFile(b, 'B1\n');

    const turns = checkpointTurns(await listCheckpoints('s1', { home: s.home }));
    assert.deepEqual(turns.map((t) => t.turn), [10, 20]);
    assert.deepEqual(turns[0].files, ['a.txt']);
    assert.deepEqual(turns[1].files, ['b.txt']);

    const chat = await rewindTo('s1', 10, { root: s.root, home: s.home, mode: 'chat' });
    assert.deepEqual(chat.conversation, conversation1);
    assert.equal(await readFile(a, 'utf8'), 'A1\n');
    assert.equal(await readFile(b, 'utf8'), 'B1\n');

    const code = await rewindTo('s1', 10, { root: s.root, home: s.home, mode: 'code' });
    assert.equal(code.ok, true);
    assert.equal(code.conversation, null);
    assert.equal(code.todos, null);
    assert.equal(await readFile(a, 'utf8'), 'A0\n');
    // D7: b.txt is outside build state and changed by a later checkpoint,
    // so rewind leaves it in place and reports it.
    assert.equal(await readFile(b, 'utf8'), 'B1\n');
    assert.ok(code.kept.some((k) => k.path === 'b.txt' && /outside build state/.test(k.reason)));
    await writeFile(a, 'A1\n');
    await writeFile(b, 'B1\n');

    const result = await rewindTo('s1', 10, { root: s.root, home: s.home });
    assert.equal(result.ok, true, result.summary);
    assert.equal(await readFile(a, 'utf8'), 'A0\n');
    assert.equal(await readFile(b, 'utf8'), 'B1\n');
    assert.ok(result.kept.some((k) => k.path === 'b.txt'));
    assert.deepEqual(result.conversation, conversation1);
    assert.deepEqual(result.todos, [{ content: 'one', status: 'in_progress' }]);
  } finally { await s.done(); }
});

test('turns with no checkpoint are not offered; a bad turn is a clear error', async () => {
  const s = await sandbox();
  try {
    await writeFile(path.join(s.root, 'a.txt'), 'x\n');
    await createCheckpoint({ root: s.root, home: s.home, sessionId: 's1', tool: 'edit_file', args: { path: 'a.txt' }, turn: 3 });
    assert.deepEqual(checkpointTurns(await listCheckpoints('s1', { home: s.home })).map((t) => t.turn), [3]);
    const missing = await rewindTo('s1', 99, { root: s.root, home: s.home });
    assert.equal(missing.ok, false);
    assert.match(missing.error, /No checkpoint/);
  } finally { await s.done(); }
});

test('affected paths understand edits, patches and shell writes; config can disable', async () => {
  assert.deepEqual(affectedPaths('edit_file', { path: 'src/a.js' }).paths, ['src/a.js']);
  assert.deepEqual(affectedPaths('apply_patch', { patch: '--- a/x\n+++ b/x\n@@\n' }).paths, ['x']);
  assert.deepEqual(affectedPaths('bash', { command: 'echo hi > out.txt' }).paths, ['out.txt']);
  assert.equal(bashMutates('git status'), false);
  assert.equal(bashMutates('rm -rf build'), true);
  assert.equal(affectedPaths('bash', { command: 'git status' }).sweep, false);
  assert.equal(checkpointSettings({ checkpoints: false }).enabled, false);
  assert.equal(checkpointSettings({ checkpoints: { enabled: false } }).enabled, false);
  assert.equal(checkpointSettings({ checkpoints: { maxCount: 7, maxBytes: 1234 } }).maxCount, 7);
});

test('the turn loop snapshots a mutating call before it runs', async () => {
  const { turn } = await import('../bin/termux-code.mjs');
  const s = await sandbox();
  const messages = [{ role: 'system', content: 's' }, { role: 'user', content: 'create a file' }];
  const replies = [
    { text: '', toolCalls: [{ id: 'a', name: 'write_file', args: { path: 'made.txt', content: 'x\n' } }], assistantMessage: { role: 'assistant', content: null } },
    { text: 'done', toolCalls: [], assistantMessage: { role: 'assistant', content: 'done' } },
  ];
  let i = 0;
  const log = console.log;
  console.log = () => {};
  let made;
  try {
    await turn({ id: 'm', provider: 'mock', auth: 'none' }, messages, { closed: false, question: (_q, cb) => cb('y') }, s.root,
      async () => replies[i++] ?? { text: 'done', toolCalls: [], assistantMessage: { role: 'assistant', content: 'done' } }, {}, {
        verify: { enabled: false },
        rewind: { snapshot: async (call, conversation, turn) => {
          made = await createCheckpoint({ root: s.root, home: s.home, sessionId: 's1', tool: call.name, args: call.args, conversation, turn });
          return made;
        } },
      });
  } finally { console.log = log; }
  assert.equal(made.ok, true);
  assert.equal(await readFile(path.join(s.root, 'made.txt'), 'utf8'), 'x\n');
  const restored = await restoreCheckpoint(made.manifest, { root: s.root, home: s.home });
  assert.deepEqual(restored.deleted, ['made.txt']);
  await assert.rejects(access(path.join(s.root, 'made.txt')));
  await s.done();
});
