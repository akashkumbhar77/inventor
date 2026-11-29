/**
 * Barcode helpers for keyboard-wedge scanners: USB/Bluetooth scanners that "type" the
 * code very quickly and finish with Enter. Hardware models and modes are not yet
 * confirmed (docs/BUSINESS_DECISIONS.md), so this assumes the common default setup.
 */

/**
 * Uppercases and strips spaces; returns '' for anything that cannot be a code. Works with any keyboard-mode
 * scanner: a symbology prefix (e.g. "]d2" from 2D scanners), brackets and GS separators are removed, and a
 * GS1 2D code (DataMatrix/QR starting with AI 01) is reduced to its product GTIN.
 */
export function normalizeCode(raw: string): string {
  let code = raw.trim().replace(/^\][A-Za-z][0-9A-Za-z]/, '').replace(/[\s()\u001d]+/g, '').toUpperCase();
  const gs1 = /^01(\d{14})/.exec(code);
  // Only AI 01 (14 fixed digits) is read; other GS1 data (batch, expiry, serial) is ignored.
  if (gs1 && code.length >= 16 && hasValidGtinCheckDigit(gs1[1]!)) code = gs1[1]!.startsWith('0') ? gs1[1]!.slice(1) : gs1[1]!;
  return /^[A-Z0-9-]{4,32}$/.test(code) ? code : '';
}

/** GTIN check digit (EAN-8, UPC-A, EAN-13, GTIN-14). */
export function hasValidGtinCheckDigit(digits: string): boolean {
  if (!/^\d{8}$|^\d{12,14}$/.test(digits)) return false;
  const body = digits.slice(0, -1);
  let sum = 0;
  for (let index = 0; index < body.length; index += 1) {
    const fromRight = body.length - index;
    sum += Number(body[index]) * (fromRight % 2 === 1 ? 3 : 1);
  }
  return (10 - (sum % 10)) % 10 === Number(digits.at(-1));
}

/** A manufacturer box barcode (GTIN: 8, 12, 13 or 14 digits with a valid check digit). Only these may be added or linked from a scan. */
export function isBoxBarcode(code: string): boolean {
  return /^\d+$/.test(code) && [8, 12, 13, 14].includes(code.length) && hasValidGtinCheckDigit(code);
}

/** A 15-digit code passing the Luhn check: a phone's IMEI, which identifies one unit, not a product. */
export function looksLikeImei(code: string): boolean {
  if (!/^\d{15}$/.test(code)) return false;
  let sum = 0;
  for (let index = 0; index < 15; index += 1) {
    let digit = Number(code[14 - index]);
    if (index % 2 === 1) digit = digit * 2 > 9 ? digit * 2 - 9 : digit * 2;
    sum += digit;
  }
  return sum % 10 === 0;
}

/**
 * A product barcode may be a GTIN (8, 12, 13 or 14 digits, check digit verified so a
 * misread is caught) or a shop label code of 4–32 letters, digits or hyphens.
 */
export function validateBarcode(raw: string): { code: string } | { error: string } {
  const code = normalizeCode(raw);
  if (!code) return { error: 'Barcode must be 4–32 letters, digits or hyphens.' };
  if (/^\d+$/.test(code) && [8, 12, 13, 14].includes(code.length) && !hasValidGtinCheckDigit(code)) {
    return { error: 'This barcode number has an invalid check digit. Scan it again or check the digits.' };
  }
  if (looksLikeImei(code)) return { error: 'This looks like a phone IMEI, not the product barcode. Scan the product barcode (EAN) on the box instead.' };
  return { code };
}

/** Finds a product by barcode first, then by SKU (shop labels often print the SKU). */
export function findByCode<T extends { sku: string; barcodes?: readonly string[] }>(products: readonly T[], raw: string): T | undefined {
  const code = normalizeCode(raw);
  if (!code) return undefined;
  return products.find(product => product.barcodes?.includes(code)) ?? products.find(product => product.sku === code);
}

/** True when a code is clearly machine-read: 8+ digits, a valid GTIN or an IMEI, however slowly it arrived. */
export const looksScanned = (code: string): boolean => /^\d{8,}$/.test(code);

/**
 * Tells a scan from human typing for any keyboard-mode scanner (USB, Bluetooth or 2.4 GHz). A scan ends with Enter
 * and is either a fast burst or, for slower wireless scanners, a code that only a scanner would produce (8+ digits).
 */
export class ScanDetector {
  private buffer = '';
  private last = 0;
  private slowest = 0;

  constructor(private readonly fastGapMs = 50, private readonly minLength = 4, private readonly idleResetMs = 1000) {}

  /** Feed one key; returns the scanned code when Enter completes a scan. */
  feed(key: string, timeMs: number): string | null {
    if (key === 'Enter') {
      const code = this.buffer.length >= this.minLength ? normalizeCode(this.buffer) : '';
      const fast = this.slowest <= this.fastGapMs;
      this.buffer = '';
      this.slowest = 0;
      return code && (fast || looksScanned(code)) ? code : null;
    }
    if (key.length !== 1) return null;
    const gap = timeMs - this.last;
    this.last = timeMs;
    if (!this.buffer || gap > this.idleResetMs) {
      this.buffer = key;
      this.slowest = 0;
      return null;
    }
    this.buffer += key;
    this.slowest = Math.max(this.slowest, gap);
    return null;
  }
}
