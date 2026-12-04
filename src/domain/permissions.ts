export const ASSIGNABLE_ROLES = ['owner', 'manager', 'cashier', 'technician', 'inventory_staff', 'inventory_lead', 'catalog_admin', 'accountant'] as const;
export type Role = (typeof ASSIGNABLE_ROLES)[number] | 'store_manager';

export type Action =
  | 'inventory.view'
  | 'users.manage'
  | 'product.edit'
  | 'stock.receive'
  | 'sale.create'
  | 'sale.discount'
  | 'sale.return'
  | 'sale.void'
  | 'stock.adjust'
  | 'stock.cycle_count'
  | 'stock.write_off'
  | 'stock.revalue'
  | 'stock.value'
  | 'transfer.manage'
  | 'transfer.prepare'
  | 'transfer.view'
  | 'purchase.grn.draft'
  | 'purchase.po.create'
  | 'purchase.grn.spot'
  | 'purchase.variance.approve'
  | 'purchase.audit'
  | 'product.archive'
  | 'serial.return.triage'
  | 'credit_note.audit'
  | 'ai.use'
  | 'bulk.export';

// Store Manager retains the legacy manager identifier so existing cached grants continue to resolve.
const GRANTS: Record<Role, readonly Action[]> = {
  owner: ['inventory.view', 'users.manage', 'product.edit', 'product.archive', 'stock.receive', 'purchase.grn.draft', 'purchase.po.create', 'purchase.grn.spot', 'purchase.variance.approve', 'purchase.audit', 'sale.create', 'sale.discount', 'sale.return', 'sale.void', 'stock.adjust', 'stock.cycle_count', 'stock.write_off', 'stock.revalue', 'stock.value', 'transfer.manage', 'transfer.prepare', 'transfer.view', 'serial.return.triage', 'credit_note.audit', 'ai.use', 'bulk.export'],
  manager: ['inventory.view', 'stock.value', 'sale.create', 'sale.discount', 'sale.return', 'sale.void', 'stock.receive', 'purchase.grn.draft', 'purchase.po.create', 'purchase.grn.spot', 'purchase.variance.approve', 'transfer.manage', 'serial.return.triage'],
  store_manager: ['inventory.view', 'stock.value', 'sale.create', 'sale.discount', 'sale.return', 'sale.void', 'stock.receive', 'purchase.grn.draft', 'purchase.po.create', 'purchase.grn.spot', 'purchase.variance.approve', 'transfer.manage', 'serial.return.triage'],
  cashier: ['inventory.view', 'sale.create'],
  technician: ['inventory.view', 'serial.return.triage'],
  inventory_staff: ['inventory.view', 'purchase.grn.draft', 'transfer.prepare'],
  inventory_lead: ['inventory.view', 'stock.receive', 'stock.cycle_count', 'transfer.manage'],
  catalog_admin: ['inventory.view', 'product.edit'],
  accountant: ['stock.value', 'purchase.audit', 'transfer.view', 'stock.revalue', 'credit_note.audit'],
};

export function maxDiscountBasisPoints(role: Role): number {
  if (role === 'owner') return 10_000;
  if (role === 'manager' || role === 'store_manager') return 1_000;
  return 0;
}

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
