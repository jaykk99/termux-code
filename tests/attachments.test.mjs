import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  sniffImage, sniffPdf, imageDimensions, prepareImage, imageContentBlock,
  extractPdfText, loadAttachment, attachPromptFiles, renderAttachmentList,
  encodePng, decodePng,
} from '../lib/attachments.mjs';

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  // A tiny independent CRC so fixtures do not share the module's codec.
  let crc = 0xffffffff;
  for (const byte of body) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, body.length + 4);
  return out;
}

function makePng(w, h, fill) {
  const rgba = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    if (fill === 'random') {
      rgba[i * 4] = (i * 37 + (i >> 8) * 53) & 0xff;
      rgba[i * 4 + 1] = (i * 71 + (i >> 5) * 11) & 0xff;
      rgba[i * 4 + 2] = (i * 13 + (i >> 3) * 97) & 0xff;
      rgba[i * 4 + 3] = 255;
    } else {
      rgba[i * 4] = 20; rgba[i * 4 + 1] = 120; rgba[i * 4 + 2] = 220; rgba[i * 4 + 3] = 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

function makePdf(pages) {
  const objects = [];
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  const kids = pages.map((_, i) => `${3 + i * 2} 0 R`).join(' ');
  objects[2] = `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`;
  pages.forEach((text, i) => {
    const pageNum = 3 + i * 2;
    const contentNum = pageNum + 1;
    objects[pageNum] = `<< /Type /Page /Parent 2 0 R /Contents ${contentNum} 0 R >>`;
    const content = text === null ? 'BT ET' : `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
    objects[contentNum] = `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
  });
  let out = '%PDF-1.4\n';
  for (let i = 1; i < objects.length; i++) out += `${i} 0 obj\n${objects[i]}\nendobj\n`;
  return Buffer.from(out + 'trailer << /Root 1 0 R >>\n%%EOF\n', 'latin1');
}

async function tmp() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'tc-attach-'));
}

test('sniffs real images and rejects a renamed non-image', () => {
  const png = makePng(4, 3, 'solid');
  assert.equal(sniffImage(png).format, 'png');
  assert.deepEqual(imageDimensions(png), { width: 4, height: 3 });
  assert.equal(sniffImage(Buffer.from('not an image at all')), null);
  assert.equal(sniffPdf(Buffer.from('%PDF-1.7\n...')), true);
});

test('keeps a small image byte-for-byte and builds an OpenAI block', () => {
  const png = makePng(20, 10, 'solid');
  const prepared = prepareImage(png, { name: 'small.png' });
  assert.equal(prepared.original, true);
  assert.equal(prepared.downscaled, false);
  assert.equal(prepared.data.equals(png), true);
  const block = imageContentBlock(prepared);
  assert.equal(block.type, 'image_url');
  assert.match(block.image_url.url, /^data:image\/png;base64,/);
});

test('downscales an oversized PNG and re-encodes a decodable image', () => {
  const png = makePng(1700, 900, 'random');
  const prepared = prepareImage(png, { name: 'large.png' });
  assert.equal(prepared.downscaled, true);
  assert.ok(prepared.width <= 1568);
  assert.ok(prepared.height <= 1568);
  assert.equal(sniffImage(prepared.data).format, 'png');
  const back = decodePng(prepared.data);
  assert.equal(back.width, prepared.width);
  assert.equal(back.height, prepared.height);
});

test('loads @path and bare paths from a prompt and removes them from the text', async () => {
  const root = await tmp();
  try {
    await fs.writeFile(path.join(root, 'one.png'), makePng(12, 8, 'solid'));
    await fs.writeFile(path.join(root, 'two.png'), makePng(10, 10, 'solid'));
    const result = await attachPromptFiles('look at @one.png and two.png please', root);
    assert.equal(result.attachments.length, 2);
    assert.equal(result.prompt, 'look at and please');
    assert.deepEqual(result.attachments.map((a) => a.name).sort(), ['one.png', 'two.png']);
    assert.match(renderAttachmentList(result.attachments), /one\.png/);
    const textMention = await attachPromptFiles('read @README.md next', root);
    assert.equal(textMention.attachments.length, 0);
    assert.equal(textMention.prompt, 'read @README.md next');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('a renamed non-image fails loudly instead of being skipped', async () => {
  const root = await tmp();
  try {
    await fs.writeFile(path.join(root, 'renamed.png'), 'plain text pretending to be a png');
    await assert.rejects(loadAttachment('renamed.png', root), /Unsupported attachment.*Magic bytes are not/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('extracts PDF text per page with markers', async () => {
  const root = await tmp();
  try {
    const pdf = makePdf(['Hello first page', 'Second page text']);
    await fs.writeFile(path.join(root, 'doc.pdf'), pdf);
    const attachment = await loadAttachment('doc.pdf', root);
    assert.equal(attachment.kind, 'pdf');
    assert.equal(attachment.pageCount, 2);
    assert.match(attachment.text, /--- page 1 ---\nHello first page/);
    assert.match(attachment.text, /--- page 2 ---\nSecond page text/);
    assert.equal(attachment.scanned, false);
    assert.equal(attachment.route, 'pdf-text');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('reports a scanned PDF with no text layer', async () => {
  const root = await tmp();
  try {
    await fs.writeFile(path.join(root, 'scan.pdf'), makePdf([null]));
    const attachment = await loadAttachment('scan.pdf', root);
    assert.equal(attachment.scanned, true);
    assert.equal(attachment.route, 'scanned-pdf');
    assert.match(attachment.reason, /scanned|text layer/i);
    assert.match(attachment.text, /--- page 1 ---/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
