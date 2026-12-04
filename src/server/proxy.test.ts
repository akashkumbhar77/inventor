import type { IncomingMessage } from 'node:http';
import type { INestApplication, LoggerService } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { requestOrigin, trustProxyFromEnv } from './proxy.js';
import { createSyncServer } from './server.js';
import type { SyncDatabase } from './sync.js';
import { openTestDatabase } from './test-database.js';

const silent: LoggerService = { log: () => {}, warn: () => {}, error: () => {}, debug: () => {}, verbose: () => {}, fatal: () => {} };
const fakeRequest = (headers: Record<string, string>, remoteAddress = '10.0.0.9', encrypted = false) =>
  ({ headers, socket: { remoteAddress, encrypted } }) as unknown as IncomingMessage;

describe('requestOrigin', () => {
  it('ignores forwarded headers unless the server is told it is behind a proxy', () => {
    expect(requestOrigin(fakeRequest({ 'x-forwarded-proto': 'https', 'x-real-ip': '203.0.113.5' }), false))
      .toEqual({ scheme: 'http', address: '10.0.0.9', local: false });
    expect(requestOrigin(fakeRequest({}, '127.0.0.1'), false)).toEqual({ scheme: 'http', address: '127.0.0.1', local: true });
    expect(requestOrigin(fakeRequest({}, '10.0.0.9', true), false).scheme).toBe('https');
  });

  it('behind a proxy, takes the scheme and client address from its headers and never counts as local', () => {
    expect(requestOrigin(fakeRequest({ 'x-forwarded-proto': 'https', 'x-real-ip': '203.0.113.5' }, '127.0.0.1'), true))
      .toEqual({ scheme: 'https', address: '203.0.113.5', local: false });
    expect(requestOrigin(fakeRequest({}, '127.0.0.1'), true)).toEqual({ scheme: 'http', address: '127.0.0.1', local: false });
  });

  it('reads TRUST_PROXY strictly', () => {
    expect([trustProxyFromEnv('1'), trustProxyFromEnv('true'), trustProxyFromEnv(undefined), trustProxyFromEnv('yes')]).toEqual([true, true, false, false]);
  });
});

describe('server behind a TLS-terminating proxy', () => {
  let db: SyncDatabase;
  let closeDb: () => Promise<void>;
  let application: INestApplication | undefined;
  let baseUrl: string;

  async function start(trustProxy: boolean) {
    await application?.close();
    application = await createSyncServer({ db, logger: silent, trustProxy });
    await application.listen(0, '127.0.0.1');
    baseUrl = await application.getUrl();
  }

  beforeEach(async () => {
    ({ db, close: closeDb } = await openTestDatabase(silent));
  });
  afterEach(async () => {
    await application?.close();
    application = undefined;
    await closeDb();
  });

  it('answers the health check without credentials and without details', async () => {
    await start(true);
    const response = await fetch(`${baseUrl}/health`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
  });

  it('opens the owner app only for requests the proxy marks as HTTPS', async () => {
    await start(true);
    const plain = await fetch(`${baseUrl}/api/owner/counters`);
    expect(plain.status).toBe(403);
    expect(await plain.json()).toMatchObject({ code: 'OWNER_LOCAL_ONLY' });
    const viaProxy = await fetch(`${baseUrl}/api/owner/counters`, { headers: { 'x-forwarded-proto': 'https' } });
    expect(viaProxy.status).toBe(401); // past the HTTPS check; now it needs an owner session
  });

  it('without TRUST_PROXY a forged header does not count as HTTPS (only this computer is let in)', async () => {
    await start(false);
    const local = await fetch(`${baseUrl}/api/owner/counters`, { headers: { 'x-forwarded-proto': 'https' } });
    expect(local.status).toBe(401); // allowed because the test connects from 127.0.0.1, not because of the header
  });

  it('checks the same-origin rule against the scheme the browser used', async () => {
    await start(true);
    const response = await fetch(`${baseUrl}/api/owner/session`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-proto': 'https', origin: baseUrl /* http://… */ }, body: '{}',
    });
    expect(await response.json()).toMatchObject({ code: 'OWNER_BAD_ORIGIN' });
  });

  it('limits wrong connection codes per client, not per proxy', async () => {
    await start(true);
    const tryCode = (ip: string) => fetch(`${baseUrl}/sync/v1/enrol`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-proto': 'https', 'x-real-ip': ip },
      body: JSON.stringify({ deviceId: 'device-x', branchId: 'branch-a', enrolmentCode: 'WRONG-0000', appVersion: '0.1.0' }),
    }).then(response => response.status);
    for (let attempt = 0; attempt < 10; attempt++) expect(await tryCode('203.0.113.5')).toBe(400);
    expect(await tryCode('203.0.113.5')).toBe(429);
    expect(await tryCode('198.51.100.7')).toBe(400); // another shop is not locked out by the first
  });
});
