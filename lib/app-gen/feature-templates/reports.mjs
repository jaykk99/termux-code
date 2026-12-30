// Business reports: sales, tax, aging, inventory, payments, refunds and customers.
import { invoicesCrud, invoiceLinesCrud, customersCrud } from './store.mjs';
import { addCents, sumCents, formatMoney, applyBps } from './money.mjs';
import { lowStockItems, stockValuation } from './inventory.mjs';
import { paymentSummary } from './payments.mjs';
import { groupSumCents } from './query.mjs';
import { stringifyCsv } from './csv.mjs';

const today = (now = new Date()) => now.toISOString().slice(0, 10);

function inWindow(dateText, from, to) {
  if (!dateText) return !from && !to;
  if (from && dateText < from) return false;
  if (to && dateText > to) return false;
  return true;
}

function daysBetween(fromDate, toDate) {
  const ms = Date.parse(`${toDate}T00:00:00Z`) - Date.parse(`${fromDate}T00:00:00Z`);
  return Math.floor(ms / 86400000);
}

export function salesSummary(store, { from = '', to = '' } = {}) {
  const invoices = invoicesCrud.list(store, { limit: 1000, offset: 0 }).rows
    .filter((invoice) => inWindow(invoice.issueDate, from, to));
  const byStatus = {};
  let subtotalCents = 0;
  let discountCents = 0;
  let taxCents = 0;
  let totalCents = 0;
  let paidCents = 0;
  let refundedCents = 0;
  let balanceCents = 0;
  let voidCount = 0;
  for (const invoice of invoices) {
    byStatus[invoice.status] = (byStatus[invoice.status] || 0) + 1;
    if (invoice.status === 'void') { voidCount += 1; continue; }
    subtotalCents = addCents(subtotalCents, invoice.subtotalCents);
    discountCents = addCents(discountCents, invoice.discountCents);
    taxCents = addCents(taxCents, invoice.taxCents);
    totalCents = addCents(totalCents, invoice.totalCents);
    paidCents = addCents(paidCents, invoice.paidCents);
    refundedCents = addCents(refundedCents, invoice.refundedCents);
    balanceCents = addCents(balanceCents, invoice.balanceCents);
  }
  return {
    from, to,
    invoiceCount: invoices.length,
    voidCount,
    byStatus,
    subtotalCents,
    discountCents,
    taxCents,
    totalCents,
    paidCents,
    refundedCents,
    netPaidCents: paidCents - refundedCents,
    balanceCents,
  };
}

export function taxReport(store, { from = '', to = '' } = {}) {
  const invoiceMap = new Map(invoicesCrud.list(store, { limit: 1000, offset: 0 }).rows.map((invoice) => [invoice.id, invoice]));
  const lines = invoiceLinesCrud.list(store, { limit: 1000, offset: 0 }).rows;
  const buckets = new Map();
  let taxableCents = 0;
  let taxCents = 0;
  let lineCount = 0;
  for (const line of lines) {
    const invoice = invoiceMap.get(line.invoiceId);
    if (!invoice || invoice.status === 'void') continue;
    if (!inWindow(invoice.issueDate, from, to)) continue;
    const rate = line.taxRateBps || 0;
    const lineTaxable = line.subtotalCents - line.discountCents;
    const bucket = buckets.get(rate) || { taxRateBps: rate, lineCount: 0, taxableCents: 0, taxCents: 0 };
    bucket.lineCount += 1;
    bucket.taxableCents = addCents(bucket.taxableCents, lineTaxable);
    bucket.taxCents = addCents(bucket.taxCents, line.taxCents);
    buckets.set(rate, bucket);
    taxableCents = addCents(taxableCents, lineTaxable);
    taxCents = addCents(taxCents, line.taxCents);
    lineCount += 1;
  }
  return {
    from, to, lineCount, taxableCents, taxCents,
    byRate: [...buckets.values()].sort((a, b) => a.taxRateBps - b.taxRateBps),
  };
}

export function agingReport(store, { asOf = today() } = {}) {
  const buckets = {
    current: { label: 'current', invoiceCount: 0, balanceCents: 0 },
    days1to30: { label: '1-30', invoiceCount: 0, balanceCents: 0 },
    days31to60: { label: '31-60', invoiceCount: 0, balanceCents: 0 },
    days61to90: { label: '61-90', invoiceCount: 0, balanceCents: 0 },
    over90: { label: '90+', invoiceCount: 0, balanceCents: 0 },
  };
  const rows = [];
  let totalOutstandingCents = 0;
  for (const invoice of invoicesCrud.list(store, { limit: 1000, offset: 0 }).rows) {
    if (!['issued', 'partial'].includes(invoice.status) || invoice.balanceCents <= 0) continue;
    const daysPastDue = Math.max(0, daysBetween(invoice.dueDate, asOf));
    let key = 'current';
    if (daysPastDue > 90) key = 'over90';
    else if (daysPastDue > 60) key = 'days61to90';
    else if (daysPastDue > 30) key = 'days31to60';
    else if (daysPastDue > 0) key = 'days1to30';
    buckets[key].invoiceCount += 1;
    buckets[key].balanceCents = addCents(buckets[key].balanceCents, invoice.balanceCents);
    totalOutstandingCents = addCents(totalOutstandingCents, invoice.balanceCents);
    rows.push({ invoiceId: invoice.id, number: invoice.number, customerId: invoice.customerId,
      dueDate: invoice.dueDate, daysPastDue, balanceCents: invoice.balanceCents, bucket: buckets[key].label });
  }
  rows.sort((a, b) => b.daysPastDue - a.daysPastDue || b.balanceCents - a.balanceCents);
  return { asOf, totalOutstandingCents, buckets, rows };
}

export function inventoryReport(store) {
  const valuation = stockValuation(store);
  const lowStock = lowStockItems(store);
  return {
    items: valuation.items,
    totalUnits: valuation.totalUnits,
    totalCostCents: valuation.totalCostCents,
    totalRetailCents: valuation.totalRetailCents,
    projectedMarginCents: valuation.projectedMarginCents,
    lowStockCount: lowStock.length,
    lowStock,
    categories: valuation.categories,
  };
}

export function refundReport(store, { from = '', to = '' } = {}) {
  const summary = paymentSummary(store, { from, to });
  const byMethod = Object.entries(summary.methods)
    .filter(([, bucket]) => bucket.refunds > 0)
    .map(([method, bucket]) => ({ method, refundCount: bucket.refunds, refundedCents: bucket.refundedCents }));
  return {
    from, to,
    refundCount: summary.refundCount,
    refundedCents: summary.refundedCents,
    grossCents: summary.grossCents,
    netCents: summary.netCents,
    byMethod,
    refunds: summary.refunds,
  };
}

export function customerReport(store) {
  const customers = customersCrud.list(store, { limit: 1000, offset: 0 }).rows;
  const invoices = invoicesCrud.list(store, { limit: 1000, offset: 0 }).rows.filter((invoice) => invoice.status !== 'void');
  const byCustomer = new Map();
  for (const customer of customers) {
    byCustomer.set(customer.id, { customerId: customer.id, name: customer.name, email: customer.email,
      invoiceCount: 0, totalCents: 0, paidCents: 0, balanceCents: 0, creditLimitCents: customer.creditLimitCents });
  }
  for (const invoice of invoices) {
    const bucket = byCustomer.get(invoice.customerId);
    if (!bucket) continue;
    bucket.invoiceCount += 1;
    bucket.totalCents = addCents(bucket.totalCents, invoice.totalCents);
    bucket.paidCents = addCents(bucket.paidCents, invoice.paidCents);
    bucket.balanceCents = addCents(bucket.balanceCents, invoice.balanceCents);
  }
  return [...byCustomer.values()]
    .map((row) => ({ ...row, overLimit: row.creditLimitCents > 0 && row.balanceCents > row.creditLimitCents }))
    .sort((a, b) => b.balanceCents - a.balanceCents || a.name.localeCompare(b.name));
}

export function dashboardReport(store, { from = '', to = '', asOf = today() } = {}) {
  const sales = salesSummary(store, { from, to });
  const tax = taxReport(store, { from, to });
  const aging = agingReport(store, { asOf });
  const inventory = inventoryReport(store);
  const payments = paymentSummary(store, { from, to });
  const refunds = refundReport(store, { from, to });
  const customers = customerReport(store);
  return {
    generatedAt: new Date().toISOString(),
    range: { from, to },
    sales,
    tax,
    aging: { totalOutstandingCents: aging.totalOutstandingCents, buckets: aging.buckets },
    inventory,
    payments: { paymentCount: payments.paymentCount, grossCents: payments.grossCents,
      refundedCents: payments.refundedCents, netCents: payments.netCents },
    refunds: { refundCount: refunds.refundCount, refundedCents: refunds.refundedCents },
    customers: customers.slice(0, 10),
    counts: store.counts(),
  };
}

export function taxableByRate(store, rows) {
  const tax = taxReport(store);
  const lookup = new Map(tax.byRate.map((row) => [row.taxRateBps, row.taxCents]));
  return rows.map((row) => ({ ...row, taxCents: lookup.get(row.taxRateBps) || 0 }));
}

export function formatReportText(name, data) {
  const lines = [`Report: ${name}`];
  if (name === 'dashboard') {
    lines.push(`  sales: ${data.sales.invoiceCount} invoices, total ${formatMoney(data.sales.totalCents)}, tax ${formatMoney(data.sales.taxCents)}`);
    lines.push(`  outstanding: ${formatMoney(data.aging.totalOutstandingCents)}, payments net ${formatMoney(data.payments.netCents)}`);
    lines.push(`  inventory: ${data.inventory.items} items, ${data.inventory.totalUnits} units, retail ${formatMoney(data.inventory.totalRetailCents)}, low stock ${data.inventory.lowStockCount}`);
    lines.push(`  customers: ${data.customers.length} shown`);
  } else if (name === 'tax') {
    lines.push(`  taxable ${formatMoney(data.taxableCents)}, tax ${formatMoney(data.taxCents)} over ${data.lineCount} lines`);
    for (const row of data.byRate) {
      lines.push(`  rate ${(row.taxRateBps / 100).toFixed(2)}%: ${row.lineCount} lines, taxable ${formatMoney(row.taxableCents)}, tax ${formatMoney(row.taxCents)}`);
    }
  } else if (name === 'aging') {
    lines.push(`  as of ${data.asOf}, outstanding ${formatMoney(data.totalOutstandingCents)}`);
    for (const bucket of Object.values(data.buckets)) {
      lines.push(`  ${bucket.label.padEnd(8)} invoices=${bucket.invoiceCount} balance=${formatMoney(bucket.balanceCents)}`);
    }
  } else if (name === 'inventory') {
    lines.push(`  items=${data.items} units=${data.totalUnits} cost=${formatMoney(data.totalCostCents)} retail=${formatMoney(data.totalRetailCents)} low=${data.lowStockCount}`);
    for (const row of data.lowStock) lines.push(`  low ${row.sku} ${row.name} qty=${row.quantity} reorder=${row.reorderLevel}`);
  } else if (name === 'payments') {
    lines.push(`  payments=${data.paymentCount} gross=${formatMoney(data.grossCents)} refunds=${formatMoney(data.refundedCents)} net=${formatMoney(data.netCents)}`);
    for (const [method, bucket] of Object.entries(data.methods)) {
      if (bucket.payments || bucket.refunds) lines.push(`  ${method}: payments=${bucket.payments} refunds=${bucket.refunds} net=${formatMoney(bucket.netCents)}`);
    }
  } else {
    lines.push(`  ${JSON.stringify(data)}`);
  }
  return lines.join('\n');
}

export function reportCsv(name, data) {
  if (name === 'tax') return stringifyCsv(data.byRate, ['taxRateBps', 'lineCount', 'taxableCents', 'taxCents']);
  if (name === 'aging') return stringifyCsv(data.rows, ['number', 'customerId', 'dueDate', 'daysPastDue', 'balanceCents', 'bucket']);
  if (name === 'inventory') return stringifyCsv(data.lowStock, ['sku', 'name', 'quantity', 'reorderLevel', 'shortBy', 'reorderValueCents']);
  if (name === 'payments') {
    const rows = Object.entries(data.methods).map(([method, bucket]) => ({ method, ...bucket }));
    return stringifyCsv(rows, ['method', 'payments', 'refunds', 'grossCents', 'refundedCents', 'netCents']);
  }
  return stringifyCsv([{ metric: 'totalCents', value: data.sales?.totalCents || sumCents([]) }]);
}
