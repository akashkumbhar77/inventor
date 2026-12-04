// Type-only imports: the renderer bundle must never pull in node:sqlite or node:crypto.
import type { CatalogItem, InvoiceView, RecentBill, ShopProfile } from '../../src/counter/invoice.js';
import type { SaleRequest, SaleResult } from '../../src/counter/sale.js';
import type { NewProduct, ProductEdit, StockAdjustment, StockReceipt } from '../../src/counter/stock.js';
import type { SyncStatus } from '../../src/counter/sync-runner.js';
export type { ProductEdit, StockAdjustment };
export type { ReturnRequest } from '../../src/counter/returns.js';
export type { DispatchRequest, ReceiveRequest } from '../../src/counter/transfers.js';
export type { PurchaseOrderRequest, PurchaseReceiptRequest } from '../../src/counter/purchasing.js';
export type { CsvPreview } from '../../src/counter/catalog-csv.js';

export type { CatalogItem, InvoiceView, RecentBill, ShopProfile };
export type SaleInput = Omit<SaleRequest, 'branchId'>;
export type CounterShop = ShopProfile & { appVersion: string; testMode: boolean; emailEnabled: boolean; provisioned: boolean; branchId: 'branch-a' | 'branch-b' | null };
export interface Capabilities {
  canManageStock: boolean;
  canReceiveSpot: boolean;
  canReceivePurchase: boolean;
  canCreatePurchaseOrder: boolean;
  canViewPurchaseOrders: boolean;
  canRecordReturn: boolean;
  canManageTransfers: boolean;
  canViewTransfers: boolean;
  canSell: boolean;
  canAdjust: boolean;
  canSeeValue: boolean;
  canManageDevices: boolean;
  discountLimitBasisPoints: number;
}
export type CounterSyncStatus = SyncStatus & { deviceId: string | null; server: string | null; signedInUserId: string | null };

type Bridge = Record<'shop' | 'users' | 'signIn' | 'signOut' | 'catalog' | 'completeSale' | 'recentBills' | 'addProduct' | 'linkBarcode' | 'receiveStock' | 'adjustStock' | 'stockValue' | 'findPhone' | 'editProduct' | 'invoice' | 'openWhatsApp' | 'emailBill' | 'syncStatus' | 'syncNow' | 'connectSync' | 'recordReturn' | 'dispatchTransfer' | 'receiveTransfer' | 'createPurchaseOrder' | 'receivePurchase' | 'previewProductCsv' | 'importProductCsv' | 'listTransfers' | 'listPurchaseOrders', (input?: unknown) => Promise<unknown>>;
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
  connectSync: (server: string, code: string) => call<{ replaced: boolean; known?: number; remaining?: number; lost?: number }>('connectSync', { server, code }),
  recordReturn: (request: import('../../src/counter/returns.js').ReturnRequest) => call<{ returnId: string }>('recordReturn', request),
  dispatchTransfer: (request: import('../../src/counter/transfers.js').DispatchRequest) => call<{ transferId: string }>('dispatchTransfer', request),
  receiveTransfer: (request: import('../../src/counter/transfers.js').ReceiveRequest) => call<{ transferId: string; acceptedQuantity: number; shortQuantity: number }>('receiveTransfer', request),
  createPurchaseOrder: (request: import('../../src/counter/purchasing.js').PurchaseOrderRequest) => call<{ purchaseOrderId: string }>('createPurchaseOrder', request),
  receivePurchase: (request: import('../../src/counter/purchasing.js').PurchaseReceiptRequest) => call<{ received: number; outstanding: number }>('receivePurchase', request),
  previewProductCsv: (text: string) => call<import('../../src/counter/catalog-csv.js').CsvPreview>('previewProductCsv', { text }),
  importProductCsv: (requestId: string, text: string) => call<{ imported: number }>('importProductCsv', { requestId, text }),
  listTransfers: () => call<{ transferId: string; sourceBranchId: string; destinationBranchId: string; sku: string; quantity: number; status: string; acceptedQuantity: number | null; shortQuantity: number | null; dispatchedAt: string; receivedAt: string | null }[]>('listTransfers'),
  listPurchaseOrders: () => call<{ purchaseOrderId: string; branchId: string; supplierName: string; reference: string | null; status: string; createdAt: string; lines: { sku: string; orderedQuantity: number; receivedQuantity: number; unitCostPaise: number }[] }[]>('listPurchaseOrders'),
};
