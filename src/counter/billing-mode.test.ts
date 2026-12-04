import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplication, LoggerService } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Actor } from '../domain/permissions.js';
import type { BillingMode } from '../server/billing.js';
import { createEnrolmentCode } from '../server/owner.js';
import { createSyncServer } from '../server/server.js';
import type { SyncDatabase } from '../server/sync.js';
import { openTestDatabase } from '../server/test-database.js';
import { applyBillingMode, countTestBills } from './billing-mode.js';
import { openCounterDatabase } from './database.js';
import { getInvoice, whatsappMessage } from './invoice.js';
import { completeSale } from './sale.js';
import type { CounterDatabase } from './sqlite.js';
import { addProduct } from './stock.js';
import { enrolCounter } from './sync-connect.js';
import type { SyncTarget } from './sync-client.js';
import { createSyncRunner } from './sync-runner.js';
import { TEST_SHOP } from './test-fixtures.js';

const NOW = Date.parse('2026-12-04T10:00:00Z');
const owner: Actor = { userId: 'user-owner-a', grants: [{ branchId: 'branch-a', role: 'owner' }], authenticatedAt: NOW - 60_000, testMode: true };
const silent: LoggerService = { log() {}, warn() {}, error() {} };
let server: SyncDatabase;
let closeServer: () => Promise<void>;
let application: INestApplication | undefined;
let url: string;
let dir: string;
let open: CounterDatabase[];
let clock: number;
let sales: number;
let logs: string[];

async function serve(billing: BillingMode) {
  await application?.close();
  application = await createSyncServer({ db: server, logger: silent, billing });
  await application.listen(0, '127.0.0.1');
  url = await application.getUrl();
}
const code = async () => (await createEnrolmentCode(server, { branchId: 'branch-a', ownerId: '00000000-0000-0000-0000-0000000000aa', now: new Date() })).code;
function counter(name: string): CounterDatabase {
  const database = openCounterDatabase(join(dir, name), { now: NOW });
  database.exec("INSERT INTO devices (id, branch_id, branch_code) VALUES ('device-1', 'branch-a', 'A')");
  open.push(database);
  return database;
}
const sell = (database: CounterDatabase, sku: string) => {
  sales += 1;
  return completeSale(database, owner, { checkoutId: `c-${sales}`, branchId: 'branch-a', lines: [{ sku, quantity: 1 }], payment: { method: 'upi' } }, (clock += 1000));
};
const cable = (database: CounterDatabase) =>
  addProduct(database, owner, { requestId: `p-${sales}`, name: 'Cable', pricePaise: 29900, gstRateBp: 1800, hsnCode: '8544', openingQuantity: 20, costPaise: 12000 }, (clock += 1000)).sku;
const runner = (database: CounterDatabase, target: () => SyncTarget) =>
  createSyncRunner({ database, target, log: (_level, event) => { logs.push(event); }, now: () => clock, schedule: () => null, cancel: () => {} });
const sync = async (database: CounterDatabase, target: SyncTarget) => {
  const once = runner(database, () => target);
  await once.syncNow();
  return once.status();
};
const testMode = (database: CounterDatabase) => Number(database.prepare('SELECT test_mode FROM devices').get()!.test_mode) === 1;

beforeEach(async () => {
  clock = NOW;
  sales = 0;
  open = [];
  logs = [];
  dir = mkdtempSync(join(tmpdir(), 'billing-mode-test-'));
  ({ db: server, close: closeServer } = await openTestDatabase(silent));
});

afterEach(async () => {
  for (const database of open) if (database.isOpen) database.close();
  await application?.close();
  application = undefined;
  await closeServer();
  rmSync(dir, { recursive: true, force: true });
});

describe('live billing, decided by the server (2026-12-04)', () => {
  it('a fresh counter on a live server bills with no test wording, then titles later bills "Tax Invoice" once that is switched on', async () => {
    await serve({ live: true, taxInvoice: false });
    const database = counter('live.db');
    const enrolled = await enrolCounter({ url, deviceId: 'device-1', code: await code(), appVersion: '0.1.0', testBills: countTestBills(database) });
    expect(enrolled.billing).toEqual({ live: true, taxInvoice: false });
    expect(applyBillingMode(database, enrolled.billing!, clock)).toBe('live');
    expect(testMode(database)).toBe(false);

    const sku = cable(database);
    const first = getInvoice(database, sell(database, sku).saleId);
    expect(first).toMatchObject({ testBill: false, title: 'Bill' });
    expect(whatsappMessage(first, TEST_SHOP)).not.toMatch(/TEST|Tax Invoice/);
    // The message names the shop as the brand is written, not in the bill's capitals.
    expect(whatsappMessage(first, { ...TEST_SHOP, name: 'DEMO SHOP', brandName: 'Demo Shop' })).toMatch(/^\*Demo Shop\*$/m);
    expect(whatsappMessage(first, { ...TEST_SHOP, name: 'DEMO SHOP' })).toMatch(/^\*DEMO SHOP\*$/m);
    const target = { url, deviceId: 'device-1', secret: enrolled.secret };
    expect(await sync(database, target)).toMatchObject({ state: 'synced', pending: 0 });
    expect((await server.query('SELECT invoice_number, test_bill FROM sale')).rows).toEqual([{ invoice_number: first.invoiceNumber, test_bill: false }]);

    // The accountant signs off: tax invoices are switched on at the server, and the counter takes it at the next sync.
    await serve({ live: true, taxInvoice: true });
    expect(await sync(database, { ...target, url })).toMatchObject({ state: 'synced' });
    expect(logs).toContain('billing.mode_changed');
    const later = getInvoice(database, sell(database, sku).saleId);
    expect(later.title).toBe('Tax Invoice');
    expect(whatsappMessage(later, TEST_SHOP)).toContain(`Tax Invoice ${later.invoiceNumber}`);
    expect(getInvoice(database, first.saleId).title).toBe('Bill'); // a bill keeps the title it was issued with
  });

  it('never switches a counter that has test bills to live: its live bills would continue the test numbering', async () => {
    await serve({ live: false, taxInvoice: false });
    const database = counter('tested.db');
    const enrolled = await enrolCounter({ url, deviceId: 'device-1', code: await code(), appVersion: '0.1.0' });
    expect(enrolled.billing).toEqual({ live: false, taxInvoice: false });
    sell(database, cable(database));
    expect(countTestBills(database)).toBe(1);

    // The same server is later switched to live while this counter still holds a test bill.
    await serve({ live: true, taxInvoice: false });
    const running = runner(database, () => ({ url, deviceId: 'device-1', secret: enrolled.secret }));
    await running.syncNow();
    expect(running.status()).toMatchObject({ state: 'synced' });
    expect(testMode(database)).toBe(true);
    await running.syncNow();
    expect(logs.filter(event => event === 'billing.live_refused')).toHaveLength(1); // logged once, not every sync
    expect(applyBillingMode(database, { live: true, taxInvoice: true }, clock)).toBe('blocked_test_bills');
  });

  it('a live counter stays live if the server later says test (a lost setting must not stamp real bills "TEST BILL")', async () => {
    await serve({ live: true, taxInvoice: false });
    const database = counter('kept.db');
    const enrolled = await enrolCounter({ url, deviceId: 'device-1', code: await code(), appVersion: '0.1.0', testBills: 0 });
    applyBillingMode(database, enrolled.billing!, clock);

    await serve({ live: false, taxInvoice: false });
    const running = runner(database, () => ({ url, deviceId: 'device-1', secret: enrolled.secret }));
    await running.syncNow();
    await running.syncNow();
    expect(testMode(database)).toBe(false);
    expect(logs.filter(event => event === 'billing.kept_live')).toHaveLength(1);
    const bill = getInvoice(database, sell(database, cable(database)).saleId);
    expect(bill.testBill).toBe(false);
    expect(whatsappMessage(bill, TEST_SHOP)).not.toMatch(/TEST/);
  });

  it('a test-mode server keeps counters in test mode', async () => {
    await serve({ live: false, taxInvoice: false });
    const database = counter('staging.db');
    const enrolled = await enrolCounter({ url, deviceId: 'device-1', code: await code(), appVersion: '0.1.0' });
    expect(applyBillingMode(database, enrolled.billing!, clock)).toBe('unchanged');
    const bill = getInvoice(database, sell(database, cable(database)).saleId);
    expect(bill).toMatchObject({ testBill: true, title: 'Bill' });
    expect(whatsappMessage(bill, TEST_SHOP)).toMatch(/^\*TEST BILL – NOT VALID\*/);
  });
});
