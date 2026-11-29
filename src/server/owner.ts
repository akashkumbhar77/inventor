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

/** A counter trades an enrolment code for its device secret. The code is claimed atomically, so it works exactly once. */
/** `branchId` is omitted by a new counter (connect-first): the code decides its branch. */
export async function enrolDevice(db: SyncDatabase, input: { deviceId: string; branchId?: string; code: string; appVersion: string; now: Date }): Promise<{ secret: string; rekeyed: boolean; branchId: string }> {
  return db.transaction(async tx => {
    const [code] = (await tx.query<{ branch_id: string }>(`UPDATE enrolment_code SET used_at = $2, used_by_device = $3
      WHERE code_hash = $1 AND used_at IS NULL AND expires_at > $2 RETURNING branch_id`, [sha256(normaliseCode(input.code)), input.now, input.deviceId])).rows;
    if (!code) throw new EnrolmentError('invalid_code', 'This code is wrong, expired or already used. Ask the owner for a new one.');
    if (input.branchId !== undefined && code.branch_id !== input.branchId) throw new EnrolmentError('wrong_branch', `This code is for ${code.branch_id}, but this counter is ${input.branchId}.`);
    const branchId = code.branch_id;
    const secret = token();
    const [existing] = (await tx.query<{ branch_id: string; revoked_at: Date | null }>('SELECT branch_id, revoked_at FROM device WHERE id = $1 FOR UPDATE', [input.deviceId])).rows;
    if (!existing) {
      await tx.query('INSERT INTO device (id, branch_id, secret_hash, app_version, last_seen_at) VALUES ($1, $2, $3, $4, $5)', [input.deviceId, branchId, hashDeviceSecret(secret), input.appVersion, input.now]);
      return { secret, rekeyed: false, branchId };
    }
    // shortcut: a revoked counter stays out until restore-as-new-device (D3) is built in the download slice.
    if (existing.revoked_at !== null) throw new EnrolmentError('revoked', 'This counter was revoked in the owner app and cannot reconnect yet.');
    if (existing.branch_id !== branchId) throw new EnrolmentError('wrong_branch', `This counter is registered to ${existing.branch_id}.`);
    // Reconnecting an existing counter (unreadable stored key, new Windows account): new secret, same identity and sequence.
    await tx.query('UPDATE device SET secret_hash = $2, app_version = $3, last_seen_at = $4 WHERE id = $1', [input.deviceId, hashDeviceSecret(secret), input.appVersion, input.now]);
    return { secret, rekeyed: true, branchId };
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
