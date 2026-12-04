import { randomUUID } from 'node:crypto';
import type { BillEmail } from './email.js';
import type { SyncTarget } from './sync-client.js';

/**
 * Asks the central server to email a bill (the server holds the Brevo key; counters no longer do). The customer's
 * address travels with this one request and is not kept on the counter or the server.
 * Errors are plain messages for the cashier, with a reference to quote from the server log.
 */
export async function emailBillViaServer(target: SyncTarget, email: BillEmail & { pdf: Buffer; senderName: string }, send: typeof fetch = fetch): Promise<void> {
  const requestId = randomUUID();
  const reference = `(ref ${requestId.slice(0, 8)})`;
  let response: Response;
  try {
    response = await send(new URL('/sync/v1/bill-email', target.url), {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-device-id': target.deviceId, authorization: `Bearer ${target.secret}`, 'x-request-id': requestId },
      body: JSON.stringify({ to: email.to, subject: email.subject, text: email.text, fileName: email.fileName, senderName: email.senderName, pdfBase64: email.pdf.toString('base64') }),
      signal: AbortSignal.timeout(45_000),
    });
  } catch {
    throw new Error('Could not reach the server to email the bill. Check the internet connection and try again.');
  }
  if (response.ok) return;
  const body = await response.json().catch(() => undefined) as { message?: unknown } | undefined;
  if (response.status === 401) throw new Error(`The server did not accept this counter. Ask the owner to reconnect it. ${reference}`);
  const message = typeof body?.message === 'string' ? body.message : `Email not sent (HTTP ${response.status}).`;
  throw new Error(`${message} ${reference}`);
}
