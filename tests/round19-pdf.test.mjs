/**
 * Round 19 item 5: fetch_url reads PDFs with bounded built-in extraction.
 * All fixtures are generated here and served from a local http server.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { deflateSync } from 'node:zlib';
import * as web from '../lib/web.mjs';

function makePdf(contentOps, { flate = false, extra = '' } = {}) {
  const content = Buffer.from(contentOps, 'latin1');
  let streamDict = `<< /Length ${content.length} >>`;
  let streamBytes = content;
  if (flate) {
    streamBytes = deflateSync(content);
    streamDict = `<< /Length ${streamBytes.length} /Filter /FlateDecode >>`;
  }
  const parts = [
    Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n' +
      '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n' +
      '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>\nendobj\n', 'latin1'),
    Buffer.from(`4 0 obj\n${streamDict}\nstream\n`, 'latin1'),
    streamBytes,
    Buffer.from('\nendstream\nendobj\n5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n' +
      `${extra}trailer\n<< /Root 1 0 R >>\n%%EOF\n`, 'latin1'),
  ];
  return Buffer.concat(parts);
}

async function withServer(routes, fn) {
  const server = createServer((req, res) => {
    const route = routes[req.url];
    if (!route) { res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('not found'); return; }
    res.writeHead(route.status || 200, { 'Content-Type': route.type || 'application/pdf' });
    res.end(route.body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    return await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('round19 item5: fetch_url extracts text from an uncompressed PDF', async () => {
  const pdf = makePdf(
    'BT /F1 12 Tf 72 720 Td (Round19 PDF: invoice total is 42 dollars.) Tj '
    + '0 -14 Td [(Escaped \\(paren\\) text) -160 (and TJ works)] TJ ET',
  );
  await withServer({ '/invoice.pdf': { body: pdf, type: 'application/pdf' } }, async (base) => {
    const out = await web.fetchUrlText(`${base}/invoice.pdf`, { timeoutMs: 3000 });
    assert.match(out, /^HTTP 200 http:\/\/127\.0\.0\.1:\d+\/invoice\.pdf \(PDF text extracted\)/);
    assert.match(out, /Round19 PDF: invoice total is 42 dollars\./);
    assert.match(out, /Escaped \(paren\) text/);
    assert.match(out, /TJ works/);
    assert.doesNotMatch(out, /%PDF-|endobj|endstream/, 'raw PDF bytes are not returned as page text');
  });
});

test('round19 item5: fetch_url extracts text from a FlateDecode compressed PDF', async () => {
  const pdf = makePdf('BT /F1 12 Tf 72 700 Td (Compressed PDF text survives extraction.) Tj ET', { flate: true });
  assert.ok(pdf.includes(Buffer.from('/FlateDecode')));
  await withServer({ '/compressed.pdf': { body: pdf, type: 'application/pdf' } }, async (base) => {
    const out = await web.fetchUrlText(`${base}/compressed.pdf`, { timeoutMs: 3000 });
    assert.match(out, /Compressed PDF text survives extraction\./);
    assert.doesNotMatch(out, /%PDF-|FlateDecode/);
  });
});

test('round19 item5: PDF text output is capped by the fetch limit and extraction cap', async () => {
  const huge = 'A bounded PDF sentence with useful detail. '.repeat(7000);
  const pdf = makePdf(`BT /F1 8 Tf 20 760 Td (${huge}) Tj ET`);
  await withServer({
    '/huge.pdf': { body: pdf, type: 'application/pdf' },
    '/big.pdf': { body: makePdf(`BT /F1 8 Tf (${'Long PDF line content. '.repeat(3000)}) Tj ET`), type: 'application/pdf' },
  }, async (base) => {
    const limited = await web.fetchUrlText(`${base}/huge.pdf`, { timeoutMs: 4000, limit: 600 });
    assert.ok(limited.length < 1600, `fetch_url output must stay bounded, got ${limited.length}`);
    assert.match(limited, /\[trimmed:|\[PDF text capped|truncated/);
    assert.match(limited, /A bounded PDF sentence/);

    const parsed = web.extractPdfText(makePdf(`BT /F1 8 Tf (${huge}) Tj ET`), { maxChars: 500 });
    assert.equal(parsed.ok, true);
    assert.ok(parsed.text.length <= 600, `extract cap too large: ${parsed.text.length}`);
    assert.match(parsed.text, /\[PDF text capped at 500 chars\]/);
  });
});

test('round19 item5: unreadable PDFs and binary documents say so plainly', async () => {
  const emptyPdf = makePdf('q 1 0 0 1 0 0 cm Q');
  const encryptedPdf = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Encrypt 2 0 R >>\nendobj\ntrailer\n<< /Encrypt 2 0 R >>\n%%EOF\n', 'latin1');
  const notPdf = Buffer.from('%PDF-1.4 broken document without operators\n%%EOF\n', 'latin1');
  const binary = Buffer.from([0x00, 0x01, 0x02, 0xff, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);
  await withServer({
    '/scan.pdf': { body: emptyPdf, type: 'application/pdf' },
    '/locked.pdf': { body: encryptedPdf, type: 'application/pdf' },
    '/broken.pdf': { body: notPdf, type: 'application/pdf' },
    '/file.bin': { body: binary, type: 'application/octet-stream' },
  }, async (base) => {
    const scan = await web.fetchUrlText(`${base}/scan.pdf`, { timeoutMs: 3000 });
    assert.match(scan, /document could not be read/i);
    assert.match(scan, /no extractable text/i);
    assert.doesNotMatch(scan, /%PDF-|endobj/);

    const locked = await web.fetchUrlText(`${base}/locked.pdf`, { timeoutMs: 3000 });
    assert.match(locked, /document could not be read/i);
    assert.match(locked, /encrypted PDF/i);

    const broken = await web.fetchUrlText(`${base}/broken.pdf`, { timeoutMs: 3000 });
    assert.match(broken, /document could not be read/i);
    assert.match(broken, /not a PDF|no extractable text/i);

    const bin = await web.fetchUrlText(`${base}/file.bin`, { timeoutMs: 3000 });
    assert.match(bin, /document could not be read/i);
    assert.match(bin, /binary document/i);
    assert.doesNotMatch(bin, /\u0000|\uFFFD/);
  });
});
