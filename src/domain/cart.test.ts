import { describe, expect, it } from 'vitest';
import { addToCart, cartTotal, type CartLine, type Product } from './cart.js';

const cable: Product = { sku: 'DEMO-CABLE-01', name: 'USB-C cable', pricePaise: 129900, stock: 2 };

describe('cart', () => {
  it('adds a product and calculates its total in paise', () => {
    const cart = addToCart([], cable);

    expect(cart).toEqual([{ sku: cable.sku, name: cable.name, pricePaise: 129900, quantity: 1 }]);
    expect(cartTotal(cart)).toBe(129900);
  });

  it('increments an existing line without mutating the original cart', () => {
    const original: CartLine[] = [{ sku: cable.sku, name: cable.name, pricePaise: cable.pricePaise, quantity: 1 }];

    const updated = addToCart(original, cable);

    expect(updated[0]?.quantity).toBe(2);
    expect(original[0]?.quantity).toBe(1);
    expect(cartTotal(updated)).toBe(259800);
  });

  it('rejects adding beyond the available stock', () => {
    const full: CartLine[] = [{ sku: cable.sku, name: cable.name, pricePaise: cable.pricePaise, quantity: 2 }];
    expect(() => addToCart(full, cable)).toThrow('stock');
  });

  it('rejects invalid quantities, prices and unsafe totals', () => {
    expect(() => addToCart([], { ...cable, stock: -1 })).toThrow();
    expect(() => addToCart([], { ...cable, pricePaise: 1.5 })).toThrow();
    expect(() => cartTotal([{ sku: cable.sku, name: cable.name, pricePaise: Number.MAX_SAFE_INTEGER, quantity: 2 }])).toThrow();
  });
});