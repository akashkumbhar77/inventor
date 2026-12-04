import type { CounterDatabase } from './sqlite.js';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { hashPin, verifyPin } from '../auth/pin.js';
import { OFFLINE_SESSION_MS } from '../domain/permissions.js';
import { LOCKOUT_MS, MAX_PIN_ATTEMPTS, cacheUser, listSignInUsers, signIn } from './auth.js';
import { openCounterDatabase } from './database.js';
import { createCounterSession } from './session.js';
import { TEST_SHOP } from './test-fixtures.js';

const NOW = Date.parse('2026-11-28T10:00:00Z');
const PIN = '482913';
let pinHash = '';
const open: CounterDatabase[] = [];

beforeAll(async () => {
  pinHash = await hashPin(PIN);
});

function provisioned(overrides: { onlineVerifiedAt?: number; active?: boolean } = {}): CounterDatabase {
  const database = openCounterDatabase(':memory:', { now: NOW - 3_600_000 });
  open.push(database);
  database.exec(`
    INSERT INTO devices (id, branch_id, branch_code) VALUES ('device-a', 'branch-a', 'A');
    INSERT INTO products (sku, name, price_paise, price_version, active, hsn_code, gst_rate_bp) VALUES ('DEMO-CABLE-01', 'Demo USB-C cable', 29900, 1, 1, '8544', 1800);
    INSERT INTO inventory (branch_id, sku, quantity) VALUES ('branch-a', 'DEMO-CABLE-01', 10);
  `);
  cacheUser(database, {
    id: 'user-cashier-a', name: 'Demo Cashier', pinHash, grants: [{ branchId: 'branch-a', role: 'cashier' }],
    onlineVerifiedAt: overrides.onlineVerifiedAt ?? NOW - 60_000, active: overrides.active ?? true,
  });
  return database;
}

const failures = (database: CounterDatabase) => database.prepare("SELECT action FROM audit_events WHERE action LIKE 'signin.%'").all().map(row => row.action);

afterEach(() => open.splice(0).forEach(database => database.close()));

describe('PIN hashing', () => {
  it('verifies the right PIN only and salts each hash', async () => {
    expect(await verifyPin(PIN, pinHash)).toBe(true);
    expect(await verifyPin('482914', pinHash)).toBe(false);
    expect(await verifyPin('12345', pinHash)).toBe(false);
    expect(await hashPin(PIN)).not.toBe(pinHash);
    await expect(hashPin('12ab56')).rejects.toThrow('6 digits');
    await expect(verifyPin(PIN, 'plain-text')).rejects.toThrow('Unsupported');
  });
});

describe('counter PIN sign-in', () => {
  it('signs in with the cached grants and lists names without PIN material', async () => {
    const database = provisioned();
    expect(listSignInUsers(database)).toEqual([{ id: 'user-cashier-a', name: 'Demo Cashier' }]);
    const actor = await signIn(database, 'user-cashier-a', PIN, NOW);
    expect(actor).toEqual({ userId: 'user-cashier-a', grants: [{ branchId: 'branch-a', role: 'cashier' }], authenticatedAt: NOW - 60_000, testMode: true });
  });

  it('locks after repeated wrong PINs, persists failures, skips PIN checks while locked, then unlocks', async () => {
    const database = provisioned();
    for (let attempt = 1; attempt < MAX_PIN_ATTEMPTS; attempt++) {
      await expect(signIn(database, 'user-cashier-a', '000000', NOW)).rejects.toThrow('Wrong PIN');
    }
    await expect(signIn(database, 'user-cashier-a', '000000', NOW)).rejects.toThrow('Too many wrong PINs');
    expect(failures(database)).toEqual([...Array(MAX_PIN_ATTEMPTS - 1).fill('signin.failed'), 'signin.locked']);

    await expect(signIn(database, 'user-cashier-a', PIN, NOW + 1_000)).rejects.toThrow('Too many wrong PINs');
    // A corrupt hash would make verifyPin throw; the lock message proves the PIN is not even checked while locked.
    database.prepare("UPDATE users SET pin_hash = 'corrupt'").run();
    await expect(signIn(database, 'user-cashier-a', PIN, NOW + 1_000)).rejects.toThrow('Too many wrong PINs');
    database.prepare('UPDATE users SET pin_hash = ?').run(pinHash);

    await expect(signIn(database, 'user-cashier-a', PIN, NOW + LOCKOUT_MS)).resolves.toMatchObject({ userId: 'user-cashier-a' });
    expect(database.prepare('SELECT failed_attempts, locked_until FROM users').get()).toEqual({ failed_attempts: 0, locked_until: 0 });
  });

  it('has no 24-hour limit while the counter is in test mode', async () => {
    const database = provisioned({ onlineVerifiedAt: NOW - 30 * OFFLINE_SESSION_MS });
    await expect(signIn(database, 'user-cashier-a', PIN, NOW)).resolves.toMatchObject({ testMode: true });
    await expect(signIn(database, 'user-cashier-a', '000000', NOW)).rejects.toThrow('Wrong PIN');
  });

  it('requires online sign-in once the 24-hour offline window has passed', async () => {
    const database = provisioned({ onlineVerifiedAt: NOW - OFFLINE_SESSION_MS });
    database.exec('UPDATE devices SET test_mode = 0');
    const seenBefore = database.prepare('SELECT last_seen_at FROM devices').get();
    await expect(signIn(database, 'user-cashier-a', PIN, NOW)).rejects.toThrow('sign in online');
    await expect(signIn(database, 'user-cashier-a', '000000', NOW)).rejects.toThrow('sign in online');
    expect(database.prepare('SELECT COUNT(*) AS n FROM audit_events').get()!.n).toBe(0);
    expect(database.prepare('SELECT last_seen_at FROM devices').get()).toEqual(seenBefore);
  });

  it('counts overlapping wrong attempts atomically and blocks parallel attempts through the session', async () => {
    const database = provisioned();
    await Promise.allSettled(Array.from({ length: MAX_PIN_ATTEMPTS }, () => signIn(database, 'user-cashier-a', '000000', NOW)));
    await expect(signIn(database, 'user-cashier-a', PIN, NOW)).rejects.toThrow('Too many wrong PINs');

    const other = provisioned();
    const session = createCounterSession(other, TEST_SHOP, () => NOW);
    const results = await Promise.allSettled(Array.from({ length: 10 }, () => session.signIn('user-cashier-a', '000000')));
    expect(results.filter(r => r.status === 'rejected' && String(r.reason).includes('already in progress'))).toHaveLength(9);
    expect(failures(other)).toEqual(['signin.failed']);
  });

  it('cannot skip a lockout by moving the clock forward and back', async () => {
    const database = provisioned();
    await expect(signIn(database, 'user-cashier-a', '000000', NOW + 10 * 60_000)).rejects.toThrow('Wrong PIN');
    await expect(signIn(database, 'user-cashier-a', PIN, NOW)).rejects.toThrow('clock is behind');
  });

  it('rejects inactive users, a clock moved back, and an unprovisioned counter', async () => {
    await expect(signIn(provisioned({ active: false }), 'user-cashier-a', PIN, NOW)).rejects.toThrow('Wrong PIN');
    const database = provisioned();
    await signIn(database, 'user-cashier-a', PIN, NOW + 30_000);
    await expect(signIn(database, 'user-cashier-a', PIN, NOW)).rejects.toThrow('clock is behind');
    const empty = openCounterDatabase(':memory:');
    open.push(empty);
    await expect(signIn(empty, 'user-cashier-a', PIN, NOW)).rejects.toThrow('not provisioned');
  });
});

describe('counter session', () => {
  it('refuses to sell before sign-in and after sign-out, and takes the branch from the counter', async () => {
    const database = provisioned();
    const session = createCounterSession(database, TEST_SHOP, () => NOW);
    const request = { checkoutId: 'c-1', lines: [{ sku: 'DEMO-CABLE-01', quantity: 1 }], payment: { method: 'cash', tenderedPaise: 40000 } } as const;
    expect(() => session.completeSale(request)).toThrow('Sign in first');

    const capabilities = await session.signIn('user-cashier-a', PIN);
    expect(capabilities.discountLimitBasisPoints).toBe(0);
    expect(session.completeSale(request)).toMatchObject({ invoiceNumber: 'A/2026-27/0001', totalPaise: 35282, changePaise: 4718 });
    expect(database.prepare('SELECT branch_id, user_id FROM sales').get()).toEqual({ branch_id: 'branch-a', user_id: 'user-cashier-a' });

    session.signOut();
    expect(() => session.completeSale({ ...request, checkoutId: 'c-2' })).toThrow('Sign in first');
    await expect(session.signIn('user-cashier-a', '000000')).rejects.toThrow('Wrong PIN');
    expect(() => session.completeSale({ ...request, checkoutId: 'c-3' })).toThrow('Sign in first');
  });
});
