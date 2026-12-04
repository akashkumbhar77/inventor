import { randomUUID } from 'node:crypto';
import type { CounterDatabase } from './sqlite.js';
import { verifyPin } from '../auth/pin.js';
import { isSessionValid, type Actor, type BranchGrant } from '../domain/permissions.js';

// Proposed 2026-11-28, owner to confirm: 5 wrong PINs lock that user on this counter for 5 minutes. No override yet.
export const MAX_PIN_ATTEMPTS = 5;
export const LOCKOUT_MS = 5 * 60 * 1000;

/** A user as provisioned by the central service after an online sign-in. */
export interface CachedUser {
  id: string;
  name: string;
  pinHash: string;
  grants: readonly BranchGrant[];
  /** Epoch ms of the last online sign-in; starts the 24-hour offline window. */
  onlineVerifiedAt: number;
  active: boolean;
}

/** Stores or refreshes a user from the central service. A fresh online verification clears any lockout. */
export function cacheUser(database: CounterDatabase, user: CachedUser): void {
  database.prepare(`
    INSERT INTO users (id, name, pin_hash, grants, online_verified_at, active) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (id) DO UPDATE SET name = excluded.name, pin_hash = excluded.pin_hash, grants = excluded.grants,
      online_verified_at = excluded.online_verified_at, active = excluded.active, failed_attempts = 0, locked_until = 0
  `).run(user.id, user.name, user.pinHash, JSON.stringify(user.grants), user.onlineVerifiedAt, user.active ? 1 : 0);
}

/** Names for the sign-in screen (tap your name, then enter your PIN). Never returns PIN material. */
export function listSignInUsers(database: CounterDatabase): { id: string; name: string }[] {
  return database.prepare('SELECT id, name FROM users WHERE active = 1 ORDER BY name').all()
    .map(row => ({ id: String(row.id), name: String(row.name) }));
}

const audit = (database: CounterDatabase, userId: string, action: string, now: number) =>
  database.prepare('INSERT INTO audit_events (id, user_id, action, entity_id, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(randomUUID(), userId, action, userId, new Date(now).toISOString());

/** Offline PIN sign-in against the cached user. Failed attempts are committed even though the call rejects. */
export async function signIn(database: CounterDatabase, userId: string, pin: string, now: number): Promise<Actor> {
  const device = database.prepare('SELECT last_seen_at, test_mode FROM devices').get();
  if (!device) throw new Error('Counter is not provisioned');
  if (now < Number(device.last_seen_at)) throw new Error('Counter clock is behind its last recorded time; correct the clock and sign in online');

  const user = database.prepare('SELECT pin_hash, grants, online_verified_at, failed_attempts, locked_until FROM users WHERE id = ? AND active = 1').get(userId);
  if (!user) throw new Error('Wrong PIN');
  const lockedUntil = Number(user.locked_until);
  if (now < lockedUntil) throw new Error(`Too many wrong PINs. Try again in ${Math.ceil((lockedUntil - now) / 60_000)} min`);

  // Checked before the PIN so an expired session reveals nothing about whether the PIN was right.
  const actor: Actor = { userId, grants: JSON.parse(String(user.grants)) as BranchGrant[], authenticatedAt: Number(user.online_verified_at), testMode: Number(device.test_mode) === 1 };
  if (!isSessionValid(actor, now)) throw new Error('Offline sign-in has expired; connect to the internet and sign in online');

  if (!(await verifyPin(pin, String(user.pin_hash)))) {
    // Atomic increment so overlapping attempts cannot share a stale count. Advancing last_seen_at means a clock moved
    // forward to skip a lockout cannot be moved back without tripping the clock check.
    // shortcut: a forward-moving clock still allows ~1,440 guesses per 24-hour window, unbounded in test mode (no expiry); at-rest PIN protection is the real fix.
    const result = database.prepare(`
      UPDATE users SET
        failed_attempts = CASE WHEN failed_attempts + 1 >= ? THEN 0 ELSE failed_attempts + 1 END,
        locked_until = CASE WHEN failed_attempts + 1 >= ? THEN ? ELSE locked_until END
      WHERE id = ? RETURNING locked_until`).get(MAX_PIN_ATTEMPTS, MAX_PIN_ATTEMPTS, now + LOCKOUT_MS, userId);
    const locked = Number(result?.locked_until) > now;
    database.prepare('UPDATE devices SET last_seen_at = MAX(last_seen_at, ?)').run(now);
    audit(database, userId, locked ? 'signin.locked' : 'signin.failed', now);
    throw new Error(locked ? 'Too many wrong PINs. Try again in 5 min' : 'Wrong PIN');
  }

  database.exec('BEGIN IMMEDIATE');
  try {
    database.prepare('UPDATE users SET failed_attempts = 0, locked_until = 0 WHERE id = ?').run(userId);
    database.prepare('UPDATE devices SET last_seen_at = MAX(last_seen_at, ?)').run(now);
    audit(database, userId, 'signin', now);
    database.exec('COMMIT');
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
  return actor;
}
