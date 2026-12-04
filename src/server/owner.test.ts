import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RequestMethod, type INestApplication, type LoggerService } from '@nestjs/common';
import { PATH_METADATA, METHOD_METADATA } from '@nestjs/common/constants.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSetupLink, OWNER_LIMITS } from './owner.js';
import { ownerControllers } from './owner-routes.js';
import { createSyncServer } from './server.js';
import type { SyncDatabase } from './sync.js';
import { openTestDatabase } from './test-database.js';
import { base32Decode, codeForStep, stepAt } from './totp.js';

const KEY = randomBytes(32);
const PASSWORD = 'correct horse battery';
let clock: number;
let db: SyncDatabase;
let closeDb: () => Promise<void>;
let application: INestApplication;
let baseUrl: string;
let logs: string[];
let staticDir: string;

const logger: LoggerService = {
  log: (...args: unknown[]) => { logs.push(JSON.stringify(args)); },
  warn: (...args: unknown[]) => { logs.push(JSON.stringify(args)); },
  error: (...args: unknown[]) => { logs.push(JSON.stringify(args, (_key, value) => (value instanceof Error ? value.message : value))); },
};

async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    method, headers: { origin: baseUrl, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) as Record<string, unknown> : {}, cookie: response.headers.get('set-cookie') };
}
const codeAt = (secret: string, offsetSteps = 0) => codeForStep(base32Decode(secret), stepAt(clock) + offsetSteps);

/** Creates the owner through the real link flow and returns the authenticator secret. */
async function setUpOwner(): Promise<string> {
  const link = await createSetupLink(db, { email: 'Owner@Example.com', name: 'Test Owner', now: new Date(clock) });
  const started = await call('POST', '/api/owner/setup/start', { setupToken: link.token });
  const secret = started.body.secret as string;
  const done = await call('POST', '/api/owner/setup/complete', { setupToken: link.token, password: PASSWORD, totpCode: codeAt(secret) });
  expect(done.status).toBe(200);
  clock += 30_000; // the setup code's step is spent
  return secret;
}
async function signIn(secret: string): Promise<string> {
  const result = await call('POST', '/api/owner/session', { email: 'owner@example.com', password: PASSWORD, totpCode: codeAt(secret) });
  expect(result.status).toBe(200);
  clock += 30_000;
  return /stockroom_owner=([\w-]+)/.exec(result.cookie!)![1]!;
}

beforeEach(async () => {
  clock = Date.parse('2026-11-29T10:00:00Z');
  logs = [];
  ({ db, close: closeDb } = await openTestDatabase(logger));
  staticDir = mkdtempSync(join(tmpdir(), 'owner-dist-'));
  writeFileSync(join(staticDir, 'index.html'), '<!doctype html><title>Owner</title>');
  application = await createSyncServer({ db, logger, now: () => new Date(clock), ownerKey: KEY, ownerStaticDir: staticDir });
  await application.listen(0, '127.0.0.1');
  baseUrl = await application.getUrl();
});

afterEach(async () => {
  await application.close();
  await closeDb();
});

describe('owner setup and sign-in (D8)', () => {
  it('sets up through a one-time link, then signs in with password and authenticator code', async () => {
    const secret = await setUpOwner();
    const result = await call('POST', '/api/owner/session', { email: ' owner@example.com ', password: PASSWORD, totpCode: codeAt(secret) });

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ email: 'owner@example.com', name: 'Test Owner' });
    expect(result.cookie).toMatch(/^stockroom_owner=[\w-]{40,}; HttpOnly; SameSite=Strict; Path=\/; Max-Age=43200$/);
    const token = /stockroom_owner=([\w-]+)/.exec(result.cookie!)![1]!;
    expect((await call('GET', '/api/owner/me', undefined, { cookie: `stockroom_owner=${token}` })).body).toMatchObject({ email: 'owner@example.com' });
  });

  it('uses a setup link once, refuses an expired one, and refuses a wrong first code', async () => {
    const link = await createSetupLink(db, { email: 'owner@example.com', name: 'Test Owner', now: new Date(clock) });
    const { secret } = (await call('POST', '/api/owner/setup/start', { setupToken: link.token })).body as { secret: string };
    expect((await call('POST', '/api/owner/setup/complete', { setupToken: link.token, password: PASSWORD, totpCode: '000000' })).body.message).toMatch(/does not match/);
    expect((await call('POST', '/api/owner/setup/complete', { setupToken: link.token, password: 'short', totpCode: codeAt(secret) })).body.message).toMatch(/at least 12/);
    expect((await call('POST', '/api/owner/setup/complete', { setupToken: link.token, password: PASSWORD, totpCode: codeAt(secret) })).status).toBe(200);
    expect((await call('POST', '/api/owner/setup/start', { setupToken: link.token })).body.message).toMatch(/expired or was already used/);

    const late = await createSetupLink(db, { email: 'owner@example.com', name: 'Test Owner', now: new Date(clock) });
    clock += OWNER_LIMITS.setupLinkMs + 1;
    expect((await call('POST', '/api/owner/setup/start', { setupToken: late.token })).status).toBe(400);
  });

  it('gives one message for every failure, never reuses a code, and locks after 5 failures', async () => {
    const secret = await setUpOwner();
    const attempt = (fields: Record<string, string>) => call('POST', '/api/owner/session', { email: 'owner@example.com', password: PASSWORD, totpCode: codeAt(secret), ...fields });

    const failures = [await attempt({ email: 'nobody@example.com' }), await attempt({ password: 'wrong password here' }), await attempt({ totpCode: '123456' })];
    expect(new Set(failures.map(failure => JSON.stringify([failure.status, failure.body.message])))).toHaveProperty('size', 1);
    expect(failures[0]!.status).toBe(401);
    const used = codeAt(secret);
    expect((await attempt({ totpCode: used })).status).toBe(200);
    expect((await attempt({ totpCode: used })).status).toBe(401); // replay within the same 30 seconds

    for (let i = 0; i < 5; i++) await attempt({ password: 'wrong password here' });
    clock += 30_000;
    expect((await attempt({})).status).toBe(401); // locked, even with everything right
    clock += OWNER_LIMITS.lockMs;
    expect((await attempt({ password: 'wrong password here' })).status).toBe(401); // counting restarts after the lock ran out
    clock += 30_000;
    expect((await attempt({})).status).toBe(200);
    expect(logs.filter(line => line.includes('owner.sign_in_failed')).map(line => JSON.parse(line)[1].reason))
      .toEqual(expect.arrayContaining(['unknown_email', 'wrong_password', 'wrong_code', 'locked']));
  });

  it('expires idle sessions and signs out', async () => {
    const secret = await setUpOwner();
    const token = await signIn(secret);
    const me = () => call('GET', '/api/owner/me', undefined, { cookie: `stockroom_owner=${token}` });
    expect((await me()).status).toBe(200);
    expect((await call('DELETE', '/api/owner/session', undefined, { cookie: `stockroom_owner=${token}` })).status).toBe(204);
    expect((await me()).status).toBe(401);

    const second = await signIn(secret);
    // An open tab refreshing in the background does not keep the session alive.
    for (let i = 0; i < 2; i++) {
      clock += OWNER_LIMITS.idleMs / 3;
      expect((await call('GET', '/api/owner/counters', undefined, { cookie: `stockroom_owner=${second}`, 'x-owner-background': '1' })).status).toBe(200);
    }
    clock += OWNER_LIMITS.idleMs / 3 + 1; // 2 hours since the last real activity
    expect((await call('GET', '/api/owner/me', undefined, { cookie: `stockroom_owner=${second}` })).status).toBe(401);
  });

  it('recovers a lost phone with a new setup link, which signs out every old session', async () => {
    const oldSecret = await setUpOwner();
    const oldSession = await signIn(oldSecret);
    const newSecret = await setUpOwnerAgain();

    expect((await call('GET', '/api/owner/me', undefined, { cookie: `stockroom_owner=${oldSession}` })).status).toBe(401);
    expect((await call('POST', '/api/owner/session', { email: 'owner@example.com', password: PASSWORD, totpCode: codeAt(oldSecret) })).status).toBe(401);
    expect(await signIn(newSecret)).toMatch(/^[\w-]{40,}$/);
  });

  it('never logs passwords, codes, setup links or session tokens', async () => {
    const link = await createSetupLink(db, { email: 'owner@example.com', name: 'Test Owner', now: new Date(clock) });
    const { secret } = (await call('POST', '/api/owner/setup/start', { setupToken: link.token })).body as { secret: string };
    const code = codeAt(secret);
    await call('POST', '/api/owner/setup/complete', { setupToken: link.token, password: PASSWORD, totpCode: code });
    clock += 30_000;
    const token = await signIn(secret);
    await call('POST', '/api/owner/session', { email: 'owner@example.com', password: 'a wrong password', totpCode: '654321' });

    const text = logs.join('\n');
    for (const sensitive of [PASSWORD, 'a wrong password', link.token, secret, token, code, 'owner@example.com']) expect(text).not.toContain(sensitive);
  });
});

/** Reissues the setup link (the recovery path) and returns the new authenticator secret. */
async function setUpOwnerAgain(): Promise<string> {
  clock += 30_000;
  const link = await createSetupLink(db, { email: 'owner@example.com', name: 'Test Owner', now: new Date(clock) });
  const { secret } = (await call('POST', '/api/owner/setup/start', { setupToken: link.token })).body as { secret: string };
  await call('POST', '/api/owner/setup/complete', { setupToken: link.token, password: PASSWORD, totpCode: codeAt(secret) });
  clock += 30_000;
  return secret;
}

describe('owner route protection', () => {
  it('refuses every owner route without a session, except sign-in and setup (checked against the real route list)', async () => {
    const routes: [string, string][] = [];
    for (const controller of ownerControllers({ db, logger, now: () => new Date(clock), ownerKey: KEY })) {
      const prefix = Reflect.getMetadata(PATH_METADATA, controller) as string;
      for (const name of Object.getOwnPropertyNames(controller.prototype)) {
        const handler = (controller.prototype as unknown as Record<string, object>)[name]!;
        const path = Reflect.getMetadata(PATH_METADATA, handler) as string | undefined;
        if (path === undefined || name === 'constructor') continue;
        routes.push([RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler) as number]!, `/${prefix}/${path}`.replace(':deviceId', 'x').replace(':issueId', '00000000-0000-0000-0000-000000000000')]);
      }
    }
    const ownerRoutes = routes.filter(([, path]) => path.startsWith('/api/owner/'));
    expect(ownerRoutes.length).toBeGreaterThanOrEqual(10);
    for (const [method, path] of ownerRoutes) {
      const result = await call(method, path, method === 'GET' || method === 'DELETE' ? undefined : {});
      if (['POST /api/owner/session', 'POST /api/owner/setup/start', 'POST /api/owner/setup/complete'].includes(`${method} ${path}`)) expect(result.status, `${method} ${path}`).toBe(400);
      else expect(result.status, `${method} ${path}`).toBe(401);
    }
  });

  it('refuses changes from another origin or with no origin', async () => {
    const secret = await setUpOwner();
    const body = { email: 'owner@example.com', password: PASSWORD, totpCode: codeAt(secret) };
    expect((await call('POST', '/api/owner/session', body, { origin: 'https://evil.example' })).status).toBe(403);
    const noOrigin = await fetch(`${baseUrl}/api/owner/session`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    expect(noOrigin.status).toBe(403);
  });

  it('keeps device secrets and owner sessions to their own routes', async () => {
    const token = await signIn(await setUpOwner());
    await db.query("INSERT INTO device (id, branch_id, secret_hash) VALUES ('device-a', 'branch-a', $1)", [createHash('sha256').update('secret-a').digest()]);

    expect((await call('GET', '/api/owner/counters', undefined, { 'x-device-id': 'device-a', authorization: 'Bearer secret-a' })).status).toBe(401);
    expect((await call('POST', '/sync/v1/operations', { operations: [{ operationId: 'x' }] }, { cookie: `stockroom_owner=${token}` })).status).toBe(401);
  });

  it('serves the owner app with a strict content policy and never a file outside it', async () => {
    const page = await fetch(`${baseUrl}/owner/`);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-security-policy')).toContain("default-src 'self'");
    expect(await (await fetch(`${baseUrl}/owner/..%2f..%2fpackage.json`)).text()).toContain('<title>Owner</title>');
  });
});

describe('counters, enrolment codes and issues', () => {
  it('connects a counter with a one-time code, lists it, and revokes it', async () => {
    const cookie = `stockroom_owner=${await signIn(await setUpOwner())}`;
    const created = await call('POST', '/api/owner/enrolment-codes', { branchId: 'branch-a' }, { cookie });
    expect(created.status).toBe(201);
    const code = created.body.code as string;
    expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);

    expect((await call('POST', '/sync/v1/enrol', { deviceId: 'device-b1', branchId: 'branch-b', enrolmentCode: code, appVersion: '0.1.0' })).body.code).toBe('ENROL_WRONG_BRANCH');
    const enrolled = await call('POST', '/sync/v1/enrol', { deviceId: 'device-a1', branchId: 'branch-a', enrolmentCode: code.toLowerCase(), appVersion: '0.1.0' });
    expect(enrolled.status).toBe(200);
    const secret = enrolled.body.secret as string;
    expect((await call('POST', '/sync/v1/enrol', { deviceId: 'device-a2', branchId: 'branch-a', enrolmentCode: code, appVersion: '0.1.0' })).body.code).toBe('ENROL_INVALID_CODE');
    expect((await call('GET', '/sync/v1/device', undefined, { 'x-device-id': 'device-a1', authorization: `Bearer ${secret}` })).body).toMatchObject({ branchId: 'branch-a', paused: false });

    const counters = (await call('GET', '/api/owner/counters', undefined, { cookie })).body as unknown as { deviceId: string; revoked: boolean; lastSeenAt: string | null; appVersion: string }[];
    expect(counters).toEqual([expect.objectContaining({ deviceId: 'device-a1', revoked: false, appVersion: '0.1.0' })]);
    expect(counters[0]!.lastSeenAt).not.toBeNull();

    expect((await call('POST', '/api/owner/counters/device-a1/revoke', {}, { cookie })).status).toBe(204);
    expect((await call('GET', '/sync/v1/device', undefined, { 'x-device-id': 'device-a1', authorization: `Bearer ${secret}` })).status).toBe(401);
    expect(logs.some(line => line.includes('device.revoked'))).toBe(true);
    expect(logs.join('\n')).not.toContain(code.replace('-', ''));
  });

  it('reconnects an existing counter with a new code (new key, same identity), but never a revoked one', async () => {
    const cookie = `stockroom_owner=${await signIn(await setUpOwner())}`;
    const code = async (branchId = 'branch-a') => (await call('POST', '/api/owner/enrolment-codes', { branchId }, { cookie })).body.code as string;
    const enrol = async (branchId = 'branch-a') => call('POST', '/sync/v1/enrol', { deviceId: 'device-a1', branchId, enrolmentCode: await code(branchId), appVersion: '0.1.0' });
    const check = (secret: string) => call('GET', '/sync/v1/device', undefined, { 'x-device-id': 'device-a1', authorization: `Bearer ${secret}` });
    const first = (await enrol()).body.secret as string;
    await db.query("UPDATE device SET last_sequence = 7 WHERE id = 'device-a1'");

    const second = await enrol();
    expect(second.status).toBe(200);
    expect((await check(first)).status).toBe(401);
    expect((await check(second.body.secret as string)).body).toMatchObject({ lastSequence: 7 });
    expect(logs.some(line => line.includes('enrolment.completed') && line.includes('"rekeyed":true'))).toBe(true);
    expect((await enrol('branch-b')).body.code).toBe('ENROL_WRONG_BRANCH');

    await call('POST', '/api/owner/counters/device-a1/revoke', {}, { cookie });
    const revoked = await enrol();
    expect(revoked.status).toBe(409);
    expect(revoked.body.code).toBe('ENROL_REVOKED');
  });

  it('on a live server: tells counters to bill live, and refuses a counter that still has test bills', async () => {
    await application.close();
    application = await createSyncServer({ db, logger, now: () => new Date(clock), ownerKey: KEY, ownerStaticDir: staticDir, billing: { live: true, taxInvoice: false } });
    await application.listen(0, '127.0.0.1');
    baseUrl = await application.getUrl();
    const cookie = `stockroom_owner=${await signIn(await setUpOwner())}`;
    const code = (await call('POST', '/api/owner/enrolment-codes', { branchId: 'branch-a' }, { cookie })).body.code as string;

    const refused = await call('POST', '/sync/v1/enrol', { deviceId: 'device-a1', enrolmentCode: code, appVersion: '0.1.0', testBills: 3 });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'ENROL_TEST_BILLS' });
    expect(refused.body.message).toContain('Start it fresh');

    const enrolled = await call('POST', '/sync/v1/enrol', { deviceId: 'device-a1', enrolmentCode: code, appVersion: '0.1.0', testBills: 0 }); // same code
    expect(enrolled.status).toBe(200);
    expect(enrolled.body.billing).toEqual({ live: true, taxInvoice: false });
    const device = await call('GET', '/sync/v1/device', undefined, { 'x-device-id': 'device-a1', authorization: `Bearer ${enrolled.body.secret as string}` });
    expect(device.body).toMatchObject({ branchId: 'branch-a', billing: { live: true, taxInvoice: false } });
  });

  it('tells the owner which address counters connect to: the public one on a hosted server, else this computer\'s', async () => {
    const cookie = `stockroom_owner=${await signIn(await setUpOwner())}`;
    const local = (await call('GET', '/api/owner/server-info', undefined, { cookie })).body;
    expect(local).toMatchObject({ publicUrl: null, port: Number(new URL(baseUrl).port) });

    await application.close();
    application = await createSyncServer({ db, logger, now: () => new Date(clock), ownerKey: KEY, ownerStaticDir: staticDir, publicUrl: 'https://sync-server-production.example.app' });
    await application.listen(0, '127.0.0.1');
    baseUrl = await application.getUrl();
    // The host's own network addresses are private to it, so none are offered.
    expect((await call('GET', '/api/owner/server-info', undefined, { cookie })).body).toEqual({ port: null, addresses: [], publicUrl: 'https://sync-server-production.example.app' });
  });

  it('keeps one active counter per branch: a new laptop connects only after the old counter is revoked, and continues its numbering', async () => {
    const cookie = `stockroom_owner=${await signIn(await setUpOwner())}`;
    const code = async (branchId = 'branch-a') => (await call('POST', '/api/owner/enrolment-codes', { branchId }, { cookie })).body.code as string;
    const enrolNew = (deviceId: string, enrolmentCode: string) => call('POST', '/sync/v1/enrol', { deviceId, enrolmentCode, appVersion: '0.1.0' });

    const first = await enrolNew('device-a1', await code());
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ invoiceFloors: {}, skuFloors: {} });
    // The first counter has issued numbers by the time its laptop fails.
    await db.query(`INSERT INTO product (branch_id, sku, name, price_paise, gst_rate_bp, hsn_code, price_version, serial_tracked, imeis_per_unit, created_at, updated_at)
      VALUES ('branch-a', 'A-000007', 'Demo cable', 29900, 1800, '8544', 1, false, null, $1, $1)`, [new Date(clock)]);
    for (const [id, invoice] of [['sale-1', 'A/2026-27/0041'], ['sale-2', 'A/2026-27/0042'], ['sale-3', 'A/2025-26/0900']]) {
      await db.query(`INSERT INTO sale (id, operation_id, branch_id, device_id, user_id, checkout_id, invoice_number, total_paise, payment_method, tendered_paise, change_paise, test_bill, created_at)
        VALUES ($1, $2, 'branch-a', 'device-a1', 'owner-1', $1, $3, 29900, 'upi', NULL, 0, true, $4)`, [id, `op-${id}`, invoice, new Date(clock)]);
    }

    const replacementCode = await code();
    const refused = await enrolNew('device-a2', replacementCode);
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('ENROL_BRANCH_HAS_COUNTER');
    expect(refused.body.message).toContain('revoke the old counter');
    expect((await db.query("SELECT 1 FROM device WHERE id = 'device-a2'")).rows).toEqual([]);
    // Another branch is unaffected.
    expect((await enrolNew('device-b1', await code('branch-b'))).status).toBe(200);

    expect((await call('POST', '/api/owner/counters/device-a1/revoke', {}, { cookie })).status).toBe(204);
    const replaced = await enrolNew('device-a2', replacementCode); // the refused attempt left the code unused
    expect(replaced.status).toBe(200);
    expect(replaced.body).toMatchObject({ branchId: 'branch-a', invoiceFloors: { 'A/2026-27': 42, 'A/2025-26': 900 }, skuFloors: { A: 7 } });
    // A refusal is not a wrong guess, so it does not count towards the lockout.
    expect(logs.some(line => line.includes('enrolment.failed') && line.includes('branch_has_counter'))).toBe(true);
  });

  it('lets exactly one of two counters use the same code at once, and expires codes after 15 minutes', async () => {
    const cookie = `stockroom_owner=${await signIn(await setUpOwner())}`;
    const code = (await call('POST', '/api/owner/enrolment-codes', { branchId: 'branch-a' }, { cookie })).body.code as string;
    const results = await Promise.all(['device-x', 'device-y'].map(deviceId => call('POST', '/sync/v1/enrol', { deviceId, branchId: 'branch-a', enrolmentCode: code, appVersion: '0.1.0' })));
    expect(results.map(result => result.status).sort()).toEqual([200, 400]);

    const late = (await call('POST', '/api/owner/enrolment-codes', { branchId: 'branch-a' }, { cookie })).body.code as string;
    clock += OWNER_LIMITS.enrolmentMs + 1;
    expect((await call('POST', '/sync/v1/enrol', { deviceId: 'device-z', branchId: 'branch-a', enrolmentCode: late, appVersion: '0.1.0' })).body.code).toBe('ENROL_INVALID_CODE');
  });

  it('slows down code guessing after 10 wrong codes', async () => {
    for (let i = 0; i < 10; i++) await call('POST', '/sync/v1/enrol', { deviceId: 'device-x', branchId: 'branch-a', enrolmentCode: 'AAAA-AAAA', appVersion: '0.1.0' });
    expect((await call('POST', '/sync/v1/enrol', { deviceId: 'device-x', branchId: 'branch-a', enrolmentCode: 'AAAA-AAAA', appVersion: '0.1.0' })).status).toBe(429);
  });

  it('lists issues and resolves one as the signed-in owner, resuming the counter', async () => {
    const cookie = `stockroom_owner=${await signIn(await setUpOwner())}`;
    await db.query("INSERT INTO device (id, branch_id, secret_hash, paused_at) VALUES ('device-a', 'branch-a', $1, now())", [createHash('sha256').update('secret-a').digest()]);
    await db.query("INSERT INTO sync_issue (device_id, operation_id, sequence, kind, cause, detail, payload) VALUES ('device-a', 'op-1', 3, 'integrity', 'sequence_gap', 'Expected sequence 1, received 3', '{}')");

    const issues = (await call('GET', '/api/owner/issues', undefined, { cookie })).body as unknown as { id: string; cause: string }[];
    expect(issues).toEqual([expect.objectContaining({ cause: 'sequence_gap', deviceId: 'device-a' })]);
    expect((await call('POST', `/api/owner/issues/${issues[0]!.id}/resolve`, { reason: '' }, { cookie })).status).toBe(400);
    expect((await call('POST', `/api/owner/issues/${issues[0]!.id}/resolve`, { reason: 'Test gap during rehearsal' }, { cookie })).body).toEqual({ deviceId: 'device-a', resumed: true });
    expect((await call('POST', `/api/owner/issues/${issues[0]!.id}/resolve`, { reason: 'Again' }, { cookie })).status).toBe(409);
    const [stored] = (await db.query<{ resolved_by: string; resolved_by_owner_id: string | null }>('SELECT resolved_by, resolved_by_owner_id FROM sync_issue')).rows;
    expect(stored).toMatchObject({ resolved_by: 'Test Owner' });
    expect(stored!.resolved_by_owner_id).toMatch(/^[0-9a-f-]{36}$/);
  });
});
