/**
 * Tests for lib/init.mjs — /init writes MEMORY.md from the project itself.
 * Run: node --test tests/init.test.mjs
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initProjectMemory } from '../lib/init.mjs';

let root;

before(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-init-'));
  await fs.mkdir(path.join(root, 'src'), { recursive: true });
  await fs.mkdir(path.join(root, 'tests'), { recursive: true });
  await fs.writeFile(
    path.join(root, 'package.json'),
    JSON.stringify({ name: 'demo-app', version: '1.2.3', main: 'src/index.js', scripts: { test: 'node --test', start: 'node src/index.js' } }, null, 2),
  );
  await fs.writeFile(path.join(root, 'README.md'), '# Demo App\n\nDoes demo things.\n');
  await fs.writeFile(path.join(root, 'src', 'index.js'), 'console.log(1);\n');
});

after(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe('initProjectMemory', () => {
  it('writes MEMORY.md from markers, scripts and layout', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-init-fresh-'));
    try {
      await fs.writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'fresh', scripts: { test: 'node --test' } }));
      await fs.writeFile(path.join(dir, 'README.md'), '# Fresh\n\nA fresh thing.\n');
      const res = await initProjectMemory(dir);
      assert.equal(res.ok, true);
      const text = await fs.readFile(path.join(dir, 'MEMORY.md'), 'utf8');
      assert.match(text, /^# fresh/m);
      assert.match(text, /A fresh thing\./);
      assert.match(text, /package\.json/);
      assert.match(text, /`test`: `node --test`/);
      assert.match(text, /## Layout/);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('refuses to overwrite an existing MEMORY.md unless forced', async () => {
    const res = await initProjectMemory(root);
    assert.equal(res.ok, true);
    assert.match(await fs.readFile(path.join(root, 'MEMORY.md'), 'utf8'), /^# demo-app/m);
    await fs.writeFile(path.join(root, 'MEMORY.md'), 'MY NOTES\n');
    const again = await initProjectMemory(root);
    assert.equal(again.ok, false);
    assert.equal(again.reason, 'exists');
    assert.equal(await fs.readFile(path.join(root, 'MEMORY.md'), 'utf8'), 'MY NOTES\n');
    const forced = await initProjectMemory(root, { force: true });
    assert.equal(forced.ok, true);
    assert.match(await fs.readFile(path.join(root, 'MEMORY.md'), 'utf8'), /^# demo-app/m);
  });

  it('still works with no package.json or README', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-init-bare-'));
    try {
      const res = await initProjectMemory(dir);
      assert.equal(res.ok, true);
      const text = await fs.readFile(path.join(dir, 'MEMORY.md'), 'utf8');
      assert.match(text, new RegExp(`^# ${path.basename(dir)}`, 'm'));
      assert.match(text, /Fill this in/);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('refuses a symlinked MEMORY.md instead of following it', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-init-link-'));
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-init-link-out-'));
    try {
      const target = path.join(outside, 'memory.md');
      await fs.writeFile(target, 'outside\n');
      await fs.symlink(target, path.join(dir, 'MEMORY.md'));
      const res = await initProjectMemory(dir);
      assert.equal(res.ok, false);
      assert.match(res.reason, /symlink|ELOOP/);
      assert.equal(await fs.readFile(target, 'utf8'), 'outside\n');
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
      await fs.rm(outside, { recursive: true, force: true });
    }
  });
});
