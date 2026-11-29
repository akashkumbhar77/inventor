import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import type { SyncTarget } from './sync-client.js';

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
 * Reads a connection code (`<server URL>#<device secret>`, printed by `sync:register-device`).
 * shortcut: test-mode counters may use http:// to a local or private address so the branch laptops can sync with a
 * development server on the shop network; real (go-live) counters require https://. Upgrade when hosting (D5) exists.
 */
export function parseConnectionCode(code: string, testMode: boolean): { url: string; secret: string } {
  let parsed: URL;
  try {
    parsed = new URL(code.trim());
  } catch {
    throw new Error('That is not a connection code. Copy the whole line the server printed.');
  }
  const secret = parsed.hash.slice(1);
  if (!/^[\w-]{32,}$/.test(secret)) throw new Error('That connection code is incomplete. Copy the whole line the server printed.');
  if (parsed.protocol === 'https:') return { url: parsed.origin, secret };
  if (parsed.protocol === 'http:' && testMode && isLocalHost(parsed.hostname)) return { url: parsed.origin, secret };
  throw new Error(testMode ? 'Use https://, or http:// only to this computer or the shop network.' : 'The server address must start with https://.');
}

export class ConnectionCheckError extends Error {
  constructor(message: string, readonly requestId: string | null = null, options?: ErrorOptions) {
    super(message, options);
  }
}

/** Confirms the code before it is saved: the server accepts this device, and the device belongs to this counter's branch. */
export async function checkConnection(target: SyncTarget, branchId: string, send: typeof fetch = fetch): Promise<{ lastSequence: number; paused: boolean }> {
  const requestId = randomUUID();
  let response: Response;
  try {
    response = await send(new URL('/sync/v1/device', target.url), {
      headers: { 'x-device-id': target.deviceId, authorization: `Bearer ${target.secret}`, 'x-request-id': requestId }, signal: AbortSignal.timeout(10_000),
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
