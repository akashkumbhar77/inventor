import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, ipcMain, shell, type IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';
import { openCounterDatabase } from '../counter/database.js';
import { createFileLog, describeError, type CounterLog } from '../counter/log.js';
import { checkConnection, ConnectionCheckError, enrolCounter, isAllowedServerUrl, parseServerAddress } from '../counter/sync-connect.js';
import { reregisterAsReplacement } from '../counter/restore.js';
import { createSyncRunner } from '../counter/sync-runner.js';
import { raiseNumberFloors, type NumberFloors } from '../counter/number-floors.js';
import { applyBillingMode, countTestBills, type BillingMode } from '../counter/billing-mode.js';
import { emailBillViaServer } from '../counter/bill-email-client.js';
import type { ShopProfile } from '../counter/invoice.js';
import { createCounterSession } from '../counter/session.js';
import { BRANCH_CODES, isProvisioned, syncDeviceId } from '../counter/provision.js';
import { checkHighWaterMark, HIGH_WATER_MARK_FILE, recordHighWaterMark, resetHighWaterMark } from '../counter/high-water-mark.js';
import { isPlaintextDatabase } from '../counter/sqlite.js';
import { loadDatabaseKey } from './database-key.js';
import { createSyncConfigStore } from './sync-config.js';
import type { ReturnRequest } from '../counter/returns.js';
import type { DispatchRequest, ReceiveRequest } from '../counter/transfers.js';
import type { PurchaseOrderRequest, PurchaseReceiptRequest } from '../counter/purchasing.js';

const ORIGIN = 'stockroom://app/';
const id = z.string().min(1).max(64);
const mobile = z.string().regex(/^[6-9]\d{9}$/);
const imei = z.string().regex(/^\d{15}$/);
const phoneUnit = z.object({ imei, imei2: imei.optional() }).strict();

const shopSchema = z.object({
  name: z.string().min(1), tagline: z.string(), address: z.string().min(1), phone: z.string().min(1),
  proprietor: z.string(), gstin: z.string().regex(/^[0-9A-Z]{15}$/), terms: z.array(z.string()),
  blessings: z.array(z.string()).max(2).optional(), logoText: z.string().max(4).optional(), brandName: z.string().max(80).optional(), returnPolicy: z.string().optional(),
}).strict();

// Strict schemas: any extra field (price, total, branch, user) is rejected rather than silently dropped.
const saleSchema = z.object({
  checkoutId: id,
  lines: z.array(z.object({
    sku: id, quantity: z.number().int().positive().max(9999), discountPaise: z.number().int().min(0).optional(), imeis: z.array(imei).max(9999).optional(),
    priceVersion: z.number().int().positive(),
  }).strict()).min(1).max(200),
  payment: z.discriminatedUnion('method', [
    z.object({ method: z.literal('cash'), tenderedPaise: z.number().int().min(0) }).strict(),
    z.object({ method: z.enum(['upi', 'card']) }).strict(),
  ]),
  customer: z.object({ name: z.string().max(80).optional(), mobile: mobile.optional(), whatsappConsent: z.boolean().optional() }).strict().optional(),
}).strict();

const productSchema = z.object({
  requestId: id, name: z.string().min(1).max(80), pricePaise: z.number().int().positive(), gstRateBp: z.number().int().min(0).max(10_000),
  hsnCode: z.string().regex(/^\d{4,8}$/), barcode: z.string().max(32).optional(), openingQuantity: z.number().int().min(0).max(99_999),
  costPaise: z.number().int().min(0).optional(), serialTracked: z.boolean().optional(), imeisPerUnit: z.union([z.literal(1), z.literal(2)]).optional(),
}).strict();
const editSchema = z.object({
  requestId: id, sku: id, name: z.string().min(1).max(80), pricePaise: z.number().int().positive(), gstRateBp: z.number().int().min(0).max(10_000),
  hsnCode: z.string().regex(/^\d{4,8}$/), serialTracked: z.boolean(), imeisPerUnit: z.union([z.literal(1), z.literal(2)]).optional(),
  barcodes: z.array(z.string().min(1).max(64)).max(10),
}).strict();
const receiptSchema = z.object({
  requestId: id, lines: z.array(z.object({
    sku: id, quantity: z.number().int().positive().max(99_999), unitCostPaise: z.number().int().min(0), units: z.array(phoneUnit).max(99_999).optional(),
  }).strict()).min(1).max(200),
  reference: z.string().max(60).optional(),
}).strict();

const returnLine = z.object({ sku: id, quantity: z.number().int().positive().max(99_999), resaleable: z.boolean() }).strict();
const returnSchema = z.object({ requestId: id, checkoutId: id, lines: z.array(returnLine).min(1).max(200) }).strict();
const dispatchSchema = z.object({ requestId: id, destinationBranchId: z.enum(['branch-a', 'branch-b']), sku: id, quantity: z.number().int().positive().max(99_999) }).strict();
const receiveSchema = z.object({ requestId: id, transferId: id, acceptedQuantity: z.number().int().min(0).max(99_999) }).strict();
const purchaseOrderSchema = z.object({
  requestId: id, supplierName: z.string().trim().min(1).max(120), reference: z.string().trim().min(1).max(60).optional(),
  lines: z.array(z.object({ sku: id, orderedQuantity: z.number().int().positive().max(99_999), unitCostPaise: z.number().int().min(0).max(99_999_999_999) }).strict()).min(1).max(200),
}).strict();
const purchaseReceiptSchema = z.object({
  requestId: id, purchaseOrderId: id,
  lines: z.array(z.object({ sku: id, quantity: z.number().int().positive().max(99_999), unitCostPaise: z.number().int().min(0).max(99_999_999_999) }).strict()).min(1).max(200),
}).strict();
const csvImportSchema = z.object({ requestId: id, text: z.string().min(1).max(5_000_000) }).strict();
const csvPreviewSchema = z.object({ text: z.string().min(1).max(5_000_000) }).strict();

const adjustmentSchema = z.object({
  requestId: id, sku: id, quantity: z.number().int().min(-99_999).max(99_999).refine(value => value !== 0),
  reason: z.enum(['damaged', 'lost', 'count_correction', 'wrong_entry', 'other']), note: z.string().max(200).optional(),
  removeImeis: z.array(imei).max(99_999).optional(), restoreImeis: z.array(imei).max(99_999).optional(),
}).strict();

export type CounterResponse<T> = { ok: true; value: T } | { ok: false; error: string };

// Set by registerCounter before any channel is used.
let log: CounterLog = () => {};
/** Runs after every request, so the restore high-water mark follows each committed change. */
let afterRequest: () => void = () => {};

function handle<S extends z.ZodType>(channel: string, schema: S, run: (input: z.infer<S>, event: IpcMainInvokeEvent) => unknown): void {
  ipcMain.handle(channel, async (event: IpcMainInvokeEvent, raw: unknown): Promise<CounterResponse<unknown>> => {
    const frame = event.senderFrame;
    if (!frame || frame !== event.sender.mainFrame || !frame.url.startsWith(ORIGIN)) return { ok: false, error: 'Not allowed' };
    const parsed = schema.safeParse(raw);
    if (!parsed.success) return { ok: false, error: 'Invalid request' };
    try {
      return { ok: true, value: await run(parsed.data, event) };
    } catch (error) {
      // Our own validation messages are plain Errors; anything else (SQLite, filesystem) is logged, not shown.
      if (error instanceof Error && error.constructor === Error && !('code' in error)) return { ok: false, error: error.message };
      // On a packaged laptop the console goes nowhere, so the log file is the only record.
      log('error', 'ipc.failed', { channel, error: describeError(error) });
      console.error(`[counter] ${channel} failed`, error);
      return { ok: false, error: 'Unexpected error. Check the last bill before trying again.' };
    } finally {
      afterRequest();
    }
  });
}

/** Opens the counter database and registers the counter's IPC channels. Counter mode only. */
export function registerCounter(): () => void {
  // shortcut: a development-only override picks a fictional shop profile; packaged builds always use the bundled file.
  const profilePath = !app.isPackaged && process.env.STOCKROOM_SHOP_PROFILE ? process.env.STOCKROOM_SHOP_PROFILE : join(app.getAppPath(), 'config', 'shop-profile.json');
  const shop: ShopProfile = shopSchema.parse(JSON.parse(readFileSync(profilePath, 'utf8')));
  const userData = app.getPath('userData');
  log = createFileLog(join(userData, 'logs'));
  log('info', 'counter.started', { version: app.getVersion(), packaged: app.isPackaged, platform: process.platform });
  const databasePath = join(userData, 'counter.db');
  const encrypting = isPlaintextDatabase(databasePath);
  const database = openCounterDatabase(databasePath, { key: loadDatabaseKey(userData, log) });
  if (encrypting) log('info', 'database.encrypted', {});
  // Before anything can bill: a database behind its high-water mark was restored from a backup (D3).
  const markFile = join(userData, HIGH_WATER_MARK_FILE);
  const markCheck = checkHighWaterMark(database, markFile);
  if (markCheck.result !== 'ok') log('warn', 'restore.detected_at_startup', markCheck);
  const recordMark = (): void => {
    try {
      recordHighWaterMark(database, markFile);
    } catch (error) {
      log('error', 'restore.mark_write_failed', { error: describeError(error) });
    }
  };
  afterRequest = recordMark;
  // Background sync also adds changes (for example applying the owner's price changes).
  const markTimer = setInterval(recordMark, 15_000);
  markTimer.unref();
  const session = createCounterSession(database, shop);
  const device = () => database.prepare('SELECT id, branch_id, last_sequence FROM devices').get() as { id: string; branch_id: string; last_sequence: number } | undefined;
  const syncConfig = createSyncConfigStore(userData, log);
  const pendingDeviceId = (): string => {
    database.prepare("INSERT INTO sync_state (key, value) VALUES ('pending_device_id', ?) ON CONFLICT (key) DO NOTHING").run(randomUUID());
    return String(database.prepare("SELECT value FROM sync_state WHERE key = 'pending_device_id'").get()!.value);
  };
  /** Records this counter's identity and branch as the server registered them. */
  const provisionFromServer = (deviceId: string, branchId: string): void => {
    const branchCode = /^branch-([a-z])$/.exec(branchId)?.[1]?.toUpperCase();
    if (!branchCode || !(BRANCH_CODES as readonly string[]).includes(branchCode)) throw new Error(`The server put this counter on an unknown branch (${branchId})`);
    database.exec('BEGIN IMMEDIATE');
    try {
      if (!isProvisioned(database)) database.prepare('INSERT INTO devices (id, branch_id, branch_code, last_seen_at) VALUES (?, ?, ?, ?)').run(deviceId, branchId, branchCode, Date.now());
      database.exec('COMMIT');
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    }
  };
  const applyNumberFloors = (floors: NumberFloors): void => {
    database.exec('BEGIN IMMEDIATE');
    try {
      raiseNumberFloors(database, floors);
      database.exec('COMMIT');
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    }
  };
  /** The server this counter syncs with, or null when it is not connected. */
  const syncTarget = () => {
    const config = syncConfig.load();
    const current = device();
    // Re-checked on every use: a test-mode http:// address stops working once the counter goes live.
    return config && current && isAllowedServerUrl(config.url, session.testMode()) ? { url: config.url, secret: config.secret, deviceId: syncDeviceId(database), appVersion: app.getVersion() } : null;
  };
  const sync = createSyncRunner({
    database, log,
    onStaffChanged: staffIds => {
      if (session.endSessionIfChanged(staffIds)) log('info', 'session.ended_by_sync', { reason: 'signed-in staff record changed on the server' });
    },
    target: syncTarget,
  });
  sync.nudge();
  const none = z.undefined();

  handle('counter:shop', none, () => ({ ...shop, appVersion: app.getVersion(), testMode: session.testMode(), emailEnabled: syncTarget() !== null, provisioned: isProvisioned(database), branchId: database.prepare('SELECT branch_id FROM devices').get()?.branch_id ?? null }));
  handle('counter:users', none, () => session.users());
  handle('counter:signIn', z.object({ userId: id, pin: z.string().regex(/^\d{6}$/) }).strict(), input => session.signIn(input.userId, input.pin));
  handle('counter:signOut', none, () => session.signOut());
  handle('counter:catalog', none, () => session.catalog());
  handle('counter:completeSale', saleSchema, input => {
    const result = session.completeSale(input);
    sync.nudge();
    return result;
  });
  handle('counter:syncStatus', none, () => ({ ...sync.status(), deviceId: device() ? syncDeviceId(database) : null, server: syncConfig.load()?.url ?? null, signedInUserId: session.signedInUserId() }));
  handle('counter:syncNow', none, async () => {
    // Any signed-in role may retry: sync moves no business data that role could not already see.
    if (!session.signedIn()) throw new Error('Sign in first');
    await sync.syncNow();
  });
  handle('counter:connectSync', z.object({ server: z.string().min(1).max(200), code: z.string().min(4).max(20) }).strict(), async ({ server, code }) => {
    const current = device();
    // Connect-first: a counter with no staff yet is set up by the owner's code alone. Once it has staff, only the owner may reconnect it.
    const userId = current && session.users().length > 0 ? session.authorize('users.manage', 'Only the owner can connect this counter to the server').userId : null;
    const url = parseServerAddress(server, session.testMode());
    // The ID is kept before the server sees it, so a connect interrupted after the server registered it can simply be retried.
    const deviceId = current ? syncDeviceId(database) : pendingDeviceId();
    try {
      let enrolled: { secret: string; branchId: string; floors?: NumberFloors; billing?: BillingMode | null };
      let replacement: Awaited<ReturnType<typeof reregisterAsReplacement>> | null = null;
      try {
        enrolled = await enrolCounter({
          url, deviceId, branchId: current ? String(current.branch_id) : undefined, code, appVersion: app.getVersion(),
          localLastSequence: current ? Number(current.last_sequence) : undefined, testBills: current ? countTestBills(database) : 0,
        });
      } catch (error) {
        // D3: restored from a backup (the server holds more of its changes) or revoked: register again as a replacement.
        if (!(current && error instanceof ConnectionCheckError && (error.code === 'ENROL_RESTORED' || error.code === 'ENROL_REVOKED'))) throw error;
        replacement = await reregisterAsReplacement(database, { url, code, appVersion: app.getVersion() });
        enrolled = { secret: replacement.secret, branchId: String(current.branch_id) };
        log('warn', 'sync.reregistered', { userId, reason: error.code, previousDeviceId: replacement.previousDeviceId, deviceId: replacement.deviceId, known: replacement.known, remaining: replacement.remaining, lost: replacement.lost });
      }
      const id = replacement?.deviceId ?? deviceId;
      if (!current) provisionFromServer(id, enrolled.branchId);
      // Continue the branch's numbering: a new laptop replacing a failed one must not reissue invoice or product numbers.
      if (enrolled.floors) applyNumberFloors(enrolled.floors);
      // Test or live billing, as this server is set up (it refused a counter with test bills if it is live).
      if (enrolled.billing) log('info', 'billing.mode', { outcome: applyBillingMode(database, enrolled.billing, Date.now()), live: enrolled.billing.live });
      // The secret was just issued, so this mainly proves the round trip; it also catches a server on another branch.
      const checked = await checkConnection({ url, secret: enrolled.secret, deviceId: id, appVersion: app.getVersion() }, enrolled.branchId);
      syncConfig.save({ url, secret: enrolled.secret });
      if (replacement) resetHighWaterMark(database, markFile);
      log('info', 'sync.connected', { userId, server: url, deviceId: id, branchId: enrolled.branchId, newCounter: !current, replacement: replacement !== null, serverLastSequence: checked.lastSequence, serverPaused: checked.paused });
      sync.nudge();
      return replacement ? { replaced: true, known: replacement.known, remaining: replacement.remaining, lost: Object.values(replacement.lost).reduce((sum, n) => sum + n, 0) } : { replaced: false };
    } catch (error) {
      log('warn', 'sync.connect_failed', { userId, server: url, deviceId, requestId: error instanceof ConnectionCheckError ? error.requestId : null, error: describeError(error) });
      throw new Error(error instanceof ConnectionCheckError ? error.message : (error as Error).message);
    }
  });
  handle('counter:addProduct', productSchema, input => session.addProduct(input));
  handle('counter:linkBarcode', z.object({ sku: id, barcode: z.string().min(1).max(32) }).strict(), input => session.linkBarcode(input));
  handle('counter:receiveStock', receiptSchema, input => session.receiveStock(input));
  handle('counter:editProduct', editSchema, input => session.editProduct(input));
  handle('counter:adjustStock', adjustmentSchema, input => session.adjustStock(input));
  handle('counter:stockValue', none, () => session.stockValue());
  handle('counter:findPhone', imei, code => session.findPhone(code));
  handle('counter:recentBills', none, () => session.recentBills());
  handle('counter:invoice', id, saleId => session.invoice(saleId));
  handle('counter:openWhatsApp', z.object({ saleId: id, mobile: mobile.optional() }).strict(), async input => {
    const url = session.whatsappLink(input.saleId, input.mobile);
    if (!url.startsWith('https://wa.me/')) throw new Error('Invalid WhatsApp link');
    await shell.openExternal(url);
  });
  handle('counter:recordReturn', returnSchema, input => session.recordReturn(input as ReturnRequest));
  handle('counter:dispatchTransfer', dispatchSchema, input => session.dispatchTransfer(input as DispatchRequest));
  handle('counter:receiveTransfer', receiveSchema, input => session.receiveTransfer(input as ReceiveRequest));
  handle('counter:createPurchaseOrder', purchaseOrderSchema, input => session.createPurchaseOrder(input as PurchaseOrderRequest));
  handle('counter:receivePurchase', purchaseReceiptSchema, input => session.receivePurchase(input as PurchaseReceiptRequest));
  handle('counter:previewProductCsv', csvPreviewSchema, input => session.previewProductCsv(input.text));
  handle('counter:importProductCsv', csvImportSchema, input => session.importProductCsv(input.requestId, input.text));
  handle('counter:listTransfers', none, () => session.listTransfers());
  handle('counter:listPurchaseOrders', none, () => session.listPurchaseOrders());
  handle('counter:emailBill', z.object({ saleId: id, email: z.email().max(254) }).strict(), async (input, event) => {
    // Sent through the central server, which holds the Brevo key; counters keep no email credentials.
    const target = syncTarget();
    if (!target) throw new Error('Connect this counter to the server to email bills');
    // The PDF is the bill screen as printed (print CSS hides the controls); the email text comes from the stored bill.
    const pdf = await event.sender.printToPDF({ pageSize: 'A5', printBackground: true, preferCSSPageSize: true }); // the bill's own @page: A5, 6 mm margins
    await session.emailBill(input.saleId, input.email, message => emailBillViaServer(target, { ...message, pdf, senderName: shop.brandName ?? shop.name }));
  });

  return () => {
    clearInterval(markTimer);
    recordMark();
    sync.stop();
    log('info', 'counter.stopped', { pending: sync.status().pending });
    database.close();
  };
}
