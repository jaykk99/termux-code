// Application services: transactional orchestration around the feature modules.
import * as auth from './auth.mjs';
import * as inventory from './inventory.mjs';
import * as invoices from './invoices.mjs';
import * as payments from './payments.mjs';
import * as csv from './csv.mjs';
import * as reports from './reports.mjs';
import * as migrations from './migrations.mjs';
import { AppError } from './errors.mjs';

function commit(ctx, value) {
  if (ctx?.persist) ctx.persist();
  return value;
}

function transact(ctx, fn) {
  if (!ctx?.store) throw new AppError('application context has no store');
  const result = ctx.store.transaction(() => fn(ctx.store));
  return commit(ctx, result);
}

function actor(actorId) {
  return String(actorId || 'system');
}

export function bootstrapAdmin(ctx, input = {}) {
  return transact(ctx, (store) => {
    const user = auth.bootstrapAdmin(store, input);
    const password = input.password || 'admin-pass-123';
    const login = auth.authenticate(store, user.email, password);
    return { user, token: login.token, expiresAtMs: login.session.expiresAtMs, permissions: login.permissions };
  });
}

export function login(ctx, input = {}) {
  return transact(ctx, (store) => {
    if (!input.email || !input.password) throw new AppError('email and password are required', { code: 'AUTH_INPUT', status: 400 });
    return auth.authenticate(store, input.email, input.password);
  });
}

export function logout(ctx, token) {
  return transact(ctx, (store) => {
    const revoked = auth.logout(store, token);
    return revoked;
  });
}

export function createUser(ctx, input, actorId = 'system') {
  const payload = input || {};
  return transact(ctx, (store) => auth.createUser(store, payload, actor(actorId)));
}

export function changePassword(ctx, userId, currentPassword, newPassword, actorId = 'system') {
  const targetId = String(userId || '').trim();
  return transact(ctx, (store) => auth.changePassword(store, targetId, currentPassword, newPassword, actor(actorId)));
}

export function createStock(ctx, input, actorId = 'system') {
  const payload = { ...(input || {}) };
  return transact(ctx, (store) => inventory.createStockItem(store, payload, actor(actorId)));
}

export function receiveStock(ctx, reference, input, actorId = 'system') {
  const referenceKey = String(reference ?? '').trim();
  return transact(ctx, (store) => inventory.receiveStock(store, referenceKey, input, actor(actorId)));
}

export function adjustStock(ctx, reference, input, actorId = 'system') {
  const target = reference === undefined ? '' : String(reference);
  return transact(ctx, (store) => inventory.adjustStock(store, target, input, actor(actorId)));
}

export function countStock(ctx, reference, input, actorId = 'system') {
  const ref = String(reference ?? '').trim();
  const counted = input || {};
  return transact(ctx, (store) => inventory.countStock(store, ref, counted, actor(actorId)));
}

export function createCustomer(ctx, input, actorId = 'system') {
  const payload = input || {};
  return transact(ctx, (store) => invoices.createCustomer(store, payload, actor(actorId)));
}

export function createInvoice(ctx, input, options = {}) {
  return transact(ctx, (store) => invoices.createInvoice(store, input, {
    actorId: actor(options.actorId),
    now: options.now,
  }));
}

export function addInvoiceLine(ctx, invoiceId, input, actorId = 'system') {
  const invoiceKey = String(invoiceId || '').trim();
  return transact(ctx, (store) => invoices.addInvoiceLine(store, invoiceKey, input || {}, actor(actorId)));
}

export function removeInvoiceLine(ctx, lineId, actorId = 'system') {
  const lineKey = String(lineId || '').trim();
  return transact(ctx, (store) => invoices.removeInvoiceLine(store, lineKey, actor(actorId)));
}

export function issueInvoice(ctx, invoiceId, options = {}) {
  return transact(ctx, (store) => invoices.issueInvoice(store, invoiceId, {
    actorId: actor(options.actorId),
    now: options.now,
  }));
}

export function voidInvoice(ctx, invoiceId, options = {}) {
  return transact(ctx, (store) => invoices.voidInvoice(store, invoiceId, {
    reason: options.reason || 'voided',
    actorId: actor(options.actorId),
    now: options.now,
  }));
}

export function recordPayment(ctx, input, actorId = 'system') {
  const paymentInput = input || {};
  return transact(ctx, (store) => payments.recordPayment(store, paymentInput, { actorId: actor(actorId) }));
}

export function recordRefund(ctx, input, actorId = 'system') {
  const refundInput = input || {};
  return transact(ctx, (store) => payments.recordRefund(store, refundInput, { actorId: actor(actorId) }));
}

export function importCsv(ctx, collectionName, csvText, options = {}) {
  return transact(ctx, (store) => csv.importCollectionCsv(store, collectionName, csvText, {
    keyField: options.keyField,
    mode: options.mode || 'insert',
    dryRun: options.dryRun === true,
    actorId: actor(options.actorId),
  }));
}

export function exportCsv(ctx, collectionName, options = {}) {
  const exported = csv.exportCollectionCsv(ctx.store, collectionName, options);
  return exported;
}

export function dashboard(ctx, options = {}) {
  const report = reports.dashboardReport(ctx.store, options);
  return report;
}

export function verifyIntegrity(ctx) {
  const result = migrations.integrityCheck(ctx.store);
  return result;
}

export function parseLinesInput(raw) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new AppError('lines must be a JSON array of line objects', { code: 'INVOICE_LINES', status: 400 });
  }
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) throw new Error('not an array');
    return parsed;
  } catch (error) {
    throw new AppError('lines must be valid JSON array: ' + error.message, { code: 'INVOICE_LINES', status: 400 });
  }
}
