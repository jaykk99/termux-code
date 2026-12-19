// Inventory operations: stock items, receipts, issues, adjustments and valuation.
import { stockItemsCrud, stockMovementsCrud } from './store.mjs';
import { InventoryError } from './errors.mjs';
import { applyBps, mulInt, sumCents, formatMoney } from './money.mjs';
import { recordAudit } from './audit.mjs';

export const MOVEMENT_KINDS = ['receipt', 'sale', 'adjustment', 'return', 'count'];
const today = (now = new Date()) => now.toISOString().slice(0, 10);

export function requireWhole(value, label, { min = 0 } = {}) {
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (!Number.isInteger(number)) throw new InventoryError(`${label} must be a whole number`);
  if (number < min) throw new InventoryError(`${label} must be at least ${min}`);
  return number;
}

export function resolveStockItem(store, reference) {
  const key = String(reference ?? '').trim();
  if (!key) throw new InventoryError('a stock item id or sku is required');
  const byId = store.collection('stock-items').get(key);
  if (byId) return byId;
  const bySku = stockItemsCrud.findBy(store, 'sku', key.toUpperCase())[0];
  if (bySku) return bySku;
  throw new InventoryError(`stock item not found: ${key}`);
}

export function createStockItem(store, input, actorId = 'system') {
  const quantity = requireWhole(input.quantity ?? 0, 'quantity');
  const reorderLevel = requireWhole(input.reorderLevel ?? 0, 'reorderLevel');
  const unitCostCents = requireWhole(input.unitCostCents ?? 0, 'unitCostCents');
  const unitPriceCents = requireWhole(input.unitPriceCents ?? 0, 'unitPriceCents');
  const taxRateBps = requireWhole(input.taxRateBps ?? 0, 'taxRateBps');
  const item = stockItemsCrud.create(store, {
    sku: String(input.sku || '').trim().toUpperCase(),
    name: String(input.name || '').trim(),
    category: String(input.category || 'general').trim() || 'general',
    quantity: 0,
    reorderLevel,
    unitCostCents,
    unitPriceCents,
    taxRateBps,
    active: input.active !== false,
  });
  if (quantity > 0) {
    receiveStock(store, item.id, { quantity, unitCostCents, reason: input.reason || 'initial stock', reference: input.reference || 'initial', occurredAt: input.occurredAt || today(), actorId });
  }
  const fresh = stockItemsCrud.get(store, item.id);
  recordAudit(store, { actorId, action: 'inventory.item.create', entity: 'stock-items', entityId: item.id, detail: `${fresh.sku} ${fresh.name}` });
  return fresh;
}

export function recordMovement(store, input) {
  const kind = String(input.kind || '').trim().toLowerCase();
  if (!MOVEMENT_KINDS.includes(kind)) throw new InventoryError(`unknown movement kind ${input.kind}`);
  const signed = kind === 'adjustment' || kind === 'count';
  const quantity = requireWhole(input.quantity, 'movement quantity', { min: signed ? -1000000000 : 0 });
  if ((kind === 'receipt' || kind === 'sale' || kind === 'return') && quantity < 1) {
    throw new InventoryError(`${kind} quantity must be positive`);
  }
  const unitCostCents = requireWhole(input.unitCostCents ?? 0, 'unitCostCents');
  const item = resolveStockItem(store, input.stockItemId);
  return stockMovementsCrud.create(store, {
    stockItemId: item.id,
    kind,
    quantity,
    unitCostCents,
    reference: input.reference ? String(input.reference).slice(0, 80) : undefined,
    reason: input.reason ? String(input.reason).slice(0, 200) : undefined,
    occurredAt: input.occurredAt || today(),
  });
}

export function receiveStock(store, reference, input, actorId = 'system') {
  const item = resolveStockItem(store, reference);
  if (!item.active) throw new InventoryError(`stock item ${item.sku} is inactive`);
  const quantity = requireWhole(input.quantity, 'quantity', { min: 1 });
  const unitCostCents = input.unitCostCents === undefined ? item.unitCostCents : requireWhole(input.unitCostCents, 'unitCostCents');
  const nextQuantity = item.quantity + quantity;
  const updated = stockItemsCrud.update(store, item.id, { quantity: nextQuantity, unitCostCents }, item.version);
  const movement = recordMovement(store, {
    stockItemId: item.id,
    kind: 'receipt',
    quantity,
    unitCostCents,
    reference: input.reference || 'receipt',
    reason: input.reason || 'stock received',
    occurredAt: input.occurredAt || today(),
  });
  recordAudit(store, { actorId, action: 'inventory.receive', entity: 'stock-items', entityId: item.id, detail: `+${quantity} now ${nextQuantity}` });
  return { item: updated, movement };
}

export function adjustStock(store, reference, input, actorId = 'system') {
  const item = resolveStockItem(store, reference);
  const delta = requireWhole(input.delta, 'delta', { min: -1000000000 });
  if (delta === 0) throw new InventoryError('delta must not be zero');
  const nextQuantity = item.quantity + delta;
  if (nextQuantity < 0) throw new InventoryError(`adjustment would make ${item.sku} negative`);
  const updated = stockItemsCrud.update(store, item.id, { quantity: nextQuantity }, item.version);
  const movement = recordMovement(store, {
    stockItemId: item.id,
    kind: 'adjustment',
    quantity: delta,
    unitCostCents: input.unitCostCents ?? item.unitCostCents,
    reference: input.reference || 'adjustment',
    reason: input.reason || 'stock adjustment',
    occurredAt: input.occurredAt || today(),
  });
  recordAudit(store, { actorId, action: 'inventory.adjust', entity: 'stock-items', entityId: item.id, detail: `${delta >= 0 ? '+' : ''}${delta} now ${nextQuantity}` });
  return { item: updated, movement };
}

export function countStock(store, reference, input, actorId = 'system') {
  const item = resolveStockItem(store, reference);
  const counted = requireWhole(input.quantity, 'quantity', { min: 0 });
  const delta = counted - item.quantity;
  if (delta === 0) return { item, movement: null, delta: 0 };
  const updated = stockItemsCrud.update(store, item.id, { quantity: counted }, item.version);
  const movement = recordMovement(store, {
    stockItemId: item.id,
    kind: 'count',
    quantity: delta,
    unitCostCents: input.unitCostCents ?? item.unitCostCents,
    reference: input.reference || 'count',
    reason: input.reason || 'stock count',
    occurredAt: input.occurredAt || today(),
  });
  recordAudit(store, { actorId, action: 'inventory.count', entity: 'stock-items', entityId: item.id, detail: `counted ${counted} delta ${delta}` });
  return { item: updated, movement, delta };
}

export function issueStockForSale(store, reference, quantity, options = {}) {
  const item = resolveStockItem(store, reference);
  const qty = requireWhole(quantity, 'quantity', { min: 1 });
  if (item.quantity < qty) throw new InventoryError(`insufficient stock for ${item.sku}: have ${item.quantity}, need ${qty}`);
  const nextQuantity = item.quantity - qty;
  const updated = stockItemsCrud.update(store, item.id, { quantity: nextQuantity }, item.version);
  const movement = recordMovement(store, {
    stockItemId: item.id,
    kind: 'sale',
    quantity: qty,
    unitCostCents: item.unitCostCents,
    reference: options.reference || 'sale',
    reason: options.reason || 'invoice issue',
    occurredAt: options.occurredAt || today(),
  });
  recordAudit(store, { actorId: options.actorId || 'system', action: 'inventory.sale', entity: 'stock-items', entityId: item.id, detail: `-${qty} now ${nextQuantity}` });
  return { item: updated, movement };
}

export function returnStock(store, reference, quantity, options = {}) {
  const item = resolveStockItem(store, reference);
  const qty = requireWhole(quantity, 'quantity', { min: 1 });
  const nextQuantity = item.quantity + qty;
  const updated = stockItemsCrud.update(store, item.id, { quantity: nextQuantity }, item.version);
  const movement = recordMovement(store, {
    stockItemId: item.id,
    kind: 'return',
    quantity: qty,
    unitCostCents: item.unitCostCents,
    reference: options.reference || 'return',
    reason: options.reason || 'returned to stock',
    occurredAt: options.occurredAt || today(),
  });
  recordAudit(store, { actorId: options.actorId || 'system', action: 'inventory.return', entity: 'stock-items', entityId: item.id, detail: `+${qty} now ${nextQuantity}` });
  return { item: updated, movement };
}

export function listStockItems(store, filters = {}) {
  let rows = stockItemsCrud.list(store, { limit: 1000, offset: 0 }).rows;
  if (filters.category) rows = rows.filter((item) => item.category === filters.category);
  if (filters.active !== undefined) rows = rows.filter((item) => item.active === Boolean(filters.active));
  if (filters.lowOnly) rows = rows.filter((item) => item.quantity <= item.reorderLevel);
  const term = String(filters.q || '').trim().toLowerCase();
  if (term) rows = rows.filter((item) => `${item.sku} ${item.name} ${item.category}`.toLowerCase().includes(term));
  rows.sort((a, b) => a.sku.localeCompare(b.sku));
  return rows;
}

export function lowStockItems(store) {
  return stockItemsCrud.list(store, { limit: 1000, offset: 0 }).rows
    .filter((item) => item.active && item.quantity <= item.reorderLevel)
    .map((item) => ({
      id: item.id,
      sku: item.sku,
      name: item.name,
      quantity: item.quantity,
      reorderLevel: item.reorderLevel,
      shortBy: item.reorderLevel - item.quantity,
      reorderValueCents: mulInt(item.reorderLevel - item.quantity, item.unitCostCents),
    }))
    .sort((a, b) => b.shortBy - a.shortBy || a.sku.localeCompare(b.sku));
}

export function stockValuation(store) {
  const items = stockItemsCrud.list(store, { limit: 1000, offset: 0 }).rows;
  const byCategory = new Map();
  let totalUnits = 0;
  let totalCostCents = 0;
  let totalRetailCents = 0;
  let totalTaxCents = 0;
  for (const item of items) {
    const cost = mulInt(item.unitCostCents, item.quantity);
    const retail = mulInt(item.unitPriceCents, item.quantity);
    const tax = applyBps(retail, item.taxRateBps);
    totalUnits += item.quantity;
    totalCostCents = sumCents([totalCostCents, cost]);
    totalRetailCents = sumCents([totalRetailCents, retail]);
    totalTaxCents = sumCents([totalTaxCents, tax]);
    const key = item.category || 'uncategorized';
    const bucket = byCategory.get(key) || { category: key, items: 0, units: 0, costCents: 0, retailCents: 0 };
    bucket.items += 1;
    bucket.units += item.quantity;
    bucket.costCents = sumCents([bucket.costCents, cost]);
    bucket.retailCents = sumCents([bucket.retailCents, retail]);
    byCategory.set(key, bucket);
  }
  return {
    items: items.length,
    totalUnits,
    totalCostCents,
    totalRetailCents,
    totalTaxCents,
    projectedMarginCents: totalRetailCents - totalCostCents,
    categories: [...byCategory.values()].sort((a, b) => b.retailCents - a.retailCents),
  };
}

export function stockLedger(store, reference) {
  const item = resolveStockItem(store, reference);
  const movements = stockMovementsCrud.findBy(store, 'stockItemId', item.id)
    .sort((a, b) => String(a.occurredAt).localeCompare(String(b.occurredAt)) || String(a.id).localeCompare(String(b.id)));
  let running = 0;
  const rows = movements.map((movement) => {
    if (movement.kind === 'receipt' || movement.kind === 'return') running += movement.quantity;
    else if (movement.kind === 'sale') running -= movement.quantity;
    else running += movement.quantity;
    return { id: movement.id, kind: movement.kind, quantity: movement.quantity, running, occurredAt: movement.occurredAt, reference: movement.reference || '' };
  });
  return { item, movements: rows };
}

export function formatStockLine(item, currency = 'CAD') {
  return `${item.sku.padEnd(12)} ${item.name.padEnd(24)} qty=${String(item.quantity).padStart(4)} reorder=${String(item.reorderLevel).padStart(4)} price=${formatMoney(item.unitPriceCents, currency)}`;
}
