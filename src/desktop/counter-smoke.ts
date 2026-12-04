// End-to-end check of the production counter in Electron: throwaway profile, fictional shop, WhatsApp and email stubbed.
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RESTORE_BLOCK_MESSAGE } from '../counter/restore.js';
import { CounterDatabase, isPlaintextDatabase } from '../counter/sqlite.js';
import { _electron as electron, type Page } from 'playwright';
import { DEV_IMEIS, seedDevCounter } from '../counter/dev-seed.js';
import { TEST_SHOP } from '../counter/test-fixtures.js';
import { financialYear } from '../domain/gst.js';
import { readDatabaseKey } from './test-database-key.js';

const profile = mkdtempSync(join(tmpdir(), 'stockroom-counter-'));
const shopFile = join(profile, 'shop.json');
writeFileSync(shopFile, JSON.stringify(TEST_SHOP));
await seedDevCounter(profile);

/** A keyboard-wedge scanner: characters a few milliseconds apart, then Enter. */
async function scan(page: Page, code: string): Promise<void> {
  await page.keyboard.type(code);
  await page.keyboard.press('Enter');
}

async function fillProduct(page: Page, name: string, price: string, hsn: string, quantity: string): Promise<void> {
  const form = page.getByRole('form', { name: 'Add product' });
  await form.getByRole('textbox', { name: 'Product name' }).fill(name);
  await form.getByRole('textbox', { name: 'Selling price before GST ₹' }).fill(price);
  await form.getByRole('textbox', { name: 'GST %' }).fill('18');
  await form.getByRole('textbox', { name: 'HSN code' }).fill(hsn);
  await form.getByRole('textbox', { name: 'Opening stock' }).fill(quantity);
  if (quantity) await form.getByRole('textbox', { name: 'Purchase cost before GST ₹' }).fill('80');
  await form.getByRole('button', { name: 'Save product' }).click();
}

// Brevo settings are set on purpose: the counter must ignore them, since only the server sends email now.
const launch = () => electron.launch({ args: ['.', '--counter'], env: { ...process.env, STOCKROOM_PROFILE_DIR: profile, STOCKROOM_SHOP_PROFILE: shopFile, BREVOAPIKEY: 'smoke-test-key', BREVO_SENDER_EMAIL: 'counter@example.com' } });
let application = await launch();
try {
  await application.evaluate(({ shell }) => {
    const opened: string[] = [];
    Reflect.set(globalThis, '__opened', opened);
    shell.openExternal = async (url: string) => { opened.push(url); };
    // Every main-process request is recorded: this unconnected counter should make none.
    const requests: { url: string; body: string }[] = [];
    Reflect.set(globalThis, '__requests', requests);
    globalThis.fetch = async (url, init) => {
      requests.push({ url: String(url), body: String(init?.body) });
      return new Response('{"messageId":"smoke"}', { status: 201 });
    };
  });
  const page = await application.firstWindow();
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.getByRole('heading', { name: 'Who is billing?' }).waitFor();
  assert.equal(page.url(), 'stockroom://app/counter.html');
  assert.equal(await page.evaluate(() => 'require' in window), false);
  assert.deepEqual(await page.evaluate(() => Object.keys(window.counter ?? {}).sort()),
    ['addProduct', 'adjustStock', 'catalog', 'completeSale', 'connectSync', 'createPurchaseOrder', 'dispatchTransfer', 'editProduct', 'emailBill', 'findPhone', 'importProductCsv', 'invoice', 'linkBarcode', 'listPurchaseOrders', 'listTransfers', 'openWhatsApp', 'previewProductCsv', 'receivePurchase', 'receiveStock', 'receiveTransfer', 'recentBills', 'recordReturn', 'shop', 'signIn', 'signOut', 'stockValue', 'syncNow', 'syncStatus', 'users']);
  assert.equal(await page.getByText('TEST MODE – bills are not valid').count(), 1);
  await page.getByTestId('sync-status').filter({ hasText: 'Not connected to server' }).waitFor();
  // Connecting needs the owner, even through the bridge directly.
  assert.deepEqual(await page.evaluate(() => window.counter!.connectSync({ server: 'http://127.0.0.1:3100', code: 'ABCD-2345' })), { ok: false, error: 'Sign in first' });

  // The bridge rejects extra fields such as a price, and refuses to sell before sign-in.
  assert.deepEqual(await page.evaluate(() => window.counter!.completeSale({ checkoutId: 'x', lines: [{ sku: 'DEMO-CABLE-01', quantity: 1, pricePaise: 1 }], payment: { method: 'upi' } })),
    { ok: false, error: 'Invalid request' });
  assert.deepEqual(await page.evaluate(() => window.counter!.completeSale({ checkoutId: 'x', lines: [{ sku: 'DEMO-CABLE-01', quantity: 1, priceVersion: 1 }], payment: { method: 'upi' } })),
    { ok: false, error: 'Sign in first' });

  await page.getByRole('button', { name: 'Demo Cashier' }).click();
  // A stray box scan on the PIN screen is ignored rather than counted as wrong PINs.
  await scan(page, '2000001000021');
  await page.keyboard.type('2000001000021', { delay: 100 }); // a slow wireless scanner: still never a PIN attempt
  await page.keyboard.press('Enter');
  await page.keyboard.type('000000', { delay: 60 });
  await page.getByRole('alert').filter({ hasText: 'Wrong PIN' }).waitFor();
  await page.keyboard.type('135790', { delay: 60 });
  await page.getByRole('searchbox', { name: 'Search products' }).fill('cable');
  await page.getByRole('button', { name: 'Add Demo USB-C cable 1 m' }).click();
  assert.equal(await page.getByRole('textbox', { name: 'Discount on Demo USB-C cable 1 m' }).count(), 0);
  await page.getByRole('button', { name: 'Sign out' }).click();

  await page.getByRole('button', { name: 'Demo Manager' }).click();
  await page.keyboard.type('975310', { delay: 60 });
  await page.getByRole('searchbox', { name: 'Search products' }).fill('cable');
  await page.getByRole('button', { name: 'Add Demo USB-C cable 1 m' }).click();
  await page.getByRole('button', { name: 'One more Demo USB-C cable 1 m' }).click();
  await page.getByRole('button', { name: 'Discount' }).click();
  await page.getByRole('textbox', { name: 'Discount on Demo USB-C cable 1 m' }).fill('18');
  assert.equal(await page.getByTestId('net-amount').innerText(), '₹684.40'); // (2 × ₹299 − ₹18) + 18% GST

  await page.getByRole('textbox', { name: 'Name' }).fill('Demo Customer');
  await page.getByRole('textbox', { name: 'Mobile (WhatsApp)' }).fill('9876543210');
  await page.getByRole('checkbox', { name: /Customer agreed/ }).check();
  await page.getByRole('button', { name: 'Cash' }).click();
  await page.getByRole('textbox', { name: 'Cash received ₹' }).fill('700');
  await page.getByText('Change: ₹15.60').waitFor();
  await page.getByRole('button', { name: /Complete sale/ }).click();

  const expectedInvoice = `A/${financialYear(Date.now())}/0001`;
  await page.getByTestId('invoice-number').filter({ hasText: expectedInvoice }).waitFor();
  assert.equal(await page.getByText('TEST BILL – NOT VALID').count(), 1);
  assert.equal(await page.getByTestId('invoice-net').innerText(), '₹684.40');

  await page.getByRole('button', { name: 'Send on WhatsApp' }).click();
  await page.getByText('WhatsApp opened. Press Send there.').waitFor();
  const opened = await application.evaluate(() => Reflect.get(globalThis, '__opened') as string[]);
  assert.equal(opened.length, 1);
  assert.ok(opened[0]!.startsWith('https://wa.me/919876543210?text='));
  assert.ok(decodeURIComponent(opened[0]!).includes(expectedInvoice));

  // Email goes through the central server, so a counter that is not connected offers none, even with Brevo settings
  // in its environment, and never calls Brevo itself (the server side is tested in src/server/bill-email.test.ts).
  assert.equal(await page.getByRole('button', { name: 'Send by email' }).count(), 0);
  const saleId = await page.evaluate(() => window.counter!.recentBills()).then(result => ((result as { ok: true; value: { saleId: string }[] }).value[0]!.saleId));
  assert.deepEqual(await page.evaluate(id => window.counter!.emailBill({ saleId: id, email: 'customer@example.com' }), saleId),
    { ok: false, error: 'Connect this counter to the server to email bills' });
  const requests = await application.evaluate(() => Reflect.get(globalThis, '__requests') as { url: string; body: string }[]);
  assert.deepEqual(requests.map(request => request.url), []);

  await page.getByRole('button', { name: 'New bill' }).click();
  await page.getByRole('searchbox', { name: 'Search products' }).fill('cable');
  await page.getByText('23 in stock').waitFor();

  // Scanning box barcodes while billing (cashier).
  await page.getByRole('heading', { name: 'Current bill' }).click();
  await scan(page, '2000001000021');
  await page.getByRole('button', { name: 'One more Demo USB-C cable 1 m' }).waitFor();
  await page.getByRole('button', { name: 'Cash' }).click();
  await page.getByRole('textbox', { name: 'Cash received ₹' }).focus();
  await scan(page, '2000001000038'); // scan lands in the cash field: the field is cleared and the item added
  await page.getByRole('button', { name: 'One more Demo 20 W charger' }).waitFor();
  assert.equal(await page.getByRole('textbox', { name: 'Cash received ₹' }).inputValue(), '');
  await page.getByRole('textbox', { name: 'Cash received ₹' }).focus();
  await page.keyboard.type('2000001000045', { delay: 100 }); // slow scanner into the cash field
  await page.keyboard.press('Enter');
  await page.getByText('Demo wireless earbuds').first().waitFor();
  assert.equal(await page.getByRole('textbox', { name: 'Cash received ₹' }).inputValue(), '');
  await page.getByRole('textbox', { name: 'Mobile (WhatsApp)' }).focus();
  await scan(page, '8901234567890'); // unknown box scanned into the mobile field must not become a phone number
  assert.equal(await page.getByRole('textbox', { name: 'Mobile (WhatsApp)' }).inputValue(), '');
  await page.getByRole('heading', { name: 'Current bill' }).click();
  await scan(page, '2000001000991');
  await page.getByText('Ask the owner to add this product, then scan again.').waitFor();
  await scan(page, '100000000000991'); // a valid IMEI this shop never received
  await page.getByText('IMEI 100000000000991 is not in stock. Receive the phone first.').waitFor();

  // Owner: add an unknown boxed product straight from a scan, then add and receive one without a barcode.
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.getByRole('button', { name: 'Demo Owner' }).click();
  await page.keyboard.type('246810', { delay: 60 });
  await page.getByRole('searchbox', { name: 'Search products' }).fill('demo');
  await page.keyboard.press('Enter');
  await page.getByText('No product matches "demo".').waitFor(); // a typed word is never offered as a barcode
  assert.equal(await page.getByRole('button', { name: 'Add as new product' }).count(), 0);
  await page.getByRole('heading', { name: 'Current bill' }).click();
  await scan(page, '2000001000991');
  await page.getByRole('button', { name: 'Add as new product' }).click();
  await fillProduct(page, 'Demo screen guard', '199', '3919', '3');
  await page.getByRole('button', { name: 'One more Demo screen guard' }).waitFor();

  await page.getByRole('button', { name: 'Stock', exact: true }).click();
  await page.getByRole('tab', { name: /^Add product/ }).click();
  // A scan into the price box fills the barcode instead and never saves the form.
  const form = page.getByRole('form', { name: 'Add product' });
  await form.getByRole('textbox', { name: 'Product name' }).fill('Demo half-filled');
  await form.getByRole('textbox', { name: 'Selling price before GST ₹' }).focus();
  await scan(page, '2000001000984');
  assert.equal(await form.getByRole('textbox', { name: 'Selling price before GST ₹' }).inputValue(), '');
  assert.equal(await form.getByRole('textbox', { name: 'Box barcode (optional – scan it)' }).inputValue(), '2000001000984');
  await form.getByRole('textbox', { name: 'Box barcode (optional – scan it)' }).fill('');
  await fillProduct(page, 'Demo tempered glass', '149', '7007', '');
  await page.getByText('Product A-000002 added.').waitFor();
  await page.getByRole('tab', { name: /^Receive stock/ }).click();
  await page.getByRole('searchbox', { name: 'Find product to receive' }).fill('tempered');
  await page.keyboard.press('Enter');
  await page.getByRole('textbox', { name: 'Quantity of Demo tempered glass' }).fill('4');
  await page.getByRole('textbox', { name: 'Purchase cost before GST of Demo tempered glass' }).fill('60');
  await page.getByRole('textbox', { name: 'Supplier invoice reference' }).fill('SUP-001');
  await page.getByRole('button', { name: 'Receive stock' }).click();
  await page.getByText('Stock received: 4 × Demo tempered glass.').waitFor();

  // Phones: scan the box, then both IMEIs of a dual-SIM phone; cost before GST.
  await page.getByRole('heading', { name: 'Receive stock' }).click();
  await scan(page, '2000001000014');
  await page.getByRole('textbox', { name: 'Purchase cost before GST of Demo smartphone 128 GB' }).focus();
  await scan(page, '2000001000021'); // a box scanned into the empty cost box: cost stays empty, cable line added
  assert.equal(await page.getByRole('textbox', { name: 'Purchase cost before GST of Demo smartphone 128 GB' }).inputValue(), '');
  await page.getByRole('button', { name: 'Remove' }).last().click();
  await page.getByRole('heading', { name: 'Receive stock' }).click();
  await scan(page, DEV_IMEIS[6]);
  await scan(page, DEV_IMEIS[7]);
  await page.getByLabel('IMEI 2 of phone 1').filter({ hasText: DEV_IMEIS[7] }).waitFor();
  await page.getByRole('textbox', { name: 'Purchase cost before GST of Demo smartphone 128 GB' }).fill('10500');
  await page.getByRole('textbox', { name: 'Supplier invoice reference' }).fill('SUP-002');
  await page.getByRole('button', { name: 'Receive stock' }).click();
  await page.getByText('Stock received: 1 × Demo smartphone 128 GB.').waitFor();
  // Seed ₹51,600 − 2 cables sold (₹240) + screen guard 3 × ₹80 + tempered glass 4 × ₹60 + phone ₹10,500.
  await page.getByRole('tab', { name: /^Stock value/ }).click();
  await page.getByTestId('stock-value-total').filter({ hasText: '₹62,340' }).waitFor();

  // Edit product: change the screen guard's price while a bill containing it is open on Billing.
  await page.getByRole('tab', { name: /^Edit product/ }).click();
  const editPanel = page.getByRole('region', { name: 'Edit product' });
  await editPanel.getByRole('searchbox', { name: 'Find product to edit' }).fill('screen guard');
  await page.keyboard.press('Enter');
  await editPanel.getByRole('textbox', { name: 'Selling price before GST ₹' }).fill('219');
  await editPanel.getByRole('button', { name: 'Save changes' }).click();
  await page.getByText('Demo screen guard saved.', { exact: false }).waitFor();

  // Test scanner: a GS1 2D code is read as the product; a slow scanner ending with Tab gets setup advice.
  await page.getByRole('tab', { name: /^Test scanner/ }).click();
  await scan(page, ']d2010200000100002117271231');
  await page.getByTestId('scan-result').filter({ hasText: 'Product: Demo USB-C cable 1 m' }).waitFor();
  await page.keyboard.type('2000001000038', { delay: 100 });
  await page.keyboard.press('Tab');
  await page.getByText('Set the scanner to send Enter').waitFor();
  await page.getByRole('button', { name: 'Close' }).click();

  await page.getByRole('button', { name: 'Billing', exact: true }).click();
  await page.getByRole('button', { name: 'One more Demo screen guard' }).waitFor(); // bill in progress survived the Stock tab
  await page.getByText('Prices or product details changed. Check the bill before completing.').waitFor();
  await page.getByText('₹219 each + 18% GST').waitFor();
  assert.deepEqual(await page.evaluate(() => window.counter!.completeSale({ checkoutId: 'stale', lines: [{ sku: 'A-000001', quantity: 1, priceVersion: 1 }], payment: { method: 'upi' } })),
    { ok: false, error: 'The price of Demo screen guard has changed; check the bill' });
  await page.getByRole('searchbox', { name: 'Search products' }).fill('tempered');
  // Tiles show the price with GST (₹149 + 18%) and the stock.
  await page.getByRole('button', { name: 'Add Demo tempered glass' }).filter({ hasText: '₹175.82' }).filter({ hasText: '4 in stock' }).waitFor();

  // Sell that exact phone by scanning its second IMEI; the bill prints both IMEIs.
  await page.getByRole('heading', { name: 'Current bill' }).click();
  await scan(page, DEV_IMEIS[7]);
  await page.getByLabel('IMEIs of Demo smartphone 128 GB').filter({ hasText: DEV_IMEIS[7] }).waitFor();
  await scan(page, DEV_IMEIS[6]); // the same phone's other IMEI
  await page.getByText('This phone is already on the bill.').waitFor();
  await page.getByRole('button', { name: 'UPI' }).click();
  await page.getByRole('button', { name: /Complete sale/ }).click();
  await page.getByText(`IMEI NO.: ${DEV_IMEIS[6]} / ${DEV_IMEIS[7]}`).waitFor();
  await page.getByRole('button', { name: 'New bill' }).click();
  await page.getByRole('button', { name: 'Recent bills' }).click();
  await page.getByRole('button', { name: /\/0002 / }).click(); // reprint shows the IMEIs too
  await page.getByText(`IMEI NO.: ${DEV_IMEIS[6]} / ${DEV_IMEIS[7]}`).waitFor();
  await page.getByRole('button', { name: 'Back to billing' }).click();
  await page.getByRole('button', { name: 'Back to products' }).click();
  await page.getByRole('heading', { name: 'Current bill' }).click();
  await scan(page, DEV_IMEIS[6]);
  await page.getByText(`IMEI ${DEV_IMEIS[6]} is already sold.`).waitFor();

  // Owner: full override can correct stock and view cost valuation.
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.getByRole('button', { name: 'Demo Owner' }).click();
  await page.keyboard.type('246810', { delay: 60 });
  await page.getByRole('button', { name: 'Stock', exact: true }).click();
  await page.getByRole('tab', { name: /^Stock value/ }).click();
  await page.getByRole('heading', { name: /Stock value/ }).waitFor();
  await page.getByRole('tab', { name: /^Correct stock/ }).click();
  await page.getByRole('heading', { name: 'Correct stock' }).waitFor();
  const stockValueResult = await page.evaluate(() => window.counter!.stockValue()) as { ok: boolean };
  assert.equal(stockValueResult.ok, true);
  assert.deepEqual(await page.evaluate(() => window.counter!.syncNow()), { ok: true, value: undefined }); // any signed-in role may retry sync
  await page.getByRole('searchbox', { name: 'Find product to correct' }).fill('cable');
  await page.keyboard.press('Enter');
  await page.getByRole('combobox', { name: 'Reason' }).selectOption('damaged');
  await page.getByRole('button', { name: 'Save correction' }).click();
  await page.getByText('Corrected Demo USB-C cable 1 m: -1.').waitFor();
  assert.deepEqual(errors, []);
  await application.close();
  const backup = join(profile, 'backup-counter.db');
  copyFileSync(join(profile, 'counter.db'), backup); // the app has closed, so the one file holds everything

  // Restart: the sale and stock survive, and a new sign-in is required.
  application = await launch();
  const again = await application.firstWindow();
  await again.getByRole('button', { name: 'Demo Cashier' }).click();
  await again.keyboard.type('135790', { delay: 60 });
  await again.getByRole('searchbox', { name: 'Search products' }).fill('cable');
  await again.getByText('22 in stock').waitFor();
  // After a restart the saved bill can be found and reopened, so a missed confirmation never leads to billing twice.
  await again.getByRole('button', { name: 'Recent bills' }).click();
  await again.getByRole('button', { name: new RegExp(expectedInvoice) }).click();
  await again.getByTestId('invoice-net').filter({ hasText: '₹684.40' }).waitFor();
  await again.getByRole('button', { name: 'Back to billing' }).click();
  // One more bill after the backup was taken.
  assert.deepEqual(await again.evaluate(() => window.counter!.completeSale({ checkoutId: 'after-backup', lines: [{ sku: 'DEMO-CASE-01', quantity: 1, priceVersion: 1 }], payment: { method: 'upi' } })).then(result => (result as { ok: boolean }).ok), true);
  const key = await readDatabaseKey(application, profile);
  await application.close();

  // At rest the database is encrypted: the seed wrote it unencrypted, and the first start encrypted it in place.
  assert.equal(isPlaintextDatabase(join(profile, 'counter.db')), false, 'counter.db is encrypted at rest');
  assert.throws(() => new CounterDatabase(join(profile, 'counter.db'), { readOnly: true }).prepare('SELECT 1 FROM users').get(), /not a database|file is not a database/i);
  assert.throws(() => new CounterDatabase(join(profile, 'counter.db'), { readOnly: true, key: Buffer.alloc(32, 7) }), /cannot be unlocked/);
  const database = new CounterDatabase(join(profile, 'counter.db'), { readOnly: true, key });
  const failed = database.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action = 'signin.failed'").get()!.n;
  const sequences = database.prepare('SELECT sequence FROM outbox ORDER BY sequence').all().map(row => Number(row.sequence));
  const phoneValue = database.prepare("SELECT (SELECT stock_value_paise FROM inventory WHERE sku = 'DEMO-PHONE-01') AS value, (SELECT sum(cost_paise) FROM serial_units WHERE sku = 'DEMO-PHONE-01' AND status = 'in_stock') AS own").get()!;
  const phones = database.prepare("SELECT (SELECT quantity FROM inventory WHERE sku = 'DEMO-PHONE-01') AS stock, (SELECT COUNT(*) FROM serial_units WHERE sku = 'DEMO-PHONE-01' AND status = 'in_stock') AS units").get()!;
  database.close();
  assert.equal(failed, 1, 'only the deliberate wrong PIN counts; the stray scan does not');
  assert.deepEqual(sequences, sequences.map((_, index) => index + 1), 'sync sequence has no gaps');
  assert.deepEqual({ ...phones }, { stock: 3, units: 3 }, 'phone stock equals phones in stock');
  assert.deepEqual({ ...phoneValue }, { value: 3 * 1050000, own: 3 * 1050000 }, 'phone stock value equals the phones\' own costs');

  // Restoring the older backup of counter.db: the counter refuses to bill at once, with no server to ask (D3).
  copyFileSync(backup, join(profile, 'counter.db'));
  application = await launch();
  const restored = await application.firstWindow();
  await restored.getByRole('button', { name: 'Demo Owner' }).click();
  await restored.keyboard.type('246810', { delay: 60 });
  await restored.getByRole('searchbox', { name: 'Search products' }).waitFor();
  assert.deepEqual(await restored.evaluate(() => window.counter!.completeSale({ checkoutId: 'on-restored', lines: [{ sku: 'DEMO-CASE-01', quantity: 1, priceVersion: 1 }], payment: { method: 'upi' } })),
    { ok: false, error: RESTORE_BLOCK_MESSAGE });
  await application.close();

  // First run on a fresh laptop: an empty profile asks to connect first (the full connect flow is in npm run rehearse:sync).
  const freshProfile = mkdtempSync(join(tmpdir(), 'stockroom-setup-'));
  try {
    application = await electron.launch({ args: ['.', '--counter'], env: { ...process.env, STOCKROOM_PROFILE_DIR: freshProfile, STOCKROOM_SHOP_PROFILE: shopFile } });
    const first = await application.firstWindow();
    const connect = first.getByRole('form', { name: 'Connect this counter' });
    await connect.getByLabel('Server address').fill('http://example.com');
    await connect.getByLabel('Connection code').fill('ABCD-2345');
    await connect.getByRole('button', { name: 'Connect' }).click();
    await connect.getByRole('alert').filter({ hasText: 'only to this computer or the shop network' }).waitFor();
    await connect.getByLabel('Server address').fill('http://127.0.0.1:9');
    await connect.getByRole('button', { name: 'Connect' }).click();
    await connect.getByRole('alert').filter({ hasText: 'Could not reach the server' }).waitFor();
    assert.equal(await first.getByRole('heading', { name: 'Who is billing?' }).count(), 0);
    const freshKey = await readDatabaseKey(application, freshProfile);
    await application.close();
    assert.equal(isPlaintextDatabase(join(freshProfile, 'counter.db')), false, 'a new counter database is encrypted from the start');
    const fresh = new CounterDatabase(join(freshProfile, 'counter.db'), { readOnly: true, key: freshKey });
    const devices = fresh.prepare('SELECT COUNT(*) AS n FROM devices').get()!.n;
    const pending = fresh.prepare("SELECT value FROM sync_state WHERE key = 'pending_device_id'").get();
    fresh.close();
    assert.equal(devices, 0, 'not registered until the server accepts the code');
    assert.match(String(pending?.value), /^[0-9a-f-]{36}$/, 'keeps its own device ID for a retried connect');
  } finally {
    rmSync(freshProfile, { recursive: true, force: true });
  }
  console.log(`Counter smoke test passed (${expectedInvoice})`);
} finally {
  await application.close().catch(() => undefined);
  rmSync(profile, { recursive: true, force: true });
}
