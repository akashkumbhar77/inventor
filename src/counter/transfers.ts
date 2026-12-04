import { randomUUID } from 'node:crypto';
import type { CounterDatabase } from './sqlite.js';
import type { Actor } from '../domain/permissions.js';
import { can } from '../domain/permissions.js';
import { syncDeviceId } from './provision.js';
import { addUnknownStock, removeStock } from './valuation.js';

export interface DispatchRequest {
  requestId: string;
  destinationBranchId: string;
  sku: string;
  quantity: number;
}
export function listTransfers(database: CounterDatabase) {
  return database.prepare(`SELECT id, source_branch_id, destination_branch_id, sku, quantity, status, accepted_quantity, short_quantity, dispatched_at, received_at
    FROM transfers ORDER BY dispatched_at DESC`).all().map(row => ({
      transferId: String(row.id), sourceBranchId: String(row.source_branch_id), destinationBranchId: String(row.destination_branch_id),
      sku: String(row.sku), quantity: Number(row.quantity), status: String(row.status), acceptedQuantity: row.accepted_quantity === null ? null : Number(row.accepted_quantity),
      shortQuantity: row.short_quantity === null ? null : Number(row.short_quantity), dispatchedAt: String(row.dispatched_at), receivedAt: row.received_at === null ? null : String(row.received_at),
  }));
}

export interface ReceiveRequest {
  requestId: string;
  transferId: string;
  acceptedQuantity: number;
}

export function dispatchTransfer(database: CounterDatabase, actor: Actor, request: DispatchRequest, now = Date.now()) {
  if (!request.requestId || !request.destinationBranchId || !request.sku) throw new Error('Transfer destination and product are required');
  if (!Number.isSafeInteger(request.quantity) || request.quantity <= 0) throw new Error('Transfer quantity must be positive');

  database.exec('BEGIN IMMEDIATE');
  try {
    const device = database.prepare('SELECT id, branch_id, last_sequence, last_seen_at FROM devices').get();
    if (!device) throw new Error('Counter is not provisioned');
    const sourceBranchId = String(device.branch_id);
    if (!can(actor, 'transfer.manage', sourceBranchId, now)) throw new Error('Not authorized to dispatch transfers');
    if (request.destinationBranchId === sourceBranchId) throw new Error('Choose a different destination branch');
    if (now < Number(device.last_seen_at)) throw new Error('Counter clock is behind its last recorded time');

    const requestKey = JSON.stringify([sourceBranchId, request.destinationBranchId, request.sku, request.quantity]);
    const previous = database.prepare('SELECT id, request_key FROM transfers WHERE id = ?').get(request.requestId);
    if (previous) {
      if (String(previous.request_key) !== requestKey) throw new Error('This transfer was already saved with different details');
      database.exec('COMMIT');
      return { transferId: request.requestId };
    }

    const product = database.prepare('SELECT serial_tracked FROM products WHERE sku = ? AND active = 1').get(request.sku);
    if (!product) throw new Error('Product not found');
    if (Number(product.serial_tracked) === 1) throw new Error('IMEI-tracked phone transfers require serial-specific dispatch and receipt support');

    const createdAt = new Date(now).toISOString();
    removeStock(database, sourceBranchId, request.sku, request.quantity, `Insufficient stock for transfer ${request.requestId}`);
    database.prepare(`INSERT INTO transfers (id, request_key, source_branch_id, destination_branch_id, sku, quantity, status, dispatched_at)
      VALUES (?, ?, ?, ?, ?, ?, 'dispatched', ?)`).run(request.requestId, requestKey, sourceBranchId, request.destinationBranchId, request.sku, request.quantity, createdAt);
    database.prepare("INSERT INTO movements (id, branch_id, sku, quantity, reason, transfer_id, created_at) VALUES (?, ?, ?, ?, 'transfer_dispatch', ?, ?)")
      .run(randomUUID(), sourceBranchId, request.sku, -request.quantity, request.requestId, createdAt);

    const sequence = Number(device.last_sequence) + 1;
    const operationId = randomUUID();
    database.prepare("INSERT INTO audit_events (id, user_id, action, entity_id, created_at) VALUES (?, ?, 'transfer.dispatched', ?, ?)")
      .run(randomUUID(), actor.userId, request.requestId, createdAt);
    database.prepare("INSERT INTO outbox (id, sequence, type, payload, created_at) VALUES (?, ?, 'transfer.dispatched', ?, ?)")
      .run(operationId, sequence, JSON.stringify({ operationId, type: 'transfer.dispatched', schemaVersion: 1, deviceId: syncDeviceId(database), branchId: sourceBranchId, sequence, userId: actor.userId, createdAt, transferId: request.requestId, destinationBranchId: request.destinationBranchId, sku: request.sku, quantity: request.quantity }), createdAt);
    database.prepare('UPDATE devices SET last_sequence = ?, last_seen_at = ? WHERE id = ?').run(sequence, now, String(device.id));
    database.exec('COMMIT');
    return { transferId: request.requestId };
  } catch (error) {
    if (database.isTransaction) database.exec('ROLLBACK');
    throw error;
  }
}

export function receiveTransfer(database: CounterDatabase, actor: Actor, request: ReceiveRequest, now = Date.now()) {
  if (!request.requestId || !request.transferId) throw new Error('Receipt request and transfer are required');
  if (!Number.isSafeInteger(request.acceptedQuantity) || request.acceptedQuantity < 0) throw new Error('Accepted quantity must be a whole number');

  database.exec('BEGIN IMMEDIATE');
  try {
    const device = database.prepare('SELECT id, branch_id, last_sequence, last_seen_at FROM devices').get();
    if (!device) throw new Error('Counter is not provisioned');
    const transfer = database.prepare('SELECT * FROM transfers WHERE id = ?').get(request.transferId);
    if (!transfer) throw new Error('Transfer not found');
    const destinationBranchId = String(transfer.destination_branch_id);
    if (String(device.branch_id) !== destinationBranchId) throw new Error('The receiving counter must be on the destination counter branch');

    if (!can(actor, 'transfer.manage', destinationBranchId, now)) throw new Error('Not authorized to receive transfers at this branch');

    if (transfer.receive_request_id) {
      if (String(transfer.receive_request_id) !== request.requestId || Number(transfer.accepted_quantity) !== request.acceptedQuantity) throw new Error('This transfer receipt was already saved with different details');
      database.exec('COMMIT');
      return { transferId: request.transferId, acceptedQuantity: Number(transfer.accepted_quantity), shortQuantity: Number(transfer.short_quantity) };
    }

    if (String(transfer.status) !== 'dispatched') throw new Error('Transfer is not available to receive');
    if (request.acceptedQuantity > Number(transfer.quantity)) throw new Error('Accepted quantity exceeds dispatched quantity');

    const createdAt = new Date(now).toISOString();
    const shortQuantity = Number(transfer.quantity) - request.acceptedQuantity;
    const status = shortQuantity === 0 ? 'received' : 'discrepancy';
    if (request.acceptedQuantity > 0) {
      addUnknownStock(database, destinationBranchId, String(transfer.sku), request.acceptedQuantity);
      database.prepare("INSERT INTO movements (id, branch_id, sku, quantity, reason, transfer_id, created_at) VALUES (?, ?, ?, ?, 'transfer_receive', ?, ?)")
        .run(randomUUID(), destinationBranchId, String(transfer.sku), request.acceptedQuantity, request.transferId, createdAt);
    }
    const replayKey = JSON.stringify([request.transferId, request.acceptedQuantity]);
    database.prepare('UPDATE transfers SET status = ?, accepted_quantity = ?, short_quantity = ?, received_at = ?, received_by = ?, receive_request_id = ?, receive_request_key = ? WHERE id = ?')
      .run(status, request.acceptedQuantity, shortQuantity, createdAt, actor.userId, request.requestId, replayKey, request.transferId);

    const sequence = Number(device.last_sequence) + 1;
    const operationId = randomUUID();
    database.prepare("INSERT INTO audit_events (id, user_id, action, entity_id, created_at) VALUES (?, ?, 'transfer.received', ?, ?)")
      .run(randomUUID(), actor.userId, request.transferId, createdAt);
    database.prepare("INSERT INTO outbox (id, sequence, type, payload, created_at) VALUES (?, ?, 'transfer.received', ?, ?)")
      .run(operationId, sequence, JSON.stringify({ operationId, type: 'transfer.received', schemaVersion: 1, deviceId: syncDeviceId(database), branchId: destinationBranchId, sequence, userId: actor.userId, createdAt, transferId: request.transferId, sku: String(transfer.sku), acceptedQuantity: request.acceptedQuantity, shortQuantity }), createdAt);
    database.prepare('UPDATE devices SET last_sequence = ?, last_seen_at = ? WHERE id = ?').run(sequence, now, String(device.id));
    database.exec('COMMIT');
    return { transferId: request.transferId, acceptedQuantity: request.acceptedQuantity, shortQuantity };
  } catch (error) {
    if (database.isTransaction) database.exec('ROLLBACK');
    throw error;
  }
}
