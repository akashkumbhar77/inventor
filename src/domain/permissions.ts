export type Role = 'owner' | 'manager' | 'cashier';

export type Action =
  | 'inventory.view'
  | 'users.manage'
  | 'product.edit'
  | 'stock.receive'
  | 'sale.create'
  | 'sale.discount'
  | 'stock.adjust'
  | 'stock.value'
  | 'transfer.manage';

// Confirmed 2026-11-28 (owner sign-off pending, see docs/BUSINESS_DECISIONS.md §7): the "Proposed" column of docs/BUSINESS_DECISIONS.md §3.
// Discounts: any role, any amount (confirmed 2026-11-28). Anything not listed (returns, reports, AI, manager writes) is denied.
const GRANTS: Record<Role, readonly Action[]> = {
  owner: ['inventory.view', 'users.manage', 'product.edit', 'stock.receive', 'sale.create', 'sale.discount', 'stock.adjust', 'stock.value', 'transfer.manage'],
  // Managers may correct stock (confirmed 2026-11-29). Cost visibility stays owner-only until decided.
  manager: ['inventory.view', 'sale.discount', 'stock.adjust'],
  cashier: ['inventory.view', 'sale.create', 'sale.discount'],
};

/** Confirmed 2026-11-28 (owner sign-off pending): a cached sign-in allows offline work for 24 hours after the last online sign-in. */
export const OFFLINE_SESSION_MS = 24 * 60 * 60 * 1000;

export interface BranchGrant {
  branchId: string;
  role: Role;
}

export interface Actor {
  userId: string;
  grants: readonly BranchGrant[];
  /** Epoch milliseconds of the last successful online sign-in. */
  authenticatedAt: number;
  /** Set at sign-in from the counter's test mode. Decided 2026-11-29: no 24-hour limit while bills are test bills and no central server exists. */
  testMode?: boolean;
}

export function isSessionValid(actor: Actor, now: number): boolean {
  // A clock earlier than the sign-in time is treated as tampering or skew and denied.
  return Number.isFinite(actor.authenticatedAt) && now >= actor.authenticatedAt && (actor.testMode === true || now - actor.authenticatedAt < OFFLINE_SESSION_MS);
}

export function can(actor: Actor, action: Action, branchId: string, now: number): boolean {
  if (!isSessionValid(actor, now)) return false;
  return actor.grants.some(grant => grant.branchId === branchId && Object.hasOwn(GRANTS, grant.role) && GRANTS[grant.role].includes(action));
}
