import test from 'node:test';
import assert from 'node:assert/strict';
import { createContext } from '../src/app.mjs';
import { createStockItem } from '../src/inventory.mjs';
import {
  stringifyCsv, parseCsvText, parseCsvRecords, exportCollectionCsv, importCollectionCsv,
  exportAllCsv, csvTemplate, collectionNamesForCsv,
} from '../src/csv.mjs';
import { CsvError } from '../src/errors.mjs';

test('CSV serializer quotes commas, quotes and newlines', () => {
  const text = stringifyCsv([{ name: 'Box, small', note: 'say "hi"', lines: 'a\nb' }], ['name', 'note', 'lines']);
  assert.match(text, /"Box, small"/);
  assert.match(text, /"say ""hi"""/);
  const parsed = parseCsvRecords(text);
  assert.equal(parsed.rows[0].name, 'Box, small');
  assert.equal(parsed.rows[0].note, 'say "hi"');
  assert.equal(parsed.rows[0].lines, 'a\nb');
});

test('CSV parser rejects duplicate headers and unclosed quotes', () => {
  assert.throws(() => parseCsvRecords('a,a\n1,2\n'), /duplicate column/);
  assert.throws(() => parseCsvText('"broken'), CsvError);
  assert.deepEqual(parseCsvText(''), []);
  assert.deepEqual(parseCsvRecords('sku,name\nA-1,Alpha\n').header, ['sku', 'name']);
});

test('stock items export to CSV with typed columns', () => {
  const ctx = createContext({});
  createStockItem(ctx.store, { sku: 'AAA-1', name: 'Alpha', category: 'parts', quantity: 3, reorderLevel: 1, unitCostCents: 100, unitPriceCents: 250, taxRateBps: 500 });
  createStockItem(ctx.store, { sku: 'BBB-2', name: 'Beta', category: 'tools', quantity: 1, reorderLevel: 2, unitCostCents: 50, unitPriceCents: 120, taxRateBps: 0 });
  const exported = exportCollectionCsv(ctx.store, 'stock-items');
  assert.equal(exported.rows, 2);
  assert.ok(exported.columns.includes('sku'));
  assert.match(exported.csv, /AAA-1/);
  assert.match(exported.csv, /BBB-2/);
  assert.match(csvTemplate('stock-items'), /^id,sku,name/);
  assert.ok(collectionNamesForCsv().includes('invoices'));
});

test('CSV import inserts valid rows and reports bad rows', () => {
  const ctx = createContext({});
  const csvText = [
    'sku,name,category,quantity,reorderLevel,unitCostCents,unitPriceCents,taxRateBps,active',
    'IMP-1,Imported One,general,4,1,200,500,1300,true',
    'IMP-2,Imported Two,general,not-a-number,1,200,500,1300,true',
  ].join('\n');
  const result = importCollectionCsv(ctx.store, 'stock-items', csvText, { actorId: 'tester' });
  assert.equal(result.total, 2);
  assert.equal(result.imported, 1);
  assert.equal(result.skipped, 1);
  assert.equal(result.ok, false);
  assert.equal(result.errors[0].row, 3);
  assert.equal(ctx.store.counts()['stock-items'], 1);
  assert.throws(() => importCollectionCsv(ctx.store, 'stock-items', 'bogus,header\nx,y\n'), /unknown columns/);
});

test('CSV upsert updates by key and exportAll covers collections', () => {
  const ctx = createContext({});
  createStockItem(ctx.store, { sku: 'UPS-1', name: 'Old Name', category: 'general', quantity: 2, unitCostCents: 10, unitPriceCents: 20, taxRateBps: 0 });
  const csvText = [
    'sku,name,category,quantity,reorderLevel,unitCostCents,unitPriceCents,taxRateBps,active',
    'UPS-1,New Name,general,7,0,10,20,0,true',
  ].join('\r\n');
  const updated = importCollectionCsv(ctx.store, 'stock-items', csvText, { keyField: 'sku', mode: 'upsert' });
  assert.equal(updated.updated, 1);
  assert.equal(ctx.store.collection('stock-items').findBy('sku', 'UPS-1')[0].quantity, 7);
  const all = exportAllCsv(ctx.store, { collections: ['stock-items', 'invoices'] });
  assert.deepEqual(Object.keys(all.files).sort(), ['invoices', 'stock-items']);
  assert.equal(all.summary['invoices'], 0);
});
