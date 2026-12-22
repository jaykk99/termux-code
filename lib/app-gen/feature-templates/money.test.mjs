import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseDecimal, formatDecimal, centsFromDecimal, centsToDecimal, addCents, subCents,
  mulInt, applyBps, discountFor, taxFor, allocateCents, calculateInvoice, lineAmounts,
  formatMoney, parseMoneyInput, splitEvenly, divRoundHalfUp, sumCents,
} from '../src/money.mjs';
import { MoneyError } from '../src/errors.mjs';

test('decimal strings parse and format exactly without floats', () => {
  assert.equal(parseDecimal('12.34'), 1234n);
  assert.equal(parseDecimal('-0.05'), -5n);
  assert.equal(parseDecimal('100'), 10000n);
  assert.equal(formatDecimal(1234n), '12.34');
  assert.equal(formatDecimal(-5n), '-0.05');
  assert.equal(centsFromDecimal('19.99'), 1999n);
  assert.equal(centsToDecimal(1999), '19.99');
  assert.equal(parseDecimal('1.234', 3), 1234n);
  assert.equal(formatDecimal(1234n, 3), '1.234');
});

test('floats and bad decimals are rejected with named errors', () => {
  assert.throws(() => parseDecimal(12.34), MoneyError);
  assert.throws(() => parseDecimal('12.345'), /too many decimal places/);
  assert.throws(() => parseDecimal('abc'), /not a valid decimal/);
  assert.throws(() => parseMoneyInput(1.5), MoneyError);
  assert.equal(parseMoneyInput('4.50'), 450);
  assert.equal(parseMoneyInput(450), 450);
});

test('integer arithmetic, basis points and rounding are exact', () => {
  assert.equal(addCents(100, 250, 50), 400);
  assert.equal(subCents(500, 125), 375);
  assert.equal(mulInt(1250, 3), 3750);
  assert.equal(applyBps(10000, 1300), 1300);
  assert.equal(discountFor(1999, 1000), 200);
  assert.equal(taxFor(1799, 500), 90);
  assert.equal(divRoundHalfUp(5n, 2n), 3n);
  assert.equal(divRoundHalfUp(-5n, 2n), -3n);
  assert.equal(sumCents([100, 200, 300]), 600);
});

test('allocation distributes remainders exactly and sums to total', () => {
  const shares = allocateCents(100, [1, 1, 1]);
  assert.deepEqual(shares, [34, 33, 33]);
  assert.equal(sumCents(shares), 100);
  const weighted = allocateCents(1000, [300, 700]);
  assert.deepEqual(weighted, [300, 700]);
  const zero = allocateCents(10, [0, 0]);
  assert.equal(sumCents(zero), 10);
  assert.equal(sumCents(splitEvenly(101, 4)), 101);
  assert.throws(() => allocateCents(10, [-1]), MoneyError);
});

test('line amounts apply discount then tax with whole-cent rounding', () => {
  const line = lineAmounts({ quantity: 3, unitPriceCents: 1999, discountBps: 1000, taxRateBps: 1300 });
  assert.equal(line.subtotalCents, 5997);
  assert.equal(line.discountCents, 600);
  assert.equal(line.taxableCents, 5397);
  assert.equal(line.taxCents, 702);
  assert.equal(line.totalCents, 6099);
  assert.throws(() => lineAmounts({ quantity: 0, unitPriceCents: 100 }), MoneyError);
});

test('invoice totals allocate invoice discount and tax across lines', () => {
  const result = calculateInvoice([
    { quantity: 2, unitPriceCents: 10000, discountBps: 0, taxRateBps: 1300 },
    { quantity: 1, unitPriceCents: 5000, discountBps: 1000, taxRateBps: 500 },
  ], { invoiceDiscountBps: 500 });
  assert.equal(result.subtotalCents, 25000);
  assert.equal(result.lines[0].discountCents, 1000);
  assert.equal(result.lines[1].discountCents, 725);
  assert.equal(result.lines[0].taxCents, 2470);
  assert.equal(result.lines[1].taxCents, 214);
  assert.equal(result.taxCents, 2684);
  assert.equal(result.totalCents, result.subtotalCents - result.discountCents + result.taxCents);
  assert.equal(result.discountCents, 1725);
  assert.throws(() => calculateInvoice([]), MoneyError);
});

test('money formatting groups thousands and keeps the sign', () => {
  assert.equal(formatMoney(123456, 'CAD'), '$1,234.56 CAD');
  assert.equal(formatMoney(-50, 'USD'), '-$0.50 USD');
  assert.equal(formatMoney(100000000), '$1,000,000.00 CAD');
});
