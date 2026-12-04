import { z } from 'zod';
import type { CounterDatabase } from './sqlite.js';

/** The server's billing mode for this deployment (src/server/billing.ts). */
export const billingModeSchema = z.object({ live: z.boolean(), taxInvoice: z.boolean() });
export type BillingMode = z.infer<typeof billingModeSchema>;

/** When this counter started titling live bills "Tax Invoice"; bills before it keep the title they were issued with. */
const TAX_INVOICE_FROM = 'tax_invoice_from';

export const countTestBills = (database: CounterDatabase) => Number(database.prepare('SELECT COUNT(*) AS n FROM sales WHERE test_bill = 1').get()?.n ?? 0);

/**
 * Takes the server's billing mode. A counter that still holds test bills never goes live by itself: its live bills would
 * continue the test numbering (D4: counters start fresh at go-live). Live is one-way: a live counter told "test" stays
 * live (a lost or mistyped server setting must never stamp real customers' bills "TEST BILL"). Tax invoices, once on,
 * stay on for this counter.
 * Runs in its own transaction; returns what happened, for the log.
 */
export function applyBillingMode(database: CounterDatabase, mode: BillingMode, now: number): 'unchanged' | 'live' | 'tax_invoices_on' | 'blocked_test_bills' | 'kept_live' {
  const device = database.prepare('SELECT test_mode FROM devices').get();
  if (!device) return 'unchanged';
  const wasTest = Number(device.test_mode) === 1;
  if (!wasTest && !mode.live) return 'kept_live';
  if (mode.live && wasTest && countTestBills(database) > 0) return 'blocked_test_bills';
  const taxFrom = database.prepare('SELECT value FROM sync_state WHERE key = ?').get(TAX_INVOICE_FROM);
  const startTax = mode.live && mode.taxInvoice && !taxFrom;
  if (wasTest === !mode.live && !startTax) return 'unchanged';
  database.exec('BEGIN IMMEDIATE');
  try {
    database.prepare('UPDATE devices SET test_mode = ?').run(mode.live ? 0 : 1);
    if (startTax) database.prepare('INSERT INTO sync_state (key, value) VALUES (?, ?)').run(TAX_INVOICE_FROM, String(now));
    database.exec('COMMIT');
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
  return wasTest ? 'live' : 'tax_invoices_on';
}

/** The title a bill was issued with: "Tax Invoice" only for live bills made strictly after tax invoices were switched on. */
export function billTitle(database: CounterDatabase, sale: { testBill: boolean; createdAt: string }): 'Bill' | 'Tax Invoice' {
  if (sale.testBill) return 'Bill';
  const taxFrom = database.prepare('SELECT value FROM sync_state WHERE key = ?').get(TAX_INVOICE_FROM);
  return taxFrom && Date.parse(sale.createdAt) > Number(taxFrom.value) ? 'Tax Invoice' : 'Bill';
}
