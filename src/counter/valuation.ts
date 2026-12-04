import type { CounterDatabase } from './sqlite.js';

// Weighted average cost (confirmed 2026-11-29), kept as the total value of the units on hand so rounding never drifts:
// every paisa received is either still in stock value or has left as the cost of a sale or correction.

const safe = (value: number, what: string): number => {
  if (!Number.isSafeInteger(value)) throw new Error(`${what} is out of range`);
  return value;
};

/** Adds units received at a known unit cost (before GST). Returns the movement's total cost. */
export function addStock(database: CounterDatabase, branchId: string, sku: string, quantity: number, unitCostPaise: number): number {
  const cost = safe(quantity * unitCostPaise, 'Purchase cost');
  const row = database.prepare('SELECT quantity, stock_value_paise FROM inventory WHERE branch_id = ? AND sku = ?').get(branchId, sku);
  if (!row) {
    database.prepare('INSERT INTO inventory (branch_id, sku, quantity, stock_value_paise) VALUES (?, ?, ?, ?)').run(branchId, sku, quantity, cost);
    return cost;
  }
  const onHand = Number(row.quantity);
  // shortcut: units on hand from before costs were recorded are valued at this delivery's cost; the opening-balance import at pilot sets real costs.
  const value = row.stock_value_paise === null ? safe(onHand * unitCostPaise, 'Stock value') + cost : safe(Number(row.stock_value_paise) + cost, 'Stock value');
  database.prepare('UPDATE inventory SET quantity = quantity + ?, stock_value_paise = ? WHERE branch_id = ? AND sku = ?').run(quantity, value, branchId, sku);
  return cost;
}

/** Adds units with no purchase cost and preserves unknown valuation instead of inventing zero cost. */
export function addUnknownStock(database: CounterDatabase, branchId: string, sku: string, quantity: number): void {
  const cost = safe(quantity, 'Unknown stock quantity');
  if (!Number.isSafeInteger(cost) || cost <= 0) throw new Error('Unknown stock quantity is out of range');
  const row = database.prepare('SELECT quantity, stock_value_paise FROM inventory WHERE branch_id = ? AND sku = ?').get(branchId, sku);
  if (!row) database.prepare('INSERT INTO inventory (branch_id, sku, quantity, stock_value_paise) VALUES (?, ?, ?, NULL)').run(branchId, sku, quantity);
  else database.prepare('UPDATE inventory SET quantity = quantity + ?, stock_value_paise = NULL WHERE branch_id = ? AND sku = ?').run(quantity, branchId, sku);
}

/** Cost of `quantity` units at the current weighted average, or null when cost is unknown. Does not change stock. */
export function averageCost(database: CounterDatabase, branchId: string, sku: string, quantity: number): { onHand: number; cost: number | null } {
  const row = database.prepare('SELECT quantity, stock_value_paise FROM inventory WHERE branch_id = ? AND sku = ?').get(branchId, sku);
  const onHand = row ? Number(row.quantity) : 0;
  if (!row || row.stock_value_paise === null || onHand === 0) return { onHand, cost: null };
  const value = Number(row.stock_value_paise);
  // The last units out take exactly the remaining value, so no rounding is ever left behind.
  return { onHand, cost: quantity === onHand ? value : Math.round(safe(value * quantity, 'Stock value') / onHand) };
}

/** Removes units, returning their cost at the weighted average (null when cost is unknown). */
export function removeStock(database: CounterDatabase, branchId: string, sku: string, quantity: number, insufficient: string): number | null {
  const { onHand, cost } = averageCost(database, branchId, sku, quantity);
  if (onHand < quantity) throw new Error(insufficient);
  database.prepare('UPDATE inventory SET quantity = quantity - ?, stock_value_paise = stock_value_paise - ? WHERE branch_id = ? AND sku = ?')
    .run(quantity, cost ?? 0, branchId, sku);
  return cost;
}

/** Adds units found or returned to stock at the current average (corrections only). */
export function addAtAverage(database: CounterDatabase, branchId: string, sku: string, quantity: number): number | null {
  const { onHand, cost } = averageCost(database, branchId, sku, quantity);
  if (onHand === 0) throw new Error('No units on hand to cost this correction; use Receive stock with the purchase cost instead');
  database.prepare('UPDATE inventory SET quantity = quantity + ?, stock_value_paise = stock_value_paise + ? WHERE branch_id = ? AND sku = ?')
    .run(quantity, cost ?? 0, branchId, sku);
  return cost;
}

/** Phones (own cost per unit): changes quantity and value by exactly the given phones' total cost. */
export function moveSpecific(database: CounterDatabase, branchId: string, sku: string, quantity: number, costPaise: number | null): void {
  // shortcut: a phone without a recorded cost (none exist after migration 6's backfill) leaves the value unchanged.
  const result = database.prepare('UPDATE inventory SET quantity = quantity + ?, stock_value_paise = stock_value_paise + ? WHERE branch_id = ? AND sku = ? AND quantity + ? >= 0')
    .run(quantity, costPaise === null ? 0 : Math.sign(quantity) * costPaise, branchId, sku, quantity);
  if (result.changes !== 1) throw new Error('Stock record does not match the phones in stock');
}
