'use strict';
const test = require('node:test');
const assert = require('node:assert');
const app = require('../app.js');

test('config parsing and validation', () => {
  const cfg = app.parseConfig('currency=EUR\npageSize=10\nlocale=en-GB');
  assert.equal(cfg.currency, 'EUR');
  assert.equal(cfg.pageSize, 10);
  assert.deepEqual(app.validateConfig(cfg), []);
  assert.ok(app.validateConfig({ pageSize: 0, currency: '', locale: 'x' }).length >= 3);
  assert.equal(app.configKey(cfg, 'currency'), 'EUR');
  assert.equal(app.configKey(cfg, 'nope.deep'), undefined);
  assert.equal(app.mergeDefaults({}).pageSize, 20);
  assert.throws(() => app.parseConfig('broken line'));
});

test('stats', () => {
  const xs = [3, 1, 4, 1, 5, 9, 2, 6];
  assert.equal(app.sum(xs), 31);
  assert.equal(app.mean(xs), 31 / 8);
  assert.equal(app.median(xs), 3.5);
  assert.equal(app.median([5, 1, 9]), 5);
  assert.equal(app.mode(xs), 1);
  assert.ok(app.variance(xs) > 0);
  assert.ok(app.stddev(xs) > 0);
  assert.equal(app.percentile(xs, 50), 3);
  assert.deepEqual(app.minMax(xs), { min: 1, max: 9 });
  assert.deepEqual(app.minMax([]), { min: null, max: null });
  assert.equal(app.clamp(12, 0, 10), 10);
  assert.equal(app.round2(1.005), 1.01);
  assert.deepEqual(app.histogram([1, 1, 2]), { 1: 2, 2: 1 });
});

test('regions', () => {
  assert.equal(app.regionByCode('r001').name, 'Region 001');
  assert.equal(app.regionByCode('nope'), null);
  assert.equal(app.regionName('r001'), 'Region 001');
  assert.equal(app.regionName('nope'), 'Unknown');
  assert.equal(app.regionTimezone('nope'), 0);
  assert.match(app.regionLabel('r002'), /^R002/);
});

test('store', () => {
  const s = app.createStore([{ id: 3, customer: 'a', amountCents: 100, region: 'r001', category: 'x', date: '2026-01-02', status: 'open' }]);
  const b = app.addItem(s, { customer: 'b', amountCents: 250, status: 'paid', region: 'r002' });
  assert.equal(b.id, 4);
  assert.equal(app.getItem(s, 4).customer, 'b');
  assert.equal(app.getItem(s, 99), null);
  assert.deepEqual(app.totals(s), { a: 100, b: 250 });
  assert.equal(app.filterItems(s, (i) => i.status === 'paid').length, 1);
  assert.equal(app.updateItem(s, 4, { amountCents: 300 }).amountCents, 300);
  assert.equal(app.updateItem(s, 99, {}), null);
  assert.equal(app.sortItems(s, 'amountCents')[0].customer, 'a');
  assert.equal(app.indexByRegion(s).r002.length, 1);
  assert.equal(app.removeItem(s, 4), true);
  assert.equal(app.removeItem(s, 4), false);
  assert.equal(app.listItems(s).length, 1);
});

test('format', () => {
  assert.equal(app.formatMoney(1234, 'USD'), '$12.34');
  assert.equal(app.formatMoney(1234, 'EUR'), '€12.34');
  assert.equal(app.formatPercent(0.123), '12.3%');
  assert.equal(app.formatPercent(0.5, 0), '50%');
  assert.equal(app.slugify(' Hello, World! '), 'hello-world');
  assert.equal(app.titleCase('hello WORLD'), 'Hello World');
  assert.equal(app.padLeft('7', 3, '0'), '007');
  assert.equal(app.truncate('abcdef', 4), 'abc…');
  assert.equal(app.truncate('ab', 4), 'ab');
  assert.equal(app.bulletList(['a', 'b']), '- a\n- b');
  assert.equal(app.formatDate('2026-03-04T12:00:00Z'), '2026-03-04');
  assert.equal(app.humanBytes(2048), '2 KB');
});

test('csv', () => {
  assert.equal(app.csvEscape('plain'), 'plain');
  assert.equal(app.csvEscape('a,b'), '"a,b"');
  assert.equal(app.csvLine(['a', 'b,c']), 'a,"b,c"');
  assert.deepEqual(app.parseCsvLine('a,"b,c",d'), ['a', 'b,c', 'd']);
  const items = [{ id: 1, customer: 'a,b', region: 'r001', category: 'x', amountCents: 10, date: '2026-01-01', status: 'open' }];
  const csv = app.exportCsv(items);
  assert.match(csv, /customer/);
  const back = app.importCsv(csv);
  assert.equal(back[0].amountCents, 10);
});

test('report', () => {
  const s = app.createStore([
    { id: 1, customer: 'a', amountCents: 100, region: 'r001', category: 'x', date: '2026-01-02', status: 'open' },
    { id: 2, customer: 'b', amountCents: 200, region: 'r002', category: 'y', date: '2026-02-03', status: 'paid' },
  ]);
  assert.deepEqual(app.buildSummary(s), { count: 2, totalCents: 300, byStatus: { open: 1, paid: 1 } });
  assert.equal(app.topRegions(s)[0][0], 'r002');
  assert.deepEqual(app.monthlyTotals(s), { '2026-01': 100, '2026-02': 200 });
  assert.deepEqual(app.byCategory(s), { x: 100, y: 200 });
  assert.match(app.renderReport(s), /Total: \$3\.00/);
});

for (let i = 1; i <= 80; i++) {
  const name = 'compat' + String(i).padStart(2, '0');
  test(name, () => assert.equal(app[name](1), 1 + i));
}
