import type { Counter } from './api.js';

/** A counter that has sent nothing for this long is flagged to the owner. A display hint, not a business rule. */
export const STALE_MINUTES = 120;
export const minutesSince = (iso: string | null, now = Date.now()) => (iso ? (now - Date.parse(iso)) / 60_000 : Infinity);

/** What, if anything, is wrong with a branch's counter, in words for the owner. */
export function counterProblem(counters: Counter[], branchId: string, branchName: string, now = Date.now()): string | null {
  const counter = counters.find(item => item.branchId === branchId && !item.revoked);
  if (!counter) return `${branchName}: no counter connected`;
  if (counter.paused) return `${branchName}: counter paused, see Sync issues`;
  if (!counter.lastSeenAt) return `${branchName}: counter has not synced yet`;
  if (minutesSince(counter.lastSeenAt, now) > STALE_MINUTES) return `${branchName}: counter not heard from in over 2 hours`;
  return null;
}
