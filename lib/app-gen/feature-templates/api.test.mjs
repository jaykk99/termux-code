import test from 'node:test';
import assert from 'node:assert/strict';
import { createContext } from '../src/app.mjs';
import { createRouter, ROUTES, HttpError } from '../src/router.mjs';
import { authMiddleware, isPublicPath, bearerFromHeaders } from '../src/middleware.mjs';
import { FEATURE_ROUTES } from '../src/api.mjs';
import { verifyAuditChain } from '../src/audit.mjs';

async function boot() {
  const ctx = createContext({});
  const handle = createRouter(ctx, { middleware: [authMiddleware] });
  const booted = await handle('POST', '/api/auth/bootstrap', { email: 'api@shop.test', password: 'api-pass-123', name: 'API Admin' });
  const login = await handle('POST', '/api/auth/login', { email: 'api@shop.test', password: 'api-pass-123' });
  const headers = { authorization: 'Bearer ' + login.body.token };
  const customer = await handle('POST', '/api/customers', { name: 'API Customer', email: 'customer@example.test' }, headers);
  const stock = await handle('POST', '/api/stock', { sku: 'API-100', name: 'API Widget', quantity: 10, reorderLevel: 2, unitCostCents: 400, unitPriceCents: 5000, taxRateBps: 1300 }, headers);
  return { ctx, handle, headers, booted, login, customer, stock };
}

test('feature routes are registered and public paths skip auth', () => {
  assert.ok(FEATURE_ROUTES.length > 20);
  assert.ok(ROUTES.some((route) => route.path === '/health'));
  assert.equal(isPublicPath('/api/auth/login'), true);
  assert.equal(isPublicPath('/api/invoices'), false);
  assert.equal(bearerFromHeaders({ authorization: 'Bearer abc123' }), 'abc123');
  assert.equal(bearerFromHeaders({}), '');
});

test('API rejects missing token and accepts bootstrap plus login', async () => {
  const ctx = createContext({});
  const handle = createRouter(ctx, { middleware: [authMiddleware] });
  await assert.rejects(() => handle('GET', '/api/invoices'), (error) => error.status === 401);
  const booted = await handle('POST', '/api/auth/bootstrap', { email: 'first@shop.test', password: 'first-pass-1', name: 'First' });
  assert.equal(booted.status, 201);
  assert.equal(booted.body.user.role, 'admin');
  const me = await handle('GET', '/api/auth/me', undefined, { authorization: 'Bearer ' + booted.body.token });
  assert.equal(me.body.user.email, 'first@shop.test');
  assert.equal(me.body.user.passwordHash, undefined);
});

test('API stock endpoints add, receive and value stock', async () => {
  const { handle, headers, stock } = await boot();
  assert.equal(stock.status, 201);
  assert.equal(stock.body.quantity, 10);
  const received = await handle('POST', `/api/stock/${stock.body.id}/receive`, { quantity: 5, reference: 'PO-9' }, headers);
  assert.equal(received.body.item.quantity, 15);
  const listed = await handle('GET', '/api/stock?q=API', undefined, headers);
  assert.equal(listed.body.total, 1);
  const valuation = await handle('GET', '/api/stock/valuation', undefined, headers);
  assert.equal(valuation.body.totalRetailCents, 75000);
});

test('API invoice, payment and refund flow matches exact money', async () => {
  const { handle, headers, customer, stock } = await boot();
  const created = await handle('POST', '/api/invoices', {
    customerId: customer.body.id,
    issueDate: '2026-12-19',
    dueDate: '2027-01-18',
    lines: [{ stockItemId: stock.body.id, quantity: 2 }],
  }, headers);
  assert.equal(created.status, 201);
  assert.equal(created.body.invoice.totalCents, 11300);
  assert.equal(created.body.totals.taxCents, 1300);
  const issued = await handle('POST', `/api/invoices/${created.body.invoice.id}/issue`, {}, headers);
  assert.equal(issued.body.invoice.status, 'issued');
  const paid = await handle('POST', '/api/payments', { invoiceId: created.body.invoice.id, amountCents: 5000, method: 'cash' }, headers);
  assert.equal(paid.body.invoice.status, 'partial');
  assert.equal(paid.body.invoice.balanceCents, 6300);
  const refund = await handle('POST', '/api/refunds', { paymentId: paid.body.payment.id, amountCents: 1000, reason: 'goodwill' }, headers);
  assert.equal(refund.body.invoice.balanceCents, 7300);
  assert.equal(refund.body.invoice.refundedCents, 1000);
});

test('API CSV export/import, reports and audit need permissions', async () => {
  const { ctx, handle, headers } = await boot();
  const exported = await handle('GET', '/api/csv/export/stock-items', undefined, headers);
  assert.equal(exported.body.rows, 1);
  assert.match(exported.body.csv, /API-100/);
  const imported = await handle('POST', '/api/csv/import', {
    collection: 'stock-items',
    csv: 'sku,name,category,quantity,reorderLevel,unitCostCents,unitPriceCents,taxRateBps,active\nCSV-1,CSV Item,general,3,1,100,300,500,true\n',
  }, headers);
  assert.equal(imported.body.imported, 1);
  const report = await handle('GET', '/api/reports/dashboard', undefined, headers);
  assert.equal(report.body.inventory.items, 2);
  const verify = await handle('GET', '/api/audit/verify', undefined, headers);
  assert.equal(verify.body.ok, true);
  const integrity = await handle('GET', '/api/integrity', undefined, headers);
  assert.equal(integrity.body.ok, true);
  const viewer = ctx.store.collection('users').findBy('role', 'viewer').length;
  assert.equal(viewer, 0);
  assert.equal(verifyAuditChain(ctx.store).ok, true);
  const missing = await handle('GET', '/api/nope', undefined, headers).catch((error) => error);
  assert.ok(missing instanceof HttpError);
  assert.equal(missing.status, 404);
});
