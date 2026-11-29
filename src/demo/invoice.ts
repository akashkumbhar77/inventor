import { amountInIndianWords, formatInvoiceAmount } from '../domain/amount-words.js';
import type { Branch, DemoSale } from './store.js';

export { amountInIndianWords, formatInvoiceAmount };

export interface DemoSellerProfile {
  name: string;
  addressLines: readonly string[];
  gstin: string;
  stateName: string;
  stateCode: string;
  contact: string;
  bankName: string;
  accountNo: string;
  branchAndIfsc: string;
}

export interface DemoInvoiceLine {
  slNo: number;
  sku: string;
  name: string;
  detail: string;
  hsnSac: string;
  quantity: number;
  unit: string;
  /** Unit price including GST. */
  ratePaise: number;
  /** Discount including GST, so that rate × quantity − discount = amount exactly. */
  discountPaise: number;
  taxablePaise: number;
  /** CGST + SGST for this line; the HSN summary adds these up, so both always agree. */
  gstPaise: number;
  /** What the customer paid for the line; taxable + GST exactly. */
  amountPaise: number;
}

export interface DemoHsnSummaryRow {
  hsnSac: string;
  taxablePaise: number;
  centralRateLabel: string;
  centralTaxPaise: number;
  stateRateLabel: string;
  stateTaxPaise: number;
  totalTaxPaise: number;
}

export type DemoReferenceBillSection =
  | 'masthead'
  | 'party-details'
  | 'items-table'
  | 'conditions'
  | 'net-amount'
  | 'signature'
  | 'footer';

interface DemoReferenceBlankBillRow {
  kind: 'blank';
  slNo: null;
  sku: null;
  name: null;
  detail: null;
  hsnSac: null;
  quantity: null;
  unit: null;
  ratePaise: null;
  discountPaise: null;
  taxablePaise: null;
  gstPaise: null;
  amountPaise: null;
}

interface DemoReferenceItemBillRow {
  kind: 'item';
  slNo: number;
  sku: string;
  name: string;
  detail: string;
  hsnSac: string;
  quantity: number;
  unit: string;
  ratePaise: number;
  discountPaise: number;
  taxablePaise: number;
  gstPaise: number;
  amountPaise: number;
}

export type DemoReferenceBillRow = DemoReferenceBlankBillRow | DemoReferenceItemBillRow;

export interface DemoReferenceBillPage {
  pageNumber: number;
  pageCount: number;
  rows: DemoReferenceBillRow[];
}

export interface DemoReferenceBillView {
  templateId: 'sairaj-demo-reference-v1';
  fictionalDemoOnly: true;
  metadata: {
    sellerName: string;
    sellerTagline: string;
    sellerAddress: string;
    sellerContact: string;
    gstLabel: string;
    billNo: string;
    dated: string;
    branch: string;
  };
  pagination: {
    rowsPerPage: number;
    pages: DemoReferenceBillPage[];
  };
  totals: {
    totalQuantity: number;
    /** Column totals: each is the exact sum of the item rows. */
    discountPaise: number;
    taxablePaise: number;
    gstPaise: number;
    amountPaise: number;
    /** Net amount paid minus the amount column total; always 0 now that rows carry the amount paid. */
    roundOffPaise: number;
    totalPaise: number;
    amountInWords: string;
  };
  sections: readonly DemoReferenceBillSection[];
}

export interface DemoInvoiceView {
  invoiceNo: string;
  dated: string;
  paymentMode: string;
  destination: string;
  seller: DemoSellerProfile;
  buyerName: string;
  buyerPhone: string;
  buyerState: string;
  buyerStateCode: string;
  placeOfSupply: string;
  lines: DemoInvoiceLine[];
  totalQuantity: number;
  taxableTotalPaise: number;
  cgstTotalPaise: number;
  sgstTotalPaise: number;
  roundOffPaise: number;
  totalTaxPaise: number;
  totalPaise: number;
  amountInWords: string;
  taxAmountInWords: string;
  hsnRows: DemoHsnSummaryRow[];
  referenceBill: DemoReferenceBillView;
}

const REFERENCE_BILL_ROWS_PER_PAGE = 5;
const referenceBillSections: readonly DemoReferenceBillSection[] = [
  'masthead',
  'party-details',
  'items-table',
  'conditions',
  'net-amount',
  'signature',
  'footer',
];

const referenceProfileByBranch: Record<Branch, {
  sellerAddress: string;
  sellerContact: string;
  branch: string;
}> = {
  'branch-a': {
    sellerAddress: 'Shop 12, Sample Market Road, Kothrud, Pune',
    sellerContact: '020-0000-0101',
    branch: 'Kothrud Demo Counter',
  },
  'branch-b': {
    sellerAddress: 'Unit 4, Fictional Arcade, Sample Nagar, Aundh, Pune',
    sellerContact: '020-0000-0202',
    branch: 'Aundh Demo Counter',
  },
};

const sellerByBranch: Record<Branch, DemoSellerProfile> = {
  'branch-a': {
    name: 'STOCKROOM ELECTRONICS - BRANCH A (DEMO)',
    addressLines: [
      'Shop 12, Sample Market Road, Near Demo Chowk',
      'Kothrud, Pune - 411038',
    ],
    gstin: '27AAAAA0000A1Z5 (FICTIONAL DEMO)',
    stateName: 'Maharashtra',
    stateCode: '27',
    contact: '020-0000-0101',
    bankName: 'Demo National Bank (Sample)',
    accountNo: '000000000101',
    branchAndIfsc: 'Pune Demo Branch & DEMO0000101',
  },
  'branch-b': {
    name: 'STOCKROOM ELECTRONICS - BRANCH B (DEMO)',
    addressLines: [
      'Unit 4, Fictional Arcade, Sample Nagar',
      'Aundh, Pune - 411007',
    ],
    gstin: '27AAAAA0000A1Z5 (FICTIONAL DEMO)',
    stateName: 'Maharashtra',
    stateCode: '27',
    contact: '020-0000-0202',
    bankName: 'Demo National Bank (Sample)',
    accountNo: '000000000101',
    branchAndIfsc: 'Pune Demo Branch & DEMO0000101',
  },
};

const hsnByCategory: Record<string, string> = {
  Smartphones: '8517',
  Audio: '8518',
  Laptops: '8471',
  Wearables: '9102',
  Accessories: '8544',
};

const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

export function formatInvoiceDate(isoDate: string): string {
  const parsed = new Date(isoDate);
  if (Number.isNaN(parsed.getTime())) return 'Demo Date';
  const day = String(parsed.getUTCDate()).padStart(2, '0');
  const month = monthNames[parsed.getUTCMonth()] ?? 'Jan';
  const year = String(parsed.getUTCFullYear()).slice(-2);
  return `${day}-${month}-${year}`;
}

function formatReferenceBillDate(isoDate: string): string {
  const parsed = new Date(isoDate);
  if (Number.isNaN(parsed.getTime())) return 'Demo Date';
  const day = String(parsed.getUTCDate()).padStart(2, '0');
  const month = String(parsed.getUTCMonth() + 1).padStart(2, '0');
  return `${day} / ${month} / ${parsed.getUTCFullYear()}`;
}

function buildBlankReferenceRow(): DemoReferenceBillRow {
  return {
    kind: 'blank',
    slNo: null,
    sku: null,
    name: null,
    detail: null,
    hsnSac: null,
    quantity: null,
    unit: null,
    ratePaise: null,
    discountPaise: null,
    taxablePaise: null,
    gstPaise: null,
    amountPaise: null,
  };
}

function buildReferenceBillView(sale: DemoSale, invoiceLines: readonly DemoInvoiceLine[]): DemoReferenceBillView {
  const referenceRows: DemoReferenceBillRow[] = invoiceLines.map(line => {
    return {
      kind: 'item',
      slNo: line.slNo,
      sku: line.sku,
      name: line.name,
      detail: line.detail,
      hsnSac: line.hsnSac,
      quantity: line.quantity,
      unit: line.unit,
      ratePaise: line.ratePaise,
      discountPaise: line.discountPaise,
      taxablePaise: line.taxablePaise,
      gstPaise: line.gstPaise,
      amountPaise: line.amountPaise,
    };
  });
  const pageCount = Math.max(1, Math.ceil(referenceRows.length / REFERENCE_BILL_ROWS_PER_PAGE));
  const pages = Array.from({ length: pageCount }, (_, pageIndex): DemoReferenceBillPage => {
    const itemRows = referenceRows.slice(
      pageIndex * REFERENCE_BILL_ROWS_PER_PAGE,
      (pageIndex + 1) * REFERENCE_BILL_ROWS_PER_PAGE,
    );
    const blankRows = Array.from(
      { length: REFERENCE_BILL_ROWS_PER_PAGE - itemRows.length },
      buildBlankReferenceRow,
    );
    return {
      pageNumber: pageIndex + 1,
      pageCount,
      rows: [...itemRows, ...blankRows],
    };
  });
  const profile = referenceProfileByBranch[sale.branch];

  return {
    templateId: 'sairaj-demo-reference-v1',
    fictionalDemoOnly: true,
    metadata: {
      sellerName: 'Sairaj Demo Mobile Store & Electronics',
      sellerTagline: 'Dealers in all types of electronic home appliances',
      sellerAddress: profile.sellerAddress,
      sellerContact: profile.sellerContact,
      gstLabel: 'Demo GST details shown only for layout reference',
      billNo: sale.invoiceNo.split('/').at(-1) ?? sale.invoiceNo,
      dated: formatReferenceBillDate(sale.issuedAt),
      branch: profile.branch,
    },
    pagination: {
      rowsPerPage: REFERENCE_BILL_ROWS_PER_PAGE,
      pages,
    },
    totals: {
      totalQuantity: invoiceLines.reduce((sum, line) => sum + line.quantity, 0),
      discountPaise: invoiceLines.reduce((sum, line) => sum + line.discountPaise, 0),
      taxablePaise: invoiceLines.reduce((sum, line) => sum + line.taxablePaise, 0),
      gstPaise: invoiceLines.reduce((sum, line) => sum + line.gstPaise, 0),
      amountPaise: invoiceLines.reduce((sum, line) => sum + line.amountPaise, 0),
      roundOffPaise: sale.totalPaise - invoiceLines.reduce((sum, line) => sum + line.amountPaise, 0),
      totalPaise: sale.totalPaise,
      amountInWords: amountInIndianWords(sale.totalPaise),
    },
    sections: referenceBillSections,
  };
}

export function buildDemoInvoice(sale: DemoSale): DemoInvoiceView {
  const hsnTotals = new Map<string, { taxablePaise: number; gstPaise: number }>();
  const lines: DemoInvoiceLine[] = sale.lines.map((line, index) => {
    const hsnSac = hsnByCategory[line.category] ?? '8543';
    // Every row must add up on paper, with the amount equal to what the customer paid:
    // rate (incl. GST) × qty − discount (incl. GST) = amount, and taxable + GST = amount.
    // GST is worked back out of the GST-inclusive amount, so no paise are left over for a round-off.
    const amountPaise = line.lineTotalPaise;
    const taxablePaise = Math.round((amountPaise * 100) / 118);
    const gstPaise = amountPaise - taxablePaise;
    const totals = hsnTotals.get(hsnSac) ?? { taxablePaise: 0, gstPaise: 0 };
    hsnTotals.set(hsnSac, { taxablePaise: totals.taxablePaise + taxablePaise, gstPaise: totals.gstPaise + gstPaise });
    return {
      slNo: index + 1,
      sku: line.sku,
      name: line.name,
      detail: line.detail,
      hsnSac,
      quantity: line.quantity,
      unit: 'PCS',
      ratePaise: line.unitPricePaise,
      discountPaise: line.discountPaise,
      taxablePaise,
      gstPaise,
      amountPaise,
    };
  });

  const hsnRows: DemoHsnSummaryRow[] = [...hsnTotals.entries()].map(([hsnSac, { taxablePaise, gstPaise }]) => {
    // The summary splits exactly the GST the rows show; an odd paisa goes to SGST.
    const centralTaxPaise = Math.floor(gstPaise / 2);
    const stateTaxPaise = gstPaise - centralTaxPaise;
    return {
      hsnSac,
      taxablePaise,
      centralRateLabel: '9%',
      centralTaxPaise,
      stateRateLabel: '9%',
      stateTaxPaise,
      totalTaxPaise: centralTaxPaise + stateTaxPaise,
    };
  });

  const totalQuantity = lines.reduce((sum, line) => sum + line.quantity, 0);
  const taxableTotalPaise = hsnRows.reduce((sum, row) => sum + row.taxablePaise, 0);
  const cgstTotalPaise = hsnRows.reduce((sum, row) => sum + row.centralTaxPaise, 0);
  const sgstTotalPaise = hsnRows.reduce((sum, row) => sum + row.stateTaxPaise, 0);
  const totalTaxPaise = cgstTotalPaise + sgstTotalPaise;
  const roundOffPaise = sale.totalPaise - (taxableTotalPaise + totalTaxPaise);

  return {
    invoiceNo: sale.invoiceNo,
    dated: formatInvoiceDate(sale.issuedAt),
    paymentMode: 'Demo / Unrecorded',
    destination: 'Pune',
    seller: sellerByBranch[sale.branch],
    buyerName: sale.buyerName,
    buyerPhone: sale.buyerPhone,
    buyerState: 'Maharashtra',
    buyerStateCode: '27',
    placeOfSupply: 'Maharashtra',
    lines,
    totalQuantity,
    taxableTotalPaise,
    cgstTotalPaise,
    sgstTotalPaise,
    roundOffPaise,
    totalTaxPaise,
    totalPaise: sale.totalPaise,
    amountInWords: amountInIndianWords(sale.totalPaise),
    taxAmountInWords: amountInIndianWords(totalTaxPaise),
    hsnRows,
    referenceBill: buildReferenceBillView(sale, lines),
  };
}
