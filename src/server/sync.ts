import { createHash, timingSafeEqual } from 'node:crypto';
import type { LoggerService } from '@nestjs/common';
import type { Alerts } from './alerts.js';
import { appliers, isSupportedType, schemas, type Anomaly, type ApplyContext } from './apply.js';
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
const envelope = z.looseObject({
  type: z.string(), schemaVersion: z.number().int(), deviceId: id, branchId: id, sequence: z.number().int().positive().max(2 ** 31 - 1),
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

/** A counter's app version as it reports it (for example "0.1.2"), or null for anything else, which is then ignored. */
export const counterVersion = (value: string | undefined): string | null =>
  value !== undefined && /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[0-9A-Za-z.-]{1,20})?$/.test(value) ? value : null;

/**
 * Checks a device secret and returns what the counter needs to confirm it is talking to the right server as the right device.
 * A reported app version is stored after the check, so the owner sees what each counter runs now, not what it ran when it connected.
 */
export async function authenticateDevice(db: SqlRunner, deviceId: string, secret: string, appVersion: string | null = null): Promise<DeviceView> {
  const [device] = (await db.query<{ branch_id: string; last_sequence: number; paused_at: Date | null; secret_hash: Uint8Array; revoked_at: Date | null }>(
    'SELECT branch_id, last_sequence, paused_at, secret_hash, revoked_at FROM device WHERE id = $1', [deviceId])).rows;
  if (!device) throw new DeviceAuthError('unknown_device');
  if (device.revoked_at !== null) throw new DeviceAuthError('device_revoked');
  if (!sameBytes(device.secret_hash, sha256(secret))) throw new DeviceAuthError('wrong_secret');
  await db.query('UPDATE device SET last_seen_at = now(), app_version = COALESCE($2, app_version) WHERE id = $1', [deviceId, appVersion]);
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
  /** Told once per pause (D2: the owner is alerted). */
  alerts?: Pick<Alerts, 'paused'>;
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
        const opened = await db.transaction(tx => recordIntegrityIssue(tx, deviceId, operation, error, now));
        logger.warn('sync.queue_paused', { ...fields, cause: error.reason, detail: error.message, issueOpened: opened !== null, issueId: opened?.issueId });
        if (opened) request.alerts?.paused({ ...opened, deviceId, cause: error.reason, detail: error.message, requestId });
        result = { outcome: 'paused' };
      }
      if (result.anomalies) logger.warn('sync.operation_flagged', { ...fields, causes: result.anomalies.map(anomaly => anomaly.cause), details: result.anomalies.map(anomaly => anomaly.detail) });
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
  reason?: 'duplicate' | 'queue_already_paused';
  anomalies?: Anomaly[];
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
    throw head.data.sequence < expected
      ? new IntegrityError('sequence_reused', `Expected sequence ${expected}, received ${head.data.sequence}. If this counter was restored from a backup, make a connection code in the owner app and enter it on the counter (Connect to server): it is registered again as a replacement and this pause is resolved.`)
      : new IntegrityError('sequence_gap', `Expected sequence ${expected}, received ${head.data.sequence}`);
  }
  if (!isSupportedType(head.data.type) || head.data.schemaVersion !== 1) throw new IntegrityError('unsupported_operation', `${head.data.type} v${head.data.schemaVersion} is not accepted by this server`);
  const type = head.data.type;
  const parsed = schemas[type].safeParse(operation);
  if (!parsed.success) throw new IntegrityError('malformed_operation', z.prettifyError(parsed.error));

  const context: ApplyContext = { tx, operationId: operation.operationId, branchId: device.branch_id, deviceId, anomalies: [] };
  await (appliers[type] as (context: ApplyContext, fields: unknown) => Promise<void>)(context, parsed.data);
  // The counter already committed these facts, so they are recorded and flagged for reconciliation (D1).
  for (const anomaly of context.anomalies) {
    await tx.query(`INSERT INTO sync_issue (device_id, operation_id, sequence, kind, cause, detail, payload, created_at) VALUES ($1, $2, $3, 'anomaly', $4, $5, $6, $7)`,
      [deviceId, operation.operationId, head.data.sequence, anomaly.cause, anomaly.detail, retained(operation), now]);
  }
  const status = context.anomalies.length > 0 ? 'flagged' : 'applied';
  await tx.query('INSERT INTO sync_operation (operation_id, device_id, sequence, type, schema_version, payload_hash, status, received_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
    [operation.operationId, deviceId, head.data.sequence, type, head.data.schemaVersion, hash, status, now]);
  await tx.query('UPDATE device SET last_sequence = $2 WHERE id = $1', [deviceId, head.data.sequence]);
  return context.anomalies.length > 0 ? { outcome: 'flagged', anomalies: context.anomalies } : { outcome: 'applied' };
}

/** One open integrity issue per pause: a retried bad operation does not open another. */
async function recordIntegrityIssue(tx: SqlRunner, deviceId: string, operation: Operation, error: IntegrityError, now: Date): Promise<{ issueId: string; branchId: string; sequence: number | null } | null> {
  const [device] = (await tx.query<{ paused_at: Date | null; branch_id: string }>('SELECT paused_at, branch_id FROM device WHERE id = $1 FOR UPDATE', [deviceId])).rows;
  if (!device || device.paused_at !== null) return null;
  const { sequence } = operation;
  const storedSequence = typeof sequence === 'number' && Number.isInteger(sequence) && sequence > 0 && sequence < 2 ** 31 ? sequence : null;
  const [issue] = (await tx.query<{ id: string }>(`INSERT INTO sync_issue (device_id, operation_id, sequence, kind, cause, detail, payload, created_at) VALUES ($1, $2, $3, 'integrity', $4, $5, $6, $7) RETURNING id`,
    [deviceId, operation.operationId, storedSequence, error.reason, error.message, retained(operation), now])).rows;
  await tx.query('UPDATE device SET paused_at = $2 WHERE id = $1', [deviceId, now]);
  return { issueId: issue!.id, branchId: device.branch_id, sequence: storedSequence };
}

export interface IssueView {
  id: string;
  deviceId: string;
  operationId: string;
  sequence: number | null;
  kind: 'integrity' | 'anomaly';
  cause: string;
  detail: string;
  createdAt: Date;
}

/** Open reconciliation issues, oldest first. Integrity issues are the ones holding a counter's queue. */
export async function listOpenIssues(db: SqlRunner): Promise<IssueView[]> {
  const { rows } = await db.query<{ id: string; device_id: string; operation_id: string; sequence: number | null; kind: 'integrity' | 'anomaly'; cause: string; detail: string; created_at: Date }>(
    "SELECT id, device_id, operation_id, sequence, kind, cause, detail, created_at FROM sync_issue WHERE status = 'open' ORDER BY created_at, device_id, sequence, cause");
  return rows.map(row => ({ id: row.id, deviceId: row.device_id, operationId: row.operation_id, sequence: row.sequence, kind: row.kind, cause: row.cause, detail: row.detail, createdAt: row.created_at }));
}

/**
 * Closes an issue with who resolved it and why. Resolving an integrity issue resumes that counter's queue: the counter
 * resends the held operation, which applies if the cause is gone (e.g. a type this server now accepts) or pauses again.
 * shortcut: there is no "skip this counter operation" yet; the counter only acknowledges applied or flagged, so a skipped
 * operation would be resent forever. Needs a new outcome and a counter change.
 */
export async function resolveIssue(db: SyncDatabase, issueId: string, resolution: { by: string; reason: string; now: Date; ownerId?: string }): Promise<{ deviceId: string; resumed: boolean }> {
  if (!resolution.by.trim() || !resolution.reason.trim()) throw new Error('Say who is resolving the issue and why');
  return db.transaction(async tx => {
    const [issue] = (await tx.query<{ device_id: string; kind: string; status: string }>('SELECT device_id, kind, status FROM sync_issue WHERE id = $1 FOR UPDATE', [issueId])).rows;
    if (!issue) throw new Error(`No issue ${issueId}`);
    if (issue.status !== 'open') throw new Error(`Issue ${issueId} is already ${issue.status}`);
    await tx.query("UPDATE sync_issue SET status = 'resolved', resolved_at = $2, resolved_by = $3, resolution = $4, resolved_by_owner_id = $5 WHERE id = $1",
      [issueId, resolution.now, resolution.by.trim(), resolution.reason.trim(), resolution.ownerId ?? null]);
    const resumed = issue.kind === 'integrity'
      && (await tx.query('UPDATE device SET paused_at = NULL WHERE id = $1 AND paused_at IS NOT NULL RETURNING id', [issue.device_id])).rows.length > 0;
    return { deviceId: issue.device_id, resumed };
  });
}
