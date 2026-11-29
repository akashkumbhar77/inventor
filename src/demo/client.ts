import { z } from 'zod';
import type { DemoProduct, DemoSale, DemoSaleRequest } from './store.js';

export interface DemoSnapshot {
  generation: string;
  products: DemoProduct[];
}

export interface DemoResult extends DemoSnapshot {
  sale: DemoSale;
}

export class DemoApiError extends Error {
  constructor(message: string, readonly definitive: boolean, readonly demoReset = false) {
    super(message);
  }
}

const productSchema = z.object({
  sku: z.string().min(1),
  barcodes: z.array(z.string().max(32)).max(10).optional(),
  name: z.string().min(1),
  detail: z.string(),
  category: z.string(),
  pricePaise: z.number().int().nonnegative().safe(),
  stocks: z.object({ 'branch-a': z.number().int().nonnegative().safe(), 'branch-b': z.number().int().nonnegative().safe() }),
  reorder: z.number().int().nonnegative().safe(),
  icon: z.enum(['phone', 'audio', 'laptop', 'watch', 'accessory']),
});
export const productsSchema = z.array(productSchema).refine(products => new Set(products.map(product => product.sku)).size === products.length);
const catalogSchema = z.object({ demo: z.literal(true), generation: z.string().uuid(), products: productsSchema });
/** Shape of a line discount wherever it crosses a boundary (API, session storage). Amounts are checked again by `lineDiscountPaise`. */
export const lineDiscountSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('amount'), paise: z.number().int().positive().safe() }).strict(),
  z.object({ kind: z.literal('percent'), basisPoints: z.number().int().min(1).max(10_000) }).strict(),
]);
export const saleLineSchema = z.object({
  sku: z.string().min(1),
  name: z.string().min(1),
  detail: z.string(),
  category: z.string(),
  quantity: z.number().int().positive().safe(),
  unitPricePaise: z.number().int().nonnegative().safe(),
  discount: lineDiscountSchema.optional(),
  discountPaise: z.number().int().nonnegative().safe(),
  lineTotalPaise: z.number().int().nonnegative().safe(),
});
const saleSchema = z.object({
  demo: z.literal(true),
  generation: z.string().uuid(),
  products: productsSchema,
  sale: z.object({
    checkoutId: z.string().min(1),
    invoiceNo: z.string().min(1),
    issuedAt: z.string().min(1),
    branch: z.enum(['branch-a', 'branch-b']),
    buyerName: z.string().min(1),
    buyerPhone: z.string(),
    salespersonName: z.string(),
    totalPaise: z.number().int().nonnegative().safe(),
    lines: z.array(saleLineSchema).min(1),
  }),
});

export async function fetchDemoCatalog(): Promise<DemoSnapshot> {
  const response = await fetch('/api/demo/catalog', { cache: 'no-store', signal: AbortSignal.timeout(6000) });
  if (!response.ok) throw new Error('Local demo service unavailable');
  const result = catalogSchema.parse(await response.json());
  return { generation: result.generation, products: result.products };
}

export async function resetDemoCatalog(): Promise<DemoSnapshot> {
  const response = await fetch('/api/demo/reset', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
    signal: AbortSignal.timeout(6000),
  });
  if (!response.ok) throw new Error('Could not reset the local demo');
  const result = catalogSchema.parse(await response.json());
  return { generation: result.generation, products: result.products };
}

export async function submitDemoSale(request: DemoSaleRequest): Promise<DemoResult> {
  let response: Response;
  try {
    response = await fetch('/api/demo/sales', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(6000),
    });
  } catch {
    throw new DemoApiError('Could not confirm the demo sale. Retry the same sale.', false);
  }
  if (!response.ok) {
    if (response.status === 400 || response.status === 409) {
      try {
        const body: unknown = await response.json();
        const parsed = z.object({ code: z.enum(['DEMO_RESET', 'DEMO_REJECTED', 'DEMO_INVALID']) }).safeParse(body);
        if (response.status === 409 && parsed.success && parsed.data.code === 'DEMO_RESET') {
          throw new DemoApiError('Demo data was reset. The earlier sale outcome cannot be recovered.', false, true);
        }
        if (parsed.success && ((response.status === 409 && parsed.data.code === 'DEMO_REJECTED') || (response.status === 400 && parsed.data.code === 'DEMO_INVALID'))) {
          throw new DemoApiError('Demo sale rejected. Check stock and try again.', true);
        }
      } catch (error) {
        if (error instanceof DemoApiError) throw error;
      }
    }
    throw new DemoApiError('Could not confirm the demo sale. Retry the same sale.', false);
  }
  try {
    const result = saleSchema.parse(await response.json());
    if (result.generation !== request.generation || result.sale.checkoutId !== request.checkoutId || result.sale.branch !== request.branch) throw new Error('Mismatched sale');
    return { generation: result.generation, sale: result.sale, products: result.products };
  } catch {
    throw new DemoApiError('Could not confirm the demo sale. Retry the same sale.', false);
  }
}