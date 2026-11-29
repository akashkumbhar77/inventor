import type { DatabaseSync } from 'node:sqlite';

/** Branch codes the counter can be registered to (they prefix invoice numbers and SKUs). The server's code decides which. */
export const BRANCH_CODES = ['A', 'B'] as const;
export type BranchCode = (typeof BRANCH_CODES)[number];

export const isProvisioned = (database: DatabaseSync): boolean => database.prepare('SELECT COUNT(*) AS n FROM devices').get()!.n !== 0;
