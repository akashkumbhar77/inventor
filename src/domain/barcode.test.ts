import { describe, expect, it } from 'vitest';
import { ScanDetector, findByCode, hasValidGtinCheckDigit, normalizeCode, validateBarcode } from './barcode.js';

describe('barcodes', () => {
  it('verifies GTIN check digits', () => {
    expect(hasValidGtinCheckDigit('2004000000075')).toBe(true);
    expect(hasValidGtinCheckDigit('2004000000076')).toBe(false);
    expect(hasValidGtinCheckDigit('96385074')).toBe(true);
    expect(hasValidGtinCheckDigit('036000291452')).toBe(true);
  });

  it('accepts GTINs with valid check digits and shop label codes', () => {
    expect(validateBarcode(' 2004000000075 ')).toEqual({ code: '2004000000075' });
    expect(validateBarcode('2004000000076')).toHaveProperty('error');
    expect(validateBarcode('demo-charger-01')).toEqual({ code: 'DEMO-CHARGER-01' });
    expect(validateBarcode('ab')).toHaveProperty('error');
    expect(normalizeCode('<script>')).toBe('');
  });

  it('finds a product by barcode, then by SKU', () => {
    const products = [{ sku: 'DEMO-CABLE-01', barcodes: ['2004000000075', '2004000000082'] }, { sku: 'DEMO-PHONE-01' }];
    expect(findByCode(products, '2004000000075')?.sku).toBe('DEMO-CABLE-01');
    expect(findByCode(products, '2004000000082')?.sku).toBe('DEMO-CABLE-01');
    expect(findByCode(products, 'demo-phone-01')?.sku).toBe('DEMO-PHONE-01');
    expect(findByCode(products, '9999')).toBeUndefined();
  });

  it('detects a fast scanner burst but ignores slow typing', () => {
    const detector = new ScanDetector();
    let time = 1000;
    for (const key of '2004000000075') expect(detector.feed(key, (time += 8))).toBeNull();
    expect(detector.feed('Enter', (time += 8))).toBe('2004000000075');
    for (const key of 'hello') detector.feed(key, (time += 200));
    expect(detector.feed('Enter', (time += 200))).toBeNull();
    expect(detector.feed('Shift', time)).toBeNull();
  });

  it('accepts a slow wireless scanner by content, but not slow typed words', () => {
    const detector = new ScanDetector();
    let time = 1000;
    for (const key of '2004000000075') detector.feed(key, (time += 120)); // 120 ms per character
    expect(detector.feed('Enter', (time += 120))).toBe('2004000000075');
    for (const key of 'DEMO-1') detector.feed(key, (time += 120));
    expect(detector.feed('Enter', (time += 120))).toBeNull();
  });

  it('reads the product GTIN from GS1 2D codes and strips scanner prefixes', () => {
    expect(normalizeCode(']d2010400638133393117271231\u001d10LOT42')).toBe('4006381333931'); // GTIN-14 with leading 0
    expect(normalizeCode('(01)04006381333931(17)271231')).toBe('4006381333931');
    expect(normalizeCode(']C14006381333931')).toBe('4006381333931');
    expect(normalizeCode('0119501234567890')).toBe('0119501234567890'); // invalid GTIN inside: left alone
  });
});

describe('IMEI detection', () => {
  it('recognises a Luhn-valid 15-digit IMEI and refuses it as a product barcode', async () => {
    const { looksLikeImei, validateBarcode } = await import('./barcode.js');
    expect(looksLikeImei('490154203237518')).toBe(true); // standard IMEI example
    expect(looksLikeImei('490154203237517')).toBe(false);
    expect(validateBarcode('490154203237518')).toEqual({ error: expect.stringContaining('IMEI') });
    expect(validateBarcode('4006381333931')).toEqual({ code: '4006381333931' }); // EAN-13
  });
});

describe('box barcode', () => {
  it('accepts only check-digit-valid GTINs, not typed words or serials', async () => {
    const { isBoxBarcode } = await import('./barcode.js');
    expect(isBoxBarcode('4006381333931')).toBe(true);
    expect(isBoxBarcode('96385074')).toBe(true);
    expect(isBoxBarcode('4006381333932')).toBe(false);
    expect(isBoxBarcode('REDMI')).toBe(false);
    expect(isBoxBarcode('123456789012345')).toBe(false);
  });
});
