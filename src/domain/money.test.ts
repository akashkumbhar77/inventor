import { describe, expect, it } from 'vitest';
import { formatPaise, parseRupeesToPaise } from './money.js';

describe('parseRupeesToPaise', () => {
  it('accepts plain and Indian-grouped rupee amounts', () => {
    expect(parseRupeesToPaise('1499')).toBe(149900);
    expect(parseRupeesToPaise('₹1,49,999.5')).toBe(14999950);
    expect(parseRupeesToPaise(' 12.05 ')).toBe(1205);
    expect(parseRupeesToPaise('12,34,567')).toBe(123456700);
    expect(parseRupeesToPaise('1,234,567')).toBe(123456700);
  });

  it('rejects misplaced thousands separators instead of guessing', () => {
    for (const input of ['14,99', '1,49,99', '1,2345', ',499', '1,499,']) expect(parseRupeesToPaise(input)).toBeNull();
  });

  it('rejects zero, negatives, exponents and extra decimals', () => {
    for (const input of ['', '0', '-5', '1e5', '1.234', 'abc', '1,2', '0.00']) expect(parseRupeesToPaise(input)).toBeNull();
  });
});

describe('formatPaise', () => {
  it('shows paise with two decimals and whole rupees without', () => {
    expect(formatPaise(149950)).toBe('₹1,499.50');
    expect(formatPaise(149905)).toBe('₹1,499.05');
    expect(formatPaise(14999900)).toBe('₹1,49,999');
    expect(formatPaise(0)).toBe('₹0');
  });
});
