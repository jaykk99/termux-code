/**
 * Prompt attachments: images and PDFs, without a native dependency.
 *
 * Images are sniffed by magic bytes, not by extension, and small ones are sent
 * byte-for-byte. A large PNG is decoded, bilinearly downscaled and re-encoded
 * with node:zlib; formats without a pure-JS decoder fail with a clear message
 * instead of being sent over the provider limit. PDFs get a simple object and
 * content-stream reader, page markers, and an explicit `scanned` signal when
 * there is no text layer (rasterising belongs to the caller).
 */

import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolveSafe } from './safe-path.mjs';

const execFileP = promisify(execFile);

export const IMAGE_MAX_BYTES = Math.floor(1.5 * 1024 * 1024);
export const IMAGE_MAX_EDGE = 1568;
export const PDF_MAX_BYTES = 32 * 1024 * 1024;

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp']);
const PDF_EXT = new Set(['.pdf']);

export const IMAGE_MIME = Object.freeze({
  png: 'image/png',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
});

export const IMAGE_EXTENSIONS = Object.freeze([...IMAGE_EXT]);
export const PDF_EXTENSIONS = Object.freeze([...PDF_EXT]);

function asBuffer(value) {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value);
  throw new Error('Attachment bytes must be a Buffer or Uint8Array.');
}

/** Identify an image by its magic bytes. Returns null for anything else. */
export function sniffImage(bytes) {
  const b = asBuffer(bytes);
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { format: 'png', mime: IMAGE_MIME.png, ext: '.png' };
  }
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    return { format: 'jpeg', mime: IMAGE_MIME.jpeg, ext: '.jpg' };
  }
  if (b.length >= 6) {
    const head = b.subarray(0, 6).toString('ascii');
    if (head === 'GIF87a' || head === 'GIF89a') return { format: 'gif', mime: IMAGE_MIME.gif, ext: '.gif' };
  }
  if (b.length >= 12 && b.subarray(0, 4).toString('ascii') === 'RIFF' && b.subarray(8, 12).toString('ascii') === 'WEBP') {
    return { format: 'webp', mime: IMAGE_MIME.webp, ext: '.webp' };
  }
  return null;
}

/** True when the bytes start with a PDF header (the spec allows a short prefix). */
export function sniffPdf(bytes) {
  const b = asBuffer(bytes);
  return b.subarray(0, Math.min(b.length, 1024)).includes(Buffer.from('%PDF-'));
}

export function extensionKind(file) {
  const ext = path.extname(String(file || '')).toLowerCase();
  if (IMAGE_EXT.has(ext)) return 'image';
  if (PDF_EXT.has(ext)) return 'pdf';
  return null;
}

/* ------------------------------- dimensions ------------------------------- */

function pngDimensions(b) {
  if (b.length < 24 || b.subarray(12, 16).toString('ascii') !== 'IHDR') {
    throw new Error('PNG is missing its IHDR header.');
  }
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
}

function gifDimensions(b) {
  if (b.length < 10) throw new Error('GIF is truncated.');
  return { width: b.readUInt16LE(6), height: b.readUInt16LE(8) };
}

function webpDimensions(b) {
  if (b.length < 30) throw new Error('WebP is truncated.');
  const chunk = b.subarray(12, 16).toString('ascii');
  if (chunk === 'VP8X') {
    return { width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3) };
  }
  if (chunk === 'VP8 ') {
    return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
  }
  if (chunk === 'VP8L') {
    const bits = b.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  throw new Error('Unsupported WebP chunk; cannot read its dimensions.');
}

function jpegDimensions(b) {
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) { i += 1; continue; }
    let marker = b[i + 1];
    while (marker === 0xff) { i += 1; marker = b[i + 1]; }
    i += 2;
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (i + 2 > b.length) break;
    const len = b.readUInt16BE(i);
    if (len < 2 || i + len > b.length) break;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { width: b.readUInt16BE(i + 5), height: b.readUInt16BE(i + 3) };
    }
    i += len;
  }
  throw new Error('JPEG has no SOF frame; cannot read its dimensions.');
}

export function imageDimensions(bytes, format = null) {
  const b = asBuffer(bytes);
  const kind = format || sniffImage(b)?.format;
  if (!kind) throw new Error('Not a supported image (magic bytes did not match PNG, JPEG, GIF or WebP).');
  if (kind === 'png') return pngDimensions(b);
  if (kind === 'gif') return gifDimensions(b);
  if (kind === 'webp') return webpDimensions(b);
  return jpegDimensions(b);
}

/* -------------------------------- PNG codec ------------------------------- */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const name = Buffer.from(type, 'ascii');
  const body = Buffer.concat([name, data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/**
 * Decode a non-interlaced 8-bit PNG into RGBA. Palette, grey, RGB and alpha
 * variants are supported; 16-bit or interlaced files get a clear error.
 */
export function decodePng(bytes) {
  const b = asBuffer(bytes);
  if (sniffImage(b)?.format !== 'png') throw new Error('Not a PNG file.');
  let i = 8;
  let ihdr = null;
  let palette = null;
  let transparency = null;
  const idat = [];
  while (i + 12 <= b.length) {
    const len = b.readUInt32BE(i);
    const type = b.subarray(i + 4, i + 8).toString('ascii');
    const data = b.subarray(i + 8, i + 8 + len);
    if (i + 12 + len > b.length) throw new Error('PNG chunk extends past the end of the file.');
    if (type === 'IHDR') {
      ihdr = {
        width: data.readUInt32BE(0), height: data.readUInt32BE(4),
        bitDepth: data[8], colorType: data[9], compression: data[10],
        filter: data[11], interlace: data[12],
      };
    } else if (type === 'PLTE') palette = Buffer.from(data);
    else if (type === 'tRNS') transparency = Buffer.from(data);
    else if (type === 'IDAT') idat.push(Buffer.from(data));
    else if (type === 'IEND') break;
    i += 12 + len;
  }
  if (!ihdr) throw new Error('PNG is missing IHDR.');
  if (ihdr.interlace !== 0) throw new Error('Interlaced PNGs cannot be downscaled without a full decoder; re-save it as non-interlaced.');
  if (ihdr.bitDepth !== 8) throw new Error(`PNG bit depth ${ihdr.bitDepth} is not supported for downscaling; use an 8-bit PNG.`);
  if (![0, 2, 3, 4, 6].includes(ihdr.colorType)) throw new Error(`PNG colour type ${ihdr.colorType} is not supported.`);
  if (!idat.length) throw new Error('PNG has no image data.');
  let raw;
  try {
    raw = zlib.inflateSync(Buffer.concat(idat));
  } catch (err) {
    throw new Error(`PNG image data could not be inflated: ${err.message}`);
  }
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ihdr.colorType];
  const stride = ihdr.width * channels;
  const expected = (stride + 1) * ihdr.height;
  if (raw.length < expected) throw new Error('PNG image data is truncated.');
  const out = Buffer.alloc(ihdr.width * ihdr.height * 4);
  let prev = Buffer.alloc(stride);
  let pos = 0;
  for (let y = 0; y < ihdr.height; y++) {
    const filter = raw[pos++];
    const row = Buffer.from(raw.subarray(pos, pos + stride));
    pos += stride;
    const bpp = channels;
    for (let x = 0; x < stride; x++) {
      const left = x >= bpp ? row[x - bpp] : 0;
      const up = prev[x] || 0;
      const upLeft = x >= bpp ? prev[x - bpp] || 0 : 0;
      if (filter === 1) row[x] = (row[x] + left) & 0xff;
      else if (filter === 2) row[x] = (row[x] + up) & 0xff;
      else if (filter === 3) row[x] = (row[x] + ((left + up) >> 1)) & 0xff;
      else if (filter === 4) row[x] = (row[x] + paeth(left, up, upLeft)) & 0xff;
      else if (filter !== 0) throw new Error(`PNG uses unknown filter ${filter}.`);
    }
    for (let x = 0; x < ihdr.width; x++) {
      const d = (y * ihdr.width + x) * 4;
      if (ihdr.colorType === 6) {
        out[d] = row[x * 4]; out[d + 1] = row[x * 4 + 1]; out[d + 2] = row[x * 4 + 2]; out[d + 3] = row[x * 4 + 3];
      } else if (ihdr.colorType === 2) {
        out[d] = row[x * 3]; out[d + 1] = row[x * 3 + 1]; out[d + 2] = row[x * 3 + 2]; out[d + 3] = 255;
      } else if (ihdr.colorType === 0) {
        out[d] = out[d + 1] = out[d + 2] = row[x]; out[d + 3] = 255;
      } else if (ihdr.colorType === 4) {
        out[d] = out[d + 1] = out[d + 2] = row[x * 2]; out[d + 3] = row[x * 2 + 1];
      } else {
        if (!palette) throw new Error('Palette PNG has no PLTE chunk.');
        const p = row[x] * 3;
        out[d] = palette[p] || 0; out[d + 1] = palette[p + 1] || 0; out[d + 2] = palette[p + 2] || 0;
        out[d + 3] = transparency ? (transparency[row[x]] ?? 255) : 255;
      }
    }
    prev = row;
  }
  return { width: ihdr.width, height: ihdr.height, data: out, colorType: ihdr.colorType };
}

/** Encode RGBA pixels as an 8-bit PNG. */
export function encodePng({ width, height, data }) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error('PNG dimensions must be positive integers.');
  }
  if (data.length < width * height * 4) throw new Error('RGBA buffer is smaller than the image.');
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    data.copy?.(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
    if (!data.copy) Buffer.from(data.buffer || data).copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Bilinear RGBA resize. */
export function resizeRgba({ width, height, data }, targetW, targetH) {
  if (targetW === width && targetH === height) return { width, height, data: Buffer.from(data) };
  const out = Buffer.alloc(targetW * targetH * 4);
  const xRatio = targetW > 1 ? (width - 1) / (targetW - 1) : 0;
  const yRatio = targetH > 1 ? (height - 1) / (targetH - 1) : 0;
  for (let y = 0; y < targetH; y++) {
    const sy = y * yRatio;
    const y0 = Math.floor(sy);
    const y1 = Math.min(height - 1, y0 + 1);
    const fy = sy - y0;
    for (let x = 0; x < targetW; x++) {
      const sx = x * xRatio;
      const x0 = Math.floor(sx);
      const x1 = Math.min(width - 1, x0 + 1);
      const fx = sx - x0;
      for (let c = 0; c < 4; c++) {
        const a = data[(y0 * width + x0) * 4 + c];
        const b = data[(y0 * width + x1) * 4 + c];
        const d = data[(y1 * width + x0) * 4 + c];
        const e = data[(y1 * width + x1) * 4 + c];
        const top = a + (b - a) * fx;
        const bottom = d + (e - d) * fx;
        out[(y * targetW + x) * 4 + c] = Math.round(top + (bottom - top) * fy);
      }
    }
  }
  return { width: targetW, height: targetH, data: out };
}

function scaledSize(width, height, maxEdge) {
  const long = Math.max(width, height);
  if (long <= maxEdge) return { width, height };
  const scale = maxEdge / long;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/**
 * Prepare an image for a provider. Small, already-safe images are returned
 * untouched. Large PNGs are decoded and re-encoded; other large formats get a
 * clear decoder-unavailable error rather than silently exceeding the limit.
 */
export function prepareImage(bytes, { name = 'image', maxBytes = IMAGE_MAX_BYTES, maxEdge = IMAGE_MAX_EDGE } = {}) {
  const b = asBuffer(bytes);
  const kind = sniffImage(b);
  if (!kind) throw new Error(`${name} is not a supported image (magic bytes did not match PNG, JPEG, GIF or WebP).`);
  const dimensions = imageDimensions(b, kind.format);
  const tooBig = b.length > maxBytes;
  const tooWide = Math.max(dimensions.width, dimensions.height) > maxEdge;
  if (!tooBig && !tooWide) {
    return {
      format: kind.format, mime: kind.mime, bytes: b.length,
      width: dimensions.width, height: dimensions.height,
      data: b, downscaled: false, original: true,
    };
  }
  if (kind.format !== 'png') {
    throw new Error(
      `${name} is ${dimensions.width}x${dimensions.height}, ${Math.round(b.length / 1024)} KB; ` +
      `${kind.format.toUpperCase()} downscaling needs a decoder that is unavailable. ` +
      `Shrink it below ${maxEdge}px on the long edge and ${Math.round(maxBytes / 1024)} KB, or re-save it as PNG.`
    );
  }
  let decoded;
  try {
    decoded = decodePng(b);
  } catch (err) {
    throw new Error(`${name} is too large and could not be downscaled: ${err.message}`);
  }
  let target = scaledSize(decoded.width, decoded.height, maxEdge);
  let output = null;
  for (let attempt = 0; attempt < 6; attempt++) {
    const resized = resizeRgba(decoded, target.width, target.height);
    output = encodePng(resized);
    if (output.length <= maxBytes) break;
    if (target.width <= 64 || target.height <= 64) break;
    target = scaledSize(target.width, target.height, Math.max(64, Math.round(Math.max(target.width, target.height) * 0.8)));
  }
  if (!output || output.length > maxBytes) {
    throw new Error(`${name} could not be compressed below ${Math.round(maxBytes / 1024)} KB even after downscaling.`);
  }
  return {
    format: 'png', mime: IMAGE_MIME.png, bytes: output.length,
    width: target.width, height: target.height,
    data: output, downscaled: true, original: false,
    sourceWidth: decoded.width, sourceHeight: decoded.height,
  };
}

/** OpenAI-shaped image content block. */
export function imageContentBlock(image) {
  if (!image?.data) throw new Error('imageContentBlock needs prepared image data.');
  const mime = image.mime || IMAGE_MIME[image.format] || 'image/png';
  return {
    type: 'image_url',
    image_url: { url: `data:${mime};base64,${Buffer.from(image.data).toString('base64')}` },
  };
}

/* -------------------------------- PDF text -------------------------------- */

function pdfObjects(buf) {
  const text = buf.toString('latin1');
  const objects = new Map();
  const re = /(\d+)\s+(\d+)\s+obj\b/g;
  let m;
  while ((m = re.exec(text))) {
    const num = Number(m[1]);
    const start = m.index + m[0].length;
    const end = text.indexOf('endobj', start);
    if (end < 0) break;
    const body = text.slice(start, end);
    const streamMark = body.search(/stream\r?\n/);
    let stream = null;
    if (streamMark >= 0) {
      const dataStart = start + streamMark + body.slice(streamMark).match(/^stream\r?\n/)[0].length;
      const dataEnd = text.indexOf('endstream', dataStart);
      if (dataEnd >= 0) {
        stream = buf.subarray(dataStart, dataEnd);
        const dict = body.slice(0, streamMark);
        objects.set(num, { num, body: dict, stream, raw: body });
      }
    }
    if (!objects.has(num)) objects.set(num, { num, body, stream, raw: body });
    re.lastIndex = end + 'endobj'.length;
  }
  return { objects, text };
}

function decodePdfStream(obj) {
  if (!obj?.stream) return '';
  let data = obj.stream;
  if (/\/FlateDecode\b/.test(obj.body)) {
    try {
      data = zlib.inflateSync(data);
    } catch {
      try {
        data = zlib.inflateRawSync(data);
      } catch {
        return '';
      }
    }
  } else if (/\/ASCIIHexDecode\b/.test(obj.body)) {
    const hex = data.toString('ascii').replace(/\s+/g, '').replace(/>$/, '');
    try { data = Buffer.from(hex, 'hex'); } catch { return ''; }
  }
  return data.toString('latin1');
}

function pdfStringLiterals(segment) {
  const out = [];
  let i = 0;
  while (i < segment.length) {
    if (segment[i] !== '(') { i += 1; continue; }
    let depth = 1;
    let value = '';
    i += 1;
    while (i < segment.length && depth > 0) {
      const ch = segment[i++];
      if (ch === '\\') {
        const next = segment[i++];
        if (next === 'n') value += '\n';
        else if (next === 'r') value += '\r';
        else if (next === 't') value += '\t';
        else if (next === 'b') value += '\b';
        else if (next === 'f') value += '\f';
        else if (next === '\\' || next === '(' || next === ')') value += next;
        else if (/[0-7]/.test(next || '')) {
          let oct = next;
          while (oct.length < 3 && /[0-7]/.test(segment[i] || '')) oct += segment[i++];
          value += String.fromCharCode(parseInt(oct, 8));
        } else value += next || '';
      } else if (ch === '(') { depth += 1; value += ch; }
      else if (ch === ')') { depth -= 1; if (depth > 0) value += ch; }
      else value += ch;
    }
    out.push(value);
  }
  return out;
}

function parsePdfContentText(content) {
  const tokens = [];
  let last = 0;
  // Capture the operands immediately before the text operators.
  const re = /(\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]+>|\[[^\]]*\])\s*(Tj|TJ|'|")/g;
  let m;
  while ((m = re.exec(content))) {
    const operand = m[1];
    const op = m[2];
    if (op === 'Tj' || op === "'" || op === '"') {
      const strings = pdfStringLiterals(operand);
      if (strings.length) tokens.push(strings.join(''));
    } else {
      const strings = pdfStringLiterals(operand);
      if (strings.length) tokens.push(strings.join(''));
    }
    if (op === "'" || op === '"') tokens.push('\n');
    last = re.lastIndex;
  }
  // Hex strings used with Tj/TJ.
  const hexRe = /<([0-9A-Fa-f\s]+)>\s*(?:Tj|TJ)/g;
  while ((m = hexRe.exec(content))) {
    const hex = m[1].replace(/\s+/g, '');
    if (hex.length % 2) continue;
    let value = Buffer.from(hex, 'hex').toString('utf8');
    if (value.includes('\u0000')) value = Buffer.from(hex, 'hex').toString('utf16le').replace(/\u0000/g, '');
    if (value.trim()) tokens.push(value);
  }
  // T* and TD/Td start a new visual line in most generated PDFs.
  const withBreaks = content.replace(/\bT\*\b|\bTD\b|\bTd\b/g, '\n');
  const breakCount = (withBreaks.match(/\n/g) || []).length;
  let text = tokens.join(' ').replace(/[ \t]+/g, ' ').replace(/ ?\n ?/g, '\n').trim();
  if (!text && breakCount > 0) text = tokens.join(' ');
  return text;
}

function pageRefs(body) {
  const refs = [];
  const array = body.match(/\/Contents\s*\[([\s\S]*?)\]/);
  if (array) {
    const re = /(\d+)\s+\d+\s+R/g;
    let m;
    while ((m = re.exec(array[1]))) refs.push(Number(m[1]));
  } else {
    const one = body.match(/\/Contents\s+(\d+)\s+\d+\s+R/);
    if (one) refs.push(Number(one[1]));
  }
  return refs;
}

/**
 * Extract text per page. Supports uncompressed and FlateDecode content
 * streams. Returns `scanned: true` when no page has a usable text layer.
 */
export function extractPdfText(bytes) {
  const b = asBuffer(bytes);
  if (!sniffPdf(b)) throw new Error('Not a PDF (missing %PDF- header).');
  const { objects } = pdfObjects(b);
  const pages = [];
  const seen = new Set();
  const addPage = (num) => {
    if (!seen.has(num)) { seen.add(num); pages.push(num); }
  };
  const catalog = [...objects.values()].find((o) => /\/Type\s*\/Catalog\b/.test(o.body));
  const rootPages = catalog?.body.match(/\/Pages\s+(\d+)\s+\d+\s+R/);
  const walk = (num, depth = 0) => {
    if (depth > 64) return;
    const obj = objects.get(num);
    if (!obj) return;
    if (/\/Type\s*\/Page\b(?!s)/.test(obj.body)) { addPage(num); return; }
    const kids = obj.body.match(/\/Kids\s*\[([\s\S]*?)\]/);
    if (!kids) return;
    const re = /(\d+)\s+\d+\s+R/g;
    let m;
    while ((m = re.exec(kids[1]))) walk(Number(m[1]), depth + 1);
  };
  if (rootPages) walk(Number(rootPages[1]));
  if (!pages.length) {
    for (const obj of objects.values()) {
      if (/\/Type\s*\/Page\b(?!s)/.test(obj.body)) addPage(obj.num);
    }
  }
  const pageTexts = pages.map((num, index) => {
    const obj = objects.get(num);
    const chunks = [];
    for (const ref of pageRefs(obj?.body || '')) {
      const contentObj = objects.get(ref);
      const text = decodePdfStream(contentObj);
      if (text) chunks.push(text);
    }
    if (!chunks.length && obj?.stream) chunks.push(decodePdfStream(obj));
    let text = chunks.map(parsePdfContentText).filter(Boolean).join('\n').trim();
    if (text) text = text.replace(/\u0000/g, '').replace(/\r\n?/g, '\n');
    return { number: index + 1, object: num, text };
  });
  const usable = pageTexts.filter((p) => p.text.length >= 3);
  const text = pageTexts.map((p) => `--- page ${p.number} ---\n${p.text || '(no text layer on this page)'}`).join('\n\n');
  return {
    pages: pageTexts,
    pageCount: pageTexts.length,
    text,
    scanned: usable.length === 0,
    route: usable.length === 0 ? 'scanned-pdf' : 'pdf-text',
    reason: usable.length === 0
      ? 'No usable PDF text layer was found; this looks like a scanned/image-only PDF.'
      : null,
  };
}

/**
 * Optional scanned-PDF rasteriser. Poppler's pdftoppm is a system tool, not
 * a native Node module; when it is absent the caller gets a clear reason and
 * can still send the text-only fallback instead of silently dropping pages.
 */
export async function renderPdfPages(file, { maxPages = 8, run = execFileP } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'termux-code-pdf-'));
  const prefix = path.join(dir, 'page');
  try {
    await run('pdftoppm', ['-png', '-r', '120', '-f', '1', '-l', String(maxPages), file, prefix], { timeout: 60_000 });
    const names = (await fs.readdir(dir)).filter((n) => n.endsWith('.png')).sort();
    if (!names.length) throw new Error('pdftoppm produced no images');
    const pages = [];
    for (const name of names) {
      const full = path.join(dir, name);
      const image = await loadAttachment(full, dir);
      pages.push({ ...image, name, block: imageContentBlock(image) });
    }
    return { pages, route: 'pdf-raster' };
  } catch (err) {
    const missing = err?.code === 'ENOENT' || /not found/i.test(String(err?.message));
    throw new Error(missing
      ? 'Scanned PDF: no text layer, and the optional pdftoppm rasteriser is not installed. Install poppler (pkg install -y poppler) or convert the pages to PNG.'
      : `Scanned PDF: no text layer, and rasterising failed (${err?.message || err}).`);
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/* ------------------------------ session files ----------------------------- */

/** Load one image/PDF path into an attachment object. Throws clearly. */
export async function loadAttachment(file, root = process.cwd(), opts = {}) {
  const safe = path.isAbsolute(file) ? path.resolve(file) : await resolveSafe(root, file);
  let st;
  try {
    st = await fs.stat(safe);
  } catch {
    throw new Error(`Attachment not found: ${file}`);
  }
  if (!st.isFile()) throw new Error(`Attachment is not a file: ${file}`);
  const maxFile = opts.maxFileBytes ?? PDF_MAX_BYTES;
  if (st.size > maxFile) throw new Error(`Attachment is too large: ${file} (${Math.round(st.size / 1024)} KB, limit ${Math.round(maxFile / 1024)} KB).`);
  const buffer = await fs.readFile(safe);
  const image = sniffImage(buffer);
  if (image) {
    const prepared = prepareImage(buffer, { name: file, ...opts });
    return {
      kind: 'image', path: file, absolutePath: safe, name: path.basename(file),
      mime: prepared.mime, format: prepared.format, bytes: prepared.bytes,
      width: prepared.width, height: prepared.height,
      sourceWidth: prepared.sourceWidth ?? prepared.width,
      sourceHeight: prepared.sourceHeight ?? prepared.height,
      downscaled: prepared.downscaled, original: prepared.original,
      data: prepared.data,
      block: imageContentBlock(prepared),
      summary: `${prepared.width}x${prepared.height} ${prepared.format.toUpperCase()}${prepared.downscaled ? ' (downscaled)' : ''}`,
    };
  }
  if (sniffPdf(buffer)) {
    const pdf = extractPdfText(buffer);
    return {
      kind: 'pdf', path: file, absolutePath: safe, name: path.basename(file),
      mime: 'application/pdf', bytes: buffer.length,
      pageCount: pdf.pageCount, pages: pdf.pages, text: pdf.text,
      scanned: pdf.scanned, route: pdf.route, reason: pdf.reason,
      summary: `PDF ${pdf.pageCount} page(s), ${pdf.scanned ? 'no text layer' : 'text layer'}`,
    };
  }
  throw new Error(
    `Unsupported attachment: ${file}. Magic bytes are not PNG, JPEG, GIF, WebP or PDF.`
  );
}

/** A compact plain-text list for the `/images` command. */
export function renderAttachmentList(attachments = []) {
  if (!attachments.length) return 'No images or PDFs are attached to this session. Add one with @shot.png or a path.';
  return attachments.map((a, i) => {
    const detail = a.kind === 'pdf'
      ? `PDF · ${a.pageCount} page(s) · ${a.scanned ? 'scanned, no text layer' : 'text layer'}`
      : `${a.width}x${a.height} · ${String(a.format || '').toUpperCase()} · ${Math.round(a.bytes / 1024)} KB${a.downscaled ? ` · downscaled from ${a.sourceWidth}x${a.sourceHeight}` : ''}`;
    return `${i + 1}. ${a.path || a.name} · ${detail}`;
  }).join('\n');
}

/* ------------------------------ prompt parsing ---------------------------- */

function stripTrailingPunctuation(token) {
  return token.replace(/[),.;!?]+$/, '');
}

function quotePath(value) {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/**
 * Find image/PDF references in a prompt, load them, and remove them from the
 * text. `@file` is explicit (a missing/unsupported file is an error); a bare
 * path is only consumed when it exists and sniffs as image/PDF.
 */
export async function attachPromptFiles(input, root = process.cwd(), opts = {}) {
  const prompt = String(input ?? '');
  const attachments = [];
  const pieces = [];
  let last = 0;
  const re = /(^|\s)(@?)(?:"([^"\n]+)"|'([^'\n]+)'|(\S+))/g;
  let m;
  while ((m = re.exec(prompt))) {
    const lead = m[1] || '';
    const at = m[2] === '@';
    const rawToken = m[3] || m[4] || m[5] || '';
    const token = at ? rawToken : stripTrailingPunctuation(rawToken);
    const kind = extensionKind(token);
    // A text-file @mention belongs to the normal file-mention path, not here.
    if (!kind) continue;
    let exists = false;
    try {
      const candidate = path.isAbsolute(token) ? token : path.resolve(root, token);
      const st = await fs.stat(candidate);
      exists = st.isFile();
    } catch { /* missing bare paths stay prose */ }
    if (!at && !exists) continue;
    if (at && !token) throw new Error('Attachment path after @ is empty.');
    let attachment;
    try {
      attachment = await loadAttachment(token, root, opts);
    } catch (err) {
      throw new Error(`Could not attach ${at ? '@' : ''}${token}: ${err.message}`);
    }
    const duplicate = attachments.find((a) => a.absolutePath === attachment.absolutePath);
    if (!duplicate) attachments.push(attachment);
    const start = m.index + lead.length;
    const end = start + (m[0].length - lead.length);
    pieces.push(prompt.slice(last, start));
    last = end;
    re.lastIndex = end;
  }
  pieces.push(prompt.slice(last));
  const cleaned = pieces.join('').replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  return {
    prompt: cleaned,
    attachments,
    note: attachments.length
      ? `Attached ${attachments.map((a) => a.name).join(', ')}`
      : null,
  };
}

export function escapePromptPath(value) {
  return quotePath(value);
}
