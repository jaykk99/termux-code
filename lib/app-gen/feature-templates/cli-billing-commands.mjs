// Customer, invoice, payment and refund CLI command handlers.
import * as services from './services.mjs';
import * as invoices from './invoices.mjs';
import { formatMoney } from './money.mjs';
import { usage, need, refArg, actorFrom } from './cli-support.mjs';

function actorOf(args) {
  const flags = args.flags || {};
  return actorFrom(flags);
}

function requireReference(args, flagName, label) {
  const value = args.positional[0] || args.flags[flagName];
  if (!value) throw usage(`${label} is required`);
  return value;
}

function invoiceSummaryFor(view) {
  const invoice = view.invoice;
  const total = formatMoney(invoice.totalCents, invoice.currency);
  const tax = formatMoney(invoice.taxCents, invoice.currency);
  return { total, tax, number: invoice.number };
}

function customerAddHandler(ctx, args) {
  const customer = services.createCustomer(ctx, {
    name: need(args.flags, 'name'),
    email: need(args.flags, 'email'),
    phone: args.flags.phone,
    address: args.flags.address,
    creditLimitCents: args.flags.creditLimitCents || 0,
  }, actorOf(args));
  return { message: `created customer ${customer.name} (${customer.id})`, data: customer };
}

function invoiceCreateHandler(ctx, args) {
  const customerId = requireReference(args, 'customerId', 'customer id');
  const lines = services.parseLinesInput(need(args.flags, 'lines', 'lines JSON'));
  const view = services.createInvoice(ctx, {
    customerId,
    issueDate: args.flags.issueDate,
    dueDate: args.flags.dueDate,
    discountBps: args.flags.discountBps || 0,
    notes: args.flags.notes,
    issue: args.flags.issue === true,
    lines,
  }, { actorId: actorOf(args) });
  const invoice = view.invoice;
  const summary = invoiceSummaryFor(view);
  const message = `created invoice ${summary.number} id=${invoice.id} status=${invoice.status} total=${summary.total} tax=${summary.tax}`;
  return { message, data: view };
}

function invoiceShowHandler(ctx, args) {
  const id = refArg(args, args.flags, 'id');
  const view = invoices.invoiceView(ctx.store, id);
  return { message: invoices.invoiceSummaryLine(view), data: view };
}

function invoiceIssueHandler(ctx, args) {
  const id = refArg(args, args.flags, 'id');
  const view = services.issueInvoice(ctx, id, { actorId: args.flags.actor || 'cli' });
  return { message: `issued ${view.invoice.number} total=${formatMoney(view.invoice.totalCents, view.invoice.currency)}`, data: view };
}

function invoiceVoidHandler(ctx, args) {
  const id = refArg(args, args.flags, 'id');
  const view = services.voidInvoice(ctx, id, { reason: args.flags.reason || 'voided', actorId: args.flags.actor || 'cli' });
  return { message: `voided ${view.invoice.number}`, data: view };
}

function invoiceListHandler(ctx, args) {
  const result = invoices.listInvoices(ctx.store, { status: args.flags.status, customerId: args.flags.customerId, limit: args.flags.limit, offset: args.flags.offset });
  return { message: `${result.total} invoice(s)`, data: result };
}

function paymentRecordHandler(ctx, args) {
  const invoiceId = requireReference(args, 'invoiceId', 'invoice id');
  const result = services.recordPayment(ctx, {
    invoiceId,
    amountCents: need(args.flags, 'amountCents', 'amountCents'),
    method: args.flags.method || 'cash',
    reference: args.flags.reference,
    paidAt: args.flags.paidAt,
    note: args.flags.note,
  }, actorOf(args));
  return { message: `recorded payment ${result.payment.id} amount=${result.display.amount} balance=${result.display.balance}`, data: result };
}

function refundRecordHandler(ctx, args) {
  const paymentId = requireReference(args, 'paymentId', 'payment id');
  const result = services.recordRefund(ctx, {
    paymentId,
    amountCents: need(args.flags, 'amountCents', 'amountCents'),
    method: args.flags.method,
    reason: args.flags.reason || 'cli refund',
    reference: args.flags.reference,
  }, actorOf(args));
  return { message: `recorded refund ${result.refund.id} amount=${result.display.amount} balance=${result.display.balance}`, data: result };
}

export const BILLING_COMMANDS = {
  'customer-add': { help: 'Create a customer', run: customerAddHandler },
  'invoice-create': { help: 'Create an invoice from JSON lines', run: invoiceCreateHandler },
  'invoice-show': { help: 'Show an invoice with lines and payments', run: invoiceShowHandler },
  'invoice-issue': { help: 'Issue a draft invoice and move stock', run: invoiceIssueHandler },
  'invoice-void': { help: 'Void an invoice and return stock', run: invoiceVoidHandler },
  'invoice-list': { help: 'List invoices', run: invoiceListHandler },
  'payment-record': { help: 'Record a payment against an invoice', run: paymentRecordHandler },
  'refund-record': { help: 'Record a refund against a payment', run: refundRecordHandler },
};
