import { describe, expect, it } from 'vitest';
import { describeDiscount, lineDiscountPaise, parseLineDiscount, parsePercentToBasisPoints } from './discount.js';

describe('line discounts', () => {
  it('takes a rupee amount off the whole line', () => {
    expect(lineDiscountPaise(259800, { kind: 'amount', paise: 20000 })).toBe(20000);
  });

  it('works out a percentage in whole paise, rounding half up', () => {
    expect(lineDiscountPaise(259800, { kind: 'percent', basisPoints: 1000 })).toBe(25980);
    expect(lineDiscountPaise(129900, { kind: 'percent', basisPoints: 1250 })).toBe(16238); // 16237.5 → 16238
    expect(lineDiscountPaise(99, { kind: 'percent', basisPoints: 1000 })).toBe(10); // 9.9 → 10
  });

  it('allows 100% off but never more than the line price', () => {
    expect(lineDiscountPaise(129900, { kind: 'percent', basisPoints: 10_000 })).toBe(129900);
    expect(lineDiscountPaise(129900, { kind: 'amount', paise: 129900 })).toBe(129900);
    expect(() => lineDiscountPaise(129900, { kind: 'amount', paise: 129901 })).toThrow(/more than the line price/);
    expect(() => lineDiscountPaise(129900, { kind: 'percent', basisPoints: 10_001 })).toThrow();
  });

  it('rejects zero, negative and fractional discounts', () => {
    expect(() => lineDiscountPaise(129900, { kind: 'amount', paise: 0 })).toThrow();
    expect(() => lineDiscountPaise(129900, { kind: 'amount', paise: -100 })).toThrow();
    expect(() => lineDiscountPaise(129900, { kind: 'amount', paise: 10.5 })).toThrow();
    expect(() => lineDiscountPaise(129900, { kind: 'percent', basisPoints: 0 })).toThrow();
    expect(lineDiscountPaise(129900, undefined)).toBe(0);
  });

  it('parses what the salesperson types', () => {
    expect(parsePercentToBasisPoints('10')).toBe(1000);
    expect(parsePercentToBasisPoints('12.5%')).toBe(1250);
    expect(parsePercentToBasisPoints('100')).toBe(10_000);
    for (const input of ['0', '100.01', '101', '-5', '1.234', 'abc', '']) expect(parsePercentToBasisPoints(input)).toBeNull();
    expect(parseLineDiscount('amount', '1,500')).toEqual({ kind: 'amount', paise: 150000 });
    expect(parseLineDiscount('amount', '14,99')).toBeNull();
    expect(describeDiscount({ kind: 'percent', basisPoints: 1250 })).toBe('12.5%');
    expect(describeDiscount({ kind: 'amount', paise: 20050 })).toBe('₹200.50');
  });
});
