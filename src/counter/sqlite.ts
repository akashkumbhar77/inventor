import { closeSync, copyFileSync, existsSync, openSync, readSync, renameSync, rmSync } from 'node:fs';
import BetterSqlite3 from 'better-sqlite3-multiple-ciphers';

/** A value SQLite returns for a column, or one bound to a statement parameter. */
export type SqlValue = null | number | bigint | string | Uint8Array;
export type SqlRow = Record<string, SqlValue>;

export interface CounterStatement {
  get(...parameters: SqlValue[]): SqlRow | undefined;
  all(...parameters: SqlValue[]): SqlRow[];
  run(...parameters: SqlValue[]): { changes: number; lastInsertRowid: number | bigint };
}

/** Length of the key that encrypts a counter database (SQLCipher 4 format, via SQLite3 Multiple Ciphers). */
export const DATABASE_KEY_BYTES = 32;
/** The file in the counter's profile that holds the database key, encrypted with the OS key store. */
export const DATABASE_KEY_FILE = 'counter-key.json';

const PLAINTEXT_HEADER = Buffer.from('SQLite format 3\0', 'latin1');

/**
 * The counter's SQLite connection. It keeps the small part of the `node:sqlite` API the counter used, so the
 * business code did not change when the driver moved to an encrypting build of SQLite.
 */
export class CounterDatabase {
  readonly #db: BetterSqlite3.Database;

  constructor(path: string, options: { key?: Buffer; readOnly?: boolean } = {}) {
    this.#db = new BetterSqlite3(path, { readonly: options.readOnly ?? false, fileMustExist: options.readOnly ?? false });
    if (!options.key) return;
    try {
      applyKey(this.#db, options.key);
      // SQLite reads the file lazily: read now, so a wrong key fails at startup rather than at the first sale.
      this.#db.prepare('SELECT count(*) FROM sqlite_master').get();
    } catch (error) {
      this.#db.close();
      if ((error as { code?: unknown }).code === 'SQLITE_NOTADB') {
        throw new Error('The counter database cannot be unlocked with this computer\'s key. It may have been copied from another computer or Windows account.');
      }
      throw error;
    }
  }

  get isOpen(): boolean {
    return this.#db.open;
  }

  get isTransaction(): boolean {
    return this.#db.inTransaction;
  }

  exec(sql: string): void {
    this.#db.exec(sql);
  }

  prepare(sql: string): CounterStatement {
    return this.#db.prepare<SqlValue[], SqlRow>(sql);
  }

  close(): void {
    this.#db.close();
  }
}

function useSqlCipher(db: BetterSqlite3.Database): void {
  // SQLCipher 4 settings, so support staff can open a database with standard SQLCipher tools and the key.
  db.pragma("cipher = 'sqlcipher'");
  db.pragma('legacy = 4');
}

function applyKey(db: BetterSqlite3.Database, key: Buffer): void {
  if (key.length !== DATABASE_KEY_BYTES) throw new Error(`A counter database key must be ${DATABASE_KEY_BYTES} bytes`);
  useSqlCipher(db);
  db.key(key);
}

/** True when the file is an ordinary, unencrypted SQLite database (an encrypted file has no readable header). */
export function isPlaintextDatabase(path: string): boolean {
  if (!existsSync(path)) return false;
  const header = Buffer.alloc(PLAINTEXT_HEADER.length);
  const fd = openSync(path, 'r');
  try {
    return readSync(fd, header, 0, header.length, 0) === header.length && header.equals(PLAINTEXT_HEADER);
  } finally {
    closeSync(fd);
  }
}

const sidecars = (path: string) => [`${path}-wal`, `${path}-shm`, `${path}-journal`];

/**
 * Encrypts an unencrypted database file with `key`. The original is left untouched until an encrypted copy has
 * been checked, and the copy then replaces it in one rename, so a crash at any point leaves one complete database
 * (the original, or the encrypted copy). The caller must hold no other connection to the file.
 */
export function encryptDatabaseFile(path: string, key: Buffer): void {
  const temporary = `${path}.encrypting`;
  for (const file of [temporary, ...sidecars(temporary)]) rmSync(file, { force: true });

  // Fold any write-ahead log into the main file and leave WAL mode, so the one file holds everything.
  const plain = new BetterSqlite3(path, { fileMustExist: true });
  let expected: { version: number; objects: number };
  try {
    plain.pragma('wal_checkpoint(TRUNCATE)');
    plain.pragma('journal_mode = DELETE');
    expected = {
      version: Number(plain.pragma('user_version', { simple: true })),
      objects: Number(plain.prepare('SELECT count(*) FROM sqlite_master').pluck().get()),
    };
  } finally {
    plain.close();
  }

  copyFileSync(path, temporary);
  const copy = new BetterSqlite3(temporary, { fileMustExist: true });
  try {
    useSqlCipher(copy);
    copy.rekey(key);
  } finally {
    copy.close();
  }

  const check = new CounterDatabase(temporary, { key });
  try {
    const integrity = String(check.prepare('PRAGMA integrity_check').get()?.integrity_check);
    const version = Number(check.prepare('PRAGMA user_version').get()?.user_version);
    const objects = Number(check.prepare('SELECT count(*) AS n FROM sqlite_master').get()?.n);
    if (integrity !== 'ok' || version !== expected.version || objects !== expected.objects) {
      throw new Error(`Encrypting the counter database failed its check (integrity ${integrity}); the original was kept`);
    }
  } finally {
    check.close();
  }
  if (isPlaintextDatabase(temporary)) throw new Error('Encrypting the counter database left it readable; the original was kept');

  for (const file of sidecars(temporary)) rmSync(file, { force: true });
  for (const file of sidecars(path)) rmSync(file, { force: true });
  renameSync(temporary, path);
}
