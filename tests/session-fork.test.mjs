import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SessionStore } from '../lib/sessions.mjs';

let dir;
let store;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-fork-'));
  store = new SessionStore(dir);
});

afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

const MSG = (role, content) => ({ role, content });

describe('SessionStore.fork()', () => {
  it('copies messages and workspace into a new session and records the parent', async () => {
    const source = await store.create('original', null, os.tmpdir());
    await store.append(source.id, [MSG('system', 'sys'), MSG('user', 'keep this'), MSG('assistant', 'kept')]);

    const fork = await store.fork(source.id);
    assert.notEqual(fork.id, source.id);
    assert.equal(fork.title, 'original (fork)');
    assert.equal(fork.parentId, source.id);

    const loaded = await store.load(fork.id);
    assert.deepEqual(loaded.messages, [MSG('system', 'sys'), MSG('user', 'keep this'), MSG('assistant', 'kept')]);
    assert.equal(loaded.meta.parentId, source.id);
    assert.equal(loaded.meta.workspace, path.resolve(os.tmpdir()));
  });

  it('leaves the source session untouched', async () => {
    const source = await store.create('source');
    await store.append(source.id, [MSG('user', 'one')]);
    const before = await store.load(source.id);
    const fork = await store.fork(source.id, 'branch');
    await store.append(fork.id, [MSG('user', 'only in the fork')]);
    const after = await store.load(source.id);
    assert.deepEqual(after.messages, before.messages);
    assert.equal(after.meta.title, 'source');
    assert.equal(after.meta.parentId, undefined);
  });

  it('appears in list() and accepts a custom title', async () => {
    const source = await store.create('base');
    await store.append(source.id, [MSG('user', 'hi')]);
    const fork = await store.fork(source.id, '  experiment  ');
    assert.equal(fork.title, 'experiment');
    const list = await store.list();
    assert.ok(list.some((s) => s.id === fork.id && s.title === 'experiment'));
    assert.ok(list.some((s) => s.id === source.id));
  });

  it('throws for a missing source and rejects a bad id', async () => {
    await assert.rejects(() => store.fork('nope'), /Session not found/);
    await assert.rejects(() => store.fork('../escape'), /Bad session id/);
  });
});
