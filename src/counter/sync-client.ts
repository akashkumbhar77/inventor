import { randomUUID } from 'node:crypto';
import { billingModeSchema, type BillingMode } from './billing-mode.js';
import type { CounterDatabase } from './sqlite.js';
import { ASSIGNABLE_ROLES } from '../domain/permissions.js';
import { z } from 'zod';
import { syncDeviceId } from './provision.js';
import { editProduct } from './stock.js';

export interface SyncTarget {
  /** Base URL of the central service, e.g. http://127.0.0.1:3100 */
  url: string;
  deviceId: string;
  secret: string;
  /** This counter's app version, sent so the owner sees what each counter runs. */
  appVersion?: string;
}

export interface PushSummary {
  sent: number;
  acknowledged: number;
  paused: boolean;
  /** One per HTTP request, matching the server log. */
  requestIds: string[];
}

/** A refused or failed request. `requestId` is what to quote when looking in the server log. */
export class SyncHttpError extends Error {
  constructor(readonly status: number, readonly code: string | undefined, readonly requestId: string) {
    super(`Sync request ${requestId} failed with HTTP ${status}${code ? ` (${code})` : ''}`);
  }
}

/** The request never got an answer (server down, wrong address, timeout). The server may still have received it under `requestId`. */
export class SyncNetworkError extends Error {
  constructor(readonly requestId: string, cause: unknown) {
    super(`Sync request ${requestId} got no answer`, { cause });
  }
}

const responseSchema = z.object({
  paused: z.boolean(),
  results: z.array(z.object({ operationId: z.string(), outcome: z.enum(['applied', 'flagged', 'paused']) })),
});

/**
 * Sends unacknowledged outbox entries in sequence order, 50 at a time, and records each acknowledgement locally.
 * Safe to call again at any point: the server deduplicates by operation ID. Network errors propagate and leave the queue as it was.
 */
const versionHeader = (target: SyncTarget): Record<string, string> => (target.appVersion ? { 'x-counter-version': target.appVersion } : {});

export async function pushOutbox(database: CounterDatabase, target: SyncTarget, options: { fetch?: typeof fetch; now?: () => number } = {}): Promise<PushSummary> {
  const send = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const summary: PushSummary = { sent: 0, acknowledged: 0, paused: false, requestIds: [] };
  const acknowledge = database.prepare('UPDATE outbox SET acknowledged_at = ? WHERE id = ? AND acknowledged_at IS NULL');
  for (;;) {
    const rows = database.prepare('SELECT id, payload FROM outbox WHERE acknowledged_at IS NULL ORDER BY sequence LIMIT 50').all();
    if (rows.length === 0) return summary;
    // D6: customer details stay on the counter until the privacy review allows them to leave.
    const operations = rows.map(row => {
      const { customer: _customer, ...operation } = JSON.parse(String(row.payload)) as Record<string, unknown>;
      return operation;
    });
    const requestId = randomUUID();
    summary.requestIds.push(requestId);
    let response: Response;
    try {
      response = await send(new URL('/sync/v1/operations', target.url), {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-device-id': target.deviceId, authorization: `Bearer ${target.secret}`, 'x-request-id': requestId },
        body: JSON.stringify({ operations }),
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      throw new SyncNetworkError(requestId, error);
    }
    const body: unknown = await response.json().catch(() => undefined);
    if (!response.ok) throw new SyncHttpError(response.status, (body as { code?: string } | undefined)?.code, requestId);
    const parsed = responseSchema.safeParse(body);
    if (!parsed.success) throw new SyncHttpError(response.status, 'UNEXPECTED_RESPONSE', requestId);

    summary.sent += rows.length;
    const sentIds = new Set(rows.map(row => String(row.id)));
    const acknowledgedAt = new Date(now()).toISOString();
    database.exec('BEGIN IMMEDIATE');
    try {
      for (const result of parsed.data.results) {
        if (result.outcome !== 'paused' && sentIds.has(result.operationId)) summary.acknowledged += Number(acknowledge.run(acknowledgedAt, result.operationId).changes);
      }
      database.exec('COMMIT');
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    }
    if (parsed.data.paused) return { ...summary, paused: true };
    // shortcut: an incomplete answer without a pause stops this round; the next call resends the rest.
    if (parsed.data.results.length < rows.length) return summary;
  }
}

const staffChangeSchema = z.strictObject({
  staffId: z.string().min(1).max(100),
  name: z.string().min(1).max(60),
  pinHash: z.string().startsWith('pin-scrypt-v1$').max(300),
  grants: z.array(z.strictObject({ branchId: z.string().min(1).max(100), role: z.enum(ASSIGNABLE_ROLES) })).max(2),
  active: z.boolean(),
  pinChanged: z.boolean(),
});
const changesSchema = z.object({
  changes: z.array(z.object({ seq: z.number().int().positive(), kind: z.string(), payload: z.unknown() })),
  hasMore: z.boolean(),
});

export interface PullSummary {
  applied: number;
  /** Staff whose record changed: a signed-in one must sign in again so new grants (or deactivation) take effect. */
  staffIds: string[];
  requestIds: string[];
  /** A change this app version does not understand stops the pull until the app is updated. */
  unknownKind: string | null;
  /** Owner-app product changes applied (or reported back as rejected). */
  productCommands: number;
}

/**
 * Downloads changes for this counter's branch after its stored cursor and applies each in its own transaction with the
 * cursor, so a crash or retry never applies one twice. Staff records carry their full state.
 */
export async function pullChanges(database: CounterDatabase, target: SyncTarget, options: { fetch?: typeof fetch; now?: () => number } = {}): Promise<PullSummary> {
  const send = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const summary: PullSummary = { applied: 0, staffIds: [], requestIds: [], unknownKind: null, productCommands: 0 };
  const branchId = String(database.prepare('SELECT branch_id FROM devices').get()?.branch_id);
  for (;;) {
    const after = Number(database.prepare("SELECT value FROM sync_state WHERE key = 'downlink_cursor'").get()?.value ?? 0);
    const requestId = randomUUID();
    summary.requestIds.push(requestId);
    let response: Response;
    try {
      response = await send(new URL(`/sync/v1/changes?after=${after}&limit=200`, target.url), {
        headers: { 'x-device-id': target.deviceId, authorization: `Bearer ${target.secret}`, 'x-request-id': requestId, ...versionHeader(target) }, signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      throw new SyncNetworkError(requestId, error);
    }
    const body: unknown = await response.json().catch(() => undefined);
    if (!response.ok) throw new SyncHttpError(response.status, (body as { code?: string } | undefined)?.code, requestId);
    const parsed = changesSchema.safeParse(body);
    if (!parsed.success) throw new SyncHttpError(response.status, 'UNEXPECTED_RESPONSE', requestId);

    for (const change of parsed.data.changes) {
      if (change.kind === 'product.edit') {
        const command = productCommandSchema.safeParse(change.payload);
        if (!command.success) throw new SyncHttpError(response.status, 'UNEXPECTED_RESPONSE', requestId);
        applyProductCommand(database, command.data, change.seq, branchId, now());
        summary.applied += 1;
        summary.productCommands += 1;
        continue;
      }
      if (change.kind !== 'staff.upsert') {
        summary.unknownKind = change.kind;
        return summary;
      }
      const staff = staffChangeSchema.safeParse(change.payload);
      if (!staff.success) throw new SyncHttpError(response.status, 'UNEXPECTED_RESPONSE', requestId);
      const grants = staff.data.grants.filter(grant => grant.branchId === branchId);
      database.exec('BEGIN IMMEDIATE');
      try {
        // A record arriving from the server counts as an online verification (starts the 24-hour offline window).
        // A new PIN also clears that person's lockout; other changes keep it.
        database.prepare(`
          INSERT INTO users (id, name, pin_hash, grants, online_verified_at, active) VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT (id) DO UPDATE SET name = excluded.name, pin_hash = excluded.pin_hash, grants = excluded.grants,
            online_verified_at = excluded.online_verified_at, active = excluded.active,
            failed_attempts = CASE WHEN ? THEN 0 ELSE failed_attempts END, locked_until = CASE WHEN ? THEN 0 ELSE locked_until END
        `).run(staff.data.staffId, staff.data.name, staff.data.pinHash, JSON.stringify(grants), now(), staff.data.active && grants.length > 0 ? 1 : 0,
          staff.data.pinChanged ? 1 : 0, staff.data.pinChanged ? 1 : 0);
        database.prepare("INSERT INTO sync_state (key, value) VALUES ('downlink_cursor', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(String(change.seq));
        database.exec('COMMIT');
      } catch (error) {
        database.exec('ROLLBACK');
        throw error;
      }
      summary.applied += 1;
      if (!summary.staffIds.includes(staff.data.staffId)) summary.staffIds.push(staff.data.staffId);
    }
    if (!parsed.data.hasMore) return summary;
  }
}

const productCommandSchema = z.strictObject({
  commandId: z.guid(),
  sku: z.string().min(1).max(100),
  ownerId: z.guid(),
  changes: z.strictObject({
    name: z.string().min(1).max(80).optional(),
    pricePaise: z.number().int().positive().optional(),
    gstRateBp: z.number().int().min(0).max(10_000).optional(),
    hsnCode: z.string().regex(/^\d{4,8}$/).optional(),
  }),
});
const saveCursor = (database: CounterDatabase, seq: number) =>
  database.prepare("INSERT INTO sync_state (key, value) VALUES ('downlink_cursor', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(String(seq));

/**
 * Applies an owner-app change (D9) as this counter's own product edit, so the counter stays the single writer of its
 * products and the edit syncs back like any other. Merged onto the product as it is now, keeping its barcodes.
 * A command the counter cannot apply is reported back (command.rejected) rather than dropped.
 */
function applyProductCommand(database: CounterDatabase, command: z.infer<typeof productCommandSchema>, seq: number, branchId: string, now: number): void {
  // Already applied (e.g. the cursor update was lost after the edit committed): only move the cursor.
  if (database.prepare('SELECT 1 FROM product_edits WHERE id = ?').get(command.commandId)) {
    saveCursor(database, seq);
    return;
  }
  const product = database.prepare('SELECT name, price_paise, gst_rate_bp, hsn_code, serial_tracked, imeis_per_unit FROM products WHERE sku = ? AND active = 1').get(command.sku);
  let reason: string | null = product ? null : `Product ${command.sku} is not active on this counter`;
  if (product) {
    const device = database.prepare('SELECT test_mode FROM devices').get();
    try {
      editProduct(database, {
        // The owner, acting through the owner app: recorded as such in this counter's audit and outbox.
        userId: `owner-app:${command.ownerId}`, grants: [{ branchId, role: 'owner' }], authenticatedAt: now, testMode: Number(device?.test_mode) === 1,
      }, {
        requestId: command.commandId, commandId: command.commandId, sku: command.sku,
        name: command.changes.name ?? String(product.name),
        pricePaise: command.changes.pricePaise ?? Number(product.price_paise),
        gstRateBp: command.changes.gstRateBp ?? Number(product.gst_rate_bp),
        hsnCode: command.changes.hsnCode ?? String(product.hsn_code),
        serialTracked: Number(product.serial_tracked) === 1,
        ...(product.imeis_per_unit === null ? {} : { imeisPerUnit: Number(product.imeis_per_unit) as 1 | 2 }),
        barcodes: database.prepare('SELECT code FROM product_barcodes WHERE sku = ?').all(command.sku).map(row => String(row.code)),
      }, now);
      saveCursor(database, seq);
      return;
    } catch (error) {
      reason = error instanceof Error ? error.message.slice(0, 300) : 'Could not apply the change';
    }
  }
  // Report the rejection through the outbox, in the same transaction as the cursor, so it is never lost.
  database.exec('BEGIN IMMEDIATE');
  try {
    const device = database.prepare('SELECT id, branch_id, last_sequence FROM devices').get()!;
    const sequence = Number(device.last_sequence) + 1;
    const operationId = randomUUID();
    const createdAt = new Date(now).toISOString();
    database.prepare("INSERT INTO outbox (id, sequence, type, payload, created_at) VALUES (?, ?, 'command.rejected', ?, ?)").run(operationId, sequence, JSON.stringify({
      operationId, type: 'command.rejected', schemaVersion: 1, deviceId: syncDeviceId(database), branchId: String(device.branch_id), sequence,
      userId: `owner-app:${command.ownerId}`, createdAt, commandId: command.commandId, reason,
    }), createdAt);
    database.prepare('UPDATE devices SET last_sequence = ? WHERE id = ?').run(sequence, String(device.id));
    saveCursor(database, seq);
    database.exec('COMMIT');
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}

/** The server's view of this device (its last accepted change number), with the same error types as a push. */
export async function fetchDeviceState(target: SyncTarget, send: typeof fetch = fetch): Promise<{ lastSequence: number; paused: boolean; billing: BillingMode | null }> {
  const requestId = randomUUID();
  let response: Response;
  try {
    response = await send(new URL('/sync/v1/device', target.url), {
      headers: { 'x-device-id': target.deviceId, authorization: `Bearer ${target.secret}`, 'x-request-id': requestId, ...versionHeader(target) }, signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    throw new SyncNetworkError(requestId, error);
  }
  const body = await response.json().catch(() => undefined) as { lastSequence?: unknown; paused?: unknown; billing?: unknown; code?: string } | undefined;
  if (!response.ok) throw new SyncHttpError(response.status, body?.code, requestId);
  if (typeof body?.lastSequence !== 'number') throw new SyncHttpError(response.status, 'UNEXPECTED_RESPONSE', requestId);
  const billing = billingModeSchema.safeParse(body.billing);
  return { lastSequence: body.lastSequence, paused: body.paused === true, billing: billing.success ? billing.data : null };
}
