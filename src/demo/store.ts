import { randomUUID } from 'node:crypto';
import { validateBarcode } from '../domain/barcode.js';
import { describeDiscount, lineDiscountPaise, type LineDiscount } from '../domain/discount.js';
import { formatPaise } from '../domain/money.js';

export type Branch = 'branch-a' | 'branch-b';

export interface DemoProduct {
  sku: string;
  /** Scannable codes (manufacturer GTINs or labels). A product may have several. */
  barcodes?: string[];
  name: string;
  detail: string;
  category: string;
  pricePaise: number;
  stocks: Record<Branch, number>;
  reorder: number;
  icon: 'phone' | 'audio' | 'laptop' | 'watch' | 'accessory';
}

export interface DemoSaleRequest {
  generation: string;
  checkoutId: string;
  branch: Branch;
  buyerName?: string;
  buyerPhone?: string;
  /** Who gave the discount, as typed at the counter. Required when any line has a discount. Not proof of identity. */
  salespersonName?: string;
  lines: { sku: string; quantity: number; discount?: LineDiscount }[];
}

export interface DemoSaleLine {
  sku: string;
  name: string;
  detail: string;
  category: string;
  quantity: number;
  unitPricePaise: number;
  /** The discount as entered, kept so the bill can show "10%" or "₹200". */
  discount?: LineDiscount;
  discountPaise: number;
  /** What the customer pays for this line: unit price × quantity − discount. */
  lineTotalPaise: number;
}

export interface DemoSale {
  checkoutId: string;
  invoiceNo: string;
  issuedAt: string;
  branch: Branch;
  buyerName: string;
  buyerPhone: string;
  /** Empty when no discount was given. */
  salespersonName: string;
  totalPaise: number;
  lines: DemoSaleLine[];
}

export type DemoMovementKind = 'sale' | 'receipt' | 'return' | 'transfer-out' | 'transfer-in';

/** One stock change. `change` is signed; `balanceAfter` is the branch stock after it. */
export interface DemoMovement {
  id: string;
  at: string;
  kind: DemoMovementKind;
  branch: Branch;
  sku: string;
  name: string;
  change: number;
  balanceAfter: number;
  reference: string;
  note: string;
}

interface DemoOperation {
  generation: string;
  operationId: string;
}

export interface DemoNewProductRequest extends DemoOperation {
  sku: string;
  name: string;
  detail?: string;
  barcode?: string;
  category: string;
  pricePaise: number;
  reorder: number;
}

export interface DemoLinkBarcodeRequest extends DemoOperation {
  sku: string;
  barcode: string;
}

export interface DemoReceiptRequest extends DemoOperation {
  branch: Branch;
  sku: string;
  quantity: number;
  supplierReference?: string;
}

export interface DemoReceipt {
  receiptNo: string;
  branch: Branch;
  sku: string;
  name: string;
  quantity: number;
  supplierReference: string;
  at: string;
}

export interface DemoReturnRequest extends DemoOperation {
  branch: Branch;
  checkoutId: string;
  lines: { sku: string; quantity: number; resaleable: boolean }[];
}

export interface DemoReturnLine {
  sku: string;
  name: string;
  quantity: number;
  resaleable: boolean;
  valuePaise: number;
}

export interface DemoReturn {
  returnNo: string;
  invoiceNo: string;
  checkoutId: string;
  branch: Branch;
  at: string;
  lines: DemoReturnLine[];
}

export interface DemoTransferRequest extends DemoOperation {
  from: Branch;
  sku: string;
  quantity: number;
}

export interface DemoTransferSyncRequest {
  generation: string;
  transferNo: string;
}

export interface DemoTransferReceiveRequest extends DemoOperation {
  branch: Branch;
  transferNo: string;
  acceptedQuantity: number;
}

export interface DemoTransfer {
  transferNo: string;
  sku: string;
  name: string;
  from: Branch;
  to: Branch;
  quantity: number;
  status: 'in-transit' | 'received' | 'discrepancy';
  synced: boolean;
  dispatchedAt: string;
  acceptedQuantity?: number;
  shortQuantity?: number;
  receivedAt?: string;
}

export interface DemoSaleRecord extends DemoSale {
  /** Quantity already returned per SKU. */
  returned: Record<string, number>;
}

export interface DemoRecords {
  movements: DemoMovement[];
  sales: DemoSaleRecord[];
  receipts: DemoReceipt[];
  returns: DemoReturn[];
  transfers: DemoTransfer[];
}

const maxQuantity = 10_000;
const maxPricePaise = 100_000_000;
const branchLabel: Record<Branch, string> = { 'branch-a': 'Branch A', 'branch-b': 'Branch B' };

function text(value: unknown, max: number): string {
  if (typeof value !== 'string' || value.trim().length > max) throw new DemoStoreError(`Text must be at most ${max} characters.`);
  return value.trim();
}

function quantityCheck(quantity: number): void {
  if (!Number.isSafeInteger(quantity) || quantity <= 0 || quantity > maxQuantity) throw new DemoStoreError(`Quantity must be a whole number from 1 to ${maxQuantity}.`);
}

function iconFor(category: string): DemoProduct['icon'] {
  const value = category.toLowerCase();
  if (value.includes('phone')) return 'phone';
  if (value.includes('audio')) return 'audio';
  if (value.includes('laptop')) return 'laptop';
  if (value.includes('wear') || value.includes('watch')) return 'watch';
  return 'accessory';
}

export class DemoStoreError extends Error {}
export class DemoGenerationError extends DemoStoreError {}

export class DemoStore {
  private readonly initialProducts: DemoProduct[];
  private products: DemoProduct[];
  private sales = new Map<string, { fingerprint: string; sale: DemoSale }>();
  private currentGeneration = randomUUID();
  private nextInvoiceSeq = 1;
  private operations = new Map<string, { fingerprint: string; result: unknown }>();
  private movements: DemoMovement[] = [];
  private receipts: DemoReceipt[] = [];
  private returns: DemoReturn[] = [];
  private transfers: DemoTransfer[] = [];
  private returned = new Map<string, Map<string, number>>();
  private documentSeq = new Map<string, number>();
  private movementSeq = 0;

  private readonly sampleHistory: DemoSale[];

  /** `sampleHistory` is fictional past sales for analytics only; it never changes stock. */
  constructor(products: readonly DemoProduct[], sampleHistory: readonly DemoSale[] = []) {
    this.initialProducts = structuredClone([...products]);
    this.products = structuredClone(this.initialProducts);
    this.sampleHistory = structuredClone([...sampleHistory]);
  }

  /** Sample history plus every demo sale since the last reset, for analytics. */
  allSales(): DemoSale[] {
    return structuredClone([...this.sampleHistory, ...[...this.sales.values()].map(({ sale }) => sale)]);
  }

  catalog(): DemoProduct[] {
    return structuredClone(this.products);
  }

  generation(): string {
    return this.currentGeneration;
  }

  reset(): void {
    this.products = structuredClone(this.initialProducts);
    this.sales = new Map();
    this.currentGeneration = randomUUID();
    this.nextInvoiceSeq = 1;
    this.operations = new Map();
    this.movements = [];
    this.receipts = [];
    this.returns = [];
    this.transfers = [];
    this.returned = new Map();
    this.documentSeq = new Map();
    this.movementSeq = 0;
  }

  checkout(request: DemoSaleRequest): DemoSale {
    if (request.generation !== this.currentGeneration) throw new DemoGenerationError('Demo data was reset');
    if (typeof request.checkoutId !== 'string' || !request.checkoutId.trim() || request.checkoutId.length > 128) throw new DemoStoreError('Invalid checkout ID');
    if (request.branch !== 'branch-a' && request.branch !== 'branch-b') throw new DemoStoreError('Invalid branch');
    if (request.buyerName !== undefined && (typeof request.buyerName !== 'string' || request.buyerName.trim().length > 80)) throw new DemoStoreError('Invalid buyer name');
    if (request.buyerPhone !== undefined && (typeof request.buyerPhone !== 'string' || request.buyerPhone.trim().length > 20)) throw new DemoStoreError('Invalid buyer phone');
    if (request.salespersonName !== undefined && (typeof request.salespersonName !== 'string' || request.salespersonName.trim().length > 60)) throw new DemoStoreError('Invalid salesperson name');
    if (!Array.isArray(request.lines) || request.lines.length === 0 || request.lines.length > 100) throw new DemoStoreError('Invalid cart');

    const buyerName = request.buyerName?.trim() || 'Walk-in Customer (Demo)';
    const buyerPhone = request.buyerPhone?.trim() ?? '';
    const salespersonName = request.salespersonName?.trim() ?? '';
    const quantities = new Map<string, number>();
    const discounts = new Map<string, LineDiscount>();
    for (const line of request.lines) {
      if (!line || typeof line.sku !== 'string' || !line.sku.trim() || !Number.isSafeInteger(line.quantity) || line.quantity <= 0 || quantities.has(line.sku)) {
        throw new DemoStoreError('Invalid cart line');
      }
      quantities.set(line.sku, line.quantity);
      if (line.discount) discounts.set(line.sku, line.discount);
    }
    if (discounts.size > 0 && !salespersonName) throw new DemoStoreError('Enter the salesperson name for a discounted sale.');
    // Discounts and salesperson are part of the fingerprint, so a retry with a different discount is a conflict, not a silent repeat.
    const fingerprint = JSON.stringify([request.branch, buyerName, buyerPhone, salespersonName, [...quantities.entries()].sort(([first], [second]) => first.localeCompare(second)).map(([sku, quantity]) => [sku, quantity, discounts.get(sku) ?? null])]);
    const previous = this.sales.get(request.checkoutId);
    if (previous) {
      if (previous.fingerprint !== fingerprint) throw new DemoStoreError('Conflicting checkout ID');
      return structuredClone(previous.sale);
    }

    let totalPaise = 0;
    const snapshotLines: DemoSaleLine[] = [];
    for (const [sku, quantity] of quantities) {
      const product = this.products.find(item => item.sku === sku);
      if (!product || product.stocks[request.branch] < quantity) throw new DemoStoreError('Insufficient stock or unknown product');
      const grossPaise = product.pricePaise * quantity;
      if (!Number.isSafeInteger(grossPaise)) throw new DemoStoreError('Invalid sale total');
      const discount = discounts.get(sku);
      let discountPaise: number;
      try {
        discountPaise = lineDiscountPaise(grossPaise, discount);
      } catch (error) {
        throw new DemoStoreError(`${product.name}: ${error instanceof Error ? error.message : 'invalid discount'}.`);
      }
      const lineTotalPaise = grossPaise - discountPaise;
      totalPaise += lineTotalPaise;
      if (!Number.isSafeInteger(totalPaise)) throw new DemoStoreError('Invalid sale total');
      snapshotLines.push({
        sku: product.sku,
        name: product.name,
        detail: product.detail,
        category: product.category,
        quantity,
        unitPricePaise: product.pricePaise,
        ...(discount ? { discount: structuredClone(discount) } : {}),
        discountPaise,
        lineTotalPaise,
      });
    }
    const updated = this.products.map(product => {
      const quantity = quantities.get(product.sku);
      return quantity ? { ...product, stocks: { ...product.stocks, [request.branch]: product.stocks[request.branch] - quantity } } : product;
    });
    const invoiceNo = `SR/DEMO/${String(this.nextInvoiceSeq).padStart(4, '0')}`;
    this.nextInvoiceSeq += 1;
    const sale: DemoSale = {
      checkoutId: request.checkoutId,
      invoiceNo,
      issuedAt: new Date().toISOString(),
      branch: request.branch,
      buyerName,
      buyerPhone,
      salespersonName: discounts.size > 0 ? salespersonName : '',
      totalPaise,
      lines: snapshotLines,
    };
    // The note reaches the AI assistant, so it carries the discount but not the salesperson's name.
    const saleMovements = snapshotLines.map(line => this.movement(updated, 'sale', request.branch, line.sku, -line.quantity, invoiceNo, sale.issuedAt, line.discount ? `Discount ${describeDiscount(line.discount)} (−${formatPaise(line.discountPaise)})` : ''));
    this.products = updated;
    this.movements = [...saleMovements, ...this.movements];
    this.sales.set(request.checkoutId, { fingerprint, sale });
    return structuredClone(sale);
  }

  /** Everything the demo screens show besides the catalog. */
  records(): DemoRecords {
    return structuredClone({
      movements: this.movements,
      sales: [...this.sales.values()].map(({ sale }) => ({ ...sale, returned: Object.fromEntries(this.returned.get(sale.checkoutId) ?? []) })).reverse(),
      receipts: this.receipts,
      returns: this.returns,
      transfers: this.transfers,
    });
  }

  createProduct(request: DemoNewProductRequest): DemoProduct {
    return this.once(request, () => {
      const sku = text(request.sku, 40).toUpperCase();
      if (!/^[A-Z0-9-]{3,40}$/.test(sku)) throw new DemoStoreError('SKU must be 3–40 letters, digits or hyphens.');
      const name = text(request.name, 80);
      const category = text(request.category, 40);
      if (!name || !category) throw new DemoStoreError('Product name and category are required.');
      if (!Number.isSafeInteger(request.pricePaise) || request.pricePaise <= 0 || request.pricePaise > maxPricePaise) throw new DemoStoreError('Price must be between ₹0.01 and ₹10,00,000.');
      if (!Number.isSafeInteger(request.reorder) || request.reorder < 0 || request.reorder > maxQuantity) throw new DemoStoreError('Reorder level must be a whole number.');
      if (this.products.some(product => product.sku === sku)) throw new DemoStoreError(`A product with SKU ${sku} already exists.`);
      let barcode: string | undefined;
      if (request.barcode !== undefined && request.barcode.trim()) {
        const checked = validateBarcode(request.barcode);
        if ('error' in checked) throw new DemoStoreError(checked.error);
        this.barcodeFree(checked.code);
        barcode = checked.code;
      }
      const product: DemoProduct = { sku, ...(barcode ? { barcodes: [barcode] } : {}), name, detail: text(request.detail ?? '', 80), category, pricePaise: request.pricePaise, stocks: { 'branch-a': 0, 'branch-b': 0 }, reorder: request.reorder, icon: iconFor(category) };
      this.products = [...this.products, product];
      return product;
    });
  }

  /** Adds a scanned code to an existing product, e.g. a manufacturer barcode seen for the first time. */
  linkBarcode(request: DemoLinkBarcodeRequest): DemoProduct {
    return this.once(request, () => {
      const product = this.product(request.sku);
      const checked = validateBarcode(request.barcode);
      if ('error' in checked) throw new DemoStoreError(checked.error);
      if (product.barcodes?.includes(checked.code)) return product;
      this.barcodeFree(checked.code);
      if ((product.barcodes?.length ?? 0) >= 10) throw new DemoStoreError(`${product.name} already has 10 barcodes.`);
      const updated: DemoProduct = { ...product, barcodes: [...(product.barcodes ?? []), checked.code] };
      this.products = this.products.map(item => (item.sku === product.sku ? updated : item));
      return updated;
    });
  }

  private barcodeFree(code: string): void {
    const clash = this.products.find(product => product.barcodes?.includes(code) || product.sku === code);
    if (clash) throw new DemoStoreError(`Barcode ${code} is already used by ${clash.name}.`);
  }

  receiveStock(request: DemoReceiptRequest): DemoReceipt {
    return this.once(request, () => {
      const product = this.product(request.sku);
      quantityCheck(request.quantity);
      const at = new Date().toISOString();
      const receiptNo = this.nextNumber('RC');
      const updated = this.adjust(request.branch, product.sku, request.quantity);
      const receipt: DemoReceipt = { receiptNo, branch: request.branch, sku: product.sku, name: product.name, quantity: request.quantity, supplierReference: text(request.supplierReference ?? '', 80), at };
      this.commit(updated, [this.movement(updated, 'receipt', request.branch, product.sku, request.quantity, receiptNo, at)]);
      this.receipts = [receipt, ...this.receipts];
      return receipt;
    });
  }

  returnItems(request: DemoReturnRequest): DemoReturn {
    return this.once(request, () => {
      const sale = this.sales.get(request.checkoutId)?.sale;
      if (!sale) throw new DemoStoreError('Sale not found.');
      if (sale.branch !== request.branch) throw new DemoStoreError('Returns are accepted only at the branch where the item was sold (demo assumption, owner to confirm).');
      if (!Array.isArray(request.lines) || request.lines.length === 0 || request.lines.length > 100) throw new DemoStoreError('Choose at least one item to return.');
      const already = this.returned.get(sale.checkoutId) ?? new Map<string, number>();
      const requested = new Map<string, number>();
      const seen = new Set<string>();
      for (const line of request.lines) {
        quantityCheck(line.quantity);
        const key = `${line.sku}:${String(line.resaleable)}`;
        if (seen.has(key)) throw new DemoStoreError('Each item and condition may appear only once.');
        seen.add(key);
        const sold = sale.lines.find(item => item.sku === line.sku);
        if (!sold) throw new DemoStoreError(`${line.sku} is not on bill ${sale.invoiceNo}.`);
        const total = (requested.get(line.sku) ?? 0) + line.quantity;
        if (total > sold.quantity - (already.get(line.sku) ?? 0)) throw new DemoStoreError(`Cannot return more ${sold.name} than remain returnable on ${sale.invoiceNo}.`);
        requested.set(line.sku, total);
      }
      const at = new Date().toISOString();
      const returnNo = this.nextNumber('RT');
      let updated = this.products;
      const moves: DemoMovement[] = [];
      // Value each returned unit at what was actually paid. Allocating cumulatively means all returns of a line add up to exactly its net total.
      const allocated = new Map(already);
      const paidFor = (sold: DemoSaleLine, units: number) => Math.round((sold.lineTotalPaise * units) / sold.quantity);
      const lines: DemoReturnLine[] = request.lines.map(line => {
        const sold = sale.lines.find(item => item.sku === line.sku)!;
        const before = allocated.get(line.sku) ?? 0;
        allocated.set(line.sku, before + line.quantity);
        if (line.resaleable) updated = this.adjust(request.branch, line.sku, line.quantity, updated);
        moves.push(this.movement(updated, 'return', request.branch, line.sku, line.resaleable ? line.quantity : 0, returnNo, at, line.resaleable ? `Returned from ${sale.invoiceNo}` : `${line.quantity} returned from ${sale.invoiceNo} · not fit for resale, kept out of stock`));
        return { sku: line.sku, name: sold.name, quantity: line.quantity, resaleable: line.resaleable, valuePaise: paidFor(sold, before + line.quantity) - paidFor(sold, before) };
      });
      const record: DemoReturn = { returnNo, invoiceNo: sale.invoiceNo, checkoutId: sale.checkoutId, branch: request.branch, at, lines };
      const nextReturned = new Map(already);
      for (const [sku, quantity] of requested) nextReturned.set(sku, (nextReturned.get(sku) ?? 0) + quantity);
      this.commit(updated, moves);
      this.returned.set(sale.checkoutId, nextReturned);
      this.returns = [record, ...this.returns];
      return record;
    });
  }

  dispatchTransfer(request: DemoTransferRequest): DemoTransfer {
    return this.once(request, () => {
      const product = this.product(request.sku);
      quantityCheck(request.quantity);
      const to: Branch = request.from === 'branch-a' ? 'branch-b' : 'branch-a';
      if (product.stocks[request.from] < request.quantity) throw new DemoStoreError(`Only ${product.stocks[request.from]} ${product.name} available to dispatch.`);
      const at = new Date().toISOString();
      const transferNo = this.nextNumber('TR');
      const updated = this.adjust(request.from, product.sku, -request.quantity);
      const transfer: DemoTransfer = { transferNo, sku: product.sku, name: product.name, from: request.from, to, quantity: request.quantity, status: 'in-transit', synced: false, dispatchedAt: at };
      this.commit(updated, [this.movement(updated, 'transfer-out', request.from, product.sku, -request.quantity, transferNo, at, `Dispatched to ${branchLabel[to]}`)]);
      this.transfers = [transfer, ...this.transfers];
      return transfer;
    });
  }

  /** Simulated: marks a dispatched transfer as visible to the destination counter. */
  syncTransfer(request: DemoTransferSyncRequest): DemoTransfer {
    this.generationCheck(request.generation);
    const transfer = this.transfer(request.transferNo);
    if (!transfer.synced) {
      if (transfer.status !== 'in-transit') throw new DemoStoreError('Only an in-transit transfer can be synchronized.');
      this.transfers = this.transfers.map(item => item.transferNo === transfer.transferNo ? { ...item, synced: true } : item);
    }
    return structuredClone(this.transfer(request.transferNo));
  }

  receiveTransfer(request: DemoTransferReceiveRequest): DemoTransfer {
    return this.once(request, () => {
      const transfer = this.transfer(request.transferNo);
      if (transfer.to !== request.branch) throw new DemoStoreError(`Only ${branchLabel[transfer.to]} can receive ${transfer.transferNo}.`);
      if (!transfer.synced) throw new DemoStoreError(`${transfer.transferNo} has not synchronized to ${branchLabel[transfer.to]} yet.`);
      if (transfer.status !== 'in-transit') throw new DemoStoreError(`${transfer.transferNo} was already received.`);
      if (!Number.isSafeInteger(request.acceptedQuantity) || request.acceptedQuantity < 0 || request.acceptedQuantity > transfer.quantity) throw new DemoStoreError(`Accepted quantity must be between 0 and ${transfer.quantity}.`);
      const at = new Date().toISOString();
      const short = transfer.quantity - request.acceptedQuantity;
      const updated = this.adjust(transfer.to, transfer.sku, request.acceptedQuantity);
      const received: DemoTransfer = { ...transfer, status: short === 0 ? 'received' : 'discrepancy', acceptedQuantity: request.acceptedQuantity, shortQuantity: short, receivedAt: at };
      this.commit(updated, [this.movement(updated, 'transfer-in', transfer.to, transfer.sku, request.acceptedQuantity, transfer.transferNo, at, short ? `Received from ${branchLabel[transfer.from]} · ${short} not received, awaiting authorized resolution` : `Received from ${branchLabel[transfer.from]}`)]);
      this.transfers = this.transfers.map(item => item.transferNo === transfer.transferNo ? received : item);
      return received;
    });
  }

  private once<T>(request: { generation: string; operationId: string }, apply: () => T): T {
    this.generationCheck(request.generation);
    if (typeof request.operationId !== 'string' || !request.operationId.trim() || request.operationId.length > 128) throw new DemoStoreError('Invalid operation ID');
    const { generation: _generation, operationId, ...rest } = request;
    const fingerprint = JSON.stringify(rest);
    const previous = this.operations.get(operationId);
    if (previous) {
      if (previous.fingerprint !== fingerprint) throw new DemoStoreError('Conflicting operation ID');
      return structuredClone(previous.result as T);
    }
    const result = apply();
    this.operations.set(operationId, { fingerprint, result: structuredClone(result) });
    return structuredClone(result);
  }

  private generationCheck(generation: string): void {
    if (generation !== this.currentGeneration) throw new DemoGenerationError('Demo data was reset');
  }

  private product(sku: string): DemoProduct {
    const product = this.products.find(item => item.sku === sku);
    if (!product) throw new DemoStoreError('Unknown product');
    return product;
  }

  private transfer(transferNo: string): DemoTransfer {
    const transfer = this.transfers.find(item => item.transferNo === transferNo);
    if (!transfer) throw new DemoStoreError('Transfer not found.');
    return transfer;
  }

  private adjust(branch: Branch, sku: string, change: number, products = this.products): DemoProduct[] {
    return products.map(product => product.sku === sku ? { ...product, stocks: { ...product.stocks, [branch]: product.stocks[branch] + change } } : product);
  }

  private commit(products: DemoProduct[], moves: DemoMovement[]): void {
    this.products = products;
    this.movements = [...moves.reverse(), ...this.movements];
  }

  private movement(products: DemoProduct[], kind: DemoMovementKind, branch: Branch, sku: string, change: number, reference: string, at: string, note = ''): DemoMovement {
    const product = products.find(item => item.sku === sku)!;
    this.movementSeq += 1;
    return { id: `M${this.movementSeq}`, at, kind, branch, sku, name: product.name, change, balanceAfter: product.stocks[branch], reference, note };
  }

  private nextNumber(prefix: 'RC' | 'RT' | 'TR'): string {
    const next = (this.documentSeq.get(prefix) ?? 0) + 1;
    this.documentSeq.set(prefix, next);
    return `${prefix}/DEMO/${String(next).padStart(4, '0')}`;
  }
}