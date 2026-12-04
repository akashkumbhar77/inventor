import { CounterDatabase } from './sqlite.js';
import { afterEach, describe, expect, it } from 'vitest';
import type { Actor } from '../domain/permissions.js';
import { openCounterDatabase } from './database.js';
import { completeSale } from './sale.js';
import { receivePurchase, createPurchaseOrder } from './purchasing.js';
import { recordReturn } from './returns.js';
import { dispatchTransfer, receiveTransfer } from './transfers.js';
import { previewProductCsv, importProductCsv } from './catalog-csv.js';

const NOW = Date.parse('2026-11-29T10:00:00Z');
const owner: Actor = { userId: 'owner', grants: [{ branchId: 'branch-a', role: 'owner' }, { branchId: 'branch-b', role: 'owner' }], authenticatedAt: NOW - 60_000 };
const manager: Actor = { userId: 'manager', grants: [{ branchId: 'branch-a', role: 'manager' }, { branchId: 'branch-b', role: 'manager' }], authenticatedAt: NOW - 60_000 };
const inventoryLead: Actor = { userId: 'inventory-lead', grants: [{ branchId: 'branch-a', role: 'inventory_lead' }], authenticatedAt: NOW - 60_000 };
const inventoryStaff: Actor = { userId: 'inventory-staff', grants: [{ branchId: 'branch-a', role: 'inventory_staff' }], authenticatedAt: NOW - 60_000 };
const cashier: Actor = { userId: 'cashier', grants: [{ branchId: 'branch-a', role: 'cashier' }], authenticatedAt: NOW - 60_000 };
const open: CounterDatabase[] = [];

function seeded(): CounterDatabase {
  const database = openCounterDatabase(':memory:');
  open.push(database);
  database.exec(`
    INSERT INTO devices (id, branch_id, branch_code) VALUES ('device-a', 'branch-a', 'A');
    INSERT INTO products (sku, name, price_paise, price_version, active, hsn_code, gst_rate_bp)
      VALUES ('A-000001', 'Demo cable', 29900, 1, 1, '8544', 1800);
    INSERT INTO inventory (branch_id, sku, quantity, stock_value_paise)
      VALUES ('branch-a', 'A-000001', 10, 200000);
  `);
  return database;
}

function sell(database: CounterDatabase, quantity = 2) {
  return completeSale(database, cashier, {
    checkoutId: 'checkout-1', branchId: 'branch-a',
    lines: [{ sku: 'A-000001', quantity }], payment: { method: 'upi' },
  }, NOW);
}

afterEach(() => open.splice(0).forEach(database => database.close()));

describe('production returns', () => {
  it('restocks only resaleable units and keeps the return atomic and retryable', () => {
    const database = seeded();
    const sale = sell(database);

    const returned = recordReturn(database, manager, {
      requestId: 'return-1', checkoutId: 'checkout-1',
      lines: [{ sku: 'A-000001', quantity: 2, resaleable: true }],
    }, NOW);

    expect(recordReturn(database, manager, {
      requestId: 'return-1', checkoutId: 'checkout-1',
      lines: [{ sku: 'A-000001', quantity: 2, resaleable: true }],
    }, NOW)).toEqual(returned);
    expect(database.prepare('SELECT quantity FROM inventory WHERE branch_id = ? AND sku = ?').get('branch-a', 'A-000001')).toEqual({ quantity: 10 });
    expect(database.prepare("SELECT count(*) AS n FROM outbox WHERE type = 'sale.returned'").get()).toEqual({ n: 1 });
    database.prepare("UPDATE devices SET branch_id = 'branch-b'").run();
    expect(() => recordReturn(database, { ...manager, grants: [{ branchId: 'branch-b', role: 'manager' }] }, {
      requestId: 'return-1', checkoutId: 'checkout-1', lines: [{ sku: 'A-000001', quantity: 2, resaleable: true }],
    }, NOW)).toThrow('different details');
  });

  it('records mixed resaleable and non-resaleable units for the same SKU once', () => {
    const database = seeded();
    sell(database, 2);

    const returned = recordReturn(database, manager, {
      requestId: 'return-mixed', checkoutId: 'checkout-1',
      lines: [{ sku: 'A-000001', quantity: 1, resaleable: true }, { sku: 'A-000001', quantity: 1, resaleable: false }],
    }, NOW);

    expect(returned).toEqual({ returnId: 'return-mixed' });
    expect(database.prepare('SELECT quantity, resaleable FROM return_lines WHERE return_id = ? ORDER BY line_no').all(returned.returnId)).toEqual([
      { quantity: 1, resaleable: 1 },
      { quantity: 1, resaleable: 0 },
    ]);
  });

  it('rejects returns over the remaining sale quantity and wrong branches', () => {
    const database = seeded();
    sell(database);

    expect(() => recordReturn(database, manager, {
      requestId: 'return-2', checkoutId: 'checkout-1',
      lines: [{ sku: 'A-000001', quantity: 3, resaleable: true }],
    }, NOW)).toThrow('remaining');

    database.prepare("UPDATE devices SET branch_id = 'branch-b'").run();
    const wrongBranch = { ...manager, grants: [{ branchId: 'branch-b', role: 'manager' as const }] };
    expect(() => recordReturn(database, wrongBranch, {
      requestId: 'return-3', checkoutId: 'checkout-1',
      lines: [{ sku: 'A-000001', quantity: 1, resaleable: true }],
    }, NOW)).toThrow('only at the branch');
  });
});

describe('production transfers', () => {
  it('deducts on dispatch and adds only accepted quantities on receipt', () => {
    const database = seeded();

    const transfer = dispatchTransfer(database, manager, {
      requestId: 'transfer-1', destinationBranchId: 'branch-b', sku: 'A-000001', quantity: 3,
    }, NOW);

    expect(database.prepare('SELECT quantity FROM inventory WHERE branch_id = ? AND sku = ?').get('branch-a', 'A-000001')).toEqual({ quantity: 7 });
    database.prepare("UPDATE devices SET branch_id = 'branch-b'").run();
    expect(receiveTransfer(database, manager, {
      requestId: 'receive-1', transferId: transfer.transferId, acceptedQuantity: 2,
    }, NOW)).toMatchObject({ transferId: transfer.transferId, acceptedQuantity: 2, shortQuantity: 1 });
  });

  it('rejects receive when the transfer is not dispatched or received by the wrong counter', () => {
    const database = seeded();
    expect(() => receiveTransfer(database, manager, { requestId: 'receive-x', transferId: 'missing', acceptedQuantity: 1 }, NOW)).toThrow('not found');

    const transfer = dispatchTransfer(database, manager, { requestId: 'transfer-2', destinationBranchId: 'branch-b', sku: 'A-000001', quantity: 2 }, NOW);
    expect(() => receiveTransfer(database, manager, { requestId: 'receive-2', transferId: transfer.transferId, acceptedQuantity: 2 }, NOW)).toThrow('destination counter');

    database.prepare("UPDATE devices SET branch_id = 'branch-b'").run();
    const first = receiveTransfer(database, manager, { requestId: 'receive-2', transferId: transfer.transferId, acceptedQuantity: 1 }, NOW);
    expect(receiveTransfer(database, manager, { requestId: 'receive-2', transferId: transfer.transferId, acceptedQuantity: 1 }, NOW)).toEqual(first);
  });
});

describe('production purchasing', () => {
  it('separates PO authoring from PO-bounded receiving', () => {
    const database = seeded();
    const order = createPurchaseOrder(database, manager, {
      requestId: 'po-roles', supplierName: 'Demo Supplies',
      lines: [{ sku: 'A-000001', orderedQuantity: 2, unitCostPaise: 20000 }],
    }, NOW);

    expect(() => createPurchaseOrder(database, inventoryLead, {
      requestId: 'po-lead', supplierName: 'Demo Supplies',
      lines: [{ sku: 'A-000001', orderedQuantity: 2, unitCostPaise: 20000 }],
    }, NOW)).toThrow('Not authorized');
    expect(receivePurchase(database, inventoryLead, {
      requestId: 'receipt-lead', purchaseOrderId: order.purchaseOrderId,
      lines: [{ sku: 'A-000001', quantity: 1, unitCostPaise: 20000 }],
    }, NOW)).toMatchObject({ received: 1, outstanding: 1 });
    expect(() => receivePurchase(database, inventoryStaff, {
      requestId: 'receipt-staff', purchaseOrderId: order.purchaseOrderId,
      lines: [{ sku: 'A-000001', quantity: 1, unitCostPaise: 20000 }],
    }, NOW)).toThrow('Not authorized');
  });

  it('creates a PO and applies partial receipts once', () => {
    const database = seeded();

    const order = createPurchaseOrder(database, manager, {
      requestId: 'po-1', supplierName: 'Demo Supplies', reference: 'PO-77',
      lines: [{ sku: 'A-000001', orderedQuantity: 5, unitCostPaise: 20000 }],
    }, NOW);

    const request = {
      requestId: 'receipt-1', purchaseOrderId: order.purchaseOrderId,
      lines: [{ sku: 'A-000001', quantity: 3, unitCostPaise: 20000 }],
    };
    expect(receivePurchase(database, manager, request, NOW)).toMatchObject({ received: 3, outstanding: 2 });
    expect(receivePurchase(database, manager, request, NOW)).toMatchObject({ received: 3, outstanding: 2 });
    expect(receivePurchase(database, manager, {
      requestId: 'receipt-2', purchaseOrderId: order.purchaseOrderId,
      lines: [{ sku: 'A-000001', quantity: 2, unitCostPaise: 20000 }],
    }, NOW)).toMatchObject({ received: 2, outstanding: 0 });
    expect(database.prepare('SELECT status FROM purchase_orders WHERE id = ?').get(order.purchaseOrderId)).toEqual({ status: 'closed' });
    database.prepare("UPDATE devices SET branch_id = 'branch-b'").run();
    expect(() => receivePurchase(database, { ...manager, grants: [{ branchId: 'branch-b', role: 'manager' }] }, request, NOW)).toThrow('different details');
  });
});

describe('catalog CSV import', () => {
  const csv = 'sku,name,price_paise,gst_rate_bp,hsn_code,barcode,serial_tracked,imeis_per_unit\nA-000002,"=SUM(1,1)",29900,1800,8544,,false,\n';

  it('previews and imports valid rows atomically', () => {
    const database = seeded();
    const preview = previewProductCsv(database, csv);

    expect(preview.errors).toEqual([]);
    expect(preview.valid).toBe(true);
    expect(preview.rows).toHaveLength(1);
    expect(preview.rows[0]?.name).toBe("'=SUM(1,1)");
    expect(importProductCsv(database, owner, 'import-1', csv, NOW)).toMatchObject({ imported: 1 });
    expect(importProductCsv(database, owner, 'import-1', csv, NOW)).toMatchObject({ imported: 1 });
    database.prepare("UPDATE devices SET branch_id = 'branch-b'").run();
    expect(() => importProductCsv(database, owner, 'import-1', csv, NOW)).toThrow('different details');
  });

  it('rejects invalid serial flags and duplicate barcodes during preview', () => {
    const database = seeded();
    const invalidFlag = 'sku,name,price_paise,gst_rate_bp,hsn_code,barcode,serial_tracked,imeis_per_unit\nA-000002,Bad,29900,1800,8544,,banana,\n';
    expect(previewProductCsv(database, invalidFlag).errors.join(' ')).toContain('serial_tracked must be true or false');

    database.exec("INSERT INTO products (sku,name,price_paise,price_version,active,hsn_code,gst_rate_bp) VALUES ('A-000003','Existing',1,1,1,'8544',1800); INSERT INTO product_barcodes (code,sku,created_at) VALUES ('4006381333931','A-000003','2026-11-29')");
    const duplicate = 'sku,name,price_paise,gst_rate_bp,hsn_code,barcode,serial_tracked,imeis_per_unit\nA-000004,New,29900,1800,8544,4006381333931,false,\n';
    expect(previewProductCsv(database, duplicate).errors.join(' ')).toContain('already belongs');
  });

  it('keeps a multi-line PO open until every line is complete', () => {
    const database = seeded();
    const order = createPurchaseOrder(database, manager, {
      requestId: 'po-multi', supplierName: 'Demo Supplies',
      lines: [
        { sku: 'A-000001', orderedQuantity: 2, unitCostPaise: 20000 },
      ],
    }, NOW);
    // This fixture keeps the check local: use a separate second SKU on the same PO.
    database.exec(`INSERT INTO products (sku, name, price_paise, price_version, active, hsn_code, gst_rate_bp) VALUES ('A-000002', 'Second cable', 29900, 1, 1, '8544', 1800);
      INSERT INTO inventory (branch_id, sku, quantity) VALUES ('branch-a', 'A-000002', 0);
      INSERT INTO purchase_order_lines (purchase_order_id, sku, ordered_quantity, unit_cost_paise) VALUES ('po-multi', 'A-000002', 1, 10000);`);
    receivePurchase(database, manager, {
      requestId: 'receipt-a', purchaseOrderId: order.purchaseOrderId,
      lines: [{ sku: 'A-000001', quantity: 2, unitCostPaise: 20000 }],
    }, NOW);
    expect(database.prepare('SELECT status FROM purchase_orders WHERE id = ?').get(order.purchaseOrderId)).toEqual({ status: 'open' });
  });

  it('blocks IMEI-tracked purchase receipts until serial PO support exists', () => {
    const database = seeded();
    database.exec("UPDATE products SET serial_tracked = 1, imeis_per_unit = 2 WHERE sku = 'A-000001'");
    const order = createPurchaseOrder(database, manager, {
      requestId: 'po-phone', supplierName: 'Demo Supplies',
      lines: [{ sku: 'A-000001', orderedQuantity: 1, unitCostPaise: 900000 }],
    }, NOW);
    expect(() => receivePurchase(database, manager, {
      requestId: 'receipt-phone', purchaseOrderId: order.purchaseOrderId,
      lines: [{ sku: 'A-000001', quantity: 1, unitCostPaise: 900000 }],
    }, NOW)).toThrow('IMEI-tracked');
  });

  it('rejects a whole file when any row is invalid', () => {
    const database = seeded();
    const bad = `${csv}A-000003,Bad item,0,1800,8544,,false,\n`;
    const preview = previewProductCsv(database, bad);

    expect(preview.valid).toBe(false);
    expect(preview.errors.length).toBeGreaterThan(0);
    expect(() => importProductCsv(database, owner, 'import-2', bad, NOW)).toThrow('CSV validation failed');
    expect(database.prepare('SELECT count(*) AS n FROM products').get()).toEqual({ n: 1 });
  });
});
