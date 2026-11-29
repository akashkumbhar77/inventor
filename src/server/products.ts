import { z } from 'zod';
import { BRANCHES, OwnerInputError } from './owner.js';
import { lockFeed } from './staff.js';
import type { SqlRunner, SyncDatabase } from './sync.js';

/** The fields the owner may change centrally (D9). Barcodes wait for merges (D7); IMEI tracking needs zero stock. */
export const productChangesSchema = z.strictObject({
  name: z.string().trim().min(1).max(80).optional(),
  pricePaise: z.number().int().positive().max(1_000_000_000).optional(),
  gstRateBp: z.number().int().min(0).max(10_000).optional(),
  hsnCode: z.string().regex(/^\d{4,8}$/).optional(),
}).refine(changes => Object.keys(changes).length > 0, 'Change at least one field');
export type ProductChanges = z.infer<typeof productChangesSchema>;

export interface ProductView {
  sku: string;
  name: string;
  pricePaise: number;
  gstRateBp: number;
  hsnCode: string;
  priceVersion: number;
  serialTracked: boolean;
  stock: number;
  /** The same item at the other branch, once the owner confirmed a merge (D7). */
  linkedWith: { branchId: string; sku: string; name: string }[];
  /** The latest central change for this product, if any. */
  command: { id: string; status: 'pending' | 'applied' | 'rejected'; changes: ProductChanges; reason: string | null; createdAt: Date } | null;
}

export async function listProducts(db: SqlRunner, branchId: string): Promise<ProductView[]> {
  const { rows } = await db.query<{
    sku: string; name: string; price_paise: string | number; gst_rate_bp: number; hsn_code: string; price_version: number; serial_tracked: boolean; stock: number | null;
    command_id: string | null; command_status: 'pending' | 'applied' | 'rejected' | null; command_changes: ProductChanges | null; command_reason: string | null; command_at: Date | null;
    linked: { branchId: string; sku: string; name: string }[] | null;
  }>(`SELECT p.sku, p.name, p.price_paise, p.gst_rate_bp, p.hsn_code, p.price_version, p.serial_tracked, b.quantity AS stock,
      c.id AS command_id, c.status AS command_status, c.changes AS command_changes, c.reason AS command_reason, c.created_at AS command_at,
      (SELECT json_agg(json_build_object('branchId', o.branch_id, 'sku', o.sku, 'name', o.name) ORDER BY o.branch_id, o.sku) FROM product o
        WHERE p.group_id IS NOT NULL AND o.group_id = p.group_id AND NOT (o.branch_id = p.branch_id AND o.sku = p.sku)) AS linked
    FROM product p
    LEFT JOIN inventory_balance b ON b.branch_id = p.branch_id AND b.sku = p.sku
    LEFT JOIN LATERAL (SELECT * FROM product_command pc WHERE pc.branch_id = p.branch_id AND pc.sku = p.sku ORDER BY pc.created_at DESC, pc.id LIMIT 1) c ON true
    WHERE p.branch_id = $1 ORDER BY p.name, p.sku`, [branchId]);
  return rows.map(row => ({
    sku: row.sku, name: row.name, pricePaise: Number(row.price_paise), gstRateBp: row.gst_rate_bp, hsnCode: row.hsn_code, priceVersion: row.price_version,
    serialTracked: row.serial_tracked, stock: row.stock ?? 0, linkedWith: row.linked ?? [],
    command: row.command_id ? { id: row.command_id, status: row.command_status!, changes: row.command_changes!, reason: row.command_reason, createdAt: row.command_at! } : null,
  }));
}

/**
 * Records the owner's change as a command for that branch's counters. The central product is not touched: it changes
 * when the counter applies the command as its own edit and that edit syncs back.
 */
export async function createProductCommand(db: SyncDatabase, input: { branchId: string; sku: string; changes: ProductChanges; ownerId: string; now: Date }): Promise<{ id: string }> {
  if (!(BRANCHES as readonly string[]).includes(input.branchId)) throw new OwnerInputError('Choose branch A or B');
  return db.transaction(async tx => {
    const [product] = (await tx.query<{ price_version: number }>('SELECT price_version FROM product WHERE branch_id = $1 AND sku = $2', [input.branchId, input.sku])).rows;
    if (!product) throw new OwnerInputError('That product is not on this branch');
    const [command] = (await tx.query<{ id: string }>(`INSERT INTO product_command (branch_id, sku, changes, base_version, created_by, created_at) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [input.branchId, input.sku, JSON.stringify(input.changes), product.price_version, input.ownerId, input.now])).rows;
    await lockFeed(tx);
    await tx.query("INSERT INTO downlink_change (branch_id, kind, entity_id, payload, created_at) VALUES ($1, 'product.edit', $2, $3, $4)",
      [input.branchId, input.sku, JSON.stringify({ commandId: command!.id, sku: input.sku, changes: input.changes, ownerId: input.ownerId }), input.now]);
    return command!;
  });
}

// --- Merges (D7): the same boxed product added at both branches. Suggestions come from barcodes; the owner decides.

export interface MergeSide {
  branchId: string;
  sku: string;
  name: string;
  pricePaise: number;
  serialTracked: boolean;
  stock: number;
}
export interface MergeSuggestion {
  barcode: string;
  a: MergeSide;
  b: MergeSide;
}

/** Pairs of products at different branches sharing a box barcode, not yet linked and not dismissed by the owner. */
export async function listMergeSuggestions(db: SqlRunner): Promise<MergeSuggestion[]> {
  const { rows } = await db.query<Record<string, string | number | boolean | null>>(`
    SELECT DISTINCT ON (pa.branch_id, pa.sku, pb.branch_id, pb.sku) a.code AS barcode,
      pa.branch_id AS a_branch, pa.sku AS a_sku, pa.name AS a_name, pa.price_paise AS a_price, pa.serial_tracked AS a_tracked, coalesce(ba.quantity, 0) AS a_stock,
      pb.branch_id AS b_branch, pb.sku AS b_sku, pb.name AS b_name, pb.price_paise AS b_price, pb.serial_tracked AS b_tracked, coalesce(bb.quantity, 0) AS b_stock
    FROM product_barcode a
    JOIN product_barcode b ON b.code = a.code AND a.branch_id < b.branch_id
    JOIN product pa ON pa.branch_id = a.branch_id AND pa.sku = a.sku
    JOIN product pb ON pb.branch_id = b.branch_id AND pb.sku = b.sku
    LEFT JOIN inventory_balance ba ON ba.branch_id = pa.branch_id AND ba.sku = pa.sku
    LEFT JOIN inventory_balance bb ON bb.branch_id = pb.branch_id AND bb.sku = pb.sku
    WHERE (pa.group_id IS NULL OR pb.group_id IS NULL OR pa.group_id <> pb.group_id)
      AND NOT EXISTS (SELECT 1 FROM merge_decision d WHERE d.branch_a = pa.branch_id AND d.sku_a = pa.sku AND d.branch_b = pb.branch_id AND d.sku_b = pb.sku)
    ORDER BY pa.branch_id, pa.sku, pb.branch_id, pb.sku, a.code`);
  const side = (row: Record<string, string | number | boolean | null>, prefix: 'a' | 'b'): MergeSide => ({
    branchId: String(row[`${prefix}_branch`]), sku: String(row[`${prefix}_sku`]), name: String(row[`${prefix}_name`]), pricePaise: Number(row[`${prefix}_price`]),
    serialTracked: row[`${prefix}_tracked`] === true, stock: Number(row[`${prefix}_stock`]),
  });
  return rows.map(row => ({ barcode: String(row.barcode), a: side(row, 'a'), b: side(row, 'b') }));
}

/** Links (or dismisses) one suggested pair. Linking joins their groups; nothing changes on the counters. */
export async function decideMerge(db: SyncDatabase, input: {
  a: { branchId: string; sku: string }; b: { branchId: string; sku: string }; decision: 'merged' | 'dismissed'; ownerId: string; now: Date;
}): Promise<{ groupId: string | null }> {
  const [first, second] = input.a.branchId < input.b.branchId ? [input.a, input.b] : [input.b, input.a];
  if (first.branchId === second.branchId) throw new OwnerInputError('Only products at different branches can be merged');
  return db.transaction(async tx => {
    const products = (await tx.query<{ branch_id: string; sku: string; group_id: string | null; serial_tracked: boolean }>(
      'SELECT branch_id, sku, group_id, serial_tracked FROM product WHERE (branch_id = $1 AND sku = $2) OR (branch_id = $3 AND sku = $4) ORDER BY branch_id FOR UPDATE',
      [first.branchId, first.sku, second.branchId, second.sku])).rows;
    if (products.length !== 2) throw new OwnerInputError('One of these products no longer exists');
    const [shared] = (await tx.query<{ code: string }>(`SELECT a.code FROM product_barcode a JOIN product_barcode b ON b.code = a.code
      WHERE a.branch_id = $1 AND a.sku = $2 AND b.branch_id = $3 AND b.sku = $4 ORDER BY a.code LIMIT 1`, [first.branchId, first.sku, second.branchId, second.sku])).rows;
    if (!shared) throw new OwnerInputError('These products no longer share a barcode, so there is nothing to decide');
    if (input.decision === 'merged' && products[0]!.serial_tracked !== products[1]!.serial_tracked) {
      throw new OwnerInputError('One is tracked by IMEI and the other is not. Make them match on the counters first.');
    }
    const recorded = await tx.query(`INSERT INTO merge_decision (branch_a, sku_a, branch_b, sku_b, decision, barcode, decided_by, decided_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT DO NOTHING RETURNING id`,
    [first.branchId, first.sku, second.branchId, second.sku, input.decision, shared.code, input.ownerId, input.now]);
    if (recorded.rows.length === 0) throw new OwnerInputError('This pair was already decided');
    if (input.decision === 'dismissed') return { groupId: null };
    const [groupA, groupB] = [products[0]!.group_id, products[1]!.group_id];
    const groupId = groupA ?? groupB ?? (await tx.query<{ id: string }>('SELECT gen_random_uuid() AS id')).rows[0]!.id;
    await tx.query('UPDATE product SET group_id = $1 WHERE (branch_id = $2 AND sku = $3) OR (branch_id = $4 AND sku = $5)', [groupId, first.branchId, first.sku, second.branchId, second.sku]);
    // Two existing groups become one.
    if (groupA && groupB && groupA !== groupB) await tx.query('UPDATE product SET group_id = $1 WHERE group_id = $2', [groupId, groupB]);
    return { groupId };
  });
}
