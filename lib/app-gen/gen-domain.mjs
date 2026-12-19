import { cap, js, header, collectionByName, cid } from './spec-util.mjs';

// Domain generator: the part the model actually designs. It fills
// status transitions, tax rate, price/deposit/discount fields and
// closed/overdue statuses in the spec; this emits the pricing,
// transition, overdue and reporting logic around those choices.
// A model can also hand-edit the generated domain.mjs afterwards -
// it is ordinary code with no markers to preserve.

export function generateDomain(spec) {
  const d = spec.domain || {};
  const primary = collectionByName(spec, d.primary) || spec.collections[0];
  const S = cap(primary.singular);
  const statusField = d.statusField || 'status';
  const transitions = d.transitions || {};
  const statuses = Object.keys(transitions);
  return `${header(spec, 'domain rules for ' + primary.name)}
import { ConflictError, NotFoundError } from './store.mjs';
import { validate${S}CrossField } from './validation.mjs';

export const TRANSITIONS = ${js(transitions)};
export const TAX_RATE_BPS = ${d.taxRateBps ?? 0};
export const OVERDUE_STATUSES = ${js(d.overdueStatuses || [])};
export const CLOSED_STATUSES = ${js(d.closedStatuses || [])};
export const ALL_STATUSES = ${js(statuses)};

export function allowedTransitions(from) {
  return [...(TRANSITIONS[from] || [])];
}
export function canTransition(from, to) {
  return allowedTransitions(from).includes(to);
}
export function transition${S}(store, id, to, now = new Date().toISOString()) {
  const collection = store.collection('${primary.name}');
  const record = collection.get(id);
  if (!record) throw new NotFoundError('${primary.singular}', id);
  if (!ALL_STATUSES.includes(to)) {
    throw new ConflictError('unknown ${statusField}: ' + to + ' (one of ' + ALL_STATUSES.join(', ') + ')');
  }
  if (record.${statusField} === to) return record;
  if (!canTransition(record.${statusField}, to)) {
    throw new ConflictError('cannot move ${primary.singular} from ' + record.${statusField} + ' to ' + to +
      '; allowed: ' + (allowedTransitions(record.${statusField}).join(', ') || 'none'));
  }
  const patch = { ${statusField}: to };
  return collection.update(id, patch, record.version, now);
}
export function priceBreakdown(record) {
  const gross = record.${d.priceField || 'priceCents'} || 0;
  const discountPercent = record.${d.discountField || 'discountPercent'} || 0;
  const discount = Math.round(gross * discountPercent / 100);
  const subtotal = gross - discount;
  const tax = Math.round(subtotal * TAX_RATE_BPS / 10000);
  const total = subtotal + tax;
  const deposit = record.${d.depositField || 'depositCents'} || 0;
  return { grossCents: gross, discountCents: discount, subtotalCents: subtotal,
    taxCents: tax, totalCents: total, depositCents: deposit,
    balanceCents: Math.max(0, total - deposit) };
}
export function formatMoney(cents, currency = ${js(spec.app.currency || 'CAD')}) {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(Math.round(cents));
  const dollars = Math.floor(abs / 100).toLocaleString('en-CA');
  const remainder = String(abs % 100).padStart(2, '0');
  return sign + '$' + dollars + '.' + remainder + ' ' + currency;
}
export function isOverdue(record, today = new Date().toISOString().slice(0, 10)) {
  if (!OVERDUE_STATUSES.includes(record.${statusField})) return false;
  const deadline = record.dueDate || record.scheduledDate;
  return Boolean(deadline && deadline < today);
}
export function daysOverdue(record, today = new Date().toISOString().slice(0, 10)) {
  if (!isOverdue(record, today)) return 0;
  const deadline = record.dueDate || record.scheduledDate;
  const ms = Date.parse(today + 'T00:00:00Z') - Date.parse(deadline + 'T00:00:00Z');
  return Math.floor(ms / 86400000);
}
export function isClosed(record) {
  return CLOSED_STATUSES.includes(record.${statusField});
}
export function validateAndPrice(record) {
  validate${S}CrossField(record);
  return { ...record, pricing: priceBreakdown(record) };
}
export function summarize${cap(cid(primary.name))}(store, today = new Date().toISOString().slice(0, 10)) {
  const rows = store.collection('${primary.name}').all();
  const byStatus = {};
  for (const status of ALL_STATUSES) byStatus[status] = 0;
  let quotedCents = 0;
  let invoicedCents = 0;
  let paidCents = 0;
  let outstandingCents = 0;
  let overdueCount = 0;
  let crewHours = 0;
  for (const record of rows) {
    byStatus[record.${statusField}] = (byStatus[record.${statusField}] || 0) + 1;
    const pricing = priceBreakdown(record);
    if (record.${statusField} === 'quoted') quotedCents += pricing.totalCents;
    if (record.${statusField} === 'invoiced') {
      invoicedCents += pricing.totalCents;
      outstandingCents += pricing.balanceCents;
    }
    if (record.${statusField} === 'paid') paidCents += pricing.totalCents;
    if (isOverdue(record, today)) overdueCount++;
    if (!isClosed(record) && record.estimatedHours) crewHours += record.estimatedHours;
  }
  return { total: rows.length, byStatus, quotedCents, invoicedCents, paidCents,
    outstandingCents, overdueCount, openCrewHours: Math.round(crewHours * 10) / 10,
    counts: store.counts() };
}
export function overdue${cap(cid(primary.name))}(store, today = new Date().toISOString().slice(0, 10)) {
  return store.collection('${primary.name}').all()
    .filter((record) => isOverdue(record, today))
    .map((record) => ({ ...record, daysOverdue: daysOverdue(record, today) }))
    .sort((a, b) => b.daysOverdue - a.daysOverdue);
}
export function upcoming${cap(cid(primary.name))}(store, { from, days = 14 } = {}) {
  const start = from || new Date().toISOString().slice(0, 10);
  const endDate = new Date(Date.parse(start + 'T00:00:00Z') + days * 86400000);
  const end = endDate.toISOString().slice(0, 10);
  return store.collection('${primary.name}').all()
    .filter((record) => record.scheduledDate && record.scheduledDate >= start &&
      record.scheduledDate <= end && !isClosed(record))
    .sort((a, b) => a.scheduledDate < b.scheduledDate ? -1 : 1);
}
export function lowStockParts(store) {
  if (!store.counts().parts) return [];
  const parts = store.collection('parts');
  return parts.all()
    .filter((part) => !part.discontinued && part.quantity <= (part.reorderLevel || 0))
    .map((part) => ({ ...part, shortBy: (part.reorderLevel || 0) - part.quantity,
      reorderCostCents: Math.max(0, (part.reorderLevel || 0) - part.quantity) * (part.unitCostCents || 0) }))
    .sort((a, b) => b.shortBy - a.shortBy);
}
export function customerExposure(store, customerId) {
  const jobs = store.collection('${primary.name}').findBy('customerId', customerId);
  let outstandingCents = 0;
  let openCount = 0;
  for (const job of jobs) {
    if (isClosed(job)) continue;
    openCount++;
    outstandingCents += priceBreakdown(job).balanceCents;
  }
  const customer = store.counts().customers ? store.collection('customers').get(customerId) : null;
  const creditLimitCents = customer?.creditLimitCents || 0;
  return { customerId, jobs: jobs.length, openCount, outstandingCents,
    creditLimitCents, overLimit: creditLimitCents > 0 && outstandingCents > creditLimitCents };
}
export function stockStatus(record) {
  if (typeof record.quantity !== 'number') return 'unknown';
  if (record.quantity <= 0) return 'out';
  if (record.quantity <= (record.reorderPoint ?? record.reorderLevel ?? 0)) return 'low';
  return 'in';
}
export function valuationByCategory(store) {
  const rows = store.collection('${primary.name}').all();
  const byCategory = {};
  let totalCents = 0;
  let totalUnits = 0;
  for (const record of rows) {
    const category = record.category || record.folder || 'uncategorized';
    const units = typeof record.quantity === 'number' ? record.quantity : 1;
    const unitCents = record.unitPriceCents ?? record.${d.priceField || 'priceCents'} ?? 0;
    const valueCents = units * unitCents;
    if (!byCategory[category]) byCategory[category] = { category, count: 0, units: 0, valueCents: 0 };
    byCategory[category].count += 1;
    byCategory[category].units += units;
    byCategory[category].valueCents += valueCents;
    totalCents += valueCents;
    totalUnits += units;
  }
  return { totalCents, totalUnits, categories: Object.values(byCategory)
    .sort((a, b) => b.valueCents - a.valueCents) };
}
export function restockSuggestions(store) {
  return store.collection('${primary.name}').all()
    .filter((record) => stockStatus(record) !== 'in' && stockStatus(record) !== 'unknown')
    .map((record) => {
      const point = record.reorderPoint ?? record.reorderLevel ?? 0;
      const suggested = Math.max(point * 2 - record.quantity, point - record.quantity + 1, 1);
      return { id: record.id, name: record.name || record.title || record.id,
        quantity: record.quantity, reorderPoint: point, status: stockStatus(record),
        suggestedOrderQuantity: suggested,
        estimatedCostCents: suggested * (record.unitPriceCents ?? 0) };
    })
    .sort((a, b) => a.quantity - b.quantity);
}
function csvCell(value) {
  const text = Array.isArray(value) ? value.join(';') : String(value ?? '');
  return /[",\\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}
export function toCsv(rows, fields) {
  const cols = fields || [...new Set(rows.flatMap((row) => Object.keys(row)))];
  const lines = [cols.join(',')];
  for (const row of rows) lines.push(cols.map((col) => csvCell(row[col])).join(','));
  return lines.join('\\n') + '\\n';
}
export function fromCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const src = String(text ?? '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (ch !== '\\r') cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const [header, ...body] = rows.filter((r) => r.some((c) => c !== ''));
  if (!header) return [];
  return body.map((cells) => Object.fromEntries(header.map((h, i) => [h, cells[i] ?? ''])));
}
export function adjustQuantity(store, id, delta) {
  const collection = store.collection('${primary.name}');
  const record = collection.get(id);
  if (!record) throw new NotFoundError('${primary.singular} not found: ' + id);
  if (typeof record.quantity !== 'number') {
    throw new ConflictError('${primary.singular} has no quantity to adjust');
  }
  const next = record.quantity + delta;
  if (next < 0) throw new ConflictError('quantity cannot go below zero');
  return collection.update(id, { quantity: next }, record.version);
}
`;
}
