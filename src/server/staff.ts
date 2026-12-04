import { hashPin, isValidPin } from '../auth/pin.js';
import { ASSIGNABLE_ROLES } from '../domain/permissions.js';
import { BRANCHES, OwnerInputError } from './owner.js';
import type { SqlRunner, SyncDatabase } from './sync.js';

export const STAFF_ROLES = ASSIGNABLE_ROLES;
export type StaffRole = (typeof STAFF_ROLES)[number];

/** What the owner app shows. Never the PIN or its hash. */
export interface StaffView {
  id: string;
  name: string;
  role: StaffRole;
  branchIds: string[];
  active: boolean;
  updatedAt: Date;
}

/** One branch's view of a staff member, as a counter stores it. Full state, so applying it twice is harmless. */
export interface StaffChange {
  staffId: string;
  name: string;
  pinHash: string;
  grants: { branchId: string; role: StaffRole }[];
  active: boolean;
  /** A new PIN clears that person's lockout on the counter. */
  pinChanged: boolean;
}

// Any constant works: it only serialises feed writers so feed rows commit in sequence order (a counter that has read
// past row N must never later find a row below N commit).
const FEED_LOCK = 4_242_001;
/** Call inside the transaction before inserting into downlink_change. */
export const lockFeed = (tx: SqlRunner) => tx.query('SELECT pg_advisory_xact_lock($1)', [FEED_LOCK]);

type StaffRow = { id: string; name: string; role: StaffRole; branch_ids: string[]; pin_hash: string; active: boolean; updated_at: Date };
const view = (row: StaffRow): StaffView => ({ id: row.id, name: row.name, role: row.role, branchIds: row.branch_ids, active: row.active, updatedAt: row.updated_at });

function check(input: { name?: string; role?: string; branchIds?: string[]; pin?: string }): void {
  if (input.name !== undefined && (!input.name.trim() || input.name.trim().length > 60)) throw new OwnerInputError('Enter a name (up to 60 characters)');
  if (input.role !== undefined && !(STAFF_ROLES as readonly string[]).includes(input.role)) throw new OwnerInputError('Choose a supported staff role');
  if (input.branchIds !== undefined && (input.branchIds.length === 0 || input.branchIds.some(id => !(BRANCHES as readonly string[]).includes(id)))) throw new OwnerInputError('Choose at least one branch');
  if (input.pin !== undefined && !isValidPin(input.pin)) throw new OwnerInputError('The PIN must be exactly 6 digits');
}

/** Writes one feed row per branch the change affects. A branch the person no longer works at gets them as inactive. */
async function publish(tx: SqlRunner, row: StaffRow, branches: Iterable<string>, pinChanged: boolean, now: Date): Promise<void> {
  await lockFeed(tx);
  for (const branchId of new Set(branches)) {
    const worksHere = row.branch_ids.includes(branchId);
    const change: StaffChange = {
      staffId: row.id, name: row.name, pinHash: row.pin_hash, grants: worksHere ? [{ branchId, role: row.role }] : [],
      active: row.active && worksHere, pinChanged,
    };
    await tx.query("INSERT INTO downlink_change (branch_id, kind, entity_id, payload, created_at) VALUES ($1, 'staff.upsert', $2, $3, $4)", [branchId, row.id, JSON.stringify(change), now]);
  }
}

export async function listStaff(db: SqlRunner): Promise<StaffView[]> {
  return (await db.query<StaffRow>('SELECT * FROM staff ORDER BY active DESC, name')).rows.map(view);
}

export async function createStaff(db: SyncDatabase, input: { name: string; role: string; branchIds: string[]; pin: string; now: Date }): Promise<StaffView> {
  check(input);
  const pinHash = await hashPin(input.pin);
  return db.transaction(async tx => {
    const [row] = (await tx.query<StaffRow>(`INSERT INTO staff (name, role, branch_ids, pin_hash, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $5) RETURNING *`,
      [input.name.trim(), input.role, input.branchIds, pinHash, input.now])).rows;
    await publish(tx, row!, row!.branch_ids, true, input.now);
    return view(row!);
  });
}

/** Any subset of fields; a new PIN replaces the old one. Deactivating keeps the record (bills still name the person). */
export async function updateStaff(db: SyncDatabase, staffId: string, input: { name?: string; role?: string; branchIds?: string[]; active?: boolean; pin?: string; now: Date }): Promise<StaffView> {
  check(input);
  const pinHash = input.pin === undefined ? undefined : await hashPin(input.pin);
  return db.transaction(async tx => {
    const [before] = (await tx.query<StaffRow>('SELECT * FROM staff WHERE id = $1 FOR UPDATE', [staffId])).rows;
    if (!before) throw new OwnerInputError('That staff member no longer exists');
    const [row] = (await tx.query<StaffRow>(`UPDATE staff SET name = $2, role = $3, branch_ids = $4, active = $5, pin_hash = $6, updated_at = $7 WHERE id = $1 RETURNING *`,
      [staffId, input.name?.trim() ?? before.name, input.role ?? before.role, input.branchIds ?? before.branch_ids, input.active ?? before.active, pinHash ?? before.pin_hash, input.now])).rows;
    await publish(tx, row!, [...before.branch_ids, ...row!.branch_ids], pinHash !== undefined, input.now);
    return view(row!);
  });
}

/** Changes for one branch after a cursor, oldest first. */
export async function changesFor(db: SqlRunner, branchId: string, after: number, limit: number): Promise<{ changes: { seq: number; kind: string; payload: unknown }[]; hasMore: boolean }> {
  const { rows } = await db.query<{ seq: string | number; kind: string; payload: unknown }>(
    'SELECT seq, kind, payload FROM downlink_change WHERE branch_id = $1 AND seq > $2 ORDER BY seq LIMIT $3', [branchId, after, limit + 1]);
  return { changes: rows.slice(0, limit).map(row => ({ seq: Number(row.seq), kind: row.kind, payload: row.payload })), hasMore: rows.length > limit };
}
