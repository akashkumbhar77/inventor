import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { _electron as electron, type ElectronApplication } from 'playwright';
import { createServer, type ViteDevServer } from 'vite';
import { createDemoServer } from './server.js';

// Voice path stand-ins: Sarvam returns a fixed Marathi question; Claude answers in Marathi.
/** 6 s of silence as a WAV file, so read-aloud really plays in the test and is still playing when "Stop" is clicked on slower machines. */
function silentWav(): Uint8Array {
  const samples = 96000;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + samples * 2, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(32000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36); wav.writeUInt32LE(samples * 2, 40);
  return wav;
}
const heard: { bytes: number; mimeType: string }[] = [];
const spoken: string[] = [];
const api = await createDemoServer({
  assistantProvider: { name: 'Anthropic', model: 'claude-opus-5-5', client: { messages: { create: async () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'आज दोन्ही शाखांमध्ये विक्री झाली.' }] }) } } } as never,
  speech: {
    transcribe: async (audio, mimeType) => { heard.push({ bytes: audio.length, mimeType }); return 'आज किती विक्री झाली?'; },
    speak: async text => { spoken.push(text); return silentWav(); },
  },
});
let vite: ViteDevServer | undefined;
let desktop: ElectronApplication | undefined;
try {
  await api.listen(0, '127.0.0.1');
  vite = await createServer({
    root: resolve('app'),
    configFile: false,
    mode: 'demo',
    logLevel: 'error',
    server: {
      host: '127.0.0.1',
      port: 0,
      proxy: {
        '/api/demo': {
          target: await api.getUrl(),
          changeOrigin: true,
          configure: proxy => proxy.on('proxyReq', request => request.setHeader('origin', 'http://127.0.0.1:5174')),
        },
      },
    },
  });
  await vite.listen();
  const address = vite.httpServer?.address();
  if (!address || typeof address === 'string') throw new Error('Demo test server did not start');

  desktop = await electron.launch({ args: ['.', '--use-fake-device-for-media-stream'] });
  await desktop.firstWindow();
  const opened = desktop.waitForEvent('window');
  await desktop.evaluate(({ BrowserWindow }, url) => {
    const window = new BrowserWindow({ width: 1100, height: 800, show: false, webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true } });
    void window.loadURL(url);
  }, `http://127.0.0.1:${address.port}/`);
  const page = await opened;
  const stock = async (): Promise<number> => page.evaluate(async () => {
    const response = await fetch('/api/demo/catalog');
    const data = await response.json() as { products: { sku: string; stocks: { 'branch-a': number } }[] };
    return data.products.find(product => product.sku === 'DEMO-CABLE-01')?.stocks['branch-a'] ?? -1;
  });

  await page.getByText('Local demo: fictional data resets when the service stops.', { exact: false }).waitFor();
  await page.evaluate(() => {
    (window as unknown as { __printedCount?: number }).__printedCount = 0;
    window.print = () => {
      (window as unknown as { __printedCount: number }).__printedCount += 1;
    };
  });
  await page.locator('.navigation').getByRole('button', { name: 'Billing' }).click();
  const longBuyerName = `Demo ${'W'.repeat(75)}`;
  await page.getByPlaceholder('Walk-in Customer (Demo)').fill(longBuyerName);
  await page.getByPlaceholder('90000 00000').fill('90000 00000');
  await page.getByRole('button', { name: 'Add Demo smartphone', exact: true }).click();
  await page.getByRole('button', { name: 'Add USB-C cable', exact: true }).click();
  await page.getByRole('button', { name: 'Add USB-C cable', exact: true }).click();
  await page.getByRole('button', { name: 'Complete demo sale' }).click();
  await page.getByText('Demo sale completed:', { exact: false }).waitFor();
  const generatedBill = page.getByRole('region', { name: 'Generated demo bill SR/DEMO/0001' });
  await generatedBill.waitFor();
  await generatedBill.getByText('INR Fifty Two Thousand Five Hundred Eighty Eight Only').waitFor();
  await generatedBill.getByText(longBuyerName, { exact: true }).waitFor();
  const hasPartyOverflow = await generatedBill.locator('.field-value').first().evaluate(element => (
    element.scrollWidth > element.clientWidth || element.scrollHeight > element.clientHeight
  ));
  assert.equal(hasPartyOverflow, false, 'Long buyer names must remain fully visible without widening the bill page');

  const masthead = generatedBill.locator('#bill-masthead');
  await masthead.getByText('Sairaj Demo Mobile Store & Electronics', { exact: true }).waitFor();
  assert.match(await masthead.innerText(), /SERVICE • SALES • SUPPORT/);
  assert.match(await masthead.innerText(), /Fictional demo address/);

  const itemsTable = generatedBill.locator('#bill-items-table');
  assert.equal(await itemsTable.locator('thead th').count(), 9);
  assert.equal(await itemsTable.locator('tbody tr').count(), 5);
  assert.equal(await itemsTable.locator('tbody tr:not(.blank-row)').count(), 2);
  assert.match(await itemsTable.innerText(), /Demo smartphone/);
  assert.match(await itemsTable.innerText(), /USB-C cable/);
  // Column totals: discount, taxable, GST and amount; the amount column equals the ₹52,588.00 paid.
  assert.match(await itemsTable.innerText(), /TOTAL\t\t3 PCS\t\t0\.00\t44,566\.10\t8,021\.90\t52,588\.00/);
  assert.doesNotMatch(await itemsTable.innerText(), /ROUND OFF/);

  const conditions = generatedBill.locator('#bill-conditions');
  assert.equal(await conditions.getByRole('listitem').count(), 5);
  assert.match(await conditions.innerText(), /Goods once sold will not be taken back or exchanged/);
  assert.match(await conditions.locator('.amount-due').innerText(), /NET AMOUNT[\s\S]*₹ 52,588\.00/);
  const maximumTotalFits = await conditions.locator('.amount-due strong').evaluate(element => {
    const originalText = element.textContent;
    element.textContent = '₹ 18,26,871.00';
    const fits = element.scrollWidth <= element.clientWidth && element.scrollHeight <= element.clientHeight;
    element.textContent = originalText;
    return fits;
  });
  assert.equal(maximumTotalFits, true, 'Maximum supported total must fit the fixed amount panel');
  assert.match(await conditions.locator('.signature-area').innerText(), /Sairaj Demo[\s\S]*Customer's Signature/);
  assert.match(await generatedBill.locator('.demo-stamp').innerText(), /FICTIONAL DEMO BILL/);
  assert.match(await generatedBill.locator('#bill-footer').innerText(), /Fictional data · sample print only/);

  await page.emulateMedia({ media: 'print' });
  const printGeometry = await generatedBill.locator('.bill-page').evaluate(element => {
    const rect = element.getBoundingClientRect();
    return { width: rect.width, height: rect.height };
  });
  assert.ok(Math.abs(printGeometry.width - 793.7) <= 2, `Expected A4 portrait width, received ${printGeometry.width}px`);
  assert.ok(Math.abs(printGeometry.height - 1122.5) <= 2, `Expected A4 portrait height, received ${printGeometry.height}px`);
  await page.emulateMedia({ media: 'screen' });

  await page.locator('.invoice-toolbar').getByRole('button', { name: 'Print bill', exact: true }).click();
  assert.equal(await page.evaluate(() => (window as unknown as { __printedCount?: number }).__printedCount), 1);
  assert.equal(await stock(), 8);
  await page.reload();
  await page.getByText('Local demo: fictional data resets when the service stops.', { exact: false }).waitFor();
  assert.equal(await stock(), 8);

  await page.addInitScript(() => {
    const original = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const mode = sessionStorage.getItem('test-lost-response');
      if (typeof input === 'string' && input === '/api/demo/sales' && (mode === 'armed' || mode === 'armed-rejection')) {
        const response = await original(input, init);
        if ((mode === 'armed' && response.ok) || (mode === 'armed-rejection' && response.status === 409)) {
          sessionStorage.setItem('test-lost-response', 'fired');
          throw new TypeError('Simulated lost response');
        }
        return response;
      }
      return original(input, init);
    };
  });
  await page.evaluate(() => sessionStorage.setItem('test-lost-response', 'armed'));
  await page.reload();
  await page.getByText('Local demo: fictional data resets when the service stops.', { exact: false }).waitFor();
  await page.locator('.navigation').getByRole('button', { name: 'Billing' }).click();
  await page.getByRole('button', { name: 'Add USB-C cable', exact: true }).click();
  await page.getByRole('button', { name: 'Complete demo sale' }).click();
  await page.getByText('Could not confirm the demo sale.', { exact: false }).waitFor();
  assert.equal(await stock(), 7);
  await page.reload();
  await page.getByText('A demo sale needs confirmation.', { exact: false }).waitFor();
  await page.locator('.navigation').getByRole('button', { name: 'Billing' }).click();
  assert.equal(await page.getByRole('button', { name: 'Switch to Branch B' }).isDisabled(), true);
  await page.getByRole('button', { name: 'Retry demo sale' }).click();
  await page.getByText('Demo sale completed:', { exact: false }).waitFor();
  assert.equal(await stock(), 7);
  assert.equal(await page.evaluate(() => sessionStorage.getItem('stockroom-demo-pending-v1')), null);

  page.once('dialog', dialog => { void dialog.accept(); });
  await page.getByRole('button', { name: 'Reset sample data' }).click();
  await page.getByText('Fictional demo data reset.').waitFor();
  assert.equal(await stock(), 10);

  await page.evaluate(async () => {
    await fetch('/api/demo/reset', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  });
  await page.getByRole('button', { name: 'Add USB-C cable', exact: true }).click();
  await page.getByRole('button', { name: 'Complete demo sale' }).click();
  await page.getByText('Demo data changed. Sample stock was refreshed', { exact: false }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Switch to Branch B' }).isDisabled(), false);
  assert.equal(await page.locator('.item-count').innerText(), '1 item');
  assert.equal(await stock(), 10);
  await page.getByRole('button', { name: 'Clear cart' }).click();

  await page.evaluate(() => sessionStorage.setItem('test-lost-response', 'armed'));
  await page.getByRole('button', { name: 'Add USB-C cable', exact: true }).click();
  await page.getByRole('button', { name: 'Complete demo sale' }).click();
  await page.getByText('Could not confirm the demo sale.', { exact: false }).waitFor();
  const competingStatus = await page.evaluate(async () => {
    const catalog = await (await fetch('/api/demo/reset', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json() as { generation: string };
    return (await fetch('/api/demo/sales', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ generation: catalog.generation, checkoutId: 'other-sale', branch: 'branch-b', lines: [{ sku: 'DEMO-CABLE-01', quantity: 1 }] }) })).status;
  });
  assert.equal(competingStatus, 200);
  await page.reload();
  await page.getByText('Demo data was reset. The earlier sale outcome cannot be recovered', { exact: false }).waitFor();
  page.once('dialog', dialog => { void dialog.accept(); });
  await page.getByRole('button', { name: 'Discard unresolved demo cart' }).click();
  await page.getByText('Unresolved fictional sale discarded.', { exact: false }).waitFor();
  const branchBStock = await page.evaluate(async () => {
    const catalog = await (await fetch('/api/demo/catalog')).json() as { products: { sku: string; stocks: { 'branch-b': number } }[] };
    return catalog.products.find(product => product.sku === 'DEMO-CABLE-01')?.stocks['branch-b'];
  });
  assert.equal(branchBStock, 2);

  await page.locator('.navigation').getByRole('button', { name: 'Billing' }).click();
  for (let count = 0; count < 6; count += 1) await page.getByRole('button', { name: 'Add USB-C cable', exact: true }).click();
  const competitor = await page.evaluate(async () => {
    const catalog = await (await fetch('/api/demo/catalog')).json() as { generation: string };
    return (await fetch('/api/demo/sales', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ generation: catalog.generation, checkoutId: 'competing-sale', branch: 'branch-a', lines: [{ sku: 'DEMO-CABLE-01', quantity: 6 }] }) })).status;
  });
  assert.equal(competitor, 200);
  await page.evaluate(() => sessionStorage.setItem('test-lost-response', 'armed-rejection'));
  await page.getByRole('button', { name: 'Complete demo sale' }).click();
  await page.getByText('Could not confirm the demo sale.', { exact: false }).waitFor();
  await page.reload();
  await page.getByText('A demo sale needs confirmation.', { exact: false }).waitFor();
  await page.locator('.navigation').getByRole('button', { name: 'Billing' }).click();
  await page.getByRole('button', { name: 'Retry demo sale' }).click();
  await page.getByText('Demo sale rejected.', { exact: false }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Switch to Branch B' }).isDisabled(), false);
  assert.equal(await page.getByRole('button', { name: 'Remove one USB-C cable' }).isDisabled(), false);
  assert.equal(await stock(), 4);
  // Voice question in Electron: the app's own permission handler must grant the microphone,
  // the recording must reach the transcriber, and the heard question must be answered.
  await page.locator('.navigation').getByRole('button', { name: 'Insights' }).click();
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
  process.stdout.write('Isolated demo UI smoke test passed\n');
} finally {
  await desktop?.close();
  await vite?.close();
  await api.close();
}