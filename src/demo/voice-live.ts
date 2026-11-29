import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron } from 'playwright';
import { resolveTranscriber } from './speech.js';

/**
 * Live check (costs a few paise, needs internet and SARVAM_API_KEY): records a Marathi question
 * with Electron's own recorder (WebM/Opus, as the Insights screen sends) and sends it to Sarvam.
 * Electron ignores Chromium's fake-audio-file switch, so the sample is played into the recorder
 * through Web Audio; the microphone permission itself is covered by test:demo-ui.
 * Usage: npm run test:voice-live [-- path/to/your-question.wav]
 * Without a file, macOS speaks a sample question with its Hindi voice (an approximation of Marathi).
 */
const transcribe = resolveTranscriber();
if (!transcribe) throw new Error('Add SARVAM_API_KEY to the .env file first.');
const work = mkdtempSync(join(tmpdir(), 'stockroom-voice-'));
const question = 'आज किती विक्री झाली?';
const wav = process.argv[2] ? resolve(process.argv[2]) : join(work, 'question.wav');
if (!process.argv[2]) execFileSync('say', ['-v', 'Lekha', '-o', wav, '--data-format=LEI16@16000', question]);
const sample = readFileSync(wav);
const page = createServer((request, response) => response.end(request.url === '/question.wav' ? sample : '<!doctype html><title>voice</title>')).listen(0, '127.0.0.1');
await new Promise(done => page.once('listening', done));
const desktop = await electron.launch({ args: ['.'] });
try {
  await desktop.firstWindow();
  const opened = desktop.waitForEvent('window');
  await desktop.evaluate(({ BrowserWindow }, url) => { void new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true } }).loadURL(url); }, `http://127.0.0.1:${(page.address() as { port: number }).port}/`);
  const window = await opened;
  await window.waitForLoadState();
  const recorded = await window.evaluate(async () => {
    const context = new AudioContext();
    const source = context.createBufferSource();
    source.buffer = await context.decodeAudioData(await (await fetch('/question.wav')).arrayBuffer());
    const output = context.createMediaStreamDestination();
    source.connect(output);
    const recorder = new MediaRecorder(output.stream);
    const chunks: Blob[] = [];
    recorder.ondataavailable = event => chunks.push(event.data);
    const stopped = new Promise(done => { recorder.onstop = done; });
    recorder.start();
    source.onended = () => setTimeout(() => recorder.stop(), 300);
    source.start();
    await stopped;
    const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return { base64: btoa(binary), mimeType: recorder.mimeType };
  });
  assert.match(recorded.mimeType, /^audio\/webm/);
  const text = await transcribe(Buffer.from(recorded.base64, 'base64'), 'audio/webm', 'mr');
  process.stdout.write(`Sent ${recorded.mimeType}; Sarvam heard: "${text}"\n`);
  assert.match(text, /किती/, 'Expected the Marathi question to be recognised');
  process.stdout.write('Live voice check passed\n');
} finally {
  await desktop.close();
  page.close();
  rmSync(work, { recursive: true, force: true });
}
