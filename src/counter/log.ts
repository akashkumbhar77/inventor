import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';

export type LogLevel = 'info' | 'warn' | 'error';
export type CounterLog = (level: LogLevel, event: string, fields?: Record<string, unknown>) => void;

const MAX_BYTES = 5 * 1024 * 1024;

/** Errors as plain fields, so the stack survives JSON. Two levels of `cause` are kept: fetch puts the real reason (ECONNREFUSED, ENOTFOUND, a TLS error) there. */
export const describeError = (error: unknown, depth = 0): Record<string, unknown> => error instanceof Error
  ? {
    name: error.name, message: error.message, stack: error.stack, ...('code' in error ? { code: error.code } : {}),
    ...(error.cause !== undefined && depth < 2 ? { cause: describeError(error.cause, depth + 1) } : {}),
  }
  : { message: String(error) };

/**
 * Appends JSON lines to `<dir>/counter.log`, keeping one previous file (`counter.log.1`) once it passes 5 MB.
 * Callers pass identifiers only: never PINs, secrets, connection codes or customer details.
 * Logging must never break billing, so write failures are dropped.
 */
export function createFileLog(dir: string, now: () => Date = () => new Date()): CounterLog {
  const file = join(dir, 'counter.log');
  mkdirSync(dir, { recursive: true });
  return (level, event, fields = {}) => {
    try {
      try {
        if (statSync(file).size > MAX_BYTES) renameSync(file, `${file}.1`);
      } catch {
        // No file yet.
      }
      appendFileSync(file, `${JSON.stringify({ time: now().toISOString(), level, event, ...fields })}\n`);
    } catch {
      // shortcut: a full or read-only disk loses log lines silently; disk health is monitored from slice 7.
    }
  };
}
