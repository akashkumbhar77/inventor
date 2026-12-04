import { randomUUID } from 'node:crypto';
import type { CounterDatabase } from './sqlite.js';
import type { Actor } from '../domain/permissions.js';
import { can } from '../domain/permissions.js';
import { syncDeviceId } from './provision.js';
import { addStock } from './valuation.js';

export interface PurchaseOrderLine { sku: string; orderedQuantity: number; unitCostPaise: number }
export interface PurchaseOrderRequest { requestId: string; supplierName: string; reference?: string; lines: readonly PurchaseOrderLine[] }
export interface PurchaseReceiptLine { sku: string; quantity: number; unitCostPaise: number }
export interface PurchaseReceiptRequest { requestId: string; purchaseOrderId: string; lines: readonly PurchaseReceiptLine[] }

export function listPurchaseOrders(database: CounterDatabase) {
  return database.prepare(`SELECT po.id, po.branch_id, po.supplier_name, po.reference, po.status, po.created_at,
    pol.sku, pol.ordered_quantity, pol.unit_cost_paise,
    coalesce((SELECT sum(prl.quantity) FROM purchase_receipts pr JOIN purchase_receipt_lines prl ON prl.receipt_id = pr.id
      WHERE pr.purchase_order_id = po.id AND prl.sku = pol.sku), 0) AS received_quantity
    FROM purchase_orders po JOIN purchase_order_lines pol ON pol.purchase_order_id = po.id
    ORDER BY po.created_at DESC, pol.sku`).all().reduce<Array<{ purchaseOrderId: string; branchId: string; supplierName: string; reference: string | null; status: string; createdAt: string; lines: { sku: string; orderedQuantity: number; receivedQuantity: number; unitCostPaise: number }[] }>>((orders, row) => {
      const id = String(row.id);
      const order = orders.find(item => item.purchaseOrderId === id);
      const line = { sku: String(row.sku), orderedQuantity: Number(row.ordered_quantity), receivedQuantity: Number(row.received_quantity), unitCostPaise: Number(row.unit_cost_paise) };
      if (order) order.lines.push(line);
      else orders.push({ purchaseOrderId: id, branchId: String(row.branch_id), supplierName: String(row.supplier_name), reference: row.reference === null ? null : String(row.reference), status: String(row.status), createdAt: String(row.created_at), lines: [line] });
      return orders;
    }, []);
}

function device(database: CounterDatabase) {
  const row = database.prepare('SELECT id, branch_id, last_sequence, last_seen_at FROM devices').get();
  if (!row) throw new Error('Counter is not provisioned');
  return row;
}

export function createPurchaseOrder(database: CounterDatabase, actor: Actor, request: PurchaseOrderRequest, now = Date.now()) {
  if (!request.requestId || !request.supplierName.trim()) throw new Error('PO request and supplier are required');
  if (!Array.isArray(request.lines) || request.lines.length === 0 || request.lines.length > 200) throw new Error('Add at least one PO line');
  const skus = new Set<string>();
  const lines = request.lines.map(line => {
    if (!line?.sku || !Number.isSafeInteger(line.orderedQuantity) || line.orderedQuantity <= 0) throw new Error('Ordered quantity must be positive');
    if (!Number.isSafeInteger(line.unitCostPaise) || line.unitCostPaise < 0) throw new Error('Purchase cost must be a whole number of paise');
    if (skus.has(line.sku)) throw new Error('Each SKU may appear only once');
    skus.add(line.sku);
    return line;
  });
  const reference = request.reference?.trim() || null;
  const branchForReplay = String(database.prepare('SELECT branch_id FROM devices').get()?.branch_id ?? '');
  const requestKey = JSON.stringify([branchForReplay, request.supplierName.trim(), reference, lines.map(line => [line.sku, line.orderedQuantity, line.unitCostPaise])]);

  database.exec('BEGIN IMMEDIATE');
  try {
    const counter = device(database);
    const branchId = String(counter.branch_id);
    if (!can(actor, 'purchase.po.create', branchId, now)) throw new Error('Not authorized to create purchase orders');

    const previous = database.prepare('SELECT id, request_key FROM purchase_orders WHERE id = ?').get(request.requestId);
    if (previous) {
      if (String(previous.request_key) !== requestKey) throw new Error('This PO was already saved with different details');
      database.exec('COMMIT');
      return { purchaseOrderId: request.requestId };
    }

    const createdAt = new Date(now).toISOString();
    database.prepare('INSERT INTO purchase_orders (id, request_key, branch_id, supplier_name, reference, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(request.requestId, requestKey, branchId, request.supplierName.trim(), reference, 'open', createdAt);
    for (const line of lines) {
      if (!database.prepare('SELECT 1 FROM products WHERE sku = ? AND active = 1').get(line.sku)) throw new Error(`Unknown or inactive product ${line.sku}`);
      database.prepare('INSERT INTO purchase_order_lines (purchase_order_id, sku, ordered_quantity, unit_cost_paise) VALUES (?, ?, ?, ?)')
        .run(request.requestId, line.sku, line.orderedQuantity, line.unitCostPaise);
    }

    const sequence = Number(counter.last_sequence) + 1;
    const operationId = randomUUID();
    database.prepare("INSERT INTO audit_events (id, user_id, action, entity_id, created_at) VALUES (?, ?, 'purchase_order.created', ?, ?)")
      .run(randomUUID(), actor.userId, request.requestId, createdAt);
    database.prepare("INSERT INTO outbox (id, sequence, type, payload, created_at) VALUES (?, ?, 'purchase_order.created', ?, ?)")
      .run(operationId, sequence, JSON.stringify({ operationId, type: 'purchase_order.created', schemaVersion: 1, deviceId: syncDeviceId(database), branchId, sequence, userId: actor.userId, createdAt, purchaseOrderId: request.requestId, supplierName: request.supplierName.trim(), reference, lines }), createdAt);
    database.prepare('UPDATE devices SET last_sequence = ?, last_seen_at = ? WHERE id = ?').run(sequence, now, String(counter.id));
    database.exec('COMMIT');
    return { purchaseOrderId: request.requestId };
  } catch (error) {
    if (database.isTransaction) database.exec('ROLLBACK');
    throw error;
  }
}

export function receivePurchase(database: CounterDatabase, actor: Actor, request: PurchaseReceiptRequest, now = Date.now()) {
  if (!request.requestId || !request.purchaseOrderId) throw new Error('Receipt request and purchase order are required');
  if (!Array.isArray(request.lines) || request.lines.length === 0) throw new Error('Add at least one receipt line');
  const skus = new Set<string>();
  const lines = request.lines.map(line => {
    if (!line?.sku || !Number.isSafeInteger(line.quantity) || line.quantity <= 0) throw new Error('Receipt quantity must be positive');
    if (!Number.isSafeInteger(line.unitCostPaise) || line.unitCostPaise < 0) throw new Error('Receipt cost must be a whole number of paise');
    if (skus.has(line.sku)) throw new Error('Each SKU may appear only once');
    skus.add(line.sku);
    return line;
  });
  const branchForReplay = String(database.prepare('SELECT branch_id FROM devices').get()?.branch_id ?? '');
  const requestKey = JSON.stringify([branchForReplay, request.purchaseOrderId, lines.map(line => [line.sku, line.quantity, line.unitCostPaise])]);

  database.exec('BEGIN IMMEDIATE');
  try {
    const counter = device(database);
    const branchId = String(counter.branch_id);
    if (!can(actor, 'stock.receive', branchId, now)) throw new Error('Not authorized to receive purchases');

    const previous = database.prepare('SELECT request_key FROM purchase_receipts WHERE id = ?').get(request.requestId);
    if (previous) {
      if (String(previous.request_key) !== requestKey) throw new Error('This receipt was already saved with different details');
      let outstanding = 0;
      for (const line of database.prepare('SELECT sku, ordered_quantity FROM purchase_order_lines WHERE purchase_order_id = ?').all(request.purchaseOrderId)) {
        const received = database.prepare(`SELECT coalesce(sum(prl.quantity), 0) AS quantity FROM purchase_receipts pr
          JOIN purchase_receipt_lines prl ON prl.receipt_id = pr.id
          WHERE pr.purchase_order_id = ? AND prl.sku = ?`).get(request.purchaseOrderId, String(line.sku))!.quantity;
        outstanding += Math.max(0, Number(line.ordered_quantity) - Number(received));
      }
      if (outstanding === 0) database.prepare("UPDATE purchase_orders SET status = 'closed' WHERE id = ?").run(request.purchaseOrderId);
      database.exec('COMMIT');
      return { received: lines.reduce((sum, line) => sum + line.quantity, 0), outstanding };
    }

    const order = database.prepare('SELECT branch_id FROM purchase_orders WHERE id = ?').get(request.purchaseOrderId);
    if (!order) throw new Error('Purchase order not found');
    if (String(order.branch_id) !== branchId) throw new Error('Purchase receipts must be recorded at the PO branch');

    const createdAt = new Date(now).toISOString();
    database.prepare('INSERT INTO purchase_receipts (id, request_key, purchase_order_id, branch_id, user_id, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(request.requestId, requestKey, request.purchaseOrderId, branchId, actor.userId, createdAt);

    let outstanding = 0;
    for (const [index, line] of lines.entries()) {
      const product = database.prepare('SELECT serial_tracked FROM products WHERE sku = ?').get(line.sku);
      if (Number(product?.serial_tracked) === 1) throw new Error('IMEI-tracked purchase receipts require serial-specific PO support');
      const poLine = database.prepare('SELECT ordered_quantity, unit_cost_paise FROM purchase_order_lines WHERE purchase_order_id = ? AND sku = ?')
        .get(request.purchaseOrderId, line.sku);
      if (!poLine) throw new Error(`SKU ${line.sku} is not on the purchase order`);
      const received = database.prepare(`SELECT coalesce(sum(prl.quantity), 0) AS quantity FROM purchase_receipts pr
        JOIN purchase_receipt_lines prl ON prl.receipt_id = pr.id
        WHERE pr.purchase_order_id = ? AND prl.sku = ?`).get(request.purchaseOrderId, line.sku)!.quantity;
      const ordered = Number(poLine.ordered_quantity);
      if (line.quantity > ordered - Number(received)) throw new Error(`Receipt quantity exceeds outstanding quantity for ${line.sku}`);
      addStock(database, branchId, line.sku, line.quantity, line.unitCostPaise);
      database.prepare('INSERT INTO purchase_receipt_lines (receipt_id, line_no, sku, quantity, unit_cost_paise) VALUES (?, ?, ?, ?, ?)')
        .run(request.requestId, index + 1, line.sku, line.quantity, line.unitCostPaise);
      database.prepare("INSERT INTO movements (id, branch_id, sku, quantity, reason, receipt_id, cost_paise, created_at) VALUES (?, ?, ?, ?, 'purchase_receipt', NULL, ?, ?)")
        .run(randomUUID(), branchId, line.sku, line.quantity, line.unitCostPaise * line.quantity, createdAt);
    }

    outstanding = 0;
    const remainingLines = database.prepare('SELECT sku, ordered_quantity FROM purchase_order_lines WHERE purchase_order_id = ?').all(request.purchaseOrderId);
    for (const poLine of remainingLines) {
      const received = database.prepare(`SELECT coalesce(sum(prl.quantity), 0) AS quantity FROM purchase_receipts pr
        JOIN purchase_receipt_lines prl ON prl.receipt_id = pr.id
        WHERE pr.purchase_order_id = ? AND prl.sku = ?`).get(request.purchaseOrderId, String(poLine.sku))!.quantity;
      outstanding += Number(poLine.ordered_quantity) - Number(received);
    }

    const sequence = Number(counter.last_sequence) + 1;
    const operationId = randomUUID();
    database.prepare("INSERT INTO audit_events (id, user_id, action, entity_id, created_at) VALUES (?, ?, 'purchase.received', ?, ?)")
      .run(randomUUID(), actor.userId, request.requestId, createdAt);
    database.prepare("INSERT INTO outbox (id, sequence, type, payload, created_at) VALUES (?, ?, 'purchase.received', ?, ?)")
      .run(operationId, sequence, JSON.stringify({ operationId, type: 'purchase.received', schemaVersion: 1, deviceId: syncDeviceId(database), branchId, sequence, userId: actor.userId, createdAt, receiptId: request.requestId, purchaseOrderId: request.purchaseOrderId, lines }), createdAt);
    if (outstanding === 0) database.prepare("UPDATE purchase_orders SET status = 'closed' WHERE id = ?").run(request.purchaseOrderId);
    database.prepare('UPDATE devices SET last_sequence = ?, last_seen_at = ? WHERE id = ?').run(sequence, now, String(counter.id));
    database.exec('COMMIT');
    return { received: lines.reduce((sum, line) => sum + line.quantity, 0), outstanding };
  } catch (error) {
    if (database.isTransaction) database.exec('ROLLBACK');
    throw error;
  }
}
