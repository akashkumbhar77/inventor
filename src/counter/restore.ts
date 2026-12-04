import { randomUUID } from 'node:crypto';
import type { CounterDatabase } from './sqlite.js';
import { z } from 'zod';
import { syncDeviceId } from './provision.js';
import { ConnectionCheckError, enrolCounter } from './sync-connect.js';

/** Set when the server holds more of this counter's changes than it does: it was restored from a backup (D3). */
export const RESTORE_FLAG = 'restore_detected';
export const isRestoreBlocked = (database: CounterDatabase) => database.prepare('SELECT 1 FROM sync_state WHERE key = ?').get(RESTORE_FLAG) !== undefined;
export const markRestoreDetected = (database: CounterDatabase) =>
  database.prepare("INSERT INTO sync_state (key, value) VALUES (?, '1') ON CONFLICT (key) DO NOTHING").run(RESTORE_FLAG);
export const RESTORE_BLOCK_MESSAGE = 'This counter was restored from a backup. Ask the owner for a connection code and reconnect it (Connect to server) before billing or changing stock.';

const reconcileSchema = z.object({
  known: z.array(z.string()), startAfter: z.number().int().min(0),
  invoiceFloors: z.record(z.string(), z.number().int()), skuFloors: z.record(z.string(), z.number().int()), lost: z.record(z.string(), z.number().int()),
});

export interface Reregistration {
  secret: string;
  deviceId: string;
  previousDeviceId: string;
  known: number;
  remaining: number;
  lost: Record<string, number>;
}

/**
 * Re-registers a restored (or revoked) counter as a replacement on the same branch, then lines it up with the server:
 * changes the server already has are marked sent; the rest keep their numbers and are sent under the new identity;
 * invoice and product numbering jump past anything the server has seen. Every step can be retried after a crash:
 * the replacement ID is kept before the server sees it, the server side is repeatable, and the local changes are one
 * transaction. The caller saves the returned secret only after this returns.
 */
export async function reregisterAsReplacement(database: CounterDatabase, input: { url: string; code: string; appVersion: string; fetch?: typeof fetch; now?: () => number }): Promise<Reregistration> {
  const send = input.fetch ?? fetch;
  const now = input.now ?? Date.now;
  const device = database.prepare('SELECT id, branch_id, branch_code, last_sequence FROM devices').get()!;
  const previousDeviceId = syncDeviceId(database);
  database.prepare("INSERT INTO sync_state (key, value) VALUES ('replacement_device_id', ?) ON CONFLICT (key) DO NOTHING").run(randomUUID());
  const deviceId = String(database.prepare("SELECT value FROM sync_state WHERE key = 'replacement_device_id'").get()!.value);
  const lastSequence = Number(device.last_sequence);

  const { secret } = await enrolCounter({ url: input.url, deviceId, branchId: String(device.branch_id), code: input.code, appVersion: input.appVersion, localLastSequence: lastSequence, replaces: previousDeviceId }, send);

  const pending = database.prepare('SELECT id, sequence FROM outbox WHERE acknowledged_at IS NULL ORDER BY sequence').all().map(row => ({ operationId: String(row.id), sequence: Number(row.sequence) }));
  const lastAcknowledged = Number(database.prepare('SELECT coalesce(max(sequence), 0) AS n FROM outbox WHERE acknowledged_at IS NOT NULL').get()!.n);
  const requestId = randomUUID();
  let response: Response;
  try {
    response = await send(new URL('/sync/v1/reconcile', input.url), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-device-id': deviceId, authorization: `Bearer ${secret}`, 'x-request-id': requestId },
      body: JSON.stringify({ replaces: previousDeviceId, lastSequence, lastAcknowledged, pending }),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    throw new ConnectionCheckError(`Could not reach the server at ${input.url}. Try again.`, requestId, { cause: error });
  }
  const body: unknown = await response.json().catch(() => undefined);
  const parsed = reconcileSchema.safeParse(body);
  if (!response.ok || !parsed.success) {
    const message = (body as { message?: unknown } | undefined)?.message;
    throw new ConnectionCheckError(`${typeof message === 'string' ? message : `The server could not line this counter up (HTTP ${response.status}).`} (ref ${requestId.slice(0, 8)})`, requestId);
  }
  const result = parsed.data;
  const known = new Set(result.known);

  database.exec('BEGIN IMMEDIATE');
  try {
    const acknowledgedAt = new Date(now()).toISOString();
    const acknowledge = database.prepare('UPDATE outbox SET acknowledged_at = ? WHERE id = ?');
    const rewrite = database.prepare('UPDATE outbox SET payload = ? WHERE id = ?');
    let remaining = 0;
    for (const item of pending) {
      if (known.has(item.operationId)) {
        acknowledge.run(acknowledgedAt, item.operationId);
        continue;
      }
      remaining += 1;
      const payload = JSON.parse(String(database.prepare('SELECT payload FROM outbox WHERE id = ?').get(item.operationId)!.payload)) as Record<string, unknown>;
      rewrite.run(JSON.stringify({ ...payload, deviceId }), item.operationId);
    }
    database.prepare("INSERT INTO sync_state (key, value) VALUES ('sync_device_id', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(deviceId);
    // Invoice series keys look like "A/2026-27"; raise each local series to at least the server's highest number.
    const raiseSeries = database.prepare(`INSERT INTO invoice_series (branch_code, financial_year, last_number) VALUES (?, ?, ?)
      ON CONFLICT (branch_code, financial_year) DO UPDATE SET last_number = MAX(last_number, excluded.last_number)`);
    for (const [series, highest] of Object.entries(result.invoiceFloors)) {
      const [code, year] = series.split('/');
      if (code && year && highest > 0) raiseSeries.run(code, year, highest);
    }
    const raiseSku = database.prepare(`INSERT INTO sync_state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = CAST(MAX(CAST(value AS INTEGER), CAST(excluded.value AS INTEGER)) AS TEXT)`);
    for (const [prefix, highest] of Object.entries(result.skuFloors)) raiseSku.run(`sku_floor:${prefix}`, String(highest));
    database.prepare("DELETE FROM sync_state WHERE key IN ('replacement_device_id', ?)").run(RESTORE_FLAG);
    database.exec('COMMIT');
    return { secret, deviceId, previousDeviceId, known: known.size, remaining, lost: result.lost };
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}
