/**
 * Parses a rupee amount typed by a person (for example "1,499" or "1499.50")
 * into integer paise. Returns null for anything that is not a plain positive amount.
 */
export function parseRupeesToPaise(input: string): number | null {
  const value = input.trim().replace(/^₹\s*/, '');
  // Plain digits, Western grouping (1,234,567) or Indian grouping (12,34,567); the last group is always 3 digits.
  if (!/^(\d+|\d{1,3}(,\d{3})+|\d{1,2}(,\d{2})*,\d{3})(\.\d{1,2})?$/.test(value)) return null;
  const [whole = '', fraction = ''] = value.replace(/,/g, '').split('.');
  const paise = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return Number.isSafeInteger(paise) && paise > 0 ? paise : null;
}

/** Formats integer paise as rupees: "₹1,499" for whole rupees, "₹1,499.50" when there are paise. */
export function formatPaise(paise: number): string {
  return `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: paise % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
}
