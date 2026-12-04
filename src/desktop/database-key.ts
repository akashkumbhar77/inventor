import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { safeStorage } from 'electron';
import { describeError, type CounterLog } from '../counter/log.js';
import { DATABASE_KEY_BYTES, DATABASE_KEY_FILE, isPlaintextDatabase } from '../counter/sqlite.js';

interface StoredKey {
  version: 1;
  /** The key as hex, encrypted with safeStorage (Windows DPAPI for the signed-in Windows user), then base64. */
  key: string;
}

/**
 * Returns the key that encrypts `counter.db`, creating one on first use. The key never touches the disk in plain
 * text: Windows DPAPI ties it to this Windows user on this computer, so a copied `counter.db` (with or without this
 * file) cannot be read elsewhere. The flip side is that a lost or rebuilt laptop cannot read its old database;
 * what it had synced is on the server.
 */
export function loadDatabaseKey(userData: string, log: CounterLog): Buffer {
  const file = join(userData, DATABASE_KEY_FILE);
  const database = join(userData, 'counter.db');
  if (existsSync(file)) {
    try {
      const stored = JSON.parse(readFileSync(file, 'utf8')) as StoredKey;
      if (stored.version !== 1) throw new Error(`unknown key file version ${String(stored.version)}`);
      const key = Buffer.from(safeStorage.decryptString(Buffer.from(stored.key, 'base64')), 'hex');
      if (key.length !== DATABASE_KEY_BYTES) throw new Error('key has the wrong length');
      return key;
    } catch (error) {
      log('error', 'database.key_unreadable', { error: describeError(error) });
      throw new Error('The counter database key cannot be read on this computer or Windows account. Do not delete anything; contact support.');
    }
  }
  if (existsSync(database) && !isPlaintextDatabase(database)) {
    // Never make a new key for an encrypted database: it could not open it, and billing must not start on an empty one.
    log('error', 'database.key_missing', {});
    throw new Error(`The counter database key file (${DATABASE_KEY_FILE}) is missing. Do not delete anything; contact support.`);
  }
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('This computer cannot store the database key securely, so the counter cannot start.');
  }
  const key = randomBytes(DATABASE_KEY_BYTES);
  const stored: StoredKey = { version: 1, key: safeStorage.encryptString(key.toString('hex')).toString('base64') };
  // Written before the database is encrypted, so a crash in between leaves a key and a still-readable database.
  writeFileSync(`${file}.tmp`, JSON.stringify(stored), { flush: true });
  renameSync(`${file}.tmp`, file);
  log('info', 'database.key_created', { encryptingExisting: existsSync(database) });
  return key;
}
