import { describe, expect, it } from 'vitest';
import { clearPendingDemoSale, readPendingDemoSale, writePendingDemoSale, type DemoStorage, type PendingDemoSale } from './pending.js';

function memoryStorage(): DemoStorage {
  const values = new Map<string, string>();
  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
    removeItem: key => { values.delete(key); },
  };
}

const pending: PendingDemoSale = {
  request: { generation: '550e8400-e29b-41d4-a716-446655440000', checkoutId: 'demo-1', branch: 'branch-a', lines: [{ sku: 'DEMO-CABLE-01', quantity: 2 }] },
  cart: [{ sku: 'DEMO-CABLE-01', name: 'USB-C cable', pricePaise: 129900, quantity: 2 }],
};

describe('pending demo sale recovery', () => {
  it('restores a pending request and cart until explicitly cleared', () => {
    const storage = memoryStorage();
    expect(readPendingDemoSale(storage)).toBeNull();
    writePendingDemoSale(storage, pending);
    expect(readPendingDemoSale(storage)).toEqual(pending);
    clearPendingDemoSale(storage);
    expect(readPendingDemoSale(storage)).toBeNull();
  });

  it('keeps a discounted sale through recovery and rejects a cart whose discount differs', () => {
    const storage = memoryStorage();
    const discount = { kind: 'percent' as const, basisPoints: 1000 };
    const discounted: PendingDemoSale = {
      request: { ...pending.request, salespersonName: 'Asha', lines: [{ sku: 'DEMO-CABLE-01', quantity: 2, discount }] },
      cart: [{ ...pending.cart[0]!, discount }],
    };
    writePendingDemoSale(storage, discounted);
    expect(readPendingDemoSale(storage)).toEqual(discounted);
    expect(() => writePendingDemoSale(memoryStorage(), { ...discounted, cart: [{ ...pending.cart[0]! }] })).toThrow();
  });

  it('rejects mismatched cart data without storing a request', () => {
    const storage = memoryStorage();
    expect(() => writePendingDemoSale(storage, { ...pending, cart: [{ ...pending.cart[0]!, quantity: 1 }] })).toThrow();
    expect(readPendingDemoSale(storage)).toBeNull();
  });

  it('rejects duplicate request lines even when each matches a cart item', () => {
    const storage = memoryStorage();
    const duplicate = { ...pending, request: { ...pending.request, lines: [pending.request.lines[0]!, pending.request.lines[0]!] }, cart: [pending.cart[0]!, { sku: 'OTHER', name: 'Other', pricePaise: 100, quantity: 1 }] };
    expect(() => writePendingDemoSale(storage, duplicate)).toThrow();
    expect(readPendingDemoSale(storage)).toBeNull();
  });

  it('reports corrupt pending data instead of silently discarding it', () => {
    const storage = memoryStorage();
    storage.setItem('stockroom-demo-pending-v1', '{bad json');
    expect(() => readPendingDemoSale(storage)).toThrow('recover');
    expect(storage.getItem('stockroom-demo-pending-v1')).toBe('{bad json');
  });
});