import type { CounterDatabase } from './sqlite.js';

/** Branch codes the counter can be registered to (they prefix invoice numbers and SKUs). The server's code decides which. */
export const BRANCH_CODES = ['A', 'B'] as const;
export type BranchCode = (typeof BRANCH_CODES)[number];

export const isProvisioned = (database: CounterDatabase): boolean => database.prepare('SELECT COUNT(*) AS n FROM devices').get()!.n !== 0;

/**
 * The identity this counter syncs as. It starts as the counter's own device ID; after a restore from backup (D3) the
 * counter is re-registered under a new identity. The local ID stays the same, because bills already reference it.
 */
export const syncDeviceId = (database: CounterDatabase): string =>
  String(database.prepare("SELECT value FROM sync_state WHERE key = 'sync_device_id'").get()?.value ?? database.prepare('SELECT id FROM devices').get()!.id);
