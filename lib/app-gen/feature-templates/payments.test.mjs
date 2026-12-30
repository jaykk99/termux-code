import test from 'node:test';
import assert from 'node:assert/strict';
import { createContext } from '../src/app.mjs';
import { createStockItem } from '../src/inventory.mjs';
import { createCustomer, createInvoice } from '../src/invoices.mjs';
import {
  recordPayment, recordRefund, listPayments, listRefunds, paymentSummary,
} from '../src/payments.mjs';
import { PaymentError } from '../src/errors.mjs';

function paymentFixture() {
  const ctx = createContext({});
  const item = createStockItem(ctx.store, { sku: 'SVC-100', name: 'Service', quantity: 5, unitCostCents: 100, unitPriceCents: 10000, taxRateBps: 1300 });
  const customer = createCustomer(ctx.store, { name: 'Beta Co', email: 'beta@example.test' });
  const invoice = createInvoice(ctx.store, { customerId: customer.id, issueDate: '2026-12-19', dueDate: '2026-12-31', issue: true, lines: [{ stockItemId: item.id, quantity: 1 }] });
  return { ctx, invoice: invoice.invoice, item, customer };
}

test('partial and full payments update invoice balance and status', () => {
  const { ctx, invoice } = paymentFixture();
  assert.equal(invoice.totalCents, 11300);
  const first = recordPayment(ctx.store, { invoiceId: invoice.id, amountCents: 5000, method: 'cash', paidAt: '2026-12-19' }, { actorId: 'tester' });
  assert.equal(first.invoice.paidCents, 5000);
  assert.equal(first.invoice.balanceCents, 6300);
  assert.equal(first.invoice.status, 'partial');
  const second = recordPayment(ctx.store, { invoiceId: invoice.id, amountCents: 6300, method: 'card', reference: 'TX-9' });
  assert.equal(second.invoice.paidCents, 11300);
  assert.equal(second.invoice.balanceCents, 0);
  assert.equal(second.invoice.status, 'paid');
  assert.equal(listPayments(ctx.store, { invoiceId: invoice.id }).length, 2);
});

test('payments cannot exceed balance or target draft/void invoices', () => {
  const { ctx, invoice } = paymentFixture();
  assert.throws(() => recordPayment(ctx.store, { invoiceId: invoice.id, amountCents: 20000 }), /exceeds invoice balance/);
  assert.throws(() => recordPayment(ctx.store, { invoiceId: invoice.id, amountCents: 0 }), PaymentError);
  assert.throws(() => recordPayment(ctx.store, { invoiceId: invoice.id, amountCents: 100, method: 'crypto' }), /unknown payment method/);
  const draft = createInvoice(ctx.store, { customerId: invoice.customerId, lines: [{ description: 'Thing', quantity: 1, unitPriceCents: 500, taxRateBps: 0 }] });
  assert.throws(() => recordPayment(ctx.store, { invoiceId: draft.invoice.id, amountCents: 100 }), /issue the invoice/);
});

test('refunds reverse payments, restore balance and recalculate status', () => {
  const { ctx, invoice } = paymentFixture();
  const paid = recordPayment(ctx.store, { invoiceId: invoice.id, amountCents: 11300, method: 'etransfer', paidAt: '2026-12-19' });
  const refund = recordRefund(ctx.store, { paymentId: paid.payment.id, amountCents: 3000, reason: 'returned item', method: 'etransfer', refundedAt: '2026-12-20' });
  assert.equal(refund.refund.status, 'posted');
  assert.equal(refund.invoice.refundedCents, 3000);
  assert.equal(refund.invoice.balanceCents, 3000);
  assert.equal(refund.invoice.status, 'partial');
  assert.throws(() => recordRefund(ctx.store, { paymentId: paid.payment.id, amountCents: 9000 }), /exceeds refundable/);
  const rest = recordRefund(ctx.store, { paymentId: paid.payment.id, amountCents: 8300, reason: 'full return' });
  assert.equal(rest.invoice.refundedCents, 11300);
  assert.equal(rest.invoice.balanceCents, 11300);
  assert.equal(rest.invoice.status, 'issued');
  assert.equal(listRefunds(ctx.store, { invoiceId: invoice.id }).length, 2);
});

test('payment summary groups exact totals by method', () => {
  const { ctx, invoice } = paymentFixture();
  const first = recordPayment(ctx.store, { invoiceId: invoice.id, amountCents: 6000, method: 'cash', paidAt: '2026-12-19' });
  recordPayment(ctx.store, { invoiceId: invoice.id, amountCents: 5300, method: 'card', paidAt: '2026-12-19' });
  recordRefund(ctx.store, { paymentId: first.payment.id, amountCents: 1000, method: 'cash', reason: 'adjustment', refundedAt: '2026-12-20' });
  const summary = paymentSummary(ctx.store);
  assert.equal(summary.paymentCount, 2);
  assert.equal(summary.refundCount, 1);
  assert.equal(summary.grossCents, 11300);
  assert.equal(summary.refundedCents, 1000);
  assert.equal(summary.netCents, 10300);
  assert.equal(summary.methods.cash.netCents, 5000);
  assert.equal(summary.methods.card.netCents, 5300);
});
