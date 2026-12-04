import { createHash } from 'node:crypto';
import type { INestApplication, LoggerService } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { verifyPin } from '../auth/pin.js';
import { createEnrolmentCode } from './owner.js';
import { createSyncServer } from './server.js';
import { createStaff, listStaff, updateStaff, type StaffChange } from './staff.js';
import type { SyncDatabase } from './sync.js';
import { openTestDatabase } from './test-database.js';

const NOW = new Date('2026-11-30T10:00:00Z');
const logger: LoggerService = { log() {}, warn() {}, error() {} };
let db: SyncDatabase;
let closeDb: () => Promise<void>;
let application: INestApplication;
let baseUrl: string;

async function pull(deviceId: string, after = 0, limit?: number) {
  const response = await fetch(`${baseUrl}/sync/v1/changes?after=${after}${limit ? `&limit=${limit}` : ''}`, { headers: { 'x-device-id': deviceId, authorization: `Bearer secret-${deviceId}` } });
  return { status: response.status, body: await response.json() as { changes: { seq: number; kind: string; payload: StaffChange }[]; hasMore: boolean } };
}

beforeEach(async () => {
  ({ db, close: closeDb } = await openTestDatabase(logger));
  for (const [id, branch] of [['device-a', 'branch-a'], ['device-b', 'branch-b']]) {
    await db.query('INSERT INTO device (id, branch_id, secret_hash) VALUES ($1, $2, $3)', [id, branch, createHash('sha256').update(`secret-${id}`).digest()]);
  }
  application = await createSyncServer({ db, logger, now: () => NOW });
  await application.listen(0, '127.0.0.1');
  baseUrl = await application.getUrl();
});

afterEach(async () => {
  await application.close();
  await closeDb();
});

describe('staff download feed', () => {
  it('sends each branch only its own view of a staff member, with a PIN hash counters can check', async () => {
    const asha = await createStaff(db, { name: ' Asha ', role: 'cashier', branchIds: ['branch-a', 'branch-b'], pin: '482913', now: NOW });

    const a = await pull('device-a');
    expect(a.body.hasMore).toBe(false);
    expect(a.body.changes).toEqual([{ seq: expect.any(Number), kind: 'staff.upsert', payload: expect.objectContaining({
      staffId: asha.id, name: 'Asha', grants: [{ branchId: 'branch-a', role: 'cashier' }], active: true, pinChanged: true,
    }) }]);
    expect(await verifyPin('482913', a.body.changes[0]!.payload.pinHash)).toBe(true);
    expect((await pull('device-b')).body.changes[0]!.payload.grants).toEqual([{ branchId: 'branch-b', role: 'cashier' }]);
    expect(JSON.stringify(await listStaff(db))).not.toMatch(/pin/i);
  });

  it('provisions the additional owner-confirmed roles to the assigned counter only', async () => {
    for (const role of ['technician', 'inventory_staff', 'inventory_lead', 'catalog_admin', 'accountant']) {
      const member = await createStaff(db, { name: role, role, branchIds: ['branch-a'], pin: '482913', now: NOW });
      expect(member.role).toBe(role);
      expect((await pull('device-a')).body.changes.at(-1)?.payload.grants).toEqual([{ branchId: 'branch-a', role }]);
    }
  });

  it('tells a branch when someone stops working there, and flags a PIN reset only when the PIN changed', async () => {
    const asha = await createStaff(db, { name: 'Asha', role: 'cashier', branchIds: ['branch-a', 'branch-b'], pin: '482913', now: NOW });
    const seen = (await pull('device-b')).body.changes.at(-1)!.seq;

    await updateStaff(db, asha.id, { branchIds: ['branch-a'], now: NOW });
    const removed = (await pull('device-b', seen)).body.changes;
    expect(removed).toEqual([expect.objectContaining({ payload: expect.objectContaining({ staffId: asha.id, active: false, grants: [], pinChanged: false }) })]);

    await updateStaff(db, asha.id, { role: 'manager', now: NOW });
    await updateStaff(db, asha.id, { pin: '135790', now: NOW });
    await updateStaff(db, asha.id, { active: false, now: NOW });
    const a = (await pull('device-a')).body.changes.map(change => [change.payload.grants[0]?.role, change.payload.active, change.payload.pinChanged]);
    expect(a).toEqual([['cashier', true, true], ['cashier', true, false], ['manager', true, false], ['manager', true, true], ['manager', false, false]]);
  });

  it('pages through the feed and keeps every change when several are made at once', async () => {
    await Promise.all(Array.from({ length: 6 }, (_, index) => createStaff(db, { name: `Staff ${index}`, role: 'cashier', branchIds: ['branch-a'], pin: '482913', now: NOW })));

    const first = await pull('device-a', 0, 4);
    expect(first.body).toMatchObject({ hasMore: true });
    const second = await pull('device-a', first.body.changes.at(-1)!.seq, 4);
    expect(second.body.hasMore).toBe(false);
    const seqs = [...first.body.changes, ...second.body.changes].map(change => change.seq);
    expect(seqs).toHaveLength(6);
    expect([...seqs].sort((x, y) => x - y)).toEqual(seqs);
    expect(new Set([...first.body.changes, ...second.body.changes].map(change => change.payload.name)).size).toBe(6);
  });

  it('still sends changes to a paused counter, refuses a revoked one, and validates the cursor', async () => {
    await createStaff(db, { name: 'Asha', role: 'cashier', branchIds: ['branch-a'], pin: '482913', now: NOW });
    await db.query("UPDATE device SET paused_at = now() WHERE id = 'device-a'");
    expect((await pull('device-a')).body.changes).toHaveLength(1);

    expect((await fetch(`${baseUrl}/sync/v1/changes?after=-1`, { headers: { 'x-device-id': 'device-a', authorization: 'Bearer secret-device-a' } })).status).toBe(400);
    await db.query("UPDATE device SET revoked_at = now() WHERE id = 'device-a'");
    expect((await pull('device-a')).status).toBe(401);
  });

  it('refuses bad staff details', async () => {
    await expect(createStaff(db, { name: ' ', role: 'cashier', branchIds: ['branch-a'], pin: '482913', now: NOW })).rejects.toThrow('Enter a name');
    await expect(createStaff(db, { name: 'Asha', role: 'cashier', branchIds: [], pin: '482913', now: NOW })).rejects.toThrow('at least one branch');
    await expect(createStaff(db, { name: 'Asha', role: 'cashier', branchIds: ['branch-a'], pin: '12345', now: NOW })).rejects.toThrow('exactly 6 digits');
    await expect(updateStaff(db, '00000000-0000-0000-0000-000000000000', { name: 'X', now: NOW })).rejects.toThrow('no longer exists');
  });
});

describe('connect-first enrolment', () => {
  it('lets a new counter take its branch from the code', async () => {
    const { code } = await createEnrolmentCode(db, { branchId: 'branch-b', ownerId: '00000000-0000-0000-0000-000000000001', now: NOW });
    await db.query("UPDATE device SET revoked_at = $1 WHERE id = 'device-b'", [NOW]); // one active counter per branch: this laptop replaces it

    const response = await fetch(`${baseUrl}/sync/v1/enrol`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ deviceId: 'new-counter', enrolmentCode: code, appVersion: '0.1.0' }) });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ secret: expect.any(String), branchId: 'branch-b', invoiceFloors: {}, skuFloors: {}, billing: { live: false, taxInvoice: false } });
  });
});
