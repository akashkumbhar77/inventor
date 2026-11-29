import { describe, expect, it } from 'vitest';
import { financialYear, gstLine, invoiceNumber, isValidGstin } from './gst.js';

describe('GST line', () => {
  it('adds CGST and SGST on top of the discounted rate', () => {
    expect(gstLine({ ratePaise: 29900, quantity: 1, discountPaise: 0, gstRateBp: 1800 }))
      .toEqual({ taxablePaise: 29900, cgstPaise: 2691, sgstPaise: 2691, amountPaise: 35282 });
    expect(gstLine({ ratePaise: 29900, quantity: 2, discountPaise: 1800, gstRateBp: 1800 }))
      .toEqual({ taxablePaise: 58000, cgstPaise: 5220, sgstPaise: 5220, amountPaise: 68440 });
  });

  it('rounds each half-tax half-up to the paisa', () => {
    // 1 paisa × 5% / 2 = 0.025 → 0; 11 paise × 9% = 0.99 → 1.
    expect(gstLine({ ratePaise: 1, quantity: 1, discountPaise: 0, gstRateBp: 500 }).cgstPaise).toBe(0);
    expect(gstLine({ ratePaise: 11, quantity: 1, discountPaise: 0, gstRateBp: 1800 }).cgstPaise).toBe(1);
    expect(gstLine({ ratePaise: 50, quantity: 1, discountPaise: 0, gstRateBp: 200 }).cgstPaise).toBe(1); // exactly 0.5 → 1
    expect(gstLine({ ratePaise: 100, quantity: 1, discountPaise: 100, gstRateBp: 1800 }).amountPaise).toBe(0);
  });

  it.each([
    { ratePaise: 100, quantity: 1, discountPaise: 101, gstRateBp: 1800 },
    { ratePaise: 100, quantity: 1, discountPaise: -1, gstRateBp: 1800 },
    { ratePaise: 100, quantity: 0, discountPaise: 0, gstRateBp: 1800 },
    { ratePaise: 100, quantity: 1, discountPaise: 0, gstRateBp: 10_001 },
    { ratePaise: 1.5, quantity: 1, discountPaise: 0, gstRateBp: 1800 },
  ])('rejects invalid line %#', input => expect(() => gstLine(input)).toThrow());
});

describe('invoice numbering', () => {
  it('uses the April–March financial year in India time', () => {
    expect(financialYear(Date.parse('2026-11-28T10:00:00Z'))).toBe('2026-27');
    expect(financialYear(Date.parse('2027-03-31T18:29:59Z'))).toBe('2026-27'); // 23:59:59 IST, 31 March
    expect(financialYear(Date.parse('2027-03-31T18:30:00Z'))).toBe('2027-28'); // 00:00 IST, 1 April
    expect(financialYear(Date.parse('2099-06-01T00:00:00Z'))).toBe('2099-00');
  });

  it('builds per-branch numbers within the 16-character GST limit', () => {
    expect(invoiceNumber('A', Date.parse('2026-11-28T10:00:00Z'), 1)).toBe('A/2026-27/0001');
    expect(invoiceNumber('B', Date.parse('2026-11-28T10:00:00Z'), 12345)).toBe('B/2026-27/12345');
    expect(() => invoiceNumber('a', 0, 1)).toThrow();
    expect(() => invoiceNumber('A', 0, 0)).toThrow();
    expect(invoiceNumber('AB', Date.parse('2026-11-28T10:00:00Z'), 99_999)).toBe('AB/2026-27/99999'); // 16 characters
    expect(() => invoiceNumber('AB', Date.parse('2026-11-28T10:00:00Z'), 100_000)).toThrow('16 characters');
    expect(() => invoiceNumber('ABC', 0, 1)).toThrow('Invalid invoice series');
  });
});

describe('GSTIN validation', () => {
  it('accepts a correct check character and rejects others', () => {
    expect(isValidGstin('27AAAPZ1234C1Z0')).toBe(true); // fictional
    expect(isValidGstin('27AAAPZ1234C1ZO')).toBe(false); // letter O instead of digit zero
    expect(isValidGstin('27aaapz1234c1z0')).toBe(false);
    expect(isValidGstin('27AAAPZ1234C1Z')).toBe(false);
  });
});
