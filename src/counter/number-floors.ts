import { z } from 'zod';
import type { CounterDatabase } from './sqlite.js';

/** The branch's highest invoice number per series ("A/2026-27") and product number per prefix ("A"), as the server holds them. */
export const numberFloorsSchema = z.object({
  invoiceFloors: z.record(z.string(), z.number().int().min(0)),
  skuFloors: z.record(z.string(), z.number().int().min(0)),
});
export type NumberFloors = z.infer<typeof numberFloorsSchema>;

/**
 * Raises this counter's invoice series and product numbering to at least the server's, so a counter that replaces another
 * on the branch (a new laptop, or one restored from a backup) never reuses a number already issued. Only ever raises.
 * Runs inside the caller's transaction.
 */
export function raiseNumberFloors(database: CounterDatabase, floors: NumberFloors): void {
  const raiseSeries = database.prepare(`INSERT INTO invoice_series (branch_code, financial_year, last_number) VALUES (?, ?, ?)
    ON CONFLICT (branch_code, financial_year) DO UPDATE SET last_number = MAX(last_number, excluded.last_number)`);
  for (const [series, highest] of Object.entries(floors.invoiceFloors)) {
    const [code, year] = series.split('/');
    if (code && year && highest > 0) raiseSeries.run(code, year, highest);
  }
  const raiseSku = database.prepare(`INSERT INTO sync_state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = CAST(MAX(CAST(value AS INTEGER), CAST(excluded.value AS INTEGER)) AS TEXT)`);
  for (const [prefix, highest] of Object.entries(floors.skuFloors)) if (highest > 0) raiseSku.run(`sku_floor:${prefix}`, String(highest));
}
