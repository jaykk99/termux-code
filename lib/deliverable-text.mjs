/**
 * Binary deliverable text extraction for the grounding gate.
 * A money report shipped as report.pdf / ledger.xlsx / summary.docx
 * escaped scanDeliverableContents entirely: discovery skipped the
 * extension and the bin reader dropped NUL bytes. Extract the text
 * layer (PDF) or zip XML (xlsx/docx/ods) with node:zlib only, bounded,
 * never throws into the finish gate.
 */
import zlib from 'node:zlib';
import { extractPdfText } from './attachments.mjs';

export const BINARY_DELIVERABLE_RE = /\.(?:pdf|xlsx|xlsm|docx|ods|odt)$/i;
const MAX_ENTRIES = 64;
const MAX_ENTRY_BYTES = 4 * 1024 * 1024;
const MAX_TEXT = 400_000;

function zipEntries(buf) {
  // End of central directory record scan (last 64k).
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65558); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return [];
  const count = Math.min(buf.readUInt16LE(eocd + 10), MAX_ENTRIES * 4);
  let off = buf.readUInt32LE(eocd + 16);
  const out = [];
  for (let n = 0; n < count && off + 46 <= buf.length; n++) {
    if (buf.readUInt32LE(off) !== 0x02014b50) break;
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOff = buf.readUInt32LE(off + 42);
    const name = buf.subarray(off + 46, off + 46 + nameLen).toString('utf8');
    off += 46 + nameLen + extraLen + commentLen;
    if (compSize > MAX_ENTRY_BYTES * 2) continue;
    if (localOff + 30 > buf.length || buf.readUInt32LE(localOff) !== 0x04034b50) continue;
    const lName = buf.readUInt16LE(localOff + 26);
    const lExtra = buf.readUInt16LE(localOff + 28);
    const start = localOff + 30 + lName + lExtra;
    const data = buf.subarray(start, start + compSize);
    try {
      const body = method === 0 ? Buffer.from(data)
        : method === 8 ? zlib.inflateRawSync(data, { maxOutputLength: MAX_ENTRY_BYTES })
        : null;
      if (body) out.push({ name, body });
    } catch { /* corrupt entry: skip, others still scan */ }
    if (out.length >= MAX_ENTRIES) break;
  }
  return out;
}

const unescapeXml = (s) => String(s)
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
  .replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .replace(/&amp;/g, '&');

/** Text nodes + cell values from OOXML/ODF parts, one row-ish line each. */
export function zipXmlText(buf) {
  const lines = [];
  for (const { name, body } of zipEntries(buf)) {
    if (!/\.(?:xml|rels)$/i.test(name)) continue;
    if (!/(sharedStrings|worksheets\/sheet|document\.xml|content\.xml|header|footer)/i.test(name)) continue;
    const xml = body.toString('utf8');
    // Row boundaries become lines so label/figure binding sees rows.
    const rows = xml.split(/<\/(?:row|w:p|table:table-row)>/i);
    for (const row of rows) {
      const cells = [];
      for (const m of row.matchAll(/<(?:t|v|w:t|text:p|text:span)[^>]*>([^<]*)<\/(?:t|v|w:t|text:p|text:span)>/gi)) {
        const v = unescapeXml(m[1]).trim();
        if (v) cells.push(v);
      }
      // Inline strings / formula cached values without t/v wrappers.
      if (!cells.length) {
        for (const m of row.matchAll(/<is>[\s\S]*?<t[^>]*>([^<]*)<\/t>/gi)) cells.push(unescapeXml(m[1]).trim());
      }
      if (cells.length) lines.push(cells.join(' '));
      if (lines.join('\n').length > MAX_TEXT) break;
    }
  }
  return lines.join('\n').slice(0, MAX_TEXT);
}

/** Extracted text or '' when unreadable. Never throws. */
export function extractDeliverableText(file, buf) {
  try {
    if (!buf?.length) return '';
    if (/\.pdf$/i.test(file)) {
      const out = extractPdfText(buf);
      return out.scanned ? '' : String(out.text || '').slice(0, MAX_TEXT);
    }
    if (/\.(?:xlsx|xlsm|docx|ods|odt)$/i.test(file)) return zipXmlText(buf);
    return '';
  } catch { return ''; }
}
