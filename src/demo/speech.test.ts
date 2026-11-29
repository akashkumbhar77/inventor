import { describe, expect, it } from 'vitest';
import { resolveSpeech, SpeechUnavailableError } from './speech.js';

const audio = new Uint8Array([1, 2, 3]);
const reply = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;

/** A stand-in for fetch that records each request and returns the given reply. */
function recording(body: unknown) {
  const sent: { url: string; init: RequestInit }[] = [];
  const send = (async (url: string, init: RequestInit) => { sent.push({ url, init }); return new Response(JSON.stringify(body)); }) as typeof fetch;
  return { sent, speech: resolveSpeech({ SARVAM_API_KEY: 'test-key' }, send)! };
}

describe('Sarvam speech', () => {
  it('is off without a key', () => {
    expect(resolveSpeech({})).toBeNull();
  });

  it('transcribes with saaras:v4 and detects the language, so Marathi works with the app in English', async () => {
    const { sent, speech } = recording({ request_id: 'r1', transcript: ' आज किती विक्री झाली? ', language_code: 'mr-IN', language_probability: 1 });
    expect(await speech.transcribe(audio, 'audio/webm')).toBe('आज किती विक्री झाली?');
    expect(sent[0]!.url).toBe('https://api.sarvam.ai/speech-to-text');
    expect(sent[0]!.init.headers).toEqual({ 'api-subscription-key': 'test-key' });
    const form = sent[0]!.init.body as FormData;
    expect([form.get('model'), form.get('language_code')]).toEqual(['saaras:v4', 'unknown']);
    const file = form.get('file') as File;
    expect([file.name, file.type, file.size]).toEqual(['question.webm', 'audio/webm', 3]);
  });

  it('reads Marathi answers in a Marathi voice and English ones in the default voice, as MP3', async () => {
    const { sent, speech } = recording({ request_id: 'r2', audios: [Buffer.from('ID3a').toString('base64'), Buffer.from('bc').toString('base64')] });
    expect(Buffer.from(await speech.speak('आज ₹1,24,500 ची विक्री झाली.')).toString()).toBe('ID3abc');
    await speech.speak('Sales were ₹1,24,500 today.');
    expect(sent[0]!.url).toBe('https://api.sarvam.ai/text-to-speech');
    expect(sent[0]!.init.headers).toEqual({ 'api-subscription-key': 'test-key', 'content-type': 'application/json' });
    expect(JSON.parse(sent[0]!.init.body as string)).toEqual({ text: 'आज ₹1,24,500 ची विक्री झाली.', model: 'bulbul:v4-flash', language_code: 'mr-IN', speaker: 'ishita_mr_conversational', enable_preprocessing: true, output_audio_codec: 'mp3' });
    expect(JSON.parse(sent[1]!.init.body as string)).toMatchObject({ language_code: 'en-IN', model: 'bulbul:v4-flash' });
    expect(JSON.parse(sent[1]!.init.body as string)).not.toHaveProperty('speaker');
  });

  it('turns provider failures into clear owner messages', async () => {
    const cases: [typeof fetch, number][] = [
      [reply(403, { error: { code: 'invalid_api_key_error' } }), 503],
      [reply(402, { error: { code: 'insufficient_quota_error' } }), 503],
      [reply(429, {}), 429],
      [reply(400, {}), 422],
      [reply(422, {}), 422],
      [reply(500, {}), 502],
      [reply(200, { unexpected: true }), 502],
      [(async () => { throw new TypeError('offline'); }) as typeof fetch, 502],
    ];
    for (const [send, status] of cases) {
      const speech = resolveSpeech({ SARVAM_API_KEY: 'k' }, send)!;
      for (const attempt of [speech.transcribe(audio, 'audio/webm'), speech.speak('Hello')]) {
        const error = await attempt.catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(SpeechUnavailableError);
        expect((error as SpeechUnavailableError).status).toBe(status);
      }
    }
  });
});
