import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';

export interface SyncTarget {
  /** Base URL of the central service, e.g. http://127.0.0.1:3100 */
  url: string;
  deviceId: string;
  secret: string;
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
export async function pushOutbox(database: DatabaseSync, target: SyncTarget, options: { fetch?: typeof fetch; now?: () => number } = {}): Promise<PushSummary> {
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
