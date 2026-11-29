import * as z from 'zod/v4';

/**
 * Speech-to-text for the owner's spoken questions, through Sarvam AI's REST API.
 * Only the recorded audio is sent; Sarvam returns the text, which then goes to the
 * assistant like a typed question.
 */
export type SpeechLocale = 'en' | 'mr';
export type Transcribe = (audio: Uint8Array<ArrayBuffer>, mimeType: string, locale: SpeechLocale) => Promise<string>;

export class SpeechUnavailableError extends Error {
  constructor(message: string, readonly status: 422 | 429 | 502 | 503) {
    super(message);
  }
}

/** Sarvam rejects REST audio longer than 30 seconds; the client stops recording before that. */
export const maxSpeechSeconds = 25;
const endpoint = 'https://api.sarvam.ai/speech-to-text';
const responseSchema = z.object({ transcript: z.string() });

export function resolveTranscriber(env: NodeJS.ProcessEnv = process.env, send: typeof fetch = fetch): Transcribe | null {
  const key = env.SARVAM_API_KEY;
  if (!key) return null;
  return async (audio, mimeType, locale) => {
    const form = new FormData();
    form.append('file', new Blob([audio], { type: mimeType }), `question.${({ 'audio/wav': 'wav', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a' } as Record<string, string>)[mimeType] ?? 'webm'}`);
    form.append('model', 'saaras:v4');
    form.append('language_code', locale === 'mr' ? 'mr-IN' : 'en-IN');
    let response: Response;
    try {
      response = await send(endpoint, { method: 'POST', headers: { 'api-subscription-key': key }, body: form, signal: AbortSignal.timeout(30_000) });
    } catch {
      throw new SpeechUnavailableError('Could not reach the speech service. Check the internet connection.', 502);
    }
    if (response.status === 403) throw new SpeechUnavailableError('Voice questions are not set up: the Sarvam API key is missing or invalid.', 503);
    if (response.status === 402) throw new SpeechUnavailableError('Voice questions are paused: the Sarvam account has no credits left.', 503);
    if (response.status === 429) throw new SpeechUnavailableError('The speech service is busy. Wait a moment and try again.', 429);
    if (response.status === 400) throw new SpeechUnavailableError('The recording could not be understood. Speak again for up to 25 seconds.', 422);
    if (!response.ok) throw new SpeechUnavailableError('The speech service returned an error. Try again.', 502);
    const parsed = responseSchema.safeParse(await response.json().catch(() => null));
    if (!parsed.success) throw new SpeechUnavailableError('The speech service returned an unexpected reply. Try again.', 502);
    return parsed.data.transcript.trim();
  };
}
