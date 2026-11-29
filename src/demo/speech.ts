import * as z from 'zod/v4';

/**
 * The owner's voice, through Sarvam AI's REST APIs: speech-to-text for spoken questions
 * (the language is detected, so Marathi works whatever the app's language setting) and
 * text-to-speech to read answers aloud. Only the recording or the answer text is sent.
 */
export interface Speech {
  transcribe: (audio: Uint8Array<ArrayBuffer>, mimeType: string) => Promise<string>;
  /** Returns MP3 audio of the text, in a Marathi voice when the text is in Devanagari. */
  speak: (text: string) => Promise<Uint8Array>;
}

export class SpeechUnavailableError extends Error {
  constructor(message: string, readonly status: 422 | 429 | 502 | 503) {
    super(message);
  }
}

/** Sarvam rejects REST audio longer than 30 seconds; the client stops recording before that. */
export const maxSpeechSeconds = 25;
/** Sarvam's text-to-speech limit per request. */
export const maxSpokenCharacters = 2500;
const api = 'https://api.sarvam.ai';
const transcriptSchema = z.object({ transcript: z.string() });
const audioSchema = z.object({ audios: z.array(z.string()).min(1) });
const devanagari = /[ऀ-ॿ]/;

export function resolveSpeech(env: NodeJS.ProcessEnv = process.env, send: typeof fetch = fetch): Speech | null {
  const key = env.SARVAM_API_KEY;
  if (!key) return null;

  async function call<T>(path: string, init: RequestInit, schema: z.ZodType<T>, badRequest: string): Promise<T> {
    let response: Response;
    try {
      response = await send(`${api}${path}`, { ...init, method: 'POST', headers: { 'api-subscription-key': key!, ...init.headers }, signal: AbortSignal.timeout(30_000) });
    } catch {
      throw new SpeechUnavailableError('Could not reach the speech service. Check the internet connection.', 502);
    }
    if (response.status === 403) throw new SpeechUnavailableError('Voice is not set up: the Sarvam API key is missing or invalid.', 503);
    if (response.status === 402) throw new SpeechUnavailableError('Voice is paused: the Sarvam account has no credits left.', 503);
    if (response.status === 429) throw new SpeechUnavailableError('The speech service is busy. Wait a moment and try again.', 429);
    if (response.status === 400 || response.status === 422) throw new SpeechUnavailableError(badRequest, 422);
    if (!response.ok) throw new SpeechUnavailableError('The speech service returned an error. Try again.', 502);
    const parsed = schema.safeParse(await response.json().catch(() => null));
    if (!parsed.success) throw new SpeechUnavailableError('The speech service returned an unexpected reply. Try again.', 502);
    return parsed.data;
  }

  return {
    async transcribe(audio, mimeType) {
      const form = new FormData();
      form.append('file', new Blob([audio], { type: mimeType }), `question.${({ 'audio/wav': 'wav', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a' } as Record<string, string>)[mimeType] ?? 'webm'}`);
      form.append('model', 'saaras:v4');
      // Detect the language: the owner may speak Marathi while the app is set to English.
      form.append('language_code', 'unknown');
      const { transcript } = await call('/speech-to-text', { body: form }, transcriptSchema, 'The recording could not be understood. Speak again for up to 25 seconds.');
      return transcript.trim();
    },
    async speak(text) {
      const marathi = devanagari.test(text);
      const body = {
        text,
        model: 'bulbul:v4-flash',
        language_code: marathi ? 'mr-IN' : 'en-IN',
        // A Marathi voice for Marathi answers; Sarvam's default voice for English.
        ...(marathi ? { speaker: 'ishita_mr_conversational' } : {}),
        // Reads amounts such as ₹1,24,500 and dates as words.
        enable_preprocessing: true,
        output_audio_codec: 'mp3',
      };
      const { audios } = await call('/text-to-speech', { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, audioSchema, 'This answer could not be read aloud.');
      // Decode each piece on its own: joining padded base64 first would cut the audio short.
      return Buffer.concat(audios.map(piece => Buffer.from(piece, 'base64')));
    },
  };
}
