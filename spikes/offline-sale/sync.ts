import type { DatabaseSync } from 'node:sqlite';

export interface SyncSale {
  operationId: string;
  saleId: string;
  deviceId: string;
  branchId: string;
  sequence: number;
  sku: string;
  quantity: number;
  unitPricePaise: number;
}

export type SyncOutcome = 'applied' | 'duplicate';

export function applySyncedSale(database: DatabaseSync, sale: SyncSale): SyncOutcome {
  if ([sale.operationId, sale.saleId, sale.deviceId, sale.branchId, sale.sku].some(value => !value.trim())) {
    throw new Error('Operation identifiers are required');
  }
  if (!Number.isSafeInteger(sale.sequence) || sale.sequence <= 0 || !Number.isSafeInteger(sale.quantity) || sale.quantity <= 0) {
    throw new Error('Invalid sequence or quantity');
  }
  const total = sale.quantity * sale.unitPricePaise;
  if (!Number.isSafeInteger(sale.unitPricePaise) || sale.unitPricePaise < 0 || !Number.isSafeInteger(total)) {
    throw new Error('Invalid price or total');
  }

  const payload = JSON.stringify([sale.operationId, sale.saleId, sale.deviceId, sale.branchId, sale.sequence, sale.sku, sale.quantity, sale.unitPricePaise]);
  database.exec('BEGIN IMMEDIATE');
  try {
    const device = database.prepare('SELECT branch_id, last_sequence FROM devices WHERE id = ?').get(sale.deviceId);
    if (!device || device.branch_id !== sale.branchId) throw new Error('Device is not assigned to branch');
    const previous = database.prepare('SELECT payload FROM applied_operations WHERE id = ?').get(sale.operationId);
    if (previous) {
      if (previous.payload !== payload) throw new Error('Conflicting operation ID');
      database.exec('COMMIT');
      return 'duplicate';
    }
    if (sale.sequence !== Number(device.last_sequence) + 1) throw new Error('Unexpected device sequence');
    const updated = database.prepare('UPDATE inventory SET quantity = quantity - ? WHERE branch_id = ? AND sku = ? AND quantity >= ?')
      .run(sale.quantity, sale.branchId, sale.sku, sale.quantity);
    if (updated.changes !== 1) throw new Error('Insufficient stock or unknown product');
    database.prepare('INSERT INTO sales (id, branch_id, sku, quantity, total_paise) VALUES (?, ?, ?, ?, ?)')
      .run(sale.saleId, sale.branchId, sale.sku, sale.quantity, total);
    database.prepare('INSERT INTO movements (sale_id, branch_id, sku, quantity) VALUES (?, ?, ?, ?)')
      .run(sale.saleId, sale.branchId, sale.sku, -sale.quantity);
    database.prepare('INSERT INTO applied_operations (id, payload) VALUES (?, ?)').run(sale.operationId, payload);
    database.prepare('UPDATE devices SET last_sequence = ? WHERE id = ?').run(sale.sequence, sale.deviceId);
    database.exec('COMMIT');
    return 'applied';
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