import { formatPaise, parseRupeesToPaise } from './money.js';

/**
 * A discount a salesperson gives on one cart line, as entered.
 * `amount` is rupees off the whole line (in paise); `percent` is in basis points (12.5% = 1250).
 */
export type LineDiscount =
  | { kind: 'amount'; paise: number }
  | { kind: 'percent'; basisPoints: number };

/**
 * Paise taken off a line worth `grossPaise`. The cart preview and the demo server both use this,
 * so the bill always matches what the counter showed. Percent rounds half up to the nearest paisa.
 * Throws for anything that is not a positive discount up to the full line price.
 */
export function lineDiscountPaise(grossPaise: number, discount: LineDiscount | undefined): number {
  if (!Number.isSafeInteger(grossPaise) || grossPaise < 0) throw new Error('Invalid line price');
  if (!discount) return 0;
  let paise: number;
  if (discount.kind === 'amount') {
    paise = discount.paise;
  } else if (discount.kind === 'percent') {
    if (!Number.isSafeInteger(discount.basisPoints) || discount.basisPoints <= 0 || discount.basisPoints > 10_000) throw new Error('Discount must be between 0.01% and 100%');
    const scaled = grossPaise * discount.basisPoints;
    if (!Number.isSafeInteger(scaled)) throw new Error('Invalid discount');
    paise = Math.floor((scaled + 5_000) / 10_000);
  } else {
    throw new Error('Invalid discount');
  }
  if (!Number.isSafeInteger(paise) || paise <= 0) throw new Error('Discount must be more than zero');
  if (paise > grossPaise) throw new Error('Discount cannot be more than the line price');
  return paise;
}

/** Parses a typed percentage such as "10" or "12.5" into basis points, or null if it is not 0.01–100. */
export function parsePercentToBasisPoints(input: string): number | null {
  const value = input.trim().replace(/\s*%$/, '');
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(value)) return null;
  const [whole = '', fraction = ''] = value.split('.');
  const basisPoints = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return basisPoints > 0 && basisPoints <= 10_000 ? basisPoints : null;
}

/** Turns what the salesperson typed into a discount, or null if the entry is not valid. */
export function parseLineDiscount(kind: LineDiscount['kind'], input: string): LineDiscount | null {
  if (kind === 'percent') {
    const basisPoints = parsePercentToBasisPoints(input);
    return basisPoints === null ? null : { kind, basisPoints };
  }
  const paise = parseRupeesToPaise(input);
  return paise === null ? null : { kind, paise };
}

/** Short label for bills and lists: "10%" or "₹200". */
export function describeDiscount(discount: LineDiscount): string {
  if (discount.kind === 'percent') return `${(discount.basisPoints / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}%`;
  return formatPaise(discount.paise);
}
