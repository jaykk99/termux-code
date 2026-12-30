import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  parseShellPrompt,
  parseFileMention,
  expandFileMention,
  fileCompletions,
  completeFileMention,
} from '../lib/prompt-input.mjs';

test('parses ! shell prompts and @ file mentions', () => {
  assert.equal(parseShellPrompt('!git status'), 'git status');
  assert.equal(parseShellPrompt('  ! echo hi  '), 'echo hi');
  assert.equal(parseShellPrompt('git status'), null);
  assert.deepEqual(parseFileMention('@src/app.js explain this'), { path: 'src/app.js', rest: 'explain this' });
  assert.deepEqual(parseFileMention('@README.md'), { path: 'README.md', rest: '' });
  assert.equal(parseFileMention('see @README.md'), null);
});

test('expands a safe file mention and truncates huge files', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-mention-'));
  try {
    await fs.mkdir(path.join(root, 'src'));
    await fs.writeFile(path.join(root, 'src/app.js'), 'export const answer = 42;\n');
    await fs.writeFile(path.join(root, 'big.txt'), 'x'.repeat(100));
    const out = await expandFileMention('@src/app.js explain', root);
    assert.match(out.prompt, /File: src\/app\.js/);
    assert.match(out.prompt, /export const answer = 42/);
    assert.match(out.prompt, /explain/);
    const cut = await expandFileMention('@big.txt', root, { maxChars: 10 });
    assert.equal(cut.truncated, true);
    assert.match(cut.prompt, /truncated/);
    await assert.rejects(expandFileMention('@../outside.txt', root), /outside the workspace/);
    await assert.rejects(expandFileMention('@src', root), /not a file/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('completes @ paths against the repo without walking ignored dirs', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-complete-'));
  try {
    await fs.mkdir(path.join(root, 'src'));
    await fs.mkdir(path.join(root, 'node_modules', 'pkg'), { recursive: true });
    await fs.writeFile(path.join(root, 'src/app.js'), '');
    await fs.writeFile(path.join(root, 'src/atlas.js'), '');
    await fs.writeFile(path.join(root, 'node_modules/pkg/index.js'), '');
    assert.deepEqual(fileCompletions('src/a', root), ['src/app.js', 'src/atlas.js']);
    assert.ok(!fileCompletions('', root).some((p) => p.includes('node_modules')));
    const one = completeFileMention('@src/app', 8, root);
    assert.equal(one.text, '@src/app.js ');
    assert.equal(one.cursor, one.text.length);
    const common = completeFileMention('@src/a', 6, root);
    assert.equal(common.text, '@src/a');
    assert.equal(common.matches.length, 2);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
