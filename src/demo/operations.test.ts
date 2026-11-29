import { describe, expect, it } from 'vitest';
import { DemoStore, type Branch, type DemoProduct } from './store.js';

const products: DemoProduct[] = [
  { sku: 'CABLE', name: 'Cable', detail: 'Demo', category: 'Accessories', pricePaise: 129900, stocks: { 'branch-a': 10, 'branch-b': 3 }, reorder: 2, icon: 'accessory' },
];

function setup() {
  const store = new DemoStore(products);
  const generation = store.generation();
  let id = 0;
  const op = () => ({ generation, operationId: `op-${++id}` });
  const stock = (branch: Branch, sku = 'CABLE') => store.catalog().find(product => product.sku === sku)!.stocks[branch];
  /** Ledger invariant: initial stock plus all movements equals current stock. */
  const ledgerBalances = () => {
    const { movements } = store.records();
    for (const branch of ['branch-a', 'branch-b'] as const) {
      for (const product of store.catalog()) {
        const initial = products.find(item => item.sku === product.sku)?.stocks[branch] ?? 0;
        const moved = movements.filter(move => move.branch === branch && move.sku === product.sku).reduce((sum, move) => sum + move.change, 0);
        expect(initial + moved).toBe(product.stocks[branch]);
      }
    }
  };
  return { store, generation, op, stock, ledgerBalances };
}

describe('demo product setup and receiving', () => {
  it('creates a product with no stock, then receives stock with a movement', () => {
    const { store, op, stock, ledgerBalances } = setup();
    const created = store.createProduct({ ...op(), sku: 'demo-charger-01', name: 'Charger', category: 'Accessories', pricePaise: 149900, reorder: 3 });
    expect(created).toMatchObject({ sku: 'DEMO-CHARGER-01', stocks: { 'branch-a': 0, 'branch-b': 0 }, icon: 'accessory' });
    expect(() => store.createProduct({ ...op(), sku: 'DEMO-CHARGER-01', name: 'Other', category: 'Audio', pricePaise: 100, reorder: 0 })).toThrow(/already exists/);

    const receive = { ...op(), branch: 'branch-a' as const, sku: 'DEMO-CHARGER-01', quantity: 5, supplierReference: 'Fictional supplier' };
    expect(store.receiveStock(receive).receiptNo).toBe('RC/DEMO/0001');
    expect(store.receiveStock(receive).receiptNo).toBe('RC/DEMO/0001');
    expect(stock('branch-a', 'DEMO-CHARGER-01')).toBe(5);
    expect(store.records().movements[0]).toMatchObject({ kind: 'receipt', change: 5, balanceAfter: 5, reference: 'RC/DEMO/0001' });
    ledgerBalances();
  });

  it('rejects invalid receiving without changing stock', () => {
    const { store, op, stock } = setup();
    expect(() => store.receiveStock({ ...op(), branch: 'branch-a', sku: 'NOPE', quantity: 1 })).toThrow();
    expect(() => store.receiveStock({ ...op(), branch: 'branch-a', sku: 'CABLE', quantity: 0 })).toThrow();
    expect(stock('branch-a')).toBe(10);
    expect(store.records().movements).toHaveLength(0);
  });

  it('rejects reusing an operation ID for different content', () => {
    const { store, generation, stock } = setup();
    store.receiveStock({ generation, operationId: 'same', branch: 'branch-a', sku: 'CABLE', quantity: 1 });
    expect(() => store.receiveStock({ generation, operationId: 'same', branch: 'branch-a', sku: 'CABLE', quantity: 2 })).toThrow(/Conflicting/);
    expect(stock('branch-a')).toBe(11);
  });
});

describe('demo returns', () => {
  it('returns resaleable items to stock, keeps unfit items out and caps at the quantity sold', () => {
    const { store, generation, op, stock, ledgerBalances } = setup();
    store.checkout({ generation, checkoutId: 'sale-1', branch: 'branch-a', lines: [{ sku: 'CABLE', quantity: 3 }] });
    expect(stock('branch-a')).toBe(7);

    const result = store.returnItems({ ...op(), branch: 'branch-a', checkoutId: 'sale-1', lines: [{ sku: 'CABLE', quantity: 1, resaleable: true }, { sku: 'CABLE', quantity: 1, resaleable: false }] });
    expect(result).toMatchObject({ returnNo: 'RT/DEMO/0001', invoiceNo: 'SR/DEMO/0001' });
    expect(result.lines.map(line => line.valuePaise)).toEqual([129900, 129900]);
    expect(stock('branch-a')).toBe(8);
    expect(store.records().sales[0]?.returned).toEqual({ CABLE: 2 });

    expect(() => store.returnItems({ ...op(), branch: 'branch-a', checkoutId: 'sale-1', lines: [{ sku: 'CABLE', quantity: 2, resaleable: true }] })).toThrow(/more/);
    expect(() => store.returnItems({ ...op(), branch: 'branch-b', checkoutId: 'sale-1', lines: [{ sku: 'CABLE', quantity: 1, resaleable: true }] })).toThrow(/branch/);
    expect(stock('branch-a')).toBe(8);
    ledgerBalances();
  });
});

describe('demo transfers (delivery plan scenario C)', () => {
  it('dispatches, requires sync before receipt and records a shortfall without counting units twice', () => {
    const { store, generation, op, stock, ledgerBalances } = setup();
    const dispatched = store.dispatchTransfer({ ...op(), from: 'branch-a', sku: 'CABLE', quantity: 4 });
    expect(dispatched).toMatchObject({ transferNo: 'TR/DEMO/0001', to: 'branch-b', status: 'in-transit', synced: false });
    expect([stock('branch-a'), stock('branch-b')]).toEqual([6, 3]);

    expect(() => store.receiveTransfer({ ...op(), branch: 'branch-b', transferNo: 'TR/DEMO/0001', acceptedQuantity: 3 })).toThrow(/not synchronized/);
    store.syncTransfer({ generation, transferNo: 'TR/DEMO/0001' });
    expect(() => store.receiveTransfer({ ...op(), branch: 'branch-a', transferNo: 'TR/DEMO/0001', acceptedQuantity: 3 })).toThrow(/Only Branch B/);

    const receive = { ...op(), branch: 'branch-b' as const, transferNo: 'TR/DEMO/0001', acceptedQuantity: 3 };
    expect(store.receiveTransfer(receive)).toMatchObject({ status: 'discrepancy', acceptedQuantity: 3, shortQuantity: 1 });
    expect(store.receiveTransfer(receive).status).toBe('discrepancy');
    expect([stock('branch-a'), stock('branch-b')]).toEqual([6, 6]);
    expect(() => store.receiveTransfer({ ...op(), branch: 'branch-b', transferNo: 'TR/DEMO/0001', acceptedQuantity: 1 })).toThrow(/already received/);
    ledgerBalances();
  });

  it('rejects dispatching more than the branch holds', () => {
    const { store, op, stock } = setup();
    expect(() => store.dispatchTransfer({ ...op(), from: 'branch-b', sku: 'CABLE', quantity: 4 })).toThrow(/Only 3/);
    expect(stock('branch-b')).toBe(3);
  });
});

describe('demo reset', () => {
  it('clears every record and rejects operations from the earlier generation', () => {
    const { store, op } = setup();
    store.receiveStock({ ...op(), branch: 'branch-a', sku: 'CABLE', quantity: 2 });
    const stale = op();
    store.reset();
    expect(store.records()).toEqual({ movements: [], sales: [], receipts: [], returns: [], transfers: [] });
    expect(() => store.receiveStock({ ...stale, branch: 'branch-a', sku: 'CABLE', quantity: 2 })).toThrow(/reset/);
  });
});

describe('demo product barcodes', () => {
  it('stores a valid barcode and rejects invalid or duplicate codes', () => {
    const { store, op } = setup();
    expect(store.createProduct({ ...op(), sku: 'DEMO-CHARGER-01', barcode: ' 2004000000099 ', name: 'Charger', category: 'Accessories', pricePaise: 149900, reorder: 3 }).barcodes).toEqual(['2004000000099']);
    expect(() => store.createProduct({ ...op(), sku: 'DEMO-CHARGER-02', barcode: '2004000000099', name: 'Charger 2', category: 'Accessories', pricePaise: 149900, reorder: 3 })).toThrow(/already used/);
    expect(() => store.createProduct({ ...op(), sku: 'DEMO-CHARGER-03', barcode: '2004000000098', name: 'Charger 3', category: 'Accessories', pricePaise: 149900, reorder: 3 })).toThrow(/check digit/);
    expect(() => store.createProduct({ ...op(), sku: 'DEMO-CHARGER-04', barcode: 'CABLE', name: 'Charger 4', category: 'Accessories', pricePaise: 149900, reorder: 3 })).toThrow(/already used/);
  });
});

describe('linking barcodes to existing products', () => {
  it('adds a second code, is safe to retry and refuses codes used elsewhere', () => {
    const { store, op } = setup();
    const link = { ...op(), sku: 'CABLE', barcode: '2004000000082' };
    expect(store.linkBarcode(link).barcodes).toEqual(['2004000000082']);
    expect(store.linkBarcode(link).barcodes).toEqual(['2004000000082']);
    expect(store.linkBarcode({ ...op(), sku: 'CABLE', barcode: '8901234567890' }).barcodes).toEqual(['2004000000082', '8901234567890']);
    store.createProduct({ ...op(), sku: 'OTHER', name: 'Other', category: 'Audio', pricePaise: 100, reorder: 0 });
    expect(() => store.linkBarcode({ ...op(), sku: 'OTHER', barcode: '2004000000082' })).toThrow(/already used by Cable/);
    expect(() => store.linkBarcode({ ...op(), sku: 'OTHER', barcode: '2004000000083' })).toThrow(/check digit/);
    expect(() => store.linkBarcode({ ...op(), sku: 'NOPE', barcode: '2004000000099' })).toThrow();
  });
});


describe('demo discounts', () => {
  it('records the discount, salesperson and net total, and values returns at the price paid', () => {
    const { store, generation, op, ledgerBalances } = setup();
    // 3 × ₹1,299 = ₹3,897; ₹100 off → ₹3,797, which does not split evenly into 3 units.
    const sold = store.checkout({ generation, checkoutId: 'sale-d', branch: 'branch-a', salespersonName: ' Asha ', lines: [{ sku: 'CABLE', quantity: 3, discount: { kind: 'amount', paise: 10000 } }] });
    expect(sold).toMatchObject({ salespersonName: 'Asha', totalPaise: 379700 });
    expect(sold.lines[0]).toMatchObject({ unitPricePaise: 129900, discount: { kind: 'amount', paise: 10000 }, discountPaise: 10000, lineTotalPaise: 379700 });
    expect(store.records().movements.find(move => move.reference === sold.invoiceNo)?.note).toBe('Discount ₹100 (−₹100)');

    // Returned one at a time, the values add up to exactly what was paid.
    const values = [1, 2, 3].map(() => store.returnItems({ ...op(), branch: 'branch-a', checkoutId: 'sale-d', lines: [{ sku: 'CABLE', quantity: 1, resaleable: true }] }).lines[0]!.valuePaise);
    expect(values).toEqual([126567, 126566, 126567]);
    expect(values.reduce((sum, value) => sum + value, 0)).toBe(379700);
    ledgerBalances();
  });

  it('needs a salesperson for a discount and treats a changed discount on retry as a conflict', () => {
    const { store, generation, stock } = setup();
    const request = { generation, checkoutId: 'sale-e', branch: 'branch-a' as const, lines: [{ sku: 'CABLE', quantity: 1, discount: { kind: 'percent' as const, basisPoints: 1000 } }] };
    expect(() => store.checkout(request)).toThrow(/salesperson/);
    expect(stock('branch-a')).toBe(10);
    expect(store.checkout({ ...request, salespersonName: 'Asha' }).totalPaise).toBe(116910);
    expect(store.checkout({ ...request, salespersonName: 'Asha' }).invoiceNo).toBe('SR/DEMO/0001');
    expect(() => store.checkout({ ...request, salespersonName: 'Asha', lines: [{ sku: 'CABLE', quantity: 1, discount: { kind: 'percent', basisPoints: 2000 } }] })).toThrow(/Conflicting/);
    expect(() => store.checkout({ ...request, checkoutId: 'sale-f', salespersonName: 'Asha', lines: [{ sku: 'CABLE', quantity: 1, discount: { kind: 'amount', paise: 129901 } }] })).toThrow(/more than the line price/);
    expect(stock('branch-a')).toBe(9);
  });
});
