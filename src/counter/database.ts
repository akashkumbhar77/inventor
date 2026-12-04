import { CounterDatabase, encryptDatabaseFile, isPlaintextDatabase } from './sqlite.js';

const appendOnly = (table: string) => `
  CREATE TRIGGER ${table}_no_update BEFORE UPDATE ON ${table} BEGIN SELECT RAISE(ABORT, '${table} is append-only'); END;
  CREATE TRIGGER ${table}_no_delete BEFORE DELETE ON ${table} BEGIN SELECT RAISE(ABORT, '${table} is append-only'); END;`;

/** Ordered counter schema migrations. Never edit a released entry; append a new one. Index + 1 = PRAGMA user_version. */
export const MIGRATIONS: readonly (string | ((database: CounterDatabase) => void))[] = [
  `
  CREATE TABLE devices (id TEXT PRIMARY KEY, branch_id TEXT NOT NULL, last_sequence INTEGER NOT NULL DEFAULT 0 CHECK (last_sequence >= 0),
    last_seen_at INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE products (
    sku TEXT PRIMARY KEY, name TEXT NOT NULL,
    price_paise INTEGER NOT NULL CHECK (price_paise >= 0), price_version INTEGER NOT NULL,
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)));
  CREATE TABLE inventory (
    branch_id TEXT NOT NULL, sku TEXT NOT NULL REFERENCES products(sku),
    quantity INTEGER NOT NULL CHECK (quantity >= 0), PRIMARY KEY (branch_id, sku));
  CREATE TABLE sales (
    id TEXT PRIMARY KEY, checkout_id TEXT NOT NULL UNIQUE, request_key TEXT NOT NULL,
    branch_id TEXT NOT NULL, device_id TEXT NOT NULL REFERENCES devices(id), user_id TEXT NOT NULL,
    total_paise INTEGER NOT NULL CHECK (total_paise >= 0), created_at TEXT NOT NULL,
    payment_method TEXT NOT NULL CHECK (payment_method IN ('cash', 'upi', 'card')),
    tendered_paise INTEGER, change_paise INTEGER NOT NULL DEFAULT 0,
    CHECK ((payment_method = 'cash' AND tendered_paise >= total_paise AND change_paise = tendered_paise - total_paise)
        OR (payment_method <> 'cash' AND tendered_paise IS NULL AND change_paise = 0)));
  CREATE TABLE sale_lines (
    sale_id TEXT NOT NULL REFERENCES sales(id), line_no INTEGER NOT NULL, sku TEXT NOT NULL, name TEXT NOT NULL,
    unit_price_paise INTEGER NOT NULL, price_version INTEGER NOT NULL, quantity INTEGER NOT NULL CHECK (quantity > 0),
    PRIMARY KEY (sale_id, line_no));
  CREATE TABLE movements (
    id TEXT PRIMARY KEY, branch_id TEXT NOT NULL, sku TEXT NOT NULL, quantity INTEGER NOT NULL CHECK (quantity <> 0),
    reason TEXT NOT NULL, sale_id TEXT REFERENCES sales(id), created_at TEXT NOT NULL);
  CREATE TABLE users (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, pin_hash TEXT NOT NULL, grants TEXT NOT NULL,
    online_verified_at INTEGER NOT NULL, active INTEGER NOT NULL CHECK (active IN (0, 1)),
    failed_attempts INTEGER NOT NULL DEFAULT 0, locked_until INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE audit_events (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, action TEXT NOT NULL, entity_id TEXT NOT NULL, created_at TEXT NOT NULL);
  CREATE TABLE outbox (
    id TEXT PRIMARY KEY, sequence INTEGER NOT NULL UNIQUE, type TEXT NOT NULL, payload TEXT NOT NULL,
    created_at TEXT NOT NULL, acknowledged_at TEXT);
  ${appendOnly('sales')}${appendOnly('sale_lines')}${appendOnly('movements')}${appendOnly('audit_events')}
  `,
  // 2: GST invoicing (approved 2026-11-28). Catalog prices exclude GST.
  `
  ALTER TABLE devices ADD COLUMN branch_code TEXT CHECK (branch_code GLOB '[A-Z0-9]*' AND length(branch_code) BETWEEN 1 AND 2);
  ALTER TABLE products ADD COLUMN hsn_code TEXT CHECK (hsn_code GLOB '[0-9]*' AND length(hsn_code) BETWEEN 4 AND 8);
  ALTER TABLE products ADD COLUMN gst_rate_bp INTEGER CHECK (gst_rate_bp BETWEEN 0 AND 10000);
  ALTER TABLE sales ADD COLUMN invoice_number TEXT;
  CREATE UNIQUE INDEX sales_invoice_number ON sales (invoice_number) WHERE invoice_number IS NOT NULL;
  ALTER TABLE sale_lines ADD COLUMN hsn_code TEXT;
  ALTER TABLE sale_lines ADD COLUMN gst_rate_bp INTEGER;
  ALTER TABLE sale_lines ADD COLUMN discount_paise INTEGER NOT NULL DEFAULT 0 CHECK (discount_paise >= 0);
  ALTER TABLE sale_lines ADD COLUMN taxable_paise INTEGER;
  ALTER TABLE sale_lines ADD COLUMN cgst_paise INTEGER;
  ALTER TABLE sale_lines ADD COLUMN sgst_paise INTEGER;
  CREATE TABLE invoice_series (
    branch_code TEXT NOT NULL, financial_year TEXT NOT NULL, last_number INTEGER NOT NULL CHECK (last_number > 0),
    PRIMARY KEY (branch_code, financial_year));
  `,
  // 3: customers (WhatsApp number kept only with consent; deletable on request) and test-bill marking.
  `
  CREATE TABLE customers (
    id TEXT PRIMARY KEY, name TEXT,
    mobile TEXT NOT NULL UNIQUE CHECK (length(mobile) = 10 AND mobile GLOB '[6-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]'),
    whatsapp_consent_at TEXT NOT NULL, created_at TEXT NOT NULL);
  -- No foreign key: a customer must stay deletable although sales are append-only. The name snapshot stays for GST records.
  ALTER TABLE sales ADD COLUMN customer_id TEXT;
  ALTER TABLE sales ADD COLUMN customer_name TEXT;
  -- Every counter starts in test mode; bills made in it are permanently marked as test bills.
  ALTER TABLE devices ADD COLUMN test_mode INTEGER NOT NULL DEFAULT 1 CHECK (test_mode IN (0, 1));
  ALTER TABLE sales ADD COLUMN test_bill INTEGER NOT NULL DEFAULT 1 CHECK (test_bill IN (0, 1));
  `,
  // 4: manufacturer barcodes, counter-created products and stock receipts (until the central catalog exists).
  `
  CREATE TABLE product_barcodes (code TEXT PRIMARY KEY, sku TEXT NOT NULL REFERENCES products(sku), created_at TEXT NOT NULL);
  CREATE INDEX product_barcodes_sku ON product_barcodes (sku);
  ALTER TABLE products ADD COLUMN request_id TEXT;
  ALTER TABLE products ADD COLUMN request_key TEXT;
  CREATE UNIQUE INDEX products_request_id ON products (request_id) WHERE request_id IS NOT NULL;
  CREATE TABLE receipts (
    id TEXT PRIMARY KEY, request_key TEXT NOT NULL, branch_id TEXT NOT NULL, user_id TEXT NOT NULL,
    reference TEXT, created_at TEXT NOT NULL);
  ${appendOnly('receipts')}
  ALTER TABLE movements ADD COLUMN receipt_id TEXT;
  `,
  // 5: weighted-average stock value, per-phone IMEI tracking and stock corrections.
  `
  -- Total cost of the units on hand (before GST). NULL = cost never entered for these units.
  ALTER TABLE inventory ADD COLUMN stock_value_paise INTEGER CHECK (stock_value_paise >= 0);
  ALTER TABLE movements ADD COLUMN cost_paise INTEGER;
  ALTER TABLE movements ADD COLUMN adjustment_id TEXT;
  ALTER TABLE sale_lines ADD COLUMN cost_paise INTEGER;
  ALTER TABLE sale_lines ADD COLUMN imeis TEXT;
  ALTER TABLE products ADD COLUMN serial_tracked INTEGER NOT NULL DEFAULT 0 CHECK (serial_tracked IN (0, 1));
  CREATE TABLE serial_units (
    id TEXT PRIMARY KEY, sku TEXT NOT NULL REFERENCES products(sku), branch_id TEXT NOT NULL,
    imei TEXT NOT NULL, imei2 TEXT, status TEXT NOT NULL CHECK (status IN ('in_stock', 'sold', 'removed')),
    receipt_id TEXT, sale_id TEXT, adjustment_id TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE INDEX serial_units_stock ON serial_units (sku, branch_id, status);
  -- Both IMEIs of every phone share one key space, so no IMEI can ever belong to two phones.
  CREATE TABLE serial_codes (code TEXT PRIMARY KEY, unit_id TEXT NOT NULL REFERENCES serial_units(id));
  CREATE TABLE adjustments (
    id TEXT PRIMARY KEY, request_key TEXT NOT NULL, branch_id TEXT NOT NULL, user_id TEXT NOT NULL, sku TEXT NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity <> 0),
    reason TEXT NOT NULL CHECK (reason IN ('damaged', 'lost', 'count_correction', 'wrong_entry', 'other')),
    note TEXT, created_at TEXT NOT NULL,
    CHECK (reason <> 'other' OR length(trim(coalesce(note, ''))) > 0));
  ${appendOnly('adjustments')}
  `,
  // 6: each phone valued at its own purchase cost (confirmed 2026-11-29), IMEIs per phone, and product edits.
  database => {
    database.exec(`
      ALTER TABLE serial_units ADD COLUMN cost_paise INTEGER CHECK (cost_paise >= 0);
      ALTER TABLE products ADD COLUMN imeis_per_unit INTEGER CHECK (imeis_per_unit IN (1, 2));
      CREATE TABLE product_edits (
        id TEXT PRIMARY KEY, request_key TEXT NOT NULL, sku TEXT NOT NULL, user_id TEXT NOT NULL, changes TEXT NOT NULL, created_at TEXT NOT NULL);
      ${appendOnly('product_edits')}
    `);
    // Existing phones get the product's current value shared between them (remainder on the first phone),
    // so stock value still equals the sum of the phones' own costs.
    const groups = database.prepare(`SELECT i.branch_id, i.sku, i.stock_value_paise FROM inventory i JOIN products p ON p.sku = i.sku
      WHERE p.serial_tracked = 1 AND i.stock_value_paise IS NOT NULL`).all();
    const units = database.prepare("SELECT id FROM serial_units WHERE branch_id = ? AND sku = ? AND status = 'in_stock' ORDER BY rowid");
    const setCost = database.prepare('UPDATE serial_units SET cost_paise = ? WHERE id = ?');
    for (const group of groups) {
      const ids = units.all(group.branch_id, group.sku).map(row => String(row.id));
      const value = Number(group.stock_value_paise);
      ids.forEach((unitId, index) => setCost.run(Math.floor(value / ids.length) + (index === 0 ? value % ids.length : 0), unitId));
    }
  },
  // 7: sync state (download cursor; this counter's device ID before it is registered, so a retried connect reuses it).
  `
  CREATE TABLE sync_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `,
  // 8: returns, branch transfers and purchase orders/receipts.
  `
  CREATE TABLE returns (
    id TEXT PRIMARY KEY, request_key TEXT NOT NULL, checkout_id TEXT NOT NULL REFERENCES sales(checkout_id),
    branch_id TEXT NOT NULL, user_id TEXT NOT NULL, created_at TEXT NOT NULL);
  CREATE TABLE return_lines (
    return_id TEXT NOT NULL REFERENCES returns(id), line_no INTEGER NOT NULL,
    sku TEXT NOT NULL, quantity INTEGER NOT NULL CHECK (quantity > 0), resaleable INTEGER NOT NULL CHECK (resaleable IN (0, 1)),
    PRIMARY KEY (return_id, line_no));
  CREATE TABLE transfers (
    id TEXT PRIMARY KEY, request_key TEXT NOT NULL, source_branch_id TEXT NOT NULL,
    destination_branch_id TEXT NOT NULL, sku TEXT NOT NULL, quantity INTEGER NOT NULL CHECK (quantity > 0),
    status TEXT NOT NULL CHECK (status IN ('dispatched', 'received', 'discrepancy')),
    accepted_quantity INTEGER, short_quantity INTEGER, dispatched_at TEXT NOT NULL, received_at TEXT,
    received_by TEXT);
  CREATE TABLE purchase_orders (
    id TEXT PRIMARY KEY, request_key TEXT NOT NULL, branch_id TEXT NOT NULL, supplier_name TEXT NOT NULL,
    reference TEXT, status TEXT NOT NULL CHECK (status IN ('open', 'closed')) DEFAULT 'open', created_at TEXT NOT NULL);
  CREATE TABLE purchase_order_lines (
    purchase_order_id TEXT NOT NULL REFERENCES purchase_orders(id), sku TEXT NOT NULL,
    ordered_quantity INTEGER NOT NULL CHECK (ordered_quantity > 0), unit_cost_paise INTEGER NOT NULL CHECK (unit_cost_paise >= 0),
    PRIMARY KEY (purchase_order_id, sku));
  CREATE TABLE purchase_receipts (
    id TEXT PRIMARY KEY, request_key TEXT NOT NULL, purchase_order_id TEXT NOT NULL REFERENCES purchase_orders(id),
    branch_id TEXT NOT NULL, user_id TEXT NOT NULL, created_at TEXT NOT NULL);
  CREATE TABLE purchase_receipt_lines (
    receipt_id TEXT NOT NULL REFERENCES purchase_receipts(id), line_no INTEGER NOT NULL,
    sku TEXT NOT NULL, quantity INTEGER NOT NULL CHECK (quantity > 0), unit_cost_paise INTEGER NOT NULL CHECK (unit_cost_paise >= 0),
    PRIMARY KEY (receipt_id, line_no));
  ALTER TABLE transfers ADD COLUMN receive_request_id TEXT;
  ALTER TABLE transfers ADD COLUMN receive_request_key TEXT;
  ALTER TABLE movements ADD COLUMN transfer_id TEXT;
  ALTER TABLE movements ADD COLUMN return_id TEXT;
  ${appendOnly('returns')}${appendOnly('return_lines')}${appendOnly('purchase_order_lines')}${appendOnly('purchase_receipts')}${appendOnly('purchase_receipt_lines')}
  `,
];

export interface OpenCounterDatabaseOptions {
  /**
   * Encrypts the database with this key (go-live blocker, 2026-11-28). An existing unencrypted database is
   * encrypted first. Without a key the file is unencrypted: tests and the development seed only.
   */
  key?: Buffer;
  now?: number;
}

/** Opens (creating if needed) the counter database and applies pending migrations, each in its own transaction. */
export function openCounterDatabase(path: string, options: OpenCounterDatabaseOptions = {}): CounterDatabase {
  const now = options.now ?? Date.now();
  if (options.key && path !== ':memory:' && isPlaintextDatabase(path)) encryptDatabaseFile(path, options.key);
  const database = new CounterDatabase(path, { key: options.key });
  try {
    database.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON;');
    const current = Number(database.prepare('PRAGMA user_version').get()?.user_version);
    if (!Number.isSafeInteger(current) || current > MIGRATIONS.length) {
      throw new Error(`Counter database schema ${current} is newer than this app supports; update the app instead of downgrading`);
    }
    for (let version = current; version < MIGRATIONS.length; version++) {
      database.exec('BEGIN IMMEDIATE');
      try {
        const migration = MIGRATIONS[version]!;
        if (typeof migration === 'string') database.exec(migration);
        else migration(database);
        database.exec(`PRAGMA user_version = ${version + 1}`);
        database.exec('COMMIT');
      } catch (error) {
        database.exec('ROLLBACK');
        throw error;
      }
    }
    // Remember the latest clock reading so a clock moved backwards later is detected (see completeSale).
    database.prepare('UPDATE devices SET last_seen_at = MAX(last_seen_at, ?)').run(now);
    return database;
  } catch (error) {
    database.close();
    throw error;
  }
}
