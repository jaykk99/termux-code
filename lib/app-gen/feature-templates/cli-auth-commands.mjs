// Auth, user and stock CLI command handlers.
import * as services from './services.mjs';
import * as inventory from './inventory.mjs';
import { formatMoney } from './money.mjs';
import { usage, need, actorFrom } from './cli-support.mjs';

function actorOf(args) {
  const flags = args.flags || {};
  return actorFrom(flags);
}

function stockReference(args) {
  const value = args.positional[0] || args.flags.id || args.flags.sku;
  if (!value) throw usage('stock item id or sku is required');
  return value;
}

function numberOrZero(value) {
  if (value === undefined || value === null || value === '') return 0;
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return number;
}

function stockCreateInput(flags) {
  const numeric = (name) => numberOrZero(flags[name]);
  const input = {
    sku: need(flags, 'sku'), name: need(flags, 'name'), category: flags.category || 'general',
    quantity: numeric('quantity'), reorderLevel: numeric('reorderLevel'), unitCostCents: numeric('unitCostCents'),
    unitPriceCents: numeric('unitPriceCents'), taxRateBps: numeric('taxRateBps'),
  };
  input.reason = flags.reason;
  return input;
}

function adjustmentMessage(item, delta) {
  const before = item.quantity - delta;
  const sign = delta >= 0 ? '+' : '';
  return `adjusted ${item.sku} by ${sign}${delta}; qty ${before} -> ${item.quantity}`;
}

function receiveInput(flags) {
  const quantity = need(flags, 'quantity', 'quantity');
  const unitCostCents = flags.unitCostCents;
  const reference = flags.reference;
  const reason = flags.reason;
  return { quantity, unitCostCents, reference, reason };
}

function adjustInput(flags) {
  const delta = need(flags, 'delta', 'delta');
  const reference = flags.reference;
  const reason = flags.reason;
  return { delta, reference, reason };
}

function stockListFilters(flags) {
  const query = flags.q;
  const category = flags.category;
  const lowOnly = flags.low === true;
  return { q: query, category, lowOnly };
}

function countSummary(label, rows) {
  const total = rows.length;
  const data = { rows, total };
  return { message: `${total} ${label}`, data };
}

function valuationMessage(valuation) {
  const items = valuation.items;
  const units = valuation.totalUnits;
  const cost = formatMoney(valuation.totalCostCents);
  const retail = formatMoney(valuation.totalRetailCents);
  return `inventory: ${items} items, ${units} units, cost ${cost}, retail ${retail}`;
}

function bootstrapAdminHandler(ctx, args) {
  const result = services.bootstrapAdmin(ctx, {
    email: need(args.flags, 'email'),
    password: need(args.flags, 'password'),
    name: args.flags.name || 'Administrator',
  });
  return { message: `bootstrapped admin ${result.user.email} (${result.user.role}); token=${result.token}`, data: result };
}

function loginHandler(ctx, args) {
  const result = services.login(ctx, { email: need(args.flags, 'email'), password: need(args.flags, 'password') });
  return { message: `logged in ${result.user.email} role=${result.user.role} token=${result.token}`, data: result };
}

function userCreateHandler(ctx, args) {
  const user = services.createUser(ctx, {
    email: need(args.flags, 'email'),
    password: need(args.flags, 'password'),
    name: args.flags.name || 'User',
    role: args.flags.role || 'clerk',
  }, actorOf(args));
  return { message: `created user ${user.email} role=${user.role}`, data: user };
}

function stockAddHandler(ctx, args) {
  const input = stockCreateInput(args.flags);
  const item = services.createStock(ctx, input, actorOf(args));
  return { message: `stock item ${item.sku} created with qty ${item.quantity}`, data: item };
}

function stockReceiveHandler(ctx, args) {
  const reference = stockReference(args);
  const input = receiveInput(args.flags);
  const result = services.receiveStock(ctx, reference, input, actorOf(args));
  return { message: `received ${result.movement.quantity} of ${result.item.sku}; qty now ${result.item.quantity}`, data: result };
}

function stockAdjustHandler(ctx, args) {
  const reference = stockReference(args);
  const input = adjustInput(args.flags);
  const result = services.adjustStock(ctx, reference, input, actorOf(args));
  return { message: adjustmentMessage(result.item, input.delta), data: result };
}

function stockListHandler(ctx, args) {
  const filters = stockListFilters(args.flags);
  const rows = inventory.listStockItems(ctx.store, filters);
  return countSummary('stock item(s)', rows);
}

function lowStockHandler(ctx) {
  const rows = inventory.lowStockItems(ctx.store);
  return countSummary('low stock item(s)', rows);
}

function stockValuationHandler(ctx) {
  const valuation = inventory.stockValuation(ctx.store);
  const message = valuationMessage(valuation);
  return { message, data: valuation };
}

export const AUTH_STOCK_COMMANDS = {
  'bootstrap-admin': { help: 'Create the first admin user and session', run: bootstrapAdminHandler },
  'login': { help: 'Log in with email and password', run: loginHandler },
  'user-create': { help: 'Create a user with a role', run: userCreateHandler },
  'stock-add': { help: 'Create a stock item (with optional initial quantity)', run: stockAddHandler },
  'stock-receive': { help: 'Receive stock for an item id or sku', run: stockReceiveHandler },
  'stock-adjust': { help: 'Adjust stock by a signed delta', run: stockAdjustHandler },
  'stock-list': { help: 'List stock items', run: stockListHandler },
  'low-stock': { help: 'List items at or below reorder level', run: lowStockHandler },
  'stock-valuation': { help: 'Show inventory valuation', run: stockValuationHandler },
};

export function stockListSummary(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const totalUnits = list.reduce((sum, item) => sum + item.quantity, 0);
  const categories = new Set(list.map((item) => item.category));
  const names = [...categories].sort();
  return { count: list.length, totalUnits, categories: names };
}

export function stockReorderSummary(rows) {
  const low = rows.filter((item) => item.quantity <= item.reorderLevel);
  const shortUnits = low.reduce((sum, item) => sum + (item.reorderLevel - item.quantity), 0);
  return { lowCount: low.length, shortUnits };
}

export function stockSkuList(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const skus = list.map((item) => item.sku).filter(Boolean);
  return skus.sort();
}
