import { describe, expect, it, vi } from 'vitest';
import { sendBillEmail, type EmailConfig } from './email.js';

const config: EmailConfig = { apiKey: 'test-key-123', senderEmail: 'counter@example.com', senderName: 'DEMO MOBILE STORE' };
const email = { to: 'customer@example.com', subject: 'Bill A/2026-27/0001', text: 'Net amount ₹1', fileName: 'Bill-A-2026-27-0001.pdf', pdf: Buffer.from('%PDF-demo') };

describe('sendBillEmail', () => {
  it('posts the bill with the PDF attached to Brevo', async () => {
    const fetchFn = vi.fn<typeof fetch>(async () => new Response('{"messageId":"m-1"}', { status: 201 }));
    await sendBillEmail(config, email, fetchFn);
    const [url, init] = fetchFn.mock.calls[0]!;
    expect(url).toBe('https://api.brevo.com/v3/smtp/email');
    expect((init!.headers as Record<string, string>)['api-key']).toBe('test-key-123');
    expect(JSON.parse(String(init!.body))).toEqual({
      sender: { email: 'counter@example.com', name: 'DEMO MOBILE STORE' },
      to: [{ email: 'customer@example.com' }],
      subject: 'Bill A/2026-27/0001',
      textContent: 'Net amount ₹1',
      attachment: [{ name: 'Bill-A-2026-27-0001.pdf', content: Buffer.from('%PDF-demo').toString('base64') }],
    });
  });

  it('rejects a bad address without calling Brevo', async () => {
    const fetchFn = vi.fn<typeof fetch>();
    await expect(sendBillEmail(config, { ...email, to: 'not-an-email' }, fetchFn)).rejects.toThrow('Enter a valid email address');
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('turns provider and network failures into plain messages without the key', async () => {
    const refused = vi.fn<typeof fetch>(async () => new Response('{"code":"unauthorized","message":"Key not found"}', { status: 401 }));
    const failure = await sendBillEmail(config, email, refused).catch((error: Error) => error);
    expect(failure).toEqual(new Error('Email not sent (401: Key not found)'));
    expect(String(failure)).not.toContain('test-key-123');

    const offline = vi.fn<typeof fetch>(async () => { throw new TypeError('fetch failed'); });
    await expect(sendBillEmail(config, email, offline)).rejects.toThrow('Could not reach the email service');
  });
});
