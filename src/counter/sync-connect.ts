import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import type { SyncTarget } from './sync-client.js';
import { numberFloorsSchema, type NumberFloors } from './number-floors.js';
import { billingModeSchema, type BillingMode } from './billing-mode.js';

/** Plain HTTP is allowed only to this machine or the shop's own network, and only in test mode. */
function isLocalHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host === '::1') return true;
  if (isIP(host) !== 4) return false;
  const [a, b] = host.split('.').map(Number) as [number, number];
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}

/** Whether a saved server address is still allowed (plain HTTP stops being allowed when test mode is switched off). */
export const isAllowedServerUrl = (url: string, testMode: boolean): boolean => {
  const parsed = new URL(url);
  return parsed.protocol === 'https:' || (parsed.protocol === 'http:' && testMode && isLocalHost(parsed.hostname));
};

/**
 * Reads the server address the owner app shows (e.g. http://192.168.1.10:3100).
 * shortcut: test-mode counters may use http:// to a local or private address so the branch laptops can sync with a
 * development server on the shop network; real (go-live) counters require https://. Upgrade when hosting (D5) exists.
 */
export function parseServerAddress(address: string, testMode: boolean): string {
  let parsed: URL;
  try {
    parsed = new URL(address.trim());
  } catch {
    throw new Error('Enter the server address shown in the owner app, e.g. http://192.168.1.10:3100');
  }
  if (isAllowedServerUrl(parsed.origin, testMode)) return parsed.origin;
  throw new Error(testMode ? 'Use https://, or http:// only to this computer or the shop network.' : 'The server address must start with https://.');
}

/**
 * Trades the owner's one-time connection code for this counter's device secret. A new counter omits `branchId`: the code
 * decides it. Also returns the branch's numbering floors (empty from a server that predates them).
 */
export async function enrolCounter(input: { url: string; deviceId: string; branchId?: string; code: string; appVersion: string; localLastSequence?: number; replaces?: string; testBills?: number }, send: typeof fetch = fetch): Promise<{ secret: string; branchId: string; floors: NumberFloors; billing: BillingMode | null }> {
  const requestId = randomUUID();
  let response: Response;
  try {
    response = await send(new URL('/sync/v1/enrol', input.url), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-request-id': requestId },
      body: JSON.stringify({ deviceId: input.deviceId, branchId: input.branchId, enrolmentCode: input.code.trim(), appVersion: input.appVersion, localLastSequence: input.localLastSequence, replaces: input.replaces, testBills: input.testBills }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    throw new ConnectionCheckError(`Could not reach the server at ${input.url}. Check it is running and this laptop is on the same network.`, requestId, { cause: error });
  }
  const body = await response.json().catch(() => ({})) as { secret?: unknown; branchId?: unknown; message?: unknown; code?: unknown };
  if (!response.ok || typeof body.secret !== 'string' || typeof body.branchId !== 'string') {
    throw new ConnectionCheckError(`${typeof body.message === 'string' ? body.message : `The server refused the code (HTTP ${response.status}).`} (ref ${requestId.slice(0, 8)})`,
      requestId, undefined, typeof body.code === 'string' ? body.code : null);
  }
  const floors = numberFloorsSchema.safeParse(body);
  if (!floors.success && ('invoiceFloors' in body || 'skuFloors' in body)) {
    throw new ConnectionCheckError(`The server sent numbering this counter cannot read. Nothing was changed; contact support (ref ${requestId.slice(0, 8)}).`, requestId);
  }
  const billing = billingModeSchema.safeParse((body as { billing?: unknown }).billing);
  return { secret: body.secret, branchId: body.branchId, floors: floors.success ? floors.data : { invoiceFloors: {}, skuFloors: {} }, billing: billing.success ? billing.data : null };
}

export class ConnectionCheckError extends Error {
  constructor(message: string, readonly requestId: string | null = null, options?: ErrorOptions, readonly code: string | null = null) {
    super(message, options);
  }
}

/** Confirms the code before it is saved: the server accepts this device, and the device belongs to this counter's branch. */
export async function checkConnection(target: SyncTarget, branchId: string, send: typeof fetch = fetch): Promise<{ lastSequence: number; paused: boolean }> {
  const requestId = randomUUID();
  let response: Response;
  try {
    response = await send(new URL('/sync/v1/device', target.url), {
      headers: { 'x-device-id': target.deviceId, authorization: `Bearer ${target.secret}`, 'x-request-id': requestId, ...(target.appVersion ? { 'x-counter-version': target.appVersion } : {}) },
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    throw new ConnectionCheckError(`Could not reach the server at ${target.url}. Check it is running and this laptop is on the same network.`, requestId, { cause: error });
  }
  if (response.status === 401) throw new ConnectionCheckError(`The server did not accept this code for device ${target.deviceId}. Ask for a new code made for this counter (ref ${requestId.slice(0, 8)}).`, requestId);
  if (!response.ok) throw new ConnectionCheckError(`The server could not check this counter (HTTP ${response.status}, ref ${requestId.slice(0, 8)}).`, requestId);
  const device = await response.json() as { branchId?: unknown; lastSequence?: unknown; paused?: unknown };
  if (device.branchId !== branchId) throw new ConnectionCheckError(`This code is for ${String(device.branchId)}, but this counter is ${branchId}.`, requestId);
  return { lastSequence: Number(device.lastSequence), paused: device.paused === true };
}
