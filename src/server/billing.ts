/**
 * How the counters connected to this server bill (decided 2026-12-04). The server decides, per deployment, so production
 * can be live while staging stays in test mode. Counters take the mode when they connect and on every sync.
 * - test (default): bills are stamped "TEST BILL – NOT VALID", reports include them, staff sign-in has no 24-hour limit.
 * - live: real bills with no test wording; reports show only real bills; the 24-hour offline sign-in limit applies.
 * - tax invoices: live bills are titled "Tax Invoice" only once TAX_INVOICES=1, after the accountant signs off a sample
 *   (BUSINESS_DECISIONS). Until then a live bill is titled "Bill".
 */
export interface BillingMode {
  live: boolean;
  taxInvoice: boolean;
}

export const TEST_BILLING: BillingMode = { live: false, taxInvoice: false };

/** BILLING_MODE=live|test (default test) and TAX_INVOICES=1. Anything else is refused, so a typo cannot go live by accident. */
export function billingModeFromEnv(env: NodeJS.ProcessEnv): BillingMode {
  const mode = env.BILLING_MODE ?? 'test';
  if (mode !== 'live' && mode !== 'test') throw new Error(`BILLING_MODE must be "live" or "test", not "${mode}"`);
  const tax = env.TAX_INVOICES;
  if (tax !== undefined && tax !== '' && tax !== '0' && tax !== '1') throw new Error(`TAX_INVOICES must be 1 or 0, not "${tax}"`);
  if (tax === '1' && mode !== 'live') throw new Error('TAX_INVOICES=1 needs BILLING_MODE=live');
  return { live: mode === 'live', taxInvoice: tax === '1' };
}
