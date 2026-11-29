import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, ipcMain, shell, type IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';
import { openCounterDatabase } from '../counter/database.js';
import { sendBillEmail, type EmailConfig } from '../counter/email.js';
import type { ShopProfile } from '../counter/invoice.js';
import { createCounterSession } from '../counter/session.js';
import { BRANCH_CODES, isProvisioned, provisionCounter } from '../counter/provision.js';

const ORIGIN = 'stockroom://app/';
const id = z.string().min(1).max(64);
const mobile = z.string().regex(/^[6-9]\d{9}$/);
const imei = z.string().regex(/^\d{15}$/);
const phoneUnit = z.object({ imei, imei2: imei.optional() }).strict();

const shopSchema = z.object({
  name: z.string().min(1), tagline: z.string(), address: z.string().min(1), phone: z.string().min(1),
  proprietor: z.string(), gstin: z.string().regex(/^[0-9A-Z]{15}$/), terms: z.array(z.string()),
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

const adjustmentSchema = z.object({
  requestId: id, sku: id, quantity: z.number().int().min(-99_999).max(99_999).refine(value => value !== 0),
  reason: z.enum(['damaged', 'lost', 'count_correction', 'wrong_entry', 'other']), note: z.string().max(200).optional(),
  removeImeis: z.array(imei).max(99_999).optional(), restoreImeis: z.array(imei).max(99_999).optional(),
}).strict();

export type CounterResponse<T> = { ok: true; value: T } | { ok: false; error: string };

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
      console.error(`[counter] ${channel} failed`, error);
      return { ok: false, error: 'Unexpected error. Check the last bill before trying again.' };
    }
  });
}

/** Opens the counter database and registers the counter's IPC channels. Counter mode only. */
export function registerCounter(): () => void {
  // shortcut: a development-only override picks a fictional shop profile; packaged builds always use the bundled file.
  const profilePath = !app.isPackaged && process.env.STOCKROOM_SHOP_PROFILE ? process.env.STOCKROOM_SHOP_PROFILE : join(app.getAppPath(), 'config', 'shop-profile.json');
  const shop: ShopProfile = shopSchema.parse(JSON.parse(readFileSync(profilePath, 'utf8')));
  const database = openCounterDatabase(join(app.getPath('userData'), 'counter.db'));
  const session = createCounterSession(database, shop);
  const none = z.undefined();
  // shortcut: in development the Brevo key comes from the project .env and lives on this PC; move sending to the central server before go-live.
  const envFile = join(app.getAppPath(), '.env');
  if (!app.isPackaged && existsSync(envFile)) process.loadEnvFile(envFile);
  const email: EmailConfig | null = process.env.BREVOAPIKEY && process.env.BREVO_SENDER_EMAIL
    ? { apiKey: process.env.BREVOAPIKEY, senderEmail: process.env.BREVO_SENDER_EMAIL, senderName: shop.name }
    : null;

  handle('counter:shop', none, () => ({ ...shop, testMode: session.testMode(), emailEnabled: email !== null, provisioned: isProvisioned(database) }));
  handle('counter:setup', z.object({ branchCode: z.enum(BRANCH_CODES), ownerName: z.string().min(1).max(60), pin: z.string().regex(/^\d{6}$/) }).strict(),
    input => provisionCounter(database, input, Date.now()));
  handle('counter:users', none, () => session.users());
  handle('counter:signIn', z.object({ userId: id, pin: z.string().regex(/^\d{6}$/) }).strict(), input => session.signIn(input.userId, input.pin));
  handle('counter:signOut', none, () => session.signOut());
  handle('counter:catalog', none, () => session.catalog());
  handle('counter:completeSale', saleSchema, input => session.completeSale(input));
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
  handle('counter:emailBill', z.object({ saleId: id, email: z.email().max(254) }).strict(), async (input, event) => {
    if (!email) throw new Error('Email is not set up on this counter');
    // The PDF is the bill screen as printed (print CSS hides the controls); the email text comes from the stored bill.
    const pdf = await event.sender.printToPDF({ pageSize: 'A4', printBackground: true });
    await session.emailBill(input.saleId, input.email, message => sendBillEmail(email, { ...message, pdf }));
  });

  return () => database.close();
}
