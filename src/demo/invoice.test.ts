import { describe, expect, it } from 'vitest';
import { amountInIndianWords, buildDemoInvoice, formatInvoiceAmount, formatInvoiceDate } from './invoice.js';
import type { DemoSale } from './store.js';

type ReferenceBillRow = {
  kind: 'item' | 'blank';
  slNo: number | null;
  sku: string | null;
  taxablePaise: number | null;
  gstPaise: number | null;
  amountPaise: number | null;
};

type ReferenceBillPage = {
  pageNumber: number;
  pageCount: number;
  rows: ReferenceBillRow[];
};

type ReferenceBillView = ReturnType<typeof buildDemoInvoice> & {
  referenceBill: {
    templateId: 'sairaj-demo-reference-v1';
    fictionalDemoOnly: boolean;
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
      pages: ReferenceBillPage[];
    };
    totals: {
      totalQuantity: number;
      totalPaise: number;
      amountInWords: string;
    };
    sections: string[];
  };
};

const referenceSale: DemoSale = {
  checkoutId: 'reference-bill-sale',
  invoiceNo: 'SR/DEMO/1782',
  issuedAt: '2026-11-21T10:15:00.000Z',
  branch: 'branch-a',
  buyerName: 'Walk-in Customer (Demo)',
  buyerPhone: '90000 00000',
  salespersonName: '',
  totalPaise: 3059800,
  lines: [
    {
      sku: 'DEMO-PHONE-X',
      name: 'Demo Smartphone 5G',
      detail: '8GB / 256GB · Midnight sample finish',
      category: 'Smartphones',
      quantity: 1,
      unitPricePaise: 2800000,
      discountPaise: 0,
      lineTotalPaise: 2800000,
    },
    {
      sku: 'DEMO-CABLE-X',
      name: 'USB-C fast charging cable',
      detail: '1 metre · Black · fictional sample',
      category: 'Accessories',
      quantity: 2,
      unitPricePaise: 129900,
      discountPaise: 0,
      lineTotalPaise: 259800,
    },
  ],
};

describe('reference demo bill model', () => {
  it('provides fixed fictional masthead metadata from the approved template', () => {
    const invoice = buildDemoInvoice(referenceSale) as ReferenceBillView;

    expect(invoice.referenceBill?.metadata).toMatchObject({
      sellerName: 'Sairaj Demo Mobile Store & Electronics',
      sellerTagline: 'Dealers in all types of electronic home appliances',
      sellerAddress: 'Shop 12, Sample Market Road, Kothrud, Pune',
      sellerContact: '020-0000-0101',
      gstLabel: 'Demo GST details shown only for layout reference',
      billNo: '1782',
      dated: '21 / 11 / 2026',
      branch: 'Kothrud Demo Counter',
    });
    expect(invoice.referenceBill?.fictionalDemoOnly).toBe(true);
    expect(invoice.referenceBill?.templateId).toBe('sairaj-demo-reference-v1');
  });

  it('builds deterministic five-row pages with blank filler rows', () => {
    const invoice = buildDemoInvoice(referenceSale) as ReferenceBillView;
    const [page] = invoice.referenceBill?.pagination.pages ?? [];

    expect(invoice.referenceBill?.pagination.rowsPerPage).toBe(5);
    expect(invoice.referenceBill?.pagination.pages).toHaveLength(1);
    expect(page).toMatchObject({ pageNumber: 1, pageCount: 1 });
    expect(page?.rows.map(row => row.kind)).toEqual(['item', 'item', 'blank', 'blank', 'blank']);
    expect(page?.rows.map(row => row.slNo)).toEqual([1, 2, null, null, null]);
  });

  it('paginates additional reference rows without changing the fixed page shape', () => {
    const sixLineSale: DemoSale = {
      ...referenceSale,
      invoiceNo: 'SR/DEMO/1783',
      checkoutId: 'reference-pagination-sale',
      totalPaise: 600,
      lines: Array.from({ length: 6 }, (_, index) => ({
        sku: `DEMO-PAGE-${index + 1}`,
        name: `Demo accessory ${index + 1}`,
        detail: 'Fictional pagination row',
        category: 'Accessories',
        quantity: 1,
        unitPricePaise: 100,
        discountPaise: 0,
        lineTotalPaise: 100,
      })),
    };
    const invoice = buildDemoInvoice(sixLineSale) as ReferenceBillView;
    const pages = invoice.referenceBill?.pagination.pages ?? [];

    expect(pages).toHaveLength(2);
    expect(pages.map(page => page.rows.length)).toEqual([5, 5]);
    expect(pages.map(page => page.rows.filter(row => row.kind === 'item').length)).toEqual([5, 1]);
    expect(pages.map(page => [page.pageNumber, page.pageCount])).toEqual([[1, 2], [2, 2]]);
  });

  it('preserves item calculations, the grand total and amount words in the reference model', () => {
    const invoice = buildDemoInvoice(referenceSale) as ReferenceBillView;
    const itemRows = invoice.referenceBill?.pagination.pages.flatMap(page => page.rows).filter(row => row.kind === 'item') ?? [];

    expect(itemRows.map(row => ({
      sku: row.sku,
      ratePaise: row.ratePaise,
      discountPaise: row.discountPaise,
      taxablePaise: row.taxablePaise,
      gstPaise: row.gstPaise,
      amountPaise: row.amountPaise,
    }))).toEqual([
      // Rate and discount include GST; amount = what was paid; taxable = amount / 1.18; GST = the rest.
      { sku: 'DEMO-PHONE-X', ratePaise: 2800000, discountPaise: 0, taxablePaise: 2372881, gstPaise: 427119, amountPaise: 2800000 },
      // 2 × ₹1,299 = ₹2,598.00; taxable ₹2,201.69; GST ₹396.31.
      { sku: 'DEMO-CABLE-X', ratePaise: 129900, discountPaise: 0, taxablePaise: 220169, gstPaise: 39631, amountPaise: 259800 },
    ]);
    // Item-table GST must add up to the HSN summary, HSN by HSN.
    for (const hsn of invoice.hsnRows) {
      const itemGst = itemRows.filter(row => row.hsnSac === hsn.hsnSac).reduce((sum, row) => sum + (row.gstPaise ?? 0), 0);
      expect(itemGst).toBe(hsn.totalTaxPaise);
    }
    expect(invoice.referenceBill?.totals).toEqual({
      totalQuantity: 3,
      discountPaise: 0,
      taxablePaise: 2593050,
      gstPaise: 466750,
      amountPaise: 3059800,
      roundOffPaise: 0,
      totalPaise: 3059800,
      amountInWords: 'INR Thirty Thousand Five Hundred Ninety Eight Only',
    });
  });

  it('exposes every approved visual reference section in order', () => {
    const invoice = buildDemoInvoice(referenceSale) as ReferenceBillView;

    expect(invoice.referenceBill?.sections).toEqual([
      'masthead',
      'party-details',
      'items-table',
      'conditions',
      'net-amount',
      'signature',
      'footer',
    ]);
  });
});

describe('demo bill layout and calculation', () => {
  it('works GST back out of the GST-inclusive price so the bill needs no round-off', () => {
    const sale: DemoSale = {
      checkoutId: 'sale-28k',
      invoiceNo: 'SR/DEMO/0001',
      issuedAt: '2026-11-21T10:15:00.000Z',
      branch: 'branch-a',
      buyerName: 'Walk-in Customer (Demo)',
      buyerPhone: '90000 00000',
      salespersonName: '',
      totalPaise: 2800000,
      lines: [
        {
          sku: 'DEMO-PHONE-X',
          name: 'Demo Smartphone 5G (8GB, 256GB)',
          detail: 'Sample Midnight Finish',
          category: 'Smartphones',
          quantity: 1,
          unitPricePaise: 2800000,
          discountPaise: 0,
          lineTotalPaise: 2800000,
        },
      ],
    };

    const invoice = buildDemoInvoice(sale);
    expect(invoice.dated).toBe('21-Nov-26');
    expect(invoice.totalQuantity).toBe(1);
    expect(invoice.lines[0]).toMatchObject({
      slNo: 1,
      hsnSac: '8517',
      // ₹28,000 incl. GST: taxable ₹28,000 / 1.18 = ₹23,728.81, GST the remaining ₹4,271.19 (odd paisa to SGST).
      ratePaise: 2800000,
      taxablePaise: 2372881,
      gstPaise: 427119,
      amountPaise: 2800000,
    });
    expect(invoice.taxableTotalPaise).toBe(2372881);
    expect(invoice.cgstTotalPaise).toBe(213559);
    expect(invoice.sgstTotalPaise).toBe(213560);
    expect(invoice.roundOffPaise).toBe(0);
    expect(invoice.totalTaxPaise).toBe(427119);
    expect(invoice.totalPaise).toBe(2800000);
    expect(invoice.taxableTotalPaise + invoice.cgstTotalPaise + invoice.sgstTotalPaise + invoice.roundOffPaise).toBe(sale.totalPaise);
    expect(invoice.amountInWords).toBe('INR Twenty Eight Thousand Only');
    expect(invoice.taxAmountInWords).toBe('INR Four Thousand Two Hundred Seventy One and Nineteen Paise Only');
  });

  it('groups multiple items by HSN/SAC and preserves exact grand total across quantities', () => {
    const sale: DemoSale = {
      checkoutId: 'sale-multi',
      invoiceNo: 'SR/DEMO/0002',
      issuedAt: '2026-11-21T12:00:00.000Z',
      branch: 'branch-b',
      buyerName: 'Sample Buyer',
      buyerPhone: '',
      salespersonName: '',
      totalPaise: 5258800,
      lines: [
        { sku: 'DEMO-CABLE-01', name: 'USB-C cable', detail: '1 metre · Black', category: 'Accessories', quantity: 2, unitPricePaise: 129900, discountPaise: 0, lineTotalPaise: 259800 },
        { sku: 'DEMO-PHONE-01', name: 'Demo smartphone', detail: '128 GB · Graphite', category: 'Smartphones', quantity: 1, unitPricePaise: 4999000, discountPaise: 0, lineTotalPaise: 4999000 },
      ],
    };

    const invoice = buildDemoInvoice(sale);
    expect(invoice.totalQuantity).toBe(3);
    expect(invoice.hsnRows.map(row => row.hsnSac)).toEqual(['8544', '8517']);
    expect(invoice.taxableTotalPaise + invoice.cgstTotalPaise + invoice.sgstTotalPaise + invoice.roundOffPaise).toBe(5258800);
    expect(invoice.seller.name).toContain('BRANCH B');
    expect(invoice.seller.gstin).toContain('DEMO');
  });

  it('keeps a large quantity exact, with no round-off', () => {
    const sale: DemoSale = {
      checkoutId: 'sale-bulk',
      invoiceNo: 'SR/DEMO/0003',
      issuedAt: '2026-11-21T12:00:00.000Z',
      branch: 'branch-a',
      buyerName: 'Sample Buyer',
      buyerPhone: '',
      salespersonName: '',
      totalPaise: 12990000,
      lines: [{ sku: 'DEMO-CABLE-01', name: 'USB-C cable', detail: '1 metre · Black', category: 'Accessories', quantity: 100, unitPricePaise: 129900, discountPaise: 0, lineTotalPaise: 12990000 }],
    };

    const invoice = buildDemoInvoice(sale);
    // 100 × ₹1,299 = ₹1,29,900.00 paid; taxable ₹1,10,084.75; GST ₹19,815.25.
    expect(invoice.lines[0]).toMatchObject({ ratePaise: 129900, discountPaise: 0, taxablePaise: 11008475, gstPaise: 1981525, amountPaise: 12990000 });
    expect(invoice.referenceBill.totals).toMatchObject({ amountPaise: 12990000, roundOffPaise: 0, totalPaise: 12990000 });
  });

  it('formats Indian Rupee words and invoice numbers cleanly across scales', () => {
    expect(amountInIndianWords(0)).toBe('INR Zero Only');
    expect(amountInIndianWords(1234567800)).toBe('INR One Crore Twenty Three Lakh Forty Five Thousand Six Hundred Seventy Eight Only');
    expect(formatInvoiceAmount(2372881)).toBe('23,728.81');
    expect(formatInvoiceDate('invalid-date')).toBe('Demo Date');
  });

  it('taxes the discounted amount and shows the discount on the bill', () => {
    const sale: DemoSale = {
      ...referenceSale,
      checkoutId: 'sale-discount',
      salespersonName: 'Asha',
      totalPaise: 233820,
      lines: [{ sku: 'DEMO-CABLE-X', name: 'USB-C cable', detail: '1 metre', category: 'Accessories', quantity: 2, unitPricePaise: 129900, discount: { kind: 'percent', basisPoints: 1000 }, discountPaise: 25980, lineTotalPaise: 233820 }],
    };
    const invoice = buildDemoInvoice(sale) as ReferenceBillView;
    const row = invoice.referenceBill?.pagination.pages[0]?.rows[0];
    // ₹1,299 × 2 = ₹2,598.00 − ₹259.80 discount (incl. GST) = ₹2,338.20 paid; taxable ₹1,981.53; GST ₹356.67.
    expect(row).toMatchObject({ ratePaise: 129900, discountPaise: 25980, taxablePaise: 198153, gstPaise: 35667, amountPaise: 233820 });
    expect(row?.gstPaise).toBe(invoice.hsnRows[0]?.totalTaxPaise);
    expect(invoice.referenceBill?.totals).toMatchObject({ discountPaise: 25980, amountPaise: 233820, roundOffPaise: 0, totalPaise: 233820 });
  });

  it('adds up on paper for every row and column, across many generated bills', () => {
    const prices = [99, 1999, 49900, 129900, 149950, 2999000, 4999000, 11490000];
    const categories = ['Accessories', 'Audio', 'Smartphones', 'Laptops', 'Wearables'];
    let seed = 7;
    const next = (limit: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % limit; };
    for (let bill = 0; bill < 400; bill += 1) {
      const lines = Array.from({ length: 1 + next(6) }, (_, index) => {
        const unitPricePaise = prices[next(prices.length)]!;
        const quantity = 1 + next(index === 0 ? 150 : 5);
        const gross = unitPricePaise * quantity;
        const discountPaise = next(3) === 0 ? 0 : next(2) === 0 ? Math.round(gross * (1 + next(10_000)) / 10_000) : 1 + next(gross);
        return { sku: `SKU-${index}`, name: `Item ${index}`, detail: '', category: categories[next(categories.length)]!, quantity, unitPricePaise, discountPaise, lineTotalPaise: gross - discountPaise };
      });
      const sale: DemoSale = { ...referenceSale, checkoutId: `gen-${bill}`, lines, totalPaise: lines.reduce((sum, line) => sum + line.lineTotalPaise, 0) };
      const invoice = buildDemoInvoice(sale) as ReferenceBillView;
      const rows = invoice.referenceBill!.pagination.pages.flatMap(page => page.rows).filter(row => row.kind === 'item');
      const totals = invoice.referenceBill!.totals;
      for (const row of rows) {
        expect(row.ratePaise! * row.quantity! - row.discountPaise!).toBe(row.amountPaise);
        expect(row.taxablePaise! + row.gstPaise!).toBe(row.amountPaise);
        // GST is 18% of taxable to within one paisa.
        expect(Math.abs(row.gstPaise! - (row.taxablePaise! * 18) / 100)).toBeLessThanOrEqual(1);
        expect(row.discountPaise).toBeGreaterThanOrEqual(0);
        expect(row.taxablePaise).toBeGreaterThanOrEqual(0);
      }
      expect(rows.reduce((sum, row) => sum + row.discountPaise!, 0)).toBe(totals.discountPaise);
      expect(rows.reduce((sum, row) => sum + row.taxablePaise!, 0)).toBe(totals.taxablePaise);
      expect(rows.reduce((sum, row) => sum + row.gstPaise!, 0)).toBe(totals.gstPaise);
      expect(rows.reduce((sum, row) => sum + row.amountPaise!, 0)).toBe(totals.amountPaise);
      expect(totals.amountPaise + totals.roundOffPaise).toBe(sale.totalPaise);
      expect(invoice.hsnRows.reduce((sum, hsn) => sum + hsn.totalTaxPaise, 0)).toBe(totals.gstPaise);
      expect(totals.roundOffPaise).toBe(0);
      expect(totals.amountPaise).toBe(sale.totalPaise);
      for (const hsn of invoice.hsnRows) expect(hsn.centralTaxPaise + hsn.stateTaxPaise).toBe(hsn.totalTaxPaise);
    }
  });
});
