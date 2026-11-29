/** One invoice line. Rates exclude GST (confirmed 2026-11-28); GST is added on top. Money is integer paise. */
export interface GstLineInput {
  ratePaise: number;
  quantity: number;
  discountPaise: number;
  /** GST rate in basis points, e.g. 1800 = 18%. */
  gstRateBp: number;
}

export interface GstLine {
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  amountPaise: number;
}

/**
 * Intra-state (Maharashtra) line: CGST and SGST are each half the rate, rounded half-up to the paisa.
 * Rounding per line is a proposal pending the shop accountant's confirmation.
 */
export function gstLine({ ratePaise, quantity, discountPaise, gstRateBp }: GstLineInput): GstLine {
  if (![ratePaise, quantity, discountPaise, gstRateBp].every(Number.isSafeInteger)) throw new Error('GST inputs must be whole numbers');
  if (ratePaise < 0 || quantity <= 0 || gstRateBp < 0 || gstRateBp > 10_000) throw new Error('Invalid rate, quantity or GST rate');
  const grossPaise = ratePaise * quantity;
  if (discountPaise < 0 || discountPaise > grossPaise) throw new Error('Discount must be between zero and the line amount');
  const taxablePaise = grossPaise - discountPaise;
  // Half-up in integers: floor((taxable × rate + 10_000) / 20_000), since each half-tax is taxable × rate / 20_000.
  const halfTax = Math.floor((taxablePaise * gstRateBp + 10_000) / 20_000);
  if (!Number.isSafeInteger(taxablePaise * gstRateBp)) throw new Error('Line amount is out of range');
  return { taxablePaise, cgstPaise: halfTax, sgstPaise: halfTax, amountPaise: taxablePaise + 2 * halfTax };
}

/** Financial year label (April–March) for a moment, using India time, e.g. "2026-27". */
export function financialYear(epochMs: number): string {
  const ist = new Date(epochMs + 330 * 60_000);
  const start = ist.getUTCMonth() >= 3 ? ist.getUTCFullYear() : ist.getUTCFullYear() - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

/** GST invoice number, at most 16 characters as GST rules require, e.g. "A/2026-27/0001". 1–2 character branch codes leave room for 99,999 invoices a year. */
export function invoiceNumber(branchCode: string, epochMs: number, sequence: number): string {
  if (!/^[A-Z0-9]{1,2}$/.test(branchCode) || !Number.isSafeInteger(sequence) || sequence < 1) throw new Error('Invalid invoice series');
  const value = `${branchCode}/${financialYear(epochMs)}/${String(sequence).padStart(4, '0')}`;
  if (value.length > 16) throw new Error('Invoice number exceeds 16 characters');
  return value;
}

const GSTIN_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** Validates a GSTIN's format and check character (for business customers' GSTINs on B2B invoices). */
export function isValidGstin(value: string): boolean {
  if (!/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(value)) return false;
  let sum = 0;
  for (let index = 0; index < 14; index++) {
    const product = GSTIN_CHARS.indexOf(value[index]!) * (index % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return GSTIN_CHARS[(36 - (sum % 36)) % 36] === value[14];
}
