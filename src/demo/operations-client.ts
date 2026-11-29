import { z } from 'zod';
import { DemoApiError, productsSchema, saleLineSchema } from './client.js';
import type { DemoProduct, DemoRecords } from './store.js';

const branch = z.enum(['branch-a', 'branch-b']);
const count = z.number().int().nonnegative().safe();
const recordsSchema = z.object({
  demo: z.literal(true),
  generation: z.string().uuid(),
  movements: z.array(z.object({ id: z.string(), at: z.string(), kind: z.enum(['sale', 'receipt', 'return', 'transfer-out', 'transfer-in']), branch, sku: z.string(), name: z.string(), change: z.number().int().safe(), balanceAfter: count, reference: z.string(), note: z.string() })),
  sales: z.array(z.object({
    checkoutId: z.string(), invoiceNo: z.string(), issuedAt: z.string(), branch, buyerName: z.string(), buyerPhone: z.string(), salespersonName: z.string(), totalPaise: count,
    lines: z.array(saleLineSchema),
    returned: z.record(z.string(), count),
  })),
  receipts: z.array(z.object({ receiptNo: z.string(), branch, sku: z.string(), name: z.string(), quantity: count, supplierReference: z.string(), at: z.string() })),
  returns: z.array(z.object({ returnNo: z.string(), invoiceNo: z.string(), checkoutId: z.string(), branch, at: z.string(), lines: z.array(z.object({ sku: z.string(), name: z.string(), quantity: count, resaleable: z.boolean(), valuePaise: count })) })),
  transfers: z.array(z.object({ transferNo: z.string(), sku: z.string(), name: z.string(), from: branch, to: branch, quantity: count, status: z.enum(['in-transit', 'received', 'discrepancy']), synced: z.boolean(), dispatchedAt: z.string(), acceptedQuantity: count.optional(), shortQuantity: count.optional(), receivedAt: z.string().optional() })),
});
const operationSchema = z.object({ demo: z.literal(true), generation: z.string().uuid(), products: productsSchema, result: z.unknown() });
const errorSchema = z.object({ code: z.enum(['DEMO_RESET', 'DEMO_REJECTED', 'DEMO_INVALID']), message: z.string().max(300) });

export type DemoOperationPath = 'products' | 'products/barcodes' | 'receipts' | 'returns' | 'transfers' | 'transfers/sync' | 'transfers/receive';

export async function fetchDemoRecords(): Promise<DemoRecords & { generation: string }> {
  const response = await fetch('/api/demo/records', { cache: 'no-store', signal: AbortSignal.timeout(6000) });
  if (!response.ok) throw new Error('Local demo service unavailable');
  const { demo: _demo, ...records } = recordsSchema.parse(await response.json());
  return records;
}

/**
 * Sends one demo operation. Rejections the server explains are definitive;
 * network failures and unreadable responses are uncertain and may be retried
 * with the same operation ID without applying the change twice.
 */
export async function postDemoOperation(path: DemoOperationPath, body: object): Promise<{ generation: string; products: DemoProduct[]; result: unknown }> {
  let response: Response;
  try {
    response = await fetch(`/api/demo/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(6000) });
  } catch {
    throw new DemoApiError('Could not confirm the result. Retry to complete it once.', false);
  }
  if (response.status === 400 || response.status === 409) {
    const parsed = errorSchema.safeParse(await response.json().catch(() => null));
    if (parsed.success && parsed.data.code === 'DEMO_RESET') throw new DemoApiError('Demo data was reset. Refreshing sample data.', true, true);
    if (parsed.success) throw new DemoApiError(parsed.data.message, true);
  }
  if (!response.ok) throw new DemoApiError('Could not confirm the result. Retry to complete it once.', false);
  try {
    const { generation, products, result } = operationSchema.parse(await response.json());
    return { generation, products, result };
  } catch {
    throw new DemoApiError('Could not confirm the result. Retry to complete it once.', false);
  }
}

const analyticsSchema = z.object({
  demo: z.literal(true),
  sample: z.literal(true),
  daily: z.array(z.object({ date: z.string(), totalPaise: count, bills: count })),
  topThisMonth: z.array(z.object({ sku: z.string(), name: z.string(), category: z.string(), units: count, revenuePaise: count })),
  categoriesThisMonth: z.array(z.object({ category: z.string(), units: count, revenuePaise: count })),
  branchesThisMonth: z.array(z.object({ branch: z.string(), totalPaise: count, bills: count })),
  stockValuePaise: count,
  busyHours: z.object({
    days: count,
    hours: z.array(z.number().int().min(0).max(23)).max(24),
    bills: z.array(z.array(count)),
    busiestHour: z.object({ hour: z.number().int().min(0).max(23), bills: count }).nullable(),
    quietestHour: z.object({ hour: z.number().int().min(0).max(23), bills: count }).nullable(),
    busiestDay: z.object({ weekday: z.number().int().min(0).max(6), bills: count }).nullable(),
  }),
});
export type DemoAnalytics = Omit<z.infer<typeof analyticsSchema>, 'demo' | 'sample'>;

export async function fetchDemoAnalytics(branch: 'branch-a' | 'branch-b'): Promise<DemoAnalytics> {
  const response = await fetch(`/api/demo/analytics?branch=${branch}`, { cache: 'no-store', signal: AbortSignal.timeout(6000) });
  if (!response.ok) throw new Error('Local demo service unavailable');
  const { demo: _demo, sample: _sample, ...analytics } = analyticsSchema.parse(await response.json());
  return analytics;
}

const assistantChartSchema = z.object({ title: z.string(), kind: z.enum(['bar', 'line']), unit: z.enum(['rupees', 'units']), points: z.array(z.object({ label: z.string(), value: z.number() })).max(31) });
const assistantSchema = z.object({ demo: z.literal(true), answer: z.string(), chart: assistantChartSchema.nullable() });
export type AssistantChartData = z.infer<typeof assistantChartSchema>;

/** Asks the owner assistant (Claude, via the local demo service). Throws an Error with a message to show. */
export async function askDemoAssistant(branch: 'branch-a' | 'branch-b', conversation: { role: 'user' | 'assistant'; text: string }[]): Promise<{ answer: string; chart: AssistantChartData | null }> {
  let response: Response;
  try {
    response = await fetch('/api/demo/assistant', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ branch, conversation }), signal: AbortSignal.timeout(120_000) });
  } catch {
    throw new Error('The assistant did not respond. Check the connection and ask again.');
  }
  if (!response.ok) {
    const parsed = z.object({ message: z.string().max(300) }).safeParse(await response.json().catch(() => null));
    throw new Error(parsed.success ? parsed.data.message : 'The assistant could not answer. Try again.');
  }
  const { answer, chart } = assistantSchema.parse(await response.json());
  return { answer, chart };
}

/** Sends a recorded question for speech-to-text and returns the words heard. */
export async function transcribeDemoQuestion(audio: Blob): Promise<string> {
  const bytes = new Uint8Array(await audio.arrayBuffer());
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  const mimeType = audio.type.split(';')[0] || 'audio/webm';
  let response: Response;
  try {
    response = await fetch('/api/demo/transcribe', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ audio: btoa(binary), mimeType }), signal: AbortSignal.timeout(45_000) });
  } catch {
    throw new Error('The speech service did not respond. Check the connection and try again.');
  }
  if (!response.ok) {
    const parsed = z.object({ message: z.string().max(300) }).safeParse(await response.json().catch(() => null));
    throw new Error(parsed.success ? parsed.data.message : 'Your question could not be heard. Try again or type it.');
  }
  return z.object({ text: z.string().max(4000) }).parse(await response.json()).text;
}

/** Reads an answer aloud: returns playable audio of the text. */
export async function speakDemoAnswer(text: string): Promise<Blob> {
  let response: Response;
  try {
    response = await fetch('/api/demo/speak', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }), signal: AbortSignal.timeout(45_000) });
  } catch {
    throw new Error('The speech service did not respond. Check the connection and try again.');
  }
  if (!response.ok) {
    const parsed = z.object({ message: z.string().max(300) }).safeParse(await response.json().catch(() => null));
    throw new Error(parsed.success ? parsed.data.message : 'This answer could not be read aloud.');
  }
  const { audio, mimeType } = z.object({ audio: z.string().max(8_000_000), mimeType: z.literal('audio/mpeg') }).parse(await response.json());
  return new Blob([Uint8Array.from(atob(audio), character => character.charCodeAt(0))], { type: mimeType });
}

const totalsSchema = z.object({ totalPaise: count, bills: count, units: count, averageBillPaise: count });
const branchId = z.enum(['branch-a', 'branch-b']);
const overviewSchema = z.object({
  demo: z.literal(true),
  sample: z.literal(true),
  period: z.enum(['today', 'last_7_days', 'last_30_days']),
  current: totalsSchema,
  previous: totalsSchema,
  byBranch: z.array(totalsSchema.extend({ branch: branchId })),
  daily: z.array(z.object({ date: z.string(), branchAPaise: count, branchBPaise: count, branchABills: count, branchBBills: count })).max(31),
  topProducts: z.array(z.object({ sku: z.string(), name: z.string(), category: z.string(), units: count, revenuePaise: count })),
  categories: z.array(z.object({ category: z.string(), units: count, revenuePaise: count })),
});
export type DemoOverview = Omit<z.infer<typeof overviewSchema>, 'demo' | 'sample'>;
export type OverviewScope = 'both' | 'branch-a' | 'branch-b';
export type OverviewPeriod = DemoOverview['period'];

/** Owner overview: period totals against the previous equal span, 30-day trend by branch, rankings and low stock. */
export async function fetchDemoOverview(scope: OverviewScope, period: OverviewPeriod): Promise<DemoOverview> {
  const response = await fetch(`/api/demo/overview?scope=${scope}&period=${period}`, { cache: 'no-store', signal: AbortSignal.timeout(6000) });
  if (!response.ok) throw new Error('Local demo service unavailable');
  const { demo: _demo, sample: _sample, ...overview } = overviewSchema.parse(await response.json());
  return overview;
}
