import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CounterDatabase } from './sqlite.js';
import type { INestApplication, LoggerService } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hashPin } from '../auth/pin.js';
import type { Actor } from '../domain/permissions.js';
import { createEnrolmentCode } from '../server/owner.js';
import { createSyncServer } from '../server/server.js';
import type { SyncDatabase } from '../server/sync.js';
import { openTestDatabase } from '../server/test-database.js';
import { openCounterDatabase } from './database.js';
import { raiseNumberFloors } from './number-floors.js';
import { isRestoreBlocked, RESTORE_BLOCK_MESSAGE, reregisterAsReplacement } from './restore.js';
import { completeSale } from './sale.js';
import { createCounterSession } from './session.js';
import { addProduct } from './stock.js';
import { ConnectionCheckError, enrolCounter } from './sync-connect.js';
import type { SyncTarget } from './sync-client.js';
import { createSyncRunner } from './sync-runner.js';
import { TEST_SHOP } from './test-fixtures.js';

const NOW = Date.parse('2026-11-30T10:00:00Z');
const owner: Actor = { userId: 'user-owner-a', grants: [{ branchId: 'branch-a', role: 'owner' }], authenticatedAt: NOW - 60_000 };
const silent: LoggerService = { log() {}, warn() {}, error() {} };
let server: SyncDatabase;
let closeServer: () => Promise<void>;
let application: INestApplication;
let url: string;
let dir: string;
let open: CounterDatabase[];
let sales: number;
let clock: number;
/** One clock that only moves forward: the counter refuses times earlier than it has already seen. */
const tick = () => (clock += 1000);

const code = async () => (await createEnrolmentCode(server, { branchId: 'branch-a', ownerId: '00000000-0000-0000-0000-0000000000aa', now: new Date() })).code;
function counterAt(path: string): CounterDatabase {
  const database = openCounterDatabase(path, { now: NOW });
  open.push(database);
  return database;
}
function sell(counter: CounterDatabase, sku = 'A-000001') {
  sales += 1;
  return completeSale(counter, owner, { checkoutId: `c-${sales}`, branchId: 'branch-a', lines: [{ sku, quantity: 1 }], payment: { method: 'upi' } }, tick());
}
const product = (counter: CounterDatabase, name: string) =>
  addProduct(counter, owner, { requestId: `p-${name}`, name, pricePaise: 29900, gstRateBp: 1800, hsnCode: '8544', openingQuantity: 20, costPaise: 12000 }, tick()).sku;
const sync = async (counter: CounterDatabase, target: SyncTarget) => {
  const runner = createSyncRunner({ database: counter, target: () => target, log: () => {}, now: () => NOW, schedule: () => null, cancel: () => {} });
  await runner.syncNow();
  return runner.status();
};
const backup = (counter: CounterDatabase, name: string) => {
  const path = join(dir, name);
  counter.exec(`VACUUM INTO '${path}'`);
  return path;
};
const serverDevice = async (id: string) => (await server.query<{ last_sequence: number; revoked: boolean }>('SELECT last_sequence, revoked_at IS NOT NULL AS revoked FROM device WHERE id = $1', [id])).rows[0];
const issues = async () => (await server.query<{ device_id: string; kind: string; cause: string; status: string; detail: string }>('SELECT device_id, kind, cause, status, detail FROM sync_issue ORDER BY created_at')).rows;

/** A counter connected to the server the normal way. */
async function connectedCounter(path: string): Promise<{ counter: CounterDatabase; target: SyncTarget }> {
  const counter = counterAt(path);
  counter.exec("INSERT INTO devices (id, branch_id, branch_code) VALUES ('device-1', 'branch-a', 'A')");
  const { secret } = await enrolCounter({ url, deviceId: 'device-1', branchId: 'branch-a', code: await code(), appVersion: '0.1.0', localLastSequence: 0 });
  return { counter, target: { url, deviceId: 'device-1', secret } };
}

beforeEach(async () => {
  sales = 0;
  clock = NOW;
  open = [];
  dir = mkdtempSync(join(tmpdir(), 'restore-test-'));
  ({ db: server, close: closeServer } = await openTestDatabase(silent));
  application = await createSyncServer({ db: server, logger: silent });
  await application.listen(0, '127.0.0.1');
  url = await application.getUrl();
});

afterEach(async () => {
  for (const database of open) if (database.isOpen) database.close();
  await application.close();
  await closeServer();
  rmSync(dir, { recursive: true, force: true });
});

describe('restore from backup (D3)', () => {
  it('detects a restored counter, stops billing, re-registers it, raises what was lost and never reuses a number', async () => {
    const { counter, target } = await connectedCounter(join(dir, 'counter.db'));
    product(counter, 'Cable');
    sell(counter);
    await sync(counter, target);
    const snapshot = backup(counter, 'backup.db');
    sell(counter);
    product(counter, 'Charger');
    sell(counter);
    expect(await sync(counter, target)).toMatchObject({ state: 'synced', pending: 0 });
    counter.close();

    // The laptop is restored from the backup; its stored key still works.
    const restored = counterAt(snapshot);
    expect(await sync(restored, target)).toMatchObject({ state: 'restored' });
    expect(isRestoreBlocked(restored)).toBe(true);
    const session = createCounterSession(restored, TEST_SHOP, tick);
    restored.prepare("INSERT INTO users (id, name, pin_hash, grants, online_verified_at, active) VALUES ('user-owner-a', 'Owner', ?, ?, ?, 1)")
      .run(await hashPin('482913'), JSON.stringify(owner.grants), NOW);
    await session.signIn('user-owner-a', '482913');
    expect(() => session.completeSale({ checkoutId: 'blocked', lines: [{ sku: 'A-000001', quantity: 1 }], payment: { method: 'upi' } })).toThrow(RESTORE_BLOCK_MESSAGE);
    expect(restored.prepare('SELECT COUNT(*) AS n FROM outbox WHERE acknowledged_at IS NULL').get()!.n).toBe(0);

    const result = await reregisterAsReplacement(restored, { url, code: await code(), appVersion: '0.1.0', now: () => NOW });

    expect(result).toMatchObject({ previousDeviceId: 'device-1', known: 0, remaining: 0, lost: { 'product.created': 1, 'sale.completed': 2 } });
    expect(isRestoreBlocked(restored)).toBe(false);
    expect(await serverDevice('device-1')).toMatchObject({ revoked: true });
    expect(await serverDevice(result.deviceId)).toMatchObject({ revoked: false, last_sequence: 2 });
    expect(await issues()).toEqual([expect.objectContaining({ device_id: 'device-1', kind: 'anomaly', cause: 'restore_lost_changes', status: 'open', detail: expect.stringContaining('Count the stock') })]);

    // Numbering continues past everything the server has seen: invoice 0004 (not 0002), product A-000003 (not A-000002).
    expect(sell(restored).invoiceNumber).toMatch(/\/0004$/);
    expect(product(restored, 'Earbuds')).toBe('A-000003');
    expect(await sync(restored, { url, deviceId: result.deviceId, secret: result.secret })).toMatchObject({ state: 'synced', pending: 0 });
    expect((await server.query("SELECT COUNT(*)::int AS n FROM sync_operation WHERE status = 'flagged'")).rows[0]).toEqual({ n: 0 });
  });

  it('marks unsent changes from the backup as sent when the server already has them', async () => {
    const { counter, target } = await connectedCounter(join(dir, 'counter.db'));
    product(counter, 'Cable');
    sell(counter);
    const snapshot = backup(counter, 'backup.db'); // product and sale not yet sent at backup time
    await sync(counter, target);
    sell(counter);
    await sync(counter, target);
    counter.close();

    const restored = counterAt(snapshot);
    expect(await sync(restored, target)).toMatchObject({ state: 'restored' });
    const result = await reregisterAsReplacement(restored, { url, code: await code(), appVersion: '0.1.0', now: () => NOW });

    expect(result).toMatchObject({ known: 2, remaining: 0, lost: { 'sale.completed': 1 } });
    expect(restored.prepare('SELECT COUNT(*) AS n FROM outbox WHERE acknowledged_at IS NULL').get()!.n).toBe(0);
    expect(sell(restored).invoiceNumber).toMatch(/\/0003$/);
    expect(await sync(restored, { url, deviceId: result.deviceId, secret: result.secret })).toMatchObject({ state: 'synced', pending: 0 });
  });

  it('sends changes made only on the restored counter under the new identity, flagging a reused invoice number', async () => {
    const { counter, target } = await connectedCounter(join(dir, 'counter.db'));
    product(counter, 'Cable');
    await sync(counter, target);
    const snapshot = backup(counter, 'backup.db');
    sell(counter);
    await sync(counter, target);
    counter.close();

    // Restored and billed offline before it could check in: the same invoice number 0001 is issued again.
    const restored = counterAt(snapshot);
    sell(restored);
    const result = await reregisterAsReplacement(restored, { url, code: await code(), appVersion: '0.1.0', now: () => NOW });
    expect(result).toMatchObject({ known: 0, remaining: 1, lost: { 'sale.completed': 1 } });
    expect(await sync(restored, { url, deviceId: result.deviceId, secret: result.secret })).toMatchObject({ state: 'synced', pending: 0 });
    expect((await issues()).map(issue => issue.cause).sort()).toEqual(['invoice_number_reused', 'restore_lost_changes']);
  });

  it('never blocks a normal reconnect (same counter, nothing lost)', async () => {
    const { counter, target } = await connectedCounter(join(dir, 'counter.db'));
    product(counter, 'Cable');
    sell(counter);
    await sync(counter, target);

    const { secret } = await enrolCounter({ url, deviceId: 'device-1', branchId: 'branch-a', code: await code(), appVersion: '0.1.0', localLastSequence: 2 });
    sell(counter);

    expect(await sync(counter, { ...target, secret })).toMatchObject({ state: 'synced', pending: 0 });
    expect(isRestoreBlocked(counter)).toBe(false);
    expect(await serverDevice('device-1')).toMatchObject({ revoked: false, last_sequence: 3 });
  });

  it('re-registers a counter the owner revoked first, and survives a failure half-way through', async () => {
    const { counter, target } = await connectedCounter(join(dir, 'counter.db'));
    product(counter, 'Cable');
    await sync(counter, target);
    sell(counter);
    await server.query("UPDATE device SET revoked_at = now() WHERE id = 'device-1'");

    let failed = false;
    const flaky: typeof fetch = async (input, init) => {
      if (!failed && String(input).endsWith('/sync/v1/reconcile')) {
        failed = true;
        throw new TypeError('fetch failed');
      }
      return fetch(input, init);
    };
    await expect(reregisterAsReplacement(counter, { url, code: await code(), appVersion: '0.1.0', fetch: flaky, now: () => NOW })).rejects.toThrow('Could not reach');
    expect(counter.prepare("SELECT value FROM sync_state WHERE key = 'sync_device_id'").get()).toBeUndefined(); // nothing changed locally yet

    const result = await reregisterAsReplacement(counter, { url, code: await code(), appVersion: '0.1.0', now: () => NOW });
    expect(result).toMatchObject({ known: 0, remaining: 1, lost: {} });
    expect((await server.query('SELECT COUNT(*)::int AS n FROM device')).rows[0]).toEqual({ n: 2 }); // the retry reused the same replacement ID
    expect(await sync(counter, { url, deviceId: result.deviceId, secret: result.secret })).toMatchObject({ state: 'synced', pending: 0 });
  });
});

describe('a new laptop replacing a failed counter', () => {
  it('is refused while the old counter is active, then continues the branch numbering and syncs without a flag', async () => {
    const { counter: old, target } = await connectedCounter(join(dir, 'old.db'));
    const cable = product(old, 'Cable');
    sell(old, cable);
    sell(old, cable);
    expect(await sync(old, target)).toMatchObject({ state: 'synced', pending: 0 });
    old.close(); // the laptop fails

    const fresh = counterAt(join(dir, 'new.db'));
    fresh.exec("INSERT INTO devices (id, branch_id, branch_code) VALUES ('device-2', 'branch-a', 'A')");
    const replacementCode = await code();
    const connect = () => enrolCounter({ url, deviceId: 'device-2', code: replacementCode, appVersion: '0.1.0' });
    const refused = await connect().catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(ConnectionCheckError);
    expect((refused as ConnectionCheckError).code).toBe('ENROL_BRANCH_HAS_COUNTER');

    await server.query("UPDATE device SET revoked_at = now() WHERE id = 'device-1'"); // the owner revokes the failed laptop
    const enrolled = await connect();
    expect(enrolled.floors).toEqual({ invoiceFloors: { 'A/2026-27': 2 }, skuFloors: { A: 1 } });
    fresh.exec('BEGIN IMMEDIATE');
    raiseNumberFloors(fresh, enrolled.floors);
    fresh.exec('COMMIT');

    const charger = product(fresh, 'Charger');
    expect(charger).toBe('A-000002');
    expect(sell(fresh, charger).invoiceNumber).toBe('A/2026-27/0003');
    expect(await sync(fresh, { url, deviceId: 'device-2', secret: enrolled.secret })).toMatchObject({ state: 'synced', pending: 0 });
    expect(await issues()).toEqual([]);
    expect((await server.query("SELECT invoice_number FROM sale ORDER BY invoice_number")).rows.map(row => row.invoice_number)).toEqual(['A/2026-27/0001', 'A/2026-27/0002', 'A/2026-27/0003']);
  });

  it('only ever raises the numbering', () => {
    const counter = counterAt(join(dir, 'floors.db'));
    counter.exec("INSERT INTO devices (id, branch_id, branch_code) VALUES ('device-3', 'branch-a', 'A')");
    const raise = (floors: Parameters<typeof raiseNumberFloors>[1]) => { counter.exec('BEGIN IMMEDIATE'); raiseNumberFloors(counter, floors); counter.exec('COMMIT'); };
    raise({ invoiceFloors: { 'A/2026-27': 10 }, skuFloors: { A: 5 } });
    raise({ invoiceFloors: { 'A/2026-27': 3, 'bad': 9 }, skuFloors: { A: 2 } });
    expect(counter.prepare("SELECT last_number FROM invoice_series WHERE branch_code = 'A' AND financial_year = '2026-27'").get()).toEqual({ last_number: 10 });
    expect(counter.prepare("SELECT value FROM sync_state WHERE key = 'sku_floor:A'").get()).toEqual({ value: '5' });
  });
});
