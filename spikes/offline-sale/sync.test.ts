import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { applySyncedSale, type SyncSale } from './sync.js';

const databases: DatabaseSync[] = [];
const sale: SyncSale = {
  operationId: 'operation-1',
  saleId: 'sale-1',
  deviceId: 'device-a',
  branchId: 'branch-a',
  sequence: 1,
  sku: 'DEMO-CABLE-01',
  quantity: 2,
  unitPricePaise: 129900,
};

function createCentralSimulation(): DatabaseSync {
  const database = new DatabaseSync(':memory:');
  databases.push(database);
  database.exec(`
    CREATE TABLE devices (id TEXT PRIMARY KEY, branch_id TEXT NOT NULL, last_sequence INTEGER NOT NULL);
    CREATE TABLE inventory (branch_id TEXT NOT NULL, sku TEXT NOT NULL, quantity INTEGER NOT NULL, PRIMARY KEY (branch_id, sku));
    CREATE TABLE sales (id TEXT PRIMARY KEY, branch_id TEXT NOT NULL, sku TEXT NOT NULL, quantity INTEGER NOT NULL, total_paise INTEGER NOT NULL);
    CREATE TABLE movements (sale_id TEXT PRIMARY KEY, branch_id TEXT NOT NULL, sku TEXT NOT NULL, quantity INTEGER NOT NULL);
    CREATE TABLE applied_operations (id TEXT PRIMARY KEY, payload TEXT NOT NULL);
    INSERT INTO devices VALUES ('device-a', 'branch-a', 0);
    INSERT INTO inventory (branch_id, sku, quantity) VALUES ('branch-a', 'DEMO-CABLE-01', 10);
  `);
  return database;
}

afterEach(() => {
  for (const database of databases.splice(0)) database.close();
});

describe('sync simulation', () => {
  it('applies a sale once and returns a duplicate outcome on replay', () => {
    const database = createCentralSimulation();

    expect(applySyncedSale(database, sale)).toBe('applied');
    expect(applySyncedSale(database, sale)).toBe('duplicate');

    expect(database.prepare('SELECT quantity FROM inventory').get()).toEqual({ quantity: 8 });
    expect(database.prepare('SELECT COUNT(*) AS count FROM sales').get()).toEqual({ count: 1 });
    expect(database.prepare('SELECT COUNT(*) AS count FROM movements').get()).toEqual({ count: 1 });
    expect(database.prepare('SELECT last_sequence FROM devices').get()).toEqual({ last_sequence: 1 });
  });

  it('rejects a sequence gap without changing the balance or recording the operation', () => {
    const database = createCentralSimulation();

    expect(() => applySyncedSale(database, { ...sale, sequence: 2 })).toThrow('sequence');

    expect(database.prepare('SELECT quantity FROM inventory').get()).toEqual({ quantity: 10 });
    expect(database.prepare('SELECT COUNT(*) AS count FROM applied_operations').get()).toEqual({ count: 0 });
  });

  it('applies two operations in order after an out-of-order attempt', () => {
    const database = createCentralSimulation();
    const second = { ...sale, operationId: 'operation-2', saleId: 'sale-2', sequence: 2 };

    expect(() => applySyncedSale(database, second)).toThrow('sequence');
    expect(applySyncedSale(database, sale)).toBe('applied');
    expect(applySyncedSale(database, second)).toBe('applied');
    expect(applySyncedSale(database, sale)).toBe('duplicate');
    expect(database.prepare('SELECT quantity FROM inventory').get()).toEqual({ quantity: 6 });
    expect(database.prepare('SELECT COUNT(*) AS count FROM sales').get()).toEqual({ count: 2 });
    expect(database.prepare('SELECT last_sequence FROM devices').get()).toEqual({ last_sequence: 2 });
  });

  it('rejects a reused operation ID with different data', () => {
    const database = createCentralSimulation();
    applySyncedSale(database, sale);

    expect(() => applySyncedSale(database, { ...sale, quantity: 3 })).toThrow('operation');
    expect(database.prepare('SELECT quantity FROM inventory').get()).toEqual({ quantity: 8 });
  });

  it('rejects a device acting on another branch', () => {
    const database = createCentralSimulation();

    expect(() => applySyncedSale(database, { ...sale, branchId: 'branch-b' })).toThrow('branch');
    expect(database.prepare('SELECT COUNT(*) AS count FROM sales').get()).toEqual({ count: 0 });
  });

  it('preserves the original error when SQLite rolls back during sync', () => {
    const database = createCentralSimulation();
    database.exec("CREATE TRIGGER rollback_operation BEFORE INSERT ON applied_operations BEGIN SELECT RAISE(ROLLBACK, 'sync rolled back'); END");

    expect(() => applySyncedSale(database, sale)).toThrow('sync rolled back');
    expect(database.prepare('SELECT quantity FROM inventory').get()).toEqual({ quantity: 10 });
    expect(database.prepare('SELECT COUNT(*) AS count FROM sales').get()).toEqual({ count: 0 });
  });

  it('closes the connection if sync rollback fails', () => {
    const database = createCentralSimulation();
    database.exec("CREATE TRIGGER reject_operation BEFORE INSERT ON applied_operations BEGIN SELECT RAISE(ABORT, 'sync unavailable'); END");
    const execute = database.exec.bind(database);
    vi.spyOn(database, 'exec').mockImplementation(sql => {
      if (sql === 'ROLLBACK') throw new Error('rollback failed');
      execute(sql);
    });

    expect(() => applySyncedSale(database, sale)).toThrow('rollback failed');
    expect(() => database.prepare('SELECT 1')).toThrow();
    databases.splice(databases.indexOf(database), 1);
  });

  it('rolls back central records if updating the sequence fails', () => {
    const database = createCentralSimulation();
    database.exec("CREATE TRIGGER reject_device_update BEFORE UPDATE ON devices BEGIN SELECT RAISE(ABORT, 'sequence unavailable'); END");

    expect(() => applySyncedSale(database, sale)).toThrow('sequence unavailable');
    expect(database.prepare('SELECT quantity FROM inventory').get()).toEqual({ quantity: 10 });
    expect(database.prepare('SELECT COUNT(*) AS count FROM sales').get()).toEqual({ count: 0 });
    expect(database.prepare('SELECT COUNT(*) AS count FROM movements').get()).toEqual({ count: 0 });
    expect(database.prepare('SELECT COUNT(*) AS count FROM applied_operations').get()).toEqual({ count: 0 });
    expect(database.prepare('SELECT last_sequence FROM devices').get()).toEqual({ last_sequence: 0 });
  });
});