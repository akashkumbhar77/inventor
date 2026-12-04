import { createHash } from 'node:crypto';
import { createServer } from 'node:net';
import type { CounterDatabase } from './sqlite.js';
import { PGlite } from '@electric-sql/pglite';
import type { INestApplication, LoggerService } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { allMigrationsSql } from '../server/migrations.js';
import type { Actor } from '../domain/permissions.js';
import { createSyncServer } from '../server/server.js';
import { openCounterDatabase } from './database.js';
import type { LogLevel } from './log.js';
import { completeSale } from './sale.js';
import type { SyncTarget } from './sync-client.js';
import { createEnrolmentCode } from '../server/owner.js';
import { createProductCommand } from '../server/products.js';
import { changesFor, createStaff, updateStaff } from '../server/staff.js';
import { addProduct, editProduct } from './stock.js';
import { createCounterSession } from './session.js';
import { TEST_SHOP } from './test-fixtures.js';
import { pullChanges } from './sync-client.js';
import { checkConnection, enrolCounter, parseServerAddress } from './sync-connect.js';
import { createSyncRunner, SLOW_RETRY_MS, SYNC_INTERVAL_MS } from './sync-runner.js';

const NOW = Date.parse('2026-11-28T10:00:00Z');
const cashier: Actor = { userId: 'user-cashier-a', grants: [{ branchId: 'branch-a', role: 'cashier' }], authenticatedAt: NOW - 60_000 };
const migration = allMigrationsSql();
const silent: LoggerService = { log() {}, warn() {}, error() {} };

let server: PGlite;
let application: INestApplication;
let counter: CounterDatabase;
let target: SyncTarget | null;
let timers: { run: () => void; ms: number; cancelled: boolean }[];
let logs: { level: LogLevel; event: string; fields: Record<string, unknown> }[];
let sales = 0;

function sell() {
  completeSale(counter, cashier, { checkoutId: `c-${sales}`, branchId: 'branch-a', lines: [{ sku: 'DEMO-CABLE-01', quantity: 1 }], payment: { method: 'upi' } }, NOW + sales);
  sales += 1;
}
const serverSales = async () => (await server.query<{ n: number }>('SELECT COUNT(*)::int AS n FROM sale')).rows[0]!.n;
const lastTimer = () => timers.filter(timer => !timer.cancelled).at(-1);

function runner(fetchImpl?: typeof fetch) {
  return createSyncRunner({
    database: counter, target: () => target, fetch: fetchImpl, now: () => NOW, random: () => 0.5,
    log: (level, event, fields = {}) => logs.push({ level, event, fields }),
    schedule: (run, ms) => {
      const timer = { run, ms, cancelled: false };
      timers.push(timer);
      return timer;
    },
    cancel: handle => { (handle as { cancelled: boolean }).cancelled = true; },
  });
}

beforeEach(async () => {
  timers = [];
  logs = [];
  sales = 0;
  server = new PGlite();
  await server.exec(migration);
  await server.query("INSERT INTO device (id, branch_id, secret_hash) VALUES ('device-a', 'branch-a', $1)", [createHash('sha256').update('secret-a').digest()]);
  application = await createSyncServer({ db: server, logger: silent });
  await application.listen(0, '127.0.0.1');
  target = { url: await application.getUrl(), deviceId: 'device-a', secret: 'secret-a' };
  counter = openCounterDatabase(':memory:');
  counter.exec(`
    INSERT INTO devices (id, branch_id, branch_code) VALUES ('device-a', 'branch-a', 'A');
    INSERT INTO products (sku, name, price_paise, price_version, active, hsn_code, gst_rate_bp) VALUES ('DEMO-CABLE-01', 'Demo USB-C cable', 29900, 1, 1, '8544', 1800);
    INSERT INTO inventory (branch_id, sku, quantity) VALUES ('branch-a', 'DEMO-CABLE-01', 100);
  `);
});

afterEach(async () => {
  if (counter.isOpen) counter.close();
  await application.close();
  await server.close();
});

describe('background sync runner', () => {
  it('does nothing until the counter is connected', async () => {
    target = null;
    sell();
    const sync = runner();

    await sync.syncNow();

    expect(sync.status()).toMatchObject({ state: 'not_connected', pending: 1 });
    expect(timers).toEqual([]);
  });

  it('pushes after a sale, then checks again every 30 seconds', async () => {
    sell();
    const sync = runner();

    await sync.syncNow();

    expect(sync.status()).toMatchObject({ state: 'synced', pending: 0, lastSyncedAt: new Date(NOW).toISOString(), requestId: null });
    expect(lastTimer()?.ms).toBe(SYNC_INTERVAL_MS);
    expect(await serverSales()).toBe(1);
    expect(logs.map(entry => entry.event)).toEqual(['sync.pushed', 'sync.state']);
    expect(logs[0]!.fields).toMatchObject({ sent: 1, acknowledged: 1, paused: false });
    expect((logs[0]!.fields.requestIds as string[])).toHaveLength(1);
  });

  it('keeps bills queued while offline, backs off, and catches up when the server returns', async () => {
    sell();
    sell();
    const realUrl = target!.url;
    // A port that was just free: nothing listens, so the connection is refused.
    const closed = createServer().listen(0, '127.0.0.1');
    await new Promise(resolve => closed.once('listening', resolve));
    const { port } = closed.address() as { port: number };
    await new Promise(resolve => closed.close(resolve));
    target = { ...target!, url: `http://127.0.0.1:${port}` };
    const sync = runner();

    await sync.syncNow();
    expect(sync.status()).toMatchObject({ state: 'offline', pending: 2 });
    expect(lastTimer()?.ms).toBe(5_000);
    await sync.syncNow();
    expect(lastTimer()?.ms).toBe(10_000);
    const failed = logs.filter(entry => entry.event === 'sync.failed');
    expect(failed.map(entry => entry.fields.kind)).toEqual(['offline', 'offline']);
    // The real reason and the request ID survive, so "server down" can be told from "wrong address".
    expect(JSON.stringify(failed[0]!.fields.error)).toContain('ECONNREFUSED');
    expect(failed[0]!.fields.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(sync.status().requestId).toBe(failed[1]!.fields.requestId);
    expect(logs.filter(entry => entry.event === 'sync.state')).toHaveLength(1); // offline is logged once, not every retry

    target = { ...target!, url: realUrl };
    lastTimer()!.run();
    await sync.syncNow();
    expect(sync.status()).toMatchObject({ state: 'synced', pending: 0 });
    expect(await serverSales()).toBe(2);
    expect(lastTimer()?.ms).toBe(SYNC_INTERVAL_MS);
  });

  it('reports a refused device with the request ID and retries only every 5 minutes', async () => {
    sell();
    target = { ...target!, secret: 'not-the-secret' };
    const sync = runner();

    await sync.syncNow();

    const status = sync.status();
    expect(status).toMatchObject({ state: 'refused', pending: 1 });
    expect(status.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(lastTimer()?.ms).toBe(SLOW_RETRY_MS);
    expect(logs.find(entry => entry.event === 'sync.failed')).toMatchObject({ level: 'error', fields: { kind: 'refused', status: 401, code: 'DEVICE_UNAUTHENTICATED', requestId: status.requestId } });
  });

  it('shows a paused queue and checks back every 5 minutes', async () => {
    sell();
    sell();
    counter.exec('UPDATE outbox SET sequence = sequence + 10 WHERE sequence = 1');
    const sync = runner();

    await sync.syncNow();

    expect(sync.status()).toMatchObject({ state: 'paused', pending: 2 });
    expect(sync.status().requestId).not.toBeNull();
    expect(lastTimer()?.ms).toBe(SLOW_RETRY_MS);
  });

  it('sends a sale made during a round straight after it', async () => {
    sell();
    let release: () => void = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    let calls = 0;
    const sync = runner(async (url, init) => {
      if (init?.method !== 'POST') return fetch(url, init); // downloads are not what this test counts
      calls += 1;
      if (calls === 1) await gate;
      return fetch(url, init);
    });

    const first = sync.syncNow();
    await new Promise(resolve => setTimeout(resolve, 20));
    sell();
    sync.nudge();
    release();
    await first;
    await new Promise(resolve => setTimeout(resolve, 200));

    expect(calls).toBe(2);
    expect(sync.status()).toMatchObject({ state: 'synced', pending: 0 });
    expect(await serverSales()).toBe(2);
  });

  it('stops quietly when the app quits mid-push, and the resend after restart lands once', async () => {
    sell();
    let release: () => void = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    const sync = runner(async (url, init) => {
      const response = await fetch(url, init);
      if (init?.method === 'POST') await gate; // hold only the push: the app quits while it is in flight
      return response;
    });

    const inFlight = sync.syncNow();
    await new Promise(resolve => setTimeout(resolve, 50));
    sync.stop();
    counter.close();
    release();
    await expect(inFlight).resolves.toBeUndefined();
    expect(logs.filter(entry => entry.level === 'error')).toEqual([]);
    expect(timers.filter(timer => !timer.cancelled)).toEqual([]);
    expect(await serverSales()).toBe(1);
  });

  it('never logs the device secret', async () => {
    sell();
    const sync = runner();
    await sync.syncNow();
    target = { ...target!, secret: 'guessed-secret-123' };
    sell();
    await sync.syncNow();

    expect(JSON.stringify(logs)).not.toMatch(/secret-a|guessed-secret-123/);
  });
});

describe('connecting a counter', () => {
  it('accepts https anywhere, and http only to a local or shop-network address in test mode', () => {
    expect(parseServerAddress(' https://sync.example.com/ignored ', false)).toBe('https://sync.example.com');
    for (const host of ['127.0.0.1:3100', 'localhost:3100', '192.168.1.10:3100', '10.0.0.5', '172.20.1.1']) {
      expect(parseServerAddress(`http://${host}`, true)).toBe(`http://${host}`);
    }
    expect(() => parseServerAddress('http://192.168.1.10:3100', false)).toThrow('https://');
    expect(() => parseServerAddress('http://sync.example.com', true)).toThrow('shop network');
    expect(() => parseServerAddress('http://172.32.0.1', true)).toThrow('shop network');
    expect(() => parseServerAddress('192.168.1.10', true)).toThrow('Enter the server address');
  });

  it('checks the code with the server before it is saved', async () => {
    expect(await checkConnection(target!, 'branch-a')).toEqual({ lastSequence: 0, paused: false });
    await expect(checkConnection({ ...target!, secret: 'wrong' }, 'branch-a')).rejects.toThrow('did not accept this code for device device-a');
    await expect(checkConnection(target!, 'branch-b')).rejects.toThrow('This code is for branch-a, but this counter is branch-b');
    await expect(checkConnection({ ...target!, url: 'http://127.0.0.1:9' }, 'branch-a')).rejects.toThrow('Could not reach the server');
  });

  it('enrols with a one-time code from the owner app and gets a working secret', async () => {
    const { code } = await createEnrolmentCode(server, { branchId: 'branch-b', ownerId: '00000000-0000-0000-0000-000000000001', now: new Date() });
    const enrol = (deviceId: string, branchId: string) => enrolCounter({ url: target!.url, deviceId, branchId, code, appVersion: '0.1.0' });

    await expect(enrol('device-new', 'branch-a')).rejects.toThrow(/for branch-b, but this counter is branch-a/);
    const { secret } = await enrol('device-new', 'branch-b');
    expect(await checkConnection({ url: target!.url, deviceId: 'device-new', secret }, 'branch-b')).toEqual({ lastSequence: 0, paused: false });
    await expect(enrol('device-other', 'branch-b')).rejects.toThrow(/wrong, expired or already used/);
  });
});

describe('downloading staff (slice 5)', () => {
  const at = new Date(NOW);
  const userRow = (id: string) => counter.prepare('SELECT name, grants, active, online_verified_at, failed_attempts, locked_until FROM users WHERE id = ?').get(id);

  it('lets a person the owner added sign in with the PIN the owner set, and applies each change once', async () => {
    const asha = await createStaff(server, { name: 'Asha', role: 'cashier', branchIds: ['branch-a', 'branch-b'], pin: '482913', now: at });
    const sync = runner();
    await sync.syncNow();

    expect(userRow(asha.id)).toMatchObject({ name: 'Asha', grants: JSON.stringify([{ branchId: 'branch-a', role: 'cashier' }]), active: 1, online_verified_at: NOW });
    const session = createCounterSession(counter, TEST_SHOP, () => NOW + 1000);
    await expect(session.signIn(asha.id, '482913')).resolves.toMatchObject({ canSell: true, canManageStock: false });
    expect(logs.find(entry => entry.event === 'sync.pulled')?.fields).toMatchObject({ applied: 1, staffIds: [asha.id] });
    expect(JSON.stringify(logs)).not.toContain('pin-scrypt');

    expect(await pullChanges(counter, target!, { now: () => NOW })).toMatchObject({ applied: 0 });
  });

  it('tells the server which app version this counter runs on every pull, so the owner sees upgrades', async () => {
    const version = async () => (await server.query<{ app_version: string | null }>('SELECT app_version FROM device WHERE id = $1', [target!.deviceId])).rows[0]?.app_version;
    await pullChanges(counter, { ...target!, appVersion: '9.8.7' }, { now: () => NOW });
    expect(await version()).toBe('9.8.7');
    await pullChanges(counter, { ...target!, appVersion: undefined }, { now: () => NOW }); // an older counter sends nothing
    expect(await version()).toBe('9.8.7');
    await pullChanges(counter, { ...target!, appVersion: '<script>' }, { now: () => NOW }); // not a version: ignored
    expect(await version()).toBe('9.8.7');
  });

  it('signs out a deactivated or changed person at the next sync, and refuses their PIN afterwards', async () => {
    const asha = await createStaff(server, { name: 'Asha', role: 'manager', branchIds: ['branch-a'], pin: '482913', now: at });
    const session = createCounterSession(counter, TEST_SHOP, () => NOW + 1000);
    const changed: string[][] = [];
    const sync = createSyncRunner({
      database: counter, target: () => target, now: () => NOW, random: () => 0.5, log: () => {}, schedule: () => null, cancel: () => {},
      onStaffChanged: ids => { changed.push(ids); session.endSessionIfChanged(ids); },
    });
    await sync.syncNow();
    await session.signIn(asha.id, '482913');
    expect(session.signedIn()).toBe(true);

    await updateStaff(server, asha.id, { active: false, now: at });
    expect(session.signedIn()).toBe(true); // offline counters keep the person until they reconnect (T-18)
    await sync.syncNow();

    expect(changed.at(-1)).toEqual([asha.id]);
    expect(session.signedIn()).toBe(false);
    await expect(session.signIn(asha.id, '482913')).rejects.toThrow('Wrong PIN');
    expect(session.users()).toEqual([]);
  });

  it('clears a lockout only when the PIN is reset, and leaves local staff the server never sent alone', async () => {
    const asha = await createStaff(server, { name: 'Asha', role: 'cashier', branchIds: ['branch-a'], pin: '482913', now: at });
    counter.prepare("INSERT INTO users (id, name, pin_hash, grants, online_verified_at, active) VALUES ('local-only', 'Local', 'x', '[]', 0, 1)").run();
    await pullChanges(counter, target!, { now: () => NOW });
    counter.prepare('UPDATE users SET failed_attempts = 3, locked_until = ? WHERE id = ?').run(NOW + 60_000, asha.id);

    await updateStaff(server, asha.id, { name: 'Asha K', now: at });
    await pullChanges(counter, target!, { now: () => NOW });
    expect(userRow(asha.id)).toMatchObject({ name: 'Asha K', failed_attempts: 3, locked_until: NOW + 60_000 });
    await updateStaff(server, asha.id, { pin: '135790', now: at });
    await pullChanges(counter, target!, { now: () => NOW });
    expect(userRow(asha.id)).toMatchObject({ failed_attempts: 0, locked_until: 0 });
    expect(userRow('local-only')).toMatchObject({ active: 1 });
  });

  it('still downloads while pushes are paused, and stops at a kind of change this app does not know', async () => {
    await server.query("UPDATE device SET paused_at = now() WHERE id = 'device-a'");
    const asha = await createStaff(server, { name: 'Asha', role: 'cashier', branchIds: ['branch-a'], pin: '482913', now: at });
    sell();
    const sync = runner();
    await sync.syncNow();
    expect(sync.status().state).toBe('paused');
    expect(userRow(asha.id)).toMatchObject({ active: 1 });

    await server.query("INSERT INTO downlink_change (branch_id, kind, entity_id, payload, created_at) VALUES ('branch-a', 'price.changed', 'x', '{}', now())");
    await createStaff(server, { name: 'Later', role: 'cashier', branchIds: ['branch-a'], pin: '482913', now: at });
    const result = await pullChanges(counter, target!, { now: () => NOW });
    expect(result).toMatchObject({ applied: 0, unknownKind: 'price.changed' });
    expect(counter.prepare("SELECT COUNT(*) AS n FROM users WHERE name = 'Later'").get()!.n).toBe(0);
  });
});

describe('owner-app price changes (D9)', () => {
  const at = new Date(NOW);
  const OWNER_ID = '00000000-0000-0000-0000-0000000000aa';
  const counterOwner: Actor = { userId: 'user-owner-a', grants: [{ branchId: 'branch-a', role: 'owner' }], authenticatedAt: NOW - 60_000 };
  const local = (sku: string) => counter.prepare('SELECT price_paise, price_version, active FROM products WHERE sku = ?').get(sku);
  const central = async (sku: string) => (await server.query<{ price: number; version: number }>('SELECT price_paise::int AS price, price_version AS version FROM product WHERE sku = $1', [sku])).rows[0];
  const command = async (id: string) => (await server.query<{ status: string; reason: string | null }>('SELECT status, reason FROM product_command WHERE id = $1', [id])).rows[0];
  async function cable(): Promise<string> {
    const { sku } = addProduct(counter, counterOwner, { requestId: 'p-1', name: 'Demo cable', pricePaise: 29900, gstRateBp: 1800, hsnCode: '8544', barcode: '2000001000021', openingQuantity: 5, costPaise: 12000 }, NOW);
    await runner().syncNow();
    return sku;
  }

  it('applies the owner\'s change as the counter\'s own edit, keeps its barcodes, and syncs it back', async () => {
    const sku = await cable();
    const { id } = await createProductCommand(server, { branchId: 'branch-a', sku, changes: { pricePaise: 31900 }, ownerId: OWNER_ID, now: at });
    expect(await central(sku)).toEqual({ price: 29900, version: 1 }); // nothing central changes until the counter applies it

    const sync = runner();
    await sync.syncNow();
    await new Promise(resolve => setTimeout(resolve, 200)); // the follow-up round sends the edit back

    expect(local(sku)).toMatchObject({ price_paise: 31900, price_version: 2 });
    expect(counter.prepare('SELECT code FROM product_barcodes WHERE sku = ?').all(sku).map(row => row.code)).toEqual(['2000001000021']);
    expect(counter.prepare("SELECT user_id FROM product_edits WHERE id = ?").get(id)).toEqual({ user_id: `owner-app:${OWNER_ID}` });
    expect(await central(sku)).toEqual({ price: 31900, version: 2 });
    expect(await command(id)).toEqual({ status: 'applied', reason: null });
    expect(sync.status()).toMatchObject({ state: 'synced', pending: 0 });
    expect((await changesFor(server, 'branch-b', 0, 50)).changes).toEqual([]);
  });

  it('never applies a command twice, even if the cursor was lost after the edit', async () => {
    const sku = await cable();
    await createProductCommand(server, { branchId: 'branch-a', sku, changes: { pricePaise: 31900 }, ownerId: OWNER_ID, now: at });
    await pullChanges(counter, target!, { now: () => NOW });
    const outbox = counter.prepare('SELECT COUNT(*) AS n FROM outbox').get()!.n;
    counter.exec("DELETE FROM sync_state WHERE key = 'downlink_cursor'");

    await pullChanges(counter, target!, { now: () => NOW });

    expect(counter.prepare('SELECT COUNT(*) AS n FROM outbox').get()!.n).toBe(outbox);
    expect(local(sku)).toMatchObject({ price_version: 2 });
  });

  it('reports a change the counter cannot apply back to the owner app', async () => {
    const sku = await cable();
    counter.prepare('UPDATE products SET active = 0 WHERE sku = ?').run(sku);
    const { id } = await createProductCommand(server, { branchId: 'branch-a', sku, changes: { pricePaise: 31900 }, ownerId: OWNER_ID, now: at });

    const sync = runner();
    await sync.syncNow();
    await sync.syncNow();

    expect(await command(id)).toEqual({ status: 'rejected', reason: `Product ${sku} is not active on this counter` });
    expect(sync.status()).toMatchObject({ state: 'synced', pending: 0 });
  });

  it('flags an owner change that overwrote a newer edit made on the counter', async () => {
    const sku = await cable();
    await createProductCommand(server, { branchId: 'branch-a', sku, changes: { pricePaise: 31900 }, ownerId: OWNER_ID, now: at });
    editProduct(counter, counterOwner, { requestId: 'local-edit', sku, name: 'Demo cable', pricePaise: 30900, gstRateBp: 1800, hsnCode: '8544', serialTracked: false, barcodes: ['2000001000021'] }, NOW);

    const sync = runner();
    await sync.syncNow();
    await sync.syncNow();

    expect(await central(sku)).toEqual({ price: 31900, version: 3 });
    expect((await server.query<{ cause: string }>("SELECT cause FROM sync_issue WHERE kind = 'anomaly'")).rows.map(row => row.cause)).toEqual(['price_edit_overrode_local_change']);
  });
});
