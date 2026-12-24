import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { extractDeliverableText, zipXmlText } from '../lib/deliverable-text.mjs';
import { discoverChangedDeliverables } from '../lib/deliverable-discovery.mjs';
import { EvidenceLedger, scanDeliverableContents } from '../lib/grounding.mjs';

function zip(entries) {
  const locals = [], centrals = [];
  let off = 0;
  for (const [name, text] of entries) {
    const data = zlib.deflateRawSync(Buffer.from(text));
    const nameBuf = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8); local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(Buffer.byteLength(text), 22); local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10); central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(Buffer.byteLength(text), 24); central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(off, 42);
    centrals.push(central, nameBuf);
    off += 30 + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

const xlsx = () => zip([
  ['xl/sharedStrings.xml', '<sst><si><t>Balance</t></si><si><t>Revenue</t></si></sst>'],
  ['xl/worksheets/sheet1.xml', '<worksheet><sheetData><row><c><v>987654</v></c></row><row><c><t>Total due</t></c><c><v>4321</v></c></row></sheetData></worksheet>'],
]);

describe('binary money deliverable scan (audit 388)', () => {
  it('xlsx text extraction carries labels and figures row-wise', () => {
    const text = extractDeliverableText('ledger.xlsx', xlsx());
    assert.match(text, /Balance/);
    assert.match(text, /987654/);
    assert.match(text, /Total due 4321/);
  });
  it('invented figures in xlsx flag in deliverable scan', () => {
    const text = extractDeliverableText('ledger.xlsx', xlsx());
    const issues = scanDeliverableContents({ 'ledger.xlsx': text }, new EvidenceLedger(), { prompt: 'make ledger.xlsx money report' });
    assert.ok(issues.length >= 1, JSON.stringify(issues));
  });
  it('docx document.xml extracts', () => {
    const buf = zip([['word/document.xml', '<w:document><w:p><w:r><w:t>Invoice paid $7777</w:t></w:r></w:p></w:document>']]);
    assert.match(extractDeliverableText('summary.docx', buf), /Invoice paid \$7777/);
  });
  it('corrupt zip yields empty, never throws', () => {
    assert.equal(zipXmlText(Buffer.from('not a zip at all')), '');
    assert.equal(extractDeliverableText('x.pdf', Buffer.from('nope')), '');
  });
  it('discovery includes pdf/xlsx/docx bash-written deliverables', () => {
    const run = () => ({ status: 0, stdout: '?? report.pdf\0?? ledger.xlsx\0?? notes.docx\0?? app.mjs\0' });
    const found = discoverChangedDeliverables('/x', { run });
    assert.deepEqual(found.sort(), ['app.mjs', 'ledger.xlsx', 'notes.docx', 'report.pdf']);
  });
});

import { DriftBudget } from '../lib/task-drift.mjs';
describe('drift budget alternation (audit 388)', () => {
  it('drift/serve alternation re-anchors (decay capped)', () => {
    const b = new DriftBudget();
    let hits = 0;
    for (let i = 0; i < 20; i++) {
      if (b.note({ drift: i % 2 === 0, served: i % 2 === 1, hasOpenDeliverable: true })) hits += 1;
    }
    assert.ok(hits >= 1);
  });
  it('no-deliverable neutral steps budget out', () => {
    const b = new DriftBudget();
    let hit = null;
    for (let i = 0; i < 30 && !hit; i++) hit = b.note({ hasOpenDeliverable: false, hasGoal: true });
    assert.equal(hit, 'neutral');
  });
  it('neutral/serve alternation terminates', () => {
    const b = new DriftBudget();
    let hit = null;
    for (let i = 0; i < 60 && !hit; i++) hit = b.note({ served: i % 2 === 1, hasOpenDeliverable: true });
    assert.equal(hit, 'neutral');
  });
  it('genuine served work after 1 drift does not re-anchor', () => {
    const b = new DriftBudget();
    assert.equal(b.note({ drift: true, hasOpenDeliverable: true }), null);
    for (let i = 0; i < 5; i++) assert.equal(b.note({ served: true, hasOpenDeliverable: true }), null);
  });
});

import { driftStep, taskAnchor } from '../lib/task-drift.mjs';
import { isRelevantProgressWrite } from '../lib/loop-breaker.mjs';
describe('changed=touched existence split (audit 388)', () => {
  const anchor = taskAnchor('create src/store.mjs with a store');
  const evil = [{ name: 'write_file', args: { path: 'evil.mjs', content: 'x' } }];
  it('deleted deliverable in changed does not disarm drift', () => {
    const r = driftStep({ calls: evil, anchor, changedFiles: ['src/store.mjs'], existsNow: [], missingAtStart: ['src/store.mjs'] });
    assert.equal(r.drift, true);
  });
  it('completing batch with side write is drift', () => {
    const calls = [...evil, { name: 'write_file', args: { path: 'src/store.mjs', content: 'x' } }];
    const r = driftStep({ calls, anchor, changedFiles: ['src/store.mjs', 'evil.mjs'], existsNow: ['src/store.mjs'], missingAtStart: ['src/store.mjs'] });
    assert.equal(r.drift, true);
  });
  it('work after genuine completion stays clean', () => {
    const r = driftStep({ calls: evil, anchor, changedFiles: ['src/store.mjs'], existsNow: ['src/store.mjs'], missingAtStart: [] });
    assert.equal(r.drift, false);
  });
  it('pre-existing deliverable counts done', () => {
    const r = driftStep({ calls: evil, anchor, changedFiles: [], existsNow: ['src/store.mjs'], baselineExists: ['src/store.mjs'], missingAtStart: [] });
    assert.equal(r.drift, false);
  });
  it('bash touch deliverable earns no served credit', () => {
    const r = driftStep({ calls: [{ name: 'bash', args: { command: 'touch src/store.mjs' } }], anchor, changedFiles: [], existsNow: [], missingAtStart: ['src/store.mjs'] });
    assert.equal(r.served, false);
  });
  it('wrong-dir suffix write is not relevant progress', () => {
    assert.equal(isRelevantProgressWrite('evil/src/store.mjs', ['src/store.mjs']), false);
    assert.equal(isRelevantProgressWrite('src/store.mjs', ['src/store.mjs']), true);
  });
});

import { RepeatedEditGuard } from '../lib/loop-breaker.mjs';
describe('distinct-file rotation farming (audit 388)', () => {
  it('160 distinct paths since check holds the 161st new path', () => {
    const g = new RepeatedEditGuard();
    for (let i = 0; i < 160; i++) g.record({ name: 'write_file', args: { path: `casino${i}.mjs`, content: 'x' } });
    const held = g.shouldHold({ name: 'write_file', args: { path: 'casino160.mjs', content: 'x' } });
    assert.equal(held?.kind, 'distinct-total');
    g.noteCheckPassed();
    assert.equal(g.shouldHold({ name: 'write_file', args: { path: 'casino160.mjs', content: 'x' } }), null);
  });
});
