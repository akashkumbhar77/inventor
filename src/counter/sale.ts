import { randomUUID } from 'node:crypto';
import type { CounterDatabase } from './sqlite.js';
import { financialYear, gstLine, invoiceNumber } from '../domain/gst.js';
import { looksLikeImei } from '../domain/barcode.js';
import { can, maxDiscountBasisPoints, type Actor } from '../domain/permissions.js';
import { syncDeviceId } from './provision.js';
import { takeUnits } from './serials.js';
import { moveSpecific, removeStock } from './valuation.js';

export interface SaleLineRequest {
  sku: string;
  quantity: number;
  /** Rupee discount on the whole line, in paise, before GST. */
  discountPaise?: number;
  /** For IMEI-tracked products (phones): one IMEI (either of a dual-SIM pair) per unit sold. */
  imeis?: readonly string[];
  /** The price version the screen showed; a sale is refused if the price changed since. Never a price itself. */
  priceVersion?: number;
}

/** Confirmed 2026-11-28: one method per bill. UPI and card are confirmed manually by the cashier, not verified. */
export type Payment = { method: 'cash'; tenderedPaise: number } | { method: 'upi' | 'card' };

/** Optional customer details. The mobile is stored only when the customer agrees to WhatsApp bills. */
export interface CustomerInput {
  name?: string;
  mobile?: string;
  whatsappConsent?: boolean;
}

export const isIndianMobile = (value: unknown): value is string => typeof value === 'string' && /^[6-9]\d{9}$/.test(value);

/** What the counter UI may send. Prices are never accepted from the UI; they come from the local catalog. */
export interface SaleRequest {
  checkoutId: string;
  branchId: string;
  lines: readonly SaleLineRequest[];
  payment: Payment;
  customer?: CustomerInput;
}

export interface SaleResult {
  saleId: string;
  invoiceNumber: string;
  /** Payable amount including GST. */
  totalPaise: number;
  changePaise: number;
}

const MAX_LINES = 200;
const nonEmpty = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;

function validate(request: SaleRequest): void {
  if (!nonEmpty(request.checkoutId) || !nonEmpty(request.branchId)) throw new Error('Checkout and branch are required');
  if (!Array.isArray(request.lines) || request.lines.length === 0 || request.lines.length > MAX_LINES) throw new Error(`A sale needs 1 to ${MAX_LINES} lines`);
  const skus = new Set<string>();
  for (const line of request.lines) {
    if (!nonEmpty(line?.sku)) throw new Error('Each line needs a SKU');
    if (!Number.isSafeInteger(line.quantity) || line.quantity <= 0) throw new Error('Quantity must be a positive whole number');
    if (line.discountPaise !== undefined && (!Number.isSafeInteger(line.discountPaise) || line.discountPaise < 0)) throw new Error('Discount must be a whole number of paise');
    if (line.imeis !== undefined) {
      if (!Array.isArray(line.imeis) || line.imeis.length !== line.quantity) throw new Error('Scan one IMEI for each phone sold');
      if (!line.imeis.every(looksLikeImei)) throw new Error('Each IMEI must be a valid 15-digit IMEI');
    }
    if (skus.has(line.sku)) throw new Error('Each SKU may appear only once per sale');
    skus.add(line.sku);
  }
  const customer = request.customer;
  if (customer !== undefined) {
    if (customer.name !== undefined && (typeof customer.name !== 'string' || customer.name.trim().length > 80)) throw new Error('Customer name is too long');
    if (customer.mobile !== undefined && !isIndianMobile(customer.mobile)) throw new Error('Mobile number must be 10 digits starting with 6, 7, 8 or 9');
    if (customer.whatsappConsent === true && customer.mobile === undefined) throw new Error('Enter the mobile number to save it for WhatsApp');
  }
  const payment: unknown = request.payment;
  if (typeof payment !== 'object' || payment === null) throw new Error('Payment is required');
  const { method, tenderedPaise } = payment as { method?: unknown; tenderedPaise?: unknown };
  if (method === 'cash') {
    if (!Number.isSafeInteger(tenderedPaise) || (tenderedPaise as number) < 0) throw new Error('Enter the cash received');
  } else if (method === 'upi' || method === 'card') {
    if (tenderedPaise !== undefined) throw new Error('Cash received applies only to cash payments');
  } else {
    throw new Error('Payment method must be cash, UPI or card');
  }
}

/**
 * Atomically records a sale: sale + line snapshots, stock deductions, movements, audit event and sync outbox entry.
 * Retrying with the same checkout ID and contents returns the original sale without a second effect.
 */
export function completeSale(database: CounterDatabase, actor: Actor, request: SaleRequest, now = Date.now()): SaleResult {
  validate(request);
  if (!can(actor, 'sale.create', request.branchId, now)) throw new Error('Not authorized to sell at this branch, or the sign-in has expired');
  if (request.lines.some(line => (line.discountPaise ?? 0) > 0) && !can(actor, 'sale.discount', request.branchId, now)) throw new Error('Not authorized to give discounts');
  const discountLimitBp = Math.max(0, ...actor.grants
    .filter(grant => grant.branchId === request.branchId)
    .map(grant => maxDiscountBasisPoints(grant.role)));

  const { payment } = request;
  const tenderedPaise = payment.method === 'cash' ? payment.tenderedPaise : null;
  const customerName = request.customer?.name?.trim() || null;
  const consentedMobile = request.customer?.whatsappConsent === true ? request.customer.mobile! : null;
  const requestKey = JSON.stringify([request.branchId, actor.userId, request.lines.map(line => [line.sku, line.quantity, line.discountPaise ?? 0, line.imeis ?? null]), payment.method, tenderedPaise, customerName, consentedMobile]);
  const createdAt = new Date(now).toISOString();
  database.exec('BEGIN IMMEDIATE');
  try {
    const devices = database.prepare('SELECT id, branch_id, branch_code, last_sequence, last_seen_at, test_mode FROM devices').all();
    if (devices.length !== 1) throw new Error('Counter is not provisioned');
    const device = devices[0]!;
    if (device.branch_id !== request.branchId) throw new Error('This counter is not registered to that branch');
    // shortcut: only catches rollback below the last recorded reading; a rollback while closed before any sale slips through until server-time checks on sync.
    if (now < Number(device.last_seen_at)) throw new Error('Counter clock is behind its last recorded time; correct the clock and sign in online');

    const previous = database.prepare('SELECT id, request_key, invoice_number, total_paise, change_paise FROM sales WHERE checkout_id = ?').get(request.checkoutId);
    if (previous) {
      if (previous.request_key !== requestKey) throw new Error('Conflicting checkout ID');
      database.exec('COMMIT');
      return { saleId: String(previous.id), invoiceNumber: String(previous.invoice_number), totalPaise: Number(previous.total_paise), changePaise: Number(previous.change_paise) };
    }

    if (device.branch_code === null) throw new Error('Counter has no invoice series; provision the branch code');
    const saleId = randomUUID();
    const operationId = randomUUID();
    const sequence = Number(device.last_sequence) + 1;
    const findProduct = database.prepare('SELECT name, price_paise, price_version, hsn_code, gst_rate_bp, serial_tracked FROM products WHERE sku = ? AND active = 1');
    const lines = request.lines.map((line, index) => {
      const product = findProduct.get(line.sku);
      if (!product) throw new Error(`Unknown or inactive product ${line.sku}`);
      // HSN required until the accountant confirms whether retail (B2C) invoices may omit it.
      if (product.gst_rate_bp === null || product.hsn_code === null) throw new Error(`Product ${line.sku} has no GST rate or HSN code set`);
      const unitPricePaise = Number(product.price_paise);
      const gstRateBp = Number(product.gst_rate_bp);
      const grossPaise = unitPricePaise * line.quantity;
      const maximumDiscountPaise = Number(BigInt(grossPaise) * BigInt(discountLimitBp) / 10_000n);
      if ((line.discountPaise ?? 0) > maximumDiscountPaise) throw new Error('Discount exceeds role limit');
      const tax = gstLine({ ratePaise: unitPricePaise, quantity: line.quantity, discountPaise: line.discountPaise ?? 0, gstRateBp });
      if (line.priceVersion !== undefined && line.priceVersion !== Number(product.price_version)) {
        throw new Error(`The price of ${String(product.name)} has changed; check the bill`);
      }
      const tracked = Number(product.serial_tracked) === 1;
      if (tracked && !line.imeis) throw new Error(`Scan the IMEI of each ${String(product.name)}`);
      if (!tracked && line.imeis) throw new Error(`${String(product.name)} is not tracked by IMEI`);
      // Phones carry their own cost; everything else uses the weighted average.
      let costPaise: number | null = null;
      let phones: { imei: string; imei2?: string }[] | null = null;
      if (tracked) {
        const taken = takeUnits(database, request.branchId, line.sku, line.imeis!, 'sold', { saleId }, createdAt);
        ({ phones, costPaise } = taken);
        moveSpecific(database, request.branchId, line.sku, -line.quantity, costPaise);
      } else {
        costPaise = removeStock(database, request.branchId, line.sku, line.quantity, `Insufficient stock for ${line.sku}`);
      }
      return {
        costPaise, phones,
        lineNo: index + 1, sku: line.sku, name: String(product.name), quantity: line.quantity,
        unitPricePaise, priceVersion: Number(product.price_version),
        hsnCode: String(product.hsn_code), gstRateBp, discountPaise: line.discountPaise ?? 0, ...tax,
      };
    });
    const totalPaise = lines.reduce((sum, line) => sum + line.amountPaise, 0);
    if (!Number.isSafeInteger(totalPaise)) throw new Error('Sale total is out of range');
    if (tenderedPaise !== null && tenderedPaise < totalPaise) throw new Error('Cash received is less than the total');
    const changePaise = tenderedPaise === null ? 0 : tenderedPaise - totalPaise;
    const branchCode = String(device.branch_code);
    const series = database.prepare(`INSERT INTO invoice_series (branch_code, financial_year, last_number) VALUES (?, ?, 1)
      ON CONFLICT DO UPDATE SET last_number = last_number + 1 RETURNING last_number`);
    const issued = series.get(branchCode, financialYear(now))!;
    const invoice = invoiceNumber(branchCode, now, Number(issued.last_number));
    const customerId = consentedMobile === null ? null : String(database.prepare(`
      INSERT INTO customers (id, name, mobile, whatsapp_consent_at, created_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (mobile) DO UPDATE SET name = coalesce(excluded.name, name), whatsapp_consent_at = excluded.whatsapp_consent_at
      RETURNING id`).get(randomUUID(), customerName, consentedMobile, createdAt, createdAt)!.id);
    const testBill = Number(device.test_mode) === 1 ? 1 : 0;

    database.prepare(`INSERT INTO sales (id, checkout_id, request_key, branch_id, device_id, user_id, total_paise, created_at, payment_method, tendered_paise, change_paise, invoice_number, customer_id, customer_name, test_bill)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(saleId, request.checkoutId, requestKey, request.branchId, String(device.id), actor.userId, totalPaise, createdAt, payment.method, tenderedPaise, changePaise, invoice, customerId, customerName, testBill);
    const insertLine = database.prepare(`INSERT INTO sale_lines (sale_id, line_no, sku, name, unit_price_paise, price_version, quantity,
      hsn_code, gst_rate_bp, discount_paise, taxable_paise, cgst_paise, sgst_paise, cost_paise, imeis) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const insertMovement = database.prepare("INSERT INTO movements (id, branch_id, sku, quantity, reason, sale_id, cost_paise, created_at) VALUES (?, ?, ?, ?, 'sale', ?, ?, ?)");
    for (const line of lines) {
      insertLine.run(saleId, line.lineNo, line.sku, line.name, line.unitPricePaise, line.priceVersion, line.quantity,
        line.hsnCode, line.gstRateBp, line.discountPaise, line.taxablePaise, line.cgstPaise, line.sgstPaise, line.costPaise, line.phones && JSON.stringify(line.phones));
      insertMovement.run(randomUUID(), request.branchId, line.sku, -line.quantity, saleId, line.costPaise, createdAt);
    }
    database.prepare("INSERT INTO audit_events (id, user_id, action, entity_id, created_at) VALUES (?, ?, 'sale.create', ?, ?)")
      .run(randomUUID(), actor.userId, saleId, createdAt);
    const payload = {
      operationId, type: 'sale.completed', schemaVersion: 1, deviceId: syncDeviceId(database), branchId: request.branchId, sequence,
      saleId, invoiceNumber: invoice, checkoutId: request.checkoutId, userId: actor.userId, lines, totalPaise, createdAt,
      testBill: testBill === 1,
      customer: customerId === null ? (customerName === null ? null : { name: customerName }) : { id: customerId, name: customerName, mobile: consentedMobile },
      payment: { method: payment.method, tenderedPaise, changePaise, confirmedBy: payment.method === 'cash' ? 'cash_counted' : 'cashier_manual' },
    };
    database.prepare("INSERT INTO outbox (id, sequence, type, payload, created_at) VALUES (?, ?, 'sale.completed', ?, ?)")
      .run(operationId, sequence, JSON.stringify(payload), createdAt);
    database.prepare('UPDATE devices SET last_sequence = ?, last_seen_at = ? WHERE id = ?').run(sequence, now, String(device.id));
    database.exec('COMMIT');
    return { saleId, invoiceNumber: invoice, totalPaise, changePaise };
  } catch (error) {
    if (database.isTransaction) {
      try {
        database.exec('ROLLBACK');
      } catch (rollbackError) {
        try {
          database.close();
        } catch (closeError) {
          throw new AggregateError([error, rollbackError, closeError], 'Transaction, rollback and connection close failed');
        }
        throw new AggregateError([error, rollbackError], 'Transaction and rollback failed');
      }
    }
    throw error;
  }
}
