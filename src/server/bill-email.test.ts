import { createHash } from 'node:crypto';
import type { INestApplication, LoggerService } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { emailBillViaServer } from '../counter/bill-email-client.js';
import type { SyncTarget } from '../counter/sync-client.js';
import { BILL_EMAILS_PER_HOUR, createBillEmailSender } from './bill-email.js';
import { createSyncServer } from './server.js';
import type { SyncDatabase } from './sync.js';
import { openTestDatabase } from './test-database.js';

const CUSTOMER = 'fictional.customer@example.com';
const PDF = Buffer.from('%PDF-1.7\nfictional bill\n%%EOF');
const bill = { to: CUSTOMER, subject: 'TEST BILL – NOT VALID – Demo Shop Bill A/2026-27/0001', text: 'Demo Shop\nBill A/2026-27/0001', fileName: 'Bill-A-2026-27-0001.pdf', senderName: 'Demo Shop', pdf: PDF };

let db: SyncDatabase;
let closeDb: () => Promise<void>;
let application: INestApplication | undefined;
let target: SyncTarget;
let logs: string[];
let brevoRequests: { url: string; headers: Headers; body: Record<string, unknown> }[];
let brevoStatus: number;

const logger: LoggerService = Object.fromEntries(['log', 'warn', 'error', 'debug', 'verbose', 'fatal']
  .map(level => [level, (...params: unknown[]) => logs.push(JSON.stringify([level, ...params.map(param => param instanceof Error ? param.message : param)]))])) as unknown as LoggerService;

const brevo: typeof fetch = async (url, init) => {
  brevoRequests.push({ url: String(url), headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) as Record<string, unknown> });
  return brevoStatus === 201 ? new Response('{"messageId":"fictional"}', { status: 201 }) : new Response('{"message":"sender not verified"}', { status: brevoStatus });
};

async function start(billEmail: boolean) {
  await application?.close();
  application = await createSyncServer({
    db, logger,
    billEmail: billEmail ? createBillEmailSender({ email: { apiKey: 'server-only-key', senderEmail: 'bills@example.com' }, fetch: brevo }) : null,
  });
  await application.listen(0, '127.0.0.1');
  target = { url: await application.getUrl(), deviceId: 'device-a', secret: 'secret-a' };
}

beforeEach(async () => {
  logs = [];
  brevoRequests = [];
  brevoStatus = 201;
  ({ db, close: closeDb } = await openTestDatabase(logger));
  await db.query("INSERT INTO device (id, branch_id, secret_hash) VALUES ('device-a', 'branch-a', $1)", [createHash('sha256').update('secret-a').digest()]);
  await start(true);
});

afterEach(async () => {
  await application?.close();
  application = undefined;
  await closeDb();
});

describe('bill email through the server', () => {
  it('sends the counter\'s bill through Brevo with the server\'s key, and keeps the address out of the log', async () => {
    await emailBillViaServer(target, bill);

    expect(brevoRequests).toHaveLength(1);
    const [request] = brevoRequests;
    expect(request!.url).toBe('https://api.brevo.com/v3/smtp/email');
    expect(request!.headers.get('api-key')).toBe('server-only-key');
    expect(request!.body).toMatchObject({
      sender: { email: 'bills@example.com', name: 'Demo Shop' }, to: [{ email: CUSTOMER }], subject: bill.subject, textContent: bill.text,
      attachment: [{ name: 'Bill-A-2026-27-0001.pdf', content: PDF.toString('base64') }],
    });
    expect(logs.some(line => line.includes('bill_email.sent'))).toBe(true);
    expect(logs.join('\n')).not.toContain(CUSTOMER);
    expect(logs.join('\n')).not.toContain('server-only-key');
  });

  it('refuses a counter that is not enrolled, or a wrong secret, before anything is sent', async () => {
    await expect(emailBillViaServer({ ...target, secret: 'wrong' }, bill)).rejects.toThrow('did not accept this counter');
    await expect(emailBillViaServer({ ...target, deviceId: 'device-unknown' }, bill)).rejects.toThrow('did not accept this counter');
    expect(brevoRequests).toHaveLength(0);
  });

  it('tells the cashier when the server has no email settings', async () => {
    await start(false);
    await expect(emailBillViaServer(target, bill)).rejects.toThrow('Email is not set up on the server.');
  });

  it('rejects a bad address or an attachment that is not a PDF', async () => {
    await expect(emailBillViaServer(target, { ...bill, to: 'not-an-address' })).rejects.toThrow('Enter a valid email address');
    await expect(emailBillViaServer(target, { ...bill, pdf: Buffer.from('<html>not a pdf</html>') })).rejects.toThrow('not a PDF');
    expect(brevoRequests).toHaveLength(0);
    expect(logs.join('\n')).not.toContain('not-an-address');
  });

  it('passes on Brevo\'s reason when it refuses, with a reference to find in the log', async () => {
    brevoStatus = 400;
    await expect(emailBillViaServer(target, bill)).rejects.toThrow(/Email not sent \(400: sender not verified\) \(ref [0-9a-f]{8}\)/);
  });

  it('limits each counter to a set number of emails an hour', async () => {
    for (let index = 0; index < BILL_EMAILS_PER_HOUR; index++) await emailBillViaServer(target, bill);
    await expect(emailBillViaServer(target, bill)).rejects.toThrow(`emailed ${BILL_EMAILS_PER_HOUR} bills in the last hour`);
    expect(brevoRequests).toHaveLength(BILL_EMAILS_PER_HOUR);
  });

  it('says so when the server cannot be reached', async () => {
    await expect(emailBillViaServer({ ...target, url: 'http://127.0.0.1:9' }, bill)).rejects.toThrow('Could not reach the server to email the bill');
  });
});
