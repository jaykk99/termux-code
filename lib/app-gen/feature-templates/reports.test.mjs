import test from 'node:test';
import assert from 'node:assert/strict';
import { createContext } from '../src/app.mjs';
import { createStockItem } from '../src/inventory.mjs';
import { createCustomer, createInvoice, issueInvoice, voidInvoice } from '../src/invoices.mjs';
import { recordPayment, recordRefund } from '../src/payments.mjs';
import {
  salesSummary, taxReport, agingReport, inventoryReport, refundReport,
  customerReport, dashboardReport, formatReportText, reportCsv,
} from '../src/reports.mjs';

function reportFixture() {
  const ctx = createContext({});
  const item = createStockItem(ctx.store, { sku: 'RPT-1', name: 'Report Widget', category: 'parts', quantity: 10, reorderLevel: 3, unitCostCents: 400, unitPriceCents: 5000, taxRateBps: 1300 });
  const customer = createCustomer(ctx.store, { name: 'Gamma Inc', email: 'gamma@example.test', creditLimitCents: 50000 });
  const invoice = createInvoice(ctx.store, { customerId: customer.id, issueDate: '2026-11-15', dueDate: '2026-11-30', issue: true, lines: [{ stockItemId: item.id, quantity: 2 }] });
  return { ctx, item, customer, invoice: invoice.invoice };
}

test('sales and tax reports use exact invoice cents', () => {
  const { ctx, invoice } = reportFixture();
  const sales = salesSummary(ctx.store, { from: '2026-11-01', to: '2026-11-30' });
  assert.equal(sales.invoiceCount, 1);
  assert.equal(sales.totalCents, invoice.totalCents);
  assert.equal(sales.taxCents, 1300);
  assert.equal(sales.byStatus.issued, 1);
  const tax = taxReport(ctx.store, { from: '2026-11-01', to: '2026-11-30' });
  assert.equal(tax.lineCount, 1);
  assert.equal(tax.taxableCents, 10000);
  assert.equal(tax.taxCents, 1300);
  assert.equal(tax.byRate[0].taxRateBps, 1300);
});

test('void invoices are excluded from sales and tax reports', () => {
  const { ctx, customer, invoice } = reportFixture();
  const extra = createInvoice(ctx.store, { customerId: customer.id, issueDate: '2026-11-16', dueDate: '2026-11-30', issue: true, lines: [{ description: 'Misc', quantity: 1, unitPriceCents: 2000, taxRateBps: 500 }] });
  voidInvoice(ctx.store, extra.invoice.id, { reason: 'mistake' });
  const sales = salesSummary(ctx.store, { from: '2026-11-01', to: '2026-11-30' });
  assert.equal(sales.invoiceCount, 2);
  assert.equal(sales.voidCount, 1);
  assert.equal(sales.totalCents, invoice.totalCents);
  const tax = taxReport(ctx.store, { from: '2026-11-01', to: '2026-11-30' });
  assert.equal(tax.lineCount, 1);
});

test('aging report buckets overdue balances by days past due', () => {
  const { ctx, invoice } = reportFixture();
  const current = agingReport(ctx.store, { asOf: '2026-11-20' });
  assert.equal(current.totalOutstandingCents, invoice.balanceCents);
  assert.equal(current.buckets.current.invoiceCount, 1);
  const late = agingReport(ctx.store, { asOf: '2026-12-10' });
  assert.equal(late.buckets.days1to30.invoiceCount, 1);
  assert.equal(late.rows[0].daysPastDue, 10);
  const old = agingReport(ctx.store, { asOf: '2027-04-01' });
  assert.equal(old.buckets.over90.invoiceCount, 1);
});

test('inventory report shows valuation and low stock', () => {
  const { ctx } = reportFixture();
  const report = inventoryReport(ctx.store);
  assert.equal(report.items, 1);
  assert.equal(report.totalUnits, 8);
  assert.equal(report.totalCostCents, 3200);
  assert.equal(report.totalRetailCents, 40000);
  assert.equal(report.lowStockCount, 0);
  createStockItem(ctx.store, { sku: 'LOW-1', name: 'Low Item', category: 'parts', quantity: 1, reorderLevel: 5, unitCostCents: 100, unitPriceCents: 300, taxRateBps: 0 });
  const after = inventoryReport(ctx.store);
  assert.equal(after.lowStockCount, 1);
  assert.equal(after.lowStock[0].shortBy, 4);
});

test('payment, refund and customer reports combine ledgers', () => {
  const { ctx, invoice, customer } = reportFixture();
  const paid = recordPayment(ctx.store, { invoiceId: invoice.id, amountCents: 6000, method: 'cash', paidAt: '2026-11-20' });
  recordRefund(ctx.store, { paymentId: paid.payment.id, amountCents: 1000, method: 'cash', reason: 'partial return', refundedAt: '2026-11-21' });
  const refunds = refundReport(ctx.store, { from: '2026-11-01', to: '2026-11-30' });
  assert.equal(refunds.refundCount, 1);
  assert.equal(refunds.refundedCents, 1000);
  const customers = customerReport(ctx.store);
  const row = customers.find((entry) => entry.customerId === customer.id);
  assert.equal(row.balanceCents, invoice.totalCents - 5000);
  assert.equal(row.paidCents, 6000);
  assert.equal(row.overLimit, false);
});

test('dashboard and report formatting produce readable output', () => {
  const { ctx } = reportFixture();
  const dashboard = dashboardReport(ctx.store);
  assert.equal(dashboard.sales.invoiceCount, 1);
  assert.equal(dashboard.aging.totalOutstandingCents, dashboard.sales.balanceCents);
  assert.equal(dashboard.inventory.items, 1);
  const text = formatReportText('dashboard', dashboard);
  assert.match(text, /Report: dashboard/);
  assert.match(text, /outstanding:/);
  const taxText = formatReportText('tax', taxReport(ctx.store));
  assert.match(taxText, /taxable/);
  const csv = reportCsv('tax', taxReport(ctx.store));
  assert.match(csv, /taxRateBps,lineCount/);
});
