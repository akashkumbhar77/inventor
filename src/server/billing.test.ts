import { describe, expect, it } from 'vitest';
import { billingModeFromEnv } from './billing.js';

describe('billing mode setting', () => {
  it('defaults to test, and goes live or issues tax invoices only when told exactly', () => {
    expect(billingModeFromEnv({})).toEqual({ live: false, taxInvoice: false });
    expect(billingModeFromEnv({ BILLING_MODE: 'test' })).toEqual({ live: false, taxInvoice: false });
    expect(billingModeFromEnv({ BILLING_MODE: 'live' })).toEqual({ live: true, taxInvoice: false });
    expect(billingModeFromEnv({ BILLING_MODE: 'live', TAX_INVOICES: '1' })).toEqual({ live: true, taxInvoice: true });
    expect(billingModeFromEnv({ BILLING_MODE: 'live', TAX_INVOICES: '0' })).toEqual({ live: true, taxInvoice: false });
  });

  it('refuses anything else, so a typo never changes how bills are issued', () => {
    expect(() => billingModeFromEnv({ BILLING_MODE: 'Live' })).toThrow('BILLING_MODE must be');
    expect(() => billingModeFromEnv({ BILLING_MODE: 'live', TAX_INVOICES: 'yes' })).toThrow('TAX_INVOICES must be');
    expect(() => billingModeFromEnv({ TAX_INVOICES: '1' })).toThrow('needs BILLING_MODE=live');
  });
});
