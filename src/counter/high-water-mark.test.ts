import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openCounterDatabase } from './database.js';
import { checkHighWaterMark, HIGH_WATER_MARK_FILE, recordHighWaterMark, resetHighWaterMark } from './high-water-mark.js';
import { isRestoreBlocked, RESTORE_BLOCK_MESSAGE } from './restore.js';
import type { CounterDatabase } from './sqlite.js';

const dirs: string[] = [];
const open: CounterDatabase[] = [];
afterEach(() => {
  open.splice(0).forEach(database => database.isOpen && database.close());
  dirs.splice(0).forEach(dir => rmSync(dir, { recursive: true, force: true }));
});

function profile() {
  const dir = mkdtempSync(join(tmpdir(), 'counter-mark-'));
  dirs.push(dir);
  return { db: join(dir, 'counter.db'), mark: join(dir, HIGH_WATER_MARK_FILE), dir };
}
const openDb = (path: string) => {
  const database = openCounterDatabase(path);
  open.push(database);
  return database;
};
const provision = (database: CounterDatabase, id = 'device-a') =>
  database.prepare("INSERT INTO devices (id, branch_id, branch_code) VALUES (?, 'branch-a', 'A')").run(id);
/** Stands in for committed work: every change raises the counter's sequence. */
const commitChanges = (database: CounterDatabase, count: number) =>
  database.prepare('UPDATE devices SET last_sequence = last_sequence + ?').run(count);
const markOnDisk = (file: string) => JSON.parse(readFileSync(file, 'utf8')) as { deviceId: string; lastSequence: number };

describe('restore high-water mark', () => {
  it('follows committed changes and never moves backwards', () => {
    const { db, mark } = profile();
    const database = openDb(db);
    provision(database);
    commitChanges(database, 3);
    recordHighWaterMark(database, mark);
    expect(markOnDisk(mark)).toMatchObject({ deviceId: 'device-a', lastSequence: 3 });
    commitChanges(database, 2);
    recordHighWaterMark(database, mark);
    expect(markOnDisk(mark).lastSequence).toBe(5);
    expect(checkHighWaterMark(database, mark)).toEqual({ result: 'ok' });
  });

  it('blocks billing at startup when an older backup of counter.db was copied back, with no server needed', () => {
    const { db, mark, dir } = profile();
    const backup = join(dir, 'backup.db');
    let database = openDb(db);
    provision(database);
    commitChanges(database, 4);
    recordHighWaterMark(database, mark);
    database.close();
    copyFileSync(db, backup); // backup taken at change 4

    database = openDb(db);
    commitChanges(database, 6); // bills made after the backup: change 10
    recordHighWaterMark(database, mark);
    database.close();

    copyFileSync(backup, db); // restore only counter.db, as the restore procedure says
    rmSync(`${db}-wal`, { force: true });
    rmSync(`${db}-shm`, { force: true });
    database = openDb(db);
    expect(checkHighWaterMark(database, mark)).toEqual({ result: 'restored', markSequence: 10, databaseSequence: 4 });
    expect(isRestoreBlocked(database)).toBe(true);
    expect(RESTORE_BLOCK_MESSAGE).toContain('restored from a backup');

    // Restarting does not lift the block, and the mark keeps the higher number.
    recordHighWaterMark(database, mark);
    expect(markOnDisk(mark).lastSequence).toBe(10);
    database.close();
    database = openDb(db);
    expect(isRestoreBlocked(database)).toBe(true);
  });

  it('starts from the restored database after the owner re-registers the counter', () => {
    const { db, mark } = profile();
    const database = openDb(db);
    provision(database);
    commitChanges(database, 2);
    writeFileSync(mark, JSON.stringify({ version: 1, deviceId: 'device-a', lastSequence: 9 }));
    expect(checkHighWaterMark(database, mark).result).toBe('restored');

    database.prepare("DELETE FROM sync_state WHERE key = 'restore_detected'").run(); // what re-registration does
    resetHighWaterMark(database, mark);
    expect(markOnDisk(mark).lastSequence).toBe(2);
    expect(checkHighWaterMark(database, mark)).toEqual({ result: 'ok' });
  });

  it('does not treat a new or wiped counter as restored', () => {
    const { db, mark } = profile();
    const database = openDb(db);
    writeFileSync(mark, JSON.stringify({ version: 1, deviceId: 'old-device', lastSequence: 50 }));
    expect(checkHighWaterMark(database, mark)).toEqual({ result: 'ok' }); // not provisioned yet
    provision(database, 'new-device');
    expect(checkHighWaterMark(database, mark)).toEqual({ result: 'ok' }); // another counter's mark
    expect(isRestoreBlocked(database)).toBe(false);
    recordHighWaterMark(database, mark);
    expect(markOnDisk(mark)).toMatchObject({ deviceId: 'new-device', lastSequence: 0 });
  });

  it('a first start with no mark yet is fine and creates one', () => {
    const { db, mark } = profile();
    const database = openDb(db);
    provision(database);
    commitChanges(database, 7);
    expect(checkHighWaterMark(database, mark)).toEqual({ result: 'ok' });
    expect(existsSync(mark)).toBe(false);
    recordHighWaterMark(database, mark);
    expect(markOnDisk(mark).lastSequence).toBe(7);
  });

  it('blocks when the mark file is damaged, because a restore cannot be ruled out', () => {
    const { db, mark } = profile();
    const database = openDb(db);
    provision(database);
    writeFileSync(mark, '{ not json');
    expect(checkHighWaterMark(database, mark)).toEqual({ result: 'unreadable', databaseSequence: 0 });
    expect(isRestoreBlocked(database)).toBe(true);
  });
});
