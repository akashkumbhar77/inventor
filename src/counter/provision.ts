import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { hashPin, isValidPin } from '../auth/pin.js';
import { cacheUser } from './auth.js';

export const BRANCH_CODES = ['A', 'B'] as const;
export type BranchCode = (typeof BRANCH_CODES)[number];

export interface CounterSetup {
  branchCode: BranchCode;
  ownerName: string;
  pin: string;
}

export const isProvisioned = (database: DatabaseSync): boolean => database.prepare('SELECT COUNT(*) AS n FROM devices').get()!.n !== 0;

/**
 * First-run setup of a fresh counter: picks its branch (and so its invoice series) and creates the owner.
 * shortcut: stands in for central-server provisioning; replace once the server can provision counters and staff.
 * Works only once: a counter that already has a device row is refused, so setup can never reassign a branch.
 */
export async function provisionCounter(database: DatabaseSync, setup: CounterSetup, now: number): Promise<void> {
  if (!BRANCH_CODES.includes(setup.branchCode)) throw new Error('Choose branch A or B');
  const ownerName = setup.ownerName.trim();
  if (ownerName.length === 0 || ownerName.length > 60) throw new Error('Enter the owner\'s name (up to 60 characters)');
  if (!isValidPin(setup.pin)) throw new Error('PIN must be exactly 6 digits');
  const pinHash = await hashPin(setup.pin); // before the transaction: hashing is slow and must not hold the write lock

  const branchId = `branch-${setup.branchCode.toLowerCase()}`;
  const userId = randomUUID();
  database.exec('BEGIN IMMEDIATE');
  try {
    if (isProvisioned(database)) throw new Error('This counter is already set up');
    database.prepare('INSERT INTO devices (id, branch_id, branch_code, last_seen_at) VALUES (?, ?, ?, ?)').run(randomUUID(), branchId, setup.branchCode, now);
    cacheUser(database, { id: userId, name: ownerName, pinHash, grants: [{ branchId, role: 'owner' }], onlineVerifiedAt: now, active: true });
    database.prepare("INSERT INTO audit_events (id, user_id, action, entity_id, created_at) VALUES (?, ?, 'counter.provisioned', ?, ?)")
      .run(randomUUID(), userId, branchId, new Date(now).toISOString());
    database.exec('COMMIT');
  } catch (error) {
    database.exec('ROLLBACK');
    throw error;
  }
}
