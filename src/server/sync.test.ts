import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import type { INestApplication, LoggerService } from '@nestjs/common';
import pg from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Actor } from '../domain/permissions.js';
import { openCounterDatabase } from '../counter/database.js';
import { completeSale, type SaleLineRequest } from '../counter/sale.js';
import { createPostgresDatabase } from './postgres.js';
import { createSyncServer } from './server.js';
import type { SyncDatabase } from './sync.js';

const NOW = Date.parse('2026-11-28T10:00:00Z');
const cashier: Actor = { userId: 'user-cashier-a', grants: [{ branchId: 'branch-a', role: 'cashier' }], authenticatedAt: NOW - 60_000 };
const migration = readFileSync(new URL('../../prisma/migrations/20261129000000_sync_slice_1/migration.sql', import.meta.url), 'utf8');
type Operation = Record<string, unknown> & { operationId: string; sequence: number };

/** Set to run against a real server, e.g. postgresql:///stockroom_test. Each test gets its own schema, dropped afterwards. */
const realDatabaseUrl = process.env.SYNC_TEST_DATABASE_URL;
let db: SyncDatabase;
let closeDb: () => Promise<void>;
let logs: { level: string; message: string; fields: Record<string, unknown>; error?: Error }[];
let application: INestApplication | undefined;
let baseUrl: string;

/** Outbox entries exactly as a fictional counter writes them (never a copy from a branch laptop: D6). */
function counterOutbox(sales = 2, lines: (index: number) => SaleLineRequest[] = () => [{ sku: 'DEMO-CABLE-01', quantity: 1 }]): Operation[] {
  const counter = openCounterDatabase(':memory:');
  counter.exec(`
    INSERT INTO devices (id, branch_id, branch_code) VALUES ('device-a', 'branch-a', 'A');
    INSERT INTO products (sku, name, price_paise, price_version, active, hsn_code, gst_rate_bp, serial_tracked, imeis_per_unit) VALUES
      ('DEMO-CABLE-01', 'Demo USB-C cable', 29900, 1, 1, '8544', 1800, 0, NULL),
      ('DEMO-PHONE-1', 'Demo single-SIM phone', 900000, 1, 1, '8517', 1800, 1, 1),
      ('DEMO-PHONE-2', 'Demo dual-SIM phone', 1500000, 1, 1, '8517', 1800, 1, 2);
    INSERT INTO inventory (branch_id, sku, quantity, stock_value_paise) VALUES
      ('branch-a', 'DEMO-CABLE-01', 10, 200000), ('branch-a', 'DEMO-PHONE-1', 1, 800000), ('branch-a', 'DEMO-PHONE-2', 1, 1300000);
    INSERT INTO serial_units (id, sku, branch_id, imei, imei2, status, created_at, updated_at, cost_paise) VALUES
      ('unit-1', 'DEMO-PHONE-1', 'branch-a', '100000000000017', NULL, 'in_stock', '2026-11-28T09:00:00Z', '2026-11-28T09:00:00Z', 800000),
      ('unit-2', 'DEMO-PHONE-2', 'branch-a', '100000000000025', '100000000000033', 'in_stock', '2026-11-28T09:00:00Z', '2026-11-28T09:00:00Z', 1300000);
    INSERT INTO serial_codes (code, unit_id) VALUES ('100000000000017', 'unit-1'), ('100000000000025', 'unit-2'), ('100000000000033', 'unit-2');
  `);
  for (let index = 0; index < sales; index++) {
    completeSale(counter, cashier, { checkoutId: `c-${index}`, branchId: 'branch-a', lines: lines(index), payment: { method: 'upi' } }, NOW + index);
  }
  const rows = counter.prepare('SELECT payload FROM outbox ORDER BY sequence').all();
  counter.close();
  return rows.map(row => JSON.parse(String(row.payload)) as Operation);
}

async function start() {
  await application?.close();
  application = await createSyncServer({ db, logger: capture, now: () => new Date(NOW + 60_000) });
  await application.listen(0, '127.0.0.1');
  baseUrl = await application.getUrl();
}

async function push(operations: unknown[], secret = 'secret-a', deviceId = 'device-a', headers: Record<string, string> = {}) {
  const response = await fetch(`${baseUrl}/sync/v1/operations`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-device-id': deviceId, authorization: `Bearer ${secret}`, ...headers }, body: JSON.stringify({ operations }),
  });
  const body = await response.json() as { results: { operationId: string; outcome: string }[]; paused: boolean; requestId?: string };
  return { status: response.status, body, requestId: response.headers.get('x-request-id') };
}

const record = (level: string) => (message: unknown, ...params: unknown[]) => {
  const error = params.find((param): param is Error => param instanceof Error);
  const fields = (params.find(param => param !== null && typeof param === 'object' && !(param instanceof Error)) ?? {}) as Record<string, unknown>;
  logs.push({ level, message: String(message), fields, error });
};
const capture: LoggerService = { log: record('log'), warn: record('warn'), error: record('error'), debug: record('debug'), verbose: record('verbose'), fatal: record('fatal') };
const logged = (message: string) => logs.filter(entry => entry.message === message);

async function openDatabase(): Promise<{ db: SyncDatabase; close: () => Promise<void> }> {
  if (!realDatabaseUrl) {
    const lite = new PGlite();
    await lite.exec(migration);
    return { db: lite, close: () => lite.close() };
  }
  const schema = `sync_test_${randomUUID().replaceAll('-', '')}`;
  const admin = new pg.Client({ connectionString: realDatabaseUrl });
  await admin.connect();
  await admin.query(`CREATE SCHEMA ${schema}`);
  const pool = new pg.Pool({ connectionString: realDatabaseUrl, options: `-c search_path=${schema}` });
  await pool.query(migration);
  return {
    db: createPostgresDatabase(pool, capture),
    close: async () => {
      await pool.end();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    },
  };
}

const count = async (table: string) => Number((await db.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM ${table}`)).rows[0]!.n);
const device = async () => (await db.query<{ last_sequence: number; paused_at: Date | null }>("SELECT last_sequence, paused_at FROM device WHERE id = 'device-a'")).rows[0]!;
const withoutCustomer = ({ customer: _customer, ...operation }: Operation) => operation;
const issues = async () => (await db.query<{ kind: string; cause: string; operation_id: string; payload: unknown }>('SELECT kind, cause, operation_id, payload FROM sync_issue ORDER BY created_at')).rows;

beforeEach(async () => {
  logs = [];
  ({ db, close: closeDb } = await openDatabase());
  await db.query("INSERT INTO device (id, branch_id, secret_hash) VALUES ('device-a', 'branch-a', $1), ('device-b', 'branch-b', $2)",
    [createHash('sha256').update('secret-a').digest(), createHash('sha256').update('secret-b').digest()]);
  await start();
});

afterEach(async () => {
  await application?.close();
  application = undefined;
  await closeDb();
});

describe('scenario A and T-14: an offline sale lands once', () => {
  it('applies real counter sales once across a lost acknowledgement and a server restart', async () => {
    const outbox = counterOutbox(2);

    const first = await push(outbox);
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ paused: false, results: outbox.map(op => ({ operationId: op.operationId, outcome: 'applied' })) });

    // The counter never saw the acknowledgement, so it resends everything; then the server restarts and it resends again.
    expect((await push(outbox)).body).toEqual(first.body);
    await start();
    expect((await push(outbox)).body).toEqual(first.body);

    expect(await count('sale')).toBe(2);
    expect(await count('sale_line')).toBe(2);
    expect(await count('sync_operation')).toBe(2);
    expect(await device()).toEqual({ last_sequence: 2, paused_at: null });
    const sale = (await db.query<{ invoice_number: string; total_paise: number; test_bill: boolean }>('SELECT invoice_number, total_paise::int AS total_paise, test_bill FROM sale ORDER BY invoice_number')).rows[0]!;
    expect(sale).toEqual({ invoice_number: outbox[0]!.invoiceNumber, total_paise: outbox[0]!.totalPaise, test_bill: true });
  });

  it('replays single-SIM and dual-SIM phone sales with their IMEIs', async () => {
    const outbox = counterOutbox(2, index => index === 0
      ? [{ sku: 'DEMO-PHONE-1', quantity: 1, imeis: ['100000000000017'] }]
      : [{ sku: 'DEMO-PHONE-2', quantity: 1, imeis: ['100000000000033'] }, { sku: 'DEMO-CABLE-01', quantity: 1 }]);

    expect((await push(outbox)).body.results.map(result => result.outcome)).toEqual(['applied', 'applied']);
    const phones = (await db.query<{ phones: unknown; cost_paise: number }>('SELECT phones, cost_paise::int AS cost_paise FROM sale_line WHERE phones IS NOT NULL ORDER BY sku')).rows;
    expect(phones).toEqual([
      { phones: [{ imei: '100000000000017' }], cost_paise: 800000 },
      { phones: [{ imei: '100000000000025', imei2: '100000000000033' }], cost_paise: 1300000 },
    ]);
  });

  it('treats a resent operation with reordered keys as the same operation', async () => {
    const [sale] = counterOutbox(1);
    await push([sale!]);
    const reordered = Object.fromEntries(Object.entries(sale!).reverse());

    expect((await push([reordered])).body).toEqual({ paused: false, results: [{ operationId: sale!.operationId, outcome: 'applied' }] });
  });

  it('keeps test bills as applied, not flagged, and stores no customer details (D4, D6)', async () => {
    const [sale] = counterOutbox(1);
    const withCustomer = { ...sale!, customer: { id: 'customer-1', name: 'Test Customer', mobile: '9000000001' } };

    expect((await push([withCustomer])).body.results[0]!.outcome).toBe('applied');
    expect(await issues()).toEqual([]);
    const columns = (await db.query<{ column_name: string }>("SELECT column_name FROM information_schema.columns WHERE table_name = 'sale'")).rows.map(row => row.column_name);
    expect(columns.some(column => column.includes('customer') || column.includes('mobile'))).toBe(false);

    // A paused operation's retained copy drops the customer too.
    await push([{ ...withCustomer, operationId: 'op-gap', sequence: 5 }]);
    expect(JSON.stringify(await issues())).not.toContain('9000000001');
  });
});

describe('T-15: integrity failures pause the queue and are retained (D1)', () => {
  it('pauses on a sequence gap, keeps one issue across retries and applies nothing after it', async () => {
    const [first, second] = counterOutbox(2);

    expect((await push([second!])).body).toEqual({ paused: true, results: [{ operationId: second!.operationId, outcome: 'paused' }] });
    expect((await push([second!])).body.results[0]!.outcome).toBe('paused');
    expect((await push([first!, second!])).body).toEqual({ paused: true, results: [{ operationId: first!.operationId, outcome: 'paused' }] });

    expect(await count('sale')).toBe(0);
    expect((await device()).last_sequence).toBe(0);
    expect((await device()).paused_at).not.toBeNull();
    const [issue, ...others] = await issues();
    expect(others).toEqual([]);
    expect(issue).toMatchObject({ kind: 'integrity', cause: 'sequence_gap', operation_id: second!.operationId, payload: withoutCustomer(second!) });
  });

  it('stops the batch at the first bad operation and still returns stored outcomes for applied ones', async () => {
    const [first, second] = counterOutbox(2);
    const reused = { ...second!, sequence: 1 };

    expect((await push([first!, reused, second!])).body).toEqual({
      paused: true, results: [{ operationId: first!.operationId, outcome: 'applied' }, { operationId: second!.operationId, outcome: 'paused' }],
    });
    expect((await issues())[0]!.cause).toBe('sequence_reused');
    // A lost acknowledgement for the applied sale is still answered after the pause.
    expect((await push([first!])).body.results[0]!.outcome).toBe('applied');
    expect(await count('sale')).toBe(1);
  });

  it.each([
    ['wrong_device_or_branch', (op: Operation) => ({ ...op, branchId: 'branch-b' })],
    ['wrong_device_or_branch', (op: Operation) => ({ ...op, deviceId: 'device-b' })],
    ['malformed_operation', (op: Operation) => ({ ...op, lines: [] })],
    ['malformed_operation', (op: Operation) => ({ ...op, totalPaise: (op.totalPaise as number) + 1 })],
    ['malformed_operation', (op: Operation) => ({ ...op, sequence: 'one' })],
    ['unsupported_operation', (op: Operation) => ({ ...op, type: 'product.created' })],
    ['unsupported_operation', (op: Operation) => ({ ...op, schemaVersion: 2 })],
  ])('pauses with %s and changes nothing', async (cause, corrupt) => {
    const [sale] = counterOutbox(1);

    expect((await push([corrupt(sale!)])).body.paused).toBe(true);

    expect((await issues()).map(issue => issue.cause)).toEqual([cause]);
    expect(await count('sale')).toBe(0);
    expect(await count('sync_operation')).toBe(0);
  });

  it('pauses when an operation ID comes back with different contents', async () => {
    const [sale] = counterOutbox(1);
    await push([sale!]);

    expect((await push([{ ...sale!, totalPaise: 1 }])).body.paused).toBe(true);
    expect((await issues())[0]!.cause).toBe('conflicting_operation_id');
    expect(await count('sale')).toBe(1);
  });
});

describe('business anomalies are accepted and flagged (D1)', () => {
  it('records a sale that reuses an invoice number, flags it and keeps the queue moving', async () => {
    const [first, second] = counterOutbox(2);
    const sameInvoice = { ...second!, invoiceNumber: first!.invoiceNumber };

    expect((await push([first!, sameInvoice])).body).toEqual({
      paused: false, results: [{ operationId: first!.operationId, outcome: 'applied' }, { operationId: second!.operationId, outcome: 'flagged' }],
    });
    expect((await push([sameInvoice])).body.results[0]!.outcome).toBe('flagged');
    expect(await count('sale')).toBe(2);
    expect((await issues()).map(issue => [issue.kind, issue.cause])).toEqual([['anomaly', 'invoice_number_reused']]);
    expect(await device()).toEqual({ last_sequence: 2, paused_at: null });
  });
});

describe('device authentication and atomicity', () => {
  it('refuses a wrong secret, a missing header, another device and a revoked device without effects', async () => {
    const [sale] = counterOutbox(1);

    expect((await push([sale!], 'wrong')).status).toBe(401);
    expect((await push([sale!], 'secret-a', 'device-unknown')).status).toBe(401);
    const noAuth = await fetch(`${baseUrl}/sync/v1/operations`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-device-id': 'device-a' }, body: JSON.stringify({ operations: [sale] }) });
    expect(noAuth.status).toBe(401);
    // device-b authenticates, but the operations belong to device-a.
    expect((await push([sale!], 'secret-b', 'device-b')).body.paused).toBe(true);
    await db.query("UPDATE device SET revoked_at = now() WHERE id = 'device-a'");
    expect((await push([sale!])).status).toBe(401);

    expect(await count('sale')).toBe(0);
  });

  it('rejects a batch without operation IDs or over 50 operations, and accepts a full 1 MB-limit batch', async () => {
    const [sale] = counterOutbox(1);

    expect((await push([{ ...sale!, operationId: undefined }])).status).toBe(400);
    expect((await push(Array.from({ length: 51 }, () => sale))).status).toBe(400);
    // A full batch larger than Express's 100 KB default is accepted.
    const padded = { ...sale!, note: 'x'.repeat(4000) };
    expect((await push(Array.from({ length: 50 }, () => padded))).status).toBe(200);
    expect(await count('sync_issue')).toBe(0);
    expect(await count('sale')).toBe(1);
  });

  it('rolls back the sale, lines and cursor when the inbox write fails', async () => {
    const [sale] = counterOutbox(1);
    await db.query("CREATE FUNCTION fail() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'inbox unavailable'; END $$ LANGUAGE plpgsql");
    await db.query('CREATE TRIGGER fail_inbox BEFORE INSERT ON sync_operation FOR EACH ROW EXECUTE FUNCTION fail()');

    const failed = await push([sale!]);
    expect(failed.status).toBe(500);
    expect(failed.body.requestId).toBe(failed.requestId);
    const [failure] = logged('sync.push_failed');
    expect(failure).toMatchObject({ level: 'error', fields: { requestId: failed.requestId, deviceId: 'device-a', operationId: sale!.operationId, sequence: 1 } });
    expect(failure!.error?.message).toContain('inbox unavailable');
    expect(logged('http.request').at(-1)).toMatchObject({ level: 'error', fields: { requestId: failed.requestId, status: 500 } });

    expect(await count('sale')).toBe(0);
    expect(await count('sale_line')).toBe(0);
    expect(await device()).toEqual({ last_sequence: 0, paused_at: null });
    await db.query('DROP TRIGGER fail_inbox ON sync_operation');
    expect((await push([sale!])).body.results[0]!.outcome).toBe('applied');
  });
});

describe('logging for error resolution', () => {
  it('logs every request and operation under one request ID, echoing a supplied ID', async () => {
    const outbox = counterOutbox(2);

    const first = await push(outbox, 'secret-a', 'device-a', { 'x-request-id': 'counter-a-batch-1' });
    expect(first.requestId).toBe('counter-a-batch-1');
    const resent = await push(outbox);

    expect(resent.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(logged('sync.operation').map(entry => [entry.fields.requestId, entry.fields.sequence, entry.fields.outcome, entry.fields.duplicate])).toEqual([
      ['counter-a-batch-1', 1, 'applied', false], ['counter-a-batch-1', 2, 'applied', false],
      [resent.requestId, 1, 'applied', true], [resent.requestId, 2, 'applied', true],
    ]);
    expect(logged('http.request').map(entry => entry.fields)).toEqual([
      expect.objectContaining({ requestId: 'counter-a-batch-1', method: 'POST', path: '/sync/v1/operations', status: 200, deviceId: 'device-a', completed: true }),
      expect.objectContaining({ requestId: resent.requestId, status: 200 }),
    ]);
  });

  it('logs why the queue paused once, then each held operation', async () => {
    const [, second] = counterOutbox(2);

    await push([second!]);
    await push([second!]);

    expect(logged('sync.queue_paused')).toEqual([expect.objectContaining({
      level: 'warn', fields: expect.objectContaining({ cause: 'sequence_gap', detail: 'Expected sequence 1, received 2', issueOpened: true, operationId: second!.operationId }),
    })]);
    expect(logged('sync.operation_held')).toEqual([expect.objectContaining({ level: 'warn', fields: expect.objectContaining({ reason: 'queue_already_paused' }) })]);
  });

  it('logs the reason for each refused device, and returns the request ID to quote', async () => {
    const [sale] = counterOutbox(1);

    const refused = await push([sale!], 'wrong');
    expect(refused.body.requestId).toBe(refused.requestId);
    await push([sale!], 'secret-a', 'device-unknown');
    await db.query("UPDATE device SET revoked_at = now() WHERE id = 'device-b'");
    await push([sale!], 'secret-b', 'device-b');
    await fetch(`${baseUrl}/sync/v1/operations`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });

    expect(logged('sync.auth_refused').map(entry => entry.fields.reason)).toEqual(['wrong_secret', 'unknown_device', 'device_revoked', 'missing_credentials']);
  });

  it('logs invalid requests, including bodies that are not JSON', async () => {
    const broken = await fetch(`${baseUrl}/sync/v1/operations`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-device-id': 'device-a', authorization: 'Bearer secret-a' }, body: '{"operations": [' });
    await push([{ sequence: 1 }]);

    expect(broken.status).toBe(400);
    expect(logged('http.request')[0]).toMatchObject({ level: 'warn', fields: { status: 400, requestId: broken.headers.get('x-request-id') } });
    expect(logged('sync.request_invalid')[0]!.fields.issues).toEqual(['operations.0.operationId: Invalid input: expected string, received undefined']);
  });

  it('never logs device secrets, payloads or customer details', async () => {
    const [sale] = counterOutbox(1);
    const withCustomer = { ...sale!, customer: { id: 'customer-1', name: 'Test Customer', mobile: '9000000001' } };

    await push([withCustomer]);
    await push([{ ...withCustomer, operationId: 'op-gap', sequence: 9 }]);
    await push([withCustomer], 'guessed-secret-123');

    const text = JSON.stringify(logs);
    for (const sensitive of ['secret-a', 'guessed-secret-123', '9000000001', 'Test Customer', 'Demo USB-C cable']) expect(text).not.toContain(sensitive);
  });
});

describe('concurrency', () => {
  it('applies each operation once when the same batch arrives several times at once', async () => {
    const outbox = counterOutbox(3);

    const responses = await Promise.all(Array.from({ length: 5 }, () => push(outbox)));

    expect(responses.map(response => response.status)).toEqual([200, 200, 200, 200, 200]);
    for (const response of responses) expect(response.body.results.map(result => result.outcome)).toEqual(['applied', 'applied', 'applied']);
    expect(await count('sale')).toBe(3);
    expect(await device()).toEqual({ last_sequence: 3, paused_at: null });
  });
});
