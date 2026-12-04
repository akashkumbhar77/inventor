import type { CounterDatabase } from './sqlite.js';
import { afterEach, describe, expect, it } from 'vitest';
import type { Actor } from '../domain/permissions.js';
import { openCounterDatabase } from './database.js';
import { listCatalog } from './invoice.js';
import { completeSale } from './sale.js';
import { addProduct, adjustStock, editProduct, linkBarcode, receiveStock, stockValue, type NewProduct, type ProductEdit } from './stock.js';
import { getInvoice } from './invoice.js';
import { findPhone } from './serials.js';

const NOW = Date.parse('2026-11-29T10:00:00Z');
const owner: Actor = { userId: 'user-owner', grants: [{ branchId: 'branch-a', role: 'owner' }], authenticatedAt: NOW - 60_000 };
const inventoryLead: Actor = { userId: 'user-inventory-lead', grants: [{ branchId: 'branch-a', role: 'inventory_lead' }], authenticatedAt: NOW - 60_000 };
const cashier: Actor = { userId: 'user-cashier', grants: [{ branchId: 'branch-a', role: 'cashier' }], authenticatedAt: NOW - 60_000 };
const EAN = '4006381333931';
const open: CounterDatabase[] = [];

function seeded(): CounterDatabase {
  const database = openCounterDatabase(':memory:');
  open.push(database);
  database.exec(`
    INSERT INTO devices (id, branch_id, branch_code) VALUES ('device-a', 'branch-a', 'A');
    INSERT INTO products (sku, name, price_paise, price_version, active, hsn_code, gst_rate_bp) VALUES ('DEMO-CABLE-01', 'Demo USB-C cable', 29900, 1, 1, '8544', 1800);
  `);
  return database;
}

const charger = (overrides: Partial<NewProduct> = {}): NewProduct => ({
  requestId: 'req-1', name: 'Demo 20 W charger', pricePaise: 79900, gstRateBp: 1800, hsnCode: '8504', barcode: EAN, openingQuantity: 5, costPaise: 60000, ...overrides,
});
const count = (database: CounterDatabase, table: string) => Number(database.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n);
const stock = (database: CounterDatabase, sku: string) => database.prepare('SELECT quantity FROM inventory WHERE sku = ?').get(sku)?.quantity;

afterEach(() => open.splice(0).forEach(database => database.close()));

describe('add product', () => {
  it('creates a branch-prefixed product with its barcode and opening stock, atomically and once', () => {
    const database = seeded();
    const { sku } = addProduct(database, owner, charger(), NOW);
    expect(sku).toBe('A-000001');
    expect(addProduct(database, owner, charger(), NOW)).toEqual({ sku }); // retry
    expect(addProduct(database, owner, charger({ requestId: 'req-2', barcode: undefined, name: 'Demo case' }), NOW).sku).toBe('A-000002');
    expect(listCatalog(database).find(item => item.sku === sku)).toMatchObject({ stock: 5, barcodes: [EAN], gstRateBp: 1800 });
    expect(count(database, 'outbox')).toBe(2);
    expect(() => addProduct(database, owner, charger({ openingQuantity: 6 }), NOW)).toThrow('already saved with different details');
  });

  it.each([
    ['a cashier', cashier, {}, 'Only the owner'],
    ['a duplicate barcode', owner, { requestId: 'other' }, 'already belongs'],
    ['a phone IMEI as barcode', owner, { requestId: 'other', barcode: '490154203237518' }, 'IMEI'],
    ['a misread EAN', owner, { requestId: 'other', barcode: '4006381333932' }, 'check digit'],
    ['a missing HSN', owner, { requestId: 'other', barcode: undefined, hsnCode: '' }, 'HSN'],
    ['a missing price', owner, { requestId: 'other', barcode: undefined, pricePaise: 0 }, 'price'],
  ])('rejects %s with no writes', (_label, actor, overrides, message) => {
    const database = seeded();
    addProduct(database, owner, charger(), NOW);
    const before = count(database, 'outbox');
    expect(() => addProduct(database, actor, charger(overrides as Partial<NewProduct>), NOW)).toThrow(message);
    expect(count(database, 'products')).toBe(2);
    expect(count(database, 'outbox')).toBe(before);
  });
});

describe('link barcode', () => {
  it('links a box barcode once and refuses one that belongs elsewhere', () => {
    const database = seeded();
    linkBarcode(database, owner, { sku: 'DEMO-CABLE-01', barcode: EAN }, NOW);
    linkBarcode(database, owner, { sku: 'DEMO-CABLE-01', barcode: EAN }, NOW);
    expect(count(database, 'outbox')).toBe(1);
    expect(() => addProduct(database, owner, charger(), NOW)).toThrow('already belongs');
    expect(() => linkBarcode(database, cashier, { sku: 'DEMO-CABLE-01', barcode: '96385074' }, NOW)).toThrow('Only the owner');
    expect(() => linkBarcode(database, owner, { sku: 'NOPE', barcode: '96385074' }, NOW)).toThrow('Product not found');
  });
});

describe('receive stock', () => {
  it('adds stock (creating the inventory row if needed), once per request, with a movement each', () => {
    const database = seeded();
    const receipt = { requestId: 'rcpt-1', lines: [{ sku: 'DEMO-CABLE-01', quantity: 12, unitCostPaise: 20000 }], reference: 'Supplier bill 77' };
    receiveStock(database, owner, receipt, NOW);
    receiveStock(database, owner, receipt, NOW);
    expect(stock(database, 'DEMO-CABLE-01')).toBe(12);
    expect(database.prepare("SELECT quantity, receipt_id FROM movements WHERE reason = 'receive'").all()).toEqual([{ quantity: 12, receipt_id: 'rcpt-1' }]);
    expect(() => receiveStock(database, owner, { ...receipt, lines: [{ sku: 'DEMO-CABLE-01', quantity: 13, unitCostPaise: 20000 }] }, NOW)).toThrow('different details');
  });

  it('rejects a cashier, an unknown product and bad quantities with no writes', () => {
    const database = seeded();
    expect(() => receiveStock(database, cashier, { requestId: 'r', lines: [{ sku: 'DEMO-CABLE-01', quantity: 1, unitCostPaise: 20000 }] }, NOW)).toThrow('Only the owner');
    expect(() => receiveStock(database, inventoryLead, { requestId: 'r-lead', lines: [{ sku: 'DEMO-CABLE-01', quantity: 1, unitCostPaise: 20000 }] }, NOW)).toThrow('Only the owner');
    expect(() => receiveStock(database, owner, { requestId: 'r', lines: [{ sku: 'DEMO-CABLE-01', quantity: 1, unitCostPaise: 20000 }, { sku: 'NOPE', quantity: 1, unitCostPaise: 20000 }] }, NOW)).toThrow('Unknown product');
    expect(() => receiveStock(database, owner, { requestId: 'r', lines: [{ sku: 'DEMO-CABLE-01', quantity: 0, unitCostPaise: 20000 }] }, NOW)).toThrow('positive');
    expect(stock(database, 'DEMO-CABLE-01')).toBeUndefined();
    expect(count(database, 'receipts') + count(database, 'outbox') + count(database, 'audit_events')).toBe(0);
  });
});

describe('sync sequence', () => {
  it('numbers sales, products and receipts in one gap-free sequence', () => {
    const database = seeded();
    receiveStock(database, owner, { requestId: 'r-1', lines: [{ sku: 'DEMO-CABLE-01', quantity: 5, unitCostPaise: 20000 }] }, NOW);
    completeSale(database, owner, { checkoutId: 'c-1', branchId: 'branch-a', lines: [{ sku: 'DEMO-CABLE-01', quantity: 1 }], payment: { method: 'upi' } }, NOW);
    addProduct(database, owner, charger(), NOW);
    expect(database.prepare('SELECT sequence, type FROM outbox ORDER BY sequence').all()).toEqual([
      { sequence: 1, type: 'stock.received' }, { sequence: 2, type: 'sale.completed' }, { sequence: 3, type: 'product.created' },
    ]);
    expect(database.prepare('SELECT last_sequence FROM devices').get()).toEqual({ last_sequence: 3 });
  });
});

// Fictional IMEIs (Luhn-valid), never real devices.
const IMEI = ['100000000000017', '100000000000025', '100000000000033', '100000000000041', '100000000000058', '100000000000066', '100000000000074', '100000000000082'];
const value = (database: CounterDatabase, sku: string) => database.prepare('SELECT quantity, stock_value_paise FROM inventory WHERE sku = ?').get(sku);
/** Phones: stock value must always equal the sum of the in-stock phones' own costs, and quantity their count. */
const phoneInvariant = (database: CounterDatabase, sku: string) => {
  const units = database.prepare("SELECT COUNT(*) AS n, coalesce(sum(cost_paise), 0) AS cost FROM serial_units WHERE sku = ? AND status = 'in_stock'").get(sku)!;
  expect(value(database, sku)).toEqual({ quantity: units.n, stock_value_paise: units.cost });
};
const phoneProduct = (database: CounterDatabase, imeisPerUnit: 1 | 2 = 2, requestId = 'phone') =>
  addProduct(database, owner, charger({ requestId, name: 'Demo phone', barcode: undefined, openingQuantity: 0, costPaise: undefined, serialTracked: true, imeisPerUnit }), NOW).sku;

describe('weighted average stock value', () => {
  it('keeps every paisa: received cost = cost of units out + value still on hand', () => {
    const database = seeded();
    receiveStock(database, owner, { requestId: 'r-1', lines: [{ sku: 'DEMO-CABLE-01', quantity: 3, unitCostPaise: 10000 }] }, NOW);
    receiveStock(database, owner, { requestId: 'r-2', lines: [{ sku: 'DEMO-CABLE-01', quantity: 4, unitCostPaise: 12550 }] }, NOW);
    expect(value(database, 'DEMO-CABLE-01')).toEqual({ quantity: 7, stock_value_paise: 80200 });
    completeSale(database, owner, { checkoutId: 'c-1', branchId: 'branch-a', lines: [{ sku: 'DEMO-CABLE-01', quantity: 2 }], payment: { method: 'upi' } }, NOW);
    expect(database.prepare('SELECT cost_paise FROM sale_lines').get()).toEqual({ cost_paise: 22914 }); // 80200 × 2 / 7, rounded
    adjustStock(database, owner, { requestId: 'a-1', sku: 'DEMO-CABLE-01', quantity: -1, reason: 'damaged' }, NOW);
    adjustStock(database, owner, { requestId: 'a-2', sku: 'DEMO-CABLE-01', quantity: 2, reason: 'count_correction' }, NOW);
    completeSale(database, owner, { checkoutId: 'c-2', branchId: 'branch-a', lines: [{ sku: 'DEMO-CABLE-01', quantity: 6 }], payment: { method: 'upi' } }, NOW);
    const rows = database.prepare("SELECT reason, quantity, cost_paise FROM movements WHERE sku = 'DEMO-CABLE-01'").all();
    const received = rows.filter(row => Number(row.quantity) > 0).reduce((sum, row) => sum + Number(row.cost_paise), 0);
    const out = rows.filter(row => Number(row.quantity) < 0).reduce((sum, row) => sum + Number(row.cost_paise), 0);
    expect(value(database, 'DEMO-CABLE-01')).toEqual({ quantity: 0, stock_value_paise: 0 });
    expect(received).toBe(out); // nothing left behind by rounding once stock reaches zero
    expect(stockValue(database, owner, NOW)).toEqual({ items: [], totalPaise: 0, missingCost: 0 });
  });

  it('shows stock value to the owner only and flags stock without a recorded cost', () => {
    const database = seeded();
    database.exec("INSERT INTO inventory (branch_id, sku, quantity) VALUES ('branch-a', 'DEMO-CABLE-01', 3)");
    addProduct(database, owner, charger(), NOW);
    expect(stockValue(database, owner, NOW)).toEqual({
      items: [{ sku: 'A-000001', name: 'Demo 20 W charger', quantity: 5, valuePaise: 300000 }, { sku: 'DEMO-CABLE-01', name: 'Demo USB-C cable', quantity: 3, valuePaise: null }],
      totalPaise: 300000, missingCost: 1,
    });
    expect(stockValue(database, { ...owner, grants: [{ branchId: 'branch-a', role: 'manager' }] }, NOW)).toEqual(stockValue(database, owner, NOW));
    expect(listCatalog(database)[0]).not.toHaveProperty('valuePaise');
  });
});

describe('IMEI tracking', () => {
  it('values each phone at its own purchase cost and sells by either IMEI', () => {
    const database = seeded();
    const sku = phoneProduct(database);
    receiveStock(database, owner, { requestId: 'r-1', lines: [{ sku, quantity: 1, unitCostPaise: 900000, units: [{ imei: IMEI[0]!, imei2: IMEI[1]! }] }] }, NOW);
    receiveStock(database, owner, { requestId: 'r-2', lines: [{ sku, quantity: 1, unitCostPaise: 950000, units: [{ imei: IMEI[2]!, imei2: IMEI[3]! }] }] }, NOW);
    phoneInvariant(database, sku);
    const request = { checkoutId: 'c-1', branchId: 'branch-a', lines: [{ sku, quantity: 1, imeis: [IMEI[3]!] }], payment: { method: 'card' as const } };
    const sale = completeSale(database, owner, request, NOW);
    expect(completeSale(database, owner, request, NOW)).toEqual(sale); // retry is not refused although the phone is now sold
    expect(database.prepare('SELECT cost_paise, imeis FROM sale_lines').get()).toEqual({ cost_paise: 950000, imeis: JSON.stringify([{ imei: IMEI[2], imei2: IMEI[3] }]) });
    expect(value(database, sku)).toEqual({ quantity: 1, stock_value_paise: 900000 });
    phoneInvariant(database, sku);
    expect(findPhone(database, IMEI[2]!)).toMatchObject({ status: 'sold' });
    expect(() => completeSale(database, owner, { ...request, checkoutId: 'c-2', lines: [{ sku, quantity: 1, imeis: [IMEI[2]!] }] }, NOW)).toThrow('already sold');
    expect(() => completeSale(database, owner, { ...request, checkoutId: 'c-3', lines: [{ sku, quantity: 1 }] }, NOW)).toThrow('Scan the IMEI');
  });

  it('enforces the product\'s IMEIs per phone, and refuses duplicates and IMEIs already on record', () => {
    const database = seeded();
    const dual = phoneProduct(database, 2);
    const single = phoneProduct(database, 1, 'single');
    const line = (sku: string, units: { imei: string; imei2?: string }[]) => ({ sku, quantity: units.length, unitCostPaise: 900000, units });
    expect(() => receiveStock(database, owner, { requestId: 'r-1', lines: [line(dual, [{ imei: IMEI[0]! }])] }, NOW)).toThrow('needs both IMEIs');
    expect(() => receiveStock(database, owner, { requestId: 'r-1', lines: [line(single, [{ imei: IMEI[0]!, imei2: IMEI[1]! }])] }, NOW)).toThrow('1 IMEI per phone');
    expect(() => receiveStock(database, owner, { requestId: 'r-1', lines: [line(single, [{ imei: IMEI[0]! }, { imei: IMEI[0]! }])] }, NOW)).toThrow('entered twice');
    receiveStock(database, owner, { requestId: 'r-2', lines: [line(dual, [{ imei: IMEI[0]!, imei2: IMEI[1]! }])] }, NOW);
    expect(() => receiveStock(database, owner, { requestId: 'r-3', lines: [line(single, [{ imei: IMEI[1]! }])] }, NOW)).toThrow('already recorded (in stock)');
    expect(() => receiveStock(database, owner, { requestId: 'r-4', lines: [line(single, [{ imei: '100000000000018' }])] }, NOW)).toThrow('not a valid IMEI');
    expect(() => receiveStock(database, owner, { requestId: 'r-5', lines: [{ sku: 'DEMO-CABLE-01', quantity: 1, unitCostPaise: 1, units: [{ imei: IMEI[4]! }] }] }, NOW)).toThrow('not tracked');
    expect(() => addProduct(database, owner, charger({ requestId: 'x', barcode: undefined, serialTracked: true, imeisPerUnit: 2 }), NOW)).toThrow('start with no stock');
    expect(() => addProduct(database, owner, charger({ requestId: 'y', barcode: undefined, openingQuantity: 0, serialTracked: true }), NOW)).toThrow('1 or 2 IMEIs');
  });
});

describe('stock corrections', () => {
  it('allows owner with a reason and denies manager/cashier adjustments', () => {
    const database = seeded();
    const manager: Actor = { ...owner, userId: 'user-manager', grants: [{ branchId: 'branch-a', role: 'manager' }] };
    receiveStock(database, owner, { requestId: 'r-1', lines: [{ sku: 'DEMO-CABLE-01', quantity: 2, unitCostPaise: 100 }] }, NOW);
    expect(() => adjustStock(database, owner, { requestId: 'a-1', sku: 'DEMO-CABLE-01', quantity: -3, reason: 'lost' }, NOW)).toThrow('fewer units');
    expect(() => adjustStock(database, owner, { requestId: 'a-1', sku: 'DEMO-CABLE-01', quantity: -1, reason: 'other' }, NOW)).toThrow('note');
    expect(() => adjustStock(database, cashier, { requestId: 'a-1', sku: 'DEMO-CABLE-01', quantity: -1, reason: 'lost' }, NOW)).toThrow('Only the owner');
    expect(() => adjustStock(database, manager, { requestId: 'a-1', sku: 'DEMO-CABLE-01', quantity: -1, reason: 'other', note: 'Shop display unit' }, NOW)).toThrow('Only the owner');
    adjustStock(database, owner, { requestId: 'a-1', sku: 'DEMO-CABLE-01', quantity: -1, reason: 'other', note: 'Shop display unit' }, NOW);
    expect(value(database, 'DEMO-CABLE-01')).toEqual({ quantity: 1, stock_value_paise: 100 });
    expect(() => database.exec('DELETE FROM adjustments')).toThrow('append-only');
  });

  it('removes named phones at their own cost and can put a wrongly removed phone back', () => {
    const database = seeded();
    const sku = phoneProduct(database);
    receiveStock(database, owner, { requestId: 'r-1', lines: [{ sku, quantity: 1, unitCostPaise: 900000, units: [{ imei: IMEI[0]!, imei2: IMEI[1]! }] }] }, NOW);
    expect(() => adjustStock(database, owner, { requestId: 'a-1', sku, quantity: -1, reason: 'damaged' }, NOW)).toThrow('Scan the IMEI');
    adjustStock(database, owner, { requestId: 'a-1', sku, quantity: -1, reason: 'damaged', removeImeis: [IMEI[1]!] }, NOW);
    expect(findPhone(database, IMEI[0]!)).toMatchObject({ status: 'removed' });
    expect(value(database, sku)).toEqual({ quantity: 0, stock_value_paise: 0 });
    adjustStock(database, owner, { requestId: 'a-2', sku, quantity: 1, reason: 'wrong_entry', restoreImeis: [IMEI[0]!] }, NOW);
    expect(value(database, sku)).toEqual({ quantity: 1, stock_value_paise: 900000 });
    phoneInvariant(database, sku);
    expect(() => adjustStock(database, owner, { requestId: 'a-3', sku, quantity: 1, reason: 'count_correction', restoreImeis: [IMEI[4]!] }, NOW)).toThrow('Receive stock');
  });
});

describe('migration 6', () => {
  it('shares an existing phone product\'s value across its phones so the totals still match', async () => {
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { CounterDatabase } = await import('./sqlite.js');
    const { MIGRATIONS } = await import('./database.js');
    const dir = mkdtempSync(join(tmpdir(), 'counter-'));
    try {
      const path = join(dir, 'counter.db');
      const v5 = new CounterDatabase(path);
      v5.exec('PRAGMA foreign_keys = ON;');
      for (const migration of MIGRATIONS.slice(0, 5)) v5.exec(migration as string);
      v5.exec(`PRAGMA user_version = 5;
        INSERT INTO products (sku, name, price_paise, price_version, active, hsn_code, gst_rate_bp, serial_tracked) VALUES ('P', 'Phone', 1, 1, 1, '8517', 1800, 1);
        INSERT INTO inventory (branch_id, sku, quantity, stock_value_paise) VALUES ('branch-a', 'P', 3, 1000);
        INSERT INTO serial_units (id, sku, branch_id, imei, status, created_at, updated_at) VALUES
          ('u1', 'P', 'branch-a', 'a', 'in_stock', 't', 't'), ('u2', 'P', 'branch-a', 'b', 'in_stock', 't', 't'), ('u3', 'P', 'branch-a', 'c', 'in_stock', 't', 't');`);
      v5.close();
      const upgraded = openCounterDatabase(path);
      expect(upgraded.prepare('SELECT cost_paise FROM serial_units ORDER BY rowid').all().map(row => row.cost_paise)).toEqual([334, 333, 333]);
      upgraded.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('edit product', () => {
  const cable = (overrides: Partial<ProductEdit> = {}): ProductEdit => ({
    requestId: 'e-1', sku: 'DEMO-CABLE-01', name: 'Demo USB-C cable 2 m', pricePaise: 34900, gstRateBp: 1800, hsnCode: '8544', serialTracked: false, barcodes: [EAN], ...overrides,
  });

  it('changes details and barcodes, starts a new price version, and leaves past bills unchanged', () => {
    const database = seeded();
    receiveStock(database, owner, { requestId: 'r-1', lines: [{ sku: 'DEMO-CABLE-01', quantity: 2, unitCostPaise: 100 }] }, NOW);
    const { saleId } = completeSale(database, owner, { checkoutId: 'c-1', branchId: 'branch-a', lines: [{ sku: 'DEMO-CABLE-01', quantity: 1, priceVersion: 1 }], payment: { method: 'upi' } }, NOW);
    expect(editProduct(database, owner, cable(), NOW)).toEqual({ sku: 'DEMO-CABLE-01', priceVersion: 2 });
    expect(editProduct(database, owner, cable(), NOW)).toEqual({ sku: 'DEMO-CABLE-01', priceVersion: 2 }); // retry
    expect(listCatalog(database)[0]).toMatchObject({ name: 'Demo USB-C cable 2 m', pricePaise: 34900, priceVersion: 2, barcodes: [EAN] });
    expect(getInvoice(database, saleId).lines[0]).toMatchObject({ name: 'Demo USB-C cable', pricePaise: 29900 });
    // A bill built on the old price is refused instead of charging a different amount than the screen showed.
    expect(() => completeSale(database, owner, { checkoutId: 'c-2', branchId: 'branch-a', lines: [{ sku: 'DEMO-CABLE-01', quantity: 1, priceVersion: 1 }], payment: { method: 'upi' } }, NOW)).toThrow('price of Demo USB-C cable 2 m has changed');
    editProduct(database, owner, cable({ requestId: 'e-2', name: 'Renamed only', barcodes: [] }), NOW);
    expect(listCatalog(database)[0]).toMatchObject({ priceVersion: 2, barcodes: [] }); // name-only edit keeps the price version
    expect(JSON.parse(String(database.prepare("SELECT changes FROM product_edits WHERE id = 'e-1'").get()!.changes))).toMatchObject({ name: { from: 'Demo USB-C cable', to: 'Demo USB-C cable 2 m' }, pricePaise: { from: 29900, to: 34900 } });
    expect(() => database.exec('DELETE FROM product_edits')).toThrow('append-only');
  });

  it('is owner only, refuses a barcode of another product, and locks IMEI tracking after history', () => {
    const database = seeded();
    addProduct(database, owner, charger(), NOW);
    expect(() => editProduct(database, cashier, cable(), NOW)).toThrow('Only the owner');
    expect(() => editProduct(database, owner, cable({ barcodes: ['4006381333931'] }), NOW)).toThrow(); // belongs to the charger
    receiveStock(database, owner, { requestId: 'r-1', lines: [{ sku: 'DEMO-CABLE-01', quantity: 1, unitCostPaise: 100 }] }, NOW);
    expect(() => editProduct(database, owner, cable({ barcodes: [], serialTracked: true, imeisPerUnit: 2 }), NOW)).toThrow('locked after transaction history');
    adjustStock(database, owner, { requestId: 'a-1', sku: 'DEMO-CABLE-01', quantity: -1, reason: 'wrong_entry' }, NOW);
    expect(() => editProduct(database, owner, cable({ barcodes: [], serialTracked: true, imeisPerUnit: 2 }), NOW)).toThrow('locked after transaction history');
  });

  it('allows IMEI tracking changes only for a zero-stock product without transaction history', () => {
    const database = seeded();
    editProduct(database, owner, cable({ serialTracked: true, imeisPerUnit: 2 }), NOW);
    expect(listCatalog(database).find(item => item.sku === 'DEMO-CABLE-01')).toMatchObject({ serialTracked: true, imeisPerUnit: 2 });
  });

  it('locks HSN and GST rate once a product has transaction history, even after stock reaches zero', () => {
    const database = seeded();
    receiveStock(database, owner, { requestId: 'receipt-1', lines: [{ sku: 'DEMO-CABLE-01', quantity: 1, unitCostPaise: 100 }] }, NOW);
    completeSale(database, owner, { checkoutId: 'sale-1', branchId: 'branch-a', lines: [{ sku: 'DEMO-CABLE-01', quantity: 1 }], payment: { method: 'upi' } }, NOW);

    expect(() => editProduct(database, owner, cable({ requestId: 'hsn-change', hsnCode: '8545' }), NOW)).toThrow('HSN and GST rate are locked');
    expect(() => editProduct(database, owner, cable({ requestId: 'gst-change', gstRateBp: 1200 }), NOW)).toThrow('HSN and GST rate are locked');
    expect(editProduct(database, owner, cable({ requestId: 'name-change', name: 'Renamed cable' }), NOW)).toMatchObject({ sku: 'DEMO-CABLE-01' });
  });
});
