import { addToCart, cartTotal, type CartLine, type Product } from './cart.js';
import type { LineDiscount } from './discount.js';

export interface CartState {
  lines: CartLine[];
  message: string;
}

export type CartAction =
  | { type: 'add'; product: Product }
  | { type: 'remove'; sku: string }
  | { type: 'discount'; sku: string; discount: LineDiscount | null }
  | { type: 'clear' };

export function cartReducer(state: CartState, action: CartAction): CartState {
  if (action.type === 'clear') return { lines: [], message: '' };
  if (action.type === 'remove') {
    let message = '';
    const lines = state.lines.flatMap(line => {
      if (line.sku !== action.sku) return [line];
      if (line.quantity === 1) return [];
      const fewer = { ...line, quantity: line.quantity - 1 };
      // A rupee discount can end up larger than the smaller line; drop it rather than go below zero.
      if (fewer.discount?.kind === 'amount' && fewer.discount.paise > fewer.pricePaise * fewer.quantity) {
        const { discount: _dropped, ...rest } = fewer;
        message = `Discount on ${line.name} removed because it was more than the line price.`;
        return [rest];
      }
      return [fewer];
    });
    return { lines, message };
  }
  if (action.type === 'discount') {
    const lines = state.lines.map(line => {
      if (line.sku !== action.sku) return line;
      const { discount: _old, ...rest } = line;
      return action.discount ? { ...rest, discount: action.discount } : rest;
    });
    try {
      cartTotal(lines);
      return { lines, message: '' };
    } catch (error) {
      return { lines: state.lines, message: error instanceof Error ? error.message : 'Invalid discount' };
    }
  }
  try {
    return { lines: addToCart(state.lines, action.product), message: '' };
  } catch (error) {
    return { lines: state.lines, message: error instanceof Error ? error.message : 'Unable to add product' };
  }
}