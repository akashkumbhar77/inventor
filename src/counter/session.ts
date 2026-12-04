import { randomUUID } from 'node:crypto';
import type { CounterDatabase } from './sqlite.js';
import { isEmail, type BillEmail } from './email.js';
import type { Actor } from '../domain/permissions.js';
import { listSignInUsers, signIn } from './auth.js';
import { getInvoice, listCatalog, listRecentBills, whatsappMessage, whatsappUrl, type ShopProfile } from './invoice.js';
import { completeSale, type SaleRequest, type SaleResult } from './sale.js';
import { findPhone } from './serials.js';
import { addProduct, adjustStock, editProduct, linkBarcode, receiveStock, stockValue, type NewProduct, type ProductEdit, type StockAdjustment, type StockReceipt } from './stock.js';
import { can, maxDiscountBasisPoints } from '../domain/permissions.js';
import { isRestoreBlocked, RESTORE_BLOCK_MESSAGE } from './restore.js';
import { recordReturn, type ReturnRequest } from './returns.js';
import { dispatchTransfer, listTransfers, receiveTransfer, type DispatchRequest, type ReceiveRequest } from './transfers.js';
import { createPurchaseOrder, listPurchaseOrders, receivePurchase, type PurchaseOrderRequest, type PurchaseReceiptRequest } from './purchasing.js';
import { importProductCsv, previewProductCsv } from './catalog-csv.js';

/**
 * Main-process counter session. The signed-in user and the branch are held here and never accepted from the UI.
 * Grants are read at sign-in; sync must clear the session when it deactivates or changes the signed-in user.
 * Not yet exposed over IPC; that lands with the sign-in screen.
 */
export function createCounterSession(database: CounterDatabase, shop: ShopProfile, clock: () => number = Date.now) {
  let actor: Actor | null = null;
  let signingIn = false;
  const requireActor = (): Actor => {
    if (!actor) throw new Error('Sign in first');
    return actor;
  };
  /** Anything that writes a change to sync: refused while a restore from backup is unresolved (D3), so no number is reused. */
  const writer = (): Actor => {
    const user = requireActor();
    if (isRestoreBlocked(database)) throw new Error(RESTORE_BLOCK_MESSAGE);
    return user;
  };
  return {
    users: () => listSignInUsers(database),
    /** True until go-live: bills are marked as test bills. */
    testMode: () => Number(database.prepare('SELECT test_mode FROM devices').get()?.test_mode ?? 1) === 1,
    async signIn(userId: string, pin: string): Promise<{ userId: string; canManageStock: boolean; canReceiveSpot: boolean; canReceivePurchase: boolean; canCreatePurchaseOrder: boolean; canViewPurchaseOrders: boolean; canRecordReturn: boolean; canManageTransfers: boolean; canViewTransfers: boolean; canSell: boolean; canAdjust: boolean; canSeeValue: boolean; canManageDevices: boolean; discountLimitBasisPoints: number }> {
      if (signingIn) throw new Error('Sign-in already in progress');
      signingIn = true;
      actor = null;
      try {
        actor = await signIn(database, userId, pin, clock());
        const branchId = String(database.prepare('SELECT branch_id FROM devices').get()?.branch_id);
        // Lets the screen show the Stock tab; every stock call is still checked again in the main process.
        const allowed = (action: Parameters<typeof can>[1]) => can(actor!, action, branchId, clock());
        const discountLimitBasisPoints = Math.max(0, ...actor.grants
          .filter(grant => grant.branchId === branchId)
          .map(grant => maxDiscountBasisPoints(grant.role)));
        return {
          userId: actor.userId, canManageStock: allowed('product.edit'),
          canReceiveSpot: allowed('purchase.grn.spot'), canReceivePurchase: allowed('stock.receive'),
          canCreatePurchaseOrder: allowed('purchase.po.create'), canViewPurchaseOrders: allowed('purchase.audit') || allowed('purchase.po.create') || allowed('stock.receive'),
          canRecordReturn: allowed('sale.return'), canManageTransfers: allowed('transfer.manage'),
          canViewTransfers: allowed('transfer.view') || allowed('transfer.manage'),
          canSell: allowed('sale.create'), canAdjust: allowed('stock.adjust'), canSeeValue: allowed('stock.value'), canManageDevices: allowed('users.manage'),
          discountLimitBasisPoints,
        };
      } finally {
        signingIn = false;
      }
    },
    /** Throws unless the signed-in user may perform the action at this counter's branch; returns that user. */
    authorize(action: Parameters<typeof can>[1], refusal: string): Actor {
      const user = requireActor();
      const branchId = String(database.prepare('SELECT branch_id FROM devices').get()?.branch_id);
      if (!can(user, action, branchId, clock())) throw new Error(refusal);
      return user;
    },
    signedIn: (): boolean => actor !== null,
    signedInUserId: (): string | null => actor?.userId ?? null,
    /** Grants are read once at sign-in, so a changed or deactivated user must sign in again for the change to apply. */
    endSessionIfChanged(staffIds: readonly string[]): boolean {
      if (!actor || !staffIds.includes(actor.userId)) return false;
      actor = null;
      return true;
    },
    signOut(): void {
      actor = null;
    },
    catalog() {
      requireActor();
      return listCatalog(database);
    },
    recentBills() {
      requireActor();
      return listRecentBills(database);
    },
    invoice(saleId: string) {
      requireActor();
      return getInvoice(database, saleId);
    },
    /** Builds the click-to-chat link from the stored bill. Uses the given mobile, else the consented one on the bill. */
    whatsappLink(saleId: string, mobile?: string): string {
      requireActor();
      const invoice = getInvoice(database, saleId);
      const to = mobile ?? invoice.customerMobile;
      if (!to) throw new Error('Enter the customer\'s mobile number');
      return whatsappUrl(to, whatsappMessage(invoice, shop));
    },
    /** Emails the stored bill. The address is passed to `send` and never saved; the audit records only that it was sent. */
    async emailBill(saleId: string, to: string, send: (email: BillEmail) => Promise<void>): Promise<void> {
      const user = requireActor();
      if (!isEmail(to)) throw new Error('Enter a valid email address');
      const invoice = getInvoice(database, saleId);
      const title = `${invoice.testBill ? 'Bill' : 'Tax Invoice'} ${invoice.invoiceNumber}`;
      await send({
        to,
        subject: `${invoice.testBill ? 'TEST BILL – NOT VALID – ' : ''}${shop.name} ${title}`,
        text: whatsappMessage(invoice, shop).replace(/^\*(.*)\*$/gm, '$1'),
        fileName: `${title.replace(/[^\w-]+/g, '-')}.pdf`,
      });
      database.prepare("INSERT INTO audit_events (id, user_id, action, entity_id, created_at) VALUES (?, ?, 'bill.emailed', ?, ?)")
        .run(randomUUID(), user.userId, saleId, new Date(clock()).toISOString());
    },
    addProduct: (product: NewProduct) => addProduct(database, writer(), product, clock()),
    linkBarcode: (link: { sku: string; barcode: string }) => linkBarcode(database, writer(), link, clock()),
    receiveStock: (receipt: StockReceipt) => receiveStock(database, writer(), receipt, clock()),
    editProduct: (edit: ProductEdit) => editProduct(database, writer(), edit, clock()),
    adjustStock: (adjustment: StockAdjustment) => adjustStock(database, writer(), adjustment, clock()),
    stockValue: () => stockValue(database, requireActor(), clock()),
    findPhone(code: string) {
      requireActor();
      return findPhone(database, code);
    },
    completeSale(request: Omit<SaleRequest, 'branchId'>): SaleResult {
      writer();
      const device = database.prepare('SELECT branch_id FROM devices').get();
      if (!device) throw new Error('Counter is not provisioned');
      return completeSale(database, requireActor(), { ...request, branchId: String(device.branch_id) }, clock());
    },
    recordReturn: (request: ReturnRequest) => recordReturn(database, writer(), request, clock()),
    dispatchTransfer: (request: DispatchRequest) => dispatchTransfer(database, writer(), request, clock()),
    receiveTransfer: (request: ReceiveRequest) => receiveTransfer(database, writer(), request, clock()),
    createPurchaseOrder: (request: PurchaseOrderRequest) => createPurchaseOrder(database, writer(), request, clock()),
    receivePurchase: (request: PurchaseReceiptRequest) => receivePurchase(database, writer(), request, clock()),
    listTransfers: () => {
      const user = requireActor();
      const branchId = String(database.prepare('SELECT branch_id FROM devices').get()?.branch_id);
      if (!can(user, 'transfer.view', branchId, clock()) && !can(user, 'transfer.manage', branchId, clock())) throw new Error('Not authorized to view transfers');
      return listTransfers(database);
    },
    listPurchaseOrders: () => {
      const user = requireActor();
      const branchId = String(database.prepare('SELECT branch_id FROM devices').get()?.branch_id);
      if (!can(user, 'purchase.audit', branchId, clock()) && !can(user, 'purchase.po.create', branchId, clock()) && !can(user, 'stock.receive', branchId, clock())) throw new Error('Not authorized to view purchase orders');
      return listPurchaseOrders(database);
    },
    previewProductCsv: (text: string) => previewProductCsv(database, text),
    importProductCsv: (requestId: string, text: string) => importProductCsv(database, writer(), requestId, text, clock()),
  };
}
