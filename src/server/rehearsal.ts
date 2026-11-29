// Local end-to-end rehearsal (fictional data only): the real Electron counter bills offline, then the real sync server
// on local PostgreSQL receives its queue through server down, lost acknowledgements, a crash and a deliberately bad operation.
// Usage: DATABASE_URL=postgresql://localhost:5432/stockroom_dev npm run rehearse:sync
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createWriteStream, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import pg from 'pg';
import { _electron as electron, type Page } from 'playwright';
import { DEV_IMEIS, seedDevCounter } from '../counter/dev-seed.js';
import { pushOutbox, type SyncTarget } from '../counter/sync-client.js';
import { TEST_SHOP } from '../counter/test-fixtures.js';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl || !/stockroom_dev|stockroom_test/.test(databaseUrl)) throw new Error('Set DATABASE_URL to the local stockroom_dev (or stockroom_test) database');

const run = randomUUID().slice(0, 8);
const deviceId = `rehearsal-${run}`;
const secret = randomBytes(32).toString('base64url');
const port = 3100 + Math.floor(Math.random() * 800);
const profile = mkdtempSync(join(tmpdir(), `stockroom-rehearsal-${run}-`));
const serverLog = join(profile, 'sync-server.log');
const shopFile = join(profile, 'shop.json');
const target: SyncTarget = { url: `http://127.0.0.1:${port}`, deviceId, secret };
const central = new pg.Pool({ connectionString: databaseUrl });
const requestIds: string[] = [];
const steps: string[] = [];
const step = (text: string) => {
  steps.push(text);
  console.log(`✓ ${text}`);
};

// --- Counter: fictional dev profile, renamed to a device ID unique to this run.
writeFileSync(shopFile, JSON.stringify(TEST_SHOP));
await seedDevCounter(profile);
const counterPath = join(profile, 'counter.db');
const openCounter = () => new DatabaseSync(counterPath);
{
  const counter = openCounter();
  counter.prepare('UPDATE devices SET id = ?').run(deviceId);
  counter.close();
}
await central.query('INSERT INTO device (id, branch_id, secret_hash) VALUES ($1, $2, $3)', [deviceId, 'branch-a', createHash('sha256').update(secret).digest()]);
step(`Registered counter ${deviceId} on branch-a (secret hash only on the server)`);

// --- Sync server as a real child process, logging to a file.
let server: ChildProcess | undefined;
async function startServer(): Promise<void> {
  // Only this start's lines count: the log keeps earlier starts.
  const offset = existsSync(serverLog) ? readFileSync(serverLog).length : 0;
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

// --- The real counter UI, driven like a cashier.
async function scan(page: Page, code: string): Promise<void> {
  await page.keyboard.type(code);
  await page.keyboard.press('Enter');
}
async function withCounter(work: (page: Page) => Promise<void>): Promise<void> {
  const application = await electron.launch({ args: ['.', '--counter'], env: { ...process.env, STOCKROOM_PROFILE_DIR: profile, STOCKROOM_SHOP_PROFILE: shopFile } });
  try {
    const page = await application.firstWindow();
    await page.getByRole('heading', { name: 'Who is billing?' }).waitFor();
    await page.getByRole('button', { name: 'Demo Cashier' }).click();
    await page.keyboard.type('135790', { delay: 40 });
    await page.getByRole('searchbox', { name: 'Search products' }).waitFor();
    await work(page);
  } finally {
    await application.close();
  }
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

const counterQueue = () => {
  const counter = openCounter();
  try {
    return counter.prepare('SELECT sequence, acknowledged_at FROM outbox ORDER BY sequence').all().map(row => ({ sequence: Number(row.sequence), acknowledged: row.acknowledged_at !== null }));
  } finally {
    counter.close();
  }
};
async function push() {
  const counter = openCounter();
  try {
    const summary = await pushOutbox(counter, target);
    requestIds.push(...summary.requestIds);
    return summary;
  } finally {
    counter.close();
  }
}
const centralSales = async () => (await central.query<{ invoice_number: string; test_bill: boolean; lines: number; phones: string | null }>(
  `SELECT s.invoice_number, s.test_bill, COUNT(l.*)::int AS lines, string_agg(l.phones::text, ',') AS phones
   FROM sale s JOIN sale_line l ON l.sale_id = s.id WHERE s.device_id = $1 GROUP BY s.id ORDER BY s.invoice_number`, [deviceId])).rows;
const centralOperations = async () => (await central.query<{ sequence: number; status: string }>('SELECT sequence, status FROM sync_operation WHERE device_id = $1 ORDER BY sequence', [deviceId])).rows;
const centralIssues = async () => (await central.query<{ kind: string; cause: string; payload: unknown }>('SELECT kind, cause, payload FROM sync_issue WHERE device_id = $1 ORDER BY created_at', [deviceId])).rows;

try {
  // A. Offline billing across an app restart; the server is not running.
  const invoices: string[] = [];
  await withCounter(async page => {
    await page.getByRole('searchbox', { name: 'Search products' }).fill('cable');
    await page.getByRole('button', { name: 'Add Demo USB-C cable 1 m' }).click();
    await page.getByRole('textbox', { name: 'Name' }).fill('Rehearsal Customer');
    await page.getByRole('textbox', { name: 'Mobile (WhatsApp)' }).fill('9876543210');
    await page.getByRole('checkbox', { name: /Customer agreed/ }).check();
    invoices.push(await completeSale(page, 'UPI'));
    await page.getByRole('heading', { name: 'Current bill' }).click();
    await scan(page, DEV_IMEIS[0]);
    await page.getByLabel('IMEIs of Demo smartphone 128 GB').filter({ hasText: DEV_IMEIS[0] }).waitFor();
    invoices.push(await completeSale(page, 'UPI'));
  });
  await withCounter(async page => {
    await page.getByRole('heading', { name: 'Current bill' }).click();
    await scan(page, '2000001000038');
    await page.getByRole('button', { name: 'One more Demo 20 W charger' }).waitFor();
    invoices.push(await completeSale(page, 'Cash', '1000'));
  });
  assert.deepEqual(counterQueue(), [1, 2, 3].map(sequence => ({ sequence, acknowledged: false })));
  step(`Counter billed offline across an app restart: ${invoices.join(', ')} (customer with WhatsApp consent, IMEI phone, cash)`);

  await assert.rejects(push());
  assert.equal(counterQueue().filter(entry => !entry.acknowledged).length, 3);
  step('Sync attempt with the server down failed and left all 3 sales queued');

  // B. Server comes up; the queue lands once.
  await startServer();
  const first = await push();
  assert.deepEqual({ sent: first.sent, acknowledged: first.acknowledged, paused: first.paused }, { sent: 3, acknowledged: 3, paused: false });
  const afterFirst = await centralSales();
  assert.deepEqual(afterFirst.map(sale => sale.invoice_number), invoices);
  assert.ok(afterFirst.every(sale => sale.test_bill), 'test bills are marked as test (D4)');
  assert.ok(afterFirst[1]!.phones?.includes(DEV_IMEIS[0]) && afterFirst[1]!.phones.includes(DEV_IMEIS[1]), 'phone sale carries both IMEIs');
  const flagged = (await centralOperations()).filter(operation => operation.status === 'flagged').length;
  step(`Server up: 3 sales applied, acknowledged on the counter, marked as test bills, phone IMEIs kept${flagged ? ` (${flagged} flagged: invoice numbers reused from an earlier rehearsal)` : ''}`);

  // C. Lost acknowledgement: the counter resends everything.
  {
    const counter = openCounter();
    counter.exec('UPDATE outbox SET acknowledged_at = NULL');
    counter.close();
  }
  const resent = await push();
  assert.equal(resent.acknowledged, 3);
  assert.equal((await centralSales()).length, 3);
  assert.equal((await centralOperations()).length, 3);
  step('Lost acknowledgement: all 3 resent, still exactly 3 sales and 3 operations on the server');

  // D. Server crash, more offline billing, recovery.
  await stopServer('SIGKILL');
  await withCounter(async page => {
    await page.getByRole('searchbox', { name: 'Search products' }).fill('case');
    await page.getByRole('button', { name: 'Add Demo phone case' }).click();
    invoices.push(await completeSale(page, 'UPI'));
  });
  await assert.rejects(push());
  assert.equal(counterQueue().filter(entry => !entry.acknowledged).length, 1);
  await startServer();
  const recovered = await push();
  assert.equal(recovered.acknowledged, 1);
  assert.equal((await centralSales()).length, 4);
  step(`Server killed (SIGKILL); counter billed ${invoices[3]} offline; after restart it synced once (4 sales)`);

  // E. A bad operation pauses the queue; a resend of an applied sale is still answered.
  const badRequest = randomUUID();
  requestIds.push(badRequest);
  const bad = await fetch(`${target.url}/sync/v1/operations`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-device-id': deviceId, authorization: `Bearer ${secret}`, 'x-request-id': badRequest },
    body: JSON.stringify({ operations: [{ operationId: randomUUID(), type: 'sale.completed', schemaVersion: 1, deviceId, branchId: 'branch-a', sequence: 9 }] }),
  });
  assert.equal(((await bad.json()) as { paused: boolean }).paused, true);
  const issues = await centralIssues();
  assert.deepEqual(issues.filter(issue => issue.kind === 'integrity').map(issue => issue.cause), ['sequence_gap']);
  // Reruns reuse invoice numbers from earlier rehearsals; those must be flagged anomalies, never pauses.
  assert.ok(issues.filter(issue => issue.kind !== 'integrity').every(issue => issue.cause === 'invoice_number_reused'));
  {
    const counter = openCounter();
    counter.exec('UPDATE outbox SET acknowledged_at = NULL WHERE sequence = 4');
    counter.close();
  }
  assert.equal((await push()).acknowledged, 1);
  step('Gap operation paused this counter with one integrity issue; an already-applied sale resent after the pause was still acknowledged');

  // F. The log explains every request, and no personal data or secret reached the server.
  await stopServer('SIGINT');
  const lines = readFileSync(serverLog, 'utf8').trim().split('\n').flatMap(line => {
    try {
      return [JSON.parse(line) as Record<string, unknown>];
    } catch {
      return [];
    }
  });
  for (const id of requestIds) assert.ok(lines.some(line => line.message === 'http.request' && line.requestId === id), `request ${id} is in the server log`);
  assert.ok(lines.some(line => line.message === 'sync.queue_paused' && line.requestId === badRequest && line.cause === 'sequence_gap'));
  assert.equal(lines.filter(line => line.message === 'sync.operation' && line.deviceId === deviceId && line.duplicate === true).length >= 4, true);
  assert.ok(lines.some(line => line.message === 'shutdown.complete'));
  const centralText = JSON.stringify([await centralSales(), await centralIssues()]);
  for (const sensitive of ['9876543210', 'Rehearsal Customer', secret]) {
    assert.ok(!readFileSync(serverLog, 'utf8').includes(sensitive), `server log has no ${sensitive === secret ? 'device secret' : sensitive}`);
    assert.ok(!centralText.includes(sensitive), 'central database has no customer details or secret');
  }
  step(`Server log accounts for all ${requestIds.length} requests by request ID, records the pause, both server starts and the final clean shutdown; no customer details or secret on the server`);

  console.log(`\nRehearsal ${run} passed: ${steps.length} checks.\nCounter database: ${counterPath}\nServer log: ${serverLog}`);
} finally {
  await stopServer('SIGINT').catch(() => undefined);
  await central.end();
}
