import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runTool } from '../lib/tools.mjs';
import { clearReads } from '../lib/edit-guard.mjs';

let root;
let approvals;

function ctx(extra = {}) {
  return {
    root,
    approve: async (desc, detail) => {
      approvals.push({ desc, detail });
      return true;
    },
    requireReads: true,
    ...extra,
  };
}

async function put(rel, text) {
  const file = path.join(root, rel);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, text, 'utf8');
}

async function get(rel) {
  return fs.readFile(path.join(root, rel), 'utf8');
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-edit-'));
  approvals = [];
  clearReads();
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe('read-before-edit guard', () => {
  it('blocks an edit to a file that was never read', async () => {
    await put('a.txt', 'old\n');
    const res = await runTool('edit_file', { path: 'a.txt', old_string: 'old', new_string: 'new' }, ctx());
    assert.match(res, /has not been read/);
    assert.equal(await get('a.txt'), 'old\n');
  });

  it('allows the edit after read_file and records the diff', async () => {
    await put('a.txt', 'old\n');
    await runTool('read_file', { path: 'a.txt' }, ctx());
    const res = await runTool('edit_file', { path: 'a.txt', old_string: 'old', new_string: 'new' }, ctx());
    assert.match(res, /Edited a\.txt/);
    assert.match(res, /-old/);
    assert.match(res, /\+new/);
    assert.equal(await get('a.txt'), 'new\n');
  });

  it('blocks an edit when the file changed after it was read', async () => {
    await put('a.txt', 'old\n');
    await runTool('read_file', { path: 'a.txt' }, ctx());
    await fs.writeFile(path.join(root, 'a.txt'), 'someone else wrote this\n');
    const res = await runTool('edit_file', { path: 'a.txt', old_string: 'old', new_string: 'new' }, ctx());
    assert.match(res, /changed since it was read/);
    assert.equal(await get('a.txt'), 'someone else wrote this\n');
  });

  it('does not require a read for a brand-new file', async () => {
    const patch = '--- /dev/null\n+++ b/fresh.txt\n@@ -0,0 +1,1 @@\n+hello\n';
    const res = await runTool('apply_patch', { patch }, ctx());
    assert.match(res, /Created fresh\.txt/);
    assert.equal(await get('fresh.txt'), 'hello\n');
  });

  it('blocks an unread write_file overwrite but allows a new file', async () => {
    await put('a.txt', 'old\n');
    const blocked = await runTool('write_file', { path: 'a.txt', content: 'replaced\n' }, ctx());
    assert.match(blocked, /has not been read/);
    assert.equal(await get('a.txt'), 'old\n');
    const created = await runTool('write_file', { path: 'new.txt', content: 'made\n' }, ctx());
    assert.match(created, /Wrote \d+ lines/);
    assert.equal(await get('new.txt'), 'made\n');
  });
});

describe('multi-file diff preview and all-or-nothing patches', () => {
  it('passes a +/- preview to approve before applying a patch', async () => {
    await put('a.txt', 'old\n');
    await runTool('read_file', { path: 'a.txt' }, ctx());
    const patch = '--- a/a.txt\n+++ b/a.txt\n@@ -1,1 +1,1 @@\n-old\n+new\n';
    const res = await runTool('apply_patch', { patch }, ctx());
    assert.match(res, /Patched a\.txt/);
    const call = approvals.find((a) => a.desc.startsWith('Apply patch'));
    assert.ok(call, 'approval was requested');
    assert.match(call.detail, /--- a\/a\.txt/);
    assert.match(call.detail, /-old/);
    assert.match(call.detail, /\+new/);
    assert.equal(await get('a.txt'), 'new\n');
  });

  it('writes nothing when one target in a multi-file patch was not read', async () => {
    await put('a.txt', 'one\n');
    await put('b.txt', 'two\n');
    await runTool('read_file', { path: 'a.txt' }, ctx());
    const patch =
      '--- a/a.txt\n+++ b/a.txt\n@@ -1,1 +1,1 @@\n-one\n+ONE\n' +
      '--- a/b.txt\n+++ b/b.txt\n@@ -1,1 +1,1 @@\n-two\n+TWO\n';
    const res = await runTool('apply_patch', { patch }, ctx());
    assert.match(res, /b\.txt.*has not been read|has not been read.*b\.txt/s);
    assert.equal(await get('a.txt'), 'one\n');
    assert.equal(await get('b.txt'), 'two\n');
  });

  it('keeps the old no-guard behaviour when requireReads is off', async () => {
    await put('a.txt', 'old\n');
    const res = await runTool(
      'edit_file',
      { path: 'a.txt', old_string: 'old', new_string: 'new' },
      ctx({ requireReads: false }),
    );
    assert.match(res, /Edited a\.txt/);
    assert.equal(await get('a.txt'), 'new\n');
  });
});
