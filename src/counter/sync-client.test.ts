import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { PGlite } from '@electric-sql/pglite';
import type { INestApplication, LoggerService } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Actor } from '../domain/permissions.js';
import { createSyncServer } from '../server/server.js';
import { openCounterDatabase } from './database.js';
import { completeSale } from './sale.js';
import { pushOutbox, SyncHttpError, type SyncTarget } from './sync-client.js';

const NOW = Date.parse('2026-11-28T10:00:00Z');
const cashier: Actor = { userId: 'user-cashier-a', grants: [{ branchId: 'branch-a', role: 'cashier' }], authenticatedAt: NOW - 60_000 };
const migration = readFileSync(new URL('../../prisma/migrations/20261129000000_sync_slice_1/migration.sql', import.meta.url), 'utf8');
const silent: LoggerService = { log() {}, warn() {}, error() {} };

let server: PGlite;
let application: INestApplication;
let counter: DatabaseSync;
let target: SyncTarget;

function sell(count: number, customer?: { name: string; mobile: string; whatsappConsent: true }) {
  const start = Number(counter.prepare('SELECT COUNT(*) AS n FROM sales').get()!.n);
  for (let index = start; index < start + count; index++) {
    completeSale(counter, cashier, { checkoutId: `c-${index}`, branchId: 'branch-a', lines: [{ sku: 'DEMO-CABLE-01', quantity: 1 }], payment: { method: 'upi' }, customer }, NOW + index);
  }
}
const unacknowledged = () => Number(counter.prepare('SELECT COUNT(*) AS n FROM outbox WHERE acknowledged_at IS NULL').get()!.n);
const serverSales = async () => (await server.query<{ n: number }>('SELECT COUNT(*)::int AS n FROM sale')).rows[0]!.n;

beforeEach(async () => {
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
    INSERT INTO inventory (branch_id, sku, quantity) VALUES ('branch-a', 'DEMO-CABLE-01', 200);
  `);
});

afterEach(async () => {
  counter.close();
  await application.close();
  await server.close();
});

describe('counter sync client', () => {
  it('sends the queue in batches of 50, acknowledges it and sends nothing the second time', async () => {
    sell(60);

    const first = await pushOutbox(counter, target);
    expect(first).toMatchObject({ sent: 60, acknowledged: 60, paused: false });
    expect(first.requestIds).toHaveLength(2);
    expect(unacknowledged()).toBe(0);
    expect(await pushOutbox(counter, target)).toEqual({ sent: 0, acknowledged: 0, paused: false, requestIds: [] });
    expect(await serverSales()).toBe(60);
  });

  it('keeps the queue when the server is unreachable or refuses the device', async () => {
    sell(2);

    await expect(pushOutbox(counter, { ...target, url: 'http://127.0.0.1:9' })).rejects.toThrow();
    const refused = pushOutbox(counter, { ...target, secret: 'wrong' });
    await expect(refused).rejects.toBeInstanceOf(SyncHttpError);
    await expect(refused).rejects.toMatchObject({ status: 401, code: 'DEVICE_UNAUTHENTICATED' });
    expect(unacknowledged()).toBe(2);
  });

  it('resends safely after a lost acknowledgement', async () => {
    sell(2);
    await pushOutbox(counter, target);
    counter.exec('UPDATE outbox SET acknowledged_at = NULL');

    expect(await pushOutbox(counter, target)).toMatchObject({ sent: 2, acknowledged: 2 });
    expect(await serverSales()).toBe(2);
  });

  it('never sends customer details (D6)', async () => {
    sell(1, { name: 'Test Customer', mobile: '9000000001', whatsappConsent: true });
    const bodies: string[] = [];

    await pushOutbox(counter, target, { fetch: (url, init) => { bodies.push(String(init?.body)); return fetch(url, init); } });

    expect(bodies[0]).not.toContain('9000000001');
    expect(bodies[0]).not.toContain('Test Customer');
    expect(await serverSales()).toBe(1);
  });

  it('stops and leaves later entries queued when the server pauses the device', async () => {
    sell(3);
    counter.exec('UPDATE outbox SET sequence = sequence + 10 WHERE sequence = 2');

    expect(await pushOutbox(counter, target)).toMatchObject({ sent: 3, acknowledged: 1, paused: true });
    expect(unacknowledged()).toBe(2);
  });
});
