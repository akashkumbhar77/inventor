import type { Branch, DemoMovement, DemoProduct, DemoRecords, DemoSale } from '../demo/store.js';
import type { SqlRunner } from './sync.js';

/**
 * Real data from the counters, in the shapes the existing report and assistant code works with (src/demo/analytics.ts,
 * src/demo/assistant.ts), so the owner sees the same figures and charts, now on synced data.
 *
 * - Products the owner linked as the same item at both branches (D7) count as one product.
 * - Customer details never reach the server, so they are never in these records (or sent to the assistant).
 * - test bills are included while the server is in test mode (decided 2026-11-30) and left out once it is live
 *   (BILLING_MODE=live, decided 2026-12-04).
 */
const DAYS = 70; // enough for this month vs last month, and 30 days vs the 30 before

export interface Freshness {
  branchId: Branch;
  /** The latest contact from any counter of that branch; reports only contain what had synced by then. */
  lastSync: string | null;
  counters: number;
}
export interface ReportData {
  sales: DemoSale[];
  products: DemoProduct[];
  records: DemoRecords;
  freshness: Freshness[];
  includesTestBills: boolean;
}

/** Products are keyed by their merge group (D7) when they have one, otherwise by branch and SKU. */
const productKey = (branchId: string, sku: string, groupId: string | null) => (groupId ? `group:${groupId}` : `${branchId}:${sku}`);
const category = (serialTracked: boolean) => (serialTracked ? 'Phones (IMEI tracked)' : 'Other products');
const isBranch = (value: string): value is Branch => value === 'branch-a' || value === 'branch-b';

export async function loadReportData(db: SqlRunner, now: Date, options: { includeTestBills?: boolean } = {}): Promise<ReportData> {
  const includeTestBills = options.includeTestBills ?? true;
  const since = new Date(now.getTime() - DAYS * 86_400_000);
  const productRows = (await db.query<{ branch_id: string; sku: string; name: string; price_paise: string | number; serial_tracked: boolean; group_id: string | null; quantity: number | null; codes: string[] | null }>(`
    SELECT p.branch_id, p.sku, p.name, p.price_paise, p.serial_tracked, p.group_id, b.quantity,
      (SELECT array_agg(code ORDER BY code) FROM product_barcode c WHERE c.branch_id = p.branch_id AND c.sku = p.sku) AS codes
    FROM product p LEFT JOIN inventory_balance b ON b.branch_id = p.branch_id AND b.sku = p.sku
    ORDER BY p.branch_id, p.sku`)).rows;
  const groupOf = new Map(productRows.map(row => [`${row.branch_id}:${row.sku}`, productKey(row.branch_id, row.sku, row.group_id)]));
  const products = new Map<string, DemoProduct>();
  for (const row of productRows) {
    if (!isBranch(row.branch_id)) continue;
    const key = productKey(row.branch_id, row.sku, row.group_id);
    const product = products.get(key) ?? {
      sku: key, name: row.name, detail: '', category: category(row.serial_tracked), pricePaise: Number(row.price_paise),
      stocks: { 'branch-a': 0, 'branch-b': 0 }, reorder: 0, icon: row.serial_tracked ? 'phone' : 'accessory', barcodes: [],
    } satisfies DemoProduct;
    product.stocks[row.branch_id] += row.quantity ?? 0;
    product.barcodes = [...new Set([...(product.barcodes ?? []), ...(row.codes ?? [])])];
    products.set(key, product);
  }

  const saleRows = (await db.query<{ id: string; invoice_number: string; checkout_id: string; created_at: Date; branch_id: string; total_paise: string | number; lines: { sku: string; name: string; quantity: number; unitPricePaise: number; discountPaise: number; amountPaise: number; serialTracked: boolean | null }[] }>(`
    SELECT s.id, s.invoice_number, s.checkout_id, s.created_at, s.branch_id, s.total_paise,
      json_agg(json_build_object('sku', l.sku, 'name', l.name, 'quantity', l.quantity, 'unitPricePaise', l.unit_price_paise, 'discountPaise', l.discount_paise,
        'amountPaise', l.amount_paise, 'serialTracked', p.serial_tracked) ORDER BY l.line_no) AS lines
    FROM sale s JOIN sale_line l ON l.sale_id = s.id LEFT JOIN product p ON p.branch_id = s.branch_id AND p.sku = l.sku
    WHERE s.created_at >= $1 AND ($2 OR NOT s.test_bill)
    GROUP BY s.id ORDER BY s.created_at`, [since, includeTestBills])).rows;
  const sales: DemoSale[] = saleRows.filter(row => isBranch(row.branch_id)).map(row => ({
    checkoutId: row.checkout_id, invoiceNo: row.invoice_number, issuedAt: row.created_at.toISOString(), branch: row.branch_id as Branch,
    buyerName: '', buyerPhone: '', salespersonName: '', totalPaise: Number(row.total_paise),
    lines: row.lines.map(line => ({
      sku: groupOf.get(`${row.branch_id}:${line.sku}`) ?? `${row.branch_id}:${line.sku}`, name: line.name, detail: '', category: category(line.serialTracked === true),
      quantity: line.quantity, unitPricePaise: Number(line.unitPricePaise), discountPaise: Number(line.discountPaise), lineTotalPaise: Number(line.amountPaise),
    })),
  }));

  // Stock changes, newest first, with the branch balance after each (counted over the whole ledger, shown for the window).
  const moveRows = (await db.query<{ id: string; created_at: Date; reason: string; branch_id: string; sku: string; name: string | null; quantity: number; balance: number; operation_id: string }>(`
    SELECT * FROM (
      SELECT m.id, m.created_at, m.reason, m.branch_id, m.sku, p.name, m.quantity, m.operation_id,
        SUM(m.quantity) OVER (PARTITION BY m.branch_id, m.sku ORDER BY m.created_at, m.id)::int AS balance
      FROM inventory_movement m LEFT JOIN product p ON p.branch_id = m.branch_id AND p.sku = m.sku
    ) ledger WHERE created_at >= $1 ORDER BY created_at DESC, id DESC LIMIT 500`, [since])).rows;
  const kinds: Record<string, DemoMovement['kind'] | undefined> = { sale: 'sale', receive: 'receipt', opening: 'receipt' };
  const movements: DemoMovement[] = moveRows.flatMap(row => {
    const kind = kinds[row.reason];
    if (!kind || !isBranch(row.branch_id)) return []; // corrections are not a kind the report code knows yet
    return [{ id: row.id, at: row.created_at.toISOString(), kind, branch: row.branch_id, sku: row.sku, name: row.name ?? row.sku, change: row.quantity, balanceAfter: row.balance, reference: row.operation_id, note: row.reason === 'opening' ? 'Opening stock' : '' }];
  });

  const freshness = (await db.query<{ branch_id: Branch; last_sync: Date | null; counters: number }>(`
    SELECT b.branch_id, MAX(d.last_seen_at) AS last_sync, COUNT(d.id)::int AS counters
    FROM (VALUES ('branch-a'), ('branch-b')) AS b(branch_id) LEFT JOIN device d ON d.branch_id = b.branch_id AND d.revoked_at IS NULL
    GROUP BY b.branch_id ORDER BY b.branch_id`)).rows.map(row => ({ branchId: row.branch_id, lastSync: row.last_sync ? row.last_sync.toISOString() : null, counters: row.counters }));

  return {
    sales, products: [...products.values()], freshness, includesTestBills: includeTestBills,
    records: { movements, sales: [], receipts: [], returns: [], transfers: [] },
  };
}
