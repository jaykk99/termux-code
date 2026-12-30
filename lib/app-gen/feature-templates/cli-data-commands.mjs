// CSV, report, audit and integrity CLI command handlers.
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as services from './services.mjs';
import * as reports from './reports.mjs';
import * as audit from './audit.mjs';
import * as migrations from './migrations.mjs';
import * as payments from './payments.mjs';
import { formatMoney } from './money.mjs';
import { usage, need, reportData } from './cli-support.mjs';

function csvFieldsFromArg(raw) {
  if (!raw) return undefined;
  const fields = String(raw).split(',').map((field) => field.trim());
  return fields.filter(Boolean);
}

function csvExportHandler(ctx, args) {
  const collection = need(args.flags, 'collection');
  const fields = csvFieldsFromArg(args.flags.fields);
  const result = services.exportCsv(ctx, collection, { fields });
  let file = '';
  if (args.flags.file || args.flags.out) {
    file = resolve(process.cwd(), args.flags.file || args.flags.out);
    writeFileSync(file, result.csv, 'utf8');
  }
  return { message: `exported ${result.rows} row(s) from ${collection}${file ? ` to ${file}` : ''}`, data: { ...result, file } };
}

function csvImportHandler(ctx, args) {
  const collection = need(args.flags, 'collection');
  let text = args.flags.csv;
  if (args.flags.file) text = readFileSync(resolve(process.cwd(), args.flags.file), 'utf8');
  if (!text) throw usage('--file or --csv is required');
  const result = services.importCsv(ctx, collection, text, {
    keyField: args.flags.keyField,
    mode: args.flags.mode || 'insert',
    dryRun: args.flags.dryRun === true,
    actorId: args.flags.actor || 'cli',
  });
  return { message: `imported ${result.imported} updated ${result.updated} skipped ${result.skipped} row(s) into ${collection}`, data: result };
}

function reportDashboardHandler(ctx, args) {
  const range = { from: args.flags.from, to: args.flags.to };
  return reportData('dashboard', reports.dashboardReport(ctx.store, range));
}

function reportTaxHandler(ctx, args) {
  const data = reports.taxReport(ctx.store, { from: args.flags.from, to: args.flags.to });
  return reportData('tax', data);
}

function reportAgingHandler(ctx, args) {
  const asOf = args.flags.asOf || args.flags.as;
  const data = reports.agingReport(ctx.store, { asOf });
  return reportData('aging', data);
}

function reportInventoryHandler(ctx) {
  const data = reports.inventoryReport(ctx.store);
  return reportData('inventory', data);
}

function reportPaymentsHandler(ctx, args) {
  return reportData('payments', payments.paymentSummary(ctx.store, { from: args.flags.from, to: args.flags.to }));
}

function reportCustomersHandler(ctx) {
  const rows = reports.customerReport(ctx.store);
  const summary = { rows, total: rows.length };
  const lines = [`Report: customers (${rows.length})`];
  for (const row of rows) lines.push(`  ${row.name}: invoices=${row.invoiceCount} billed=${formatMoney(row.totalCents)} balance=${formatMoney(row.balanceCents)}`);
  return { message: lines.join('\n'), data: summary };
}

function auditListHandler(ctx, args) {
  const result = audit.listAuditEntries(ctx.store, { action: args.flags.action, entity: args.flags.entity, actorId: args.flags.actorId, limit: args.flags.limit });
  return { message: `${result.total} audit entr(ies)`, data: result };
}

function auditVerifyHandler(ctx) {
  const result = audit.verifyAuditChain(ctx.store);
  return { message: result.ok ? `audit chain ok (${result.entries} entries)` : `audit chain broken at ${result.brokenAt}`, data: result };
}

function integrityCheckHandler(ctx) {
  const result = migrations.integrityCheck(ctx.store);
  return { message: result.ok ? `integrity ok checksum=${result.checksum}` : `integrity issues: ${result.issues.join('; ')}`, data: result };
}

export const DATA_COMMANDS = {
  'csv-export': { help: 'Export a collection to CSV', run: csvExportHandler },
  'csv-import': { help: 'Import CSV rows into a collection', run: csvImportHandler },
  'report-dashboard': { help: 'Print the combined dashboard report', run: reportDashboardHandler },
  'report-tax': { help: 'Print the tax report', run: reportTaxHandler },
  'report-aging': { help: 'Print the receivables aging report', run: reportAgingHandler },
  'report-inventory': { help: 'Print the inventory report', run: reportInventoryHandler },
  'report-payments': { help: 'Print the payments/refunds report', run: reportPaymentsHandler },
  'report-customers': { help: 'Print the customer balance report', run: reportCustomersHandler },
  'audit-list': { help: 'List audit log entries', run: auditListHandler },
  'audit-verify': { help: 'Verify the audit hash chain', run: auditVerifyHandler },
  'integrity-check': { help: 'Verify invoice totals, ledger and audit chain', run: integrityCheckHandler },
};
