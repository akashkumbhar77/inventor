/**
 * End-to-end walkthrough of the owner demo journey across every demo screen,
 * against isolated, ephemeral demo services. Set DEMO_SCREENSHOTS=<dir> to save
 * a screenshot of each screen.
 */
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { _electron as electron, type ElectronApplication, type Page } from 'playwright';
import { createServer, type ViteDevServer } from 'vite';
import { createDemoServer } from './server.js';

/** A stand-in for Claude so the walkthrough never calls the real API: it asks for a real lookup, then answers from its result. */
const assistantCalls: number[] = [];
const assistantProvider = {
  name: 'Anthropic',
  model: 'claude-opus-5-5',
  client: { messages: { create: async (params: { messages: { content: unknown }[] }) => {
    assistantCalls.push(1);
    if (assistantCalls.length % 2 === 1) {
      return { stop_reason: 'tool_use', content: [
        { type: 'tool_use', id: 't1', name: 'get_top_products', input: { period: 'this_month', branch: 'both', rankBy: 'units', limit: 3 } },
      ] };
    }
    const results = params.messages.at(-1)!.content as { content: string }[];
    const top = JSON.parse(results[0]!.content) as { name: string; units: number }[];
    return { stop_reason: 'end_turn', content: [{ type: 'text', text: `${top[0]!.name} sold the most this month: ${top[0]!.units} units.` }] };
  } } },
};
const api = await createDemoServer({ assistantProvider: assistantProvider as never });
let vite: ViteDevServer | undefined;
let desktop: ElectronApplication | undefined;
const screenshots = process.env.DEMO_SCREENSHOTS;

async function shot(page: Page, name: string): Promise<void> {
  if (screenshots) await page.screenshot({ path: resolve(screenshots, `${name}.png`), fullPage: true });
}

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
      proxy: { '/api/demo': { target: await api.getUrl(), changeOrigin: true, configure: proxy => proxy.on('proxyReq', request => request.setHeader('origin', 'http://127.0.0.1:5174')) } },
    },
  });
  await vite.listen();
  const address = vite.httpServer?.address();
  if (!address || typeof address === 'string') throw new Error('Demo test server did not start');

  desktop = await electron.launch({ args: ['.'] });
  await desktop.firstWindow();
  const opened = desktop.waitForEvent('window');
  await desktop.evaluate(({ BrowserWindow }, url) => {
    const window = new BrowserWindow({ width: 1400, height: 900, show: false, webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true } });
    void window.loadURL(url);
  }, `http://127.0.0.1:${address.port}/`);
  const page = await opened;
  const nav = (name: string) => page.locator('.navigation').getByRole('button', { name, exact: true }).click();
  const feedback = (text: string) => page.locator('.operation-feedback').getByText(text, { exact: false }).waitFor();
  /** A keyboard-wedge scanner: characters a few milliseconds apart, then Enter, with no field focused. */
  const scan = async (code: string) => {
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.type(code, { delay: 5 });
    await page.keyboard.press('Enter');
  };
  const stocks = (sku: string) => page.evaluate(async target => {
    const data = await (await fetch('/api/demo/catalog')).json() as { products: { sku: string; stocks: Record<string, number> }[] };
    return data.products.find(product => product.sku === target)?.stocks;
  }, sku);

  await page.getByText('Local demo: fictional data resets when the service stops.', { exact: false }).waitFor();
  const marathi = page.getByRole('button', { name: 'मराठी', exact: true });
  assert.equal(await marathi.count(), 1);
  await marathi.click();
  assert.equal(await page.locator('html').getAttribute('lang'), 'mr');
  assert.equal(await page.locator('.navigation').getByRole('button', { name: 'साठा प्राप्ती', exact: true }).count(), 1);
  await page.getByRole('button', { name: 'English', exact: true }).click();
  assert.equal(await page.locator('html').getAttribute('lang'), 'en');
  await page.evaluate(() => { window.print = () => undefined; });
  await shot(page, '01-overview');

  // 1. Product setup, started from an unknown scan at Receive stock
  await nav('Receive stock');
  await scan('2004000000099');
  await page.locator('.scan-note').getByText('No product has the code 2004000000099.').waitFor();
  await page.getByRole('button', { name: 'Add as a new product' }).click();
  const productForm = page.locator('.add-product-panel');
  await productForm.getByText("after saving you'll go back to Receive stock", { exact: false }).waitFor();
  assert.equal(await productForm.getByLabel('Barcode (optional)').inputValue(), '2004000000099');
  // The scanner's Enter in the barcode field moves on instead of submitting the form.
  await productForm.getByLabel('Barcode (optional)').press('Enter');
  assert.equal(await productForm.getByLabel('Product name').evaluate(element => element === document.activeElement), true);
  await productForm.getByLabel('Product name').fill('Demo fast charger');
  await productForm.getByLabel('SKU').fill('demo-charger-01');
  await productForm.getByLabel('Category').fill('Accessories');
  await productForm.getByLabel('Details (optional)').fill('20 W · White');
  await productForm.getByLabel('Selling price (₹)').fill('1,499');
  await shot(page, '02-add-product-form');
  await page.getByRole('button', { name: 'Create product' }).click();
  await feedback('Demo fast charger (DEMO-CHARGER-01) added with 0 units');
  assert.deepEqual(await stocks('DEMO-CHARGER-01'), { 'branch-a': 0, 'branch-b': 0 });

  // 2. Receiving: back on Receive stock with the new product picked; another scan adds one
  await page.getByRole('heading', { name: 'Receive stock' }).waitFor();
  await page.locator('.scan-note').getByText('Demo fast charger: 1 scanned', { exact: false }).waitFor();
  await scan('2004000000099');
  await page.locator('.scan-note').getByText('Demo fast charger: 2 scanned', { exact: false }).waitFor();
  assert.equal(await page.locator('.demo-form select').inputValue(), 'DEMO-CHARGER-01');
  assert.equal(await page.getByLabel('Quantity received').inputValue(), '2');
  await page.getByLabel('Quantity received').fill('12');
  await page.getByLabel('Supplier or delivery note (optional)').fill('Demo Distributors · DN-104');
  await page.getByRole('button', { name: 'Receive at Branch A' }).click();
  await feedback('RC/DEMO/0001: received 12 × Demo fast charger at Branch A');
  await shot(page, '03-receiving');
  assert.equal((await stocks('DEMO-CHARGER-01'))?.['branch-a'], 12);

  // 3. Sale (existing billing flow)
  await nav('Billing');
  for (let count = 0; count < 3; count += 1) await scan('2004000000075');
  await page.locator('.scan-note').getByText('Added USB-C cable · 3 in cart').waitFor();
  await scan('9999');
  await page.locator('.scan-note').getByText('No product has the code 9999.', { exact: false }).waitFor();
  await page.getByPlaceholder('Scan or type a barcode or SKU to add to the cart').fill('demo-charger-01');
  await page.getByPlaceholder('Scan or type a barcode or SKU to add to the cart').press('Enter');
  await page.locator('.scan-note').getByText('Added Demo fast charger · 1 in cart').waitFor();
  // 10% off the three cables: ₹3,897 − ₹389.70 = ₹3,507.30, plus the ₹1,499 charger.
  const cableLine = page.locator('.cart-line', { hasText: 'USB-C cable' });
  await cableLine.getByRole('button', { name: 'Add discount' }).click();
  await cableLine.getByLabel('Discount percent for USB-C cable').fill('10');
  await cableLine.getByRole('button', { name: 'Apply' }).click();
  await cableLine.getByText('Discount 10% · −₹389.70', { exact: false }).waitFor();
  assert.equal(await page.locator('.total-line strong').textContent(), '₹5,006.30');
  assert.equal(await page.getByRole('button', { name: 'Complete demo sale' }).isDisabled(), true, 'a discounted sale needs a salesperson');
  await page.getByLabel('Salesperson giving the discount (required)').fill('Asha');
  await shot(page, '03b-billing');
  await page.getByRole('button', { name: 'Complete demo sale' }).click();
  await page.getByText('Bill SR/DEMO/0001 generated. Discount ₹389.70 given by Asha.', { exact: false }).waitFor();

  // 4. Returns
  await nav('Returns');
  // With no bill chosen, a scan picks the newest bill that still has the item to return.
  await scan('2004000000075');
  await page.locator('.scan-note').getByText('USB-C cable: 1 fit for resale on SR/DEMO/0001', { exact: false }).waitFor();
  assert.equal(await page.locator('.demo-form select').inputValue() !== '', true);
  await page.getByRole('button', { name: 'Scans: not fit' }).click();
  await scan('2004000000075');
  const cable = page.locator('fieldset', { hasText: 'USB-C cable' });
  assert.equal(await cable.getByLabel('Fit for resale', { exact: true }).inputValue(), '1');
  assert.equal(await cable.getByLabel('Not fit for resale').inputValue(), '1');
  await scan('2004000000013');
  await page.locator('.scan-note').getByText('Demo smartphone is not on bill SR/DEMO/0001.').waitFor();
  await page.getByRole('button', { name: 'Record return' }).click();
  // Returned cables are valued at the discounted price paid: 2 × ₹1,169.10.
  await feedback('RT/DEMO/0001: 2 item(s) returned against SR/DEMO/0001. Reference value ₹2,338.20');
  await shot(page, '04-returns');
  assert.equal((await stocks('DEMO-CABLE-01'))?.['branch-a'], 8);
  await cable.getByLabel('Fit for resale', { exact: true }).fill('2');
  await page.getByRole('button', { name: 'Record return' }).click();
  assert.equal(await cable.getByLabel('Fit for resale', { exact: true }).evaluate(input => (input as HTMLInputElement).validity.rangeOverflow), true);
  assert.equal((await stocks('DEMO-CABLE-01'))?.['branch-a'], 8);

  // 5. Transfers (delivery plan scenario C)
  await nav('Transfers');
  // A second barcode seen for the first time is linked to the existing cable, then picked.
  await scan('8901234567890');
  await page.locator('.scan-note').getByText('No product has the code 8901234567890.').waitFor();
  await page.getByLabel('Existing product for code 8901234567890').selectOption('DEMO-CABLE-01');
  await page.getByRole('button', { name: 'Link', exact: true }).click();
  await feedback('Barcode 8901234567890 linked to USB-C cable.');
  await page.locator('.scan-note').getByText('USB-C cable: 1 scanned', { exact: false }).waitFor();
  assert.equal(await page.locator('.demo-form select').inputValue(), 'DEMO-CABLE-01');
  await page.getByLabel('Quantity').fill('4');
  await page.getByRole('button', { name: 'Dispatch transfer' }).click();
  await feedback('TR/DEMO/0001: dispatched 4 × USB-C cable to Branch B');
  assert.deepEqual(await stocks('DEMO-CABLE-01'), { 'branch-a': 4, 'branch-b': 3 });
  await page.getByRole('button', { name: 'Simulate sync' }).click();
  await feedback('TR/DEMO/0001 synchronized to Branch B (simulated)');
  await page.getByRole('button', { name: 'Switch to Branch B' }).click();
  await page.getByLabel('Units accepted for TR/DEMO/0001').fill('3');
  await page.getByRole('button', { name: 'Receive', exact: true }).click();
  await feedback('TR/DEMO/0001: accepted 3; 1 recorded as not received');
  await shot(page, '05-transfers');
  assert.deepEqual(await stocks('DEMO-CABLE-01'), { 'branch-a': 4, 'branch-b': 6 });

  // 6. Activity
  await nav('Activity');
  await page.getByRole('button', { name: 'Both branches' }).click();
  assert.equal(await page.locator('.table-scroll tbody tr').count(), 7);
  await shot(page, '06-activity');

  // 7. AI preview
  await page.getByRole('button', { name: 'Switch to Branch A' }).click();
  await nav('Insights');
  await page.getByText('Answers come from Claude AI', { exact: false }).waitFor();
  await page.getByRole('heading', { name: 'Daily sales, last 30 days' }).waitFor();
  await page.getByRole('button', { name: 'Which item sold the most this month?' }).click();
  await page.locator('.chat-turn.assistant').getByText('sold the most this month', { exact: false }).waitFor();
  await shot(page, '07-insights');
  await page.getByRole('button', { name: 'Use sample text' }).click();
  await page.getByRole('button', { name: 'Create draft' }).click();
  assert.equal(await page.locator('.draft-box').getByLabel('SKU').inputValue(), 'DEMO-AUDIO-03');
  await shot(page, '08-product-draft');
  assert.equal(await stocks('DEMO-AUDIO-03'), undefined);
  await page.getByRole('button', { name: 'Approve and create product' }).click();
  await feedback('created from the approved draft');
  assert.deepEqual(await stocks('DEMO-AUDIO-03'), { 'branch-a': 0, 'branch-b': 0 });

  await page.getByRole('button', { name: 'मराठी', exact: true }).click();
  await nav('साठा प्राप्ती');
  await page.locator('.demo-form select').selectOption('DEMO-CABLE-01');
  await page.getByLabel('प्राप्त नगसंख्या').fill('2');
  await page.getByRole('button', { name: 'शाखा अ येथे साठा स्वीकारा' }).click();
  await feedback('USB-C cable चे 2 नग स्वीकारले');
  assert.equal((await stocks('DEMO-CABLE-01'))?.['branch-a'], 6);

  await nav('बिलिंग');
  await page.getByRole('button', { name: 'USB-C cable जोडा', exact: true }).click();
  await page.getByRole('button', { name: 'प्रात्यक्षिक विक्री पूर्ण करा' }).click();
  await page.getByText('प्रात्यक्षिक विक्री पूर्ण:', { exact: false }).waitFor();
  await page.getByText('हे वैध GST करबिल नाही.', { exact: false }).first().waitFor();
  assert.equal((await stocks('DEMO-CABLE-01'))?.['branch-a'], 5);

  await nav('परतावा');
  await page.locator('.demo-form select').selectOption({ index: 1 });
  await page.locator('fieldset', { hasText: 'USB-C cable' }).getByLabel('पुन्हा विक्रीयोग्य', { exact: true }).fill('1');
  await page.getByRole('button', { name: 'परताव्याची नोंद करा' }).click();
  await feedback('पैसे परत केल्याची नोंद नाही');
  assert.equal((await stocks('DEMO-CABLE-01'))?.['branch-a'], 6);
  await nav('साठा हस्तांतरण');
  assert.equal(await page.getByRole('button', { name: 'माल रवाना करा' }).count(), 1);
  await nav('हालचाली');
  assert.equal(await page.getByRole('heading', { name: 'साठ्यातील हालचाली' }).count(), 1);
  process.stdout.write('Demo walkthrough passed\n');
} finally {
  await desktop?.close();
  await vite?.close();
  await api.close();
}
