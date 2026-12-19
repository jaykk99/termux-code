// Schema migrations, integrity checks and deterministic snapshot checksums.
import { createHash } from 'node:crypto';
import { COLLECTIONS, invoicesCrud } from './store.mjs';
import { invoiceLinesCrud, stockItemsCrud, paymentsCrud, refundsCrud } from './store.mjs';
import { verifyAuditChain } from './audit.mjs';
import { maxCents, sumCents } from './money.mjs';

export const CURRENT_SCHEMA_VERSION = 3;

export const MIGRATIONS = [
  {
    version: 2,
    name: 'backfill-invoice-balances',
    up(store) {
      const invoices = invoicesCrud.list(store, { limit: 1000, offset: 0 }).rows;
      let changed = 0;
      for (const invoice of invoices) {
        const netPaid = invoice.paidCents - invoice.refundedCents;
        const expected = invoice.status === 'void' ? 0 : maxCents(0, invoice.totalCents - netPaid);
        if (invoice.balanceCents !== expected) {
          invoicesCrud.update(store, invoice.id, { balanceCents: expected }, invoice.version);
          changed += 1;
        }
      }
      return changed;
    },
  },
  {
    version: 3,
    name: 'normalize-stock-quantities',
    up(store) {
      const items = stockItemsCrud.list(store, { limit: 1000, offset: 0 }).rows;
      let changed = 0;
      for (const item of items) {
        if (!Number.isInteger(item.quantity) || item.quantity < 0) {
          stockItemsCrud.update(store, item.id, { quantity: 0 }, item.version);
          changed += 1;
        }
      }
      return changed;
    },
  },
];

export function collectionCounts(store) {
  return store.counts();
}

export function runMigrations(store, { fromVersion = 1 } = {}) {
  const applied = [];
  for (const migration of MIGRATIONS) {
    if (migration.version <= fromVersion) continue;
    const changed = migration.up(store);
    applied.push({ version: migration.version, name: migration.name, changed });
  }
  return { fromVersion, toVersion: CURRENT_SCHEMA_VERSION, applied };
}

export function verifyInvoiceTotals(store) {
  const invoices = invoicesCrud.list(store, { limit: 1000, offset: 0 }).rows;
  const lines = invoiceLinesCrud.list(store, { limit: 1000, offset: 0 }).rows;
  const byInvoice = new Map();
  for (const line of lines) {
    if (!byInvoice.has(line.invoiceId)) byInvoice.set(line.invoiceId, []);
    byInvoice.get(line.invoiceId).push(line);
  }
  const issues = [];
  for (const invoice of invoices) {
    const invoiceLines = byInvoice.get(invoice.id) || [];
    if (!invoiceLines.length) {
      if (invoice.totalCents !== 0) issues.push({ invoiceId: invoice.id, field: 'lines', message: 'invoice has total but no lines' });
      continue;
    }
    const subtotal = sumCents(invoiceLines.map((line) => line.subtotalCents));
    const discount = sumCents(invoiceLines.map((line) => line.discountCents));
    const tax = sumCents(invoiceLines.map((line) => line.taxCents));
    const total = sumCents(invoiceLines.map((line) => line.totalCents));
    if (subtotal !== invoice.subtotalCents) issues.push({ invoiceId: invoice.id, field: 'subtotalCents', message: `${invoice.subtotalCents} != ${subtotal}` });
    if (discount !== invoice.discountCents) issues.push({ invoiceId: invoice.id, field: 'discountCents', message: `${invoice.discountCents} != ${discount}` });
    if (tax !== invoice.taxCents) issues.push({ invoiceId: invoice.id, field: 'taxCents', message: `${invoice.taxCents} != ${tax}` });
    if (total !== invoice.totalCents) issues.push({ invoiceId: invoice.id, field: 'totalCents', message: `${invoice.totalCents} != ${total}` });
    if (subtotal - discount + tax !== total) issues.push({ invoiceId: invoice.id, field: 'equation', message: 'subtotal - discount + tax != total' });
    const expectedBalance = invoice.status === 'void' ? 0 : maxCents(0, total - invoice.paidCents + invoice.refundedCents);
    if (expectedBalance !== invoice.balanceCents) issues.push({ invoiceId: invoice.id, field: 'balanceCents', message: `${invoice.balanceCents} != ${expectedBalance}` });
  }
  return { ok: issues.length === 0, invoiceCount: invoices.length, lineCount: lines.length, issues };
}

export function verifyMoneyLedger(store) {
  const payments = paymentsCrud.list(store, { limit: 1000, offset: 0 }).rows;
  const refunds = refundsCrud.list(store, { limit: 1000, offset: 0 }).rows;
  const issues = [];
  for (const refund of refunds) {
    const payment = payments.find((row) => row.id === refund.paymentId);
    if (!payment) issues.push({ refundId: refund.id, message: 'refund references a missing payment' });
    else if (refund.amountCents > payment.amountCents) issues.push({ refundId: refund.id, message: 'refund exceeds payment amount' });
  }
  return { ok: issues.length === 0, paymentCount: payments.length, refundCount: refunds.length, issues };
}

export function snapshotChecksum(store) {
  const data = store.snapshot();
  const stable = {};
  for (const name of Object.keys(data).sort()) {
    stable[name] = [...(data[name] || [])].sort((a, b) => String(a.id).localeCompare(String(b.id)));
  }
  return createHash('sha256').update(JSON.stringify(stable)).digest('hex');
}

export function integrityCheck(store) {
  const missing = Object.keys(COLLECTIONS).filter((name) => !store.collections.has(name));
  const invoiceCheck = verifyInvoiceTotals(store);
  const ledgerCheck = verifyMoneyLedger(store);
  const audit = verifyAuditChain(store);
  const issues = [];
  if (missing.length) issues.push('missing collections: ' + missing.join(', '));
  if (!invoiceCheck.ok) issues.push(`${invoiceCheck.issues.length} invoice total issue(s)`);
  if (!ledgerCheck.ok) issues.push(`${ledgerCheck.issues.length} payment ledger issue(s)`);
  if (!audit.ok) issues.push(`audit chain broken at entry ${audit.brokenAt}`);
  return {
    ok: issues.length === 0,
    schemaVersion: CURRENT_SCHEMA_VERSION,
    counts: store.counts(),
    checksum: snapshotChecksum(store),
    invoiceCheck,
    ledgerCheck,
    audit,
    issues,
  };
}
