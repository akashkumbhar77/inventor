import { createHash, timingSafeEqual } from 'node:crypto';
import type { LoggerService } from '@nestjs/common';
import { z } from 'zod';

/** The part of a PostgreSQL client the sync apply needs. PGlite fits as is; a `pg` pool needs a small transaction wrapper. */
export interface SqlRunner {
  // Same row constraint as pg QueryResultRow.
  query<T extends Record<string, any> = Record<string, unknown>>(text: string, params?: unknown[]): Promise<{ rows: T[] }>;
}
export interface SyncDatabase extends SqlRunner {
  transaction<T>(fn: (tx: SqlRunner) => Promise<T>): Promise<T>;
}

/** applied and flagged are acknowledged by the counter; paused means stop sending until the owner resolves the issue (D1). */
export type SyncOutcome = 'applied' | 'flagged' | 'paused';
export interface PushResult {
  results: { operationId: string; outcome: SyncOutcome }[];
  paused: boolean;
}

/** The message is a log reason (unknown_device, device_revoked, wrong_secret); the counter only ever sees a generic 401. */
export class DeviceAuthError extends Error {}
/** An operation the server cannot trust. It pauses the device's queue (D1). */
class IntegrityError extends Error {
  constructor(readonly reason: string, message: string) {
    super(message);
  }
}

/** Only the operation ID is required up front; everything else is checked per operation so a bad one is retained, not bounced. */
export const pushSchema = z.strictObject({
  operations: z.array(z.looseObject({ operationId: z.string().min(1).max(100) })).min(1).max(50),
});

const id = z.string().min(1).max(100);
const paise = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const envelope = z.looseObject({
  type: z.string(), schemaVersion: z.number().int(), deviceId: id, branchId: id, sequence: z.number().int().positive().max(2 ** 31 - 1),
});
const saleCompleted = z.looseObject({
  saleId: id, invoiceNumber: z.string().min(1).max(40), checkoutId: id, userId: id, createdAt: z.iso.datetime(), testBill: z.boolean(),
  totalPaise: paise,
  payment: z.looseObject({ method: z.enum(['cash', 'upi', 'card']), tenderedPaise: paise.nullable(), changePaise: paise }),
  lines: z.array(z.looseObject({
    lineNo: z.number().int().positive(), sku: id, name: z.string().min(1).max(200), quantity: z.number().int().positive().max(2 ** 31 - 1),
    unitPricePaise: paise, priceVersion: z.number().int().positive(), hsnCode: z.string().max(8), gstRateBp: z.number().int().min(0).max(10_000),
    discountPaise: paise, taxablePaise: paise, cgstPaise: paise, sgstPaise: paise, amountPaise: paise, costPaise: paise.nullable(),
    phones: z.array(z.strictObject({ imei: z.string(), imei2: z.string().optional() })).nullable(),
  })).min(1).max(200),
});

const sha256 = (text: string) => createHash('sha256').update(text).digest();
/** Sorted keys, so the stored hash does not change when a later server version parses operations differently. */
const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical)
  : value !== null && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical((value as Record<string, unknown>)[key])]))
  : value;
/** What a reconciliation issue keeps: the operation without customer details (D6). */
const retained = ({ customer: _customer, ...operation }: Record<string, unknown>) => JSON.stringify(operation);
const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && timingSafeEqual(a, b);

export interface DeviceView {
  deviceId: string;
  branchId: string;
  lastSequence: number;
  paused: boolean;
}

/** Checks a device secret and returns what the counter needs to confirm it is talking to the right server as the right device. */
export async function authenticateDevice(db: SqlRunner, deviceId: string, secret: string): Promise<DeviceView> {
  const [device] = (await db.query<{ branch_id: string; last_sequence: number; paused_at: Date | null; secret_hash: Uint8Array; revoked_at: Date | null }>(
    'SELECT branch_id, last_sequence, paused_at, secret_hash, revoked_at FROM device WHERE id = $1', [deviceId])).rows;
  if (!device) throw new DeviceAuthError('unknown_device');
  if (device.revoked_at !== null) throw new DeviceAuthError('device_revoked');
  if (!sameBytes(device.secret_hash, sha256(secret))) throw new DeviceAuthError('wrong_secret');
  return { deviceId, branchId: device.branch_id, lastSequence: device.last_sequence, paused: device.paused_at !== null };
}

/** SHA-256 as stored in device.secret_hash. */
export const hashDeviceSecret = (secret: string): Buffer => sha256(secret);

/**
 * Applies a counter's batch in order, each operation in its own transaction. Duplicates return their stored outcome,
 * so a lost acknowledgement is safe to resend. Stops at the first operation that pauses the queue.
 */
export async function pushOperations(db: SyncDatabase, request: {
  deviceId: string; secret: string; operations: z.infer<typeof pushSchema>['operations']; now: Date; logger: LoggerService; requestId: string;
}): Promise<PushResult> {
  const { deviceId, operations, now, logger, requestId } = request;
  let current: Operation | undefined;
  try {
    await authenticateDevice(db, deviceId, request.secret);

    const results: PushResult['results'] = [];
    for (const operation of operations) {
      current = operation;
      // Identifiers only: payloads can carry customer details (D6) and never go to the log.
      const fields = { requestId, deviceId, operationId: operation.operationId, sequence: operation.sequence, type: operation.type };
      let result: Applied;
      try {
        result = await db.transaction(tx => applyOperation(tx, deviceId, operation, now));
      } catch (error) {
        if (!(error instanceof IntegrityError)) throw error;
        // Separate transaction: the failed apply rolled back, but the issue and the pause must persist.
        const issueOpened = await db.transaction(tx => recordIntegrityIssue(tx, deviceId, operation, error, now));
        logger.warn('sync.queue_paused', { ...fields, cause: error.reason, detail: error.message, issueOpened });
        result = { outcome: 'paused' };
      }
      if (result.reason === 'invoice_number_reused') logger.warn('sync.operation_flagged', { ...fields, reason: result.reason });
      else if (result.reason === 'queue_already_paused') logger.warn('sync.operation_held', { ...fields, reason: result.reason });
      else if (result.outcome !== 'paused') logger.log('sync.operation', { ...fields, outcome: result.outcome, duplicate: result.reason === 'duplicate' });
      results.push({ operationId: operation.operationId, outcome: result.outcome });
      if (result.outcome === 'paused') return { results, paused: true };
    }
    return { results, paused: false };
  } catch (error) {
    if (!(error instanceof DeviceAuthError)) {
      logger.error('sync.push_failed', error, { requestId, deviceId, operationId: current?.operationId, sequence: current?.sequence, type: current?.type });
    }
    throw error;
  }
}

type Operation = z.infer<typeof pushSchema>['operations'][number];
interface Applied {
  outcome: SyncOutcome;
  reason?: 'duplicate' | 'queue_already_paused' | 'invoice_number_reused';
}

async function applyOperation(tx: SqlRunner, deviceId: string, operation: Operation, now: Date): Promise<Applied> {
  const hash = sha256(JSON.stringify(canonical(operation)));
  const [device] = (await tx.query<{ branch_id: string; last_sequence: number; paused_at: Date | null; revoked_at: Date | null }>(
    'SELECT branch_id, last_sequence, paused_at, revoked_at FROM device WHERE id = $1 FOR UPDATE', [deviceId])).rows;
  if (!device || device.revoked_at !== null) throw new DeviceAuthError('device_revoked');

  const [previous] = (await tx.query<{ device_id: string; payload_hash: Uint8Array; status: 'applied' | 'flagged' }>(
    'SELECT device_id, payload_hash, status FROM sync_operation WHERE operation_id = $1', [operation.operationId])).rows;
  if (previous) {
    if (previous.device_id === deviceId && sameBytes(previous.payload_hash, hash)) return { outcome: previous.status, reason: 'duplicate' };
    throw new IntegrityError('conflicting_operation_id', 'This operation ID was already received with different contents');
  }
  if (device.paused_at !== null) return { outcome: 'paused', reason: 'queue_already_paused' };

  const head = envelope.safeParse(operation);
  if (!head.success) throw new IntegrityError('malformed_operation', z.prettifyError(head.error));
  if (head.data.deviceId !== deviceId || head.data.branchId !== device.branch_id) throw new IntegrityError('wrong_device_or_branch', 'Operation names another device or a branch this device does not own');
  const expected = device.last_sequence + 1;
  if (head.data.sequence !== expected) {
    throw new IntegrityError(head.data.sequence < expected ? 'sequence_reused' : 'sequence_gap', `Expected sequence ${expected}, received ${head.data.sequence}`);
  }
  // shortcut: slice 1 accepts only sales; other types pause the queue until slice 3 adds them.
  if (head.data.type !== 'sale.completed' || head.data.schemaVersion !== 1) throw new IntegrityError('unsupported_operation', `${head.data.type} v${head.data.schemaVersion} is not accepted yet`);
  const parsed = saleCompleted.safeParse(operation);
  if (!parsed.success) throw new IntegrityError('malformed_operation', z.prettifyError(parsed.error));
  const sale = parsed.data;
  if (sale.lines.reduce((sum, line) => sum + line.amountPaise, 0) !== sale.totalPaise) throw new IntegrityError('malformed_operation', 'Sale total does not match its lines');

  // A reused invoice number is a business anomaly: the counter already committed the sale, so record it and flag it (D1).
  const reused = (await tx.query('SELECT 1 FROM sale WHERE branch_id = $1 AND invoice_number = $2 AND test_bill = $3 LIMIT 1',
    [device.branch_id, sale.invoiceNumber, sale.testBill])).rows.length > 0;
  const status = reused ? 'flagged' : 'applied';

  // Customer details are deliberately not stored centrally until the DPDP review (D6).
  await tx.query(`INSERT INTO sale (id, operation_id, branch_id, device_id, user_id, checkout_id, invoice_number, total_paise, payment_method, tendered_paise, change_paise, test_bill, created_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
  [sale.saleId, operation.operationId, device.branch_id, deviceId, sale.userId, sale.checkoutId, sale.invoiceNumber, sale.totalPaise,
    sale.payment.method, sale.payment.tenderedPaise, sale.payment.changePaise, sale.testBill, sale.createdAt]);
  for (const line of sale.lines) {
    await tx.query(`INSERT INTO sale_line (sale_id, line_no, sku, name, quantity, unit_price_paise, price_version, hsn_code, gst_rate_bp, discount_paise,
      taxable_paise, cgst_paise, sgst_paise, amount_paise, cost_paise, phones) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
    [sale.saleId, line.lineNo, line.sku, line.name, line.quantity, line.unitPricePaise, line.priceVersion, line.hsnCode, line.gstRateBp, line.discountPaise,
      line.taxablePaise, line.cgstPaise, line.sgstPaise, line.amountPaise, line.costPaise, line.phones === null ? null : JSON.stringify(line.phones)]);
  }
  if (reused) {
    await tx.query(`INSERT INTO sync_issue (device_id, operation_id, sequence, kind, cause, detail, payload, created_at) VALUES ($1, $2, $3, 'anomaly', 'invoice_number_reused', $4, $5, $6)`,
      [deviceId, operation.operationId, head.data.sequence, `Invoice ${sale.invoiceNumber} was already received for this branch`, retained(operation), now]);
  }
  await tx.query('INSERT INTO sync_operation (operation_id, device_id, sequence, type, schema_version, payload_hash, status, received_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
    [operation.operationId, deviceId, head.data.sequence, head.data.type, head.data.schemaVersion, hash, status, now]);
  await tx.query('UPDATE device SET last_sequence = $2 WHERE id = $1', [deviceId, head.data.sequence]);
  return reused ? { outcome: 'flagged', reason: 'invoice_number_reused' } : { outcome: 'applied' };
}

/** One open integrity issue per pause: a retried bad operation does not open another. */
async function recordIntegrityIssue(tx: SqlRunner, deviceId: string, operation: Operation, error: IntegrityError, now: Date): Promise<boolean> {
  const [device] = (await tx.query<{ paused_at: Date | null }>('SELECT paused_at FROM device WHERE id = $1 FOR UPDATE', [deviceId])).rows;
  if (!device || device.paused_at !== null) return false;
  const { sequence } = operation;
  const storedSequence = typeof sequence === 'number' && Number.isInteger(sequence) && sequence > 0 && sequence < 2 ** 31 ? sequence : null;
  await tx.query(`INSERT INTO sync_issue (device_id, operation_id, sequence, kind, cause, detail, payload, created_at) VALUES ($1, $2, $3, 'integrity', $4, $5, $6, $7)`,
    [deviceId, operation.operationId, storedSequence, error.reason, error.message, retained(operation), now]);
  await tx.query('UPDATE device SET paused_at = $2 WHERE id = $1', [deviceId, now]);
  return true;
}
