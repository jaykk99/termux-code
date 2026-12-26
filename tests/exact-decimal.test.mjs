import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseExact, formatExact, addUnits, subUnits, mulUnits, divUnits,
  percentOfUnits, sumUnits, roundUnits, UNIT,
} from '../lib/exact-decimal.mjs';

test('exact decimals add and subtract without float drift', () => {
  const sum = addUnits(parseExact('0.1'), parseExact('0.2'));
  assert.equal(formatExact(sum, { places: 2 }), '0.30');
  assert.equal(formatExact(subUnits(parseExact('1.00'), parseExact('0.90')), { places: 2 }), '0.10');
  assert.equal(
    formatExact(addUnits(parseExact('123456789012345678.123456789012345678'), parseExact('0.000000000000000001')), { places: 18 }),
    '123456789012345678.123456789012345679',
  );
});

test('exact multiplication and division round half up deterministically', () => {
  assert.equal(formatExact(mulUnits(parseExact('3214.5678'), parseExact('1.234567890123456789')), { places: 8 }), '3968.60218650');
  assert.equal(formatExact(divUnits(parseExact('2.5'), parseExact('3')), { places: 8 }), '0.83333333');
  assert.equal(formatExact(roundUnits(parseExact('1.005'), 2), { places: 2 }), '1.01');
  assert.equal(formatExact(roundUnits(parseExact('1.004'), 2), { places: 2 }), '1.00');
  assert.equal(formatExact(roundUnits(parseExact('-1.005'), 2), { places: 2 }), '-1.01');
});

test('exact percentages and conversions keep every digit', () => {
  const amount = parseExact('2500.10000000');
  assert.equal(formatExact(percentOfUnits(amount, parseExact('1.25')), { places: 6 }), '31.251250');
  assert.equal(formatExact(percentOfUnits(parseExact('0.00050000'), parseExact('100')), { places: 8 }), '0.00050000');
  const fee = percentOfUnits(parseExact('12345.67'), parseExact('1.25'));
  assert.equal(formatExact(fee, { places: 2 }), '154.32');
  const net = subUnits(parseExact('12345.67'), addUnits(fee, parseExact('3.50')));
  assert.equal(formatExact(net, { places: 2 }), '12187.85');
  assert.equal(formatExact(mulUnits(net, parseExact('0.73456789')), { places: 2 }), '8952.80');
  assert.equal(formatExact(mulUnits(net, parseExact('0.67890123')), { places: 2 }), '8274.35');
});

test('sumUnits adds a list exactly and formatExact trims only decimals', () => {
  const total = sumUnits(['0.10', '0.20', '0.30'].map(parseExact));
  assert.equal(formatExact(total, { places: 2 }), '0.60');
  assert.equal(formatExact(parseExact('10'), { places: 2, trim: true }), '10');
  assert.equal(UNIT, 10n ** 18n);
});

test('parseExact rejects floats and values beyond 18 decimals', () => {
  assert.equal(parseExact(0.1), null);
  assert.equal(parseExact('0.1234567890123456789'), null);
  assert.equal(parseExact('not-a-number'), null);
  assert.equal(parseExact(12), 12n * UNIT);
  assert.equal(parseExact('$1,234.50'), parseExact('1234.5'));
});

test('rejects malformed grouping and misplaced currency symbols', () => {
  for (const value of ['1,2', '12,34.56', '1.2,3', '1$2', '$$12', '12$', '$10%', '1,,000', '1,234,56', '-$-1', '1%%']) {
    assert.equal(parseExact(value), null, value);
  }
});
test('valid grouped amounts, negative currencies and percent strings remain exact', () => {
  for (const [value, expected] of [['$1,234.50', '1234.50'], ['-$1,234.50', '-1234.50'], ['$-1,234.50', '-1234.50'], ['1,234,567.89', '1234567.89'], ['-1.25%', '-1.25'], ['0.35%', '0.35'], ['1200.05', '1200.05']]) {
    assert.equal(formatExact(parseExact(value), { places: 2 }), expected, value);
  }
});
