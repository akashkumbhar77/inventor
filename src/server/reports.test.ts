import { randomBytes } from 'node:crypto';
import type Anthropic from '@anthropic-ai/sdk';
import type { INestApplication, LoggerService } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AssistantProvider } from '../demo/assistant.js';
import { completeSetup, createSetupLink, signIn, startSetup } from './owner.js';
import { loadReportData } from './reports.js';
import { createSyncServer } from './server.js';
import type { SyncDatabase } from './sync.js';
import { openTestDatabase } from './test-database.js';
import { base32Decode, codeForStep, stepAt } from './totp.js';

const NOW = new Date('2026-11-30T12:00:00+05:30');
const KEY = randomBytes(32);
let logs: string[];
const logger: LoggerService = { log: (...args: unknown[]) => { logs.push(JSON.stringify(args)); }, warn: (...args: unknown[]) => { logs.push(JSON.stringify(args)); }, error() {} };
let db: SyncDatabase;
let closeDb: () => Promise<void>;
let application: INestApplication | undefined;
let baseUrl: string;
let cookie: string;

async function product(branchId: string, sku: string, name: string, stock: number, groupId: string | null = null, tracked = false) {
  await db.query(`INSERT INTO product (branch_id, sku, name, price_paise, gst_rate_bp, hsn_code, price_version, serial_tracked, created_at, updated_at, group_id)
    VALUES ($1, $2, $3, 29900, 1800, '8544', 1, $4, $5, $5, $6)`, [branchId, sku, name, tracked, NOW, groupId]);
  await db.query('INSERT INTO inventory_balance (branch_id, sku, quantity) VALUES ($1, $2, $3)', [branchId, sku, stock]);
}
async function sale(branchId: string, invoice: string, at: Date, sku: string, quantity: number, amountPaise: number, testBill = true) {
  const id = `sale-${invoice}`;
  await db.query(`INSERT INTO sale (id, operation_id, branch_id, device_id, user_id, checkout_id, invoice_number, total_paise, payment_method, tendered_paise, change_paise, test_bill, created_at)
    VALUES ($1, $2, $3, 'device-x', 'user-x', $2, $4, $5, 'upi', NULL, 0, $6, $7)`, [id, `op-${invoice}`, branchId, invoice, amountPaise, testBill, at]);
  await db.query(`INSERT INTO sale_line (sale_id, line_no, sku, name, quantity, unit_price_paise, price_version, hsn_code, gst_rate_bp, discount_paise, taxable_paise, cgst_paise, sgst_paise, amount_paise, cost_paise, phones)
    VALUES ($1, 1, $2, 'Line name', $3, 29900, 1, '8544', 1800, 0, $4, 0, 0, $4, NULL, NULL)`, [id, sku, quantity, amountPaise]);
}

async function serve(assistantProvider: AssistantProvider | null = null) {
  application = await createSyncServer({ db, logger, now: () => NOW, ownerKey: KEY, assistantProvider, speech: null });
  await application.listen(0, '127.0.0.1');
  baseUrl = await application.getUrl();
  const link = await createSetupLink(db, { email: 'owner@example.com', name: 'Owner', now: NOW });
  const { secret } = await startSetup(db, KEY, link.token, NOW);
  await completeSetup(db, KEY, { setupToken: link.token, password: 'correct horse battery', totpCode: codeForStep(base32Decode(secret), stepAt(NOW.getTime())), now: NOW });
  const session = await signIn(db, KEY, { email: 'owner@example.com', password: 'correct horse battery', totpCode: codeForStep(base32Decode(secret), stepAt(NOW.getTime()) + 1), now: NOW });
  cookie = `stockroom_owner=${session.token}`;
}
const get = async (path: string) => (await fetch(`${baseUrl}${path}`, { headers: { cookie } })).json() as Promise<Record<string, unknown>>;
const post = (path: string, body: unknown) => fetch(`${baseUrl}${path}`, { method: 'POST', headers: { cookie, origin: baseUrl, 'content-type': 'application/json' }, body: JSON.stringify(body) });

beforeEach(async () => {
  logs = [];
  ({ db, close: closeDb } = await openTestDatabase(logger));
  await db.query("INSERT INTO device (id, branch_id, secret_hash, last_seen_at) VALUES ('device-a', 'branch-a', '\\x00', $1)", [new Date(NOW.getTime() - 5 * 60_000)]);
  await product('branch-a', 'A-000001', 'USB-C cable', 6, '11111111-1111-1111-1111-111111111111');
  await product('branch-b', 'B-000004', 'Type-C cable 1m', 4, '11111111-1111-1111-1111-111111111111');
  await product('branch-a', 'A-000002', 'Phone', 2, null, true);
  await sale('branch-a', 'A/2026-27/0001', new Date(NOW.getTime() - 60 * 60_000), 'A-000001', 2, 70564);
  await sale('branch-b', 'B/2026-27/0001', new Date(NOW.getTime() - 30 * 60_000), 'B-000004', 1, 35282);
  await sale('branch-a', 'A/2026-27/0002', new Date(NOW.getTime() - 40 * 86_400_000), 'A-000002', 1, 1533882);
});

afterEach(async () => {
  await application?.close();
  application = undefined;
  await closeDb();
});

describe('owner purchasing from synced counter data', () => {
  it('lists purchase orders and partial receipt balances for the owner', async () => {
    await db.query(`INSERT INTO purchase_order (id, operation_id, branch_id, supplier_name, reference, status, created_at)
      VALUES ('po-1', 'op-po-1', 'branch-a', 'Demo Supplies', 'SUP-77', 'open', $1)`, [NOW]);
    await db.query(`INSERT INTO purchase_order_line (purchase_order_id, sku, ordered_quantity, received_quantity, unit_cost_paise)
      VALUES ('po-1', 'A-000001', 5, 3, 20000)`);
    await db.query(`INSERT INTO purchase_receipt (id, operation_id, purchase_order_id, branch_id, user_id, created_at)
      VALUES ('pr-1', 'op-pr-1', 'po-1', 'branch-a', 'owner-1', $1)`, [NOW]);
    await db.query(`INSERT INTO purchase_receipt_line (receipt_id, sku, quantity, unit_cost_paise)
      VALUES ('pr-1', 'A-000001', 3, 20000)`);
    await serve();

    const response = await fetch(`${baseUrl}/api/owner/purchasing`, { headers: { cookie } });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([{ purchaseOrderId: 'po-1', branchId: 'branch-a', supplierName: 'Demo Supplies', reference: 'SUP-77', status: 'open', createdAt: NOW.toISOString(), lines: [{ sku: 'A-000001', orderedQuantity: 5, receivedQuantity: 3, unitCostPaise: 20000 }] }]);
  });
});

describe('owner transfer and return status', () => {
  it('lists synced transfers and original-branch returns', async () => {
    await db.query(`INSERT INTO transfer (id, dispatch_operation_id, source_branch_id, destination_branch_id, sku, quantity, status, accepted_quantity, short_quantity, dispatched_at, received_at)
      VALUES ('tr-1', 'op-tr-1', 'branch-a', 'branch-b', 'A-000001', 3, 'discrepancy', 2, 1, $1, $1)`, [NOW]);
    await db.query(`INSERT INTO sale_return (id, operation_id, checkout_id, branch_id, user_id, created_at)
      VALUES ('return-1', 'op-return-1', 'sale-r-1', 'branch-a', 'user-cashier-a', $1)`, [NOW]);
    await db.query(`INSERT INTO sale_return_line (return_id, line_no, sku, quantity, resaleable)
      VALUES ('return-1', 1, 'A-000001', 1, true)`);
    await serve();

    const transfers = await fetch(`${baseUrl}/api/owner/transfers`, { headers: { cookie } });
    expect(transfers.status).toBe(200);
    expect(await transfers.json()).toEqual([{ transferId: 'tr-1', sourceBranchId: 'branch-a', destinationBranchId: 'branch-b', sku: 'A-000001', quantity: 3, status: 'discrepancy', acceptedQuantity: 2, shortQuantity: 1, dispatchedAt: NOW.toISOString(), receivedAt: NOW.toISOString() }]);

    const returns = await fetch(`${baseUrl}/api/owner/returns`, { headers: { cookie } });
    expect(returns.status).toBe(200);
    expect(await returns.json()).toEqual([{ returnId: 'return-1', checkoutId: 'sale-r-1', branchId: 'branch-a', createdAt: NOW.toISOString(), lines: [{ sku: 'A-000001', quantity: 1, resaleable: true }] }]);
  });
});

describe('owner reports on synced data (step 5b)', () => {
  it('counts linked products as one, includes test bills for now, and says how current each branch is', async () => {
    const data = await loadReportData(db, NOW);

    expect(data.includesTestBills).toBe(true);
    expect(data.sales.map(item => item.invoiceNo)).toEqual(['A/2026-27/0002', 'A/2026-27/0001', 'B/2026-27/0001']);
    const cable = data.products.find(item => item.name === 'USB-C cable')!;
    expect(cable.stocks).toEqual({ 'branch-a': 6, 'branch-b': 4 });
    expect(new Set(data.sales.flatMap(item => item.lines).filter(line => line.name === 'Line name' && line.category === 'Other products').map(line => line.sku)).size).toBe(1);
    expect(data.freshness).toEqual([{ branchId: 'branch-a', lastSync: new Date(NOW.getTime() - 5 * 60_000).toISOString(), counters: 1 }, { branchId: 'branch-b', lastSync: null, counters: 0 }]);
    expect(JSON.stringify(data.sales)).not.toMatch(/buyerName":"[^"]/);
  });

  it('leaves test bills out once the server bills live', async () => {
    await sale('branch-a', 'A/2026-27/0009', NOW, 'A-000001', 1, 29900, false);
    const live = await loadReportData(db, NOW, { includeTestBills: false });
    expect(live.includesTestBills).toBe(false);
    expect(live.sales.map(item => item.invoiceNo)).toEqual(['A/2026-27/0009']);
  });

  it('serves the overview and branch charts from the synced sales', async () => {
    await serve();

    const overview = await get('/api/owner/reports/overview?scope=both&period=today');
    expect(overview).toMatchObject({ current: { totalPaise: 105846, bills: 2, units: 3 }, includesTestBills: true });
    expect((overview.topProducts as { name: string; units: number }[])[0]).toMatchObject({ units: 3 }); // both branches' cables, linked
    const branch = await get('/api/owner/reports/branch?branch=branch-a');
    expect(branch).not.toHaveProperty('stockValuePaise');
    expect((branch.busyHours as { hours: number[] }).hours.length).toBeGreaterThan(0);
    expect((await fetch(`${baseUrl}/api/owner/reports/branch?branch=branch-c`, { headers: { cookie } })).status).toBe(400);
  });

  it('answers questions from synced figures, telling the model how current they are, and logs no question text', async () => {
    const calls: { system: string; messages: Anthropic.MessageParam[] }[] = [];
    const responses = [
      { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'get_sales_summary', input: { period: 'today', branch: 'both' } }] },
      { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Sales today are ₹1,058.46.' }] },
    ];
    const provider = { name: 'Anthropic', model: 'claude-opus-5-5', client: { messages: { create: async (params: { system: string; messages: Anthropic.MessageParam[] }) => {
      calls.push(structuredClone(params));
      return responses[calls.length - 1];
    } } } } as unknown as AssistantProvider;
    await serve(provider);

    const response = await post('/api/owner/assistant', { branch: 'branch-a', conversation: [{ role: 'user', text: 'What were sales today at Mr Patil shop?' }] });

    expect(await response.json()).toEqual({ answer: 'Sales today are ₹1,058.46.', chart: null });
    expect(calls[0]!.system).toContain('Branch A 5 minutes ago, Branch B never (no counter connected)');
    expect(calls[0]!.system).toContain('test mode are included');
    expect(calls[0]!.system).not.toContain('fictional');
    const toolResult = (calls[1]!.messages.at(-1)!.content as Anthropic.ToolResultBlockParam[])[0]!;
    expect(JSON.parse(toolResult.content as string)).toMatchObject({ totalRupees: 1058.46, bills: 2 });
    expect(logs.join('\n')).toContain('owner.assistant_answered');
    expect(logs.join('\n')).not.toContain('Mr Patil');
  });

  it('says the assistant and voice are not set up when there are no keys', async () => {
    await serve(null);

    const assistant = await post('/api/owner/assistant', { branch: 'branch-a', conversation: [{ role: 'user', text: 'Sales?' }] });
    expect(assistant.status).toBe(503);
    expect(((await assistant.json()) as { message: string }).message).toMatch(/not set up/);
    const voice = await post('/api/owner/speak', { text: 'Hello' });
    expect(voice.status).toBe(503);
    expect(((await voice.json()) as { message: string }).message).toContain('SARVAM_API_KEY');
  });
});
