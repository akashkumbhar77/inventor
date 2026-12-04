import { randomUUID } from 'node:crypto';
import type { CounterDatabase } from './sqlite.js';
import type { Actor } from '../domain/permissions.js';
import { can } from '../domain/permissions.js';
import { syncDeviceId } from './provision.js';
import { addAtAverage, addStock, addUnknownStock } from './valuation.js';

export interface ReturnLineRequest {
  sku: string;
  quantity: number;
  resaleable: boolean;
}
export interface ReturnRequest {
  requestId: string;
  checkoutId: string;
  lines: readonly ReturnLineRequest[];
}

export function recordReturn(database: CounterDatabase, actor: Actor, request: ReturnRequest, now = Date.now()): { returnId: string } {
  if (!request.requestId || !request.checkoutId) throw new Error('Return request and original bill are required');
  if (!Array.isArray(request.lines) || request.lines.length === 0 || request.lines.length > 200) throw new Error('Add at least one return line');
  const lines = request.lines.map(line => {
    if (!line?.sku || !Number.isSafeInteger(line.quantity) || line.quantity <= 0) throw new Error('Each return quantity must be a positive whole number');
    if (typeof line.resaleable !== 'boolean') throw new Error('Choose whether each line is resaleable');
    return line;
  });
  const branchForReplay = String(database.prepare('SELECT branch_id FROM devices').get()?.branch_id ?? '');
  const requestKey = JSON.stringify([branchForReplay, request.checkoutId, lines.map(line => [line.sku, line.quantity, line.resaleable])]);

  database.exec('BEGIN IMMEDIATE');
  try {
    const devices = database.prepare('SELECT id, branch_id, last_sequence, last_seen_at FROM devices').all();
    if (devices.length !== 1) throw new Error('Counter is not provisioned');
    const device = devices[0]!;
    const branchId = String(device.branch_id);
    if (!can(actor, 'sale.return', branchId, now)) throw new Error('Not authorized to record a return at this branch');
    if (now < Number(device.last_seen_at)) throw new Error('Counter clock is behind its last recorded time');

    const previous = database.prepare('SELECT id, request_key FROM returns WHERE id = ?').get(request.requestId);
    if (previous) {
      if (String(previous.request_key) !== requestKey) throw new Error('This return was already saved with different details');
      database.exec('COMMIT');
      return { returnId: request.requestId };
    }

    const sale = database.prepare('SELECT id, branch_id FROM sales WHERE checkout_id = ?').get(request.checkoutId);
    if (!sale) throw new Error('Original bill not found');
    if (String(sale.branch_id) !== branchId) throw new Error('Returns are accepted only at the branch where the bill was sold');

    const createdAt = new Date(now).toISOString();
    database.prepare('INSERT INTO returns (id, request_key, checkout_id, branch_id, user_id, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(request.requestId, requestKey, request.checkoutId, branchId, actor.userId, createdAt);

    const requestedBySku = new Map<string, number>();
    for (const [index, line] of lines.entries()) {
      const saleLine = database.prepare('SELECT quantity, cost_paise FROM sale_lines WHERE sale_id = ? AND sku = ?').get(String(sale.id), line.sku);
      if (!saleLine) throw new Error(`SKU ${line.sku} is not on the original bill`);
      const returned = database.prepare(`SELECT coalesce(sum(rl.quantity), 0) AS quantity
        FROM returns r JOIN return_lines rl ON rl.return_id = r.id
        WHERE r.checkout_id = ? AND rl.sku = ? AND r.id <> ?`).get(request.checkoutId, line.sku, request.requestId)!.quantity;
      const priorInRequest = requestedBySku.get(line.sku) ?? 0;
      const remaining = Number(saleLine.quantity) - Number(returned) - priorInRequest;
      if (line.quantity > remaining) throw new Error(`Return quantity exceeds the remaining sale quantity for ${line.sku}`);
      requestedBySku.set(line.sku, priorInRequest + line.quantity);

      database.prepare('INSERT INTO return_lines (return_id, line_no, sku, quantity, resaleable) VALUES (?, ?, ?, ?, ?)')
        .run(request.requestId, index + 1, line.sku, line.quantity, line.resaleable ? 1 : 0);
      if (line.resaleable) {
        const product = database.prepare('SELECT serial_tracked FROM products WHERE sku = ?').get(line.sku);
        if (Number(product?.serial_tracked) === 1) throw new Error('IMEI-tracked phone returns require serial-specific return support');
        const onHand = Number(database.prepare('SELECT quantity FROM inventory WHERE branch_id = ? AND sku = ?').get(branchId, line.sku)?.quantity ?? 0);
        if (onHand === 0) {
          const saleCost = saleLine.cost_paise === null ? null : Number(saleLine.cost_paise);
          if (saleCost === null) addUnknownStock(database, branchId, line.sku, line.quantity);
          else {
            const unitCost = Math.floor(saleCost / Number(saleLine.quantity));
            addStock(database, branchId, line.sku, line.quantity, unitCost);
          }
        } else {
          addAtAverage(database, branchId, line.sku, line.quantity);
        }
        database.prepare("INSERT INTO movements (id, branch_id, sku, quantity, reason, return_id, created_at) VALUES (?, ?, ?, ?, 'return', ?, ?)")
          .run(randomUUID(), branchId, line.sku, line.quantity, request.requestId, createdAt);
      }
    }

    const sequence = Number(device.last_sequence) + 1;
    const operationId = randomUUID();
    database.prepare("INSERT INTO audit_events (id, user_id, action, entity_id, created_at) VALUES (?, ?, 'sale.returned', ?, ?)")
      .run(randomUUID(), actor.userId, request.requestId, createdAt);
    database.prepare("INSERT INTO outbox (id, sequence, type, payload, created_at) VALUES (?, ?, 'sale.returned', ?, ?)")
      .run(operationId, sequence, JSON.stringify({ operationId, type: 'sale.returned', schemaVersion: 1, deviceId: syncDeviceId(database), branchId, sequence, userId: actor.userId, createdAt, ...request }), createdAt);
    database.prepare('UPDATE devices SET last_sequence = ?, last_seen_at = ? WHERE id = ?').run(sequence, now, String(device.id));
    database.exec('COMMIT');
    return { returnId: request.requestId };
  } catch (error) {
    if (database.isTransaction) database.exec('ROLLBACK');
    throw error;
  }
}
