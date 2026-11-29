import { describe, expect, it } from 'vitest';
import { cartReducer, type CartState } from './cart-state.js';
import { cartTotal } from './cart.js';

const product = { sku: 'DEMO-CABLE-01', name: 'USB-C cable', pricePaise: 129900, stock: 2 };
const empty: CartState = { lines: [], message: '' };

describe('cart state', () => {
  it('applies consecutive additions and reports a stock limit without changing the cart', () => {
    const first = cartReducer(empty, { type: 'add', product });
    const second = cartReducer(first, { type: 'add', product });
    const blocked = cartReducer(second, { type: 'add', product });

    expect(second.lines[0]?.quantity).toBe(2);
    expect(blocked.lines).toEqual(second.lines);
    expect(blocked.message).toMatch(/stock/i);
    expect(empty.lines).toEqual([]);
  });

  it('decrements a line, removes the final item and clears the cart', () => {
    const added = cartReducer(cartReducer(empty, { type: 'add', product }), { type: 'add', product });
    const one = cartReducer(added, { type: 'remove', sku: product.sku });
    const none = cartReducer(one, { type: 'remove', sku: product.sku });

    expect(one.lines[0]?.quantity).toBe(1);
    expect(none.lines).toEqual([]);
    expect(cartReducer(added, { type: 'clear' })).toEqual(empty);
  });
});
describe('cart discounts', () => {
  const line = { sku: 'CABLE', name: 'Cable', pricePaise: 129900, quantity: 2 };

  it('applies, totals and removes a line discount', () => {
    const discounted = cartReducer({ lines: [line], message: '' }, { type: 'discount', sku: 'CABLE', discount: { kind: 'percent', basisPoints: 1000 } });
    expect(cartTotal(discounted.lines)).toBe(233820);
    const cleared = cartReducer(discounted, { type: 'discount', sku: 'CABLE', discount: null });
    expect(cleared.lines[0]).toEqual(line);
  });

  it('refuses a discount larger than the line and keeps the cart unchanged', () => {
    const state = cartReducer({ lines: [line], message: '' }, { type: 'discount', sku: 'CABLE', discount: { kind: 'amount', paise: 300000 } });
    expect(state.lines).toEqual([line]);
    expect(state.message).toMatch(/more than the line price/);
  });

  it('drops a rupee discount that no longer fits after removing a unit, and says so', () => {
    const state = cartReducer({ lines: [{ ...line, discount: { kind: 'amount', paise: 200000 } }], message: '' }, { type: 'remove', sku: 'CABLE' });
    expect(state.lines).toEqual([{ ...line, quantity: 1 }]);
    expect(state.message).toMatch(/removed/);
  });
});
