import { z } from 'zod';
import { isEmail, sendEmail, type EmailConfig } from '../counter/email.js';

/** Largest bill PDF a counter may send (an A4 bill is far smaller). */
export const MAX_BILL_PDF_BYTES = 2 * 1024 * 1024;
/** Per counter, so a faulty or misused counter cannot send mail without limit through the shop's Brevo account. */
export const BILL_EMAILS_PER_HOUR = 30;

/**
 * A customer's bill, sent on behalf of a counter. The server passes it straight to Brevo: the address, text and PDF
 * are not stored or logged (the counter records only that a bill was emailed). Moving sending here keeps the Brevo
 * key off the counters (go-live blocker, 2026-11-29).
 */
export const billEmailSchema = z.object({
  to: z.string().max(254).refine(isEmail, 'Enter a valid email address'),
  subject: z.string().min(1).max(200),
  text: z.string().min(1).max(20_000),
  fileName: z.string().regex(/^[\w-]{1,120}\.pdf$/),
  senderName: z.string().min(1).max(70).regex(/^[^\r\n<>"]+$/),
  pdfBase64: z.base64().max(Math.ceil(MAX_BILL_PDF_BYTES / 3) * 4),
}).strict();
export type BillEmailRequest = z.infer<typeof billEmailSchema>;

export class BillEmailRefused extends Error {
  constructor(readonly code: 'EMAIL_NOT_PDF' | 'EMAIL_RATE_LIMITED', message: string) {
    super(message);
  }
}

export interface BillEmailSender {
  send(deviceId: string, email: BillEmailRequest): Promise<void>;
}

export function createBillEmailSender(options: { email: Omit<EmailConfig, 'senderName'>; fetch?: typeof fetch; now?: () => number }): BillEmailSender {
  const now = options.now ?? Date.now;
  const recent = new Map<string, number[]>();
  return {
    async send(deviceId, email) {
      const pdf = Buffer.from(email.pdfBase64, 'base64');
      if (pdf.length === 0 || pdf.length > MAX_BILL_PDF_BYTES || pdf.subarray(0, 5).toString('latin1') !== '%PDF-') {
        throw new BillEmailRefused('EMAIL_NOT_PDF', 'The bill attachment is not a PDF.');
      }
      const hourAgo = now() - 3_600_000;
      const sent = (recent.get(deviceId) ?? []).filter(time => time > hourAgo);
      if (sent.length >= BILL_EMAILS_PER_HOUR) {
        recent.set(deviceId, sent);
        throw new BillEmailRefused('EMAIL_RATE_LIMITED', `This counter has emailed ${BILL_EMAILS_PER_HOUR} bills in the last hour. Try again later.`);
      }
      // Counted before sending, so retries after a Brevo failure also count towards the limit.
      recent.set(deviceId, [...sent, now()]);
      await sendEmail({ ...options.email, senderName: email.senderName }, {
        to: email.to, subject: email.subject, text: email.text, attachment: { name: email.fileName, content: pdf },
      }, options.fetch);
    },
  };
}
