import { z } from 'zod';
import { cartTotal, type CartLine } from '../domain/cart.js';
import type { DemoSaleRequest } from './store.js';
import { lineDiscountSchema } from './client.js';

export interface PendingDemoSale {
  request: DemoSaleRequest;
  cart: CartLine[];
}

export interface DemoStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const pendingKey = 'stockroom-demo-pending-v1';
const lineSchema = z.object({ sku: z.string().min(1).max(128), quantity: z.number().int().positive().safe(), discount: lineDiscountSchema.optional() }).strict();
const pendingSchema = z.object({
  request: z.object({
    generation: z.string().uuid(),
    checkoutId: z.string().min(1).max(128),
    branch: z.enum(['branch-a', 'branch-b']),
    buyerName: z.string().max(80).optional(),
    buyerPhone: z.string().max(20).optional(),
    salespersonName: z.string().max(60).optional(),
    lines: z.array(lineSchema).min(1).max(100),
  }).strict(),
  cart: z.array(lineSchema.extend({ name: z.string().min(1).max(200), pricePaise: z.number().int().nonnegative().safe() })).min(1).max(100),
}).strict();

function validatePending(value: unknown): PendingDemoSale {
  const pending = pendingSchema.parse(value);
  cartTotal(pending.cart);
  if (new Set(pending.request.lines.map(line => line.sku)).size !== pending.request.lines.length || pending.cart.length !== pending.request.lines.length || pending.request.lines.some(line => !pending.cart.some(item => item.sku === line.sku && item.quantity === line.quantity && JSON.stringify(item.discount ?? null) === JSON.stringify(line.discount ?? null)))) {
    throw new Error('Pending demo cart does not match the request');
  }
  return pending;
}

export function readPendingDemoSale(storage: DemoStorage): PendingDemoSale | null {
  try {
    const raw = storage.getItem(pendingKey);
    return raw === null ? null : validatePending(JSON.parse(raw));
  } catch (error) {
    throw new Error('Could not recover the pending demo sale', { cause: error });
  }
}

export function writePendingDemoSale(storage: DemoStorage, pending: PendingDemoSale): void {
  storage.setItem(pendingKey, JSON.stringify(validatePending(pending)));
}

export function clearPendingDemoSale(storage: DemoStorage): void {
  storage.removeItem(pendingKey);
}