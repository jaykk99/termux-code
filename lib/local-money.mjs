import { parseExact, formatExact, divRound, UNIT } from './exact-decimal.mjs';

// Match the entire question so a subtotal cannot swallow a larger request.
const number = String.raw`(-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,18})?)`;
const prefix = String.raw`^(?:(?:what is|what's|calculate)\s+)?`;
const end = String.raw`\s*\??$`;
const percent = new RegExp(prefix + number + String.raw`\s*%\s+of\s+\$\s*` + number + end, 'i');
const amount = String.raw`\$\s*` + number;
const arithmetic = new RegExp(prefix + amount + '(?:\\s*[+-]\\s*' + amount + ')+' + end, 'i');
const term = new RegExp(String.raw`([+-]?)\s*` + amount, 'g');

export function localMoneyAnswer(prompt) {
  const text = String(prompt ?? '').trim();
  if (text.length > 256) return null;
  const pct = percent.exec(text);
  if (pct) {
    const cents = divRound(parseExact(pct[2]) * parseExact(pct[1]), UNIT * UNIT);
    return '$' + formatExact(cents * (UNIT / 100n), { places: 2 });
  }
  if (!arithmetic.test(text)) return null;
  let total = 0n;
  for (const [, operator, value] of text.matchAll(term)) {
    const units = parseExact(value);
    total += operator === '-' ? -units : units;
  }
  return '$' + formatExact(total, { places: 2 });
}
