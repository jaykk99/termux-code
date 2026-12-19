// Invoice lifecycle: customers, line items, exact totals, tax, discounts and issuing.
import { invoicesCrud, invoiceLinesCrud, customersCrud, paymentsCrud, refundsCrud } from './store.mjs';
import { InvoiceError } from './errors.mjs';
import { calculateInvoice, lineAmounts, parseMoneyInput, formatMoney } from './money.mjs';
import { issueStockForSale, returnStock } from './inventory.mjs';
import { recordAudit } from './audit.mjs';

const today = (now = new Date()) => now.toISOString().slice(0, 10);
const OPEN_STATUSES = ['issued', 'partial'];

function requireCents(value, label, { min = 0 } = {}) {
  const number = typeof value === 'string' && value.trim() !== '' ? parseMoneyInput(value, label) : value;
  if (!Number.isInteger(number)) throw new InvoiceError(`${label} must be integer cents`);
  if (number < min) throw new InvoiceError(`${label} must be at least ${min}`);
  return number;
}

function requireBps(value, label) {
  const number = value === undefined || value === null ? 0 : Number(value);
  if (!Number.isInteger(number) || number < 0 || number > 10000) {
    throw new InvoiceError(`${label} must be whole basis points between 0 and 10000`);
  }
  return number;
}

export function createCustomer(store, input, actorId = 'system') {
  const customer = customersCrud.create(store, {
    name: String(input.name || '').trim(),
    email: String(input.email || '').trim().toLowerCase(),
    phone: input.phone || undefined,
    address: input.address || undefined,
    creditLimitCents: requireCents(input.creditLimitCents ?? 0, 'creditLimitCents'),
    active: input.active !== false,
  });
  recordAudit(store, { actorId, action: 'customer.create', entity: 'customers', entityId: customer.id, detail: `${customer.name} ${customer.email}` });
  return customer;
}

export function listCustomers(store) {
  return customersCrud.list(store, { limit: 1000, offset: 0 }).rows;
}

export function nextInvoiceNumber(store, issueDate = today()) {
  const prefix = `INV-${String(issueDate).slice(0, 7).replace('-', '')}-`;
  const all = invoicesCrud.list(store, { limit: 1000, offset: 0 }).rows;
  let sequence = all.length + 1;
  for (let tries = 0; tries < 10000; tries += 1) {
    const candidate = `${prefix}${String(sequence).padStart(4, '0')}`;
    if (!invoicesCrud.findBy(store, 'number', candidate).length) return candidate;
    sequence += 1;
  }
  throw new InvoiceError('could not allocate an invoice number');
}

export function normalizeLine(store, line, index = 0) {
  if (!line || typeof line !== 'object') throw new InvoiceError(`line ${index + 1} must be an object`);
  const item = line.stockItemId ? store.collection('stock-items').get(line.stockItemId) : null;
  if (line.stockItemId && !item) throw new InvoiceError(`line ${index + 1}: stock item not found: ${line.stockItemId}`);
  const quantity = Number(line.quantity ?? 1);
  if (!Number.isInteger(quantity) || quantity < 1) throw new InvoiceError(`line ${index + 1}: quantity must be a whole number of at least 1`);
  const unitPriceCents = requireCents(
    line.unitPriceCents !== undefined ? line.unitPriceCents : (line.unitPrice !== undefined ? line.unitPrice : (item?.unitPriceCents ?? 0)),
    `line ${index + 1} unitPriceCents`,
  );
  const discountBps = requireBps(line.discountBps ?? 0, `line ${index + 1} discountBps`);
  const taxRateBps = requireBps(line.taxRateBps !== undefined ? line.taxRateBps : (item?.taxRateBps ?? 0), `line ${index + 1} taxRateBps`);
  const description = String(line.description || item?.name || 'Item').trim();
  if (!description) throw new InvoiceError(`line ${index + 1}: description is required`);
  return { stockItemId: item?.id, description, quantity, unitPriceCents, discountBps, taxRateBps };
}

function storeComputedLines(store, invoiceId, computedLines) {
  return computedLines.map((line) => invoiceLinesCrud.create(store, {
    invoiceId,
    stockItemId: line.stockItemId || undefined,
    description: line.description,
    quantity: line.quantity,
    unitPriceCents: line.unitPriceCents,
    discountBps: line.discountBps || 0,
    taxRateBps: line.taxRateBps || 0,
    subtotalCents: line.subtotalCents,
    discountCents: line.discountCents,
    taxCents: line.taxCents,
    totalCents: line.totalCents,
  }));
}

export function createInvoice(store, input, { actorId = 'system', now = new Date().toISOString() } = {}) {
  const customerId = String(input.customerId || '').trim();
  if (!customerId) throw new InvoiceError('customerId is required');
  const customer = customersCrud.get(store, customerId);
  if (!customer) throw new InvoiceError(`customer not found: ${customerId}`);
  if (!customer.active) throw new InvoiceError(`customer ${customer.name} is inactive`);
  const rawLines = Array.isArray(input.lines) ? input.lines : [];
  if (!rawLines.length) throw new InvoiceError('an invoice needs at least one line');
  const discountBps = requireBps(input.discountBps ?? 0, 'discountBps');
  const normalized = rawLines.map((line, index) => normalizeLine(store, line, index));
  const computed = calculateInvoice(normalized, { invoiceDiscountBps: discountBps });
  const issueDate = input.issueDate || today(new Date(now));
  const dueDate = input.dueDate || issueDate;
  if (dueDate < issueDate) throw new InvoiceError('dueDate cannot be before issueDate');
  const currency = String(input.currency || 'CAD').toUpperCase();
  const number = String(input.number || nextInvoiceNumber(store, issueDate));
  const invoice = invoicesCrud.create(store, {
    number,
    customerId,
    status: 'draft',
    issueDate,
    dueDate,
    currency,
    discountBps,
    subtotalCents: computed.subtotalCents,
    discountCents: computed.discountCents,
    taxCents: computed.taxCents,
    totalCents: computed.totalCents,
    paidCents: 0,
    refundedCents: 0,
    balanceCents: computed.totalCents,
    notes: input.notes || undefined,
  });
  const linesWithInvoice = computed.lines.map((line, index) => ({ ...normalized[index], ...line }));
  storeComputedLines(store, invoice.id, linesWithInvoice);
  recordAudit(store, {
    actorId,
    action: 'invoice.create',
    entity: 'invoices',
    entityId: invoice.id,
    detail: `${number} total=${computed.totalCents} lines=${computed.lines.length}`,
  });
  if (input.issue === true) {
    const issued = issueInvoice(store, invoice.id, { actorId, now });
    return issued;
  }
  return invoiceView(store, invoice.id);
}

export function invoiceView(store, invoiceId) {
  const invoice = invoicesCrud.get(store, invoiceId);
  const lines = invoiceLinesCrud.findBy(store, 'invoiceId', invoice.id)
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)) || String(a.id).localeCompare(String(b.id)));
  const payments = paymentsCrud.findBy(store, 'invoiceId', invoice.id)
    .sort((a, b) => String(a.paidAt).localeCompare(String(b.paidAt)) || String(a.id).localeCompare(String(b.id)));
  const refunds = refundsCrud.findBy(store, 'invoiceId', invoice.id)
    .sort((a, b) => String(a.refundedAt).localeCompare(String(b.refundedAt)) || String(a.id).localeCompare(String(b.id)));
  const netPaidCents = invoice.paidCents - invoice.refundedCents;
  const balanceCents = invoice.status === 'void' ? 0 : Math.max(0, invoice.totalCents - netPaidCents);
  return {
    invoice: { ...invoice, netPaidCents, balanceCents },
    lines,
    payments,
    refunds,
    totals: {
      subtotalCents: invoice.subtotalCents,
      discountCents: invoice.discountCents,
      taxCents: invoice.taxCents,
      totalCents: invoice.totalCents,
      paidCents: invoice.paidCents,
      refundedCents: invoice.refundedCents,
      balanceCents,
    },
    display: {
      total: formatMoney(invoice.totalCents, invoice.currency),
      balance: formatMoney(balanceCents, invoice.currency),
    },
  };
}

export function recalculateInvoice(store, invoiceId, actorId = 'system') {
  const invoice = invoicesCrud.get(store, invoiceId);
  const lines = invoiceLinesCrud.findBy(store, 'invoiceId', invoice.id);
  if (!lines.length) {
    const updated = invoicesCrud.update(store, invoice.id, {
      subtotalCents: 0, discountCents: 0, taxCents: 0, totalCents: 0,
      balanceCents: Math.max(0, invoice.paidCents - invoice.refundedCents),
    }, invoice.version);
    return invoiceView(store, updated.id);
  }
  const normalized = lines.map((line) => ({
    stockItemId: line.stockItemId,
    description: line.description,
    quantity: line.quantity,
    unitPriceCents: line.unitPriceCents,
    discountBps: line.discountBps,
    taxRateBps: line.taxRateBps,
  }));
  const computed = calculateInvoice(normalized, { invoiceDiscountBps: invoice.discountBps || 0 });
  lines.forEach((line, index) => {
    const row = computed.lines[index];
    invoiceLinesCrud.update(store, line.id, {
      subtotalCents: row.subtotalCents,
      discountCents: row.discountCents,
      taxCents: row.taxCents,
      totalCents: row.totalCents,
    }, line.version);
  });
  const netPaid = invoice.paidCents - invoice.refundedCents;
  const balanceCents = Math.max(0, computed.totalCents - netPaid);
  let status = invoice.status;
  if (status !== 'void' && status !== 'draft') {
    if (computed.totalCents > 0 && netPaid >= computed.totalCents) status = 'paid';
    else if (netPaid > 0) status = 'partial';
    else status = 'issued';
  }
  invoicesCrud.update(store, invoice.id, {
    subtotalCents: computed.subtotalCents,
    discountCents: computed.discountCents,
    taxCents: computed.taxCents,
    totalCents: computed.totalCents,
    balanceCents,
    status,
  }, invoice.version);
  recordAudit(store, { actorId, action: 'invoice.recalculate', entity: 'invoices', entityId: invoice.id, detail: `total=${computed.totalCents}` });
  return invoiceView(store, invoice.id);
}

export function addInvoiceLine(store, invoiceId, input, actorId = 'system') {
  const invoice = invoicesCrud.get(store, invoiceId);
  if (invoice.status !== 'draft') throw new InvoiceError('lines can only be added to a draft invoice');
  const normalized = normalizeLine(store, input, 0);
  const amounts = lineAmounts(normalized);
  const line = invoiceLinesCrud.create(store, {
    invoiceId: invoice.id,
    stockItemId: normalized.stockItemId || undefined,
    description: normalized.description,
    quantity: normalized.quantity,
    unitPriceCents: normalized.unitPriceCents,
    discountBps: normalized.discountBps,
    taxRateBps: normalized.taxRateBps,
    subtotalCents: amounts.subtotalCents,
    discountCents: amounts.discountCents,
    taxCents: amounts.taxCents,
    totalCents: amounts.totalCents,
  });
  recordAudit(store, { actorId, action: 'invoice.line.add', entity: 'invoice-lines', entityId: line.id, detail: invoice.number });
  return { ...recalculateInvoice(store, invoice.id, actorId), line };
}

export function removeInvoiceLine(store, lineId, actorId = 'system') {
  const line = invoiceLinesCrud.get(store, lineId);
  const invoice = invoicesCrud.get(store, line.invoiceId);
  if (invoice.status !== 'draft') throw new InvoiceError('lines can only be removed from a draft invoice');
  invoiceLinesCrud.remove(store, line.id);
  recordAudit(store, { actorId, action: 'invoice.line.remove', entity: 'invoice-lines', entityId: line.id, detail: invoice.number });
  return recalculateInvoice(store, invoice.id, actorId);
}

export function issueInvoice(store, invoiceId, { actorId = 'system', now = new Date().toISOString() } = {}) {
  const invoice = invoicesCrud.get(store, invoiceId);
  if (invoice.status !== 'draft') throw new InvoiceError(`only draft invoices can be issued (current ${invoice.status})`);
  const lines = invoiceLinesCrud.findBy(store, 'invoiceId', invoice.id);
  if (!lines.length) throw new InvoiceError('cannot issue an invoice with no lines');
  const issuedDate = today(new Date(now));
  const moved = [];
  for (const line of lines) {
    if (!line.stockItemId) continue;
    const item = store.collection('stock-items').get(line.stockItemId);
    if (!item) continue;
    const result = issueStockForSale(store, item.id, line.quantity, {
      reference: invoice.number,
      occurredAt: issuedDate,
      actorId,
    });
    moved.push({ lineId: line.id, stockItemId: item.id, quantity: line.quantity, movementId: result.movement.id });
  }
  const updated = invoicesCrud.update(store, invoice.id, { status: 'issued' }, invoice.version);
  recordAudit(store, { actorId, action: 'invoice.issue', entity: 'invoices', entityId: invoice.id, detail: `${invoice.number} moved=${moved.length}` });
  return { ...invoiceView(store, updated.id), stockMovements: moved };
}

export function voidInvoice(store, invoiceId, { reason = 'voided', actorId = 'system', now = new Date().toISOString() } = {}) {
  const invoice = invoicesCrud.get(store, invoiceId);
  if (invoice.status === 'void') throw new InvoiceError('invoice is already void');
  if (invoice.paidCents > invoice.refundedCents) throw new InvoiceError('refund posted payments before voiding the invoice');
  const lines = invoiceLinesCrud.findBy(store, 'invoiceId', invoice.id);
  const returned = [];
  if (OPEN_STATUSES.includes(invoice.status)) {
    for (const line of lines) {
      if (!line.stockItemId) continue;
      const item = store.collection('stock-items').get(line.stockItemId);
      if (!item) continue;
      const result = returnStock(store, item.id, line.quantity, {
        reference: invoice.number,
        reason: 'invoice voided',
        occurredAt: today(new Date(now)),
        actorId,
      });
      returned.push({ stockItemId: item.id, quantity: line.quantity, movementId: result.movement.id });
    }
  }
  const note = [invoice.notes, `VOID: ${reason}`].filter(Boolean).join(' | ').slice(0, 500);
  const updated = invoicesCrud.update(store, invoice.id, { status: 'void', balanceCents: 0, notes: note }, invoice.version);
  recordAudit(store, { actorId, action: 'invoice.void', entity: 'invoices', entityId: invoice.id, detail: reason });
  return { ...invoiceView(store, updated.id), stockReturned: returned };
}

export function listInvoices(store, { status, customerId, limit = 50, offset = 0 } = {}) {
  let rows = invoicesCrud.list(store, { limit: 1000, offset: 0 }).rows;
  if (status) rows = rows.filter((invoice) => invoice.status === status);
  if (customerId) rows = rows.filter((invoice) => invoice.customerId === customerId);
  rows.sort((a, b) => String(b.issueDate).localeCompare(String(a.issueDate)) || String(b.number).localeCompare(String(a.number)));
  const safeOffset = Math.max(0, Number(offset) || 0);
  const safeLimit = Math.max(1, Math.min(Number(limit) || 50, 500));
  const page = rows.slice(safeOffset, safeOffset + safeLimit);
  return { rows: page.map((invoice) => ({ ...invoice, netPaidCents: invoice.paidCents - invoice.refundedCents })), total: rows.length, limit: safeLimit, offset: safeOffset };
}

export function invoiceSummaryLine(view) {
  const invoice = view.invoice;
  return `${invoice.number} ${invoice.status.padEnd(8)} total=${formatMoney(invoice.totalCents, invoice.currency)} balance=${formatMoney(view.invoice.balanceCents, invoice.currency)}`;
}
