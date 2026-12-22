// Exact decimal arithmetic for the own-exchange modules.
// All amounts are BigInt units at 1e18. Floats never touch a balance,
// a fill, or a fee: a float rounding error in a ledger is a lost cent
// that compounds, and "close enough" is how exchanges die.
export const SCALE = 18n;
export const UNIT = 10n ** SCALE;

/** Parse a decimal string/number/bigint to 1e18 units, or null. */
export function parseUnits(value) {
  if (typeof value === 'bigint') return value * UNIT;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    value = value.toFixed(18).replace(/0+$/, '').replace(/\.$/, '');
  }
  const s = String(value ?? '').trim().replace(/[$,]/g, '');
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(s);
  if (!m) return null;
  const frac = (m[3] || '').slice(0, 18).padEnd(18, '0');
  const units = BigInt(m[2]) * UNIT + BigInt(frac || '0');
  return m[1] === '-' ? -units : units;
}

/** Format 1e18 units as a trimmed decimal string. */
export function formatUnits(units, maxFrac = 8) {
  if (typeof units !== 'bigint') return null;
  const neg = units < 0n;
  const abs = neg ? -units : units;
  const whole = abs / UNIT;
  const frac = (abs % UNIT).toString().padStart(18, '0').slice(0, maxFrac).replace(/0+$/, '');
  return (neg ? '-' : '') + whole.toString() + (frac ? '.' + frac : '');
}

/** a * b in units (both 1e18-scaled), truncated toward zero. */
export const mulUnits = (a, b) => (a * b) / UNIT;
/** a / b in units, or null on divide-by-zero. */
export const divUnits = (a, b) => (b === 0n ? null : (a * UNIT) / b);
/** amount * bps / 10000, exact. */
export const bpsOf = (amount, bps) => (amount * BigInt(Math.round(Number(bps) || 0))) / 10000n;
export const minUnits = (a, b) => (a < b ? a : b);
export const maxUnits = (a, b) => (a > b ? a : b);
export const absUnits = (a) => (a < 0n ? -a : a);

/** Percentage change from reference to value, as a Number (display/risk only). */
export function pctChange(reference, value) {
  if (!reference) return null;
  return Number(((value - reference) * 1000000n) / reference) / 10000;
}
