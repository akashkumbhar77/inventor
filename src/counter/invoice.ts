import type { CounterDatabase } from './sqlite.js';
import { billTitle } from './billing-mode.js';
import { amountInIndianWords, formatInvoiceAmount } from '../domain/amount-words.js';
import type { Payment } from './sale.js';

/** Business identity printed on bills. Real values live only in config/shop-profile.json, never in tests. */
export interface ShopProfile {
  name: string;
  tagline: string;
  address: string;
  phone: string;
  proprietor: string;
  gstin: string;
  terms: string[];
  /** Printed at the top corners of the bill, e.g. "|| Om Sai ||". */
  blessings?: string[];
  /** Short text in the round logo badge. */
  logoText?: string;
  /** The shop's name as written in the apps (the bill prints `name`, in capitals as on the paper bill). */
  brandName?: string;
  /** Printed in red above the amount in words. */
  returnPolicy?: string;
}

export interface CatalogItem {
  sku: string;
  name: string;
  /** Selling price per unit before GST ("SP" on the paper bill). */
  pricePaise: number;
  gstRateBp: number;
  hsnCode: string;
  stock: number;
  /** Box barcodes linked to this product, for offline scanning. */
  barcodes: string[];
  /** Phones: sold and received by IMEI. */
  serialTracked: boolean;
  /** 1 or 2 IMEIs per phone (null if not set). */
  imeisPerUnit: 1 | 2 | null;
  /** Sent back with each sale line so a price changed meanwhile is caught. */
  priceVersion: number;
}

export interface InvoiceLine {
  lineNo: number;
  sku: string;
  name: string;
  hsnCode: string;
  pricePaise: number;
  quantity: number;
  gstRateBp: number;
  discountPaise: number;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  amountPaise: number;
  /** Phones sold on this line, printed on the bill. */
  imeis: { imei: string; imei2?: string }[];
}

export interface InvoiceView {
  saleId: string;
  invoiceNumber: string;
  createdAt: string;
  testBill: boolean;
  /** "Bill", or "Tax Invoice" once the accountant has signed off and tax invoices are on (fixed when the bill is issued). */
  title: 'Bill' | 'Tax Invoice';
  customerName: string | null;
  /** Present only when the customer agreed to WhatsApp bills and has not been deleted. */
  customerMobile: string | null;
  lines: InvoiceLine[];
  totals: { discountPaise: number; taxablePaise: number; cgstPaise: number; sgstPaise: number; amountPaise: number };
  amountInWords: string;
  payment: { method: Payment['method']; tenderedPaise: number | null; changePaise: number };
}

/** Sellable products at this counter's branch, cheapest query the billing screen needs. */
export function listCatalog(database: CounterDatabase): CatalogItem[] {
  return database.prepare(`
    SELECT p.sku, p.name, p.price_paise, p.gst_rate_bp, p.hsn_code, p.serial_tracked, p.imeis_per_unit, p.price_version, coalesce(i.quantity, 0) AS stock,
      (SELECT group_concat(b.code, ',') FROM product_barcodes b WHERE b.sku = p.sku) AS barcodes
    FROM products p JOIN devices d LEFT JOIN inventory i ON i.branch_id = d.branch_id AND i.sku = p.sku
    WHERE p.active = 1 AND p.gst_rate_bp IS NOT NULL AND p.hsn_code IS NOT NULL ORDER BY p.name`).all()
    .map(row => ({
      sku: String(row.sku), name: String(row.name), pricePaise: Number(row.price_paise),
      gstRateBp: Number(row.gst_rate_bp), hsnCode: String(row.hsn_code), stock: Number(row.stock),
      barcodes: row.barcodes === null ? [] : String(row.barcodes).split(','), serialTracked: Number(row.serial_tracked) === 1,
      imeisPerUnit: row.imeis_per_unit === null ? null : (Number(row.imeis_per_unit) as 1 | 2), priceVersion: Number(row.price_version),
    }));
}

export interface RecentBill {
  saleId: string;
  checkoutId: string;
  invoiceNumber: string;
  createdAt: string;
  totalPaise: number;
  customerName: string | null;
}

/** The last bills saved at this counter's branch, newest first by save order (not by clock, which may be wrong). */
export function listRecentBills(database: CounterDatabase, limit = 20): RecentBill[] {
  return database.prepare(`
    SELECT s.id, s.checkout_id, s.invoice_number, s.created_at, s.total_paise, s.customer_name FROM sales s JOIN devices d ON d.branch_id = s.branch_id
    WHERE s.invoice_number IS NOT NULL ORDER BY s.rowid DESC LIMIT ?`).all(limit)
    .map(row => ({
      saleId: String(row.id), checkoutId: String(row.checkout_id), invoiceNumber: String(row.invoice_number), createdAt: String(row.created_at),
      totalPaise: Number(row.total_paise), customerName: row.customer_name === null ? null : String(row.customer_name),
    }));
}

/** Reads a stored sale back as an invoice. Only sales made at this counter's branch are returned. */
export function getInvoice(database: CounterDatabase, saleId: string): InvoiceView {
  const sale = database.prepare(`
    SELECT s.id, s.invoice_number, s.created_at, s.test_bill, s.customer_name, c.mobile, s.total_paise,
      s.payment_method, s.tendered_paise, s.change_paise
    FROM sales s JOIN devices d ON d.branch_id = s.branch_id LEFT JOIN customers c ON c.id = s.customer_id
    WHERE s.id = ? AND s.invoice_number IS NOT NULL`).get(saleId);
  if (!sale) throw new Error('Bill not found');
  const lines = database.prepare(`
    SELECT line_no, sku, name, hsn_code, unit_price_paise, quantity, gst_rate_bp, discount_paise, taxable_paise, cgst_paise, sgst_paise, imeis
    FROM sale_lines WHERE sale_id = ? ORDER BY line_no`).all(saleId).map(row => {
    const line = {
      lineNo: Number(row.line_no), sku: String(row.sku), name: String(row.name), hsnCode: String(row.hsn_code), pricePaise: Number(row.unit_price_paise),
      quantity: Number(row.quantity), gstRateBp: Number(row.gst_rate_bp), discountPaise: Number(row.discount_paise),
      taxablePaise: Number(row.taxable_paise), cgstPaise: Number(row.cgst_paise), sgstPaise: Number(row.sgst_paise),
      imeis: row.imeis === null ? [] : JSON.parse(String(row.imeis)) as { imei: string; imei2?: string }[],
    };
    return { ...line, amountPaise: line.taxablePaise + line.cgstPaise + line.sgstPaise };
  });
  const sum = (key: 'discountPaise' | 'taxablePaise' | 'cgstPaise' | 'sgstPaise' | 'amountPaise') => lines.reduce((total, line) => total + line[key], 0);
  const totals = { discountPaise: sum('discountPaise'), taxablePaise: sum('taxablePaise'), cgstPaise: sum('cgstPaise'), sgstPaise: sum('sgstPaise'), amountPaise: sum('amountPaise') };
  if (totals.amountPaise !== Number(sale.total_paise)) throw new Error('Stored bill total does not match its lines');
  return {
    saleId: String(sale.id), invoiceNumber: String(sale.invoice_number), createdAt: String(sale.created_at), testBill: Number(sale.test_bill) === 1,
    title: billTitle(database, { testBill: Number(sale.test_bill) === 1, createdAt: String(sale.created_at) }),
    customerName: sale.customer_name === null ? null : String(sale.customer_name), customerMobile: sale.mobile === null ? null : String(sale.mobile),
    lines, totals, amountInWords: amountInIndianWords(totals.amountPaise),
    payment: {
      method: String(sale.payment_method) as Payment['method'],
      tenderedPaise: sale.tendered_paise === null ? null : Number(sale.tendered_paise), changePaise: Number(sale.change_paise),
    },
  };
}

const rupees = (paise: number) => `₹${formatInvoiceAmount(paise)}`;

/** Plain-text bill for WhatsApp. Test bills say so on the first line. */
export function whatsappMessage(invoice: InvoiceView, shop: ShopProfile): string {
  const date = new Date(invoice.createdAt).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' });
  return [
    ...(invoice.testBill ? ['*TEST BILL – NOT VALID*'] : []),
    `*${shop.brandName ?? shop.name}*`,
    `${invoice.title} ${invoice.invoiceNumber} · ${date}`,
    ...(invoice.customerName ? [`Customer: ${invoice.customerName}`] : []),
    '',
    ...invoice.lines.flatMap(line => [
      `${line.lineNo}. ${line.name} × ${line.quantity} = ${rupees(line.amountPaise)}`,
      ...line.imeis.map(phone => `   IMEI ${phone.imei}${phone.imei2 ? ` / ${phone.imei2}` : ''}`),
    ]),
    '',
    `Taxable: ${rupees(invoice.totals.taxablePaise)}`,
    `CGST: ${rupees(invoice.totals.cgstPaise)} · SGST: ${rupees(invoice.totals.sgstPaise)}`,
    `*Net amount: ${rupees(invoice.totals.amountPaise)}*`,
    `Paid by ${invoice.payment.method.toUpperCase()}`,
    '',
    `GSTIN ${shop.gstin} · ${shop.phone}`,
    'Thank you!',
  ].join('\n');
}

/** WhatsApp click-to-chat link for an Indian mobile number. */
export function whatsappUrl(mobile: string, text: string): string {
  if (!/^[6-9]\d{9}$/.test(mobile)) throw new Error('Mobile number must be 10 digits starting with 6, 7, 8 or 9');
  return `https://wa.me/91${mobile}?text=${encodeURIComponent(text)}`;
}
