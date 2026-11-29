import { describe, expect, it } from 'vitest';
import { DemoStore, type DemoProduct, type DemoSaleRequest } from './store.js';

const products: DemoProduct[] = [
  { sku: 'CABLE', name: 'Cable', detail: 'Demo', category: 'Accessories', pricePaise: 129900, stocks: { 'branch-a': 10, 'branch-b': 3 }, reorder: 2, icon: 'accessory' },
  { sku: 'PHONE', name: 'Phone', detail: 'Demo', category: 'Smartphones', pricePaise: 4999000, stocks: { 'branch-a': 2, 'branch-b': 4 }, reorder: 1, icon: 'phone' },
];
const sale: Omit<DemoSaleRequest, 'generation'> = { checkoutId: 'demo-checkout-1', branch: 'branch-a', lines: [{ sku: 'CABLE', quantity: 2 }, { sku: 'PHONE', quantity: 1 }] };

describe('same-machine demo store', () => {
  it('updates stock and returns immutable line snapshots for a printed receipt', () => {
    const store = new DemoStore(products);
    const completed = store.checkout({ ...sale, buyerName: '  Demo Buyer  ', buyerPhone: ' 90000 00000 ', generation: store.generation() });
    expect(completed).toMatchObject({
      checkoutId: sale.checkoutId,
      invoiceNo: 'SR/DEMO/0001',
      branch: sale.branch,
      buyerName: 'Demo Buyer',
      buyerPhone: '90000 00000',
      totalPaise: 5258800,
    });
    expect(Date.parse(completed.issuedAt)).not.toBeNaN();
    expect(completed.lines).toEqual([
      { sku: 'CABLE', name: 'Cable', detail: 'Demo', category: 'Accessories', quantity: 2, unitPricePaise: 129900, discountPaise: 0, lineTotalPaise: 259800 },
      { sku: 'PHONE', name: 'Phone', detail: 'Demo', category: 'Smartphones', quantity: 1, unitPricePaise: 4999000, discountPaise: 0, lineTotalPaise: 4999000 },
    ]);
    completed.lines[0]!.name = 'Changed';
    expect(store.checkout({ ...sale, buyerName: 'Demo Buyer', buyerPhone: '90000 00000', generation: store.generation() })).toMatchObject({
      invoiceNo: 'SR/DEMO/0001',
      issuedAt: completed.issuedAt,
    });
    expect(store.checkout({ ...sale, buyerName: 'Demo Buyer', buyerPhone: '90000 00000', generation: store.generation() }).lines[0]?.name).toBe('Cable');
    expect(store.catalog().map(product => product.stocks)).toEqual([{ 'branch-a': 8, 'branch-b': 3 }, { 'branch-a': 1, 'branch-b': 4 }]);
  });

  it('does not apply the same checkout twice and rejects conflicting retries', () => {
    const store = new DemoStore(products);
    const request = { ...sale, generation: store.generation() };
    expect(store.checkout(request)).toEqual(store.checkout(request));
    expect(() => store.checkout({ ...request, lines: [{ sku: 'CABLE', quantity: 1 }] })).toThrow();
    expect(store.catalog()[0]?.stocks['branch-a']).toBe(8);
  });

  it('rejects invalid or unavailable items without changing any stock', () => {
    const store = new DemoStore(products);
    expect(() => store.checkout({ ...sale, generation: store.generation(), lines: [{ sku: 'CABLE', quantity: 1 }, { sku: 'PHONE', quantity: 3 }] })).toThrow();
    expect(store.catalog()).toEqual(products);
  });

  it('does not allow callers to mutate stored catalog data', () => {
    const store = new DemoStore(products);
    const first = store.catalog();
    first[0]!.stocks['branch-a'] = 0;
    expect(store.catalog()[0]?.stocks['branch-a']).toBe(10);
  });

  it('restores only the fictional starting data when reset', () => {
    const store = new DemoStore(products);
    store.checkout({ ...sale, generation: store.generation() });
    store.reset();
    expect(store.catalog()).toEqual(products);
    expect(store.checkout({ ...sale, generation: store.generation() }).totalPaise).toBe(5258800);
  });

  it('rejects a checkout from before a demo reset', () => {
    const store = new DemoStore(products);
    const request = { ...sale, generation: store.generation() };
    store.checkout(request);
    store.reset();
    expect(store.generation()).not.toBe(request.generation);
    expect(() => store.checkout(request)).toThrow('reset');
    expect(store.catalog()).toEqual(products);
  });
});