// Local end-to-end rehearsal (fictional data only): the real Electron counter, connected through its own screen, syncs in
// the background to the real sync server on local PostgreSQL through downtime, a crash, an app restart, a lost
// acknowledgement and a deliberately bad operation.
// Usage: DATABASE_URL=postgresql://localhost:5432/stockroom_dev npm run rehearse:sync
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { createWriteStream, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import pg from 'pg';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright';
import { DEV_IMEIS, DEV_STAFF, seedDevCounter } from '../counter/dev-seed.js';
import { TEST_SHOP } from '../counter/test-fixtures.js';
import { hashDeviceSecret } from './sync.js';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl || !/stockroom_dev|stockroom_test/.test(databaseUrl)) throw new Error('Set DATABASE_URL to the local stockroom_dev (or stockroom_test) database');

const run = randomUUID().slice(0, 8);
const deviceId = `rehearsal-${run}`;
const secret = randomBytes(32).toString('base64url');
const port = 3100 + Math.floor(Math.random() * 800);
const connectionCode = `http://127.0.0.1:${port}#${secret}`;
const profile = mkdtempSync(join(tmpdir(), `stockroom-rehearsal-${run}-`));
const serverLog = join(profile, 'sync-server.log');
const counterLog = join(profile, 'logs', 'counter.log');
const shopFile = join(profile, 'shop.json');
const central = new pg.Pool({ connectionString: databaseUrl });
const steps: string[] = [];
const step = (text: string) => {
  steps.push(text);
  console.log(`✓ ${text}`);
};

// --- Counter: fictional dev profile, renamed (before any sale) to a device ID unique to this run.
writeFileSync(shopFile, JSON.stringify(TEST_SHOP));
await seedDevCounter(profile);
const counterPath = join(profile, 'counter.db');
const onCounterDb = <T>(work: (counter: DatabaseSync) => T): T => {
  const counter = new DatabaseSync(counterPath);
  try {
    return work(counter);
  } finally {
    counter.close();
  }
};
onCounterDb(counter => counter.prepare('UPDATE devices SET id = ?').run(deviceId));

// --- Sync server as a real child process, logging to a file.
let server: ChildProcess | undefined;
async function startServer(): Promise<void> {
  const offset = existsSync(serverLog) ? readFileSync(serverLog).length : 0; // the log keeps earlier starts
  const log = createWriteStream(serverLog, { flags: 'a' });
  server = spawn(process.execPath, ['--import', 'tsx', 'src/server/start.ts'], { env: { ...process.env, DATABASE_URL: databaseUrl, SYNC_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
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
async function openCounter(staff: 'Demo Owner' | 'Demo Cashier'): Promise<Page> {
  application = await electron.launch({ args: ['.', '--counter'], env: { ...process.env, STOCKROOM_PROFILE_DIR: profile, STOCKROOM_SHOP_PROFILE: shopFile } });
  const page = await application.firstWindow();
  await page.getByRole('heading', { name: 'Who is billing?' }).waitFor();
  await page.getByRole('button', { name: staff }).click();
  await page.keyboard.type(DEV_STAFF.find(member => member.name === staff)!.pin, { delay: 40 });
  await page.getByRole('searchbox', { name: 'Search products' }).waitFor();
  return page;
}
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
  await page.getByRole('searchbox', { name: 'Search products' }).fill('cable');
  await page.getByRole('button', { name: 'Add Demo USB-C cable 1 m' }).click();
  return completeSale(page, 'UPI');
}
/** Waits until the status strip shows the given text (it refreshes every 3 seconds). */
const strip = (page: Page, text: RegExp) => page.getByTestId('sync-status').filter({ hasText: text }).waitFor({ timeout: 20_000 });

const centralSaleCount = async () => Number((await central.query('SELECT COUNT(*)::int AS n FROM sale WHERE device_id = $1', [deviceId])).rows[0].n);
async function waitForCentralSales(count: number): Promise<void> {
  for (let attempt = 0; attempt < 40; attempt++) {
    if (await centralSaleCount() === count) return;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  assert.equal(await centralSaleCount(), count);
}

try {
  // A. Billing before the counter is connected: everything waits locally.
  let page = await openCounter('Demo Owner');
  await strip(page, /^Not connected to server$/);
  await page.getByRole('searchbox', { name: 'Search products' }).fill('cable');
  await page.getByRole('button', { name: 'Add Demo USB-C cable 1 m' }).click();
  await page.getByRole('textbox', { name: 'Name' }).fill('Rehearsal Customer');
  await page.getByRole('textbox', { name: 'Mobile (WhatsApp)' }).fill('9876543210');
  await page.getByRole('checkbox', { name: /Customer agreed/ }).check();
  const invoices = [await completeSale(page, 'UPI')];
  await page.getByRole('heading', { name: 'Current bill' }).click();
  await scan(page, DEV_IMEIS[0]);
  await page.getByLabel('IMEIs of Demo smartphone 128 GB').filter({ hasText: DEV_IMEIS[0] }).waitFor();
  invoices.push(await completeSale(page, 'UPI'));
  await strip(page, /^Not connected to server · 2 waiting$/);
  step(`Billed ${invoices.join(', ')} before connecting (customer with WhatsApp consent, IMEI phone); strip shows "Not connected · 2 waiting"`);

  // B. The owner connects through the counter screen.
  await central.query('INSERT INTO device (id, branch_id, secret_hash) VALUES ($1, $2, $3)', [deviceId, 'branch-a', hashDeviceSecret(secret)]);
  await page.getByRole('button', { name: 'Connect to server' }).click();
  const form = page.getByRole('form', { name: 'Connect to server' });
  assert.equal(await form.getByTestId('device-id').innerText(), deviceId);
  const codeBox = form.getByLabel('Connection code');
  await codeBox.fill(connectionCode);
  await form.getByRole('button', { name: 'Connect', exact: true }).click();
  await form.getByRole('alert').filter({ hasText: 'Could not reach the server' }).waitFor();
  await startServer();
  await codeBox.fill(`http://127.0.0.1:${port}#${randomBytes(32).toString('base64url')}`);
  await form.getByRole('button', { name: 'Connect', exact: true }).click();
  await form.getByRole('alert').filter({ hasText: `did not accept this code for device ${deviceId}` }).waitFor();
  await codeBox.fill(connectionCode);
  await form.getByRole('button', { name: 'Connect', exact: true }).click();
  await strip(page, /^Synced at [^·]+$/);
  await waitForCentralSales(2);
  assert.ok(!readFileSync(join(profile, 'sync.json'), 'utf8').includes(secret), 'device secret is stored encrypted');
  step('Owner connected in the app: refused while the server was down and with a wrong code; with the right code the 2 waiting bills synced on their own and the secret is stored encrypted');

  // C. A new sale syncs straight away.
  await page.getByRole('heading', { name: 'Current bill' }).click();
  await scan(page, '2000001000038');
  await page.getByRole('button', { name: 'One more Demo 20 W charger' }).waitFor();
  invoices.push(await completeSale(page, 'Cash', '1000'));
  await waitForCentralSales(3);
  await strip(page, /^Synced at [^·]+$/);
  step(`Cash sale ${invoices[2]} reached the server by itself within seconds`);

  // D. Server crash, offline billing, app restart with the queue, recovery.
  await stopServer('SIGKILL');
  invoices.push(await sellCable(page));
  await strip(page, /^Offline · 1 waiting/);
  await closeCounter();
  page = await openCounter('Demo Cashier');
  await strip(page, /^Offline · 1 waiting/);
  await startServer();
  await page.getByRole('button', { name: 'Sync now' }).click();
  await strip(page, /^Synced at [^·]+$/);
  await waitForCentralSales(4);
  step(`Server killed; ${invoices[3]} billed offline ("Offline · 1 waiting"), survived an app restart with the connection kept, and synced once the server returned (4 sales)`);

  // E. Lost acknowledgement: the counter resends everything it has.
  await closeCounter();
  onCounterDb(counter => counter.exec('UPDATE outbox SET acknowledged_at = NULL'));
  page = await openCounter('Demo Cashier');
  await page.getByRole('button', { name: 'Sync now' }).click();
  await strip(page, /^Synced at [^·]+$/);
  assert.equal(await centralSaleCount(), 4);
  step('Lost acknowledgement: all 4 resent from the app, still exactly 4 sales on the server');

  // F. A bad operation pauses this counter; the next bill shows the pause on the counter.
  const badRequest = randomUUID();
  const bad = await fetch(`http://127.0.0.1:${port}/sync/v1/operations`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-device-id': deviceId, authorization: `Bearer ${secret}`, 'x-request-id': badRequest },
    body: JSON.stringify({ operations: [{ operationId: randomUUID(), type: 'sale.completed', schemaVersion: 1, deviceId, branchId: 'branch-a', sequence: 99 }] }),
  });
  assert.equal(((await bad.json()) as { paused: boolean }).paused, true);
  invoices.push(await sellCable(page));
  await strip(page, /^Sync paused · 1 waiting – contact the owner \(ref [0-9a-f]{8}\)$/);
  const issues = (await central.query<{ kind: string; cause: string }>('SELECT kind, cause FROM sync_issue WHERE device_id = $1', [deviceId])).rows;
  assert.deepEqual(issues.filter(issue => issue.kind === 'integrity').map(issue => issue.cause), ['sequence_gap']);
  // Reruns reuse invoice numbers from earlier rehearsals; those must be flagged anomalies, never pauses.
  assert.ok(issues.filter(issue => issue.kind !== 'integrity').every(issue => issue.cause === 'invoice_number_reused'));
  await closeCounter();
  step(`Gap operation paused the counter; the next bill ${invoices[4]} stayed on the laptop and the strip says "Sync paused – contact the owner" with a reference`);

  // G. Both logs explain every request, and nothing sensitive is in them or on the server.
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
  for (const event of ['counter.started', 'sync.connect_failed', 'sync.connected', 'sync.pushed', 'sync.failed', 'sync.state', 'counter.stopped']) {
    assert.ok(counterLines.some(line => line.event === event), `counter log has ${event}`);
  }
  assert.ok(counterLines.some(line => line.event === 'sync.state' && line.to === 'paused'));
  assert.ok(serverLines.some(line => line.message === 'sync.queue_paused' && line.requestId === badRequest));
  const centralText = JSON.stringify([
    (await central.query('SELECT * FROM sale WHERE device_id = $1', [deviceId])).rows,
    (await central.query('SELECT * FROM sync_issue WHERE device_id = $1', [deviceId])).rows,
  ]);
  for (const sensitive of ['9876543210', 'Rehearsal Customer', secret]) {
    for (const [name, text] of [['server log', readFileSync(serverLog, 'utf8')], ['counter log', readFileSync(counterLog, 'utf8')], ['central database', centralText]] as const) {
      assert.ok(!text.includes(sensitive), `${name} has no ${sensitive === secret ? 'device secret' : sensitive}`);
    }
  }
  step(`All ${counterRequests.size} answered sync requests the counter logged appear in the server log under the same ID; the ${unanswered.length} unanswered ones are logged with ECONNREFUSED; no customer details or device secret in either log or on the server`);

  console.log(`\nRehearsal ${run} passed: ${steps.length} checks.\nCounter log: ${counterLog}\nServer log: ${serverLog}`);
} finally {
  await closeCounter().catch(() => undefined);
  await stopServer('SIGINT').catch(() => undefined);
  await central.end();
}
