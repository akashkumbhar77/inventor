import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { completeSale } from './sale.js';

const databases: DatabaseSync[] = [];
const temporaryDirectories: string[] = [];

function createTestDatabase(filename = ':memory:'): DatabaseSync {
  const database = new DatabaseSync(filename);
  databases.push(database);
  database.exec(`
    CREATE TABLE devices (id TEXT PRIMARY KEY, branch_id TEXT NOT NULL, last_sequence INTEGER NOT NULL);
    CREATE TABLE inventory (branch_id TEXT NOT NULL, sku TEXT NOT NULL, quantity INTEGER NOT NULL, PRIMARY KEY (branch_id, sku));
    CREATE TABLE sales (id TEXT PRIMARY KEY, checkout_id TEXT NOT NULL UNIQUE, request_payload TEXT NOT NULL, branch_id TEXT NOT NULL, sku TEXT NOT NULL, quantity INTEGER NOT NULL, total_paise INTEGER NOT NULL);
    CREATE TABLE movements (id TEXT PRIMARY KEY, sale_id TEXT NOT NULL, branch_id TEXT NOT NULL, sku TEXT NOT NULL, quantity INTEGER NOT NULL);
    CREATE TABLE outbox (id TEXT PRIMARY KEY, sale_id TEXT NOT NULL, payload TEXT NOT NULL);
    INSERT INTO devices VALUES ('device-a', 'branch-a', 0);
    INSERT INTO inventory (branch_id, sku, quantity) VALUES ('branch-a', 'DEMO-CABLE-01', 10);
  `);
  return database;
}

afterEach(() => {
  for (const database of databases.splice(0)) database.close();
  for (const directory of temporaryDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe('offline sale proof of concept', () => {
  it('commits a sale, stock movement and outbox together', () => {
    const database = createTestDatabase();

    const saleId = completeSale(database, {
      checkoutId: 'checkout-1',
      deviceId: 'device-a',
      branchId: 'branch-a',
      sku: 'DEMO-CABLE-01',
      quantity: 2,
      unitPricePaise: 129900,
    });

    expect(database.prepare('SELECT quantity FROM inventory WHERE branch_id = ? AND sku = ?').get('branch-a', 'DEMO-CABLE-01')).toEqual({ quantity: 8 });
    expect(database.prepare('SELECT id, quantity, total_paise FROM sales').get()).toEqual({ id: saleId, quantity: 2, total_paise: 259800 });
    expect(database.prepare('SELECT sale_id, quantity FROM movements').get()).toEqual({ sale_id: saleId, quantity: -2 });
    expect(database.prepare('SELECT sale_id FROM outbox').get()).toEqual({ sale_id: saleId });
  });

  it('rejects insufficient stock without creating any sale records', () => {
    const database = createTestDatabase();

    expect(() => completeSale(database, { checkoutId: 'checkout-1', deviceId: 'device-a', branchId: 'branch-a', sku: 'DEMO-CABLE-01', quantity: 11, unitPricePaise: 129900 })).toThrow('Insufficient stock');

    expect(database.prepare('SELECT quantity FROM inventory').get()).toEqual({ quantity: 10 });
    expect(database.prepare('SELECT COUNT(*) AS count FROM sales').get()).toEqual({ count: 0 });
    expect(database.prepare('SELECT COUNT(*) AS count FROM movements').get()).toEqual({ count: 0 });
    expect(database.prepare('SELECT COUNT(*) AS count FROM outbox').get()).toEqual({ count: 0 });
  });

  it('rolls back the stock deduction and sale when the outbox write fails', () => {
    const database = createTestDatabase();
    database.exec("CREATE TRIGGER reject_outbox BEFORE INSERT ON outbox BEGIN SELECT RAISE(ABORT, 'outbox unavailable'); END");

    expect(() => completeSale(database, { checkoutId: 'checkout-1', deviceId: 'device-a', branchId: 'branch-a', sku: 'DEMO-CABLE-01', quantity: 2, unitPricePaise: 129900 })).toThrow('outbox unavailable');

    expect(database.prepare('SELECT quantity FROM inventory').get()).toEqual({ quantity: 10 });
    expect(database.prepare('SELECT COUNT(*) AS count FROM sales').get()).toEqual({ count: 0 });
    expect(database.prepare('SELECT COUNT(*) AS count FROM movements').get()).toEqual({ count: 0 });
    expect(database.prepare('SELECT COUNT(*) AS count FROM outbox').get()).toEqual({ count: 0 });
  });

  it('keeps generated identities when extra input fields are supplied', () => {
    const database = createTestDatabase();
    const request = { checkoutId: 'checkout-1', deviceId: 'device-a', branchId: 'branch-a', sku: 'DEMO-CABLE-01', quantity: 2, unitPricePaise: 129900, saleId: 'forged-sale', operationId: 'forged-operation' };

    const saleId = completeSale(database, request);
    const row = database.prepare('SELECT id, sale_id, payload FROM outbox').get();
    const payload = JSON.parse(String(row?.payload));

    expect(row?.sale_id).toBe(saleId);
    expect(payload.saleId).toBe(saleId);
    expect(payload.operationId).toBe(row?.id);
  });

  it('does not deduct stock twice when a checkout is retried', () => {
    const database = createTestDatabase();
    const request = { checkoutId: 'checkout-1', deviceId: 'device-a', branchId: 'branch-a', sku: 'DEMO-CABLE-01', quantity: 2, unitPricePaise: 129900 };

    const saleId = completeSale(database, request);
    expect(completeSale(database, request)).toBe(saleId);
    expect(() => completeSale(database, { ...request, quantity: 3 })).toThrow('checkout');

    expect(database.prepare('SELECT quantity FROM inventory').get()).toEqual({ quantity: 8 });
    expect(database.prepare('SELECT COUNT(*) AS count FROM sales').get()).toEqual({ count: 1 });
    expect(database.prepare('SELECT COUNT(*) AS count FROM outbox').get()).toEqual({ count: 1 });
    expect(database.prepare('SELECT last_sequence FROM devices').get()).toEqual({ last_sequence: 1 });
  });

  it('preserves the original error when SQLite already rolled back the transaction', () => {
    const database = createTestDatabase();
    database.exec("CREATE TRIGGER rollback_outbox BEFORE INSERT ON outbox BEGIN SELECT RAISE(ROLLBACK, 'outbox rolled back'); END");

    expect(() => completeSale(database, { checkoutId: 'checkout-1', deviceId: 'device-a', branchId: 'branch-a', sku: 'DEMO-CABLE-01', quantity: 2, unitPricePaise: 129900 })).toThrow('outbox rolled back');
    expect(database.prepare('SELECT quantity FROM inventory').get()).toEqual({ quantity: 10 });
  });

  it('closes the connection if rollback fails', () => {
    const database = createTestDatabase();
    database.exec("CREATE TRIGGER reject_outbox_again BEFORE INSERT ON outbox BEGIN SELECT RAISE(ABORT, 'outbox unavailable'); END");
    const execute = database.exec.bind(database);
    vi.spyOn(database, 'exec').mockImplementation(sql => {
      if (sql === 'ROLLBACK') throw new Error('rollback failed');
      execute(sql);
    });

    expect(() => completeSale(database, { checkoutId: 'checkout-1', deviceId: 'device-a', branchId: 'branch-a', sku: 'DEMO-CABLE-01', quantity: 2, unitPricePaise: 129900 })).toThrow('rollback failed');
    expect(() => database.prepare('SELECT 1')).toThrow();
    databases.splice(databases.indexOf(database), 1);
  });

  it('rolls back all records if updating the local sequence fails', () => {
    const database = createTestDatabase();
    database.exec("CREATE TRIGGER reject_device_update BEFORE UPDATE ON devices BEGIN SELECT RAISE(ABORT, 'sequence unavailable'); END");

    expect(() => completeSale(database, { checkoutId: 'checkout-1', deviceId: 'device-a', branchId: 'branch-a', sku: 'DEMO-CABLE-01', quantity: 2, unitPricePaise: 129900 })).toThrow('sequence unavailable');
    expect(database.prepare('SELECT quantity FROM inventory').get()).toEqual({ quantity: 10 });
    expect(database.prepare('SELECT COUNT(*) AS count FROM sales').get()).toEqual({ count: 0 });
    expect(database.prepare('SELECT COUNT(*) AS count FROM movements').get()).toEqual({ count: 0 });
    expect(database.prepare('SELECT COUNT(*) AS count FROM outbox').get()).toEqual({ count: 0 });
    expect(database.prepare('SELECT last_sequence FROM devices').get()).toEqual({ last_sequence: 0 });
  });

  it('retains the completed sale and pending operation after reopening the database', () => {
    const directory = mkdtempSync(join(tmpdir(), 'stockroom-spike-'));
    temporaryDirectories.push(directory);
    const filename = join(directory, 'counter.sqlite');
    const database = createTestDatabase(filename);
    const saleId = completeSale(database, { checkoutId: 'checkout-1', deviceId: 'device-a', branchId: 'branch-a', sku: 'DEMO-CABLE-01', quantity: 2, unitPricePaise: 129900 });
    database.close();
    databases.splice(databases.indexOf(database), 1);

    const reopened = new DatabaseSync(filename);
    databases.push(reopened);
    expect(reopened.prepare('SELECT quantity FROM inventory').get()).toEqual({ quantity: 8 });
    expect(reopened.prepare('SELECT id FROM sales').get()).toEqual({ id: saleId });
    expect(reopened.prepare('SELECT sale_id FROM outbox').get()).toEqual({ sale_id: saleId });
  });

  it.each([
    { checkoutId: 'checkout-1', deviceId: 'device-a', branchId: '', sku: 'DEMO-CABLE-01', quantity: 1, unitPricePaise: 100 },
    { checkoutId: 'checkout-1', deviceId: 'device-a', branchId: 'branch-a', sku: '', quantity: 1, unitPricePaise: 100 },
    { checkoutId: 'checkout-1', deviceId: 'device-a', branchId: 'branch-a', sku: 'DEMO-CABLE-01', quantity: 0, unitPricePaise: 100 },
    { checkoutId: 'checkout-1', deviceId: 'device-a', branchId: 'branch-a', sku: 'DEMO-CABLE-01', quantity: 1.5, unitPricePaise: 100 },
    { checkoutId: 'checkout-1', deviceId: 'device-a', branchId: 'branch-a', sku: 'DEMO-CABLE-01', quantity: 1, unitPricePaise: -1 },
    { checkoutId: 'checkout-1', deviceId: 'device-a', branchId: 'branch-a', sku: 'DEMO-CABLE-01', quantity: 2, unitPricePaise: Number.MAX_SAFE_INTEGER },
  ])('rejects invalid sale input without changing stock', request => {
    const database = createTestDatabase();
    expect(() => completeSale(database, request)).toThrow();
    expect(database.prepare('SELECT quantity FROM inventory').get()).toEqual({ quantity: 10 });
    expect(database.prepare('SELECT COUNT(*) AS count FROM outbox').get()).toEqual({ count: 0 });
  });
});