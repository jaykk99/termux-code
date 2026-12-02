/**
 * Tests for lib/safe-path.mjs — the workspace path safety shared by the
 * core tools and the frontier tools. A lexical containment check alone
 * lets a symlink inside the workspace be followed out of it, so
 * resolveSafe() refuses any symlink below the root, and the no-follow
 * open helpers refuse a link swapped in after the check (ELOOP).
 * Run: node --test tests/safe-path.test.mjs
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveSafe, readFileNoFollow, readBufferNoFollow, writeFileNoFollow } from '../lib/safe-path.mjs';

let root;
let outside;

before(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-safepath-'));
  outside = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-safepath-out-'));
  await fs.writeFile(path.join(outside, 'secret.txt'), 'TOPSECRET\n');
  await fs.writeFile(path.join(root, 'real.txt'), 'hello\n');
  await fs.symlink(path.join(outside, 'secret.txt'), path.join(root, 'link.txt'));
  await fs.symlink(outside, path.join(root, 'linkdir'));
});

after(async () => {
  await fs.rm(root, { recursive: true, force: true });
  await fs.rm(outside, { recursive: true, force: true });
});

describe('resolveSafe', () => {
  it('resolves a normal file and a not-yet-created tail', async () => {
    assert.equal(await resolveSafe(root, 'real.txt'), path.join(root, 'real.txt'));
    assert.equal(await resolveSafe(root, 'new/nested.txt'), path.join(root, 'new', 'nested.txt'));
    assert.equal(await resolveSafe(root, '.'), root);
  });

  it('still refuses a lexical escape', async () => {
    await assert.rejects(() => resolveSafe(root, '../outside.txt'), /outside the workspace/);
    await assert.rejects(() => resolveSafe(root, '/etc/passwd'), /outside the workspace/);
  });

  it('refuses a file symlink and a symlinked directory', async () => {
    await assert.rejects(() => resolveSafe(root, 'link.txt'), /symlink/);
    await assert.rejects(() => resolveSafe(root, 'linkdir/secret.txt'), /symlink/);
  });

  it('refuses a symlink in a middle component', async () => {
    await fs.mkdir(path.join(root, 'sub'), { recursive: true });
    await fs.symlink(outside, path.join(root, 'sub', 'hop'));
    await assert.rejects(() => resolveSafe(root, 'sub/hop/secret.txt'), /symlink/);
  });
});

describe('no-follow open helpers', () => {
  it('round-trips a normal file and refuses a symlink with ELOOP', async () => {
    assert.equal(await readFileNoFollow(path.join(root, 'real.txt')), 'hello\n');
    await assert.rejects(() => readFileNoFollow(path.join(root, 'link.txt')), /ELOOP/);
    assert.equal((await readBufferNoFollow(path.join(root, 'real.txt'))).toString('utf8'), 'hello\n');
    await assert.rejects(() => readBufferNoFollow(path.join(root, 'link.txt')), /ELOOP/);
    await writeFileNoFollow(path.join(root, 'out.txt'), 'written\n');
    assert.equal(await fs.readFile(path.join(root, 'out.txt'), 'utf8'), 'written\n');
    await assert.rejects(() => writeFileNoFollow(path.join(root, 'link.txt'), 'PWNED\n'), /ELOOP/);
    assert.equal(await fs.readFile(path.join(outside, 'secret.txt'), 'utf8'), 'TOPSECRET\n');
  });
});
