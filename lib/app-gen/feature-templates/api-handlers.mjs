// HTTP feature API handlers: /api/auth, /api/stock, /api/invoices, /api/payments, /api/refunds, /api/reports, /api/csv, /api/audit.
import * as auth from './auth.mjs';
import * as inventory from './inventory.mjs';
import * as invoices from './invoices.mjs';
import * as payments from './payments.mjs';
import * as reports from './reports.mjs';
import * as csv from './csv.mjs';
import * as audit from './audit.mjs';
import * as services from './services.mjs';
import { AppError } from './errors.mjs';

function bodyOf(body) {
  if (body === undefined || body === null) return {};
  if (typeof body !== 'object' || Array.isArray(body)) throw new AppError('request body must be a JSON object', { status: 400 });
  return body;
}

function actorOf(request) {
  return request?.user?.id || 'system';
}

function parsePositiveInteger(value, fallback) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 0) return fallback;
  return number;
}

function parseBooleanQuery(value) {
  if (value === true || value === 'true' || value === '1') return true;
  if (value === false || value === 'false' || value === '0') return false;
  return undefined;
}

function filterDefined(source) {
  const cleaned = {};
  for (const [key, value] of Object.entries(source)) {
    if (value !== undefined && value !== null && value !== '') cleaned[key] = value;
  }
  return cleaned;
}

function pageFromQuery(query = {}) {
  const limit = parsePositiveInteger(query.limit, 50);
  const offset = parsePositiveInteger(query.offset, 0);
  return { limit: limit || 50, offset };
}

function stockFilters(query = {}) {
  const lowOnly = parseBooleanQuery(query.low);
  return filterDefined({ q: query.q, category: query.category, lowOnly });
}

function invoiceFilters(query = {}, page = {}) {
  const base = { limit: page.limit, offset: page.offset };
  const extra = filterDefined({ status: query.status, customerId: query.customerId });
  return { ...base, ...extra };
}

function paymentFilters(query = {}) {
  return filterDefined({ invoiceId: query.invoiceId, method: query.method });
}

function reportRange(query = {}) {
  return filterDefined({ from: query.from, to: query.to });
}

function csvColumnsFromQuery(query = {}) {
  if (!query.fields) return undefined;
  const columns = String(query.fields).split(',').map((field) => field.trim());
  return columns.filter(Boolean);
}

function csvImportOptions(input, request) {
  const options = filterDefined({
    keyField: input.keyField,
    mode: input.mode,
    dryRun: input.dryRun === true ? true : undefined,
    actorId: actorOf(request),
  });
  return options;
}

function auditFilters(query = {}) {
  const limit = parsePositiveInteger(query.limit, 100);
  const base = { action: query.action, entity: query.entity, actorId: query.actorId };
  return filterDefined({ ...base, limit: limit || 100 });
}

export function apiHealth(ctx) {
  return { status: 200, body: { ok: true, app: '__APP_NAME__', suite: true, counts: ctx.store.counts() } };
}

export function apiBootstrap(ctx, params, query, body) {
  const result = services.bootstrapAdmin(ctx, bodyOf(body));
  return { status: 201, body: result };
}

export function apiLogin(ctx, params, query, body) {
  const result = services.login(ctx, bodyOf(body));
  return { status: 200, body: result };
}

export function apiMe(ctx, params, query, body, request) {
  return { status: 200, body: { user: request.user, sessionId: request.session?.id, permissions: request.user.permissions } };
}

export function apiLogout(ctx, params, query, body, request) {
  const result = services.logout(ctx, request.token);
  return { status: 200, body: result };
}

export function apiCreateUser(ctx, params, query, body, request) {
  const user = services.createUser(ctx, bodyOf(body), actorOf(request));
  return { status: 201, body: user };
}

export function apiListUsers(ctx, params, query, body, request) {
  return { status: 200, body: { rows: auth.listUsers(ctx.store), total: auth.listUsers(ctx.store).length } };
}

export function apiCreateStock(ctx, params, query, body, request) {
  const item = services.createStock(ctx, bodyOf(body), actorOf(request));
  return { status: 201, body: item };
}

export function apiReceiveStock(ctx, params, query, body, request) {
  const result = services.receiveStock(ctx, params.id, bodyOf(body), actorOf(request));
  return { status: 200, body: result };
}

export function apiAdjustStock(ctx, params, query, body, request) {
  const result = services.adjustStock(ctx, params.id, bodyOf(body), actorOf(request));
  return { status: 200, body: result };
}

export function apiListStock(ctx, params, query, body, request) {
  const rows = inventory.listStockItems(ctx.store, stockFilters(query));
  const page = pageFromQuery(query);
  return { status: 200, body: { rows: rows.slice(page.offset, page.offset + page.limit), total: rows.length, limit: page.limit, offset: page.offset } };
}

export function apiLowStock(ctx, params, query, body, request) {
  const rows = inventory.lowStockItems(ctx.store);
  return { status: 200, body: { rows, total: rows.length } };
}

export function apiStockValuation(ctx, params, query, body, request) {
  return { status: 200, body: inventory.stockValuation(ctx.store) };
}

export function apiCreateCustomer(ctx, params, query, body, request) {
  const customer = services.createCustomer(ctx, bodyOf(body), actorOf(request));
  return { status: 201, body: customer };
}

export function apiListCustomers(ctx, params, query, body, request) {
  const rows = invoices.listCustomers(ctx.store);
  return { status: 200, body: { rows, total: rows.length } };
}

export function apiCreateInvoice(ctx, params, query, body, request) {
  const input = { ...bodyOf(body) };
  if (typeof input.lines === 'string') input.lines = services.parseLinesInput(input.lines);
  const view = services.createInvoice(ctx, input, { actorId: actorOf(request) });
  return { status: 201, body: view };
}

export function apiListInvoices(ctx, params, query, body, request) {
  const page = pageFromQuery(query);
  return { status: 200, body: invoices.listInvoices(ctx.store, invoiceFilters(query, page)) };
}

export function apiGetInvoice(ctx, params, query, body, request) {
  return { status: 200, body: invoices.invoiceView(ctx.store, params.id) };
}

export function apiIssueInvoice(ctx, params, query, body, request) {
  const view = services.issueInvoice(ctx, params.id, { actorId: actorOf(request) });
  return { status: 200, body: view };
}

export function apiVoidInvoice(ctx, params, query, body, request) {
  const input = bodyOf(body);
  const view = services.voidInvoice(ctx, params.id, { reason: input.reason, actorId: actorOf(request) });
  return { status: 200, body: view };
}

export function apiAddInvoiceLine(ctx, params, query, body, request) {
  const result = services.addInvoiceLine(ctx, params.id, bodyOf(body), actorOf(request));
  return { status: 201, body: result };
}

export function apiRecordPayment(ctx, params, query, body, request) {
  const result = services.recordPayment(ctx, bodyOf(body), actorOf(request));
  return { status: 201, body: result };
}

export function apiListPayments(ctx, params, query, body, request) {
  const rows = payments.listPayments(ctx.store, paymentFilters(query));
  return { status: 200, body: { rows, total: rows.length } };
}

export function apiRecordRefund(ctx, params, query, body, request) {
  const result = services.recordRefund(ctx, bodyOf(body), actorOf(request));
  return { status: 201, body: result };
}

export function apiListRefunds(ctx, params, query, body, request) {
  const rows = payments.listRefunds(ctx.store, { invoiceId: query.invoiceId });
  return { status: 200, body: { rows, total: rows.length } };
}

export function apiReportDashboard(ctx, params, query, body, request) {
  return { status: 200, body: reports.dashboardReport(ctx.store, reportRange(query)) };
}

export function apiReportTax(ctx, params, query, body, request) {
  return { status: 200, body: reports.taxReport(ctx.store, reportRange(query)) };
}

export function apiReportAging(ctx, params, query, body, request) {
  return { status: 200, body: reports.agingReport(ctx.store, { asOf: query.asOf }) };
}

export function apiReportInventory(ctx, params, query, body, request) {
  return { status: 200, body: reports.inventoryReport(ctx.store) };
}

export function apiReportPayments(ctx, params, query, body, request) {
  const range = reportRange(query);
  const summary = payments.paymentSummary(ctx.store, range);
  const refundsReport = reports.refundReport(ctx.store, range);
  return { status: 200, body: { ...summary, refundsReport } };
}

export function apiReportCustomers(ctx, params, query, body, request) {
  const rows = reports.customerReport(ctx.store);
  return { status: 200, body: { rows, total: rows.length } };
}

export function apiExportCsv(ctx, params, query, body, request) {
  const fields = csvColumnsFromQuery(query);
  const exported = services.exportCsv(ctx, params.collection, { fields });
  return { status: 200, body: exported };
}

export function apiImportCsv(ctx, params, query, body, request) {
  const input = bodyOf(body);
  const result = services.importCsv(ctx, input.collection, input.csv, csvImportOptions(input, request));
  return { status: 200, body: result };
}

export function apiListAudit(ctx, params, query, body, request) {
  const result = audit.listAuditEntries(ctx.store, auditFilters(query));
  return { status: 200, body: result };
}

export function apiVerifyAudit(ctx, params, query, body, request) {
  return { status: 200, body: audit.verifyAuditChain(ctx.store) };
}

export function apiIntegrity(ctx, params, query, body, request) {
  return { status: 200, body: services.verifyIntegrity(ctx) };
}

export function apiSelfCheck(ctx) {
  const counts = ctx.store.counts();
  const collectionNames = Object.keys(counts);
  const auditResult = audit.verifyAuditChain(ctx.store);
  const integrity = services.verifyIntegrity(ctx);
  const checks = [
    { name: 'collections', ok: collectionNames.length > 0, detail: `${collectionNames.length} collections` },
    { name: 'audit-chain', ok: Boolean(auditResult.ok), detail: `${auditResult.entries} entries` },
    { name: 'integrity', ok: Boolean(integrity.ok), detail: integrity.checksum },
  ];
  const failed = checks.filter((check) => !check.ok).map((check) => check.name);
  const ok = failed.length === 0;
  return { status: ok ? 200 : 409, body: { ok, checks, failed, total: checks.length } };
}

export function apiCheckSummary(result) {
  if (!result || typeof result !== 'object') return { ok: false, failed: ['result'] };
  const failed = Array.isArray(result.failed) ? result.failed : [];
  const total = Number(result.total) || failed.length;
  if (failed.length === 0) return { ok: true, total, failed };
  return { ok: false, total, failed: failed.map(String) };
}

export function apiPaginationMeta(rows, page) {
  const list = Array.isArray(rows) ? rows : [];
  const total = list.length;
  const returned = Math.max(0, total - page.offset);
  return { total, returned, limit: page.limit, offset: page.offset };
}

export function apiQueryFlag(query, name) {
  const value = query && query[name];
  if (value === undefined || value === null) return false;
  const text = String(value).trim().toLowerCase();
  return text === '1' || text === 'true' || text === 'yes';
}

export function apiHealthDetails(ctx) {
  const counts = ctx.store.counts();
  const totalRecords = Object.values(counts).reduce((sum, count) => sum + Number(count), 0);
  const collections = Object.keys(counts).length;
  const healthy = collections > 0 && totalRecords >= 0;
  return { healthy, collections, totalRecords };
}
