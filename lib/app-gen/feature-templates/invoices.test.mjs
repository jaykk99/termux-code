import test from 'node:test';
import assert from 'node:assert/strict';
import { createContext } from '../src/app.mjs';
import { createStockItem } from '../src/inventory.mjs';
import {
  createCustomer, createInvoice, issueInvoice, voidInvoice, invoiceView, listInvoices,
  addInvoiceLine, removeInvoiceLine, recalculateInvoice, nextInvoiceNumber,
} from '../src/invoices.mjs';
import { InvoiceError } from '../src/errors.mjs';

function invoiceFixture() {
  const ctx = createContext({});
  const widget = createStockItem(ctx.store, { sku: 'WID-100', name: 'Widget', quantity: 20, unitCostCents: 300, unitPriceCents: 10000, taxRateBps: 1300 });
  const bolt = createStockItem(ctx.store, { sku: 'BLT-200', name: 'Bolt', quantity: 50, unitCostCents: 20, unitPriceCents: 5000, taxRateBps: 500 });
  const customer = createCustomer(ctx.store, { name: 'Acme Ltd', email: 'ap@acme.test', phone: '+1 204 555 0100' });
  return { ctx, widget, bolt, customer };
}

test('customer and invoice creation compute tax and discounts exactly', () => {
  const { ctx, widget, bolt, customer } = invoiceFixture();
  const view = createInvoice(ctx.store, {
    customerId: customer.id,
    issueDate: '2026-12-19',
    dueDate: '2027-01-18',
    discountBps: 500,
    lines: [
      { stockItemId: widget.id, quantity: 2 },
      { stockItemId: bolt.id, quantity: 2, discountBps: 1000 },
    ],
  });
  assert.equal(view.invoice.status, 'draft');
  assert.equal(view.invoice.number, 'INV-202612-0001');
  assert.equal(view.lines.length, 2);
  assert.equal(view.totals.subtotalCents, 30000);
  assert.equal(view.totals.taxCents, view.lines.reduce((sum, line) => sum + line.taxCents, 0));
  assert.equal(view.totals.totalCents, view.totals.subtotalCents - view.totals.discountCents + view.totals.taxCents);
  assert.equal(view.invoice.balanceCents, view.totals.totalCents);
  assert.match(view.display.total, /\$/);
  assert.equal(nextInvoiceNumber(ctx.store, '2026-12-19'), 'INV-202612-0002');
});

test('issuing an invoice deducts stock and records movements', () => {
  const { ctx, widget, customer } = invoiceFixture();
  const draft = createInvoice(ctx.store, { customerId: customer.id, issueDate: '2026-12-19', dueDate: '2026-12-31', lines: [{ stockItemId: widget.id, quantity: 3 }] });
  const issued = issueInvoice(ctx.store, draft.invoice.id, { actorId: 'tester' });
  assert.equal(issued.invoice.status, 'issued');
  assert.equal(issued.stockMovements.length, 1);
  assert.equal(ctx.store.collection('stock-items').get(widget.id).quantity, 17);
  assert.throws(() => issueInvoice(ctx.store, draft.invoice.id), /only draft/);
});

test('draft lines can be added, removed and recalculated', () => {
  const { ctx, widget, bolt, customer } = invoiceFixture();
  const draft = createInvoice(ctx.store, { customerId: customer.id, issueDate: '2026-12-19', dueDate: '2026-12-31', lines: [{ stockItemId: widget.id, quantity: 1 }] });
  const added = addInvoiceLine(ctx.store, draft.invoice.id, { stockItemId: bolt.id, quantity: 2, discountBps: 500 });
  assert.equal(added.lines.length, 2);
  assert.equal(added.totals.subtotalCents, 20000);
  const lineId = added.lines.find((line) => line.stockItemId === bolt.id).id;
  const removed = removeInvoiceLine(ctx.store, lineId);
  assert.equal(removed.lines.length, 1);
  assert.equal(removed.totals.subtotalCents, 10000);
  const recalculated = recalculateInvoice(ctx.store, draft.invoice.id);
  assert.equal(recalculated.totals.totalCents, 11300);
});

test('invoice validation rejects bad input and missing customer', () => {
  const { ctx, customer } = invoiceFixture();
  assert.throws(() => createInvoice(ctx.store, { customerId: customer.id, lines: [] }), InvoiceError);
  assert.throws(() => createInvoice(ctx.store, { customerId: 'missing', lines: [{ description: 'X', quantity: 1 }] }), /not found/);
  assert.throws(() => createInvoice(ctx.store, { customerId: customer.id, lines: [{ description: 'X', quantity: 0 }] }), /at least 1/);
  assert.throws(() => createInvoice(ctx.store, { customerId: customer.id, issueDate: '2026-12-20', dueDate: '2026-12-19', lines: [{ description: 'X', quantity: 1 }] }), /dueDate/);
});

test('voiding returns stock and listing filters by status', () => {
  const { ctx, widget, customer } = invoiceFixture();
  const issued = createInvoice(ctx.store, { customerId: customer.id, issueDate: '2026-12-19', dueDate: '2026-12-31', issue: true, lines: [{ stockItemId: widget.id, quantity: 4 }] });
  assert.equal(ctx.store.collection('stock-items').get(widget.id).quantity, 16);
  const voided = voidInvoice(ctx.store, issued.invoice.id, { reason: 'customer cancelled' });
  assert.equal(voided.invoice.status, 'void');
  assert.equal(voided.invoice.balanceCents, 0);
  assert.equal(ctx.store.collection('stock-items').get(widget.id).quantity, 20);
  assert.match(voided.invoice.notes, /VOID: customer cancelled/);
  assert.equal(listInvoices(ctx.store, { status: 'void' }).total, 1);
  assert.equal(invoiceView(ctx.store, issued.invoice.id).invoice.status, 'void');
});
