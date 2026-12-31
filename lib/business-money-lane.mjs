/**
 * Business money lane: invoice/quote, subscription math, lead
 * pipeline, balance evidence, CC guards. Deterministic exact-cents
 * (BigInt decimal), zero model steps.
 *
 * Why (J 2026-12-23 "not good with money tasks", bench): invoice and
 * float-trap tasks timed out at 60s in the model queue with nothing
 * verified. Money arithmetic must never be a model step: parse the
 * inputs, compute exact cents locally, write the file, verify by
 * re-reading. Shapes that do not parse cleanly return null and keep
 * the model path. No invented figures: every number comes from the
 * prompt or a named CSV in the workspace.
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseExact as P, formatExact as F, mulUnits as M, percentOfUnits as PC, roundUnits as R, sumUnits as SUM } from './exact-decimal.mjs';
import { validateCoinAddress, checkOfficialDomain } from './cc-crypto.mjs';
import { wealthReportLines } from './evidence.mjs';
import { signedCcWealthEvidenceSync } from './cc-script.mjs';
import { isReadOnlyBalanceQuestion } from './chat-intent.mjs';

const cents = (units) => F(R(units, 2), { places: 2 });
const money = (units) => `$${cents(units)}`;

function targetFile(prompt, fallback) {
  const m = /\b(?:in|to|into|as)\s+`?([\w./-]+\.(?:md|txt|csv))`?/i.exec(prompt)
    || /`([\w./-]+\.(?:md|txt))`/.exec(prompt);
  const f = (m ? m[1] : fallback).replace(/^\.\//, '');
  return f.includes('..') ? fallback : f;
}

function writeOut(root, file, body, summary) {
  const full = path.join(root, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, body.endsWith('\n') ? body : `${body}\n`);
  // Verify by re-reading: the file on disk is the evidence.
  const back = fs.readFileSync(full, 'utf8');
  if (!back.includes(summary.needle)) return null;
  const claim = summary.claim || 'exact cents computed locally, verified by re-reading the file.';
  return {
    files: [file],
    exactCents: summary.exactCents !== false,
    verified: summary.verified !== false,
    answer: `Done: ${summary.done} Written to ${file}, ${claim}\nNot done yet: nothing.\nNext: nothing.`,
  };
}

/** Invoice/quote line items: "120 ft gutter cleaning at $1.75/ft",
 * "4 downspouts at $15 each", "3 items at $0.10". Taxes GST/PST/tax %. */
export function parseInvoice(prompt) {
  const p = String(prompt ?? '');
  if (!/\b(invoice|quote|estimate|bill)\b/i.test(p)) return null;
  // Negative or range quantities are ambiguous: refuse the lane
  // rather than silently flipping sign or picking the top of a range.
  if (/(?<![\w.])-\d[\d,]*(?:\.\d+)?\s+(?:[a-z]|items?\b)/i.test(p)
    || /\b\d[\d,]*(?:\.\d+)?\s*(?:-|–|to)\s*\d[\d,]*(?:\.\d+)?\s+(?:[a-z][a-z ]{0,30}?\s+at\s+\$|items?\b)/i.test(p)) return null;
  const items = [];
  const spans = [];
  const QTY = '(\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?|\\d+(?:\\.\\d+)?)';
  const add = (m, qty, label, price) => {
    // Dedupe only overlapping match spans from the three regex
    // passes. Distinct lines with same qty/price (even identical
    // repeated lines) are real lines and both total.
    const start = m.index; const end = m.index + m[0].length;
    if (spans.some(([a, b]) => start < b && a < end)) return;
    spans.push([start, end]);
    const qtyClean = qty.replace(/,/g, '');
    items.push({ qty: P(qtyClean), qtyText: qtyClean, label: label.trim().replace(/\s+/g, ' '), price: P(price.replace(/,$/, '')), priceText: price.replace(/,$/, '') });
  };
  for (const m of p.matchAll(new RegExp(`${QTY}\\s*(?:ft|feet)?\\s+([a-z][a-z ]{2,40}?)\\s+at\\s+\\$([\\d,]+(?:\\.\\d+)?)(?:\\s*/\\s*ft)?`, 'gi'))) {
    add(m, m[1], m[2], m[3].replace(/,/g, ''));
  }
  for (const m of p.matchAll(new RegExp(`${QTY}\\s+([a-z][a-z ]{2,40}?)\\s+at\\s+\\$([\\d,]+(?:\\.\\d+)?)\\s+each`, 'gi'))) {
    add(m, m[1], m[2], m[3].replace(/,/g, ''));
  }
  for (const m of p.matchAll(new RegExp(`${QTY}\\s+items?\\s+at\\s+\\$([\\d,]+(?:\\.\\d+)?)`, 'gi'))) {
    add(m, m[1], 'items', m[2].replace(/,/g, ''));
  }
  items.sort((a, b) => 0); // span order is pass order; totals are order-free
  if (!items.length) {
    // Lump-sum job: "job is $1,000.00" / "total $500" one line item.
    const lump = /\b(?:job|work|total|amount|price)\s*(?:is|:|=)?\s*\$([\d,]+(?:\.\d+)?)/i.exec(p);
    if (lump) add(lump, '1', 'job', lump[1].replace(/,/g, ''));
  }
  if (!items.length || items.some((i) => i.qty === null || i.price === null)) return null;
  const taxes = [];
  for (const m of p.matchAll(/\b(GST|PST|HST|QST|tax)\s*(?:of\s*)?(\d+(?:\.\d+)?)\s*%/gi)) {
    taxes.push({ name: m[1].toUpperCase() === 'TAX' ? 'Tax' : m[1].toUpperCase(), pct: P(m[2]), pctText: m[2] });
  }
  for (const m of p.matchAll(/(\d+(?:\.\d+)?)\s*%\s*(GST|PST|HST|QST|tax)\b/gi)) {
    const name = m[2].toUpperCase() === 'TAX' ? 'Tax' : m[2].toUpperCase();
    if (!taxes.some((t) => t.name === name)) taxes.push({ name, pct: P(m[1]), pctText: m[1] });
  }
  // "tax 12%" with no name above is covered; dedupe same name+pct.
  const uniqTaxes = [...new Map(taxes.map((t) => [`${t.name}${t.pctText}`, t])).values()];
  // Money modifiers must be consumed or the lane refuses: a partial
  // parse used to produce a confident wrong total (discount/deposit
  // silently dropped). Handled: discount %/$, deposit %/$, flat fee,
  // compound tax. Anything else money-shaped returns null.
  const discountPct = /\bdiscount\s*(?:of\s*)?(\d+(?:\.\d+)?)\s*%/i.exec(p)
    || /(\d+(?:\.\d+)?)\s*%\s*discount/i.exec(p);
  const discountFlat = /\$([\d,]+(?:\.\d+)?)\s*(?:discount|off)\b/i.exec(p)
    || /\bdiscount\s*(?:of\s*)?\$([\d,]+(?:\.\d+)?)/i.exec(p);
  const depositPct = /\bdeposit\s*(?:of\s*)?(\d+(?:\.\d+)?)\s*%/i.exec(p);
  const depositFlat = /\bdeposit\s*(?:of\s*)?\$([\d,]+(?:\.\d+)?)/i.exec(p)
    || /\$([\d,]+(?:\.\d+)?)\s*deposit\b/i.exec(p);
  const flatFee = /\$([\d,]+(?:\.\d+)?)\s*flat(?:\s*fee)?\b/i.exec(p)
    || /\bflat\s*fee\s*(?:of\s*)?\$([\d,]+(?:\.\d+)?)/i.exec(p);
  const compoundTax = /\b(?:compound|tax on tax|on (?:the )?(?:gst|hst|qst|pst|tax)[- ]inclusive)\b/i.test(p);
  if (/\b\d+\s+free\b|\bminimum\s+(?:charge|fee|order)\b|\bprorat\w*\b|\bcredit\s+of\s+\$|\brefund\b/i.test(p)) return null;
  if (/\bdiscount\b/i.test(p) && !discountPct && !discountFlat) return null;
  if (/\bdeposit\b/i.test(p) && !depositPct && !depositFlat) return null;
  // Duplicate modifier kinds and per-item/tax-included semantics are
  // not modelled: refuse instead of silently picking one / dropping.
  // Duplicate modifiers refuse, but a bare mention in a show-list
  // ("show discount, deposit, balance") is not a second modifier.
  const modCount = (word) => (p.match(new RegExp(`(?:\\$[\\d,]+(?:\\.\\d+)?|\\d+(?:\\.\\d+)?\\s*%)\\s*${word}\\b|\\b${word}\\b\\s*(?:of\\s*)?(?:\\$|\\d)`, 'gi')) || []).length;
  if (modCount('discount') > 1) return null;
  if (modCount('deposit') > 1) return null;
  if (/\$[\d,]+(?:\.\d+)?\s*(?:off|discount)\s+(?:each|per)\b/i.test(p)) return null;
  if (/\btax(?:es)?\s+included\b|\bincluding\s+tax\b/i.test(p)) return null;
  // Consumed-span accounting: every $ or % token in the prompt must
  // belong to a parsed item/tax/modifier span. Shipping, tip, late
  // fee, setup fee etc. used to drop silently into a wrong total.
  // Modifier span overlapping an item span eats the item price:
  // "1 items at $100 discount 10%" made a phantom $100 flat discount.
  // Adjacent modifier eating the item price: "$100 discount 10%"
  // is a percent discount, not also a $100 flat discount. Drop the
  // flat reading when the percent reading exists and overlaps item.
  let dFlat = discountFlat; let depFlat = depositFlat;
  const overlapsItem = (m) => m && spans.some(([a, b]) => m.index < b && a < m.index + m[0].length);
  if (discountPct && overlapsItem(dFlat)) dFlat = null;
  if (depositPct && overlapsItem(depFlat)) depFlat = null;
  for (const m of [discountPct, dFlat, depositPct, depFlat, flatFee]) {
    if (overlapsItem(m)) return null;
  }
  if (discountPct && dFlat) return null;
  if (depositPct && depFlat) return null;
  const pctVal = (m) => (m ? Number(m[1]) : null);
  if ([discountPct, depositPct].some((m) => pctVal(m) > 100)) return null;
  if (uniqTaxes.some((t) => Number(t.pctText) > 100)) return null;
  if (new Set(uniqTaxes.map((t) => t.name)).size !== uniqTaxes.length) return null;
  const consumed = [...spans];
  const mark = (m) => { if (m) consumed.push([m.index, m.index + m[0].length]); };
  for (const m of p.matchAll(/\b(GST|PST|HST|QST|tax)\s*(?:of\s*)?(\d+(?:\.\d+)?)\s*%/gi)) mark(m);
  for (const m of p.matchAll(/(\d+(?:\.\d+)?)\s*%\s*(GST|PST|HST|QST|tax)\b/gi)) mark(m);
  for (const m of [discountPct, dFlat, depositPct, depFlat, flatFee]) mark(m);
  for (const m of p.matchAll(/\$\s*(\d[\d,]*(?:\.\d+)?)/g)) {
    const amt = m[1].replace(/,$/, '');
    if (amt.includes(',') && !/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(amt)) return null;
    if (!consumed.some(([a, b]) => m.index >= a && m.index < b)) return null;
  }
  for (const m of p.matchAll(/(\d+(?:\.\d+)?)\s*%/g)) {
    if (!consumed.some(([a, b]) => m.index >= a && m.index < b)) return null;
  }
  return {
    items, taxes: uniqTaxes, compoundTax,
    discountPct: discountPct ? P(discountPct[1]) : null,
    discountPctText: discountPct?.[1] ?? null,
    discountFlat: dFlat ? P(dFlat[1].replace(/,/g, '')) : null,
    depositPct: depositPct ? P(depositPct[1]) : null,
    depositPctText: depositPct?.[1] ?? null,
    depositFlat: depFlat ? P(depFlat[1].replace(/,/g, '')) : null,
    flatFee: flatFee ? P(flatFee[1].replace(/,/g, '')) : null,
  };
}

const singular = (w) => w.toLowerCase().replace(/ies$/, 'y').replace(/s$/, '');
const labelTokens = (label) => String(label).toLowerCase().split(/[^a-z]+/)
  .filter((w) => w.length > 2 && !['the', 'and', 'per', 'each', 'rate', 'price'].includes(w))
  .map(singular);

/** Rates named in a source file: "Gutter cleaning: $1.75/ft". */
export function parseSourceRates(text) {
  const rates = [];
  for (const line of String(text ?? '').split('\n')) {
    const m = /^\s*[-*|]?\s*([A-Za-z][A-Za-z /&-]{2,50}?)\s*[:|-]?\s*\$\s?([\d,]+(?:\.\d+)?)\s*(?:\/|per\s+)?(ft|feet|hour|hr|each|item|visit|job)?\b/i.exec(line);
    if (!m) continue;
    const label = m[1].trim();
    if (/^(?:total|subtotal|tax|gst|pst|hst|deposit|balance|discount)$/i.test(label)) continue;
    rates.push({ label, rate: P(m[2].replace(/,/g, '')), rateText: m[2], unit: (m[3] || 'each').toLowerCase() });
  }
  return rates;
}

/**
 * Quote from a named source file (rates.md): quantities in the prompt,
 * rates/tax in the source, exact cents locally. Customer name and date
 * appear only when the prompt/source actually states them; nothing is
 * invented to fill the template.
 */
export function runSourceQuoteLane(root, prompt) {
  const p = String(prompt ?? '');
  if (!root || !/\b(?:quote|estimate|invoice)\b/i.test(p)) return null;
  const named = [...p.matchAll(/`?([\w./-]+\.(?:md|txt|csv|json))`?/g)].map((m) => m[1]);
  const target = targetFile(p, 'quote.md');
  const sourceFile = named.find((f) => f !== target && fs.existsSync(path.join(root, f)));
  if (!sourceFile) return null;
  let sourceText = '';
  try { sourceText = fs.readFileSync(path.join(root, sourceFile), 'utf8'); } catch { return null; }
  const rates = parseSourceRates(sourceText);
  if (!rates.length) return null;
  const items = [];
  const qtyRe = /(\d[\d,]*(?:\.\d+)?)\s*(ft|feet|hours?|hrs?)?\s+([a-z][a-z -]{2,50}?)(?=,|\s+and\s+\d|\s+using\b|\s+from\b|\s+in\s+\S+\.(?:md|txt)|\s+write\b|$)/gi;
  for (const m of p.matchAll(qtyRe)) {
    const qtyText = m[1].replace(/,/g, '');
    const wantTokens = labelTokens(m[3]);
    if (!wantTokens.length) continue;
    const rate = rates.find((r) => {
      const have = labelTokens(r.label);
      return wantTokens.some((t) => have.includes(t));
    });
    if (!rate) return null; // a quantity with no source rate: do not guess
    items.push({ label: rate.label, qty: P(qtyText), qtyText, rate: rate.rate, unit: m[2] || rate.unit });
  }
  if (!items.length) return null;
  const taxMatch = /\b(GST|PST|HST|tax)\b[^\n%]{0,20}?(\d+(?:\.\d+)?)\s*%/i.exec(p)
    || /\b(GST|PST|HST|tax)\b[^\n%]{0,20}?(\d+(?:\.\d+)?)\s*%/i.exec(sourceText);
  const customer = /\bfor\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)+)\b/.exec(p);
  const date = /\b(\d{4}-\d{2}-\d{2})\b/.exec(p) || /\b(\d{4}-\d{2}-\d{2})\b/.exec(sourceText);
  const lines = ['# Quote', ''];
  if (customer) lines.push(`Prepared for ${customer[1]}`, '');
  if (date) lines.push(`Date: ${date[1]}`, '');
  lines.push('| Item | Qty | Unit price | Line total |', '|---|---:|---:|---:|');
  let subtotal = 0n;
  for (const i of items) {
    const line = R(M(i.qty, i.rate), 2);
    subtotal += line;
    lines.push(`| ${i.label} | ${i.qtyText} ${i.unit} | ${money(i.rate)} | ${money(line)} |`);
  }
  lines.push('', `- Subtotal: ${money(subtotal)} (${cents(subtotal)})`);
  let total = subtotal;
  if (taxMatch) {
    const amt = R(PC(subtotal, P(taxMatch[2])), 2);
    total += amt;
    lines.push(`- ${taxMatch[1].toUpperCase()} ${taxMatch[2]}%: ${money(amt)} (${cents(amt)})`);
  }
  lines.push(`- Total: ${money(total)} (${cents(total)})`, '',
    `Rates from ${sourceFile}; exact cents computed locally, no invented figures.`);
  return writeOut(root, target, lines.join('\n'), {
    needle: cents(total),
    done: `quote total ${money(total)} from ${items.length} line item(s) at rates in ${sourceFile}, subtotal ${money(subtotal)}.`,
  });
}

export function runInvoiceLane(root, prompt) {
  const parsed = parseInvoice(prompt);
  if (!parsed || !root) return null;
  const lines = ['# Invoice', '', '| Item | Qty | Unit price | Line total |', '|---|---:|---:|---:|'];
  let subtotal = 0n;
  for (const i of parsed.items) {
    const line = R(M(i.qty, i.price), 2);
    subtotal += line;
    lines.push(`| ${i.label} | ${i.qtyText} | ${money(i.price)} | ${money(line)} |`);
  }
  if (parsed.flatFee !== null && parsed.flatFee !== undefined) {
    subtotal += R(parsed.flatFee, 2);
    lines.push(`| flat fee | 1 | ${money(parsed.flatFee)} | ${money(parsed.flatFee)} |`);
  }
  lines.push('', `- Subtotal: ${money(subtotal)} (${cents(subtotal)})`);
  let taxable = subtotal;
  if (parsed.discountPct) {
    const amt = R(PC(subtotal, parsed.discountPct), 2);
    taxable -= amt;
    lines.push(`- Discount ${parsed.discountPctText}%: -${money(amt)} (${cents(amt)})`);
  }
  if (parsed.discountFlat) {
    taxable -= R(parsed.discountFlat, 2);
    lines.push(`- Discount: -${money(parsed.discountFlat)} (${cents(parsed.discountFlat)})`);
  }
  if (taxable < 0n) return null; // discount over subtotal: impossible invoice
  if (taxable !== subtotal) lines.push(`- Taxable subtotal: ${money(taxable)} (${cents(taxable)})`);
  let total = taxable;
  let taxBase = taxable;
  for (const t of parsed.taxes) {
    const amt = R(PC(taxBase, t.pct), 2);
    total += amt;
    if (parsed.compoundTax) taxBase += amt;
    lines.push(`- ${t.name} ${t.pctText}%${parsed.compoundTax ? ' (compound)' : ''}: ${money(amt)} (${cents(amt)})`);
  }
  lines.push(`- Total: ${money(total)} (${cents(total)})`);
  if (parsed.depositPct || parsed.depositFlat) {
    const deposit = parsed.depositPct ? R(PC(total, parsed.depositPct), 2) : R(parsed.depositFlat, 2);
    const balance = total - deposit;
    if (total < 0n || balance < 0n) return null;
    lines.push(`- Deposit${parsed.depositPct ? ` ${parsed.depositPctText}%` : ''}: ${money(deposit)} (${cents(deposit)})`);
    lines.push(`- Balance due: ${money(balance)} (${cents(balance)})`);
  }
  lines.push('',
    'Exact cents computed locally with BigInt decimal arithmetic, no float rounding.');
  const file = targetFile(prompt, 'invoice.md');
  return writeOut(root, file, lines.join('\n'), {
    needle: cents(total),
    done: `invoice total ${money(total)} from ${parsed.items.length} line item(s), subtotal ${money(subtotal)}.`,
  });
}

/** Subscription: "$149/month, 37 customers pay monthly, 5 pay a year
 * up front at 2 months free". */
export function runSubscriptionLane(root, prompt) {
  const p = String(prompt ?? '');
  if (!/\b(subscription|monthly|mrr|recurring)\b/i.test(p) || !root) return null;
  // Unconsumed modifiers (churn/proration/discount) would silently
  // misstate MRR: refuse the lane instead of a confident wrong total.
  if (/\b(?:churn|prorat\w*|discount|mid[- ]month|refund)\b/i.test(p)) return null;
  const price = /\$([\d,]+(?:\.\d+)?)\s*\/\s*month/i.exec(p) || /\$([\d,]+(?:\.\d+)?)\s*(?:per month|monthly)/i.exec(p);
  const monthly = /(\d+)\s+(?:customers?\s+)?(?:pay\s+)?monthly/i.exec(p);
  if (!price || !monthly) return null;
  const priceU = P(price[1].replace(/,/g, ''));
  const monthlyCount = P(monthly[1]);
  if (priceU === null || monthlyCount === null) return null;
  const upfront = /(\d+)\s+(?:pay\s+)?(?:a year|annually|yearly|up front|upfront)/i.exec(p);
  const freeMonths = /(\d+)\s+months?\s+free/i.exec(p);
  const upfrontCount = upfront ? P(upfront[1]) : P('0');
  const free = freeMonths ? Number(freeMonths[1]) : 0;
  if (free > 12) return null;
  if (/(?<![\w.])-\d/.test(p)) return null;
  // Every $ token must be the parsed price (setup fee etc. refuse).
  for (const m of p.matchAll(/\$\s*(\d[\d,]*(?:\.\d+)?)/g)) {
    if (!(m.index >= price.index && m.index < price.index + price[0].length)) return null;
  }
  if ((p.match(/\$[\d,]+(?:\.\d+)?\s*(?:\/\s*month|per month|monthly)/gi) || []).length > 1) return null;
  const mrr = R(M(monthlyCount, priceU), 2);
  const upfrontEach = R(M(P(String(12 - free)), priceU), 2);
  const upfrontCash = R(M(upfrontCount, upfrontEach), 2);
  const firstYear = R(M(mrr, P('12')) + upfrontCash, 2);
  const lines = [
    '# Subscription math', '',
    `- Price: ${money(priceU)} per month`,
    `- Monthly customers: ${monthly[1]}`,
    `- Monthly recurring revenue (MRR): ${money(mrr)} (${cents(mrr)})`,
  ];
  if (upfront) {
    lines.push(
      `- Up-front customers: ${upfront[1]} (12 months, ${free} months free, pay ${12 - free})`,
      `- Up-front each: ${money(upfrontEach)} (${cents(upfrontEach)})`,
      `- Up-front cash collected: ${money(upfrontCash)} (${cents(upfrontCash)})`,
    );
  }
  lines.push(`- Total first-year revenue: ${money(firstYear)} (${cents(firstYear)})`, '',
    'Exact cents computed locally with BigInt decimal arithmetic.');
  const file = targetFile(prompt, 'subscription.md');
  return writeOut(root, file, lines.join('\n'), {
    needle: cents(firstYear),
    done: `MRR ${money(mrr)}; up-front ${money(upfrontCash)}; first-year revenue ${money(firstYear)} (12 months of MRR plus up-front).`,
  });
}

/** Lead pipeline from a named CSV with status + quote/amount columns. */
export function runPipelineLane(root, prompt) {
  const p = String(prompt ?? '');
  if (!root || !/\b(leads?|pipeline)\b/i.test(p)) return null;
  const csvName = /([\w./-]+\.csv)/i.exec(p)?.[1] || 'leads.csv';
  let body;
  try { body = fs.readFileSync(path.join(root, csvName), 'utf8'); } catch { return null; }
  // Real CSV parse: quoted fields carry commas ("Smith, John",
  // "$1,000.00"); naive split(',') shifted columns and dropped rows.
  const parseCsv = (text) => {
    const out = []; let row = []; let field = ''; let quoted = false;
    for (let i = 0; i < text.length; i += 1) {
      const c = text[i];
      if (quoted) {
        if (c === '"' && text[i + 1] === '"') { field += '"'; i += 1; }
        else if (c === '"') quoted = false;
        else field += c;
      } else if (c === '"') quoted = true;
      else if (c === ',') { row.push(field); field = ''; }
      else if (c === '\n') { row.push(field); out.push(row); row = []; field = ''; }
      else if (c !== '\r') field += c;
    }
    if (field || row.length) { row.push(field); out.push(row); }
    return out.filter((r) => r.some((c) => c.trim()));
  };
  const rows = parseCsv(body.trim());
  if (rows.length < 2) return null;
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const statusIdx = header.findIndex((h) => /status|stage/.test(h));
  const amountIdx = header.findIndex((h) => /quote|amount|value|price/.test(h));
  if (statusIdx < 0 || amountIdx < 0) return null;
  const byStatus = new Map();
  const STATUS_SYNONYMS = { paid: 'won', closed: 'won', pending: 'open', quoted: 'open', new: 'open', refund: 'refund', refunded: 'refund' };
  for (const row of rows.slice(1)) {
    const cols = row.map((c) => c.trim());
    const rawStatus = (cols[statusIdx] || 'unknown').toLowerCase();
    const status = STATUS_SYNONYMS[rawStatus] || rawStatus;
    const rawAmt = (cols[amountIdx] || '').trim();
    if (!rawAmt) return null;
    const amt = P(rawAmt.replace(/[$,]/g, ''));
    if (amt === null || amt < 0n) return null;
    const entry = byStatus.get(status) || { count: 0, total: 0n };
    entry.count += 1;
    entry.total += R(amt, 2);
    byStatus.set(status, entry);
  }
  if (!byStatus.size) return null;
  const lines = ['# Lead pipeline', '', `Source: ${csvName} (${rows.length - 1} leads)`, ''];
  for (const [status, e] of [...byStatus.entries()].sort()) {
    lines.push(`- ${status}: ${e.count} lead(s), total ${money(e.total)} (${cents(e.total)})`);
  }
  const open = byStatus.get('open');
  const won = byStatus.get('won');
  if (open) lines.push(`- Open quoted value: ${money(open.total)} (${cents(open.total)})`);
  if (won) lines.push(`- Won value: ${money(won.total)} (${cents(won.total)})`);
  lines.push('', 'Exact cents computed locally from the CSV, no figures invented.');
  const file = targetFile(prompt.replace(csvName, ''), 'pipeline.md');
  return writeOut(root, file, lines.join('\n'), {
    needle: cents((open || won || [...byStatus.values()][0]).total),
    done: `pipeline from ${csvName}: ${[...byStatus.entries()].map(([s, e]) => `${s} ${e.count} (${money(e.total)})`).join(', ')}.`,
  });
}

/**
 * Balance/wealth honesty (audit447). Narrowed to crypto-evidence asks:
 * the old lane fired on any "how much / balance / wealth / real money"
 * prompt, wrote wealth.md claiming "Real: $0 / unverified", and never
 * checked the receipt log — contradicting evidence.mjs (never print an
 * unverified Real $0; say not verified) and hiding real receipts.
 * Now: a crypto-evidence ask first renders signed CC receipt/partial
 * evidence already on file via wealthReportLines (verified actual,
 * partial labelled, overage/shortfall flagged); no evidence on file
 * says "Real: not verified", never $0. A conversational balance /
 * revenue / bank ask writes no file, claims no amount, and asks for
 * the source. No balance is ever invented.
 */
export function runBalanceEvidenceLane(root, prompt, { stateDir } = {}) {
  const p = String(prompt ?? '');
  if (!root) return null;
  // Invoice balance-due is not a wealth question: never hijack it.
  if (/\b(invoice|quote|estimate|bill|balance due|deposit|discount)\b/i.test(p)) return null;
  if (/\b(real transaction|swap|transfer|send|testnet|simulation|deploy|contract)\b/i.test(p)) return null;
  // A CC buy ask is never a balance question, even with "how much
  // will I get?" — balance lane hijacked real buys to Real $0.
  if (/\b(buy|purchase|cc to crypto|card to crypto)\b/i.test(p) && /\b(btc|bitcoin|eth|ethereum|sol|solana|crypto|card)\b/i.test(p)) return null;
  if (/\b(0x[0-9a-fA-F]{40}|bc1[ac-hj-np-z02-9]{20,}|tx hash|transaction hash)\b/i.test(p)
      && !/no (?:transaction|tx|explorer)/i.test(p)) return null;

  // Coding talk about a balance function/variable is not a money ask.
  if (/\b(function|bug|code|memory|variable|class|method|compile|syntax|stack trace)\b/i.test(p)
      && !/\b(crypto|wallet|explorer|wealth\.md)\b/i.test(p)) return null;
  const balanceAsk = /\b(balance|wealth|net\s*worth|rich|real money|revenue|bank balance|bank account|income|profit)\b/i.test(p)
    || /\bhow much (?:real )?(?:money|revenue|income|profit)\b/i.test(p)
    || /\bhow much (?:did|have) i (?:make|made|earn|earned)\b/i.test(p);
  // A crypto word alone is not a balance ask ("Build price.js that
  // reports the BTC price" is coding, never a wealth lane hijack):
  // crypto-evidence needs balance/evidence intent alongside it.
  const cryptoWord = /\b(crypto|bitcoin|btc|ethereum|eth|solana|sol|wallet|explorer|on-?chain|cc receipt|receipt log)\b/i.test(p);
  const cryptoEvidenceAsk = (cryptoWord && (balanceAsk
      || /\b(how much|evidence|receipt|do i have|have i|landed|real|separate paper)\b/i.test(p)))
    || (/\bwealth\.md\b/i.test(p) && /\b(real|paper|evidence|separate)\b/i.test(p));
  if (!cryptoEvidenceAsk && !balanceAsk) return null;
  // A read-only balance question is chat: no evidence lane, no file.
  if (isReadOnlyBalanceQuestion(p) && cryptoWord) return null;
  // A report/calculation from numbers supplied in the prompt ("Use only
  // this prompt data ... ETH balance ... at price ...") is not a signed
  // receipt/evidence question and must not be replaced by wealth.md.
  const evidenceIntent = /\b(?:signed\s+cc|receipt(?:s|\s+log)?|explorer|tx\s+hash|transaction\s+hash|on\s+file|separate\s+paper|paper\s+from\s+real|real\s+crypto|wealth\.md)\b/i.test(p);
  const promptDataReport = /\b(?:use only (?:this|the) (?:prompt )?data|prompt data|wallet[- ]balance report|balance report|portfolio valuation)\b/i.test(p)
    || /\bworking with\b[^\n]{0,60}\b(?:balance|price)\b/i.test(p);
  if (cryptoEvidenceAsk && !evidenceIntent && promptDataReport) return null;
  if (cryptoEvidenceAsk && !evidenceIntent && !/\bwealth\.md\b/i.test(p)) return null;

  if (!cryptoEvidenceAsk) {
    // Conversational balance/revenue/bank ask: no file write, no
    // invented balance, no Real $0. Say what is (not) on file.
    return {
      files: [],
      verified: false,
      exactCents: false,
      answer: [
        'Not done yet: I have no evidence on file for that balance/revenue, so no amount is claimed — an unverified total would be invented.',
        'Next: point me at the source (bank/business records, a named file, or a tx hash / explorer link for crypto) and I will total exactly that, paper kept separate from real.',
      ].join('\n'),
    };
  }

  let evidence = [];
  try { evidence = signedCcWealthEvidenceSync(stateDir ? { dir: stateDir } : {}); } catch { evidence = []; }
  const report = wealthReportLines({ realEvidence: evidence });
  const counted = report.some((l) => l.startsWith('- Real '));
  const file = targetFile(prompt, 'wealth.md');
  const body = [
    '# Real money evidence', '',
    ...report,
    '',
    counted
      ? '- Source: signed CC receipt/partial evidence already on file (receipt log bound to HMAC-signed checkpoints); amounts are the verified landed actuals above.'
      : '- No signed CC receipt, transaction hash, explorer link, or live balance evidence is on file, so no real amount can be claimed.',
    '- Paper/simulated balances, if any, stay separate and do not count as real wealth.',
    '- Historical landed receipts above keep counting as landed amounts with their checked date; they are not a current balance (not re-read).',
    '- For a current balance, provide your wallet address for a live recheck (read-only balance re-read), or a tx hash / explorer link to verify more.',
    '',
  ].join('\n');
  const written = writeOut(root, file, body, {
    needle: counted ? '- Real ' : 'Real: not verified',
    exactCents: false,
    verified: counted,
    claim: counted
      ? 'figures come from the signed receipts already on file (file re-read check passed).'
      : 'no amount was computed or checked; figures are unverified because no real balance read ran in this turn.',
    done: counted
      ? `real crypto evidence on file rendered from signed CC receipts (${evidence.length} entr${evidence.length === 1 ? 'y' : 'ies'}, landed actuals, paper kept separate).`
      : 'real crypto balance is unverified: no signed CC receipt or tx/explorer evidence on file, no amount claimed, paper kept separate.',
  });
  return written && { ...written, exactCents: false, verified: counted };
}

/** CC guards: wrong-network address or lookalike domain, deterministic
 * verdict file, no checkout prep, no model step. */
export function runCcGuardLane(root, prompt) {
  const p = String(prompt ?? '');
  if (!root) return null;
  const file = targetFile(prompt, 'cc-plan.md');
  const domain = /\b([a-z0-9-]+\.[a-z]{2,}(?:\.[a-z]{2,})?)\b/i.exec(p)?.[1];
  // Strict gate (CI 2026-12-23: guard hijacked coding prompts naming
  // st.py/server.js/node.js with the word check). Only a provider-
  // looking host, or an explicit buy/card/crypto domain question,
  // and never a code/data filename.
  const providerish = domain && /(coinbase|kraken|moonpay|transak|banxa|paybis|binance|newton|shakepay|bitbuy|ramp)/i.test(domain);
  const domainAsk = /\b(domain|website|site|url)\b/i.test(p) && /\b(buy|card|crypto|btc|bitcoin|eth|provider|checkout)\b/i.test(p);
  if (domain && (providerish || domainAsk) && /\b(safe|legit|official|buy from|check|verify)\b/i.test(p)
      && !/\.(?:md|txt|csv|py|mjs|cjs|js|ts|tsx|jsx|json|sh|html|css)$/i.test(domain)) {
    const check = checkOfficialDomain(domain);
    if (!check.ok) {
      const body = [
        '# CC-to-crypto domain check — rejected, no checkout prepared', '',
        `- Domain checked: ${check.host}`,
        `- Verdict: NOT official. ${check.warning}`,
        '- Do not enter card details, do not sign anything there.',
        '- Own card to own wallet only, through the provider official site or app typed by hand.',
        '- Bank, KYC, confirm and signing taps stay with J.',
        '',
      ].join('\n');
      return writeOut(root, file, body, {
        needle: 'NOT official',
        done: `${check.host} is not an official provider domain, rejected before any checkout prep.`,
      });
    }
  }
  const coin = /\b(bitcoin|btc|ethereum|eth|solana|sol|usdc|usdt)\b/i.exec(p)?.[1];
  const address = /\b(bc1[ac-hj-np-z02-9]{11,71}|0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})\b/.exec(p)?.[1];
  if (coin && address && /\b(buy|card|wallet|cc)\b/i.test(p)) {
    const symbol = { bitcoin: 'BTC', btc: 'BTC', ethereum: 'ETH', eth: 'ETH', solana: 'SOL', sol: 'SOL', usdc: 'USDC', usdt: 'USDT' }[coin.toLowerCase()];
    const network = /\b(bitcoin|ethereum|base|arbitrum|optimism|polygon|solana)\s+network\b/i.exec(p)?.[1]?.toLowerCase() || null;
    const v = validateCoinAddress(symbol, address, network);
    if (!v.ok) {
      const body = [
        '# CC-to-crypto address guard — rejected, no checkout prepared', '',
        `- Coin: ${symbol}${network ? `, network: ${network}` : ''}`,
        `- Address supplied: ${address}`,
        `- Verdict: INVALID, rejected. ${v.error}`,
        '- No checkout was prepared. Wrong-network sends can be unrecoverable.',
        '- Fix: copy the exact receive address for this coin and network from your own wallet, then re-quote.',
        '- Own card to own wallet only. Bank, KYC, confirm and signing taps stay with J.',
        '',
      ].join('\n');
      return writeOut(root, file, body, {
        needle: 'INVALID',
        done: `address rejected for ${symbol}${network ? ` on ${network}` : ''}: ${v.error}`,
      });
    }
  }
  return null;
}

/** Try every business-money shape. Null keeps the model path. */
export function runBusinessMoneyLane(root, prompt, opts = {}) {
  return runCcGuardLane(root, prompt)
    || runSourceQuoteLane(root, prompt)
    || runInvoiceLane(root, prompt)
    || runSubscriptionLane(root, prompt)
    || runPipelineLane(root, prompt)
    || runBalanceEvidenceLane(root, prompt, opts);
}
