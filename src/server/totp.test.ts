import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { base32Decode, base32Encode, codeForStep, decryptSecret, encryptSecret, otpauthUri, stepAt, verifyCode } from './totp.js';

// RFC 6238 Appendix B, SHA-1, seed "12345678901234567890", 8 digits.
const RFC_SECRET = Buffer.from('12345678901234567890');
const VECTORS: [number, string][] = [[59, '94287082'], [1111111109, '07081804'], [1111111111, '14050471'], [1234567890, '89005924'], [2000000000, '69279037'], [20000000000, '65353130']];

describe('authenticator codes (RFC 6238)', () => {
  it.each(VECTORS)('matches the RFC test vector at %i seconds', (seconds, expected) => {
    expect(codeForStep(RFC_SECRET, stepAt(seconds * 1000), 8)).toBe(expected);
  });

  it('round-trips base32 as authenticator apps expect', () => {
    expect(base32Encode(RFC_SECRET)).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(base32Decode('gezd gnbv gy3t qojq gezd gnbv gy3t qojq')).toEqual(RFC_SECRET);
    const random = randomBytes(20);
    expect(base32Decode(base32Encode(random))).toEqual(random);
  });

  it('accepts one step of clock drift either way, refuses a replayed or older code', () => {
    const now = 1_795_000_000_000;
    const step = stepAt(now);
    expect(verifyCode(RFC_SECRET, codeForStep(RFC_SECRET, step), now, 0)).toBe(step);
    expect(verifyCode(RFC_SECRET, codeForStep(RFC_SECRET, step - 1), now, 0)).toBe(step - 1);
    expect(verifyCode(RFC_SECRET, codeForStep(RFC_SECRET, step + 1), now, 0)).toBe(step + 1);
    expect(verifyCode(RFC_SECRET, codeForStep(RFC_SECRET, step - 2), now, 0)).toBeNull();
    expect(verifyCode(RFC_SECRET, codeForStep(RFC_SECRET, step), now, step)).toBeNull();
    expect(verifyCode(RFC_SECRET, '12345', now, 0)).toBeNull();
  });

  it('encrypts the secret so a database copy alone does not reveal it, and detects tampering', () => {
    const key = randomBytes(32);
    const sealed = encryptSecret(key, RFC_SECRET);
    expect(sealed.includes(RFC_SECRET)).toBe(false);
    expect(decryptSecret(key, sealed)).toEqual(RFC_SECRET);
    sealed[sealed.length - 1]! ^= 1;
    expect(() => decryptSecret(key, sealed)).toThrow();
    expect(() => decryptSecret(randomBytes(32), encryptSecret(key, RFC_SECRET))).toThrow();
  });

  it('builds an otpauth link with the issuer and account', () => {
    expect(otpauthUri(RFC_SECRET, 'owner@example.com')).toBe('otpauth://totp/Stockroom%3Aowner%40example.com?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=Stockroom&algorithm=SHA1&digits=6&period=30');
  });
});
