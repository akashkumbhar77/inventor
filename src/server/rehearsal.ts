// Local end-to-end rehearsal (fictional data only), from a brand-new counter. In a real browser the owner sets up
// sign-in, adds staff with their PINs and makes a connection code; the real Electron counter connects first, downloads
// its staff, and they sign in with those PINs. The owner adds products, receives a phone, corrects stock, edits a price
// and sells; sync survives downtime, a crash, an app restart and a lost acknowledgement; a bad operation pauses the
// counter and the owner resolves it in the owner app; the owner deactivates the cashier, who is signed out at the next
// sync. Ends with the counter's stock equal to the server's.
// Each run uses a throwaway schema with every migration, dropped afterwards (kept on failure for diagnosis).
// Usage: DATABASE_URL=postgresql://localhost:5432/stockroom_dev npm run rehearse:sync
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { copyFileSync, createWriteStream, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CounterDatabase, isPlaintextDatabase } from '../counter/sqlite.js';
import { readDatabaseKey } from '../desktop/test-database-key.js';
import pg from 'pg';
import { chromium, _electron as electron, type Browser, type ElectronApplication, type Page } from 'playwright';
import { DEV_IMEIS } from '../counter/dev-seed.js';
import { TEST_SHOP } from '../counter/test-fixtures.js';
import { allMigrationsSql } from './migrations.js';
import { base32Decode, codeForStep, stepAt } from './totp.js';

const baseUrl = process.env.DATABASE_URL;
if (!baseUrl || !/stockroom_dev|stockroom_test/.test(baseUrl)) throw new Error('Set DATABASE_URL to the local stockroom_dev (or stockroom_test) database');

const run = randomUUID().slice(0, 8);
const schema = `rehearsal_${run}`;
const databaseUrl = `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}options=${encodeURIComponent(`-c search_path=${schema}`)}`;
let deviceId = ''; // chosen by the counter itself when it connects
const branchId = 'branch-a';
const ownerEmail = `rehearsal-${run}@example.com`;
const ownerPassword = randomBytes(12).toString('base64url');
const ownerKey = randomBytes(32).toString('base64');
const pin = () => String(100_000 + Math.floor(Math.random() * 900_000));
const STAFF = { owner: { name: 'Rehearsal Counter Owner', pin: pin() }, cashier: { name: 'Rehearsal Cashier', pin: pin() } };
const port = 3100 + Math.floor(Math.random() * 800);
const profile = mkdtempSync(join(tmpdir(), `stockroom-rehearsal-${run}-`));
const serverLog = join(profile, 'sync-server.log');
const counterLog = join(profile, 'logs', 'counter.log');
const shopFile = join(profile, 'shop.json');
const admin = new pg.Client({ connectionString: baseUrl });
await admin.connect();
await admin.query(`CREATE SCHEMA ${schema}`);
const central = new pg.Pool({ connectionString: databaseUrl });
await central.query(allMigrationsSql());
const steps: string[] = [];
const step = (text: string) => {
  steps.push(text);
  console.log(`✓ ${text}`);
};

// --- Counter: fictional dev profile, renamed (before any sale) to a device ID unique to this run.
writeFileSync(shopFile, JSON.stringify(TEST_SHOP));
const counterPath = join(profile, 'counter.db');
/** The counter's database key, read from the app once it has encrypted the seeded database on first start. */
let counterKey: Buffer | undefined;
const onCounterDb = <T>(work: (counter: CounterDatabase) => T): T => {
  const counter = new CounterDatabase(counterPath, { key: isPlaintextDatabase(counterPath) ? undefined : counterKey });
  try {
    return work(counter);
  } finally {
    counter.close();
  }
};
const runCommand = (args: string[]) => new Promise<string>((resolve, reject) => {
  const child = spawn(process.execPath, ['--import', 'tsx', ...args], { env: { ...process.env, DATABASE_URL: databaseUrl } });
  let output = '';
  child.stdout.on('data', chunk => { output += String(chunk); });
  child.stderr.on('data', chunk => { output += String(chunk); });
  child.once('exit', code => (code === 0 ? resolve(output) : reject(new Error(`${args.join(' ')} exited ${code}: ${output}`))));
});

// --- Sync server as a real child process, logging to a file.
let server: ChildProcess | undefined;
async function startServer(): Promise<void> {
  const offset = existsSync(serverLog) ? readFileSync(serverLog).length : 0; // the log keeps earlier starts
  const log = createWriteStream(serverLog, { flags: 'a' });
  server = spawn(process.execPath, ['--import', 'tsx', 'src/server/start.ts'], { env: { ...process.env, DATABASE_URL: databaseUrl, SYNC_PORT: String(port), OWNER_TOTP_KEY: ownerKey }, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout!.pipe(log);
  server.stderr!.pipe(log);
  for (let attempt = 0; attempt < 60; attempt++) {
    if (existsSync(serverLog) && readFileSync(serverLog).subarray(offset).toString().includes('"startup.listening"')) return;
    if (server.exitCode !== null) throw new Error(`Sync server exited (${server.exitCode}); see ${serverLog}`);
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error(`Sync server did not start; see ${serverLog}`);
}
async function stopServer(signal: 'SIGINT' | 'SIGKILL'): Promise<void> {
  const child = server;
  if (!child || child.exitCode !== null) return;
  await new Promise(resolve => {
    child.once('exit', resolve);
    child.kill(signal);
  });
}

// --- The real counter UI, driven like the staff would.
let application: ElectronApplication | undefined;
let currentPage: Page | undefined;
let browser: Browser | undefined;
/** The counter's device secret, read back through the app's own safeStorage (it is never on disk in plain text). */
const counterSecret = () => application!.evaluate(({ safeStorage }, file) => {
  const fs = process.getBuiltinModule('node:fs');
  return safeStorage.decryptString(Buffer.from((JSON.parse(fs.readFileSync(file, 'utf8')) as { secret: string }).secret, 'base64'));
}, join(profile, 'sync.json'));
async function launchCounter(): Promise<Page> {
  application = await electron.launch({ args: ['.', '--counter'], env: { ...process.env, STOCKROOM_PROFILE_DIR: profile, STOCKROOM_SHOP_PROFILE: shopFile } });
  const page = await application.firstWindow();
  counterKey ??= await readDatabaseKey(application, profile);
  currentPage = page;
  return page;
}
async function signInAs(page: Page, staff: { name: string; pin: string }): Promise<Page> {
  await page.getByRole('heading', { name: 'Who is billing?' }).waitFor();
  await page.getByRole('button', { name: staff.name }).click({ timeout: 20_000 });
  await page.keyboard.type(staff.pin, { delay: 40 });
  await page.getByRole('searchbox', { name: 'Search products' }).waitFor();
  return page;
}
const openCounter = async (staff: { name: string; pin: string }) => signInAs(await launchCounter(), staff);
async function closeCounter(): Promise<void> {
  await application?.close();
  application = undefined;
}
async function scan(page: Page, code: string): Promise<void> {
  await page.keyboard.type(code);
  await page.keyboard.press('Enter');
}
async function completeSale(page: Page, method: 'UPI' | 'Cash', cash?: string): Promise<string> {
  await page.getByRole('button', { name: method }).click();
  if (cash) await page.getByRole('textbox', { name: 'Cash received ₹' }).fill(cash);
  await page.getByRole('button', { name: /Complete sale/ }).click();
  const invoice = /[A-Z]\/\d{4}-\d{2}\/\d{4}/.exec(await page.getByTestId('invoice-number').innerText())?.[0];
  assert.ok(invoice, 'bill shows an invoice number');
  await page.getByRole('button', { name: 'New bill' }).click();
  return invoice;
}
async function sellCable(page: Page): Promise<string> {
  // Only staff with a Stock screen have tabs; a cashier is always on Billing.
  const billingTab = page.getByRole('button', { name: 'Billing', exact: true });
  if (await billingTab.count() > 0) await billingTab.click();
  await page.getByRole('searchbox', { name: 'Search products' }).fill('Rehearsal cable');
  await page.getByRole('button', { name: 'Add Rehearsal cable' }).click();
  return completeSale(page, 'UPI');
}
async function addProduct(page: Page, fields: { name: string; price: string; hsn: string; barcode?: string; opening?: string; imeis?: boolean }): Promise<void> {
  await page.getByRole('button', { name: 'Stock', exact: true }).click();
  const form = page.getByRole('form', { name: 'Add product' });
  await form.getByRole('textbox', { name: 'Product name' }).fill(fields.name);
  await form.getByRole('textbox', { name: 'Selling price before GST ₹' }).fill(fields.price);
  await form.getByRole('textbox', { name: 'GST %' }).fill('18');
  await form.getByRole('textbox', { name: 'HSN code' }).fill(fields.hsn);
  if (fields.barcode) await form.getByRole('textbox', { name: 'Box barcode (optional – scan it)' }).fill(fields.barcode);
  if (fields.imeis) {
    await form.getByRole('checkbox', { name: /Track each unit by IMEI/ }).check();
    await form.getByRole('button', { name: '2 IMEIs per phone (dual SIM)' }).click();
  } else {
    await form.getByRole('textbox', { name: 'Opening stock' }).fill(fields.opening ?? '0');
    await form.getByRole('textbox', { name: 'Purchase cost before GST ₹' }).fill('80');
  }
  await form.getByRole('button', { name: 'Save product' }).click();
  await page.getByText(/Product A-\d{6} added\./).last().waitFor();
}
/** Waits until the status strip shows the given text (it refreshes every 3 seconds). */
const strip = (page: Page, text: RegExp) => page.getByTestId('sync-status').filter({ hasText: text }).waitFor({ timeout: 20_000 });

/** UI-created products only (SKUs A-…); the seeded demo products were never announced to the server. */
const counterStock = () => onCounterDb(counter => Object.fromEntries(counter.prepare("SELECT sku, quantity FROM inventory WHERE sku GLOB 'A-[0-9]*' ORDER BY sku").all().map(row => [String(row.sku), Number(row.quantity)])));
/** Branch stock on the server across every identity this counter has had. */
const centralStockAll = async () => Object.fromEntries((await central.query<{ sku: string; quantity: number }>('SELECT sku, quantity FROM inventory_balance WHERE branch_id = $1 ORDER BY sku', [branchId])).rows.map(row => [row.sku, row.quantity]));
const centralStock = async () => Object.fromEntries((await central.query<{ sku: string; quantity: number }>('SELECT sku, quantity FROM inventory_balance WHERE branch_id = $1 ORDER BY sku', [branchId])).rows.map(row => [row.sku, row.quantity]));
const centralSaleCount = async () => Number((await central.query('SELECT COUNT(*)::int AS n FROM sale WHERE device_id = $1', [deviceId])).rows[0].n);
async function waitForCentralSales(count: number): Promise<void> {
  for (let attempt = 0; attempt < 40; attempt++) {
    if (await centralSaleCount() === count) return;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  assert.equal(await centralSaleCount(), count);
}

try {
  // A. The owner sets up sign-in, adds the counter's staff with their PINs, and makes a connection code, in a real browser.
  await startServer();
  const linkOutput = await runCommand(['src/server/admin.ts', 'owner-link', '--email', ownerEmail, '--name', 'Rehearsal Owner', '--url', `http://127.0.0.1:${port}`]);
  const setupLink = /http:\/\/\S+#setup=[\w-]+/.exec(linkOutput)?.[0];
  assert.ok(setupLink, 'owner-link printed a setup link');
  browser = await chromium.launch();
  const owner = await browser.newPage();
  await owner.goto(setupLink);
  const totpKey = (await owner.getByTestId('totp-secret').innerText()).replace(/\s/g, '');
  const totp = (offset = 0) => codeForStep(base32Decode(totpKey), stepAt(Date.now()) + offset);
  await owner.getByLabel('New password (at least 12 characters)').fill(ownerPassword);
  await owner.getByLabel('Password again').fill(ownerPassword);
  await owner.getByLabel('Code from the authenticator app').fill(totp());
  await owner.getByRole('button', { name: 'Finish setup' }).click();
  await owner.getByRole('heading', { name: 'All set' }).waitFor();
  await owner.getByRole('button', { name: 'Go to sign-in' }).click();
  await owner.getByLabel('Email').fill(ownerEmail);
  await owner.getByLabel('Password').fill(ownerPassword);
  await owner.getByLabel('Code from the authenticator app').fill(totp(1)); // the setup code's step is spent; the next step is accepted
  await owner.getByRole('button', { name: 'Sign in' }).click();
  await owner.getByRole('heading', { name: 'Sales overview' }).waitFor(); // the owner app opens on Insights
  await owner.getByRole('button', { name: 'Staff', exact: true }).click();
  for (const [member, role] of [[STAFF.owner, 'owner'], [STAFF.cashier, 'cashier']] as const) {
    const add = owner.getByRole('form', { name: 'Add staff' });
    await add.getByLabel('Name').fill(member.name);
    await add.getByLabel('Role').selectOption(role);
    await add.getByLabel('6-digit counter PIN').fill(member.pin);
    await add.getByLabel('PIN again').fill(member.pin);
    await add.getByRole('button', { name: 'Add staff' }).click();
    await owner.getByText(`${member.name} added.`).waitFor();
  }
  await owner.getByRole('button', { name: 'Counters', exact: true }).click();
  await owner.getByRole('button', { name: 'Make a connection code' }).click();
  const enrolmentCode = await owner.getByTestId('enrolment-code').innerText();
  assert.match(enrolmentCode, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  step(`Owner set up password + authenticator and signed in, in a real browser; added a counter owner and a cashier with PINs on the Staff page; made connection code ${enrolmentCode} for Branch A`);

  // B. A brand-new counter connects first, then downloads its staff, who sign in with the owner's PINs.
  let page = await launchCounter();
  const connect = page.getByRole('form', { name: 'Connect this counter' });
  await connect.getByLabel('Server address').fill(`http://127.0.0.1:${port}`);
  await connect.getByLabel('Connection code').fill('ZZZZ-ZZZZ');
  await connect.getByRole('button', { name: 'Connect' }).click();
  await connect.getByRole('alert').filter({ hasText: 'wrong, expired or already used' }).waitFor();
  await stopServer('SIGINT');
  await connect.getByLabel('Connection code').fill(enrolmentCode);
  await connect.getByRole('button', { name: 'Connect' }).click();
  await connect.getByRole('alert').filter({ hasText: 'Could not reach the server' }).waitFor();
  await startServer();
  await connect.getByRole('button', { name: 'Connect' }).click();
  await signInAs(page, STAFF.owner);
  deviceId = onCounterDb(counter => String(counter.prepare('SELECT id FROM devices').get()!.id));
  assert.equal(onCounterDb(counter => String(counter.prepare('SELECT branch_code FROM devices').get()!.branch_code)), 'A');
  await strip(page, /^Synced at [^·]+$/);
  const secret = await counterSecret();
  assert.ok(!readFileSync(join(profile, 'sync.json'), 'utf8').includes(secret), 'device secret is stored encrypted');
  await owner.reload();
  await owner.getByRole('button', { name: 'Counters', exact: true }).click();
  await owner.getByRole('cell', { name: deviceId }).waitFor();
  assert.equal(await owner.getByRole('row', { name: new RegExp(deviceId) }).getByText('Syncing').count(), 1);
  step(`New counter connected first with the code (a wrong code and a down server were refused), took Branch A from the server, downloaded both staff, and the counter owner signed in with the PIN set in the owner app; owner app lists ${deviceId} as syncing`);

  // C. Online: the counter owner sets up products, receives a phone and bills; everything reaches the server by itself.
  await addProduct(page, { name: 'Rehearsal cable', price: '199', hsn: '8544', barcode: '2000001000991', opening: '10' });
  await addProduct(page, { name: 'Rehearsal phone', price: '12999', hsn: '8517', imeis: true });
  await page.getByRole('searchbox', { name: 'Find product to receive' }).fill('Rehearsal phone');
  await page.getByText(/A-\d{6} · 0 in stock · IMEI tracked/).click();
  await page.getByRole('heading', { name: 'Receive stock' }).click();
  await scan(page, DEV_IMEIS[6]);
  await scan(page, DEV_IMEIS[7]);
  await page.getByLabel('IMEI 2 of phone 1').filter({ hasText: DEV_IMEIS[7] }).waitFor();
  await page.getByRole('textbox', { name: 'Purchase cost before GST of Rehearsal phone' }).fill('10500');
  await page.getByRole('button', { name: 'Receive stock' }).click();
  await page.getByText('Stock received: 1 × Rehearsal phone.').waitFor();
  await page.getByRole('button', { name: 'Billing', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Search products' }).fill('Rehearsal cable');
  await page.getByRole('button', { name: 'Add Rehearsal cable' }).click();
  await page.getByRole('textbox', { name: 'Name' }).fill('Rehearsal Customer');
  await page.getByRole('textbox', { name: 'Mobile (WhatsApp)' }).fill('9876543210');
  await page.getByRole('checkbox', { name: /Customer agreed/ }).check();
  const invoices = [await completeSale(page, 'UPI')];
  await page.getByRole('heading', { name: 'Current bill' }).click();
  await scan(page, DEV_IMEIS[7]);
  await page.getByLabel('IMEIs of Rehearsal phone').filter({ hasText: DEV_IMEIS[7] }).waitFor();
  invoices.push(await completeSale(page, 'UPI'));
  await waitForCentralSales(2);
  await strip(page, /^Synced at [^·]+$/);
  step(`Counter owner added a cable (barcode, opening stock) and an IMEI phone, received the phone, and billed ${invoices.join(', ')} (customer with WhatsApp consent, the phone); all synced by themselves`);

  // C. Stock correction, price edit and a cash sale at the new price, each syncing straight away.
  await page.getByRole('button', { name: 'Stock', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Find product to correct' }).fill('Rehearsal cable');
  await page.keyboard.press('Enter');
  await page.getByRole('combobox', { name: 'Reason' }).selectOption('damaged');
  await page.getByRole('button', { name: 'Save correction' }).click();
  await page.getByText('Corrected Rehearsal cable: -1.').waitFor();
  const editPanel = page.getByRole('region', { name: 'Edit product' });
  await editPanel.getByRole('searchbox', { name: 'Find product to edit' }).fill('Rehearsal cable');
  await page.keyboard.press('Enter');
  await editPanel.getByRole('textbox', { name: 'Selling price before GST ₹' }).fill('219');
  await editPanel.getByRole('button', { name: 'Save changes' }).click();
  await page.getByText('Rehearsal cable saved.', { exact: false }).waitFor();
  await page.getByRole('button', { name: 'Billing', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Search products' }).fill('Rehearsal cable');
  await page.getByRole('button', { name: 'Add Rehearsal cable' }).click();
  invoices.push(await completeSale(page, 'Cash', '300'));
  await waitForCentralSales(3);
  await strip(page, /^Synced at [^·]+$/);
  const prices = (await central.query<{ price_version: number; price: number }>("SELECT price_version, price_paise::int AS price FROM product WHERE branch_id = $1 AND name = 'Rehearsal cable'", [branchId])).rows;
  assert.deepEqual(prices, [{ price_version: 2, price: 21900 }]);
  step(`Stock correction, price edit (₹199 → ₹219, price version 2) and cash sale ${invoices[2]} at the new price all reached the server by themselves`);

  // D. Server crash, offline billing, app restart with the queue, recovery.
  await stopServer('SIGKILL');
  invoices.push(await sellCable(page));
  await strip(page, /^Offline · 1 waiting/);
  await closeCounter();
  page = await openCounter(STAFF.cashier);
  await strip(page, /^Offline · 1 waiting/);
  await startServer();
  await page.getByRole('button', { name: 'Sync now' }).click();
  await strip(page, /^Synced at [^·]+$/);
  await waitForCentralSales(4);
  step(`Server killed; ${invoices[3]} billed offline ("Offline · 1 waiting"), survived an app restart with the connection kept, and synced once the server returned`);

  // E. Lost acknowledgement: the counter resends everything it has.
  await closeCounter();
  onCounterDb(counter => counter.exec('UPDATE outbox SET acknowledged_at = NULL'));
  page = await openCounter(STAFF.cashier);
  await page.getByRole('button', { name: 'Sync now' }).click();
  await strip(page, /^Synced at [^·]+$/);
  assert.equal(await centralSaleCount(), 4);
  const operations = (await central.query<{ type: string; status: string }>('SELECT type, status FROM sync_operation WHERE device_id = $1 ORDER BY sequence', [deviceId])).rows;
  assert.deepEqual(operations.map(operation => operation.type), ['product.created', 'product.created', 'stock.received', 'sale.completed', 'sale.completed', 'stock.adjusted', 'product.updated', 'sale.completed', 'sale.completed']);
  assert.ok(operations.every(operation => operation.status === 'applied'), 'every operation applied, none flagged');
  assert.deepEqual(await centralStock(), counterStock());
  assert.match(await runCommand(['src/server/admin.ts', 'check-balances']), /All balances match the ledger/);
  step(`Lost acknowledgement: all 9 changes resent, none duplicated; all 9 applied with no flags; the server's stock equals the counter's (${JSON.stringify(counterStock())}) and check-balances agrees`);

  // E2. D9: the owner changes a price in the owner app while the cashier has that item in an open bill.
  await owner.getByRole('button', { name: 'Products', exact: true }).click();
  await owner.getByRole('row', { name: /Rehearsal cable/ }).getByRole('button', { name: 'Change…' }).click();
  const change = owner.getByRole('form', { name: 'Change Rehearsal cable' });
  await change.getByLabel('Price before GST ₹').fill('249');
  await change.getByRole('button', { name: 'Send to counter' }).click();
  await owner.getByText('Change to Rehearsal cable sent.', { exact: false }).waitFor();
  await owner.getByRole('row', { name: /Rehearsal cable/ }).getByText('Waiting for the counter').waitFor();
  await page.getByRole('searchbox', { name: 'Search products' }).fill('Rehearsal cable');
  await page.getByRole('button', { name: 'Add Rehearsal cable' }).click(); // still at ₹219 on screen
  await page.getByRole('button', { name: 'Sync now' }).click();
  await strip(page, /^Synced at [^·]+$/);
  await page.getByRole('button', { name: 'UPI' }).click();
  await page.getByRole('button', { name: /Complete sale/ }).click();
  await page.getByRole('alert').filter({ hasText: 'The bill now shows the new price' }).waitFor();
  await page.getByRole('button', { name: /Complete sale/ }).click();
  const repriced = /[A-Z]\/\d{4}-\d{2}\/\d{4}/.exec(await page.getByTestId('invoice-number').innerText())?.[0];
  assert.ok(repriced, 'bill completed after the price change');
  invoices.push(repriced);
  await page.getByRole('button', { name: 'New bill' }).click();
  await waitForCentralSales(5);
  const soldAt = (await central.query<{ price: number }>("SELECT l.unit_price_paise::int AS price FROM sale s JOIN sale_line l ON l.sale_id = s.id WHERE s.invoice_number = $1 AND s.device_id = $2", [repriced, deviceId])).rows;
  assert.deepEqual(soldAt, [{ price: 24900 }]);
  await owner.reload();
  await owner.getByRole('button', { name: 'Products', exact: true }).click();
  await owner.getByRole('row', { name: /Rehearsal cable/ }).getByText('Applied on the counter').waitFor();
  await owner.getByRole('row', { name: /Rehearsal cable/ }).getByText('₹249.00').waitFor();
  assert.deepEqual(await centralStock(), counterStock());
  step(`Owner changed the cable to ₹249 in the owner app while the cashier had it in an open bill; after Sync now the sale was refused once, then ${repriced} completed at ₹249; the owner app shows the change applied and stock still matches`);

  // E2b. Step 5b: the owner's Insights page shows the synced sales, how current they are, and the busy hours.
  await owner.getByRole('button', { name: 'Insights', exact: true }).click();
  const todayPaise = Number((await central.query("SELECT coalesce(SUM(total_paise), 0)::bigint AS n FROM sale WHERE created_at >= date_trunc('day', now())")).rows[0].n);
  const todayBills = Number((await central.query("SELECT COUNT(*)::int AS n FROM sale WHERE created_at >= date_trunc('day', now())")).rows[0].n);
  await owner.getByTestId('sales-total').filter({ hasText: `₹${(todayPaise / 100).toLocaleString('en-IN', { maximumFractionDigits: 0 })}` }).waitFor();
  assert.equal(await owner.getByTestId('sales-bills').innerText(), String(todayBills));
  const freshness = owner.getByRole('note', { name: 'How current these figures are' }).first();
  await freshness.getByText(/Branch A.*synced/).waitFor();
  await freshness.getByText('Includes test bills (testing)').waitFor();
  await owner.getByText('Busiest time:').waitFor();
  step(`Owner Insights shows today's ${todayBills} synced bills totalling ₹${(todayPaise / 100).toLocaleString('en-IN')}, says Branch A just synced and that test bills are included, and draws the busy-hours heatmap`);

  // E3. D7: the same boxed cable exists at Branch B (inserted on the server here, standing in for Branch B's counter).
  await central.query(`INSERT INTO product (branch_id, sku, name, price_paise, gst_rate_bp, hsn_code, price_version, serial_tracked, created_at, updated_at)
    VALUES ('branch-b', 'B-000001', 'Type-C cable (Branch B)', 20900, 1800, '8544', 1, false, now(), now())`);
  await central.query("INSERT INTO product_barcode (branch_id, code, sku, linked_at) VALUES ('branch-b', '2000001000991', 'B-000001', now())");
  const feedBefore = Number((await central.query("SELECT COUNT(*)::int AS n FROM downlink_change WHERE branch_id = 'branch-a'")).rows[0].n);
  await owner.reload();
  await owner.getByRole('button', { name: 'Products', exact: true }).click();
  const suggestion = owner.getByRole('region', { name: 'Same product at both branches?' });
  await suggestion.getByText('Type-C cable (Branch B)').waitFor();
  await suggestion.getByRole('button', { name: 'Same product – link them' }).click();
  await owner.getByText('are now linked as the same product', { exact: false }).waitFor();
  await owner.getByRole('row', { name: /Rehearsal cable/ }).getByText('Linked with B-000001 at Branch B').waitFor();
  assert.equal(await owner.getByRole('region', { name: 'Same product at both branches?' }).count(), 0);
  const groups = (await central.query<{ group_id: string | null }>("SELECT group_id FROM product WHERE (branch_id = 'branch-a' AND name = 'Rehearsal cable') OR sku = 'B-000001'")).rows;
  assert.ok(groups.length === 2 && groups[0]!.group_id && groups[0]!.group_id === groups[1]!.group_id, 'both products share one group');
  assert.equal(Number((await central.query("SELECT COUNT(*)::int AS n FROM downlink_change WHERE branch_id = 'branch-a'")).rows[0].n), feedBefore, 'nothing sent to counters');
  step('The owner app suggested merging the Branch A cable with the Branch B product sharing its box barcode; the owner linked them in the browser, the products show each other, and nothing was sent to the counters');

  // F. A bad operation pauses this counter; the owner sees it and resolves it in the owner app.
  const badRequest = randomUUID();
  const bad = await fetch(`http://127.0.0.1:${port}/sync/v1/operations`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-device-id': deviceId, authorization: `Bearer ${await counterSecret()}`, 'x-request-id': badRequest },
    body: JSON.stringify({ operations: [{ operationId: randomUUID(), type: 'sale.completed', schemaVersion: 1, deviceId, branchId, sequence: 99 }] }),
  });
  assert.equal(((await bad.json()) as { paused: boolean }).paused, true);
  invoices.push(await sellCable(page));
  await strip(page, /^Sync paused · 1 waiting – contact the owner \(ref [0-9a-f]{8}\)$/);
  await owner.reload();
  await owner.getByRole('button', { name: 'Counters', exact: true }).click();
  await owner.getByRole('row', { name: new RegExp(deviceId) }).getByText('Paused').waitFor();
  await owner.getByRole('button', { name: 'Sync issues', exact: true }).click();
  await owner.getByText('1 counter is paused.').waitFor();
  await owner.getByRole('button', { name: 'Resolve…' }).click();
  await owner.getByLabel('What was wrong, and what did you do?').fill('Forged gap operation sent by the rehearsal');
  await owner.getByRole('button', { name: 'Resolve and resume counter' }).click();
  await owner.getByText(`Resolved. ${deviceId} will send its held changes`).waitFor();
  await owner.getByText('No open issues.').waitFor();
  await page.getByRole('button', { name: 'Sync now' }).click();
  await strip(page, /^Synced at [^·]+$/);
  await waitForCentralSales(6);
  assert.deepEqual(await centralStock(), counterStock());
  const resolved = (await central.query<{ resolved_by: string; resolved_by_owner_id: string | null }>('SELECT resolved_by, resolved_by_owner_id FROM sync_issue WHERE device_id = $1', [deviceId])).rows;
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0]!.resolved_by, 'Rehearsal Owner');
  assert.ok(resolved[0]!.resolved_by_owner_id);
  step(`Gap operation paused the counter ("Sync paused – contact the owner"); the owner app showed it Paused, the owner resolved it on Sync issues (recorded as Rehearsal Owner), and ${invoices[5]} synced on Sync now; stock still matches`);

  // G2. D3: the laptop is restored from a backup taken before its last sale.
  await closeCounter();
  const snapshot = join(profile, 'backup.db');
  onCounterDb(counter => counter.exec(`VACUUM INTO '${snapshot}'`));
  page = await openCounter(STAFF.cashier);
  const lostInvoice = await sellCable(page);
  await waitForCentralSales(7);
  await strip(page, /^Synced at [^·]+$/);
  await closeCounter();
  copyFileSync(snapshot, counterPath);
  for (const suffix of ['-wal', '-shm']) rmSync(`${counterPath}${suffix}`, { force: true });
  page = await openCounter(STAFF.owner);
  await page.getByRole('button', { name: 'Sync now' }).click();
  await strip(page, /^Restored from a backup/);
  await page.getByRole('button', { name: 'Billing', exact: true }).click();
  await page.getByRole('searchbox', { name: 'Search products' }).fill('Rehearsal cable');
  await page.getByRole('button', { name: 'Add Rehearsal cable' }).click();
  await page.getByRole('button', { name: 'UPI' }).click();
  await page.getByRole('button', { name: /Complete sale/ }).click();
  await page.getByRole('alert').filter({ hasText: 'restored from a backup' }).first().waitFor();
  await owner.reload();
  await owner.getByRole('button', { name: 'Counters', exact: true }).click();
  await owner.getByRole('button', { name: 'Make a connection code' }).click();
  const restoreCode = await owner.getByTestId('enrolment-code').innerText();
  await page.getByRole('button', { name: 'Connect to server' }).click();
  const reconnect = page.getByRole('form', { name: 'Connect to server' });
  await reconnect.getByLabel('Server address').fill(`http://127.0.0.1:${port}`);
  await reconnect.getByLabel('Connection code').fill(restoreCode);
  await reconnect.getByRole('button', { name: 'Connect', exact: true }).click();
  await page.getByText('Registered again as a replacement after a restore', { exact: false }).waitFor();
  await strip(page, /^Synced at [^·]+$/);
  const oldDeviceId = deviceId;
  deviceId = onCounterDb(counter => String(counter.prepare("SELECT value FROM sync_state WHERE key = 'sync_device_id'").get()!.value));
  assert.notEqual(deviceId, oldDeviceId);
  await page.getByRole('button', { name: /Complete sale/ }).click();
  const afterRestore = /[A-Z]\/\d{4}-\d{2}\/\d{4}/.exec(await page.getByTestId('invoice-number').innerText())?.[0];
  assert.ok(afterRestore && Number(afterRestore.slice(-4)) > Number(lostInvoice.slice(-4)), `invoice ${afterRestore} comes after the lost ${lostInvoice}`);
  await page.getByRole('button', { name: 'New bill' }).click();
  await strip(page, /^Synced at [^·]+$/);
  await owner.reload();
  await owner.getByRole('button', { name: 'Counters', exact: true }).click();
  await owner.getByRole('row', { name: new RegExp(oldDeviceId) }).getByText('Revoked').waitFor();
  await owner.getByRole('row', { name: new RegExp(deviceId) }).getByText('Syncing').waitFor();
  await owner.getByRole('button', { name: 'Sync issues', exact: true }).click();
  await owner.getByText('restore lost changes').waitFor();
  const serverStock = await centralStockAll();
  const local = counterStock();
  assert.equal(serverStock['A-000001'], local['A-000001']! - 1, 'the server is one cable lower: the sale made after the backup');
  await closeCounter();
  page = await openCounter(STAFF.cashier);
  step(`Laptop restored from a backup taken before ${lostInvoice}: it detected the restore and refused to bill; the owner made a code in the browser and the counter re-registered as ${deviceId.slice(0, 8)}…; the old counter shows Revoked, the lost sale is raised under Sync issues, the next bill ${afterRestore} skips past the lost number, and the stock difference is exactly that sale`);

  // H. The owner deactivates the cashier, who is signed in on the counter: at the next sync the counter signs them out.
  await owner.getByRole('button', { name: 'Staff', exact: true }).click();
  await owner.getByRole('row', { name: new RegExp(STAFF.cashier.name) }).getByRole('button', { name: 'Deactivate' }).click();
  await owner.getByText(`${STAFF.cashier.name} deactivated`).waitFor();
  await page.getByRole('button', { name: 'Sync now' }).click();
  await page.getByRole('heading', { name: 'Who is billing?' }).waitFor({ timeout: 20_000 });
  await page.getByRole('button', { name: STAFF.owner.name }).waitFor();
  assert.equal(await page.getByRole('button', { name: STAFF.cashier.name }).count(), 0);
  await owner.getByRole('button', { name: 'Sign out' }).click();
  await owner.getByRole('heading', { name: 'Owner sign-in' }).waitFor();
  await closeCounter();
  step('Owner deactivated the cashier in the owner app while they were signed in; at the next sync the counter signed them out and no longer lists them');

  // I. Both logs explain every request, and nothing sensitive is in them or on the server.
  await stopServer('SIGINT');
  const parse = (file: string) => readFileSync(file, 'utf8').trim().split('\n').flatMap(line => {
    try {
      return [JSON.parse(line) as Record<string, unknown>];
    } catch {
      return [];
    }
  });
  const serverLines = parse(serverLog);
  const counterLines = parse(counterLog);
  // Requests that got an answer must be in the server log; unanswered ones (server down) carry the reason instead.
  const unanswered = counterLines.filter(line => line.kind === 'offline' || JSON.stringify(line.error ?? '').includes('Could not reach'));
  const counterRequests = new Set(counterLines.filter(line => !unanswered.includes(line))
    .flatMap(line => [...((line.requestIds as string[] | undefined) ?? []), ...(typeof line.requestId === 'string' ? [line.requestId] : [])]));
  assert.ok(counterRequests.size >= 4, 'counter logged its sync requests');
  for (const id of counterRequests) assert.ok(serverLines.some(line => line.message === 'http.request' && line.requestId === id), `counter request ${id} is in the server log`);
  assert.ok(unanswered.length >= 2 && unanswered.every(line => typeof line.requestId === 'string' && JSON.stringify(line.error).includes('ECONNREFUSED')),
    'unanswered requests are logged with their request ID and the real reason (ECONNREFUSED)');
  for (const event of ['counter.started', 'sync.connect_failed', 'sync.connected', 'sync.reregistered', 'sync.pushed', 'sync.pulled', 'sync.failed', 'sync.state', 'session.ended_by_sync', 'counter.stopped']) {
    assert.ok(counterLines.some(line => line.event === event), `counter log has ${event}`);
  }
  assert.ok(counterLines.some(line => line.event === 'sync.state' && line.to === 'paused'));
  assert.ok(serverLines.some(line => line.message === 'sync.queue_paused' && line.requestId === badRequest));
  for (const event of ['owner.setup_completed', 'owner.signed_in', 'staff.created', 'staff.updated', 'product.command_created', 'product.merge_decided', 'enrolment.code_created', 'enrolment.failed', 'enrolment.completed', 'sync.reconciled', 'sync.pulled', 'sync.issue_resolved', 'owner.signed_out']) {
    assert.ok(serverLines.some(line => line.message === event), `server log has ${event}`);
  }
  const centralText = JSON.stringify([
    (await central.query('SELECT * FROM sale WHERE device_id = $1', [deviceId])).rows,
    (await central.query('SELECT * FROM sync_issue WHERE device_id = $1', [deviceId])).rows,
  ]);
  for (const sensitive of ['9876543210', 'Rehearsal Customer', secret, 'pin-scrypt', ownerPassword, totpKey, ownerEmail, enrolmentCode.replace('-', ''), setupLink.split('#setup=')[1]!]) {
    for (const [name, text] of [['server log', readFileSync(serverLog, 'utf8')], ['counter log', readFileSync(counterLog, 'utf8')], ['central database', centralText]] as const) {
      assert.ok(!text.includes(sensitive), `${name} has no ${sensitive}`);
    }
  }
  step(`All ${counterRequests.size} answered sync requests the counter logged appear in the server log under the same ID; the ${unanswered.length} unanswered ones are logged with ECONNREFUSED; no customer details or device secret in either log or on the server`);

  await admin.query(`DROP SCHEMA ${schema} CASCADE`);
  console.log(`\nRehearsal ${run} passed: ${steps.length} checks.\nCounter log: ${counterLog}\nServer log: ${serverLog}`);
} catch (error) {
  // The screen at the moment of failure is usually the fastest diagnosis.
  const shot = join(profile, 'failure.png');
  await currentPage?.screenshot({ path: shot }).then(() => console.error(`Screenshot of the counter at failure: ${shot}`), () => undefined);
  throw error;
} finally {
  await browser?.close().catch(() => undefined);
  await closeCounter().catch(() => undefined);
  await stopServer('SIGINT').catch(() => undefined);
  await central.end();
  // On failure the schema is kept for diagnosis; drop it with: DROP SCHEMA <name> CASCADE
  const kept = await admin.query('SELECT 1 FROM pg_namespace WHERE nspname = $1', [schema]);
  if (kept.rows.length > 0) console.error(`Schema ${schema} kept for diagnosis.`);
  await admin.end();
}
