import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MIGRATIONS, openCounterDatabase } from './database.js';
import { CounterDatabase, encryptDatabaseFile, isPlaintextDatabase } from './sqlite.js';

const KEY = Buffer.alloc(32, 0x5a);
const OTHER_KEY = Buffer.alloc(32, 0x33);
const MARKER = 'FICTIONAL-PIN-HASH-MARKER';
const dirs: string[] = [];
const open: CounterDatabase[] = [];

function tempPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'counter-crypt-'));
  dirs.push(dir);
  return join(dir, 'counter.db');
}
const track = (database: CounterDatabase) => (open.push(database), database);
const fileContains = (path: string, text: string) => readFileSync(path).includes(text);

afterEach(() => {
  open.splice(0).forEach(database => database.isOpen && database.close());
  dirs.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true }));
});

describe('encrypted counter database', () => {
  it('is unreadable on disk and opens only with its key', () => {
    const path = tempPath();
    const database = openCounterDatabase(path, { key: KEY });
    database.prepare("INSERT INTO users (id, name, pin_hash, grants, online_verified_at, active) VALUES ('u', 'Demo', ?, '[]', 0, 1)").run(MARKER);
    database.close();

    expect(isPlaintextDatabase(path)).toBe(false);
    expect(fileContains(path, MARKER)).toBe(false);
    expect(existsSync(`${path}-wal`) && fileContains(`${path}-wal`, MARKER)).toBe(false);
    expect(() => new CounterDatabase(path, { key: OTHER_KEY })).toThrow('cannot be unlocked');
    expect(() => track(new CounterDatabase(path)).prepare('SELECT * FROM users').all()).toThrow(/not a database/);

    const reopened = track(openCounterDatabase(path, { key: KEY }));
    expect(reopened.prepare('SELECT pin_hash FROM users').get()).toEqual({ pin_hash: MARKER });
  });

  it('refuses a key of the wrong length', () => {
    expect(() => new CounterDatabase(tempPath(), { key: Buffer.alloc(16) })).toThrow('32 bytes');
  });

  it('encrypts an existing unencrypted database in place, keeping every change, including ones still in the WAL', () => {
    const source = tempPath();
    const path = tempPath();
    const plain = track(openCounterDatabase(source));
    plain.prepare("INSERT INTO users (id, name, pin_hash, grants, online_verified_at, active) VALUES ('u', 'Demo', ?, '[]', 0, 1)").run(MARKER);
    // Copy while still open: the copy is what a crash leaves behind, with the last change only in the -wal file.
    copyFileSync(source, path);
    copyFileSync(`${source}-wal`, `${path}-wal`);
    plain.close();
    expect(isPlaintextDatabase(path)).toBe(true);

    const encrypted = track(openCounterDatabase(path, { key: KEY }));
    expect(encrypted.prepare('SELECT pin_hash FROM users').get()).toEqual({ pin_hash: MARKER });
    expect(Number(encrypted.prepare('PRAGMA user_version').get()!.user_version)).toBe(MIGRATIONS.length);
    expect(String(encrypted.prepare('PRAGMA journal_mode').get()!.journal_mode)).toBe('wal');
    encrypted.close();

    expect(isPlaintextDatabase(path)).toBe(false);
    expect(fileContains(path, MARKER)).toBe(false);
    expect(existsSync(`${path}.encrypting`)).toBe(false);
  });

  it('upgrades an old unencrypted schema: encrypt first, then run the newer migrations', () => {
    const path = tempPath();
    const v1 = new CounterDatabase(path);
    v1.exec(`${MIGRATIONS[0] as string} PRAGMA user_version = 1; INSERT INTO devices (id, branch_id) VALUES ('device-a', 'branch-a');`);
    v1.close();

    const upgraded = track(openCounterDatabase(path, { key: KEY }));
    expect(Number(upgraded.prepare('PRAGMA user_version').get()!.user_version)).toBe(MIGRATIONS.length);
    expect(upgraded.prepare('SELECT id FROM devices').all()).toEqual([{ id: 'device-a' }]);
    expect(isPlaintextDatabase(path)).toBe(false);
  });

  it('recovers from an interrupted earlier attempt: a stale partial copy is discarded and the original is used', () => {
    const path = tempPath();
    openCounterDatabase(path).close();
    writeFileSync(`${path}.encrypting`, 'half-written copy from a crash');

    encryptDatabaseFile(path, KEY);
    expect(existsSync(`${path}.encrypting`)).toBe(false);
    expect(isPlaintextDatabase(path)).toBe(false);
    expect(Number(track(new CounterDatabase(path, { key: KEY })).prepare('PRAGMA user_version').get()!.user_version)).toBe(MIGRATIONS.length);
  });

  it('leaves an already encrypted database alone', () => {
    const path = tempPath();
    openCounterDatabase(path, { key: KEY }).close();
    const before = readFileSync(path);
    track(openCounterDatabase(path, { key: KEY })).close();
    expect(readFileSync(path).subarray(0, 16)).toEqual(before.subarray(0, 16)); // same salt: not re-encrypted
  });

  it('keeps a backup snapshot encrypted with the same key', () => {
    const path = tempPath();
    const snapshot = `${path}.snapshot`;
    const database = track(openCounterDatabase(path, { key: KEY }));
    database.prepare("INSERT INTO users (id, name, pin_hash, grants, online_verified_at, active) VALUES ('u', 'Demo', ?, '[]', 0, 1)").run(MARKER);
    database.exec(`VACUUM INTO '${snapshot.replaceAll("'", "''")}'`);
    expect(isPlaintextDatabase(snapshot)).toBe(false);
    expect(fileContains(snapshot, MARKER)).toBe(false);
    expect(track(new CounterDatabase(snapshot, { key: KEY })).prepare('SELECT pin_hash FROM users').get()).toEqual({ pin_hash: MARKER });
  });
});
