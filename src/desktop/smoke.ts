import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright';

const application = await electron.launch({ args: ['.'] });
try {
  const page = await application.firstWindow();
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.getByRole('heading', { name: 'Business overview' }).waitFor();
  assert.equal(page.url(), 'stockroom://app/');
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
  assert.equal(await page.getByRole('button', { name: 'Checkout unavailable' }).isDisabled(), true);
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
  assert.deepEqual(errors, []);
  process.stdout.write('Desktop smoke test passed\n');
} finally {
  await application.close();
}