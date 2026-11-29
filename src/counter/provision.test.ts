import type { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { OFFLINE_SESSION_MS } from '../domain/permissions.js';
import { signIn } from './auth.js';
import { openCounterDatabase } from './database.js';
import { isProvisioned, provisionCounter, type CounterSetup } from './provision.js';
import { createCounterSession } from './session.js';
import { TEST_SHOP } from './test-fixtures.js';

const NOW = Date.parse('2026-11-29T10:00:00Z');
const open: DatabaseSync[] = [];
const fresh = () => {
  const database = openCounterDatabase(':memory:', NOW);
  open.push(database);
  return database;
};
afterEach(() => open.splice(0).forEach(database => database.close()));

describe('first-run counter setup', () => {
  it('sets the branch and creates an owner who can sign in and sell after 24 hours in test mode', async () => {
    const database = fresh();
    expect(isProvisioned(database)).toBe(false);
    await provisionCounter(database, { branchCode: 'B', ownerName: '  Demo Owner ', pin: '482913' }, NOW);

    expect(database.prepare('SELECT branch_id, branch_code, test_mode FROM devices').all()).toEqual([{ branch_id: 'branch-b', branch_code: 'B', test_mode: 1 }]);
    const [owner] = createCounterSession(database, TEST_SHOP).users();
    expect(owner!.name).toBe('Demo Owner');
    const session = createCounterSession(database, TEST_SHOP, () => NOW + 3 * OFFLINE_SESSION_MS);
    await expect(session.signIn(owner!.id, '482913')).resolves.toMatchObject({ canSell: true, canManageStock: true });
    expect(database.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action = 'counter.provisioned'").get()!.n).toBe(1);
  });

  it('runs only once, so a set-up counter can never be moved to another branch', async () => {
    const database = fresh();
    await provisionCounter(database, { branchCode: 'A', ownerName: 'Demo Owner', pin: '482913' }, NOW);
    await expect(provisionCounter(database, { branchCode: 'B', ownerName: 'Someone Else', pin: '111111' }, NOW)).rejects.toThrow('already set up');
    expect(database.prepare('SELECT branch_code FROM devices').all()).toEqual([{ branch_code: 'A' }]);
    expect(database.prepare('SELECT COUNT(*) AS n FROM users').get()!.n).toBe(1);
  });

  it.each<[string, CounterSetup]>([
    ['unknown branch', { branchCode: 'C' as never, ownerName: 'Demo Owner', pin: '482913' }],
    ['blank name', { branchCode: 'A', ownerName: '   ', pin: '482913' }],
    ['short PIN', { branchCode: 'A', ownerName: 'Demo Owner', pin: '4829' }],
  ])('rejects %s and leaves the counter unprovisioned', async (_label, setup) => {
    const database = fresh();
    await expect(provisionCounter(database, setup, NOW)).rejects.toThrow();
    expect(isProvisioned(database)).toBe(false);
  });

  it('keeps the 24-hour limit once test mode is off', async () => {
    const database = fresh();
    await provisionCounter(database, { branchCode: 'A', ownerName: 'Demo Owner', pin: '482913' }, NOW);
    database.exec('UPDATE devices SET test_mode = 0');
    const userId = String(database.prepare('SELECT id FROM users').get()!.id);
    await expect(signIn(database, userId, '482913', NOW + OFFLINE_SESSION_MS)).rejects.toThrow('sign in online');
  });
});
