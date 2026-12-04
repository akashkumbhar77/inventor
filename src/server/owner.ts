import { createHash, randomBytes, randomInt } from 'node:crypto';
import { hashPassword, MIN_PASSWORD_LENGTH, verifyPassword } from '../auth/pin.js';
import { hashDeviceSecret, type SqlRunner, type SyncDatabase } from './sync.js';
import { decryptSecret, encryptSecret, newTotpSecret, otpauthUri, base32Encode, verifyCode } from './totp.js';

/** Proposed limits (owner to confirm; recorded in business decisions). */
export const OWNER_LIMITS = {
  maxFailures: 5,
  lockMs: 15 * 60_000,
  sessionMs: 12 * 3_600_000,
  idleMs: 2 * 3_600_000,
  setupLinkMs: 24 * 3_600_000,
  enrolmentMs: 15 * 60_000,
};
export const BRANCHES = ['branch-a', 'branch-b'] as const;

/** One message for every sign-in failure, so it never reveals whether the email exists or which factor was wrong. */
export class OwnerAuthError extends Error {
  constructor(readonly reason: string) {
    super('Email, password or authenticator code is wrong, or the account is locked for a few minutes.');
  }
}
export class OwnerInputError extends Error {}

const sha256 = (text: string) => createHash('sha256').update(text).digest();
const token = () => randomBytes(32).toString('base64url');
// A fixed hash so an unknown email still costs one scrypt run.
const DUMMY_HASH = await hashPassword('timing-equaliser-not-a-password');

export interface OwnerView {
  id: string;
  email: string;
  name: string;
}

/**
 * Creates the owner account if needed (inactive) and a one-time setup link. Used for first setup and for recovery
 * (lost phone or password): completing the link replaces the password and authenticator and ends all sessions.
 */
export async function createSetupLink(db: SyncDatabase, input: { email: string; name: string; now: Date }): Promise<{ token: string; ownerId: string; expiresAt: Date; created: boolean }> {
  const email = input.email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new OwnerInputError('Enter a valid email address');
  if (!input.name.trim()) throw new OwnerInputError('Enter the owner\'s name');
  const secret = token();
  const expiresAt = new Date(input.now.getTime() + OWNER_LIMITS.setupLinkMs);
  return db.transaction(async tx => {
    const inserted = (await tx.query<{ id: string }>('INSERT INTO owner_account (email, name) VALUES ($1, $2) ON CONFLICT (email) DO NOTHING RETURNING id', [email, input.name.trim()])).rows;
    const ownerId = inserted[0]?.id ?? (await tx.query<{ id: string }>('SELECT id FROM owner_account WHERE email = $1', [email])).rows[0]!.id;
    // Only the newest link works.
    await tx.query('UPDATE owner_setup_link SET used_at = $2 WHERE owner_id = $1 AND used_at IS NULL', [ownerId, input.now]);
    await tx.query('INSERT INTO owner_setup_link (token_hash, owner_id, expires_at) VALUES ($1, $2, $3)', [sha256(secret), ownerId, expiresAt]);
    return { token: secret, ownerId, expiresAt, created: inserted.length > 0 };
  });
}

async function openLink(tx: SqlRunner, setupToken: string, now: Date) {
  const [link] = (await tx.query<{ owner_id: string; pending_totp_enc: Uint8Array | null; email: string }>(`SELECT l.owner_id, l.pending_totp_enc, o.email FROM owner_setup_link l JOIN owner_account o ON o.id = l.owner_id
    WHERE l.token_hash = $1 AND l.used_at IS NULL AND l.expires_at > $2 FOR UPDATE OF l`, [sha256(setupToken), now])).rows;
  if (!link) throw new OwnerInputError('This setup link has expired or was already used. Ask for a new one.');
  return link;
}

/** Offers a new authenticator secret on the link (shown once in the browser, as text and an otpauth link). */
export async function startSetup(db: SyncDatabase, key: Buffer, setupToken: string, now: Date): Promise<{ email: string; secret: string; otpauth: string }> {
  return db.transaction(async tx => {
    const link = await openLink(tx, setupToken, now);
    const secret = newTotpSecret();
    await tx.query('UPDATE owner_setup_link SET pending_totp_enc = $2 WHERE token_hash = $1', [sha256(setupToken), encryptSecret(key, secret)]);
    return { email: link.email, secret: base32Encode(secret), otpauth: otpauthUri(secret, link.email) };
  });
}

/** Sets the password and activates the authenticator once a working code proves it was added. Ends any old sessions. */
export async function completeSetup(db: SyncDatabase, key: Buffer, input: { setupToken: string; password: string; totpCode: string; now: Date }): Promise<OwnerView> {
  if (input.password.length < MIN_PASSWORD_LENGTH) throw new OwnerInputError(`Use a password of at least ${MIN_PASSWORD_LENGTH} characters`);
  const passwordHash = await hashPassword(input.password);
  return db.transaction(async tx => {
    const link = await openLink(tx, input.setupToken, input.now);
    if (!link.pending_totp_enc) throw new OwnerInputError('Open the setup page again to get the authenticator key');
    const step = verifyCode(decryptSecret(key, link.pending_totp_enc), input.totpCode.trim(), input.now.getTime(), 0);
    if (step === null) throw new OwnerInputError('That code does not match. Check the authenticator app shows Stockroom and try the current code.');
    const [owner] = (await tx.query<{ id: string; email: string; name: string }>(`UPDATE owner_account SET password_hash = $2, totp_secret_enc = $3, totp_last_step = $4, active = true, failed_attempts = 0, locked_until = NULL
      WHERE id = $1 RETURNING id, email, name`, [link.owner_id, passwordHash, link.pending_totp_enc, step])).rows;
    await tx.query('UPDATE owner_setup_link SET used_at = $2 WHERE token_hash = $1', [sha256(input.setupToken), input.now]);
    await tx.query('DELETE FROM owner_session WHERE owner_id = $1', [link.owner_id]);
    return owner!;
  });
}

/** Password and authenticator code; locks the account after repeated failures. Returns a session token for the cookie. */
export async function signIn(db: SyncDatabase, key: Buffer, input: { email: string; password: string; totpCode: string; now: Date }): Promise<{ token: string; owner: OwnerView; expiresAt: Date }> {
  const email = input.email.trim().toLowerCase();
  const [owner] = (await db.query<{ id: string; email: string; name: string; password_hash: string | null; totp_secret_enc: Uint8Array | null; totp_last_step: string | number; active: boolean; locked_until: Date | null }>(
    'SELECT id, email, name, password_hash, totp_secret_enc, totp_last_step, active, locked_until FROM owner_account WHERE email = $1', [email])).rows;
  if (!owner || !owner.active || !owner.password_hash || !owner.totp_secret_enc) {
    await verifyPassword(input.password, DUMMY_HASH);
    throw new OwnerAuthError(owner ? 'inactive' : 'unknown_email');
  }
  if (owner.locked_until && owner.locked_until > input.now) throw new OwnerAuthError('locked');
  const passwordOk = await verifyPassword(input.password, owner.password_hash);
  const step = passwordOk ? verifyCode(decryptSecret(key, owner.totp_secret_enc), input.totpCode.trim(), input.now.getTime(), Number(owner.totp_last_step)) : null;
  if (step === null) {
    // After a lock has run out, counting starts again from one rather than relocking on the next mistake.
    await db.query(`UPDATE owner_account SET
      failed_attempts = CASE WHEN locked_until <= $4 THEN 1 ELSE failed_attempts + 1 END,
      locked_until = CASE WHEN (CASE WHEN locked_until <= $4 THEN 1 ELSE failed_attempts + 1 END) >= $2 THEN $3::timestamptz
        WHEN locked_until <= $4 THEN NULL ELSE locked_until END
      WHERE id = $1`, [owner.id, OWNER_LIMITS.maxFailures, new Date(input.now.getTime() + OWNER_LIMITS.lockMs), input.now]);
    throw new OwnerAuthError(passwordOk ? 'wrong_code' : 'wrong_password');
  }
  const session = token();
  const expiresAt = new Date(input.now.getTime() + OWNER_LIMITS.sessionMs);
  return db.transaction(async tx => {
    // Claiming the step atomically stops the same code being used twice, even by two requests at once.
    const claimed = await tx.query('UPDATE owner_account SET totp_last_step = $2, failed_attempts = 0, locked_until = NULL WHERE id = $1 AND totp_last_step < $2 RETURNING id', [owner.id, step]);
    if (claimed.rows.length === 0) throw new OwnerAuthError('code_reused');
    await tx.query('INSERT INTO owner_session (token_hash, owner_id, created_at, last_seen_at, expires_at) VALUES ($1, $2, $3, $3, $4)', [sha256(session), owner.id, input.now, expiresAt]);
    return { token: session, owner: { id: owner.id, email: owner.email, name: owner.name }, expiresAt };
  });
}

/** The signed-in owner for a session token, or null if it is unknown, expired or idle too long. */
export async function authenticateOwner(db: SqlRunner, sessionToken: string, now: Date, options: { background?: boolean } = {}): Promise<OwnerView | null> {
  // Automatic page refreshes check the session without counting as activity, so an open tab still idles out.
  const [owner] = (await db.query<OwnerView>(`UPDATE owner_session s SET last_seen_at = ${options.background ? 's.last_seen_at' : '$2'} FROM owner_account o
    WHERE s.token_hash = $1 AND o.id = s.owner_id AND o.active AND s.expires_at > $2 AND s.last_seen_at > $3
    RETURNING o.id, o.email, o.name`, [sha256(sessionToken), now, new Date(now.getTime() - OWNER_LIMITS.idleMs)])).rows;
  return owner ?? null;
}

export async function signOut(db: SqlRunner, sessionToken: string): Promise<void> {
  await db.query('DELETE FROM owner_session WHERE token_hash = $1', [sha256(sessionToken)]);
}

// --- Enrolment codes: 8 characters from an unambiguous alphabet, shown as XXXX-XXXX.
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const normaliseCode = (code: string) => code.replace(/[\s-]/g, '').toUpperCase();

export async function createEnrolmentCode(db: SqlRunner, input: { branchId: string; ownerId: string; now: Date }): Promise<{ code: string; expiresAt: Date }> {
  if (!(BRANCHES as readonly string[]).includes(input.branchId)) throw new OwnerInputError('Choose branch A or B');
  const raw = Array.from({ length: 8 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
  const expiresAt = new Date(input.now.getTime() + OWNER_LIMITS.enrolmentMs);
  await db.query('INSERT INTO enrolment_code (code_hash, branch_id, created_by, created_at, expires_at) VALUES ($1, $2, $3, $4, $5)', [sha256(raw), input.branchId, input.ownerId, input.now, expiresAt]);
  return { code: `${raw.slice(0, 4)}-${raw.slice(4)}`, expiresAt };
}

export class EnrolmentError extends Error {
  constructor(readonly reason: string, message: string) {
    super(message);
  }
}

/**
 * A counter trades the owner's one-time code for its device secret. The code is claimed atomically, so it works exactly once.
 * - New counter (connect-first): omits `branchId`; the code decides its branch.
 * - Existing counter: a new secret for the same identity (e.g. its stored key became unreadable), unless the server holds
 *   more of its changes than it does (`localLastSequence` behind), which means it was restored from a backup (D3), or the
 *   owner revoked it. Then the counter must re-register as a replacement.
 * - Replacement (`replaces`): a new identity on the same branch; the old one is revoked in the same transaction.
 * One active counter per branch: it is the single writer of the branch's stock and numbering. A new counter on a branch
 * that still has an active one is refused until the owner revokes the old one (a laptop replaced after a failure).
 * Every success returns the branch's numbering floors, so a new counter continues the branch's invoice and product
 * numbers instead of starting again at 1.
 * A refused attempt rolls back, so the code can still be used.
 */
export async function enrolDevice(db: SyncDatabase, input: {
  deviceId: string; branchId?: string; code: string; appVersion: string; now: Date; localLastSequence?: number; replaces?: string;
  /** This server bills live, and the counter reports how many test bills it holds. */
  live?: boolean; testBills?: number;
}): Promise<{ secret: string; rekeyed: boolean; branchId: string; replaced: string | null } & NumberFloors> {
  return db.transaction(async tx => {
    const [code] = (await tx.query<{ branch_id: string }>(`UPDATE enrolment_code SET used_at = $2, used_by_device = $3
      WHERE code_hash = $1 AND used_at IS NULL AND expires_at > $2 RETURNING branch_id`, [sha256(normaliseCode(input.code)), input.now, input.deviceId])).rows;
    if (!code) throw new EnrolmentError('invalid_code', 'This code is wrong, expired or already used. Ask the owner for a new one.');
    if (input.branchId !== undefined && code.branch_id !== input.branchId) throw new EnrolmentError('wrong_branch', `This code is for ${code.branch_id}, but this counter is ${input.branchId}.`);
    const branchId = code.branch_id;
    // A live server takes only clean counters: test bills would carry their numbers into the live series (D4: wipe before go-live).
    if (input.live && (input.testBills ?? 0) > 0) {
      throw new EnrolmentError('test_bills', 'This counter still has test bills. Start it fresh before connecting it to the live server: uninstall the app, delete the "Stockroom Counter" folder in %APPDATA%, reinstall, then connect with the same code.');
    }
    const secret = token();
    if (input.replaces !== undefined) {
      const [old] = (await tx.query<{ branch_id: string }>('SELECT branch_id FROM device WHERE id = $1 FOR UPDATE', [input.replaces])).rows;
      if (!old || old.branch_id !== branchId) throw new EnrolmentError('wrong_branch', 'The counter being replaced is not on this branch.');
      await tx.query('UPDATE device SET revoked_at = $2 WHERE id = $1 AND revoked_at IS NULL', [input.replaces, input.now]);
      // The old identity's pause was the symptom of the restore; the replacement deals with it.
      await tx.query(`UPDATE sync_issue SET status = 'resolved', resolved_at = $2, resolved_by = 'Replacement after restore', resolution = $3
        WHERE device_id = $1 AND status = 'open' AND kind = 'integrity'`, [input.replaces, input.now, `Counter re-registered as ${input.deviceId} after being restored from a backup`]);
    }
    const [existing] = (await tx.query<{ branch_id: string; revoked_at: Date | null; last_sequence: number }>('SELECT branch_id, revoked_at, last_sequence FROM device WHERE id = $1 FOR UPDATE', [input.deviceId])).rows;
    if (!existing) {
      // Serialises new counters per branch, so two laptops connecting at once cannot both become the branch's counter.
      await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`enrol:${branchId}`]);
      const [active] = (await tx.query<{ id: string }>('SELECT id FROM device WHERE branch_id = $1 AND revoked_at IS NULL LIMIT 1', [branchId])).rows;
      if (active) {
        throw new EnrolmentError('branch_has_counter', `This branch already has a connected counter (${active.id}). If this laptop replaces it, revoke the old counter on the Counters page in the owner app, then connect again with the same code.`);
      }
      await tx.query('INSERT INTO device (id, branch_id, secret_hash, app_version, last_seen_at) VALUES ($1, $2, $3, $4, $5)', [input.deviceId, branchId, hashDeviceSecret(secret), input.appVersion, input.now]);
      return { secret, rekeyed: false, branchId, replaced: input.replaces ?? null, ...await numberFloors(tx, branchId) };
    }
    if (existing.revoked_at !== null) throw new EnrolmentError('revoked', 'This counter was revoked in the owner app. It will be registered again as a replacement.');
    if (existing.branch_id !== branchId) throw new EnrolmentError('wrong_branch', `This counter is registered to ${existing.branch_id}.`);
    if (input.replaces === undefined && input.localLastSequence !== undefined && existing.last_sequence > input.localLastSequence) {
      throw new EnrolmentError('restored', 'This counter has fewer changes than the server already received from it, so it was restored from a backup. It will be registered again as a replacement.');
    }
    // Reconnecting an existing counter (unreadable stored key, new Windows account), or retrying a replacement: new secret, same identity and sequence.
    await tx.query('UPDATE device SET secret_hash = $2, app_version = $3, last_seen_at = $4 WHERE id = $1', [input.deviceId, hashDeviceSecret(secret), input.appVersion, input.now]);
    return { secret, rekeyed: true, branchId, replaced: input.replaces ?? null, ...await numberFloors(tx, branchId) };
  });
}

/** Highest invoice number per series ("A/2026-27") and product number per prefix ("A") the server holds for a branch. */
export interface NumberFloors {
  invoiceFloors: Record<string, number>;
  skuFloors: Record<string, number>;
}

async function numberFloors(tx: SqlRunner, branchId: string): Promise<NumberFloors> {
  const invoiceFloors = Object.fromEntries((await tx.query<{ series: string; n: number }>(`SELECT regexp_replace(invoice_number, '/[0-9]+$', '') AS series,
    MAX((regexp_match(invoice_number, '/([0-9]+)$'))[1]::int) AS n FROM sale WHERE branch_id = $1 AND invoice_number ~ '/[0-9]+$' GROUP BY 1`, [branchId])).rows.map(row => [row.series, row.n]));
  const skuFloors = Object.fromEntries((await tx.query<{ prefix: string; n: number }>(`SELECT split_part(sku, '-', 1) AS prefix, MAX(split_part(sku, '-', 2)::int) AS n
    FROM product WHERE branch_id = $1 AND sku ~ '^[A-Z0-9]{1,2}-[0-9]+$' GROUP BY 1`, [branchId])).rows.map(row => [row.prefix, row.n]));
  return { invoiceFloors, skuFloors };
}

/** What a replacement counter needs to carry on safely after a restore (D3). */
export interface Reconciliation extends NumberFloors {
  /** Pending changes the server already has from the old identity: the counter marks them sent. */
  known: string[];
  /** The replacement's server cursor: its remaining changes continue from here with their existing numbers. */
  startAfter: number;
  /** Changes the old identity sent after the backup, which the restored counter no longer has. */
  lost: Record<string, number>;
}

/**
 * Lines a replacement counter up with what the server holds. Repeatable while the replacement has pushed nothing, so
 * a counter that crashed mid-way can retry. Lost changes are raised as an issue, never dropped silently (D1).
 */
export async function reconcileReplacement(db: SyncDatabase, input: {
  deviceId: string; replaces: string; lastSequence: number; lastAcknowledged: number; pending: { operationId: string; sequence: number }[]; now: Date;
}): Promise<Reconciliation> {
  return db.transaction(async tx => {
    const [device] = (await tx.query<{ branch_id: string }>('SELECT branch_id FROM device WHERE id = $1 FOR UPDATE', [input.deviceId])).rows;
    const [old] = (await tx.query<{ branch_id: string; revoked_at: Date | null }>('SELECT branch_id, revoked_at FROM device WHERE id = $1', [input.replaces])).rows;
    if (!device || !old || old.branch_id !== device.branch_id || old.revoked_at === null) throw new EnrolmentError('not_replaceable', 'The old counter is not a revoked counter on this branch.');
    if ((await tx.query('SELECT 1 FROM sync_operation WHERE device_id = $1 LIMIT 1', [input.deviceId])).rows.length > 0) {
      throw new EnrolmentError('already_started', 'This replacement has already sent changes; reconciliation is finished.');
    }
    const pending = [...input.pending].sort((a, b) => a.sequence - b.sequence);
    const knownRows = (await tx.query<{ operation_id: string }>('SELECT operation_id FROM sync_operation WHERE device_id = $1 AND operation_id = ANY($2::text[])',
      [input.replaces, pending.map(item => item.operationId)])).rows;
    const known = new Set(knownRows.map(row => row.operation_id));
    // The server applied the old identity's changes in order, so what it knows must be the start of the pending list.
    const firstUnknown = pending.findIndex(item => !known.has(item.operationId));
    if (firstUnknown !== -1 && pending.slice(firstUnknown).some(item => known.has(item.operationId))) {
      throw new EnrolmentError('not_a_prefix', 'The counter\'s unsent changes do not line up with the server. Contact support before billing.');
    }
    const startAfter = firstUnknown === -1 ? input.lastSequence : pending[firstUnknown]!.sequence - 1;
    await tx.query('UPDATE device SET last_sequence = $2 WHERE id = $1', [input.deviceId, startAfter]);

    const lostRows = (await tx.query<{ type: string; n: number }>(`SELECT type, COUNT(*)::int AS n FROM sync_operation
      WHERE device_id = $1 AND sequence > $2 AND NOT (operation_id = ANY($3::text[])) GROUP BY type ORDER BY type`, [input.replaces, input.lastAcknowledged, [...known]])).rows;
    const lost = Object.fromEntries(lostRows.map(row => [row.type, row.n]));
    if (lostRows.length > 0) {
      const detail = `Counter ${input.replaces} was restored from a backup and replaced by ${input.deviceId}. These changes reached the server but are not on the restored counter: ${lostRows.map(row => `${row.n} × ${row.type}`).join(', ')}. Count the stock on that counter and correct it.`;
      await tx.query(`INSERT INTO sync_issue (device_id, operation_id, sequence, kind, cause, detail, payload, created_at)
        SELECT $1, $2, NULL, 'anomaly', 'restore_lost_changes', $3, $4, $5
        WHERE NOT EXISTS (SELECT 1 FROM sync_issue WHERE device_id = $1 AND cause = 'restore_lost_changes' AND operation_id = $2)`,
      [input.replaces, `restore:${input.deviceId}`, detail, JSON.stringify({ lost, replacement: input.deviceId }), input.now]);
    }
    return { known: [...known], startAfter, ...await numberFloors(tx, device.branch_id), lost };
  });
}

// --- Owner pages.

export interface CounterView {
  deviceId: string;
  branchId: string;
  enrolledAt: Date;
  lastSeenAt: Date | null;
  lastSequence: number;
  paused: boolean;
  revoked: boolean;
  openIssues: number;
  appVersion: string | null;
}

export async function listCounters(db: SqlRunner): Promise<CounterView[]> {
  const { rows } = await db.query<{ id: string; branch_id: string; enrolled_at: Date; last_seen_at: Date | null; last_sequence: number; paused_at: Date | null; revoked_at: Date | null; open_issues: number; app_version: string | null }>(`
    SELECT d.id, d.branch_id, d.enrolled_at, d.last_seen_at, d.last_sequence, d.paused_at, d.revoked_at, d.app_version,
      (SELECT COUNT(*)::int FROM sync_issue i WHERE i.device_id = d.id AND i.status = 'open') AS open_issues
    FROM device d ORDER BY d.revoked_at IS NOT NULL, d.branch_id, d.enrolled_at`);
  return rows.map(row => ({
    deviceId: row.id, branchId: row.branch_id, enrolledAt: row.enrolled_at, lastSeenAt: row.last_seen_at, lastSequence: row.last_sequence,
    paused: row.paused_at !== null, revoked: row.revoked_at !== null, openIssues: row.open_issues, appVersion: row.app_version,
  }));
}

/** A revoked counter gets 401 and stops syncing; it keeps billing offline until its staff sign-ins expire. */
export async function revokeCounter(db: SqlRunner, deviceId: string, now: Date): Promise<void> {
  const updated = await db.query('UPDATE device SET revoked_at = $2 WHERE id = $1 AND revoked_at IS NULL RETURNING id', [deviceId, now]);
  if (updated.rows.length === 0) throw new OwnerInputError('That counter is unknown or already revoked');
}
