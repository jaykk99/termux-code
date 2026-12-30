// Exact decimal and whole-cent money math with BigInt. No floats.
import { MoneyError } from './errors.mjs';

export const MONEY_SCALE = 100n;
export const BPS_SCALE = 10000n;

export function toBigInt(value, label = 'amount') {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) {
      throw new MoneyError(`${label} must be an integer; floating-point numbers are not allowed`);
    }
    return BigInt(value);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!/^-?\d+$/.test(trimmed)) throw new MoneyError(`${label} must be a whole number, got "${value}"`);
    return BigInt(trimmed);
  }
  throw new MoneyError(`${label} must be an integer, got ${typeof value}`);
}

export function parseDecimal(value, places = 2, label = 'decimal') {
  if (typeof value === 'bigint') {
    if (places === 0) return value;
    return value * (10n ** BigInt(places));
  }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) {
      throw new MoneyError(`${label}: floating-point numbers are not allowed; pass a decimal string like "12.34"`);
    }
    if (places === 0) return BigInt(value);
    return BigInt(value) * (10n ** BigInt(places));
  }
  if (typeof value !== 'string') throw new MoneyError(`${label} must be a decimal string`);
  const text = value.trim().replace(/,/g, '');
  if (!/^-?\d+(?:\.\d+)?$/.test(text)) throw new MoneyError(`${label} is not a valid decimal: "${value}"`);
  const negative = text.startsWith('-');
  const body = negative ? text.slice(1) : text;
  const [whole, fraction = ''] = body.split('.');
  if (fraction.length > places) {
    throw new MoneyError(`${label} has too many decimal places (max ${places}): "${value}"`);
  }
  const padded = fraction.padEnd(places, '0');
  const raw = BigInt(whole + padded);
  return negative ? -raw : raw;
}

export function formatDecimal(value, places = 2) {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const unit = 10n ** BigInt(places);
  const whole = abs / unit;
  const fraction = places ? String(abs % unit).padStart(places, '0') : '';
  const sign = negative ? '-' : '';
  return places ? `${sign}${whole}.${fraction}` : `${sign}${whole}`;
}

export function centsFromDecimal(value) {
  const label = 'amount';
  return parseDecimal(value, 2, label);
}

export function centsToDecimal(cents) {
  return formatDecimal(toBigInt(cents), 2);
}

export function addCents(...values) {
  const sum = values.reduce((total, value) => total + toBigInt(value), 0n);
  return Number(sum);
}

export function subCents(left, right) {
  return Number(toBigInt(left) - toBigInt(right));
}

export function mulInt(amount, factor) {
  return Number(toBigInt(amount) * toBigInt(factor, 'factor'));
}

export function divRoundHalfUp(numerator, denominator) {
  if (denominator === 0n) throw new MoneyError('division by zero');
  const negative = (numerator < 0n) !== (denominator < 0n);
  const absNum = numerator < 0n ? -numerator : numerator;
  const absDen = denominator < 0n ? -denominator : denominator;
  const quotient = absNum / absDen;
  const remainder = absNum % absDen;
  const rounded = remainder * 2n >= absDen ? quotient + 1n : quotient;
  return negative ? -rounded : rounded;
}

export function applyBps(amount, bps) {
  return Number(divRoundHalfUp(toBigInt(amount) * toBigInt(bps, 'bps'), BPS_SCALE));
}

export function discountFor(amount, discountBps) {
  if (discountBps < 0 || discountBps > 10000) throw new MoneyError('discount bps must be between 0 and 10000');
  return applyBps(amount, discountBps);
}

export function taxFor(taxableCents, taxRateBps) {
  if (taxRateBps < 0 || taxRateBps > 10000) throw new MoneyError('tax rate bps must be between 0 and 10000');
  return applyBps(taxableCents, taxRateBps);
}

export function allocateCents(total, weights) {
  const totalBig = toBigInt(total);
  const parts = weights.map((weight, index) => ({ index, weight: toBigInt(weight, 'weight') }));
  if (!parts.length) return [];
  if (parts.some((part) => part.weight < 0n)) throw new MoneyError('allocation weights cannot be negative');
  let sum = parts.reduce((acc, part) => acc + part.weight, 0n);
  let sign = 1n;
  if (sum < 0n) { sign = -1n; sum = -sum; parts.forEach((p) => { p.weight = -p.weight; }); }
  if (sum === 0n) {
    const even = totalBig / BigInt(parts.length);
    let remainder = totalBig - even * BigInt(parts.length);
    return parts.map((part) => {
      const extra = remainder > 0n ? 1n : (remainder < 0n ? -1n : 0n);
      remainder -= extra;
      return Number(even + extra);
    });
  }
  const absTotal = totalBig < 0n ? -totalBig : totalBig;
  const shares = parts.map((part) => {
    const exact = absTotal * part.weight;
    const base = exact / sum;
    const remainder = exact % sum;
    return { ...part, base, remainder };
  });
  let remaining = absTotal - shares.reduce((acc, share) => acc + share.base, 0n);
  const ordered = [...shares].sort((a, b) => {
    if (a.remainder === b.remainder) return a.index - b.index;
    return a.remainder > b.remainder ? -1 : 1;
  });
  for (const share of ordered) {
    if (remaining <= 0n) break;
    share.base += 1n;
    remaining -= 1n;
  }
  return shares.map((share) => Number(sign * (totalBig < 0n ? -share.base : share.base)));
}

export function sumCents(values) {
  return Number(values.reduce((acc, value) => acc + toBigInt(value), 0n));
}

export function maxCents(...values) {
  return Number(values.map((v) => toBigInt(v)).reduce((a, b) => (a > b ? a : b)));
}

export function minCents(...values) {
  return Number(values.map((v) => toBigInt(v)).reduce((a, b) => (a < b ? a : b)));
}

export function clampCents(value, low, high) {
  const big = toBigInt(value);
  if (big < toBigInt(low)) return Number(toBigInt(low));
  if (big > toBigInt(high)) return Number(toBigInt(high));
  return Number(big);
}

export function lineAmounts(line) {
  const quantity = Number(toBigInt(line.quantity, 'quantity'));
  if (quantity < 1) throw new MoneyError('line quantity must be at least 1');
  const unitPrice = Number(toBigInt(line.unitPriceCents, 'unitPriceCents'));
  if (unitPrice < 0) throw new MoneyError('unitPriceCents cannot be negative');
  const discountBps = Number(toBigInt(line.discountBps ?? 0, 'discountBps'));
  const taxRateBps = Number(toBigInt(line.taxRateBps ?? 0, 'taxRateBps'));
  const subtotal = Number(toBigInt(unitPrice) * BigInt(quantity));
  const discount = discountFor(subtotal, discountBps);
  const taxable = subtotal - discount;
  const tax = taxFor(taxable, taxRateBps);
  return { subtotalCents: subtotal, discountCents: discount, taxableCents: taxable, taxCents: tax, totalCents: taxable + tax };
}

export function calculateInvoice(lines, { invoiceDiscountBps = 0 } = {}) {
  if (!Array.isArray(lines) || !lines.length) throw new MoneyError('an invoice needs at least one line');
  const computed = lines.map((line) => ({ ...line, ...lineAmounts(line) }));
  const subtotalCents = sumCents(computed.map((line) => line.subtotalCents));
  const lineDiscountCents = sumCents(computed.map((line) => line.discountCents));
  const taxableBefore = sumCents(computed.map((line) => line.taxableCents));
  const bps = Number(toBigInt(invoiceDiscountBps, 'invoiceDiscountBps'));
  const invoiceDiscountCents = discountFor(taxableBefore, bps);
  const shares = allocateCents(invoiceDiscountCents, computed.map((line) => line.taxableCents));
  const rows = computed.map((line, index) => {
    const share = shares[index] || 0;
    const taxable = line.taxableCents - share;
    if (taxable < 0) throw new MoneyError('invoice discount exceeds line taxable amount');
    const tax = taxFor(taxable, line.taxRateBps ?? 0);
    return {
      subtotalCents: line.subtotalCents,
      discountCents: line.discountCents + share,
      taxableCents: taxable,
      taxCents: tax,
      totalCents: taxable + tax,
    };
  });
  const totalDiscountCents = lineDiscountCents + invoiceDiscountCents;
  const taxCents = sumCents(rows.map((row) => row.taxCents));
  const totalCents = subtotalCents - totalDiscountCents + taxCents;
  return {
    lines: rows,
    subtotalCents,
    discountCents: totalDiscountCents,
    invoiceDiscountCents,
    taxCents,
    totalCents,
  };
}

export function formatMoney(cents, currency = 'CAD') {
  const amount = toBigInt(cents, 'cents');
  const negative = amount < 0n;
  const abs = negative ? -amount : amount;
  const dollars = abs / 100n;
  const remainder = String(abs % 100n).padStart(2, '0');
  const grouped = String(dollars).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${negative ? '-' : ''}$${grouped}.${remainder} ${currency}`;
}

export function parseMoneyInput(value, label = 'amount') {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw new MoneyError(`${label}: use integer cents or a decimal string, not a float`);
    return value;
  }
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'string') return Number(centsFromDecimal(value));
  throw new MoneyError(`${label} must be integer cents or a decimal string`);
}

export function splitEvenly(totalCents, count) {
  const n = Number(toBigInt(count, 'count'));
  if (n < 1) throw new MoneyError('count must be at least 1');
  return allocateCents(totalCents, Array.from({ length: n }, () => 1));
}
