import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from 'vitest';
import { acknowledgeSyncedSale, completeSale } from './sale.js';
import { applySyncedSale, type SyncSale } from './sync.js';

it('retains an offline sale and applies its queued operation only once after reconnecting', () => {
  const directory = mkdtempSync(join(tmpdir(), 'stockroom-flow-'));
  const filename = join(directory, 'counter.sqlite');
  const local = new DatabaseSync(filename);
  const central = new DatabaseSync(':memory:');
  let reopened: DatabaseSync | undefined;
  let localClosed = false;
  try {
    local.exec(`
      CREATE TABLE devices (id TEXT PRIMARY KEY, branch_id TEXT NOT NULL, last_sequence INTEGER NOT NULL);
      CREATE TABLE inventory (branch_id TEXT NOT NULL, sku TEXT NOT NULL, quantity INTEGER NOT NULL, PRIMARY KEY (branch_id, sku));
      CREATE TABLE sales (id TEXT PRIMARY KEY, checkout_id TEXT NOT NULL UNIQUE, request_payload TEXT NOT NULL, branch_id TEXT NOT NULL, sku TEXT NOT NULL, quantity INTEGER NOT NULL, total_paise INTEGER NOT NULL);
      CREATE TABLE movements (id TEXT PRIMARY KEY, sale_id TEXT NOT NULL, branch_id TEXT NOT NULL, sku TEXT NOT NULL, quantity INTEGER NOT NULL);
      CREATE TABLE outbox (id TEXT PRIMARY KEY, sale_id TEXT NOT NULL, payload TEXT NOT NULL, acknowledged INTEGER NOT NULL DEFAULT 0);
      INSERT INTO devices VALUES ('device-a', 'branch-a', 0);
      INSERT INTO inventory (branch_id, sku, quantity) VALUES ('branch-a', 'DEMO-CABLE-01', 10);
    `);
    central.exec(`
      CREATE TABLE devices (id TEXT PRIMARY KEY, branch_id TEXT NOT NULL, last_sequence INTEGER NOT NULL);
      CREATE TABLE inventory (branch_id TEXT NOT NULL, sku TEXT NOT NULL, quantity INTEGER NOT NULL, PRIMARY KEY (branch_id, sku));
      CREATE TABLE sales (id TEXT PRIMARY KEY, branch_id TEXT NOT NULL, sku TEXT NOT NULL, quantity INTEGER NOT NULL, total_paise INTEGER NOT NULL);
      CREATE TABLE movements (sale_id TEXT PRIMARY KEY, branch_id TEXT NOT NULL, sku TEXT NOT NULL, quantity INTEGER NOT NULL);
      CREATE TABLE applied_operations (id TEXT PRIMARY KEY, payload TEXT NOT NULL);
      INSERT INTO devices VALUES ('device-a', 'branch-a', 0);
      INSERT INTO inventory (branch_id, sku, quantity) VALUES ('branch-a', 'DEMO-CABLE-01', 10);
    `);

    const saleId = completeSale(local, { checkoutId: 'checkout-1', deviceId: 'device-a', branchId: 'branch-a', sku: 'DEMO-CABLE-01', quantity: 2, unitPricePaise: 129900 });
    local.close();
    localClosed = true;
    reopened = new DatabaseSync(filename);
    const pending = reopened.prepare('SELECT payload FROM outbox').get();
    expect(typeof pending?.payload).toBe('string');
    const operation = JSON.parse(String(pending?.payload)) as SyncSale;

    expect(operation.saleId).toBe(saleId);
    expect(applySyncedSale(central, operation)).toBe('applied');
    expect(applySyncedSale(central, operation)).toBe('duplicate');
    expect(reopened.prepare('SELECT quantity FROM inventory').get()).toEqual({ quantity: 8 });
    expect(central.prepare('SELECT quantity FROM inventory').get()).toEqual({ quantity: 8 });
    expect(central.prepare('SELECT COUNT(*) AS count FROM sales').get()).toEqual({ count: 1 });
    expect(central.prepare('SELECT COUNT(*) AS count FROM movements').get()).toEqual({ count: 1 });
    expect(reopened.prepare('SELECT acknowledged FROM outbox').get()).toEqual({ acknowledged: 0 });
    expect(acknowledgeSyncedSale(reopened, operation.operationId)).toBe(true);
    expect(acknowledgeSyncedSale(reopened, operation.operationId)).toBe(true);
    expect(acknowledgeSyncedSale(reopened, 'unknown-operation')).toBe(false);
    expect(reopened.prepare('SELECT acknowledged FROM outbox').get()).toEqual({ acknowledged: 1 });
  } finally {
    if (!localClosed) local.close();
    reopened?.close();
    central.close();
    rmSync(directory, { recursive: true, force: true });
  }
});