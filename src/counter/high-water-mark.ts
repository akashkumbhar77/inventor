import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { CounterDatabase } from './sqlite.js';
import { isRestoreBlocked, markRestoreDetected } from './restore.js';

/**
 * The highest change number this counter has reached, kept in its own file next to `counter.db`.
 *
 * Restoring a backup replaces `counter.db` but not this file, so a database that is behind its mark was restored.
 * The counter then stops billing at once, before it is back online (D3), instead of issuing invoice numbers the
 * server may already hold. Without this, a restore was only noticed at the next sync.
 *
 * It does not stop someone who restores this file as well, or who deletes it: it guards against mistakes, not tampering.
 */
export const HIGH_WATER_MARK_FILE = 'counter-mark.json';

interface Mark {
  version: 1;
  /** `devices.id`: stays the same for this counter's database, including after a re-registration as a replacement. */
  deviceId: string;
  lastSequence: number;
}

const counterState = (database: CounterDatabase) => {
  const row = database.prepare('SELECT id, last_sequence FROM devices').get();
  return row ? { deviceId: String(row.id), lastSequence: Number(row.last_sequence) } : undefined;
};

function readMark(file: string): Mark | undefined {
  if (!existsSync(file)) return undefined;
  const mark = JSON.parse(readFileSync(file, 'utf8')) as Mark;
  if (mark.version !== 1 || typeof mark.deviceId !== 'string' || !Number.isSafeInteger(mark.lastSequence)) {
    throw new Error(`Unreadable ${HIGH_WATER_MARK_FILE}`);
  }
  return mark;
}

function writeMark(file: string, mark: Mark): void {
  writeFileSync(`${file}.tmp`, JSON.stringify(mark), { flush: true });
  renameSync(`${file}.tmp`, file);
}

export type MarkCheck =
  | { result: 'ok' }
  | { result: 'restored'; markSequence: number; databaseSequence: number }
  | { result: 'unreadable'; databaseSequence: number };

/**
 * Run at startup, before any bill. Blocks the counter (the same block as a restore found by sync) when its
 * database is behind the mark for the same counter. An unprovisioned counter, or a different counter's mark
 * (a wiped and re-connected laptop), is not a restore. A damaged mark file blocks too: it cannot rule a restore
 * out, and the owner's reconnect clears the block either way.
 */
export function checkHighWaterMark(database: CounterDatabase, file: string): MarkCheck {
  const current = counterState(database);
  if (!current) return { result: 'ok' };
  let mark: Mark | undefined;
  try {
    mark = readMark(file);
  } catch {
    markRestoreDetected(database);
    return { result: 'unreadable', databaseSequence: current.lastSequence };
  }
  if (mark && mark.deviceId === current.deviceId && current.lastSequence < mark.lastSequence) {
    markRestoreDetected(database);
    return { result: 'restored', markSequence: mark.lastSequence, databaseSequence: current.lastSequence };
  }
  return { result: 'ok' };
}

/**
 * Raises the mark to the database's current change number. Called after changes commit; a crash before it runs
 * only leaves the mark behind, which never blocks a counter wrongly. While a restore is unresolved the mark is
 * kept as it is, so restarting does not clear the block.
 */
export function recordHighWaterMark(database: CounterDatabase, file: string): void {
  const current = counterState(database);
  if (!current || isRestoreBlocked(database)) return;
  let mark: Mark | undefined;
  try {
    mark = readMark(file);
  } catch {
    mark = undefined; // only reached with no restore block, i.e. after the startup check passed: safe to rewrite
  }
  if (mark && mark.deviceId === current.deviceId && mark.lastSequence >= current.lastSequence) return;
  writeMark(file, { version: 1, ...current });
}

/** After the owner re-registers a restored counter, its database becomes the new reference point. */
export function resetHighWaterMark(database: CounterDatabase, file: string): void {
  const current = counterState(database);
  if (current) writeMark(file, { version: 1, ...current });
}
