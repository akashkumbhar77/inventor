import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright';
import { createDemoServer } from '../demo/server.js';

// The preview forwards to the demo API on port 4311; this test starts its own there in phase 2.
if (await fetch('http://127.0.0.1:4311/api/demo/catalog').then(() => true, () => false)) {
  throw new Error('Stop the demo API on port 4311 (npm run demo) before running this test.');
}
/** 1.5 s of silence as a WAV file, so read-aloud really plays in the test. */
function silentWav(): Uint8Array {
  const samples = 24000;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + samples * 2, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(32000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36); wav.writeUInt32LE(samples * 2, 40);
  return wav;
}
const heard: { bytes: number; mimeType: string }[] = [];
const spoken: string[] = [];
const demoApi = await createDemoServer({
  assistantProvider: { name: 'Anthropic', model: 'claude-opus-5-5', client: { messages: { create: async () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'आज दोन्ही शाखांमध्ये विक्री झाली.' }] }) } } } as never,
  speech: {
    transcribe: async (audio, mimeType) => { heard.push({ bytes: audio.length, mimeType }); return 'आज किती विक्री झाली?'; },
    speak: async text => { spoken.push(text); return silentWav(); },
  },
});
const application = await electron.launch({ args: ['.', '--use-fake-device-for-media-stream'] });
try {
  const page = await application.firstWindow();
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.getByRole('heading', { name: 'Business overview' }).waitFor();
  assert.equal(page.url(), 'stockroom://app/');
  await page.getByText('Demo service offline').waitFor();
  assert.equal(await page.evaluate(() => 'require' in window), false);

  const preferences = await application.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    if (!window) throw new Error('Desktop window is missing');
    const getter = Reflect.get(window.webContents, 'getLastWebPreferences');
    if (typeof getter !== 'function') throw new Error('Desktop preferences are unavailable');
    const result: unknown = Reflect.apply(getter, window.webContents, []);
    if (typeof result !== 'object' || result === null) throw new Error('Invalid desktop preferences');
    return {
      nodeIntegration: Reflect.get(result, 'nodeIntegration'),
      contextIsolation: Reflect.get(result, 'contextIsolation'),
      sandbox: Reflect.get(result, 'sandbox'),
    };
  });
  assert.equal(preferences?.nodeIntegration, false);
  assert.equal(preferences?.contextIsolation, true);
  assert.equal(preferences?.sandbox, true);
  assert.equal(await page.evaluate(async () => (await navigator.permissions.query({ name: 'geolocation' })).state), 'denied');
  const blockedDirective = await page.evaluate(() => new Promise<string>(resolve => {
    document.addEventListener('securitypolicyviolation', event => resolve(event.violatedDirective), { once: true });
    new WebSocket('ws://127.0.0.1:9');
  }));
  assert.equal(blockedDirective, 'connect-src');

  assert.equal(await page.locator('.navigation').getByRole('button', { name: 'Overview' }).getAttribute('aria-current'), 'page');
  assert.equal(await page.getByRole('button', { name: 'Branch A (current)' }).getAttribute('aria-pressed'), 'true');
  await page.getByRole('button', { name: 'Switch to Branch B' }).click();
  assert.equal((await page.locator('.branch-switch [data-branch][aria-pressed="true"]').getAttribute('data-branch')), 'branch-b');
  await page.getByRole('button', { name: 'Switch to Branch A' }).click();
  assert.equal((await page.locator('.branch-switch [data-branch][aria-pressed="true"]').getAttribute('data-branch')), 'branch-a');

  await page.locator('.navigation').getByRole('button', { name: 'Billing' }).click();
  await page.getByRole('button', { name: 'Add USB-C cable', exact: true }).click();
  assert.equal(await page.locator('.total-line strong').innerText(), '₹1,299');
  assert.equal(await page.getByRole('button', { name: 'Complete demo sale' }).isDisabled(), true);
  await page.getByRole('button', { name: 'Remove one USB-C cable' }).click();
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Current cart');
  await page.getByRole('button', { name: 'Add USB-C cable', exact: true }).click();
  page.once('dialog', dialog => { void dialog.dismiss(); });
  await page.getByRole('button', { name: 'Switch to Branch B' }).click();
  assert.equal((await page.locator('.branch-switch [data-branch][aria-pressed="true"]').getAttribute('data-branch')), 'branch-a');
  assert.equal(await page.locator('.total-line strong').innerText(), '₹1,299');
  await page.getByRole('textbox', { name: 'Search products or SKU' }).focus();
  assert.notEqual(await page.locator('.search').evaluate(element => getComputedStyle(element).outlineStyle), 'none');
  page.once('dialog', dialog => { void dialog.accept(); });
  await page.getByRole('button', { name: 'Switch to Branch B' }).click();
  assert.equal(await page.getByText('Your cart is empty').count(), 1);
  await page.getByRole('button', { name: 'Add USB-C cable', exact: true }).click();
  await page.locator('.navigation').getByRole('button', { name: 'Overview' }).click();
  page.once('dialog', dialog => { void dialog.dismiss(); });
  await page.getByRole('button', { name: 'New sale' }).click();
  assert.equal(await page.getByRole('heading', { name: 'Business overview' }).count(), 1);
  page.once('dialog', dialog => { void dialog.accept(); });
  await page.getByRole('button', { name: 'New sale' }).click();
  assert.equal(await page.getByText('Your cart is empty').count(), 1);
  await page.getByRole('button', { name: 'Add USB-C cable', exact: true }).click();
  await page.locator('.navigation').getByRole('button', { name: 'Overview' }).click();
  page.once('dialog', dialog => { void dialog.dismiss(); });
  await page.getByRole('button', { name: 'Switch to Branch A' }).click();
  assert.equal((await page.locator('.branch-switch [data-branch][aria-pressed="true"]').getAttribute('data-branch')), 'branch-b');
  page.once('dialog', dialog => { void dialog.accept(); });
  await page.getByRole('button', { name: 'Switch to Branch A' }).click();
  assert.equal((await page.locator('.branch-switch [data-branch][aria-pressed="true"]').getAttribute('data-branch')), 'branch-a');

  // Phase 2: with the demo API running, Insights works in the preview window itself, including a voice question.
  await demoApi.listen(4311, '127.0.0.1');
  await page.getByRole('button', { name: 'Retry' }).click();
  await page.getByText('Demo service offline').waitFor({ state: 'detached' });
  await page.locator('.navigation').getByRole('button', { name: 'Insights' }).click();
  await page.getByRole('heading', { name: 'Ask about your shop' }).waitFor();
  const busy = page.locator('.chart-card', { has: page.getByRole('heading', { name: 'When customers come' }) });
  await busy.getByText('Busiest time:').waitFor();
  assert.equal(await busy.locator('tbody tr').count(), 7);
  assert.equal(await busy.locator('.heat-cell').count(), 70);
  await busy.locator('.heat-cell').first().click();
  assert.match(await busy.locator('.heatmap-tip').innerText(), /^Monday, 10–11 am: \d+ bills? in the last 4 weeks$/);
  await page.getByRole('button', { name: 'Ask by voice' }).click();
  await page.getByRole('button', { name: 'Stop and ask' }).waitFor();
  await page.waitForTimeout(1500);
  await page.getByRole('button', { name: 'Stop and ask' }).click();
  await page.locator('.chat-turn.user').getByText('आज किती विक्री झाली?').waitFor();
  await page.locator('.chat-turn.assistant').getByText('आज दोन्ही शाखांमध्ये विक्री झाली.').waitFor();
  assert.equal(heard.length, 1);
  assert.equal(heard[0]!.mimeType, 'audio/webm');
  assert.ok(heard[0]!.bytes > 1000, `Expected a real recording, received ${heard[0]!.bytes} bytes`);
  // A spoken question gets its answer read aloud; the button returns to Listen when it ends.
  // "Stop" shows only while the audio is really playing; a blocked or broken source falls back to Listen with an error.
  const answer = page.locator('.chat-turn.assistant').last();
  await answer.getByRole('button', { name: 'Stop' }).waitFor({ timeout: 10_000 });
  await answer.getByRole('button', { name: 'Listen' }).waitFor({ timeout: 10_000 });
  assert.deepEqual(spoken, ['आज दोन्ही शाखांमध्ये विक्री झाली.']);
  await answer.getByRole('button', { name: 'Listen' }).click();
  await answer.getByRole('button', { name: 'Stop' }).waitFor({ timeout: 10_000 });
  await answer.getByRole('button', { name: 'Stop' }).click();
  await answer.getByRole('button', { name: 'Listen' }).waitFor();
  assert.equal(spoken.length, 2);
  assert.equal(await page.locator('.assistant').getByRole('alert').count(), 0);
  // Still nothing beyond the preview's own origin.
  assert.equal(await page.evaluate(async () => fetch('http://127.0.0.1:4311/api/demo/catalog').then(() => 'reached', () => 'blocked')), 'blocked');
  assert.deepEqual(errors, []);
  process.stdout.write('Desktop smoke test passed\n');
} finally {
  await application.close();
  await demoApi.close();
}