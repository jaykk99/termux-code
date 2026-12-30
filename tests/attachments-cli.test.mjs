import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { preparePromptAttachments, userContentWithAttachments } from '../bin/termux-code.mjs';
import { renderAttachmentList, renderPdfPages } from '../lib/attachments.mjs';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lK3Q6wAAAABJRU5ErkJggg==',
  'base64'
);

test('an @image becomes an OpenAI image content block', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-attach-cli-'));
  try {
    await fs.writeFile(path.join(root, 'shot.png'), PNG);
    const session = [];
    const out = await preparePromptAttachments('@shot.png explain the layout', root, { auth: 'none', provider: 'test' }, session);
    assert.equal(out.prompt, 'explain the layout');
    assert.equal(out.attachments.length, 1);
    assert.equal(session.length, 1);
    assert.ok(Array.isArray(out.content));
    assert.equal(out.content[0].type, 'text');
    assert.equal(out.content[1].type, 'image_url');
    assert.match(out.content[1].image_url.url, /^data:image\/png;base64,/);
    assert.match(renderAttachmentList(session), /shot\.png/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('a bare image path also attaches; a text-only message stays a string', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-attach-cli-'));
  try {
    await fs.writeFile(path.join(root, 'screen.png'), PNG);
    const out = await preparePromptAttachments('look at screen.png', root, { auth: 'none' }, []);
    assert.equal(out.attachments.length, 1);
    assert.ok(Array.isArray(out.content));
    assert.equal(typeof userContentWithAttachments({ auth: 'none' }, 'plain text', []), 'string');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('a scanned PDF without a rasteriser fails with the exact remedy', async () => {
  await assert.rejects(
    renderPdfPages('/tmp/scan.pdf', { run: async () => { const err = new Error('spawn pdftoppm ENOENT'); err.code = 'ENOENT'; throw err; } }),
    /pdftoppm|poppler/i
  );
});

test('an absolute drag-in path attaches even though it starts with a slash', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-attach-cli-'));
  try {
    const file = path.join(root, 'screen.png');
    await fs.writeFile(file, PNG);
    const out = await preparePromptAttachments(`look at ${file}`, root, { auth: 'none' }, []);
    assert.equal(out.attachments.length, 1);
    assert.ok(Array.isArray(out.content));
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('a missing explicit image fails clearly instead of being skipped', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tc-attach-cli-'));
  try {
    await assert.rejects(
      preparePromptAttachments('@missing.png what is this', root, { auth: 'none' }, []),
      /Attachment not found|Could not attach/
    );
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
