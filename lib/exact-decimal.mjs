/**
 * Exact decimal arithmetic for money figures.
 *
 * Values are BigInt units at 1e18 (the same scale as the money helpers).
 * Every operation is integer math with explicit half-up rounding, so no
 * JavaScript floating-point value can enter the calculation. Passing a
 * non-integer Number is rejected instead of silently accepting a float.
 */
export const SCALE = 18;
export const UNIT = 10n ** BigInt(SCALE);

/** Parse a decimal string, safe integer or bigint to BigInt units at 1e18. */
export function parseExact(value) {
  if (typeof value === 'bigint') return value * UNIT;
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) return null;
    return BigInt(value) * UNIT;
  }
  const raw = String(value ?? '').trim();
  // Validate separators and symbols before stripping them. Malformed inputs
  // like 1,2 or $1$2 must not silently become a different amount.
  const m = /^(-?\$?|\$-)(\d+|\d{1,3}(?:,\d{3})+)(?:\.(\d+))?(%?)$/.exec(raw);
  if (!m || (m[1].includes('$') && m[4])) return null;
  const frac = m[3] || '';
  if (frac.length > SCALE) return null;
  const units = BigInt(m[2].replace(/,/g, '')) * UNIT + BigInt(frac.padEnd(SCALE, '0') || '0');
  return m[1].includes('-') ? -units : units;
}

/** Divide two BigInts, rounding halves away from zero. */
export function divRound(numerator, denominator) {
  if (denominator === 0n) throw new Error('division by zero');
  const negative = (numerator < 0n) !== (denominator < 0n);
  const a = numerator < 0n ? -numerator : numerator;
  const b = denominator < 0n ? -denominator : denominator;
  let q = a / b;
  const r = a % b;
  if (r * 2n >= b) q += 1n;
  return negative ? -q : q;
}

/** Round BigInt units to `places` fractional digits (half up). */
export function roundUnits(units, places = SCALE) {
  if (typeof units !== 'bigint') throw new TypeError('units must be a bigint');
  if (!Number.isInteger(places) || places < 0 || places > SCALE) {
    throw new RangeError(`places must be an integer from 0 to ${SCALE}`);
  }
  if (places === SCALE) return units;
  const factor = 10n ** BigInt(SCALE - places);
  return divRound(units, factor) * factor;
}

/** Format BigInt units with exact places, half-up rounding, optional zero trim. */
export function formatExact(units, { places = SCALE, trim = false } = {}) {
  if (typeof units !== 'bigint') return null;
  if (!Number.isInteger(places) || places < 0 || places > SCALE) {
    throw new RangeError(`places must be an integer from 0 to ${SCALE}`);
  }
  const rounded = roundUnits(units, places);
  const negative = rounded < 0n;
  const abs = negative ? -rounded : rounded;
  const whole = abs / UNIT;
  const frac = (abs % UNIT).toString().padStart(SCALE, '0').slice(0, places);
  let text = `${negative ? '-' : ''}${whole}${places ? `.${frac}` : ''}`;
  if (trim && text.includes('.')) text = text.replace(/0+$/, '').replace(/\.$/, '');
  return text;
}

export const addUnits = (a, b) => a + b;
export const subUnits = (a, b) => a - b;
export const sumUnits = (values) => values.reduce((acc, value) => acc + value, 0n);
export const mulUnits = (a, b) => divRound(a * b, UNIT);
export const divUnits = (a, b) => divRound(a * UNIT, b);
/** Exact percentage: percentUnits is the percentage in 1e18 units (0.35% => 0.35). */
export const percentOfUnits = (amountUnits, percentUnits) => divRound(amountUnits * percentUnits, 100n * UNIT);
/** Exact ratio: amount * numerator / denominator, all in 1e18 units. */
export const mulRatioUnits = (amountUnits, numeratorUnits, denominatorUnits) => divRound(amountUnits * numeratorUnits, denominatorUnits);
