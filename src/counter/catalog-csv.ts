import { randomUUID } from 'node:crypto';
import type { CounterDatabase } from './sqlite.js';
import type { Actor } from '../domain/permissions.js';
import { can } from '../domain/permissions.js';
import { syncDeviceId } from './provision.js';

const REQUIRED = ['sku', 'name', 'price_paise', 'gst_rate_bp', 'hsn_code', 'barcode', 'serial_tracked', 'imeis_per_unit'] as const;

export interface CsvProductRow {
  sku: string;
  name: string;
  pricePaise: number;
  gstRateBp: number;
  hsnCode: string;
  barcode: string | null;
  serialTracked: boolean;
  imeisPerUnit: 1 | 2 | null;
}

export interface CsvPreview {
  valid: boolean;
  rows: CsvProductRow[];
  errors: string[];
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') { field += '"'; index++; }
      else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"') {
      if (field !== '') throw new Error('CSV quotes must start at the beginning of a field');
      quoted = true;
    } else if (char === ',') { row.push(field); field = ''; }
    else if (char === '\n') { row.push(field.replace(/\r$/, '')); rows.push(row); row = []; field = ''; }
    else field += char;
  }
  if (quoted) throw new Error('CSV has an unterminated quoted field');
  if (field.length || row.length) { row.push(field.replace(/\r$/, '')); rows.push(row); }
  return rows;
}

function spreadsheetSafe(value: string): string {
  return /^[\t\r\n ]*[=+\-@]/.test(value) ? `'${value}` : value;
}

export function previewProductCsv(database: CounterDatabase, text: string): CsvPreview {
  let records: string[][];
  try { records = parseCsv(text); }
  catch (error) { return { valid: false, rows: [], errors: [error instanceof Error ? error.message : 'Invalid CSV'] }; }
  if (records.length === 0) return { valid: false, rows: [], errors: ['CSV is empty'] };
  const headers = records[0]!.map(header => header.trim());
  if (new Set(headers).size !== headers.length) return { valid: false, rows: [], errors: ['CSV has duplicate column headers'] };
  const missing = REQUIRED.filter(header => !headers.includes(header));
  if (missing.length) return { valid: false, rows: [], errors: [`Missing CSV columns: ${missing.join(', ')}`] };
  const extra = headers.filter(header => !(REQUIRED as readonly string[]).includes(header));
  if (extra.length) return { valid: false, rows: [], errors: [`Unknown CSV columns: ${extra.join(', ')}`] };

  const errors: string[] = [];
  const rows: CsvProductRow[] = [];
  const skus = new Set<string>();
  for (const [index, record] of records.slice(1).entries()) {
    if (record.every(value => value.trim() === '') ) continue;
    if (record.length !== headers.length) { errors.push(`Row ${index + 2}: expected ${headers.length} fields, got ${record.length}`); continue; }
    const values = Object.fromEntries(headers.map((header, column) => [header, record[column]?.trim() ?? '']));
    const rowNumber = index + 2;
    const sku = values.sku ?? '';
    const name = spreadsheetSafe((values.name ?? '').trim());
    const pricePaise = Number(values.price_paise);
    const gstRateBp = Number(values.gst_rate_bp);
    const hsnCode = values.hsn_code ?? '';
    const barcode = values.barcode ? values.barcode : null;
    const serialText = (values.serial_tracked ?? '').trim().toLowerCase();
    if (serialText !== 'true' && serialText !== 'false') errors.push(`Row ${rowNumber}: serial_tracked must be true or false`);
    const serialTracked = serialText === 'true';
    const imeisPerUnit = values.imeis_per_unit ? Number(values.imeis_per_unit) as 1 | 2 : null;

    if (!/^[A-Z0-9-]+$/.test(sku) || sku.length < 3 || sku.length > 100) errors.push(`Row ${rowNumber}: invalid SKU`);
    if (skus.has(sku)) errors.push(`Row ${rowNumber}: duplicate SKU ${sku}`);
    skus.add(sku);
    if (!name || name.length > 80) errors.push(`Row ${rowNumber}: name is required and at most 80 characters`);
    if (!Number.isSafeInteger(pricePaise) || pricePaise <= 0) errors.push(`Row ${rowNumber}: price_paise must be positive`);
    if (!Number.isSafeInteger(gstRateBp) || gstRateBp < 0 || gstRateBp > 10000) errors.push(`Row ${rowNumber}: invalid GST rate`);
    if (!/^\d{4,8}$/.test(hsnCode)) errors.push(`Row ${rowNumber}: invalid HSN code`);
    if (serialTracked && imeisPerUnit !== 1 && imeisPerUnit !== 2) errors.push(`Row ${rowNumber}: tracked products need 1 or 2 IMEIs per unit`);
    if (!serialTracked && imeisPerUnit !== null) errors.push(`Row ${rowNumber}: imeis_per_unit requires serial_tracked=true`);
    if (database.prepare('SELECT 1 FROM products WHERE sku = ?').get(sku)) errors.push(`Row ${rowNumber}: SKU ${sku} already exists`);
    if (barcode && database.prepare('SELECT 1 FROM product_barcodes WHERE code = ?').get(barcode)) errors.push(`Row ${rowNumber}: barcode ${barcode} already belongs to another product`);

    rows.push({ sku, name, pricePaise, gstRateBp, hsnCode, barcode, serialTracked, imeisPerUnit });
  }
  if (!rows.length) errors.push('CSV contains no product rows');
  return { valid: errors.length === 0, rows, errors };
}

export function importProductCsv(database: CounterDatabase, actor: Actor, requestId: string, text: string, now = Date.now()) {
  if (!requestId) throw new Error('Import request ID is required');
  const key = `catalog_import:${requestId}`;
  const textHash = Buffer.from(text).toString('base64url');
  const branchForReplay = String(database.prepare('SELECT branch_id FROM devices').get()?.branch_id ?? '');
  const replay = database.prepare('SELECT value FROM sync_state WHERE key = ?').get(key);
  if (replay) {
    const saved = JSON.parse(String(replay.value)) as { branchId: string; textHash: string; imported: number };
    if (saved.branchId !== branchForReplay || saved.textHash !== textHash) throw new Error('This import was already saved with different details');
    return { imported: saved.imported };
  }
  const preview = previewProductCsv(database, text);
  if (!preview.valid) throw new Error('CSV validation failed');

  database.exec('BEGIN IMMEDIATE');
  try {
    const device = database.prepare('SELECT id, branch_id, last_sequence, last_seen_at FROM devices').get();
    if (!device) throw new Error('Counter is not provisioned');
    const branchId = String(device.branch_id);
    if (!can(actor, 'product.edit', branchId, now)) throw new Error('Not authorized to import catalog products');

    const previous = database.prepare('SELECT value FROM sync_state WHERE key = ?').get(key);
    const requestKey = JSON.stringify({ branchId: branchForReplay, textHash, imported: preview.rows.length });
    if (previous) {
      const saved = JSON.parse(String(previous.value)) as { branchId: string; textHash: string; imported: number };
      if (saved.branchId !== branchForReplay || saved.textHash !== textHash) throw new Error('This import was already saved with different details');
      database.exec('COMMIT');
      return { imported: preview.rows.length };
    }

    const createdAt = new Date(now).toISOString();
    for (const row of preview.rows) {
      if (row.barcode && database.prepare('SELECT 1 FROM product_barcodes WHERE code = ?').get(row.barcode)) throw new Error(`Barcode ${row.barcode} already belongs to another product`);
      database.prepare(`INSERT INTO products (sku, name, price_paise, price_version, active, hsn_code, gst_rate_bp, request_id, request_key, serial_tracked, imeis_per_unit)
        VALUES (?, ?, ?, 1, 1, ?, ?, ?, ?, ?, ?)`).run(row.sku, row.name, row.pricePaise, row.hsnCode, row.gstRateBp, requestId, requestKey, row.serialTracked ? 1 : 0, row.imeisPerUnit);
      database.prepare('INSERT INTO inventory (branch_id, sku, quantity, stock_value_paise) VALUES (?, ?, 0, 0)').run(branchId, row.sku);
      if (row.barcode) database.prepare('INSERT INTO product_barcodes (code, sku, created_at) VALUES (?, ?, ?)').run(row.barcode, row.sku, createdAt);
    }
    database.prepare('INSERT INTO sync_state (key, value) VALUES (?, ?)').run(key, requestKey);

    const sequence = Number(device.last_sequence) + 1;
    const operationId = randomUUID();
    database.prepare("INSERT INTO audit_events (id, user_id, action, entity_id, created_at) VALUES (?, ?, 'catalog.imported', ?, ?)")
      .run(randomUUID(), actor.userId, requestId, createdAt);
    database.prepare("INSERT INTO outbox (id, sequence, type, payload, created_at) VALUES (?, ?, 'catalog.imported', ?, ?)")
      .run(operationId, sequence, JSON.stringify({ operationId, type: 'catalog.imported', schemaVersion: 1, deviceId: syncDeviceId(database), branchId, sequence, userId: actor.userId, createdAt, requestId, rows: preview.rows }), createdAt);
    database.prepare('UPDATE devices SET last_sequence = ?, last_seen_at = ? WHERE id = ?').run(sequence, now, String(device.id));
    database.exec('COMMIT');
    return { imported: preview.rows.length };
  } catch (error) {
    if (database.isTransaction) database.exec('ROLLBACK');
    throw error;
  }
}
