import { z } from 'zod';
import type { SqlRunner } from './sync.js';

/**
 * Business effects of each counter operation type, inside the caller's transaction. The counter already committed each
 * fact, so nothing here refuses one: a fact that does not fit the central records is applied as far as it safely can be
 * and returned as an anomaly for reconciliation (D1). Inserts that could collide use ON CONFLICT so a flag never
 * becomes a database error that would block the queue.
 */
export interface Anomaly {
  cause: string;
  detail: string;
}
export interface ApplyContext {
  tx: SqlRunner;
  operationId: string;
  branchId: string;
  deviceId: string;
  anomalies: Anomaly[];
}

const id = z.string().min(1).max(100);
const paise = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const quantity = z.number().int().positive().max(2 ** 31 - 1);
const imei = z.string().regex(/^\d{15}$/);
const phone = z.strictObject({ imei, imei2: imei.optional() });
const common = { userId: id, createdAt: z.iso.datetime() };
const productFields = {
  sku: id, name: z.string().min(1).max(200), pricePaise: paise, gstRateBp: z.number().int().min(0).max(10_000), hsnCode: z.string().max(8),
  serialTracked: z.boolean(), imeisPerUnit: z.union([z.literal(1), z.literal(2)]).nullable(),
};

export const schemas = {
  'sale.completed': z.looseObject({
    ...common, saleId: id, invoiceNumber: z.string().min(1).max(40), checkoutId: id, testBill: z.boolean(), totalPaise: paise,
    payment: z.looseObject({ method: z.enum(['cash', 'upi', 'card']), tenderedPaise: paise.nullable(), changePaise: paise }),
    lines: z.array(z.looseObject({
      lineNo: z.number().int().positive(), sku: id, name: z.string().min(1).max(200), quantity,
      unitPricePaise: paise, priceVersion: z.number().int().positive(), hsnCode: z.string().max(8), gstRateBp: z.number().int().min(0).max(10_000),
      discountPaise: paise, taxablePaise: paise, cgstPaise: paise, sgstPaise: paise, amountPaise: paise, costPaise: paise.nullable(),
      phones: z.array(phone).nullable(),
    })).min(1).max(200),
  }).refine(sale => sale.lines.reduce((sum, line) => sum + line.amountPaise, 0) === sale.totalPaise, 'Sale total does not match its lines'),
  'product.created': z.looseObject({ ...common, ...productFields, barcode: z.string().min(1).max(64).nullable(), openingQuantity: z.number().int().min(0).max(99_999), costPaise: paise.nullable() }),
  'barcode.linked': z.looseObject({ ...common, sku: id, barcode: z.string().min(1).max(64) }),
  'sale.returned': z.looseObject({
    ...common, returnId: id, checkoutId: id,
    lines: z.array(z.looseObject({ sku: id, quantity, resaleable: z.boolean() })).min(1).max(200),
  }),
  'transfer.dispatched': z.looseObject({ ...common, transferId: id, destinationBranchId: z.enum(['branch-a', 'branch-b']), sku: id, quantity }),
  'transfer.received': z.looseObject({ ...common, transferId: id, sku: id, acceptedQuantity: z.number().int().min(0).max(2 ** 31 - 1), shortQuantity: z.number().int().min(0).max(2 ** 31 - 1) }),
  'purchase_order.created': z.looseObject({
    ...common, purchaseOrderId: id, supplierName: z.string().min(1).max(120), reference: z.string().max(60).nullable(),
    lines: z.array(z.looseObject({ sku: id, orderedQuantity: quantity, unitCostPaise: paise })).min(1).max(200).refine(lines => new Set(lines.map(line => line.sku)).size === lines.length, 'Purchase order lines must contain unique SKUs'),
  }),
  'purchase.received': z.looseObject({
    ...common, receiptId: id, purchaseOrderId: id,
    lines: z.array(z.looseObject({ sku: id, quantity, unitCostPaise: paise })).min(1).max(200).refine(lines => new Set(lines.map(line => line.sku)).size === lines.length, 'Purchase receipt lines must contain unique SKUs'),
  }),
  'catalog.imported': z.looseObject({
    ...common, requestId: id,
    rows: z.array(z.looseObject({ sku: id, name: z.string().min(1).max(80), pricePaise: paise, gstRateBp: z.number().int().min(0).max(10_000), hsnCode: z.string().max(8), barcode: z.string().nullable(), serialTracked: z.boolean(), imeisPerUnit: z.union([z.literal(1), z.literal(2)]).nullable() })).min(1).max(10_000),
  }),
  'stock.received': z.looseObject({
    ...common, receiptId: id, reference: z.string().max(60).nullable(),
    lines: z.array(z.looseObject({ sku: id, quantity, unitCostPaise: paise, units: z.array(phone).optional() })).min(1).max(200),
  }),
  'stock.adjusted': z.looseObject({
    ...common, adjustmentId: id, sku: id, quantity: z.number().int().min(-99_999).max(99_999).refine(value => value !== 0), reason: z.string().min(1).max(40),
    note: z.string().max(200).nullable(), costPaise: z.number().int().max(Number.MAX_SAFE_INTEGER).nullable(), removeImeis: z.array(imei).nullable(), restoreImeis: z.array(imei).nullable(),
  }),
  'product.updated': z.looseObject({
    ...common, ...productFields, barcodes: z.array(z.string().min(1).max(64)).max(10), priceVersion: z.number().int().positive(), changes: z.record(z.string(), z.unknown()),
    /** Present when the edit applied an owner-app command (D9). */
    commandId: z.guid().optional(),
  }),
  /** The counter could not apply an owner-app command (unknown or inactive product, failed validation). */
  'command.rejected': z.looseObject({ ...common, commandId: z.guid(), reason: z.string().min(1).max(300) }),
};
export type OperationType = keyof typeof schemas;
export const isSupportedType = (type: string): type is OperationType => Object.hasOwn(schemas, type);

type Product = { price_version: number; serial_tracked: boolean };
async function findProduct(context: ApplyContext, sku: string): Promise<Product | undefined> {
  const [product] = (await context.tx.query<Product>('SELECT price_version, serial_tracked FROM product WHERE branch_id = $1 AND sku = $2', [context.branchId, sku])).rows;
  if (!product) context.anomalies.push({ cause: 'unknown_product', detail: `Product ${sku} was never created on the server for ${context.branchId}` });
  return product;
}

/** Appends a movement and moves the balance with it; a balance going below zero is flagged, never refused. */
async function move(context: ApplyContext, sku: string, quantityDelta: number, reason: string, costPaise: number | null, createdAt: string): Promise<void> {
  await context.tx.query('INSERT INTO inventory_movement (branch_id, sku, quantity, reason, cost_paise, operation_id, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)',
    [context.branchId, sku, quantityDelta, reason, costPaise, context.operationId, createdAt]);
  const [balance] = (await context.tx.query<{ quantity: number }>(`INSERT INTO inventory_balance (branch_id, sku, quantity) VALUES ($1, $2, $3)
    ON CONFLICT (branch_id, sku) DO UPDATE SET quantity = inventory_balance.quantity + excluded.quantity RETURNING quantity`, [context.branchId, sku, quantityDelta])).rows;
  if (balance!.quantity < 0) context.anomalies.push({ cause: 'negative_stock', detail: `${sku} would be at ${balance!.quantity} on the server` });
}

/** Moves phones between statuses, found by either IMEI at this branch. A phone not in the expected status is flagged. */
async function setPhones(context: ApplyContext, codes: string[], from: string, to: string, createdAt: string): Promise<void> {
  for (const code of codes) {
    const updated = await context.tx.query(`UPDATE serial_unit SET status = $4, updated_at = $5 WHERE (imei = $1 OR imei2 = $1) AND branch_id = $2 AND status = $3 RETURNING imei`,
      [code, context.branchId, from, to, createdAt]);
    if (updated.rows.length === 0) context.anomalies.push({ cause: 'phone_status_mismatch', detail: `IMEI ${code} was not ${from.replace('_', ' ')} at ${context.branchId} on the server` });
  }
}

async function addPhones(context: ApplyContext, sku: string, units: z.infer<typeof phone>[], createdAt: string): Promise<void> {
  for (const unit of units) {
    const inserted = await context.tx.query(`INSERT INTO serial_unit (imei, imei2, branch_id, sku, status, updated_at) VALUES ($1, $2, $3, $4, 'in_stock', $5)
      ON CONFLICT DO NOTHING RETURNING imei`, [unit.imei, unit.imei2 ?? null, context.branchId, sku, createdAt]);
    if (inserted.rows.length === 0) context.anomalies.push({ cause: 'duplicate_imei', detail: `IMEI ${unit.imei}${unit.imei2 ? `/${unit.imei2}` : ''} is already on record` });
  }
}

/** Links barcodes; one already used by another product at this branch is flagged and left where it is. */
async function linkBarcodes(context: ApplyContext, sku: string, codes: string[], createdAt: string): Promise<void> {
  for (const code of codes) {
    const [owner] = (await context.tx.query<{ sku: string }>(`INSERT INTO product_barcode (branch_id, code, sku, linked_at) VALUES ($1, $2, $3, $4)
      ON CONFLICT (branch_id, code) DO UPDATE SET code = excluded.code RETURNING sku`, [context.branchId, code, sku, createdAt])).rows;
    if (owner!.sku !== sku) context.anomalies.push({ cause: 'barcode_conflict', detail: `Barcode ${code} already belongs to ${owner!.sku} at ${context.branchId}` });
  }
}

type Fields<T extends OperationType> = z.infer<(typeof schemas)[T]>;

async function recordVersion(context: ApplyContext, product: Fields<'product.created'> | Fields<'product.updated'>, priceVersion: number, changes: unknown): Promise<void> {
  await context.tx.query(`INSERT INTO product_version (operation_id, branch_id, sku, price_version, name, price_paise, gst_rate_bp, hsn_code, serial_tracked, imeis_per_unit, changes, created_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
  [context.operationId, context.branchId, product.sku, priceVersion, product.name, product.pricePaise, product.gstRateBp, product.hsnCode, product.serialTracked, product.imeisPerUnit,
    changes === null ? null : JSON.stringify(changes), product.createdAt]);
}

export const appliers: { [T in OperationType]: (context: ApplyContext, operation: Fields<T>) => Promise<void> } = {
  async 'sale.completed'(context, sale) {
    const { tx } = context;
    // A reused invoice number is recorded and flagged (D1); test bills reuse numbers after the go-live wipe (D4).
    const reused = (await tx.query('SELECT 1 FROM sale WHERE branch_id = $1 AND invoice_number = $2 AND test_bill = $3 LIMIT 1', [context.branchId, sale.invoiceNumber, sale.testBill])).rows.length > 0;
    if (reused) context.anomalies.push({ cause: 'invoice_number_reused', detail: `Invoice ${sale.invoiceNumber} was already received for this branch` });
    const inserted = await tx.query(`INSERT INTO sale (id, operation_id, branch_id, device_id, user_id, checkout_id, invoice_number, total_paise, payment_method, tendered_paise, change_paise, test_bill, created_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) ON CONFLICT DO NOTHING RETURNING id`,
    [sale.saleId, context.operationId, context.branchId, context.deviceId, sale.userId, sale.checkoutId, sale.invoiceNumber, sale.totalPaise,
      sale.payment.method, sale.payment.tenderedPaise, sale.payment.changePaise, sale.testBill, sale.createdAt]);
    if (inserted.rows.length === 0) {
      context.anomalies.push({ cause: 'duplicate_document', detail: `Sale ${sale.saleId} is already on record under another operation` });
      return;
    }
    for (const line of sale.lines) {
      // Customer details are deliberately not stored centrally until the DPDP review (D6).
      await tx.query(`INSERT INTO sale_line (sale_id, line_no, sku, name, quantity, unit_price_paise, price_version, hsn_code, gst_rate_bp, discount_paise,
        taxable_paise, cgst_paise, sgst_paise, amount_paise, cost_paise, phones) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
      [sale.saleId, line.lineNo, line.sku, line.name, line.quantity, line.unitPricePaise, line.priceVersion, line.hsnCode, line.gstRateBp, line.discountPaise,
        line.taxablePaise, line.cgstPaise, line.sgstPaise, line.amountPaise, line.costPaise, line.phones === null ? null : JSON.stringify(line.phones)]);
      const product = await findProduct(context, line.sku);
      if (product && product.price_version !== line.priceVersion) {
        context.anomalies.push({ cause: 'price_version_mismatch', detail: `${line.sku} sold at price version ${line.priceVersion}; the server has version ${product.price_version}` });
      }
      await move(context, line.sku, -line.quantity, 'sale', line.costPaise, sale.createdAt);
      if (line.phones) await setPhones(context, line.phones.map(unit => unit.imei), 'in_stock', 'sold', sale.createdAt);
    }
  },

  async 'product.created'(context, product) {
    const created = await context.tx.query(`INSERT INTO product (branch_id, sku, name, price_paise, gst_rate_bp, hsn_code, price_version, serial_tracked, imeis_per_unit, created_at, updated_at)
      VALUES ($1, $2, $3, $4, $5, $6, 1, $7, $8, $9, $9) ON CONFLICT DO NOTHING RETURNING sku`,
    [context.branchId, product.sku, product.name, product.pricePaise, product.gstRateBp, product.hsnCode, product.serialTracked, product.imeisPerUnit, product.createdAt]);
    if (created.rows.length === 0) context.anomalies.push({ cause: 'duplicate_product', detail: `Product ${product.sku} already exists at ${context.branchId}` });
    await recordVersion(context, product, 1, null);
    if (product.barcode) await linkBarcodes(context, product.sku, [product.barcode], product.createdAt);
    if (product.openingQuantity > 0) await move(context, product.sku, product.openingQuantity, 'opening', product.costPaise, product.createdAt);
    else await context.tx.query('INSERT INTO inventory_balance (branch_id, sku, quantity) VALUES ($1, $2, 0) ON CONFLICT DO NOTHING', [context.branchId, product.sku]);
  },

  async 'barcode.linked'(context, link) {
    await findProduct(context, link.sku);
    await linkBarcodes(context, link.sku, [link.barcode], link.createdAt);
  },

  async 'sale.returned'(context, returned) {
    const sale = await context.tx.query<{ id: string }>('SELECT id FROM sale WHERE checkout_id = $1 AND branch_id = $2 LIMIT 1', [returned.checkoutId, context.branchId]);
    if (sale.rows.length === 0) {
      context.anomalies.push({ cause: 'unknown_sale_return', detail: `Return ${returned.returnId} references unknown checkout ${returned.checkoutId} at ${context.branchId}` });
      return;
    }
    const requestedBySku = new Map<string, number>();
    for (const line of returned.lines) {
      const saleLine = await context.tx.query<{ quantity: number }>('SELECT quantity FROM sale_line WHERE sale_id = $1 AND sku = $2', [sale.rows[0]!.id, line.sku]);
      if (saleLine.rows.length === 0) {
        context.anomalies.push({ cause: 'unknown_return_line', detail: `${line.sku} is not on checkout ${returned.checkoutId}` });
        return;
      }
      const already = await context.tx.query<{ quantity: number }>(`SELECT coalesce(sum(srl.quantity), 0)::int AS quantity
        FROM sale_return sr JOIN sale_return_line srl ON srl.return_id = sr.id
        WHERE sr.checkout_id = $1 AND srl.sku = $2`, [returned.checkoutId, line.sku]);
      const priorInPayload = requestedBySku.get(line.sku) ?? 0;
      if (line.quantity > saleLine.rows[0]!.quantity - already.rows[0]!.quantity - priorInPayload) {
        context.anomalies.push({ cause: 'return_over_quantity', detail: `${line.sku} exceeds remaining quantity on checkout ${returned.checkoutId}` });
        return;
      }
      requestedBySku.set(line.sku, priorInPayload + line.quantity);
    }
    const inserted = await context.tx.query(`INSERT INTO sale_return (id, operation_id, checkout_id, branch_id, user_id, created_at)
      VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING RETURNING id`,
    [returned.returnId, context.operationId, returned.checkoutId, context.branchId, returned.userId, returned.createdAt]);
    if (inserted.rows.length === 0) {
      context.anomalies.push({ cause: 'duplicate_document', detail: `Return ${returned.returnId} is already on record` });
      return;
    }
    for (const [index, line] of returned.lines.entries()) {
      await context.tx.query('INSERT INTO sale_return_line (return_id, line_no, sku, quantity, resaleable) VALUES ($1, $2, $3, $4, $5)',
        [returned.returnId, index + 1, line.sku, line.quantity, line.resaleable]);
      if (line.resaleable) {
        await findProduct(context, line.sku);
        await move(context, line.sku, line.quantity, 'return', null, returned.createdAt);
      }
    }
  },

  async 'transfer.dispatched'(context, transfer) {
    if (transfer.destinationBranchId === context.branchId) {
      context.anomalies.push({ cause: 'same_branch_transfer', detail: `Transfer ${transfer.transferId} has the same source and destination ${context.branchId}` });
      return;
    }
    const inserted = await context.tx.query(`INSERT INTO transfer (id, dispatch_operation_id, source_branch_id, destination_branch_id, sku, quantity, status, dispatched_at)
      VALUES ($1, $2, $3, $4, $5, $6, 'dispatched', $7) ON CONFLICT DO NOTHING RETURNING id`,
    [transfer.transferId, context.operationId, context.branchId, transfer.destinationBranchId, transfer.sku, transfer.quantity, transfer.createdAt]);
    if (inserted.rows.length === 0) {
      context.anomalies.push({ cause: 'duplicate_document', detail: `Transfer ${transfer.transferId} is already dispatched` });
      return;
    }
    const product = await findProduct(context, transfer.sku);
    if (!product) return;
    await move(context, transfer.sku, -transfer.quantity, 'transfer_dispatch', null, transfer.createdAt);
  },

  async 'transfer.received'(context, transfer) {
    const duplicate = await context.tx.query('SELECT 1 FROM transfer_receipt WHERE operation_id = $1 OR transfer_id = $2 LIMIT 1', [context.operationId, transfer.transferId]);
    if (duplicate.rows.length > 0) {
      context.anomalies.push({ cause: 'duplicate_document', detail: `Transfer receipt ${context.operationId} is already on record` });
      return;
    }
    const current = await context.tx.query<{ destination_branch_id: string; sku: string; quantity: number }>(
      'SELECT destination_branch_id, sku, quantity FROM transfer WHERE id = $1', [transfer.transferId]);
    if (current.rows.length === 0) {
      context.anomalies.push({ cause: 'unknown_transfer', detail: `Receipt refers to unknown transfer ${transfer.transferId}` });
      return;
    } else if (current.rows[0]!.destination_branch_id !== context.branchId) {
      context.anomalies.push({ cause: 'wrong_destination', detail: `Transfer ${transfer.transferId} is for ${current.rows[0]!.destination_branch_id}, not ${context.branchId}` });
      return;
    } else if (transfer.acceptedQuantity > current.rows[0]!.quantity) {
      context.anomalies.push({ cause: 'transfer_over_receipt', detail: `Transfer ${transfer.transferId} received more than dispatched` });
      return;
    } else if (transfer.sku !== current.rows[0]!.sku) {
      context.anomalies.push({ cause: 'transfer_sku_mismatch', detail: `Transfer ${transfer.transferId} payload SKU ${transfer.sku} does not match dispatched SKU ${current.rows[0]!.sku}` });
      return;
    } else if (transfer.acceptedQuantity + transfer.shortQuantity !== current.rows[0]!.quantity) {
      context.anomalies.push({ cause: 'transfer_quantity_mismatch', detail: `Transfer ${transfer.transferId} accepted and short quantities do not equal dispatched quantity` });
      return;
    }
    const inserted = await context.tx.query(`INSERT INTO transfer_receipt (id, operation_id, transfer_id, branch_id, user_id, accepted_quantity, short_quantity, created_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT DO NOTHING RETURNING id`,
    [context.operationId, context.operationId, transfer.transferId, context.branchId, transfer.userId, transfer.acceptedQuantity, transfer.shortQuantity, transfer.createdAt]);
    if (inserted.rows.length === 0) {
      context.anomalies.push({ cause: 'duplicate_document', detail: `Transfer receipt ${context.operationId} is already on record` });
      return;
    } else {
      const status = transfer.shortQuantity === 0 ? 'received' : 'discrepancy';
      await context.tx.query('UPDATE transfer SET status = $2, accepted_quantity = $3, short_quantity = $4, received_at = $5 WHERE id = $1',
        [transfer.transferId, status, transfer.acceptedQuantity, transfer.shortQuantity, transfer.createdAt]);
    }
    if (transfer.acceptedQuantity > 0) {
      await findProduct(context, transfer.sku);
      await move(context, transfer.sku, transfer.acceptedQuantity, 'transfer_receive', null, transfer.createdAt);
    }
  },

  async 'purchase_order.created'(context, order) {
    const inserted = await context.tx.query(`INSERT INTO purchase_order (id, operation_id, branch_id, supplier_name, reference, status, created_at)
      VALUES ($1, $2, $3, $4, $5, 'open', $6) ON CONFLICT DO NOTHING RETURNING id`,
    [order.purchaseOrderId, context.operationId, context.branchId, order.supplierName, order.reference, order.createdAt]);
    if (inserted.rows.length === 0) {
      context.anomalies.push({ cause: 'duplicate_document', detail: `Purchase order ${order.purchaseOrderId} is already on record` });
      return;
    }
    for (const line of order.lines) {
      const product = await findProduct(context, line.sku);
      if (!product) {
        await context.tx.query('DELETE FROM purchase_order_line WHERE purchase_order_id = $1', [order.purchaseOrderId]);
        await context.tx.query('DELETE FROM purchase_order WHERE id = $1', [order.purchaseOrderId]);
        return;
      }
      await context.tx.query(`INSERT INTO purchase_order_line (purchase_order_id, sku, ordered_quantity, received_quantity, unit_cost_paise)
        VALUES ($1, $2, $3, 0, $4)`, [order.purchaseOrderId, line.sku, line.orderedQuantity, line.unitCostPaise]);
    }
  },

  async 'purchase.received'(context, receipt) {
    const order = await context.tx.query<{ id: string }>('SELECT id FROM purchase_order WHERE id = $1 AND branch_id = $2', [receipt.purchaseOrderId, context.branchId]);
    if (order.rows.length === 0) {
      context.anomalies.push({ cause: 'unknown_purchase_order', detail: `Receipt ${receipt.receiptId} references unknown PO ${receipt.purchaseOrderId} at ${context.branchId}` });
      return;
    }
    for (const line of receipt.lines) {
      const product = await findProduct(context, line.sku);
      if (product?.serial_tracked) {
        context.anomalies.push({ cause: 'serial_purchase_receipt_blocked', detail: `IMEI-tracked SKU ${line.sku} cannot be received through a PO until serial PO support exists` });
        return;
      }
      const orderLine = await context.tx.query<{ ordered_quantity: number; received_quantity: number }>('SELECT ordered_quantity, received_quantity FROM purchase_order_line WHERE purchase_order_id = $1 AND sku = $2', [receipt.purchaseOrderId, line.sku]);
      if (orderLine.rows.length === 0) {
        context.anomalies.push({ cause: 'unknown_purchase_line', detail: `${line.sku} is not on purchase order ${receipt.purchaseOrderId}` });
        return;
      }
      if (line.quantity > orderLine.rows[0]!.ordered_quantity - orderLine.rows[0]!.received_quantity) {
        context.anomalies.push({ cause: 'purchase_over_receipt', detail: `${line.sku} exceeds the outstanding quantity on ${receipt.purchaseOrderId}` });
        return;
      }
    }
    const inserted = await context.tx.query(`INSERT INTO purchase_receipt (id, operation_id, purchase_order_id, branch_id, user_id, created_at)
      VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING RETURNING id`,
    [receipt.receiptId, context.operationId, receipt.purchaseOrderId, context.branchId, receipt.userId, receipt.createdAt]);
    if (inserted.rows.length === 0) {
      context.anomalies.push({ cause: 'duplicate_document', detail: `Purchase receipt ${context.operationId} is already on record` });
      return;
    }
    const receiptId = receipt.receiptId;
    for (const line of receipt.lines) {
      await findProduct(context, line.sku);
      const orderLine = await context.tx.query<{ ordered_quantity: number; received_quantity: number }>(
        'SELECT ordered_quantity, received_quantity FROM purchase_order_line WHERE purchase_order_id = $1 AND sku = $2',
        [receipt.purchaseOrderId, line.sku]);
      await context.tx.query(`INSERT INTO purchase_receipt_line (receipt_id, sku, quantity, unit_cost_paise) VALUES ($1, $2, $3, $4)`,
        [receiptId, line.sku, line.quantity, line.unitCostPaise]);
      await context.tx.query(`UPDATE purchase_order_line SET received_quantity = received_quantity + $3
        WHERE purchase_order_id = $1 AND sku = $2`, [receipt.purchaseOrderId, line.sku, line.quantity]);
      await move(context, line.sku, line.quantity, 'purchase_receipt', line.quantity * line.unitCostPaise, receipt.createdAt);
    }
    const remaining = await context.tx.query<{ outstanding: number }>(
      'SELECT coalesce(sum(ordered_quantity - received_quantity), 0)::int AS outstanding FROM purchase_order_line WHERE purchase_order_id = $1',
      [receipt.purchaseOrderId]);
    if (remaining.rows[0]!.outstanding === 0) {
      await context.tx.query("UPDATE purchase_order SET status = 'closed' WHERE id = $1", [receipt.purchaseOrderId]);
    }
  },

  async 'catalog.imported'(context, catalog) {
    for (const row of catalog.rows) {
      await context.tx.query(`INSERT INTO product (branch_id, sku, name, price_paise, gst_rate_bp, hsn_code, price_version, serial_tracked, imeis_per_unit, created_at, updated_at)
        VALUES ($1, $2, $3, $4, $5, $6, 1, $7, $8, $9, $9) ON CONFLICT DO NOTHING`,
      [context.branchId, row.sku, row.name, row.pricePaise, row.gstRateBp, row.hsnCode, row.serialTracked, row.imeisPerUnit, catalog.createdAt]);
      await context.tx.query('INSERT INTO inventory_balance (branch_id, sku, quantity) VALUES ($1, $2, 0) ON CONFLICT DO NOTHING', [context.branchId, row.sku]);
      if (row.barcode) await linkBarcodes(context, row.sku, [row.barcode], catalog.createdAt);
    }
  },

  async 'stock.received'(context, receipt) {
    const inserted = await context.tx.query('INSERT INTO stock_receipt (id, operation_id, branch_id, user_id, reference, created_at) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING RETURNING id',
      [receipt.receiptId, context.operationId, context.branchId, receipt.userId, receipt.reference, receipt.createdAt]);
    if (inserted.rows.length === 0) {
      // The counter writes one operation per receipt, so this is a second report of the same delivery: do not add the stock twice.
      context.anomalies.push({ cause: 'duplicate_document', detail: `Receipt ${receipt.receiptId} is already on record under another operation` });
      return;
    }
    for (const line of receipt.lines) {
      await context.tx.query('INSERT INTO stock_receipt_line (receipt_id, sku, quantity, unit_cost_paise, units) VALUES ($1, $2, $3, $4, $5)',
        [receipt.receiptId, line.sku, line.quantity, line.unitCostPaise, line.units ? JSON.stringify(line.units) : null]);
      await findProduct(context, line.sku);
      await move(context, line.sku, line.quantity, 'receive', line.quantity * line.unitCostPaise, receipt.createdAt);
      if (line.units) await addPhones(context, line.sku, line.units, receipt.createdAt);
    }
  },

  async 'stock.adjusted'(context, adjustment) {
    const inserted = await context.tx.query(`INSERT INTO stock_adjustment (id, operation_id, branch_id, user_id, sku, quantity, reason, note, cost_paise, remove_imeis, restore_imeis, created_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) ON CONFLICT DO NOTHING RETURNING id`,
    [adjustment.adjustmentId, context.operationId, context.branchId, adjustment.userId, adjustment.sku, adjustment.quantity, adjustment.reason, adjustment.note, adjustment.costPaise,
      adjustment.removeImeis ? JSON.stringify(adjustment.removeImeis) : null, adjustment.restoreImeis ? JSON.stringify(adjustment.restoreImeis) : null, adjustment.createdAt]);
    if (inserted.rows.length === 0) {
      context.anomalies.push({ cause: 'duplicate_document', detail: `Correction ${adjustment.adjustmentId} is already on record under another operation` });
      return;
    }
    await findProduct(context, adjustment.sku);
    await move(context, adjustment.sku, adjustment.quantity, 'adjustment', adjustment.costPaise, adjustment.createdAt);
    if (adjustment.removeImeis) await setPhones(context, adjustment.removeImeis, 'in_stock', 'removed', adjustment.createdAt);
    if (adjustment.restoreImeis) await setPhones(context, adjustment.restoreImeis, 'removed', 'in_stock', adjustment.createdAt);
  },

  async 'command.rejected'(context, rejected) {
    const updated = await context.tx.query(`UPDATE product_command SET status = 'rejected', reason = $2, operation_id = $3, resolved_at = $4
      WHERE id = $1 AND branch_id = $5 AND status = 'pending' RETURNING id`, [rejected.commandId, rejected.reason, context.operationId, rejected.createdAt, context.branchId]);
    if (updated.rows.length === 0) context.anomalies.push({ cause: 'unknown_command', detail: `Command ${rejected.commandId} was not pending for ${context.branchId}` });
  },

  async 'product.updated'(context, product) {
    if (product.commandId) {
      const [command] = (await context.tx.query<{ base_version: number }>(`UPDATE product_command SET status = 'applied', operation_id = $2, resolved_at = $3
        WHERE id = $1 AND branch_id = $4 AND status = 'pending' RETURNING base_version`, [product.commandId, context.operationId, product.createdAt, context.branchId])).rows;
      const [before] = (await context.tx.query<{ price_version: number }>('SELECT price_version FROM product WHERE branch_id = $1 AND sku = $2', [context.branchId, product.sku])).rows;
      // Proposed default (owner to confirm): the owner's change wins, but a counter edit made after the owner looked is flagged.
      if (command && before && before.price_version !== command.base_version) {
        context.anomalies.push({ cause: 'price_edit_overrode_local_change', detail: `${product.sku} was at version ${before.price_version} on the counter, not ${command.base_version} as the owner saw; the owner's change was applied over it` });
      }
    }
    const updated = await context.tx.query(`UPDATE product SET name = $3, price_paise = $4, gst_rate_bp = $5, hsn_code = $6, price_version = $7, serial_tracked = $8, imeis_per_unit = $9, updated_at = $10
      WHERE branch_id = $1 AND sku = $2 RETURNING sku`,
    [context.branchId, product.sku, product.name, product.pricePaise, product.gstRateBp, product.hsnCode, product.priceVersion, product.serialTracked, product.imeisPerUnit, product.createdAt]);
    if (updated.rows.length === 0) {
      // The update carries the whole product, so the server can start tracking it; still flagged so someone checks why it was unknown.
      context.anomalies.push({ cause: 'unknown_product', detail: `Product ${product.sku} was edited before the server knew it; recorded from the edit` });
      await context.tx.query(`INSERT INTO product (branch_id, sku, name, price_paise, gst_rate_bp, hsn_code, price_version, serial_tracked, imeis_per_unit, created_at, updated_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10)`,
      [context.branchId, product.sku, product.name, product.pricePaise, product.gstRateBp, product.hsnCode, product.priceVersion, product.serialTracked, product.imeisPerUnit, product.createdAt]);
    }
    await recordVersion(context, product, product.priceVersion, product.changes);
    // `barcodes` is the full set after the edit.
    await context.tx.query('DELETE FROM product_barcode WHERE branch_id = $1 AND sku = $2 AND NOT (code = ANY($3::text[]))', [context.branchId, product.sku, product.barcodes]);
    await linkBarcodes(context, product.sku, product.barcodes, product.createdAt);
  },
};

/** Balances rebuilt from the ledger, compared with the live projection (T-03). Returns only the rows that differ. */
export async function checkBalances(db: SqlRunner): Promise<{ branchId: string; sku: string; live: number | null; rebuilt: number | null }[]> {
  const { rows } = await db.query<{ branch_id: string; sku: string; live: number | null; rebuilt: number | null }>(`
    WITH rebuilt AS (SELECT branch_id, sku, SUM(quantity)::int AS quantity FROM inventory_movement GROUP BY branch_id, sku)
    SELECT coalesce(b.branch_id, r.branch_id) AS branch_id, coalesce(b.sku, r.sku) AS sku, b.quantity AS live, r.quantity AS rebuilt
    FROM inventory_balance b FULL JOIN rebuilt r ON r.branch_id = b.branch_id AND r.sku = b.sku
    WHERE coalesce(b.quantity, 0) <> coalesce(r.quantity, 0)
    ORDER BY 1, 2`);
  return rows.map(row => ({ branchId: row.branch_id, sku: row.sku, live: row.live, rebuilt: row.rebuilt }));
}
