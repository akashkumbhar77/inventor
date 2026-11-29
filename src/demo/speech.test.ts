import { describe, expect, it } from 'vitest';
import { resolveTranscriber, SpeechUnavailableError } from './speech.js';

const audio = new Uint8Array([1, 2, 3]);
const reply = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status });

describe('Sarvam speech-to-text', () => {
  it('is off without a key', () => {
    expect(resolveTranscriber({})).toBeNull();
  });

  it('sends the recording as Marathi to saaras:v4 and returns the transcript', async () => {
    let sent: { url: string; init: RequestInit } | undefined;
    const transcribe = resolveTranscriber({ SARVAM_API_KEY: 'test-key' }, (async (url: string, init: RequestInit) => {
      sent = { url, init };
      return new Response(JSON.stringify({ request_id: 'r1', transcript: ' आज किती विक्री झाली? ', language_code: 'mr-IN' }));
    }) as typeof fetch)!;
    expect(await transcribe(audio, 'audio/webm', 'mr')).toBe('आज किती विक्री झाली?');
    expect(sent!.url).toBe('https://api.sarvam.ai/speech-to-text');
    expect(sent!.init.headers).toEqual({ 'api-subscription-key': 'test-key' });
    const form = sent!.init.body as FormData;
    expect(form.get('model')).toBe('saaras:v4');
    expect(form.get('language_code')).toBe('mr-IN');
    const file = form.get('file') as File;
    expect([file.name, file.type, file.size]).toEqual(['question.webm', 'audio/webm', 3]);
  });

  it('turns provider failures into clear owner messages', async () => {
    const failing = async (send: typeof fetch) => resolveTranscriber({ SARVAM_API_KEY: 'k' }, send)!(audio, 'audio/webm', 'en').catch((error: unknown) => error);
    const cases: [typeof fetch, number][] = [
      [reply(403, { error: { code: 'invalid_api_key_error' } }) as typeof fetch, 503],
      [reply(402, { error: { code: 'insufficient_quota_error' } }) as typeof fetch, 503],
      [reply(429, {}) as typeof fetch, 429],
      [reply(400, {}) as typeof fetch, 422],
      [reply(500, {}) as typeof fetch, 502],
      [reply(200, { unexpected: true }) as typeof fetch, 502],
      [(async () => { throw new TypeError('offline'); }) as typeof fetch, 502],
    ];
    for (const [send, status] of cases) {
      const error = await failing(send);
      expect(error).toBeInstanceOf(SpeechUnavailableError);
      expect((error as SpeechUnavailableError).status).toBe(status);
    }
  });
});
