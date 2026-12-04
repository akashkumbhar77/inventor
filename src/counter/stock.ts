import { randomUUID } from 'node:crypto';
import type { CounterDatabase, SqlValue } from './sqlite.js';
import { validateBarcode } from '../domain/barcode.js';
import { can, type Action, type Actor } from '../domain/permissions.js';
import { syncDeviceId } from './provision.js';
import { addUnits, restoreUnits, takeUnits, validateUnits, type PhoneUnit } from './serials.js';
import { addAtAverage, addStock, moveSpecific, removeStock } from './valuation.js';

// Until the central catalog exists, the counter creates products itself (recorded in docs/BUSINESS_DECISIONS.md §7).
// SKUs carry the branch code so two counters can never create the same SKU; the server will merge duplicates by barcode.

export interface NewProduct {
  /** One ID per form submission; a retry returns the same product. */
  requestId: string;
  name: string;
  /** Selling price per unit before GST. */
  pricePaise: number;
  gstRateBp: number;
  hsnCode: string;
  barcode?: string;
  openingQuantity: number;
  /** Purchase cost per unit before GST; required with opening stock. */
  costPaise?: number;
  /** Phones: each unit is tracked by IMEI, so stock arrives only through Receive stock with IMEIs. */
  serialTracked?: boolean;
  /** Required for tracked products: phones have 1 or 2 IMEIs (dual SIM). */
  imeisPerUnit?: 1 | 2;
}

export interface ReceiptLine {
  sku: string;
  quantity: number;
  /** Purchase cost per unit before GST, from the supplier's bill. */
  unitCostPaise: number;
  /** Required for IMEI-tracked products: one entry per phone. */
  units?: readonly PhoneUnit[];
}

export const ADJUSTMENT_REASONS = ['damaged', 'lost', 'count_correction', 'wrong_entry', 'other'] as const;

export interface StockAdjustment {
  requestId: string;
  sku: string;
  /** Units added (positive) or removed (negative). */
  quantity: number;
  reason: (typeof ADJUSTMENT_REASONS)[number];
  note?: string;
  /** Tracked products: IMEIs removed (either IMEI of a phone), or phones removed earlier and now put back. */
  removeImeis?: readonly string[];
  restoreImeis?: readonly string[];
}

export interface StockReceipt {
  requestId: string;
  lines: readonly ReceiptLine[];
  /** Supplier bill number or note. */
  reference?: string;
}

type Row = Record<string, SqlValue>;

function checkBarcode(raw: string): string {
  const result = validateBarcode(raw);
  if ('error' in result) throw new Error(result.error);
  return result.code;
}

/** Runs one stock operation: permission, clock and device checks, the effect, audit and outbox, all in one transaction. */
function operate<T>(database: CounterDatabase, actor: Actor, action: Action, now: number, type: string,
  effect: (device: Row, createdAt: string) => { result: T; entityId: string; payload?: object; replay?: boolean }): T {
  database.exec('BEGIN IMMEDIATE');
  try {
    const devices = database.prepare('SELECT id, branch_id, branch_code, last_sequence, last_seen_at FROM devices').all();
    if (devices.length !== 1) throw new Error('Counter is not provisioned');
    const device = devices[0]!;
    if (!can(actor, action, String(device.branch_id), now)) throw new Error('Only the owner can do this, or the sign-in has expired');
    if (now < Number(device.last_seen_at)) throw new Error('Counter clock is behind its last recorded time; correct the clock and sign in online');
    const createdAt = new Date(now).toISOString();
    const { result, entityId, payload, replay } = effect(device, createdAt);
    if (!replay) {
      const sequence = Number(device.last_sequence) + 1;
      const operationId = randomUUID();
      database.prepare('INSERT INTO audit_events (id, user_id, action, entity_id, created_at) VALUES (?, ?, ?, ?, ?)').run(randomUUID(), actor.userId, type, entityId, createdAt);
      database.prepare('INSERT INTO outbox (id, sequence, type, payload, created_at) VALUES (?, ?, ?, ?, ?)').run(operationId, sequence, type, JSON.stringify({
        operationId, type, schemaVersion: 1, deviceId: syncDeviceId(database), branchId: String(device.branch_id), sequence, userId: actor.userId, createdAt, ...payload,
      }), createdAt);
      database.prepare('UPDATE devices SET last_sequence = ?, last_seen_at = ? WHERE id = ?').run(sequence, now, String(device.id));
    }
    database.exec('COMMIT');
    return result;
  } catch (error) {
    if (database.isTransaction) database.exec('ROLLBACK');
    throw error;
  }
}

/** Owner adds a product, optionally with its box barcode and opening stock. */
export function addProduct(database: CounterDatabase, actor: Actor, product: NewProduct, now = Date.now()): { sku: string } {
  const name = typeof product.name === 'string' ? product.name.trim() : '';
  if (!product.requestId || !name || name.length > 80) throw new Error('Product name is required (up to 80 characters)');
  if (!Number.isSafeInteger(product.pricePaise) || product.pricePaise <= 0) throw new Error('Enter the selling price before GST');
  if (!Number.isSafeInteger(product.gstRateBp) || product.gstRateBp < 0 || product.gstRateBp > 10_000) throw new Error('Enter the GST rate');
  if (!/^\d{4,8}$/.test(product.hsnCode)) throw new Error('HSN code must be 4 to 8 digits');
  if (!Number.isSafeInteger(product.openingQuantity) || product.openingQuantity < 0 || product.openingQuantity > 99_999) throw new Error('Opening quantity must be a whole number');
  const barcode = product.barcode ? checkBarcode(product.barcode) : null;
  const tracked = product.serialTracked === true;
  if (tracked && product.openingQuantity > 0) throw new Error('Phones tracked by IMEI start with no stock; receive them with their IMEIs');
  if (product.openingQuantity > 0 && (!Number.isSafeInteger(product.costPaise) || product.costPaise! < 0)) throw new Error('Enter the purchase cost before GST for the opening stock');
  const costPaise = product.openingQuantity > 0 ? product.costPaise! : null;
  if (tracked && product.imeisPerUnit !== 1 && product.imeisPerUnit !== 2) throw new Error('Choose 1 or 2 IMEIs per phone');
  const imeisPerUnit = tracked ? product.imeisPerUnit! : null;
  const requestKey = JSON.stringify([name, product.pricePaise, product.gstRateBp, product.hsnCode, barcode, product.openingQuantity, costPaise, tracked, imeisPerUnit]);

  return operate(database, actor, 'product.edit', now, 'product.created', (device, createdAt) => {
    const previous = database.prepare('SELECT sku, request_key FROM products WHERE request_id = ?').get(product.requestId);
    if (previous) {
      if (previous.request_key !== requestKey) throw new Error('This product form was already saved with different details');
      return { result: { sku: String(previous.sku) }, entityId: String(previous.sku), replay: true };
    }
    if (device.branch_code === null) throw new Error('Counter has no branch code');
    if (barcode && database.prepare('SELECT 1 FROM product_barcodes WHERE code = ?').get(barcode)) throw new Error('This barcode already belongs to another product');
    if (!can(actor, 'purchase.grn.spot', String(device.branch_id), now) && product.openingQuantity > 0) throw new Error('Not allowed to add opening stock');
    const prefix = `${String(device.branch_code)}-`;
    const last = database.prepare("SELECT max(CAST(substr(sku, ?) AS INTEGER)) AS n FROM products WHERE sku GLOB ? || '[0-9]*'").get(prefix.length + 1, prefix);
    // After a restore (D3) the server may hold product numbers this counter no longer has: never reuse them.
    const floor = database.prepare('SELECT value FROM sync_state WHERE key = ?').get(`sku_floor:${String(device.branch_code)}`);
    const sku = `${prefix}${String(Math.max(Number(last?.n ?? 0), Number(floor?.value ?? 0)) + 1).padStart(6, '0')}`;
    database.prepare('INSERT INTO products (sku, name, price_paise, price_version, active, hsn_code, gst_rate_bp, request_id, request_key, serial_tracked, imeis_per_unit) VALUES (?, ?, ?, 1, 1, ?, ?, ?, ?, ?, ?)')
      .run(sku, name, product.pricePaise, product.hsnCode, product.gstRateBp, product.requestId, requestKey, tracked ? 1 : 0, imeisPerUnit);
    if (barcode) database.prepare('INSERT INTO product_barcodes (code, sku, created_at) VALUES (?, ?, ?)').run(barcode, sku, createdAt);
    if (product.openingQuantity > 0) {
      const cost = addStock(database, String(device.branch_id), sku, product.openingQuantity, costPaise!);
      database.prepare("INSERT INTO movements (id, branch_id, sku, quantity, reason, cost_paise, created_at) VALUES (?, ?, ?, ?, 'opening', ?, ?)")
        .run(randomUUID(), String(device.branch_id), sku, product.openingQuantity, cost, createdAt);
    } else {
      database.prepare('INSERT INTO inventory (branch_id, sku, quantity, stock_value_paise) VALUES (?, ?, 0, 0)').run(String(device.branch_id), sku);
    }
    return {
      result: { sku }, entityId: sku,
      payload: { sku, name, pricePaise: product.pricePaise, gstRateBp: product.gstRateBp, hsnCode: product.hsnCode, barcode, openingQuantity: product.openingQuantity, costPaise, serialTracked: tracked, imeisPerUnit },
    };
  });
}

/** Owner links a box barcode to an existing product. Linking the same pair again is a no-op. */
export function linkBarcode(database: CounterDatabase, actor: Actor, link: { sku: string; barcode: string }, now = Date.now()): void {
  const barcode = checkBarcode(link.barcode);
  operate(database, actor, 'product.edit', now, 'barcode.linked', (_device, createdAt) => {
    const existing = database.prepare('SELECT sku FROM product_barcodes WHERE code = ?').get(barcode);
    if (existing) {
      if (existing.sku !== link.sku) throw new Error('This barcode already belongs to another product');
      return { result: undefined, entityId: link.sku, replay: true };
    }
    if (!database.prepare('SELECT 1 FROM products WHERE sku = ? AND active = 1').get(link.sku)) throw new Error('Product not found');
    database.prepare('INSERT INTO product_barcodes (code, sku, created_at) VALUES (?, ?, ?)').run(barcode, link.sku, createdAt);
    return { result: undefined, entityId: link.sku, payload: { sku: link.sku, barcode } };
  });
}

/** Owner records stock arriving at this branch. A retry with the same request ID returns the same receipt. */
export function receiveStock(database: CounterDatabase, actor: Actor, receipt: StockReceipt, now = Date.now()): { receiptId: string } {
  if (!receipt.requestId) throw new Error('Request ID is required');
  if (!Array.isArray(receipt.lines) || receipt.lines.length === 0 || receipt.lines.length > 200) throw new Error('Add at least one product');
  const skus = new Set<string>();
  const imeis = new Set<string>();
  const lines = receipt.lines.map(line => {
    if (!line?.sku || !Number.isSafeInteger(line.quantity) || line.quantity <= 0 || line.quantity > 99_999) throw new Error('Each quantity must be a positive whole number');
    if (!Number.isSafeInteger(line.unitCostPaise) || line.unitCostPaise < 0) throw new Error('Enter the purchase cost before GST for each product');
    if (skus.has(line.sku)) throw new Error('Each product may appear only once');
    skus.add(line.sku);
    const units = line.units === undefined ? undefined : validateUnits(line.units);
    if (units && units.length !== line.quantity) throw new Error('Quantity must match the number of phones scanned');
    for (const code of units?.flatMap(unit => [unit.imei, unit.imei2 ?? '']).filter(Boolean) ?? []) {
      if (imeis.has(code)) throw new Error(`IMEI ${code} is entered twice`);
      imeis.add(code);
    }
    return { sku: line.sku, quantity: line.quantity, unitCostPaise: line.unitCostPaise, units };
  });
  const reference = receipt.reference?.trim() || null;
  if (reference && reference.length > 60) throw new Error('Reference is too long');
  const requestKey = JSON.stringify([lines.map(line => [line.sku, line.quantity, line.unitCostPaise, line.units ?? null]), reference]);

  return operate(database, actor, 'purchase.grn.spot', now, 'stock.received', (device, createdAt) => {
    const previous = database.prepare('SELECT request_key FROM receipts WHERE id = ?').get(receipt.requestId);
    if (previous) {
      if (previous.request_key !== requestKey) throw new Error('This receipt was already saved with different details');
      return { result: { receiptId: receipt.requestId }, entityId: receipt.requestId, replay: true };
    }
    const branchId = String(device.branch_id);
    database.prepare('INSERT INTO receipts (id, request_key, branch_id, user_id, reference, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(receipt.requestId, requestKey, branchId, actor.userId, reference, createdAt);
    const find = database.prepare('SELECT name, serial_tracked FROM products WHERE sku = ? AND active = 1');
    const move = database.prepare("INSERT INTO movements (id, branch_id, sku, quantity, reason, receipt_id, cost_paise, created_at) VALUES (?, ?, ?, ?, 'receive', ?, ?, ?)");
    for (const line of lines) {
      const product = find.get(line.sku);
      if (!product) throw new Error(`Unknown product ${line.sku}`);
      const tracked = Number(product.serial_tracked) === 1;
      if (tracked && !line.units) throw new Error(`Scan the IMEI of each ${String(product.name)}`);
      if (!tracked && line.units) throw new Error(`${String(product.name)} is not tracked by IMEI`);
      const cost = addStock(database, branchId, line.sku, line.quantity, line.unitCostPaise);
      if (line.units) addUnits(database, branchId, line.sku, line.units, { receiptId: receipt.requestId }, createdAt, line.unitCostPaise);
      move.run(randomUUID(), branchId, line.sku, line.quantity, receipt.requestId, cost, createdAt);
    }
    return { result: { receiptId: receipt.requestId }, entityId: receipt.requestId, payload: { receiptId: receipt.requestId, reference, lines } };
  });
}

/** Owner or manager corrects stock with a reason. A correction is a new ledger entry; nothing is erased. */
export function adjustStock(database: CounterDatabase, actor: Actor, adjustment: StockAdjustment, now = Date.now()): { adjustmentId: string } {
  const { requestId, sku, quantity, reason } = adjustment;
  const note = adjustment.note?.trim() || null;
  if (!requestId || !sku) throw new Error('Choose the product to correct');
  if (!Number.isSafeInteger(quantity) || quantity === 0 || Math.abs(quantity) > 99_999) throw new Error('Enter how many units to add or remove');
  if (!(ADJUSTMENT_REASONS as readonly string[]).includes(reason)) throw new Error('Choose a reason');
  if (reason === 'other' && !note) throw new Error('Add a note explaining the correction');
  if (note && note.length > 200) throw new Error('Note is too long');
  const { removeImeis, restoreImeis } = adjustment;
  for (const list of [removeImeis, restoreImeis]) {
    if (list !== undefined && (!Array.isArray(list) || new Set(list).size !== list.length)) throw new Error('Each IMEI may be listed once');
  }
  const requestKey = JSON.stringify([sku, quantity, reason, note, removeImeis ?? null, restoreImeis ?? null]);

  return operate(database, actor, 'stock.adjust', now, 'stock.adjusted', (device, createdAt) => {
    const previous = database.prepare('SELECT request_key FROM adjustments WHERE id = ?').get(requestId);
    if (previous) {
      if (previous.request_key !== requestKey) throw new Error('This correction was already saved with different details');
      return { result: { adjustmentId: requestId }, entityId: requestId, replay: true };
    }
    const product = database.prepare('SELECT name, serial_tracked FROM products WHERE sku = ?').get(sku);
    if (!product) throw new Error('Product not found');
    const branchId = String(device.branch_id);
    const tracked = Number(product.serial_tracked) === 1;
    if (tracked && quantity < 0 && removeImeis?.length !== -quantity) throw new Error('Scan the IMEI of each phone being removed');
    if (tracked && quantity > 0 && restoreImeis?.length !== quantity) throw new Error('Scan the IMEI of each phone being put back');
    if (!tracked && (removeImeis || restoreImeis)) throw new Error(`${String(product.name)} is not tracked by IMEI`);
    database.prepare('INSERT INTO adjustments (id, request_key, branch_id, user_id, sku, quantity, reason, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(requestId, requestKey, branchId, actor.userId, sku, quantity, reason, note, createdAt);
    let cost: number | null;
    if (tracked && quantity < 0) {
      cost = takeUnits(database, branchId, sku, removeImeis!, 'removed', { adjustmentId: requestId }, createdAt).costPaise;
      moveSpecific(database, branchId, sku, quantity, cost);
    } else if (tracked) {
      cost = restoreUnits(database, branchId, sku, restoreImeis!, requestId, createdAt);
      moveSpecific(database, branchId, sku, quantity, cost);
    } else {
      cost = quantity < 0
        ? removeStock(database, branchId, sku, -quantity, `Only fewer units of ${String(product.name)} are in stock`)
        : addAtAverage(database, branchId, sku, quantity);
    }
    database.prepare("INSERT INTO movements (id, branch_id, sku, quantity, reason, adjustment_id, cost_paise, created_at) VALUES (?, ?, ?, ?, 'adjustment', ?, ?, ?)")
      .run(randomUUID(), branchId, sku, quantity, requestId, cost, createdAt);
    return { result: { adjustmentId: requestId }, entityId: requestId, payload: { adjustmentId: requestId, sku, quantity, reason, note, costPaise: cost, removeImeis: removeImeis ?? null, restoreImeis: restoreImeis ?? null } };
  });
}

/** Owner-only stock value at weighted average cost. Products whose cost was never entered are listed with a null value. */
export function stockValue(database: CounterDatabase, actor: Actor, now = Date.now()) {
  const device = database.prepare('SELECT branch_id FROM devices').get();
  if (!device || !can(actor, 'stock.value', String(device.branch_id), now)) throw new Error('Not authorized to view stock value');
  const items = database.prepare(`SELECT p.sku, p.name, i.quantity, i.stock_value_paise FROM inventory i JOIN products p ON p.sku = i.sku
    WHERE i.branch_id = ? AND i.quantity > 0 ORDER BY p.name`).all(String(device.branch_id)).map(row => ({
    sku: String(row.sku), name: String(row.name), quantity: Number(row.quantity),
    valuePaise: row.stock_value_paise === null ? null : Number(row.stock_value_paise),
  }));
  return { items, totalPaise: items.reduce((sum, item) => sum + (item.valuePaise ?? 0), 0), missingCost: items.filter(item => item.valuePaise === null).length };
}

export interface ProductEdit {
  /** One ID per edit form submission; a retry returns the same result. */
  requestId: string;
  sku: string;
  name: string;
  pricePaise: number;
  gstRateBp: number;
  hsnCode: string;
  serialTracked: boolean;
  imeisPerUnit?: 1 | 2;
  /** The complete list of box barcodes this product should have. */
  barcodes: readonly string[];
  /** Set when this edit applies an owner-app command (D9), so the server can mark the command applied. */
  commandId?: string;
}

/** Owner edits a product. Past bills keep their own snapshot; a price or GST change starts a new price version. */
export function editProduct(database: CounterDatabase, actor: Actor, edit: ProductEdit, now = Date.now()): { sku: string; priceVersion: number } {
  const name = typeof edit.name === 'string' ? edit.name.trim() : '';
  if (!edit.requestId || !edit.sku || !name || name.length > 80) throw new Error('Product name is required (up to 80 characters)');
  if (!Number.isSafeInteger(edit.pricePaise) || edit.pricePaise <= 0) throw new Error('Enter the selling price before GST');
  if (!Number.isSafeInteger(edit.gstRateBp) || edit.gstRateBp < 0 || edit.gstRateBp > 10_000) throw new Error('Enter the GST rate');
  if (!/^\d{4,8}$/.test(edit.hsnCode)) throw new Error('HSN code must be 4 to 8 digits');
  if (edit.serialTracked && edit.imeisPerUnit !== 1 && edit.imeisPerUnit !== 2) throw new Error('Choose 1 or 2 IMEIs per phone');
  if (!Array.isArray(edit.barcodes) || edit.barcodes.length > 10) throw new Error('A product can have up to 10 barcodes');
  const barcodes = [...new Set(edit.barcodes.map(checkBarcode))];
  const imeisPerUnit = edit.serialTracked ? edit.imeisPerUnit! : null;
  const requestKey = JSON.stringify([edit.sku, name, edit.pricePaise, edit.gstRateBp, edit.hsnCode, edit.serialTracked, imeisPerUnit, [...barcodes].sort()]);

  return operate(database, actor, 'product.edit', now, 'product.updated', (_device, createdAt) => {
    const previous = database.prepare('SELECT request_key FROM product_edits WHERE id = ?').get(edit.requestId);
    if (previous) {
      if (previous.request_key !== requestKey) throw new Error('This edit was already saved with different details');
      const version = database.prepare('SELECT price_version FROM products WHERE sku = ?').get(edit.sku);
      return { result: { sku: edit.sku, priceVersion: Number(version?.price_version) }, entityId: edit.sku, replay: true };
    }
    const product = database.prepare('SELECT name, price_paise, gst_rate_bp, hsn_code, serial_tracked, imeis_per_unit, price_version FROM products WHERE sku = ? AND active = 1').get(edit.sku);
    if (!product) throw new Error('Product not found');
    const before = {
      name: String(product.name), pricePaise: Number(product.price_paise), gstRateBp: Number(product.gst_rate_bp), hsnCode: String(product.hsn_code),
      serialTracked: Number(product.serial_tracked) === 1, imeisPerUnit: product.imeis_per_unit === null ? null : Number(product.imeis_per_unit),
    };
    const after = { name, pricePaise: edit.pricePaise, gstRateBp: edit.gstRateBp, hsnCode: edit.hsnCode, serialTracked: edit.serialTracked, imeisPerUnit };
    const hasTransactionHistory = Number(database.prepare(`SELECT
      EXISTS (SELECT 1 FROM movements WHERE sku = ?) OR
      EXISTS (SELECT 1 FROM sale_lines WHERE sku = ?) OR
      EXISTS (SELECT 1 FROM purchase_receipt_lines WHERE sku = ?) AS has_history`).get(edit.sku, edit.sku, edit.sku)!.has_history) === 1;
    if (hasTransactionHistory && (before.hsnCode !== after.hsnCode || before.gstRateBp !== after.gstRateBp || before.serialTracked !== after.serialTracked || before.imeisPerUnit !== after.imeisPerUnit)) {
      throw new Error('SKU, IMEI tracking, HSN and GST rate are locked after transaction history');
    }
    if (before.serialTracked !== after.serialTracked || before.imeisPerUnit !== after.imeisPerUnit) {
      // Switching tracking only at zero stock keeps the two costing methods from mixing on one product.
      const stock = database.prepare('SELECT coalesce(sum(quantity), 0) AS n FROM inventory WHERE sku = ?').get(edit.sku)!.n;
      const phones = database.prepare("SELECT COUNT(*) AS n FROM serial_units WHERE sku = ? AND status = 'in_stock'").get(edit.sku)!.n;
      if (Number(stock) !== 0 || Number(phones) !== 0) throw new Error('IMEI tracking can only be changed when the product has no stock');
    }
    const current = database.prepare('SELECT code FROM product_barcodes WHERE sku = ?').all(edit.sku).map(row => String(row.code));
    const removed = current.filter(code => !barcodes.includes(code));
    const added = barcodes.filter(code => !current.includes(code));
    for (const code of added) {
      if (database.prepare('SELECT 1 FROM product_barcodes WHERE code = ?').get(code)) throw new Error(`Barcode ${code} already belongs to another product`);
    }
    const changes: Record<string, { from: unknown; to: unknown }> = {};
    for (const key of Object.keys(after) as (keyof typeof after)[]) {
      if (before[key] !== after[key]) changes[key] = { from: before[key], to: after[key] };
    }
    if (removed.length || added.length) changes.barcodes = { from: current, to: barcodes };
    const priceVersion = Number(product.price_version) + (changes.pricePaise || changes.gstRateBp ? 1 : 0);
    database.prepare('UPDATE products SET name = ?, price_paise = ?, gst_rate_bp = ?, hsn_code = ?, serial_tracked = ?, imeis_per_unit = ?, price_version = ? WHERE sku = ?')
      .run(name, edit.pricePaise, edit.gstRateBp, edit.hsnCode, edit.serialTracked ? 1 : 0, imeisPerUnit, priceVersion, edit.sku);
    const unlink = database.prepare('DELETE FROM product_barcodes WHERE code = ?');
    const link = database.prepare('INSERT INTO product_barcodes (code, sku, created_at) VALUES (?, ?, ?)');
    for (const code of removed) unlink.run(code);
    for (const code of added) link.run(code, edit.sku, createdAt);
    database.prepare('INSERT INTO product_edits (id, request_key, sku, user_id, changes, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(edit.requestId, requestKey, edit.sku, actor.userId, JSON.stringify(changes), createdAt);
    return { result: { sku: edit.sku, priceVersion }, entityId: edit.sku, payload: { sku: edit.sku, ...after, barcodes, priceVersion, changes, ...(edit.commandId ? { commandId: edit.commandId } : {}) } };
  });
}
