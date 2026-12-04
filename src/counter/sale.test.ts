import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CounterDatabase } from './sqlite.js';
import { afterEach, describe, expect, it } from 'vitest';
import { OFFLINE_SESSION_MS, can, type Actor } from '../domain/permissions.js';
import { MIGRATIONS, openCounterDatabase } from './database.js';
import { completeSale } from './sale.js';

const NOW = Date.parse('2026-11-28T10:00:00Z');
const cashier: Actor = { userId: 'user-cashier-a', grants: [{ branchId: 'branch-a', role: 'cashier' }], authenticatedAt: NOW - 60_000 };
const UPI = { method: 'upi' } as const;
const open: CounterDatabase[] = [];
const dirs: string[] = [];
const actorWithRole = (role: string): Actor => ({
  ...cashier,
  grants: [{ branchId: 'branch-a', role } as unknown as Actor['grants'][number]],
});

function seeded(path = ':memory:'): CounterDatabase {
  const database = openCounterDatabase(path);
  open.push(database);
  database.exec(`
    INSERT INTO devices (id, branch_id, branch_code) VALUES ('device-a', 'branch-a', 'A');
    INSERT INTO products (sku, name, price_paise, price_version, active, hsn_code, gst_rate_bp) VALUES
      ('DEMO-CABLE-01', 'Demo USB-C cable', 29900, 1, 1, '8544', 1800), ('DEMO-CASE-01', 'Demo phone case', 49900, 1, 1, '3926', 1800);
    INSERT INTO inventory (branch_id, sku, quantity) VALUES ('branch-a', 'DEMO-CABLE-01', 10), ('branch-a', 'DEMO-CASE-01', 1);
  `);
  return database;
}

const count = (database: CounterDatabase, table: string) => Number(database.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n);
const stock = (database: CounterDatabase, sku: string) => Number(database.prepare('SELECT quantity FROM inventory WHERE sku = ?').get(sku)!.quantity);
const noEffects = (database: CounterDatabase) => ['sales', 'sale_lines', 'movements', 'audit_events', 'outbox'].forEach(t => expect(count(database, t)).toBe(0));

afterEach(() => {
  open.splice(0).forEach(database => database.isOpen && database.close());
  dirs.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true }));
});

describe('permissions', () => {
  it('applies the approved role matrix and 24-hour offline limit', () => {
    expect(can(cashier, 'sale.create', 'branch-a', NOW)).toBe(true);
    expect(can(cashier, 'sale.create', 'branch-b', NOW)).toBe(false);
    expect(can(cashier, 'stock.adjust', 'branch-a', NOW)).toBe(false);
    expect(can({ ...cashier, grants: [{ branchId: 'branch-a', role: 'technician' }] }, 'sale.create', 'branch-a', NOW)).toBe(false);
    expect(can(cashier, 'sale.create', 'branch-a', cashier.authenticatedAt + OFFLINE_SESSION_MS)).toBe(false);
    expect(can(cashier, 'sale.create', 'branch-a', cashier.authenticatedAt - 1)).toBe(false);
    expect(can({ ...cashier, testMode: true }, 'sale.create', 'branch-a', cashier.authenticatedAt + 30 * OFFLINE_SESSION_MS)).toBe(true);
    expect(can({ ...cashier, testMode: true }, 'sale.create', 'branch-a', cashier.authenticatedAt - 1)).toBe(false);
    expect(can({ ...cashier, grants: [{ branchId: 'branch-a', role: 'toString' as never }] }, 'sale.create', 'branch-a', NOW)).toBe(false);
  });

  it('recognizes the owner-confirmed operational roles with least-privilege grants', () => {
    expect(can(actorWithRole('inventory_lead'), 'stock.receive', 'branch-a', NOW)).toBe(true);
    expect(can(actorWithRole('inventory_lead'), 'purchase.grn.spot', 'branch-a', NOW)).toBe(false);
    expect(can(actorWithRole('store_manager'), 'purchase.grn.spot', 'branch-a', NOW)).toBe(true);
    expect(can(actorWithRole('inventory_staff'), 'stock.receive', 'branch-a', NOW)).toBe(false);
    expect(can(actorWithRole('store_manager'), 'sale.return', 'branch-a', NOW)).toBe(true);
    expect(can(actorWithRole('cashier'), 'sale.return', 'branch-a', NOW)).toBe(false);
    expect(can(actorWithRole('accountant'), 'stock.value', 'branch-a', NOW)).toBe(true);
    expect(can(actorWithRole('accountant'), 'stock.receive', 'branch-a', NOW)).toBe(false);
    expect(can(actorWithRole('catalog_admin'), 'product.edit', 'branch-a', NOW)).toBe(true);
    expect(can(actorWithRole('technician'), 'stock.adjust', 'branch-a', NOW)).toBe(false);
  });
});

describe('counter sale', () => {
  it('commits sale, line snapshots, stock, movements, audit and outbox together using catalog prices', () => {
    const database = seeded();
    const { saleId, totalPaise, changePaise } = completeSale(database, cashier, { checkoutId: 'c-1', branchId: 'branch-a', lines: [{ sku: 'DEMO-CABLE-01', quantity: 2 }, { sku: 'DEMO-CASE-01', quantity: 1 }], payment: { method: 'cash', tenderedPaise: 130000 } }, NOW);
    // 2 × ₹299 + ₹499 = ₹1,097 taxable; 18% GST per line → ₹705.64 + ₹588.82.
    expect([totalPaise, changePaise]).toEqual([129446, 554]);

    expect(database.prepare('SELECT total_paise, user_id, invoice_number FROM sales WHERE id = ?').get(saleId)).toEqual({ total_paise: 129446, user_id: 'user-cashier-a', invoice_number: 'A/2026-27/0001' });
    expect(database.prepare('SELECT hsn_code, taxable_paise, cgst_paise, sgst_paise FROM sale_lines WHERE line_no = 1').get())
      .toEqual({ hsn_code: '8544', taxable_paise: 59800, cgst_paise: 5382, sgst_paise: 5382 });
    expect(stock(database, 'DEMO-CABLE-01')).toBe(8);
    expect(stock(database, 'DEMO-CASE-01')).toBe(0);
    expect(count(database, 'sale_lines')).toBe(2);
    expect(count(database, 'movements')).toBe(2);
    expect(count(database, 'audit_events')).toBe(1);
    const outbox = database.prepare('SELECT sequence, payload FROM outbox').all();
    expect(outbox).toHaveLength(1);
    expect(outbox[0]!.sequence).toBe(1);
    expect(JSON.parse(String(outbox[0]!.payload))).toMatchObject({ type: 'sale.completed', saleId, sequence: 1, invoiceNumber: 'A/2026-27/0001', totalPaise: 129446, payment: { method: 'cash', tenderedPaise: 130000, changePaise: 554 } });
  });

  it('returns the original sale on retry and rejects a conflicting reuse of the checkout ID', () => {
    const database = seeded();
    const request = { checkoutId: 'c-1', branchId: 'branch-a', lines: [{ sku: 'DEMO-CABLE-01', quantity: 2 }], payment: UPI };
    const first = completeSale(database, cashier, request, NOW);
    expect(completeSale(database, cashier, request, NOW)).toEqual(first);
    expect(stock(database, 'DEMO-CABLE-01')).toBe(8);
    expect(count(database, 'outbox')).toBe(1);
    expect(() => completeSale(database, cashier, { ...request, lines: [{ sku: 'DEMO-CABLE-01', quantity: 3 }], payment: UPI }, NOW)).toThrow('Conflicting checkout ID');
    expect(() => completeSale(database, cashier, { ...request, payment: { method: 'card' } }, NOW)).toThrow('Conflicting checkout ID');
  });

  it('rolls back every line when one line lacks stock', () => {
    const database = seeded();
    expect(() => completeSale(database, cashier, { checkoutId: 'c-1', branchId: 'branch-a', lines: [{ sku: 'DEMO-CABLE-01', quantity: 2 }, { sku: 'DEMO-CASE-01', quantity: 2 }], payment: UPI }, NOW))
      .toThrow('Insufficient stock for DEMO-CASE-01');
    expect(stock(database, 'DEMO-CABLE-01')).toBe(10);
    noEffects(database);
    expect(database.isTransaction).toBe(false);
  });

  it.each([
    ['wrong branch grant', { ...cashier, grants: [{ branchId: 'branch-b', role: 'cashier' as const }] }],
    ['technician (not approved to sell)', { ...cashier, grants: [{ branchId: 'branch-a', role: 'technician' as const }] }],
    ['expired offline session', { ...cashier, authenticatedAt: NOW - OFFLINE_SESSION_MS }],
  ])('denies %s with no writes', (_label, actor) => {
    const database = seeded();
    expect(() => completeSale(database, actor, { checkoutId: 'c-1', branchId: 'branch-a', lines: [{ sku: 'DEMO-CABLE-01', quantity: 1 }], payment: UPI }, NOW)).toThrow('Not authorized');
    expect(stock(database, 'DEMO-CABLE-01')).toBe(10);
    noEffects(database);
  });

  it.each([
    [{ checkoutId: 'c', branchId: 'branch-a', lines: [], payment: UPI }],
    [{ checkoutId: 'c', branchId: 'branch-a', lines: [{ sku: 'DEMO-CABLE-01', quantity: 1.5 }], payment: UPI }],
    [{ checkoutId: 'c', branchId: 'branch-a', lines: [{ sku: 'DEMO-CABLE-01', quantity: 1 }, { sku: 'DEMO-CABLE-01', quantity: 1 }], payment: UPI }],
    [{ checkoutId: ' ', branchId: 'branch-a', lines: [{ sku: 'DEMO-CABLE-01', quantity: 1 }], payment: UPI }],
    [{ checkoutId: 'c', branchId: 'branch-a', lines: [{ sku: 'DEMO-CABLE-01', quantity: 1 }] }],
    [{ checkoutId: 'c', branchId: 'branch-a', lines: [{ sku: 'DEMO-CABLE-01', quantity: 1 }], payment: { method: 'cheque' } }],
    [{ checkoutId: 'c', branchId: 'branch-a', lines: [{ sku: 'DEMO-CABLE-01', quantity: 1 }], payment: { method: 'cash' } }],
    [{ checkoutId: 'c', branchId: 'branch-a', lines: [{ sku: 'DEMO-CABLE-01', quantity: 1 }], payment: { method: 'upi', tenderedPaise: 100 } }],
    [{ checkoutId: 'c', branchId: 'branch-a', lines: [{ sku: 'DEMO-CABLE-01', quantity: 1 }], payment: { method: 'cash', tenderedPaise: 29899 } }],
  ])('rejects malformed request %#', request => {
    const database = seeded();
    expect(() => completeSale(database, cashier, request as never, NOW)).toThrow();
    expect(stock(database, 'DEMO-CABLE-01')).toBe(10);
    noEffects(database);
  });

  it('refuses a sale when the clock is moved back to stretch the offline session', () => {
    const database = seeded();
    completeSale(database, cashier, { checkoutId: 'c-1', branchId: 'branch-a', lines: [{ sku: 'DEMO-CABLE-01', quantity: 1 }], payment: UPI }, NOW);
    expect(() => completeSale(database, cashier, { checkoutId: 'c-2', branchId: 'branch-a', lines: [{ sku: 'DEMO-CABLE-01', quantity: 1 }], payment: UPI }, NOW - 60_000))
      .toThrow('clock is behind');
    expect(stock(database, 'DEMO-CABLE-01')).toBe(9);
  });

  it('numbers invoices consecutively per branch and financial year, with no gap after a failed sale', () => {
    const database = seeded();
    const sell = (id: string, quantity: number, now = NOW) => completeSale(database, cashier, { checkoutId: id, branchId: 'branch-a', lines: [{ sku: 'DEMO-CABLE-01', quantity }], payment: UPI }, now);
    expect(sell('c-1', 1).invoiceNumber).toBe('A/2026-27/0001');
    expect(() => sell('c-2', 99)).toThrow('Insufficient stock');
    expect(sell('c-3', 1).invoiceNumber).toBe('A/2026-27/0002');
    expect(sell('c-1', 1).invoiceNumber).toBe('A/2026-27/0001'); // retry keeps its number
    const april = Date.parse('2027-04-01T03:30:00Z');
    expect(completeSale(database, { ...cashier, authenticatedAt: april - 60_000 }, { checkoutId: 'c-4', branchId: 'branch-a', lines: [{ sku: 'DEMO-CABLE-01', quantity: 1 }], payment: UPI }, april).invoiceNumber)
      .toBe('A/2027-28/0001');
  });

  it('applies a line discount before GST and records it', () => {
    const database = seeded();
    const manager = actorWithRole('store_manager');
    const result = completeSale(database, manager, { checkoutId: 'c-1', branchId: 'branch-a', lines: [{ sku: 'DEMO-CABLE-01', quantity: 2, discountPaise: 1800 }], payment: UPI }, NOW);
    expect(result.totalPaise).toBe(68440); // (₹598 − ₹18) × 1.18
    expect(database.prepare('SELECT discount_paise FROM sale_lines').get()).toEqual({ discount_paise: 1800 });
    expect(() => completeSale(database, cashier, { checkoutId: 'c-2', branchId: 'branch-a', lines: [{ sku: 'DEMO-CABLE-01', quantity: 1, discountPaise: 1 }], payment: UPI }, NOW))
      .toThrow('Not authorized to give discounts');
    expect(() => completeSale(database, manager, { checkoutId: 'c-2', branchId: 'branch-a', lines: [{ sku: 'DEMO-CABLE-01', quantity: 1, discountPaise: 3000 }], payment: UPI }, NOW))
      .toThrow('Discount exceeds role limit');
  });

  it('refuses products without a GST rate and counters without an invoice series', () => {
    const database = seeded();
    database.exec("UPDATE products SET gst_rate_bp = NULL WHERE sku = 'DEMO-CASE-01'; UPDATE products SET hsn_code = NULL WHERE sku = 'DEMO-CABLE-01'");
    expect(() => completeSale(database, cashier, { checkoutId: 'c-1', branchId: 'branch-a', lines: [{ sku: 'DEMO-CASE-01', quantity: 1 }], payment: UPI }, NOW)).toThrow('no GST rate or HSN');
    expect(() => completeSale(database, cashier, { checkoutId: 'c-1', branchId: 'branch-a', lines: [{ sku: 'DEMO-CABLE-01', quantity: 1 }], payment: UPI }, NOW)).toThrow('no GST rate or HSN');
    database.exec("UPDATE products SET hsn_code = '8544' WHERE sku = 'DEMO-CABLE-01'");
    database.exec('UPDATE devices SET branch_code = NULL');
    expect(() => completeSale(database, cashier, { checkoutId: 'c-2', branchId: 'branch-a', lines: [{ sku: 'DEMO-CABLE-01', quantity: 1 }], payment: UPI }, NOW)).toThrow('no invoice series');
    noEffects(database);
  });

  it('keeps the ledger append-only', () => {
    const database = seeded();
    completeSale(database, cashier, { checkoutId: 'c-1', branchId: 'branch-a', lines: [{ sku: 'DEMO-CABLE-01', quantity: 1 }], payment: UPI }, NOW);
    expect(() => database.exec('DELETE FROM movements')).toThrow('append-only');
    expect(() => database.exec('UPDATE sales SET total_paise = 0')).toThrow('append-only');
  });
});

describe('counter database migrations', () => {
  it('persists committed sales across reopen and records the schema version', () => {
    const dir = mkdtempSync(join(tmpdir(), 'counter-'));
    dirs.push(dir);
    const path = join(dir, 'counter.db');
    const database = seeded(path);
    completeSale(database, cashier, { checkoutId: 'c-1', branchId: 'branch-a', lines: [{ sku: 'DEMO-CABLE-01', quantity: 2 }], payment: UPI }, NOW);
    database.close();

    const reopened = openCounterDatabase(path);
    open.push(reopened);
    expect(Number(reopened.prepare('PRAGMA user_version').get()!.user_version)).toBe(MIGRATIONS.length);
    expect(stock(reopened, 'DEMO-CABLE-01')).toBe(8);
    expect(count(reopened, 'outbox')).toBe(1);
  });

  it('upgrades a version-1 database with existing sales without losing them', () => {
    const dir = mkdtempSync(join(tmpdir(), 'counter-'));
    dirs.push(dir);
    const path = join(dir, 'counter.db');
    const v1 = new CounterDatabase(path);
    v1.exec(`${MIGRATIONS[0]} PRAGMA user_version = 1;
      INSERT INTO devices (id, branch_id) VALUES ('device-a', 'branch-a');
      INSERT INTO sales (id, checkout_id, request_key, branch_id, device_id, user_id, total_paise, created_at, payment_method, tendered_paise, change_paise)
        VALUES ('old-sale', 'c-old', 'k', 'branch-a', 'device-a', 'u', 100, '2026-11-01', 'upi', NULL, 0);`);
    v1.close();

    const upgraded = openCounterDatabase(path);
    open.push(upgraded);
    expect(Number(upgraded.prepare('PRAGMA user_version').get()!.user_version)).toBe(MIGRATIONS.length);
    expect(upgraded.prepare('SELECT id, invoice_number FROM sales').all()).toEqual([{ id: 'old-sale', invoice_number: null }]);
    expect(() => upgraded.exec("UPDATE sales SET invoice_number = 'X'")).toThrow('append-only');
  });

  it('refuses to open a database from a newer app version', () => {
    const dir = mkdtempSync(join(tmpdir(), 'counter-'));
    dirs.push(dir);
    const path = join(dir, 'counter.db');
    const database = openCounterDatabase(path);
    database.exec(`PRAGMA user_version = ${MIGRATIONS.length + 1}`);
    database.close();
    expect(() => openCounterDatabase(path)).toThrow('newer than this app supports');
  });
});
