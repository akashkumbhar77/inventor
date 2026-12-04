// End-to-end check of a deployed server (Railway staging), with fictional data only. The real owner app runs in a
// real browser against the deployed server, and the real Electron counter connects to it over HTTPS. Covers owner
// setup and sign-in, staff and PINs, connecting a counter, billing, offline billing across an app restart, a lost
// acknowledgement (resent, not duplicated), stock equal on both sides, and the owner's Insights page.
// On a branch that already has a counter it also checks the replacement path: the new laptop is refused until the owner
// revokes the old counter in the owner app, then connects with the same code and continues the branch's numbering.
//
// It writes an owner, staff, a counter and bills that cannot be removed, so it refuses to run against production.
// Needs the staging database reachable (a temporary TCP proxy) for the setup link and the stock comparison.
// Usage: STAGING_URL=https://sync-server-staging.up.railway.app DATABASE_URL=<staging public URL> tsx src/server/staging-check.ts
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { chromium, _electron as electron, type Browser, type ElectronApplication, type Page } from 'playwright';
import { CounterDatabase, isPlaintextDatabase } from '../counter/sqlite.js';
import { TEST_SHOP } from '../counter/test-fixtures.js';
import { readDatabaseKey } from '../desktop/test-database-key.js';
import { base32Decode, codeForStep, stepAt } from './totp.js';

const serverUrl = (process.env.STAGING_URL ?? '').replace(/\/$/, '');
const databaseUrl = process.env.DATABASE_URL;
if (!/^https:\/\/[\w.-]*staging[\w.-]*$/.test(serverUrl)) throw new Error('Set STAGING_URL to the staging server (https, with "staging" in the host). Never run this against production.');
if (!databaseUrl) throw new Error('Set DATABASE_URL to the staging database');

const run = randomUUID().slice(0, 6);
const branch = process.env.STAGING_BRANCH === 'branch-b' ? { id: 'branch-b', name: 'Branch B' } : { id: 'branch-a', name: 'Branch A' };
const ownerEmail = 'staging-owner@example.com'; // one fictional owner; each run makes a new setup link, which replaces the password
const ownerPassword = randomBytes(12).toString('base64url');
const pin = () => String(100_000 + Math.floor(Math.random() * 900_000));
const STAFF = { owner: { name: `Staging Counter Owner ${run}`, pin: pin() }, cashier: { name: `Staging Cashier ${run}`, pin: pin() } };
const product = `Staging cable ${run}`;
const profile = mkdtempSync(join(tmpdir(), `stockroom-staging-${run}-`));
const shopFile = join(profile, 'shop.json');
const counterPath = join(profile, 'counter.db');
writeFileSync(shopFile, JSON.stringify(TEST_SHOP));
const central = new pg.Pool({ connectionString: databaseUrl });
const steps: string[] = [];
const step = (text: string) => { steps.push(text); console.log(`✓ ${text}`); };

const runCommand = (args: string[]) => new Promise<string>((resolve, reject) => {
  const child = spawn(process.execPath, ['--import', 'tsx', ...args], { env: process.env });
  let output = '';
  child.stdout.on('data', chunk => { output += String(chunk); });
  child.stderr.on('data', chunk => { output += String(chunk); });
  // On failure the output is an error, not a setup link, so it is safe to show.
  child.once('exit', code => (code === 0 ? resolve(output) : reject(new Error(`${args.join(' ')} exited ${code}: ${output.replace(/#setup=[\w-]+/g, '#setup=***').slice(-1500)}`))));
});

let application: ElectronApplication | undefined;
let browser: Browser | undefined;
let counterKey: Buffer | undefined;
let deviceId = '';
const onCounterDb = <T>(work: (counter: CounterDatabase) => T): T => {
  const counter = new CounterDatabase(counterPath, { key: isPlaintextDatabase(counterPath) ? undefined : counterKey });
  try { return work(counter); } finally { counter.close(); }
};
async function launchCounter(): Promise<Page> {
  application = await electron.launch({ args: ['.', '--counter'], env: { ...process.env, STOCKROOM_PROFILE_DIR: profile, STOCKROOM_SHOP_PROFILE: shopFile } });
  const page = await application.firstWindow();
  counterKey ??= await readDatabaseKey(application, profile);
  return page;
}
async function signInAs(page: Page, staff: { name: string; pin: string }): Promise<Page> {
  await page.getByRole('heading', { name: 'Who is billing?' }).waitFor({ timeout: 30_000 });
  await page.getByRole('button', { name: staff.name }).click({ timeout: 30_000 });
  await page.keyboard.type(staff.pin, { delay: 40 });
  await page.getByRole('searchbox', { name: 'Search products' }).waitFor();
  return page;
}
async function closeCounter(): Promise<void> {
  await application?.close();
  application = undefined;
}
/** Cuts the counter off from the internet (its sync requests fail as on a dropped connection), or restores it. */
const setOffline = (offline: boolean) => application!.evaluate((_electron, cut) => {
  const state = globalThis as typeof globalThis & { realFetch?: typeof fetch };
  state.realFetch ??= globalThis.fetch;
  globalThis.fetch = cut ? (() => Promise.reject(new TypeError('fetch failed'))) as typeof fetch : state.realFetch;
}, offline);
async function completeSale(page: Page, method: 'UPI' | 'Cash', cash?: string): Promise<string> {
  await page.getByRole('button', { name: method }).click();
  if (cash) await page.getByRole('textbox', { name: 'Cash received ₹' }).fill(cash);
  await page.getByRole('button', { name: /Complete sale/ }).click();
  const invoice = /[A-Z]\/\d{4}-\d{2}\/\d{4}/.exec(await page.getByTestId('invoice-number').innerText())?.[0];
  assert.ok(invoice, 'bill shows an invoice number');
  await page.getByRole('button', { name: 'New bill' }).click();
  return invoice;
}
async function sellCable(page: Page, method: 'UPI' | 'Cash' = 'UPI', cash?: string): Promise<string> {
  const billingTab = page.getByRole('button', { name: 'Billing', exact: true });
  if (await billingTab.count() > 0) await billingTab.click();
  await page.getByRole('searchbox', { name: 'Search products' }).fill(product);
  await page.getByRole('button', { name: `Add ${product}` }).click();
  return completeSale(page, method, cash);
}
const strip = (page: Page, text: RegExp) => page.getByTestId('sync-status').filter({ hasText: text }).waitFor({ timeout: 30_000 });
const counterStock = () => onCounterDb(counter => Object.fromEntries(counter.prepare("SELECT sku, quantity FROM inventory WHERE sku GLOB '[A-Z]-[0-9]*' ORDER BY sku").all().map(row => [String(row.sku), Number(row.quantity)])));
const centralStockFor = async (skus: string[]) => Object.fromEntries((await central.query<{ sku: string; quantity: number }>('SELECT sku, quantity FROM inventory_balance WHERE branch_id = $1 AND sku = ANY($2) ORDER BY sku', [branch.id, skus])).rows.map(row => [row.sku, row.quantity]));
const centralSaleCount = async () => Number((await central.query('SELECT COUNT(*)::int AS n FROM sale WHERE device_id = $1', [deviceId])).rows[0].n);
async function waitForCentralSales(count: number): Promise<void> {
  for (let attempt = 0; attempt < 60 && await centralSaleCount() !== count; attempt++) await new Promise(resolve => setTimeout(resolve, 500));
  assert.equal(await centralSaleCount(), count, 'sales on the server');
}

let failed = false;
try {
  // A. Owner setup and sign-in over HTTPS, staff with PINs, a connection code.
  const linkOutput = await runCommand(['src/server/admin.ts', 'owner-link', '--email', ownerEmail, '--name', 'Staging Owner', '--url', serverUrl]);
  const setupLink = /https:\/\/\S+#setup=[\w-]+/.exec(linkOutput)?.[0];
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
  await owner.getByLabel('Code from the authenticator app').fill(totp(1));
  await owner.getByRole('button', { name: 'Sign in' }).click();
  await owner.getByRole('heading', { name: 'Sales overview' }).waitFor();
  const cookie = (await owner.context().cookies()).find(c => c.name === 'stockroom_owner');
  assert.ok(cookie?.secure && cookie.httpOnly, 'owner session cookie is Secure and HttpOnly behind the proxy');
  await owner.getByRole('button', { name: 'Staff', exact: true }).click();
  for (const [member, role] of [[STAFF.owner, 'owner'], [STAFF.cashier, 'cashier']] as const) {
    const add = owner.getByRole('form', { name: 'Add staff' });
    await add.getByLabel('Name').fill(member.name);
    await add.getByLabel('Role').selectOption(role);
    await add.getByLabel('6-digit counter PIN').fill(member.pin);
    await add.getByLabel('PIN again').fill(member.pin);
    for (const name of ['Branch A', 'Branch B']) await add.getByRole('checkbox', { name }).setChecked(name === branch.name);
    await add.getByRole('button', { name: 'Add staff' }).click();
    await owner.getByText(`${member.name} added.`).waitFor();
  }
  await owner.getByRole('button', { name: 'Counters', exact: true }).click();
  await owner.getByRole('group', { name: 'Branch' }).getByRole('button', { name: branch.name }).click();
  await owner.getByRole('button', { name: 'Make a connection code' }).click();
  const enrolmentCode = await owner.getByTestId('enrolment-code').innerText();
  assert.match(enrolmentCode, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal(await owner.getByTestId('server-address').innerText(), serverUrl, 'the owner app shows the public address counters must use');
  step(`Owner set up sign-in and signed in over HTTPS (session cookie Secure, HttpOnly); added a counter owner and a cashier; made a connection code for ${branch.name}, shown with the server's public address`);

  // B. A brand-new counter connects to the deployed server.
  let page = await launchCounter();
  const connect = page.getByRole('form', { name: 'Connect this counter' });
  await connect.getByLabel('Server address').fill(serverUrl);
  await connect.getByLabel('Connection code').fill('ZZZZ-ZZZZ');
  await connect.getByRole('button', { name: 'Connect' }).click();
  await connect.getByRole('alert').filter({ hasText: 'wrong, expired or already used' }).waitFor({ timeout: 30_000 });
  // Numbers the branch has already issued, before this laptop connects.
  const highestInvoice = Number((await central.query("SELECT coalesce(MAX((regexp_match(invoice_number, '/([0-9]+)$'))[1]::int), 0) AS n FROM sale WHERE branch_id = $1", [branch.id])).rows[0].n);
  const highestSku = Number((await central.query("SELECT coalesce(MAX(split_part(sku, '-', 2)::int), 0) AS n FROM product WHERE branch_id = $1 AND sku ~ '^[A-Z]-[0-9]+$'", [branch.id])).rows[0].n);
  const activeBefore = (await central.query<{ id: string }>('SELECT id FROM device WHERE branch_id = $1 AND revoked_at IS NULL', [branch.id])).rows.map(row => row.id);
  await connect.getByLabel('Connection code').fill(enrolmentCode);
  await connect.getByRole('button', { name: 'Connect' }).click();
  let replaced = '';
  if (activeBefore.length > 0) {
    // One active counter per branch: refused until the owner revokes the old one; the same code then works.
    await connect.getByRole('alert').filter({ hasText: 'already has a connected counter' }).waitFor({ timeout: 30_000 });
    await owner.reload();
    await owner.getByRole('button', { name: 'Counters', exact: true }).click();
    for (const id of activeBefore) {
      const row = owner.getByRole('row', { name: new RegExp(id) });
      await row.getByRole('button', { name: 'Revoke…' }).click();
      await row.getByRole('button', { name: 'Revoke', exact: true }).click();
      await row.getByText('Revoked').waitFor();
    }
    await connect.getByRole('button', { name: 'Connect' }).click();
    replaced = ` A laptop replacing ${activeBefore.length} active counter(s) was refused until the owner revoked them in the owner app, then connected with the same code.`;
  }
  await signInAs(page, STAFF.owner);
  deviceId = onCounterDb(counter => String(counter.prepare('SELECT id FROM devices').get()!.id));
  await strip(page, /^Synced at [^·]+$/);
  await owner.reload();
  await owner.getByRole('button', { name: 'Counters', exact: true }).click();
  await owner.getByRole('cell', { name: deviceId }).waitFor();
  step(`Counter connected over HTTPS (a wrong code was refused), downloaded its staff, and the counter owner signed in with the PIN from the owner app; the owner app lists ${deviceId}.${replaced}`);

  // C. Online: a product and two bills reach the server by themselves.
  await page.getByRole('button', { name: 'Stock', exact: true }).click();
  const form = page.getByRole('form', { name: 'Add product' });
  await form.getByRole('textbox', { name: 'Product name' }).fill(product);
  await form.getByRole('textbox', { name: 'Selling price before GST ₹' }).fill('199');
  await form.getByRole('textbox', { name: 'GST %' }).fill('18');
  await form.getByRole('textbox', { name: 'HSN code' }).fill('8544');
  await form.getByRole('textbox', { name: 'Opening stock' }).fill('10');
  await form.getByRole('textbox', { name: 'Purchase cost before GST ₹' }).fill('80');
  await form.getByRole('button', { name: 'Save product' }).click();
  await page.getByText(/Product [A-Z]-\d{6} added\./).last().waitFor();
  const invoices = [await sellCable(page), await sellCable(page, 'Cash', '300')];
  const sku = Object.keys(counterStock())[0]!;
  assert.equal(Number(/\/(\d+)$/.exec(invoices[0]!)![1]), highestInvoice + 1, 'the first bill continues the branch numbering');
  assert.equal(Number(sku.split('-')[1]), highestSku + 1, 'the new product continues the branch numbering');
  await waitForCentralSales(2);
  await strip(page, /^Synced at [^·]+$/);
  step(`Added "${product}" as ${sku} (10 in stock) and billed ${invoices.join(', ')}, continuing the branch's numbers (highest before: invoice ${highestInvoice}, product ${highestSku}); both reached the server by themselves`);

  // D. Internet lost: bill offline, restart the app, reconnect.
  await setOffline(true);
  invoices.push(await sellCable(page));
  await strip(page, /^Offline · 1 waiting/);
  assert.equal(await centralSaleCount(), 2, 'the offline bill did not reach the server');
  // The cut only lasts while this app process runs, so the restarted app is back online and sends the queued bill at start.
  await closeCounter();
  page = await signInAs(await launchCounter(), STAFF.cashier);
  await strip(page, /^Synced at [^·]+$/);
  await waitForCentralSales(3);
  step(`Internet cut: ${invoices[2]} billed offline ("Offline · 1 waiting"), stayed queued through closing the app, and synced when it restarted online`);

  // E. Lost acknowledgement: the counter resends everything; nothing is applied twice.
  await closeCounter();
  onCounterDb(counter => counter.exec('UPDATE outbox SET acknowledged_at = NULL'));
  page = await signInAs(await launchCounter(), STAFF.cashier);
  await page.getByRole('button', { name: 'Sync now' }).click();
  await strip(page, /^Synced at [^·]+$/);
  assert.equal(await centralSaleCount(), 3, 'resent bills are not duplicated');
  const operations = (await central.query<{ status: string }>('SELECT status FROM sync_operation WHERE device_id = $1', [deviceId])).rows;
  assert.ok(operations.length > 0 && operations.every(operation => operation.status === 'applied'), 'every change applied, none flagged');
  const stock = counterStock();
  assert.deepEqual(await centralStockFor(Object.keys(stock)), stock);
  step(`Lost acknowledgement: all ${operations.length} changes resent, none applied twice; server stock equals the counter's (${JSON.stringify(stock)})`);

  // F. The owner sees the bills.
  await owner.getByRole('button', { name: 'Insights', exact: true }).click();
  const todayBills = Number((await central.query("SELECT COUNT(*)::int AS n FROM sale WHERE created_at >= date_trunc('day', now())")).rows[0].n);
  await owner.getByTestId('sales-bills').filter({ hasText: String(todayBills) }).waitFor({ timeout: 30_000 });
  step(`Owner Insights shows today's ${todayBills} synced bills on the deployed server`);
} catch (error) {
  failed = true;
  console.error('✗ Staging check failed:', error);
  console.error(`Counter profile kept for diagnosis: ${profile}`);
} finally {
  await closeCounter().catch(() => undefined);
  await browser?.close();
  await central.end();
  if (!failed) rmSync(profile, { recursive: true, force: true });
}
console.log(`\n${steps.length} steps passed${failed ? ', then a failure' : ''}.`);
process.exit(failed ? 1 : 0);
