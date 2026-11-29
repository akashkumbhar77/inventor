// Sandboxed preload: may only require('electron'). Exposes invoke wrappers, never ipcRenderer itself.
import { contextBridge, ipcRenderer } from 'electron';

const call = (channel: string) => (input?: unknown): Promise<unknown> => ipcRenderer.invoke(channel, input);

contextBridge.exposeInMainWorld('counter', {
  shop: call('counter:shop'),
  setup: call('counter:setup'),
  users: call('counter:users'),
  signIn: call('counter:signIn'),
  signOut: call('counter:signOut'),
  catalog: call('counter:catalog'),
  completeSale: call('counter:completeSale'),
  recentBills: call('counter:recentBills'),
  addProduct: call('counter:addProduct'),
  linkBarcode: call('counter:linkBarcode'),
  receiveStock: call('counter:receiveStock'),
  editProduct: call('counter:editProduct'),
  adjustStock: call('counter:adjustStock'),
  stockValue: call('counter:stockValue'),
  findPhone: call('counter:findPhone'),
  invoice: call('counter:invoice'),
  openWhatsApp: call('counter:openWhatsApp'),
  emailBill: call('counter:emailBill'),
  syncStatus: call('counter:syncStatus'),
  syncNow: call('counter:syncNow'),
  connectSync: call('counter:connectSync'),
});
