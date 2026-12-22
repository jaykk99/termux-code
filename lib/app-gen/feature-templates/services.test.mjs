import test from 'node:test';
import assert from 'node:assert/strict';
import { createContext } from '../src/app.mjs';
import * as services from '../src/services.mjs';
import * as invoices from '../src/invoices.mjs';
import * as audit from '../src/audit.mjs';
import * as migrations from '../src/migrations.mjs';
import { runMigrations, integrityCheck, snapshotChecksum } from '../src/migrations.mjs';
import { formatMoney } from '../src/money.mjs';

function setup() {
  const ctx = createContext({});
  const admin = services.bootstrapAdmin(ctx, { email: 'admin@shop.test', password: 'admin-pass-1', name: 'Admin' });
  const customer = services.createCustomer(ctx, { name: 'Delta Shop', email: 'delta@example.test', creditLimitCents: 100000 }, admin.user.id);
  const item = services.createStock(ctx, { sku: 'INV-10', name: 'Invoice Item', quantity: 10, reorderLevel: 2, unitCostCents: 1000, unitPriceCents: 5000, taxRateBps: 1300 }, admin.user.id);
  return { ctx, admin, customer, item };
}

test('service workflow creates invoice, issues stock, pays and refunds', () => {
  const { ctx, admin, customer, item } = setup();
  const created = services.createInvoice(ctx, {
    customerId: customer.id,
    issueDate: '2026-12-19',
    dueDate: '2027-01-18',
    lines: [{ stockItemId: item.id, quantity: 2 }],
  }, { actorId: admin.user.id });
  assert.equal(created.invoice.totalCents, 11300);
  assert.equal(created.totals.taxCents, 1300);
  const issued = services.issueInvoice(ctx, created.invoice.id, { actorId: admin.user.id });
  assert.equal(issued.invoice.status, 'issued');
  assert.equal(ctx.store.collection('stock-items').get(item.id).quantity, 8);
  const paid = services.recordPayment(ctx, { invoiceId: created.invoice.id, amountCents: 11300, method: 'card', reference: 'CARD-1', paidAt: '2026-12-19' }, admin.user.id);
  assert.equal(paid.invoice.status, 'paid');
  assert.equal(paid.invoice.balanceCents, 0);
  const refunded = services.recordRefund(ctx, { paymentId: paid.payment.id, amountCents: 1300, reason: 'tax adjustment', refundedAt: '2026-12-20' }, admin.user.id);
  assert.equal(refunded.invoice.status, 'partial');
  assert.equal(refunded.invoice.balanceCents, 1300);
  const view = invoices.invoiceView(ctx.store, created.invoice.id);
  assert.equal(view.payments.length, 1);
  assert.equal(view.refunds.length, 1);
  assert.equal(view.totals.balanceCents, 1300);
});

test('transaction rolls back a failed multi-step invoice operation', () => {
  const { ctx, customer, item } = setup();
  const beforeCount = ctx.store.counts().invoices;
  assert.throws(() => ctx.store.transaction(() => {
    invoices.createInvoice(ctx.store, { customerId: customer.id, lines: [{ stockItemId: item.id, quantity: 1 }] });
    throw new Error('rollback test');
  }), /rollback test/);
  assert.equal(ctx.store.counts().invoices, beforeCount);
  assert.equal(ctx.store.collection('stock-items').get(item.id).quantity, 10);
});

test('login, user creation and password enforcement work through services', () => {
  const { ctx, admin } = setup();
  const login = services.login(ctx, { email: 'admin@shop.test', password: 'admin-pass-1' });
  assert.equal(login.user.role, 'admin');
  assert.equal(login.permissions[0], '*');
  const clerk = services.createUser(ctx, { email: 'clerk@shop.test', password: 'clerk-pass-1', name: 'Clerk', role: 'clerk' }, admin.user.id);
  assert.equal(clerk.role, 'clerk');
  assert.throws(() => services.login(ctx, { email: 'clerk@shop.test', password: 'wrong-pass-1' }), /invalid email or password/);
  assert.equal(services.logout(ctx, login.token).revoked, true);
});

test('CSV import/export services round trip stock items', () => {
  const { ctx, admin } = setup();
  const exported = services.exportCsv(ctx, 'stock-items');
  assert.equal(exported.rows, 1);
  assert.match(exported.csv, /INV-10/);
  const csvText = [
    'sku,name,category,quantity,reorderLevel,unitCostCents,unitPriceCents,taxRateBps,active',
    'NEW-20,New Item,general,5,1,250,900,500,true',
  ].join('\n');
  const imported = services.importCsv(ctx, 'stock-items', csvText, { actorId: admin.user.id });
  assert.equal(imported.imported, 1);
  assert.equal(imported.ok, true);
  assert.equal(ctx.store.collection('stock-items').findBy('sku', 'NEW-20')[0].quantity, 5);
});

test('migrations, integrity and audit chain stay consistent', () => {
  const { ctx } = setup();
  const run = runMigrations(ctx.store, { fromVersion: 1 });
  assert.equal(run.toVersion, migrations.CURRENT_SCHEMA_VERSION);
  assert.equal(run.applied.length, 2);
  const integrity = integrityCheck(ctx.store);
  assert.equal(integrity.ok, true, integrity.issues.join('; '));
  assert.match(integrity.checksum, /^[0-9a-f]{64}$/);
  assert.equal(snapshotChecksum(ctx.store), integrity.checksum);
  assert.equal(audit.verifyAuditChain(ctx.store).ok, true);
  const dashboard = services.dashboard(ctx);
  assert.equal(dashboard.inventory.items, 1);
  assert.equal(formatMoney(1000), '$10.00 CAD');
});
