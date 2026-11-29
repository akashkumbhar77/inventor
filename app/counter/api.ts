// Type-only imports: the renderer bundle must never pull in node:sqlite or node:crypto.
import type { CatalogItem, InvoiceView, RecentBill, ShopProfile } from '../../src/counter/invoice.js';
import type { SaleRequest, SaleResult } from '../../src/counter/sale.js';
import type { NewProduct, ProductEdit, StockAdjustment, StockReceipt } from '../../src/counter/stock.js';
import type { SyncStatus } from '../../src/counter/sync-runner.js';
export type { ProductEdit, StockAdjustment };

export type { CatalogItem, InvoiceView, RecentBill, ShopProfile };
export type SaleInput = Omit<SaleRequest, 'branchId'>;
export type CounterShop = ShopProfile & { testMode: boolean; emailEnabled: boolean; provisioned: boolean };
export interface Capabilities {
  canManageStock: boolean;
  canSell: boolean;
  canAdjust: boolean;
  canSeeValue: boolean;
  canManageDevices: boolean;
}
export type CounterSyncStatus = SyncStatus & { deviceId: string | null; server: string | null };

type Bridge = Record<'shop' | 'setup' | 'users' | 'signIn' | 'signOut' | 'catalog' | 'completeSale' | 'recentBills' | 'addProduct' | 'linkBarcode' | 'receiveStock' | 'adjustStock' | 'stockValue' | 'findPhone' | 'editProduct' | 'invoice' | 'openWhatsApp' | 'emailBill' | 'syncStatus' | 'syncNow' | 'connectSync', (input?: unknown) => Promise<unknown>>;
type Response<T> = { ok: true; value: T } | { ok: false; error: string };

declare global {
  interface Window {
    counter?: Bridge;
  }
}

async function call<T>(name: keyof Bridge, input?: unknown): Promise<T> {
  const bridge = window.counter;
  if (!bridge) throw new Error('This screen only works inside the Stockroom counter app.');
  const response = (await bridge[name](input)) as Response<T>;
  if (!response.ok) throw new Error(response.error);
  return response.value;
}

export const counterApi = {
  shop: () => call<CounterShop>('shop'),
  setup: (setup: { branchCode: 'A' | 'B'; ownerName: string; pin: string }) => call<void>('setup', setup),
  users: () => call<{ id: string; name: string }[]>('users'),
  signIn: (userId: string, pin: string) => call<Capabilities & { userId: string }>('signIn', { userId, pin }),
  signOut: () => call<void>('signOut'),
  catalog: () => call<CatalogItem[]>('catalog'),
  completeSale: (input: SaleInput) => call<SaleResult>('completeSale', input),
  recentBills: () => call<RecentBill[]>('recentBills'),
  addProduct: (product: NewProduct) => call<{ sku: string }>('addProduct', product),
  linkBarcode: (sku: string, barcode: string) => call<void>('linkBarcode', { sku, barcode }),
  receiveStock: (receipt: StockReceipt) => call<{ receiptId: string }>('receiveStock', receipt),
  editProduct: (edit: ProductEdit) => call<{ sku: string; priceVersion: number }>('editProduct', edit),
  adjustStock: (adjustment: StockAdjustment) => call<{ adjustmentId: string }>('adjustStock', adjustment),
  stockValue: () => call<{ items: { sku: string; name: string; quantity: number; valuePaise: number | null }[]; totalPaise: number; missingCost: number }>('stockValue'),
  findPhone: (imei: string) => call<{ sku: string; imei: string; imei2: string | null; status: string; atThisBranch: boolean } | null>('findPhone', imei),
  invoice: (saleId: string) => call<InvoiceView>('invoice', saleId),
  openWhatsApp: (saleId: string, mobile?: string) => call<void>('openWhatsApp', mobile ? { saleId, mobile } : { saleId }),
  emailBill: (saleId: string, email: string) => call<void>('emailBill', { saleId, email }),
  syncStatus: () => call<CounterSyncStatus>('syncStatus'),
  syncNow: () => call<void>('syncNow'),
  connectSync: (server: string, code: string) => call<void>('connectSync', { server, code }),
};
