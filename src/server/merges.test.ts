import type { LoggerService } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { decideMerge, listMergeSuggestions, listProducts } from './products.js';
import type { SyncDatabase } from './sync.js';
import { openTestDatabase } from './test-database.js';

const NOW = new Date('2026-11-30T12:00:00Z');
const OWNER = '00000000-0000-0000-0000-0000000000aa';
const logger: LoggerService = { log() {}, warn() {}, error() {} };
let db: SyncDatabase;
let closeDb: () => Promise<void>;

async function product(branchId: string, sku: string, name: string, barcodes: string[], tracked = false) {
  await db.query(`INSERT INTO product (branch_id, sku, name, price_paise, gst_rate_bp, hsn_code, price_version, serial_tracked, imeis_per_unit, created_at, updated_at)
    VALUES ($1, $2, $3, 29900, 1800, '8544', 1, $4, NULL, $5, $5)`, [branchId, sku, name, tracked, NOW]);
  for (const code of barcodes) await db.query('INSERT INTO product_barcode (branch_id, code, sku, linked_at) VALUES ($1, $2, $3, $4)', [branchId, code, sku, NOW]);
}
const pairs = async () => (await listMergeSuggestions(db)).map(s => [s.barcode, `${s.a.branchId}/${s.a.sku}`, `${s.b.branchId}/${s.b.sku}`]);
const decide = (a: [string, string], b: [string, string], decision: 'merged' | 'dismissed') =>
  decideMerge(db, { a: { branchId: a[0], sku: a[1] }, b: { branchId: b[0], sku: b[1] }, decision, ownerId: OWNER, now: NOW });

beforeEach(async () => {
  ({ db, close: closeDb } = await openTestDatabase(logger));
});
afterEach(async () => {
  await closeDb();
});

describe('merge suggestions (D7)', () => {
  it('suggests the same boxed product at both branches, once per pair, and nothing else', async () => {
    await product('branch-a', 'A-000001', 'USB-C cable', ['2000001000021', '2000001000038']);
    await product('branch-b', 'B-000004', 'Type-C cable 1m', ['2000001000021', '2000001000038']);
    await product('branch-b', 'B-000005', 'Charger', ['2000001000045']);

    expect(await pairs()).toEqual([['2000001000021', 'branch-a/A-000001', 'branch-b/B-000004']]);
    expect((await listMergeSuggestions(db))[0]!.b).toMatchObject({ name: 'Type-C cable 1m', pricePaise: 29900, stock: 0, serialTracked: false });
  });

  it('links the pair when the owner confirms, showing each side its partner, and stops suggesting it', async () => {
    await product('branch-a', 'A-000001', 'USB-C cable', ['2000001000021']);
    await product('branch-b', 'B-000004', 'Type-C cable 1m', ['2000001000021']);

    const { groupId } = await decide(['branch-b', 'B-000004'], ['branch-a', 'A-000001'], 'merged');

    expect(groupId).toMatch(/^[0-9a-f-]{36}$/);
    expect(await pairs()).toEqual([]);
    expect((await listProducts(db, 'branch-a'))[0]!.linkedWith).toEqual([{ branchId: 'branch-b', sku: 'B-000004', name: 'Type-C cable 1m' }]);
    expect((await listProducts(db, 'branch-b'))[0]!.linkedWith).toEqual([{ branchId: 'branch-a', sku: 'A-000001', name: 'USB-C cable' }]);
    await expect(decide(['branch-a', 'A-000001'], ['branch-b', 'B-000004'], 'dismissed')).rejects.toThrow('already decided');
  });

  it('remembers "not the same" so the pair is not suggested again', async () => {
    await product('branch-a', 'A-000001', 'Case (red)', ['2000001000052']);
    await product('branch-b', 'B-000001', 'Case (blue)', ['2000001000052']);

    expect(await decide(['branch-a', 'A-000001'], ['branch-b', 'B-000001'], 'dismissed')).toEqual({ groupId: null });
    expect(await pairs()).toEqual([]);
    expect((await listProducts(db, 'branch-a'))[0]!.linkedWith).toEqual([]);
  });

  it('joins two existing groups into one', async () => {
    await product('branch-a', 'A-000001', 'Cable', ['2000001000021']);
    await product('branch-b', 'B-000001', 'Cable', ['2000001000021', '2000001000038']);
    await product('branch-a', 'A-000002', 'Cable 2', ['2000001000038']);
    await product('branch-b', 'B-000002', 'Cable 2', ['2000001000045']);
    await product('branch-a', 'A-000003', 'Cable 3', ['2000001000045']);
    await decide(['branch-a', 'A-000001'], ['branch-b', 'B-000001'], 'merged');
    await decide(['branch-a', 'A-000003'], ['branch-b', 'B-000002'], 'merged');

    await decide(['branch-a', 'A-000002'], ['branch-b', 'B-000001'], 'merged');

    const groups = (await db.query<{ sku: string; group_id: string | null }>("SELECT sku, group_id FROM product WHERE sku IN ('A-000001', 'A-000002', 'B-000001') ORDER BY sku")).rows;
    expect(new Set(groups.map(row => row.group_id)).size).toBe(1);
  });

  it('refuses a pair that differs in IMEI tracking, or no longer shares a barcode', async () => {
    await product('branch-a', 'A-000001', 'Phone', ['2000001000014'], true);
    await product('branch-b', 'B-000001', 'Phone', ['2000001000014'], false);
    await product('branch-b', 'B-000002', 'Other', ['2000001000069']);

    await expect(decide(['branch-a', 'A-000001'], ['branch-b', 'B-000001'], 'merged')).rejects.toThrow('tracked by IMEI');
    await expect(decide(['branch-a', 'A-000001'], ['branch-b', 'B-000002'], 'merged')).rejects.toThrow('no longer share a barcode');
    await expect(decide(['branch-a', 'A-000001'], ['branch-a', 'A-000001'], 'merged')).rejects.toThrow('different branches');
    expect(await pairs()).toHaveLength(1); // still waiting for a decision
  });
});
