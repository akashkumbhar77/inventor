import { createHash, randomUUID } from 'node:crypto';
import type { LoggerService } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createEmailAlerts, msUntilNextSummary, type Alerts } from './alerts.js';
import { pushOperations, type SyncDatabase } from './sync.js';
import { openTestDatabase } from './test-database.js';

const NOW = new Date('2026-11-28T10:00:00Z');
const OWNER = 'owner@example.com';
let db: SyncDatabase;
let closeDb: () => Promise<void>;
let sent: { to: string; subject: string; text: string }[];
let brevoStatus: number;
let logs: { level: string; message: string; fields: Record<string, unknown> }[];
let alerts: Alerts;

const record = (level: string) => (message: unknown, ...params: unknown[]) => {
  logs.push({ level, message: String(message), fields: (params.find(param => param !== null && typeof param === 'object' && !(param instanceof Error)) ?? {}) as Record<string, unknown> });
};
const logger: LoggerService = { log: record('log'), warn: record('warn'), error: record('error') };
const brevo: typeof fetch = async (_url, init) => {
  const body = JSON.parse(String(init?.body)) as { to: { email: string }[]; subject: string; textContent: string };
  if (brevoStatus !== 201) return new Response('{"message":"quota exceeded"}', { status: brevoStatus });
  sent.push({ to: body.to[0]!.email, subject: body.subject, text: body.textContent });
  return new Response('{"messageId":"m-1"}', { status: 201 });
};
const gap = (sequence: number) => ({ operationId: randomUUID(), type: 'sale.completed', schemaVersion: 1, deviceId: 'device-a', branchId: 'branch-a', sequence, customer: { name: 'Test Customer', mobile: '9000000001' } });
const push = (operation: ReturnType<typeof gap>) => pushOperations(db, { deviceId: 'device-a', secret: 'secret-a', operations: [operation], now: NOW, logger, requestId: 'request-1', alerts });

beforeEach(async () => {
  sent = [];
  logs = [];
  brevoStatus = 201;
  ({ db, close: closeDb } = await openTestDatabase(logger));
  await db.query("INSERT INTO device (id, branch_id, secret_hash) VALUES ('device-a', 'branch-a', $1)", [createHash('sha256').update('secret-a').digest()]);
  alerts = createEmailAlerts({ email: { apiKey: 'test-key', senderEmail: 'sync@example.com', senderName: 'Stockroom sync' }, ownerEmail: OWNER, db, logger, fetch: brevo, ownerAppUrl: 'http://127.0.0.1:3100/owner/' });
});

afterEach(async () => {
  await alerts.settled();
  await closeDb();
});

describe('owner alerts (D2)', () => {
  it('emails the owner once when a counter pauses, not again on every retry', async () => {
    const operation = gap(5);
    await push(operation);
    await push(operation);
    await push(gap(6));
    await alerts.settled();

    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe(OWNER);
    expect(sent[0]!.subject).toBe('Sync paused: counter device-a (branch-a)');
    const [issue] = (await db.query<{ id: string }>('SELECT id FROM sync_issue')).rows;
    expect(sent[0]!.text).toContain('Reason: sequence_gap – Expected sequence 1, received 5');
    expect(sent[0]!.text).toContain(`Issue: ${issue!.id}`);
    expect(sent[0]!.text).toContain('http://127.0.0.1:3100/owner/');
    expect(sent[0]!.text).not.toContain('npm run');
    expect(sent[0]!.text).toContain('Server log reference: request-1');
    expect(logs.find(entry => entry.message === 'alert.sent')?.fields).toMatchObject({ kind: 'paused', issueId: issue!.id, deviceId: 'device-a' });
  });

  it('never puts customer details in the email or the owner address in the log', async () => {
    await push(gap(5));
    await alerts.dailySummary();

    expect(JSON.stringify(sent)).not.toMatch(/9000000001|Test Customer/);
    expect(JSON.stringify(logs)).not.toContain(OWNER);
  });

  it('logs a failed email and still pauses the counter normally', async () => {
    brevoStatus = 400;

    const result = await push(gap(5));
    await alerts.settled();

    expect(result.paused).toBe(true);
    expect(sent).toEqual([]);
    expect(logs.find(entry => entry.message === 'alert.failed')).toMatchObject({ level: 'error', fields: { kind: 'paused' } });
  });

  it('sends a daily summary only while issues are open', async () => {
    await alerts.dailySummary();
    expect(sent).toEqual([]);
    expect(logs.at(-1)?.message).toBe('alert.summary_skipped');

    await push(gap(5));
    await alerts.settled();
    sent = [];
    await alerts.dailySummary();

    expect(sent).toHaveLength(1);
    expect(sent[0]!.subject).toBe('Sync: 1 open issue, 1 counter paused');
    expect(sent[0]!.text).toContain('PAUSED  device-a change 5: sequence_gap');
  });

  it('schedules the summary for the next 09:00 India time', () => {
    expect(msUntilNextSummary(new Date('2026-11-28T03:00:00Z'))).toBe(30 * 60_000); // 08:30 IST
    expect(msUntilNextSummary(new Date('2026-11-28T03:30:00Z'))).toBe(24 * 3_600_000); // exactly 09:00 IST: next day
    expect(msUntilNextSummary(new Date('2026-11-28T20:00:00Z'))).toBe(7.5 * 3_600_000); // 01:30 IST
  });
});
