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

export const sendBillEmail = (config: EmailConfig, email: BillEmail & { pdf: Buffer }, fetchFn: typeof fetch = fetch): Promise<void> =>
  sendEmail(config, { to: email.to, subject: email.subject, text: email.text, attachment: { name: email.fileName, content: email.pdf } }, fetchFn);

/** Any plain-text email through Brevo, with an optional attachment. */
export async function sendEmail(config: EmailConfig, email: { to: string; subject: string; text: string; attachment?: { name: string; content: Buffer } }, fetchFn: typeof fetch = fetch): Promise<void> {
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
        ...(email.attachment ? { attachment: [{ name: email.attachment.name, content: email.attachment.content.toString('base64') }] } : {}),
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
