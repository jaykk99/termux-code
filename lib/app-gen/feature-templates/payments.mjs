// Payments and refunds: exact ledger updates against invoices.
import { paymentsCrud, refundsCrud, invoicesCrud } from './store.mjs';
import { PaymentError } from './errors.mjs';
import { addCents, maxCents, sumCents, formatMoney } from './money.mjs';
import { recordAudit } from './audit.mjs';

export const PAYMENT_METHODS = ['cash', 'card', 'etransfer', 'cheque', 'other'];
const today = (now = new Date()) => now.toISOString().slice(0, 10);

function requireAmount(value, label = 'amountCents') {
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (!Number.isInteger(number) || number < 1) throw new PaymentError(`${label} must be a whole number of cents of at least 1`);
  return number;
}

function requireMethod(method) {
  const value = String(method || 'cash').trim().toLowerCase();
  if (!PAYMENT_METHODS.includes(value)) throw new PaymentError(`unknown payment method ${method}; use ${PAYMENT_METHODS.join(', ')}`);
  return value;
}

function recomputeInvoiceAfterMoney(store, invoice, patch) {
  const paidCents = patch.paidCents !== undefined ? patch.paidCents : invoice.paidCents;
  const refundedCents = patch.refundedCents !== undefined ? patch.refundedCents : invoice.refundedCents;
  const netPaid = paidCents - refundedCents;
  const balanceCents = maxCents(0, invoice.totalCents - netPaid);
  let status = invoice.status;
  if (invoice.status !== 'void' && invoice.status !== 'draft') {
    if (invoice.totalCents > 0 && netPaid >= invoice.totalCents) status = 'paid';
    else if (netPaid > 0) status = 'partial';
    else status = 'issued';
  }
  return invoicesCrud.update(store, invoice.id, {
    paidCents,
    refundedCents,
    balanceCents,
    status,
  }, invoice.version);
}

export function recordPayment(store, input, { actorId = 'system' } = {}) {
  const invoiceId = String(input.invoiceId || '').trim();
  if (!invoiceId) throw new PaymentError('invoiceId is required');
  const invoice = invoicesCrud.get(store, invoiceId);
  if (invoice.status === 'draft') throw new PaymentError('issue the invoice before recording a payment');
  if (invoice.status === 'void') throw new PaymentError('cannot pay a void invoice');
  const amountCents = requireAmount(input.amountCents ?? input.amount, 'amountCents');
  const currentBalance = maxCents(0, invoice.totalCents - invoice.paidCents + invoice.refundedCents);
  if (amountCents > currentBalance) {
    throw new PaymentError(`payment ${amountCents} exceeds invoice balance ${currentBalance}`);
  }
  const method = requireMethod(input.method);
  const paidAt = input.paidAt || today();
  const payment = paymentsCrud.create(store, {
    invoiceId: invoice.id,
    amountCents,
    method,
    reference: input.reference ? String(input.reference).slice(0, 80) : undefined,
    paidAt,
    status: 'posted',
    note: input.note ? String(input.note).slice(0, 300) : undefined,
  });
  const updatedInvoice = recomputeInvoiceAfterMoney(store, invoice, { paidCents: addCents(invoice.paidCents, amountCents) });
  recordAudit(store, {
    actorId,
    action: 'payment.record',
    entity: 'payments',
    entityId: payment.id,
    detail: `${invoice.number} ${amountCents} ${method}`,
  });
  return {
    payment,
    invoice: updatedInvoice,
    display: { amount: formatMoney(amountCents, invoice.currency || 'CAD'), balance: formatMoney(updatedInvoice.balanceCents, invoice.currency || 'CAD') },
  };
}

export function recordRefund(store, input, { actorId = 'system' } = {}) {
  const paymentId = String(input.paymentId || '').trim();
  if (!paymentId) throw new PaymentError('paymentId is required');
  const payment = paymentsCrud.get(store, paymentId);
  if (payment.status !== 'posted') throw new PaymentError('only posted payments can be refunded');
  const invoice = invoicesCrud.get(store, payment.invoiceId);
  if (!invoice) throw new PaymentError(`invoice not found for payment: ${payment.invoiceId}`);
  if (invoice.status === 'void') throw new PaymentError('cannot refund a payment on a void invoice');
  const amountCents = requireAmount(input.amountCents ?? input.amount, 'amountCents');
  const priorRefunds = refundsCrud.findBy(store, 'paymentId', payment.id)
    .filter((refund) => refund.status === 'posted');
  const alreadyRefunded = sumCents(priorRefunds.map((refund) => refund.amountCents));
  const refundable = payment.amountCents - alreadyRefunded;
  if (amountCents > refundable) {
    throw new PaymentError(`refund ${amountCents} exceeds refundable amount ${refundable}`);
  }
  const method = requireMethod(input.method || payment.method);
  const refundedAt = input.refundedAt || input.paidAt || today();
  const refund = refundsCrud.create(store, {
    invoiceId: invoice.id,
    paymentId: payment.id,
    amountCents,
    method,
    reason: String(input.reason || 'customer refund').slice(0, 200),
    refundedAt,
    status: 'posted',
    reference: input.reference ? String(input.reference).slice(0, 80) : payment.reference || undefined,
  });
  const updatedInvoice = recomputeInvoiceAfterMoney(store, invoice, { refundedCents: addCents(invoice.refundedCents, amountCents) });
  recordAudit(store, {
    actorId,
    action: 'refund.record',
    entity: 'refunds',
    entityId: refund.id,
    detail: `${invoice.number} payment=${payment.id} ${amountCents} ${method}`,
  });
  return {
    refund,
    invoice: updatedInvoice,
    display: { amount: formatMoney(amountCents, invoice.currency || 'CAD'), balance: formatMoney(updatedInvoice.balanceCents, invoice.currency || 'CAD') },
  };
}

export function listPayments(store, { invoiceId, method, from, to } = {}) {
  let rows = paymentsCrud.list(store, { limit: 1000, offset: 0 }).rows;
  if (invoiceId) rows = rows.filter((row) => row.invoiceId === invoiceId);
  if (method) rows = rows.filter((row) => row.method === method);
  if (from) rows = rows.filter((row) => row.paidAt >= from);
  if (to) rows = rows.filter((row) => row.paidAt <= to);
  return rows.sort((a, b) => String(a.paidAt).localeCompare(String(b.paidAt)) || String(a.id).localeCompare(String(b.id)));
}

export function listRefunds(store, { invoiceId, paymentId, from, to } = {}) {
  let rows = refundsCrud.list(store, { limit: 1000, offset: 0 }).rows;
  if (invoiceId) rows = rows.filter((row) => row.invoiceId === invoiceId);
  if (paymentId) rows = rows.filter((row) => row.paymentId === paymentId);
  if (from) rows = rows.filter((row) => row.refundedAt >= from);
  if (to) rows = rows.filter((row) => row.refundedAt <= to);
  return rows.sort((a, b) => String(a.refundedAt).localeCompare(String(b.refundedAt)) || String(a.id).localeCompare(String(b.id)));
}

export function invoicePayments(store, invoiceId) {
  return listPayments(store, { invoiceId });
}

export function paymentSummary(store, { from, to } = {}) {
  const payments = listPayments(store, { from, to }).filter((payment) => payment.status === 'posted');
  const refunds = listRefunds(store, { from, to }).filter((refund) => refund.status === 'posted');
  const methods = {};
  for (const method of PAYMENT_METHODS) methods[method] = { payments: 0, refunds: 0, grossCents: 0, refundedCents: 0, netCents: 0 };
  for (const payment of payments) {
    const bucket = methods[payment.method] || methods.other;
    bucket.payments += 1;
    bucket.grossCents = addCents(bucket.grossCents, payment.amountCents);
  }
  for (const refund of refunds) {
    const bucket = methods[refund.method] || methods.other;
    bucket.refunds += 1;
    bucket.refundedCents = addCents(bucket.refundedCents, refund.amountCents);
  }
  for (const bucket of Object.values(methods)) bucket.netCents = bucket.grossCents - bucket.refundedCents;
  const grossCents = sumCents(payments.map((payment) => payment.amountCents));
  const refundedCents = sumCents(refunds.map((refund) => refund.amountCents));
  return {
    paymentCount: payments.length,
    refundCount: refunds.length,
    grossCents,
    refundedCents,
    netCents: grossCents - refundedCents,
    methods,
    payments,
    refunds,
  };
}
