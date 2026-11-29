import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { LoggerService } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Actor } from '../domain/permissions.js';
import { openCounterDatabase } from '../counter/database.js';
import { DEV_IMEIS } from '../counter/dev-seed.js';
import { completeSale } from '../counter/sale.js';
import { addProduct, adjustStock, editProduct, linkBarcode, receiveStock } from '../counter/stock.js';
import { checkBalances } from './apply.js';
import { listOpenIssues, pushOperations, resolveIssue, type SyncDatabase } from './sync.js';
import { openTestDatabase } from './test-database.js';

const NOW = Date.parse('2026-11-28T10:00:00Z');
const owner: Actor = { userId: 'user-owner-a', grants: [{ branchId: 'branch-a', role: 'owner' }], authenticatedAt: NOW - 60_000 };
type Operation = Record<string, unknown> & { operationId: string; sequence: number; type: string };
const flags: string[][] = [];
const logger: LoggerService = { log() {}, error() {}, warn: (message: unknown, fields?: { causes?: string[] }) => { if (message === 'sync.operation_flagged') flags.push(fields!.causes!); } };

let db: SyncDatabase;
let closeDb: () => Promise<void>;
let counter: DatabaseSync;
let pushed = 0;

/** Sends everything the counter has queued since the last call. */
async function sync(): Promise<string[]> {
  const operations = counter.prepare('SELECT payload FROM outbox WHERE sequence > ? ORDER BY sequence').all(pushed).map(row => JSON.parse(String(row.payload)) as Operation);
  pushed += operations.length;
  return push(operations);
}
async function push(operations: Operation[]): Promise<string[]> {
  const result = await pushOperations(db, { deviceId: 'device-a', secret: 'secret-a', operations, now: new Date(NOW), logger, requestId: randomUUID() });
  return result.results.map(entry => entry.outcome);
}
/** A crafted next operation: the counter would never send it, but a buggy or restored one might. */
function crafted(base: Operation, changes: Record<string, unknown>): Operation {
  pushed += 1;
  return { ...base, ...changes, operationId: randomUUID(), sequence: pushed };
}
const lastOperation = (type: string) => JSON.parse(String(counter.prepare('SELECT payload FROM outbox WHERE type = ? ORDER BY sequence DESC LIMIT 1').get(type)!.payload)) as Operation;
const rows = async <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows;
const counterStock = () => Object.fromEntries(counter.prepare('SELECT sku, quantity FROM inventory ORDER BY sku').all().map(row => [String(row.sku), Number(row.quantity)]));
const centralStock = async () => Object.fromEntries((await rows<{ sku: string; quantity: number }>("SELECT sku, quantity FROM inventory_balance WHERE branch_id = 'branch-a' ORDER BY sku")).map(row => [row.sku, row.quantity]));
const issueCauses = async () => (await listOpenIssues(db)).map(issue => [issue.kind, issue.cause]);

beforeEach(async () => {
  flags.length = 0;
  pushed = 0;
  ({ db, close: closeDb } = await openTestDatabase(logger));
  await db.query("INSERT INTO device (id, branch_id, secret_hash) VALUES ('device-a', 'branch-a', $1)", [createHash('sha256').update('secret-a').digest()]);
  counter = openCounterDatabase(':memory:');
  counter.exec("INSERT INTO devices (id, branch_id, branch_code) VALUES ('device-a', 'branch-a', 'A')");
});

afterEach(async () => {
  counter.close();
  await closeDb();
});

/** A counter day built only through real counter operations: catalog, delivery with phones, corrections, a price edit and sales. */
function counterDay() {
  const cable = addProduct(counter, owner, { requestId: 'p-cable', name: 'Demo cable', pricePaise: 29900, gstRateBp: 1800, hsnCode: '8544', barcode: '2000001000021', openingQuantity: 10, costPaise: 12000 }, NOW).sku;
  const phone = addProduct(counter, owner, { requestId: 'p-phone', name: 'Demo phone', pricePaise: 1299900, gstRateBp: 1800, hsnCode: '8517', openingQuantity: 0, serialTracked: true, imeisPerUnit: 2 }, NOW).sku;
  linkBarcode(counter, owner, { sku: cable, barcode: '2000001000038' }, NOW);
  receiveStock(counter, owner, { requestId: 'r-1', reference: 'SUP-1', lines: [
    { sku: cable, quantity: 5, unitCostPaise: 11000 },
    { sku: phone, quantity: 2, unitCostPaise: 1000000, units: [{ imei: DEV_IMEIS[0], imei2: DEV_IMEIS[1] }, { imei: DEV_IMEIS[2], imei2: DEV_IMEIS[3] }] },
  ] }, NOW);
  adjustStock(counter, owner, { requestId: 'a-1', sku: cable, quantity: -2, reason: 'damaged' }, NOW);
  adjustStock(counter, owner, { requestId: 'a-2', sku: phone, quantity: -1, reason: 'damaged', removeImeis: [DEV_IMEIS[2]] }, NOW);
  editProduct(counter, owner, { requestId: 'e-1', sku: cable, name: 'Demo cable 1 m', pricePaise: 31900, gstRateBp: 1800, hsnCode: '8544', serialTracked: false, barcodes: ['2000001000021'] }, NOW);
  completeSale(counter, owner, { checkoutId: 's-1', branchId: 'branch-a', lines: [{ sku: cable, quantity: 3, priceVersion: 2 }, { sku: phone, quantity: 1, imeis: [DEV_IMEIS[1]] }], payment: { method: 'upi' } }, NOW);
  return { cable, phone };
}

describe('every counter operation type (slice 3)', () => {
  it('applies a full counter day and ends with the same stock as the counter', async () => {
    const { cable, phone } = counterDay();

    const outcomes = await sync();

    expect(outcomes).toEqual(Array(8).fill('applied'));
    expect(await issueCauses()).toEqual([]);
    expect(await centralStock()).toEqual(counterStock());
    expect(await centralStock()).toEqual({ [cable]: 10, [phone]: 0 });
    expect(await checkBalances(db)).toEqual([]);
    expect(await rows("SELECT imei, status FROM serial_unit ORDER BY imei")).toEqual([{ imei: DEV_IMEIS[0], status: 'sold' }, { imei: DEV_IMEIS[2], status: 'removed' }]);
    expect(await rows('SELECT code, sku FROM product_barcode ORDER BY code')).toEqual([{ code: '2000001000021', sku: cable }]);
    expect(await rows('SELECT sku, name, price_version FROM product ORDER BY sku')).toEqual([{ sku: cable, name: 'Demo cable 1 m', price_version: 2 }, { sku: phone, name: 'Demo phone', price_version: 1 }]);
    expect(await rows('SELECT price_version, price_paise::int AS price FROM product_version WHERE sku = $1 ORDER BY created_at, price_version', [cable])).toEqual([{ price_version: 1, price: 29900 }, { price_version: 2, price: 31900 }]);
    expect(await rows('SELECT reason, quantity FROM inventory_movement WHERE sku = $1 ORDER BY created_at, reason', [cable])).toEqual(expect.arrayContaining([
      { reason: 'opening', quantity: 10 }, { reason: 'receive', quantity: 5 }, { reason: 'adjustment', quantity: -2 }, { reason: 'sale', quantity: -3 },
    ]));
  });

  it('reports a live balance that no longer matches the ledger, without changing it', async () => {
    const { cable } = counterDay();
    await sync();
    await db.query("UPDATE inventory_balance SET quantity = 99 WHERE sku = $1", [cable]);

    expect(await checkBalances(db)).toEqual([{ branchId: 'branch-a', sku: cable, live: 99, rebuilt: 10 }]);
    expect((await centralStock())[cable]).toBe(99);
  });
});

describe('business anomalies are recorded and flagged, never refused (D1)', () => {
  it('flags a sale of a product the server never saw (seeded directly on the counter) and keeps going', async () => {
    counter.exec(`INSERT INTO products (sku, name, price_paise, price_version, active, hsn_code, gst_rate_bp) VALUES ('DEMO-CABLE-01', 'Seeded cable', 29900, 1, 1, '8544', 1800);
      INSERT INTO inventory (branch_id, sku, quantity) VALUES ('branch-a', 'DEMO-CABLE-01', 5);`);
    completeSale(counter, owner, { checkoutId: 's-0', branchId: 'branch-a', lines: [{ sku: 'DEMO-CABLE-01', quantity: 2 }], payment: { method: 'cash', tenderedPaise: 100000 } }, NOW);
    counterDay();

    const outcomes = await sync();

    expect(outcomes[0]).toBe('flagged');
    expect(outcomes.slice(1).every(outcome => outcome === 'applied')).toBe(true);
    expect(flags).toEqual([['unknown_product', 'negative_stock']]);
    expect((await issueCauses()).sort()).toEqual([['anomaly', 'negative_stock'], ['anomaly', 'unknown_product']]);
    expect((await rows<{ last_sequence: number }>("SELECT last_sequence FROM device"))[0]!.last_sequence).toBe(9);
  });

  it.each([
    ['duplicate_imei', (op: Operation) => crafted(op, { receiptId: 'r-2' })],
    ['duplicate_document', (op: Operation) => crafted(op, {})],
  ])('flags a second delivery that is a %s, without double-counting', async (cause, make) => {
    counterDay();
    await sync();
    const before = await centralStock();

    expect(await push([make(lastOperation('stock.received'))])).toEqual(['flagged']);
    expect((await issueCauses()).map(([, found]) => found)).toContain(cause);
    if (cause === 'duplicate_document') expect(await centralStock()).toEqual(before);
    expect(await checkBalances(db)).toEqual([]);
  });

  it('flags a barcode already used by another product, a price version the server does not have, and a correction below zero', async () => {
    const { cable, phone } = counterDay();
    await sync();

    expect(await push([crafted(lastOperation('barcode.linked'), { sku: phone, barcode: '2000001000021' })])).toEqual(['flagged']);
    const sale = lastOperation('sale.completed');
    expect(await push([crafted(sale, { saleId: randomUUID(), invoiceNumber: 'A/2026-27/9999', lines: [{ ...(sale.lines as object[])[0], priceVersion: 1 }], totalPaise: (sale.lines as { amountPaise: number }[])[0]!.amountPaise })])).toEqual(['flagged']);
    expect(await push([crafted(lastOperation('stock.adjusted'), { adjustmentId: 'a-9', sku: cable, quantity: -50, removeImeis: null, costPaise: null })])).toEqual(['flagged']);

    expect((await issueCauses()).map(([, cause]) => cause)).toEqual(['barcode_conflict', 'price_version_mismatch', 'negative_stock']);
    expect((await rows<{ sku: string }>("SELECT sku FROM product_barcode WHERE code = '2000001000021'"))[0]!.sku).toBe(cable);
    expect(await checkBalances(db)).toEqual([]);
  });

  it('records a product first seen in an edit, from the edit itself', async () => {
    counter.exec("INSERT INTO products (sku, name, price_paise, price_version, active, hsn_code, gst_rate_bp) VALUES ('DEMO-CASE-01', 'Seeded case', 49900, 1, 1, '3926', 1800)");
    editProduct(counter, owner, { requestId: 'e-1', sku: 'DEMO-CASE-01', name: 'Seeded case', pricePaise: 54900, gstRateBp: 1800, hsnCode: '3926', serialTracked: false, barcodes: [] }, NOW);

    expect(await sync()).toEqual(['flagged']);
    expect(await rows('SELECT sku, price_version FROM product')).toEqual([{ sku: 'DEMO-CASE-01', price_version: 2 }]);
  });
});

describe('reconciliation: resuming a paused counter', () => {
  it('lists the issue, records who resolved it and why, and lets the held operation through', async () => {
    counterDay();
    const operations = counter.prepare('SELECT payload FROM outbox ORDER BY sequence').all().map(row => JSON.parse(String(row.payload)) as Operation);
    expect(await push([operations[0]!, operations[2]!])).toEqual(['applied', 'paused']);
    const [issue] = await listOpenIssues(db);
    expect(issue).toMatchObject({ kind: 'integrity', cause: 'sequence_gap', sequence: 3 });

    await expect(resolveIssue(db, issue!.id, { by: ' ', reason: 'x', now: new Date(NOW) })).rejects.toThrow('who is resolving');
    expect(await resolveIssue(db, issue!.id, { by: 'Owner', reason: 'Counter resent out of order during testing', now: new Date(NOW) })).toEqual({ deviceId: 'device-a', resumed: true });
    await expect(resolveIssue(db, issue!.id, { by: 'Owner', reason: 'again', now: new Date(NOW) })).rejects.toThrow('already resolved');

    expect(await push(operations)).toEqual(Array(8).fill('applied'));
    expect(await listOpenIssues(db)).toEqual([]);
    expect(await rows('SELECT status, resolved_by, resolution FROM sync_issue')).toEqual([{ status: 'resolved', resolved_by: 'Owner', resolution: 'Counter resent out of order during testing' }]);
  });

  it('closes an anomaly without touching the queue', async () => {
    counter.exec("INSERT INTO products (sku, name, price_paise, price_version, active, hsn_code, gst_rate_bp) VALUES ('DEMO-CASE-01', 'Seeded case', 49900, 1, 1, '3926', 1800)");
    editProduct(counter, owner, { requestId: 'e-1', sku: 'DEMO-CASE-01', name: 'Seeded case', pricePaise: 54900, gstRateBp: 1800, hsnCode: '3926', serialTracked: false, barcodes: [] }, NOW);
    await sync();
    const [issue] = await listOpenIssues(db);

    expect(await resolveIssue(db, issue!.id, { by: 'Owner', reason: 'Seeded test product', now: new Date(NOW) })).toEqual({ deviceId: 'device-a', resumed: false });
  });
});
