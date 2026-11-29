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
  /** The latest central change for this product, if any. */
  command: { id: string; status: 'pending' | 'applied' | 'rejected'; changes: ProductChanges; reason: string | null; createdAt: Date } | null;
}

export async function listProducts(db: SqlRunner, branchId: string): Promise<ProductView[]> {
  const { rows } = await db.query<{
    sku: string; name: string; price_paise: string | number; gst_rate_bp: number; hsn_code: string; price_version: number; serial_tracked: boolean; stock: number | null;
    command_id: string | null; command_status: 'pending' | 'applied' | 'rejected' | null; command_changes: ProductChanges | null; command_reason: string | null; command_at: Date | null;
  }>(`SELECT p.sku, p.name, p.price_paise, p.gst_rate_bp, p.hsn_code, p.price_version, p.serial_tracked, b.quantity AS stock,
      c.id AS command_id, c.status AS command_status, c.changes AS command_changes, c.reason AS command_reason, c.created_at AS command_at
    FROM product p
    LEFT JOIN inventory_balance b ON b.branch_id = p.branch_id AND b.sku = p.sku
    LEFT JOIN LATERAL (SELECT * FROM product_command pc WHERE pc.branch_id = p.branch_id AND pc.sku = p.sku ORDER BY pc.created_at DESC, pc.id LIMIT 1) c ON true
    WHERE p.branch_id = $1 ORDER BY p.name, p.sku`, [branchId]);
  return rows.map(row => ({
    sku: row.sku, name: row.name, pricePaise: Number(row.price_paise), gstRateBp: row.gst_rate_bp, hsnCode: row.hsn_code, priceVersion: row.price_version,
    serialTracked: row.serial_tracked, stock: row.stock ?? 0,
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
