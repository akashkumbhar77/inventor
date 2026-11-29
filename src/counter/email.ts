/** Bill emails through Brevo's transactional email API. The address is used for this send only and never stored. */
export interface EmailConfig {
  apiKey: string;
  senderEmail: string;
  senderName: string;
}

export interface BillEmail {
  to: string;
  subject: string;
  text: string;
  fileName: string;
}

export const isEmail = (value: string): boolean => value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);

export async function sendBillEmail(config: EmailConfig, email: BillEmail & { pdf: Buffer }, fetchFn: typeof fetch = fetch): Promise<void> {
  if (!isEmail(email.to)) throw new Error('Enter a valid email address');
  let response: Response;
  try {
    response = await fetchFn('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': config.apiKey, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        sender: { email: config.senderEmail, name: config.senderName },
        to: [{ email: email.to }],
        subject: email.subject,
        textContent: email.text,
        attachment: [{ name: email.fileName, content: email.pdf.toString('base64') }],
      }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new Error('Could not reach the email service. Check the internet connection and try again.');
  }
  if (response.ok) return;
  const detail = await response.json().then((body: { message?: unknown }) => (typeof body.message === 'string' ? body.message : ''), () => '');
  // Brevo's message explains sender or quota problems; it never contains the API key.
  throw new Error(`Email not sent (${response.status}${detail ? `: ${detail.slice(0, 160)}` : ''})`);
}
