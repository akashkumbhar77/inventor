import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export interface SaleRequest {
  checkoutId: string;
  deviceId: string;
  branchId: string;
  sku: string;
  quantity: number;
  unitPricePaise: number;
}

export function acknowledgeSyncedSale(database: DatabaseSync, operationId: string): boolean {
  if (typeof operationId !== 'string' || !operationId.trim()) throw new Error('Operation ID is required');
  const result = database.prepare('UPDATE outbox SET acknowledged = 1 WHERE id = ?').run(operationId);
  return result.changes === 1;
}

export function completeSale(database: DatabaseSync, request: SaleRequest): string {
  if ([request.checkoutId, request.deviceId, request.branchId, request.sku].some(value => typeof value !== 'string' || !value.trim())) {
    throw new Error('Checkout, device, branch and SKU are required');
  }
  if (!Number.isSafeInteger(request.quantity) || request.quantity <= 0) throw new Error('Quantity must be a positive integer');
  if (!Number.isSafeInteger(request.unitPricePaise) || request.unitPricePaise < 0 || !Number.isSafeInteger(request.unitPricePaise * request.quantity)) {
    throw new Error('Invalid price or total');
  }

  const saleId = randomUUID();
  const operationId = randomUUID();
  const requestPayload = JSON.stringify([request.deviceId, request.branchId, request.sku, request.quantity, request.unitPricePaise]);
  database.exec('BEGIN IMMEDIATE');
  try {
    const device = database.prepare('SELECT branch_id, last_sequence FROM devices WHERE id = ?').get(request.deviceId);
    if (!device || device.branch_id !== request.branchId) throw new Error('Device is not assigned to branch');
    const previous = database.prepare('SELECT id, request_payload FROM sales WHERE checkout_id = ?').get(request.checkoutId);
    if (previous) {
      if (previous.request_payload !== requestPayload) throw new Error('Conflicting checkout ID');
      database.exec('COMMIT');
      return String(previous.id);
    }
    const sequence = Number(device.last_sequence) + 1;
    if (!Number.isSafeInteger(sequence)) throw new Error('Invalid device sequence');
    const updated = database.prepare('UPDATE inventory SET quantity = quantity - ? WHERE branch_id = ? AND sku = ? AND quantity >= ?')
      .run(request.quantity, request.branchId, request.sku, request.quantity);
    if (updated.changes !== 1) throw new Error('Insufficient stock or unknown product');
    database.prepare('INSERT INTO sales (id, checkout_id, request_payload, branch_id, sku, quantity, total_paise) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(saleId, request.checkoutId, requestPayload, request.branchId, request.sku, request.quantity, request.quantity * request.unitPricePaise);
    database.prepare('INSERT INTO movements (id, sale_id, branch_id, sku, quantity) VALUES (?, ?, ?, ?, ?)')
      .run(randomUUID(), saleId, request.branchId, request.sku, -request.quantity);
    database.prepare('INSERT INTO outbox (id, sale_id, payload) VALUES (?, ?, ?)')
      .run(operationId, saleId, JSON.stringify({ operationId, saleId, deviceId: request.deviceId, branchId: request.branchId, sequence, sku: request.sku, quantity: request.quantity, unitPricePaise: request.unitPricePaise }));
    database.prepare('UPDATE devices SET last_sequence = ? WHERE id = ?').run(sequence, request.deviceId);
    database.exec('COMMIT');
    return saleId;
  } catch (error) {
    if (database.isTransaction) {
      try {
        database.exec('ROLLBACK');
      } catch (rollbackError) {
        try {
          database.close();
        } catch (closeError) {
          throw new AggregateError([error, rollbackError, closeError], 'Transaction, rollback and connection close failed');
        }
        throw new AggregateError([error, rollbackError], 'Transaction and rollback failed');
      }
    }
    throw error;
  }
}