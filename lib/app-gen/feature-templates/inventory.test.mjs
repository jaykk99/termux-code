import test from 'node:test';
import assert from 'node:assert/strict';
import { createContext } from '../src/app.mjs';
import {
  createStockItem, receiveStock, adjustStock, countStock, issueStockForSale, returnStock,
  resolveStockItem, lowStockItems, stockValuation, stockLedger, listStockItems, recordMovement,
} from '../src/inventory.mjs';
import { InventoryError } from '../src/errors.mjs';
import { verifyAuditChain } from '../src/audit.mjs';

function stockFixture() {
  const ctx = createContext({});
  const item = createStockItem(ctx.store, {
    sku: 'WID-100', name: 'Widget', category: 'parts', quantity: 5, reorderLevel: 8,
    unitCostCents: 300, unitPriceCents: 750, taxRateBps: 1200,
  });
  return { ctx, item };
}

test('creating stock records initial receipt and resolves by sku', () => {
  const { ctx, item } = stockFixture();
  assert.equal(item.quantity, 5);
  assert.equal(item.sku, 'WID-100');
  assert.equal(resolveStockItem(ctx.store, 'wid-100').id, item.id);
  assert.equal(resolveStockItem(ctx.store, item.id).id, item.id);
  assert.throws(() => resolveStockItem(ctx.store, 'NOPE'), InventoryError);
});

test('receive, adjust and count update quantity and ledger', () => {
  const { ctx, item } = stockFixture();
  const received = receiveStock(ctx.store, item.id, { quantity: 3, unitCostCents: 320, reference: 'PO-1' }, 'tester');
  assert.equal(received.item.quantity, 8);
  assert.equal(received.item.unitCostCents, 320);
  const adjusted = adjustStock(ctx.store, 'WID-100', { delta: -2, reason: 'damaged' });
  assert.equal(adjusted.item.quantity, 6);
  const counted = countStock(ctx.store, item.id, { quantity: 4, reason: 'physical count' });
  assert.equal(counted.item.quantity, 4);
  assert.equal(counted.delta, -2);
  const ledger = stockLedger(ctx.store, item.id);
  assert.equal(ledger.movements.length, 4);
  assert.equal(ledger.movements.at(-1).running, 4);
});

test('stock cannot go negative and issue/return round trips', () => {
  const { ctx, item } = stockFixture();
  assert.throws(() => adjustStock(ctx.store, item.id, { delta: -99 }), /negative/);
  assert.throws(() => issueStockForSale(ctx.store, item.id, 20), /insufficient stock/);
  const sold = issueStockForSale(ctx.store, item.id, 2, { reference: 'INV-1' });
  assert.equal(sold.item.quantity, 3);
  assert.equal(sold.movement.kind, 'sale');
  const ret = returnStock(ctx.store, item.id, 1, { reference: 'INV-1' });
  assert.equal(ret.item.quantity, 4);
  assert.equal(ret.movement.kind, 'return');
});

test('low stock, valuation and listing reflect exact totals', () => {
  const { ctx } = stockFixture();
  receiveStock(ctx.store, 'WID-100', { quantity: 1 });
  createStockItem(ctx.store, { sku: 'GAD-200', name: 'Gadget', category: 'tools', quantity: 2, reorderLevel: 1, unitCostCents: 500, unitPriceCents: 1100, taxRateBps: 500 });
  const low = lowStockItems(ctx.store);
  assert.equal(low.length, 1);
  assert.equal(low[0].sku, 'WID-100');
  assert.equal(low[0].shortBy, 2);
  const valuation = stockValuation(ctx.store);
  assert.equal(valuation.items, 2);
  assert.equal(valuation.totalUnits, 8);
  assert.equal(valuation.totalCostCents, 6 * 300 + 2 * 500);
  assert.equal(valuation.totalRetailCents, 6 * 750 + 2 * 1100);
  assert.equal(valuation.totalTaxCents, 540 + 110);
  assert.equal(valuation.categories.length, 2);
  assert.equal(listStockItems(ctx.store, { category: 'tools' }).length, 1);
});

test('movement validation rejects bad kinds and zero delta', () => {
  const { ctx, item } = stockFixture();
  assert.throws(() => recordMovement(ctx.store, { stockItemId: item.id, kind: 'magic', quantity: 1 }), /unknown movement kind/);
  assert.throws(() => adjustStock(ctx.store, item.id, { delta: 0 }), /must not be zero/);
  assert.equal(verifyAuditChain(ctx.store).ok, true);
});
