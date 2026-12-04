// Owner web API client. Same origin only: the session cookie is HttpOnly and SameSite=Strict.

export interface Owner {
  id: string;
  email: string;
  name: string;
}
export interface Counter {
  deviceId: string;
  branchId: string;
  enrolledAt: string;
  lastSeenAt: string | null;
  lastSequence: number;
  paused: boolean;
  revoked: boolean;
  openIssues: number;
  appVersion: string | null;
}
export interface Issue {
  id: string;
  deviceId: string;
  operationId: string;
  sequence: number | null;
  kind: 'integrity' | 'anomaly';
  cause: string;
  detail: string;
  createdAt: string;
}

export type StaffRole = 'owner' | 'manager' | 'cashier' | 'technician' | 'inventory_staff' | 'inventory_lead' | 'catalog_admin' | 'accountant';
export interface StaffMember {
  id: string;
  name: string;
  role: StaffRole;
  branchIds: string[];
  active: boolean;
  updatedAt: string;
}

export interface ProductChanges {
  name?: string;
  pricePaise?: number;
  gstRateBp?: number;
  hsnCode?: string;
}
export interface Product {
  sku: string;
  name: string;
  pricePaise: number;
  gstRateBp: number;
  hsnCode: string;
  priceVersion: number;
  serialTracked: boolean;
  stock: number;
  linkedWith: { branchId: string; sku: string; name: string }[];
  command: { id: string; status: 'pending' | 'applied' | 'rejected'; changes: ProductChanges; reason: string | null; createdAt: string } | null;
}

export interface MergeSide {
  branchId: string;
  sku: string;
  name: string;
  pricePaise: number;
  serialTracked: boolean;
  stock: number;
}
export interface MergeSuggestion {
  barcode: string;
  a: MergeSide;
  b: MergeSide;
}

export interface Freshness {
  branchId: 'branch-a' | 'branch-b';
  lastSync: string | null;
  counters: number;
}
interface ReportMeta {
  freshness: Freshness[];
  includesTestBills: boolean;
}
type Totals = { totalPaise: number; bills: number; units: number; averageBillPaise: number };
export interface Overview extends ReportMeta {
  current: Totals;
  previous: Totals;
  byBranch: (Totals & { branch: 'branch-a' | 'branch-b' })[];
  daily: { date: string; branchAPaise: number; branchBPaise: number; branchABills: number; branchBBills: number }[];
  topProducts: { sku: string; name: string; units: number; revenuePaise: number }[];
}
export interface PurchaseOrderLine {
  sku: string;
  orderedQuantity: number;
  receivedQuantity: number;
  unitCostPaise: number;
}
export interface PurchaseOrderView {
  purchaseOrderId: string;
  branchId: 'branch-a' | 'branch-b';
  supplierName: string;
  reference: string | null;
  status: 'open' | 'closed';
  createdAt: string;
  lines: PurchaseOrderLine[];
}
export interface TransferView {
  transferId: string;
  sourceBranchId: 'branch-a' | 'branch-b';
  destinationBranchId: 'branch-a' | 'branch-b';
  sku: string;
  quantity: number;
  status: 'dispatched' | 'received' | 'discrepancy';
  acceptedQuantity: number | null;
  shortQuantity: number | null;
  dispatchedAt: string;
  receivedAt: string | null;
}
export interface SaleReturnView {
  returnId: string;
  checkoutId: string;
  branchId: 'branch-a' | 'branch-b';
  createdAt: string;
  lines: { sku: string; quantity: number; resaleable: boolean }[];
}
export interface BranchReport extends ReportMeta {
  busyHours: { days: number; hours: number[]; bills: number[][]; busiestHour: { hour: number; bills: number } | null; quietestHour: { hour: number; bills: number } | null; busiestDay: { weekday: number; bills: number } | null };
}
export interface AssistantChart {
  title: string;
  kind: 'bar' | 'line';
  unit: 'rupees' | 'units';
  points: { label: string; value: number; detail?: string }[];
}

export class SignedOut extends Error {}

async function call<T>(method: string, path: string, body?: unknown, background = false): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api/owner/${path}`, {
      method,
      headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(background ? { 'x-owner-background': '1' } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Error('Could not reach the server. Check it is running.');
  }
  if (response.status === 401 && path !== 'session') throw new SignedOut('Signed out');
  const text = await response.text();
  const data = text ? JSON.parse(text) as Record<string, unknown> : {};
  if (!response.ok) {
    const ref = typeof data.requestId === 'string' ? ` (ref ${data.requestId.slice(0, 8)})` : '';
    throw new Error(`${typeof data.message === 'string' ? data.message : 'Something went wrong.'}${ref}`);
  }
  return data as T;
}

export const ownerApi = {
  me: () => call<Owner>('GET', 'me'),
  signIn: (email: string, password: string, totpCode: string) => call<Owner>('POST', 'session', { email, password, totpCode }),
  signOut: () => call<void>('DELETE', 'session'),
  setupStart: (setupToken: string) => call<{ email: string; secret: string; otpauth: string }>('POST', 'setup/start', { setupToken }),
  setupComplete: (setupToken: string, password: string, totpCode: string) => call<{ email: string }>('POST', 'setup/complete', { setupToken, password, totpCode }),
  serverInfo: () => call<ServerInfo>('GET', 'server-info'),
  /** `background`: an automatic refresh, which does not keep the session alive. */
  counters: (background = false) => call<Counter[]>('GET', 'counters', undefined, background),
  revoke: (deviceId: string) => call<void>('POST', `counters/${encodeURIComponent(deviceId)}/revoke`, {}),
  enrolmentCode: (branchId: string) => call<{ code: string; expiresAt: string }>('POST', 'enrolment-codes', { branchId }),
  staff: () => call<StaffMember[]>('GET', 'staff'),
  addStaff: (input: { name: string; role: StaffRole; branchIds: string[]; pin: string }) => call<StaffMember>('POST', 'staff', input),
  updateStaff: (id: string, input: { name?: string; role?: StaffRole; branchIds?: string[]; active?: boolean; pin?: string }) => call<StaffMember>('POST', `staff/${id}`, input),
  products: (branchId: string, background = false) => call<Product[]>('GET', `products?branchId=${branchId}`, undefined, background),
  editProduct: (branchId: string, sku: string, changes: ProductChanges) => call<{ id: string }>('POST', 'products/edit', { branchId, sku, changes }),
  merges: () => call<MergeSuggestion[]>('GET', 'merges'),
  decideMerge: (a: MergeSide, b: MergeSide, decision: 'merged' | 'dismissed') =>
    call<{ groupId: string | null }>('POST', 'merges', { a: { branchId: a.branchId, sku: a.sku }, b: { branchId: b.branchId, sku: b.sku }, decision }),
  overview: (scope: 'both' | 'branch-a' | 'branch-b', period: 'today' | 'last_7_days' | 'last_30_days') => call<Overview>('GET', `reports/overview?scope=${scope}&period=${period}`),
  branchReport: (branch: 'branch-a' | 'branch-b') => call<BranchReport>('GET', `reports/branch?branch=${branch}`),
  purchasing: () => call<PurchaseOrderView[]>('GET', 'purchasing'),
  transfers: () => call<TransferView[]>('GET', 'transfers'),
  returns: () => call<SaleReturnView[]>('GET', 'returns'),
  ask: (branch: 'branch-a' | 'branch-b', conversation: { role: 'user' | 'assistant'; text: string }[]) => call<{ answer: string; chart: AssistantChart | null }>('POST', 'assistant', { branch, conversation }),
  transcribe: (audio: string, mimeType: string) => call<{ text: string }>('POST', 'transcribe', { audio, mimeType }),
  speak: (text: string) => call<{ audio: string; mimeType: string }>('POST', 'speak', { text }),
  issues: (background = false) => call<Issue[]>('GET', 'issues', undefined, background),
  resolve: (issueId: string, reason: string) => call<{ deviceId: string; resumed: boolean }>('POST', `issues/${issueId}/resolve`, { reason }),
};

/** Where counters connect: a hosted server's public address, or this computer's addresses on the shop network. */
export interface ServerInfo {
  port: number | null;
  addresses: string[];
  publicUrl: string | null;
}
