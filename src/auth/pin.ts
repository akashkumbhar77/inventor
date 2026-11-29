import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

// Versioned format so stored hashes can later be wrapped with a device key (go-live blocker) or re-parameterised.
const FORMAT = 'pin-scrypt-v1';
const N = 2 ** 15;
const R = 8;
const P = 1;
const KEY_LENGTH = 32;
const MAX_MEMORY = 64 * 1024 * 1024; // N=2^15, r=8 needs ~32 MiB; Node's default limit is exactly 32 MiB.

export const isValidPin = (pin: unknown): pin is string => typeof pin === 'string' && /^\d{6}$/.test(pin);

function derive(pin: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(pin, salt, KEY_LENGTH, { N, r: R, p: P, maxmem: MAX_MEMORY }, (error, key) => (error ? reject(error) : resolve(key)));
  });
}

/** Hashes a 6-digit PIN. Intended for the central service when a user's PIN is set. */
export async function hashPin(pin: string): Promise<string> {
  if (!isValidPin(pin)) throw new Error('PIN must be exactly 6 digits');
  const salt = randomBytes(16);
  const key = await derive(pin, salt);
  return [FORMAT, N, R, P, salt.toString('base64'), key.toString('base64')].join('$');
}

export async function verifyPin(pin: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== FORMAT || parts[1] !== String(N) || parts[2] !== String(R) || parts[3] !== String(P)) {
    throw new Error('Unsupported PIN hash format');
  }
  if (!isValidPin(pin)) return false;
  const expected = Buffer.from(parts[5]!, 'base64');
  const actual = await derive(pin, Buffer.from(parts[4]!, 'base64'));
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

const PASSWORD_FORMAT = 'password-scrypt-v1';
/** Owner web passwords (D8): same scrypt parameters as PINs, separate format tag. Proposed minimum length 12. */
export const MIN_PASSWORD_LENGTH = 12;

export async function hashPassword(password: string): Promise<string> {
  if (password.length < MIN_PASSWORD_LENGTH || password.length > 200) throw new Error(`Password must be ${MIN_PASSWORD_LENGTH} to 200 characters`);
  const salt = randomBytes(16);
  const key = await derive(password, salt);
  return [PASSWORD_FORMAT, N, R, P, salt.toString('base64'), key.toString('base64')].join('$');
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== PASSWORD_FORMAT || parts[1] !== String(N) || parts[2] !== String(R) || parts[3] !== String(P)) {
    throw new Error('Unsupported password hash format');
  }
  if (password.length > 200) return false;
  const expected = Buffer.from(parts[5]!, 'base64');
  const actual = await derive(password, Buffer.from(parts[4]!, 'base64'));
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
