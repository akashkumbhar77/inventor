import { lineDiscountPaise, type LineDiscount } from './discount.js';

export interface Product {
  sku: string;
  name: string;
  pricePaise: number;
  stock: number;
}

export interface CartLine {
  sku: string;
  name: string;
  pricePaise: number;
  quantity: number;
  /** Discount on the whole line; `cartTotal` subtracts it. */
  discount?: LineDiscount;
}

export function addToCart(cart: readonly CartLine[], product: Product): CartLine[] {
  if (!product.sku.trim() || !product.name.trim() || !Number.isSafeInteger(product.pricePaise) || product.pricePaise < 0 || !Number.isSafeInteger(product.stock) || product.stock < 0) {
    throw new Error('Invalid product');
  }
  cartTotal(cart);
  const existing = cart.find(line => line.sku === product.sku);
  if ((existing?.quantity ?? 0) >= product.stock) throw new Error('Not enough stock');
  if (existing && existing.pricePaise !== product.pricePaise) throw new Error('Product price changed');
  const updated = existing
    ? cart.map(line => line.sku === product.sku ? { ...line, quantity: line.quantity + 1 } : line)
    : [...cart, { sku: product.sku, name: product.name, pricePaise: product.pricePaise, quantity: 1 }];
  cartTotal(updated);
  return updated;
}

export function cartTotal(cart: readonly CartLine[]): number {
  let total = 0;
  const skus = new Set<string>();
  for (const line of cart) {
    if (!line.sku.trim() || !line.name.trim() || skus.has(line.sku) || !Number.isSafeInteger(line.pricePaise) || line.pricePaise < 0 || !Number.isSafeInteger(line.quantity) || line.quantity <= 0) {
      throw new Error('Invalid cart line');
    }
    skus.add(line.sku);
    const gross = line.pricePaise * line.quantity;
    total += gross - lineDiscountPaise(gross, line.discount);
    if (!Number.isSafeInteger(total)) throw new Error('Invalid cart total');
  }
  return total;
}