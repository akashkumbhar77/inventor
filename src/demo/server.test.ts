import type { INestApplication } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDemoServer } from './server.js';
import { DemoStore } from './store.js';

let application: INestApplication | undefined;
let baseUrl: string;

async function currentGeneration(): Promise<string> {
  const data = await (await fetch(`${baseUrl}/api/demo/catalog`)).json() as { generation: string };
  return data.generation;
}

beforeEach(async () => {
  application = await createDemoServer({ assistantProvider: null });
  await application.listen(0, '127.0.0.1');
  baseUrl = await application.getUrl();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await application?.close();
  application = undefined;
});

describe('same-machine demo API', () => {
  it('serves sample stock and applies an idempotent demo sale', async () => {
    const body = { generation: await currentGeneration(), checkoutId: 'demo-checkout-1', branch: 'branch-a', lines: [{ sku: 'DEMO-CABLE-01', quantity: 2 }] };
    const submit = () => fetch(`${baseUrl}/api/demo/sales`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    expect((await submit()).status).toBe(200);
    expect((await submit()).status).toBe(200);

    const response = await fetch(`${baseUrl}/api/demo/catalog`);
    const data = await response.json() as { demo: boolean; products: { sku: string; stocks: { 'branch-a': number; 'branch-b': number } }[] };
    expect(data.demo).toBe(true);
    expect(data.products.find(product => product.sku === 'DEMO-CABLE-01')?.stocks).toEqual({ 'branch-a': 8, 'branch-b': 3 });
    const reset = await fetch(`${baseUrl}/api/demo/reset`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(reset.status).toBe(200);
    const restored = await (await fetch(`${baseUrl}/api/demo/catalog`)).json() as { products: { sku: string; stocks: { 'branch-a': number } }[] };
    expect(restored.products.find(product => product.sku === 'DEMO-CABLE-01')?.stocks['branch-a']).toBe(10);
    const stale = await submit();
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ code: 'DEMO_RESET' });
  });

  it('rejects invalid requests and cross-origin sales without changing stock', async () => {
    const request = { generation: await currentGeneration(), checkoutId: 'demo-checkout-2', branch: 'branch-a', lines: [{ sku: 'DEMO-CABLE-01', quantity: 1 }] };
    const crossOrigin = await fetch(`${baseUrl}/api/demo/sales`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://example.com' }, body: JSON.stringify(request) });
    expect(crossOrigin.status).toBe(403);
    const invalid = await fetch(`${baseUrl}/api/demo/sales`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...request, lines: [{ sku: 'DEMO-CABLE-01', quantity: -1 }] }) });
    expect(invalid.status).toBe(400);
    for (const discount of [{ kind: 'percent', basisPoints: 10_001 }, { kind: 'amount', paise: 0 }, { kind: 'amount', paise: 1.5 }, { kind: 'fixed', paise: 100 }]) {
      const badDiscount = await fetch(`${baseUrl}/api/demo/sales`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...request, salespersonName: 'Asha', lines: [{ sku: 'DEMO-CABLE-01', quantity: 1, discount }] }) });
      expect(badDiscount.status).toBe(400);
    }
    const data = await (await fetch(`${baseUrl}/api/demo/catalog`)).json() as { products: { sku: string; stocks: { 'branch-a': number } }[] };
    expect(data.products.find(product => product.sku === 'DEMO-CABLE-01')?.stocks['branch-a']).toBe(10);
  });

  it('reports an unexpected store failure as uncertain rather than a rejected sale', async () => {
    vi.spyOn(DemoStore.prototype, 'checkout').mockImplementation(() => { throw new Error('unexpected failure'); });
    const body = { generation: await currentGeneration(), checkoutId: 'demo-checkout-3', branch: 'branch-a', lines: [{ sku: 'DEMO-CABLE-01', quantity: 1 }] };
    const response = await fetch(`${baseUrl}/api/demo/sales`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    expect(response.status).toBe(500);
  });

  it('rejects a foreign-origin reset and keeps the demo stock unchanged', async () => {
    const body = { generation: await currentGeneration(), checkoutId: 'demo-checkout-4', branch: 'branch-a', lines: [{ sku: 'DEMO-CABLE-01', quantity: 1 }] };
    expect((await fetch(`${baseUrl}/api/demo/sales`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).status).toBe(200);
    const reset = await fetch(`${baseUrl}/api/demo/reset`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://example.com' }, body: '{}' });
    expect(reset.status).toBe(403);
    const data = await (await fetch(`${baseUrl}/api/demo/catalog`)).json() as { products: { sku: string; stocks: { 'branch-a': number } }[] };
    expect(data.products.find(product => product.sku === 'DEMO-CABLE-01')?.stocks['branch-a']).toBe(9);
  });

  it('does not oversell when two demo sales compete for the same stock', async () => {
    const generation = await currentGeneration();
    const submit = (checkoutId: string) => fetch(`${baseUrl}/api/demo/sales`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ generation, checkoutId, branch: 'branch-a', lines: [{ sku: 'DEMO-CABLE-01', quantity: 6 }] }) });
    const responses = await Promise.all([submit('demo-a'), submit('demo-b')]);
    expect(responses.map(response => response.status).sort()).toEqual([200, 409]);
    const data = await (await fetch(`${baseUrl}/api/demo/catalog`)).json() as { products: { sku: string; stocks: { 'branch-a': number; 'branch-b': number } }[] };
    expect(data.products.find(product => product.sku === 'DEMO-CABLE-01')?.stocks).toEqual({ 'branch-a': 4, 'branch-b': 3 });
  });

  it('returns an explicit rejection when a fictional sale cannot be applied', async () => {
    const body = { generation: await currentGeneration(), checkoutId: 'demo-rejected', branch: 'branch-a', lines: [{ sku: 'DEMO-CABLE-01', quantity: 11 }] };
    const submit = () => fetch(`${baseUrl}/api/demo/sales`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    for (const response of [await submit(), await submit()]) {
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ code: 'DEMO_REJECTED' });
    }
  });

  it('applies demo operations once, explains rejections and lists records', async () => {
    const generation = await currentGeneration();
    const post = (path: string, body: unknown, origin?: string) => fetch(`${baseUrl}/api/demo/${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(origin ? { origin } : {}) }, body: JSON.stringify(body) });
    const receipt = { generation, operationId: 'receive-1', branch: 'branch-b', sku: 'DEMO-CABLE-01', quantity: 5 };
    expect((await post('receipts', receipt)).status).toBe(200);
    expect((await post('receipts', receipt)).status).toBe(200);
    expect((await post('receipts', { ...receipt, operationId: 'receive-2' }, 'https://example.com')).status).toBe(403);
    expect((await post('receipts', { ...receipt, operationId: 'receive-3', quantity: 0 })).status).toBe(400);

    const transfer = await post('transfers', { generation, operationId: 'transfer-1', from: 'branch-a', sku: 'DEMO-CABLE-01', quantity: 50 });
    expect(transfer.status).toBe(409);
    expect(await transfer.json()).toMatchObject({ code: 'DEMO_REJECTED', message: 'Only 10 USB-C cable available to dispatch.' });

    const dispatched = await post('transfers', { generation, operationId: 'transfer-2', from: 'branch-a', sku: 'DEMO-CABLE-01', quantity: 2 });
    const transferNo = (await dispatched.json() as { result: { transferNo: string } }).result.transferNo;
    expect((await post('transfers/sync', { generation, operationId: 'sync-1', transferNo })).status).toBe(200);
    const records = await (await fetch(`${baseUrl}/api/demo/records`)).json() as { receipts: unknown[]; movements: { change: number; balanceAfter: number }[] };
    expect(records.receipts).toHaveLength(1);
    expect(records.movements).toEqual([expect.objectContaining({ change: -2, balanceAfter: 8 }), expect.objectContaining({ change: 5, balanceAfter: 8 })]);
  });

  it('serves 30 days of chart data and validates assistant questions', async () => {
    const analytics = await (await fetch(`${baseUrl}/api/demo/analytics?branch=branch-a`)).json() as { sample: boolean; daily: unknown[]; topThisMonth: unknown[] };
    expect(analytics.sample).toBe(true);
    expect(analytics.daily).toHaveLength(30);
    expect((await fetch(`${baseUrl}/api/demo/analytics?branch=branch-c`)).status).toBe(400);
    const overview = await (await fetch(`${baseUrl}/api/demo/overview?scope=both&period=last_7_days`)).json() as { sample: boolean; daily: unknown[]; byBranch: unknown[]; previous: { totalPaise: number } };
    expect(overview.sample).toBe(true);
    expect(overview.daily).toHaveLength(30);
    expect(overview.byBranch).toHaveLength(2);
    expect(overview.previous.totalPaise).toBeGreaterThan(0);
    expect((await fetch(`${baseUrl}/api/demo/overview?scope=branch-c&period=today`)).status).toBe(400);
    expect((await fetch(`${baseUrl}/api/demo/overview?scope=both&period=forever`)).status).toBe(400);
    const ask = (body: unknown) => fetch(`${baseUrl}/api/demo/assistant`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    expect((await ask({ branch: 'branch-a', conversation: [] })).status).toBe(400);
    expect((await ask({ branch: 'branch-a', conversation: [{ role: 'user', text: 'x'.repeat(2001) }] })).status).toBe(400);
    expect((await ask({ branch: 'branch-a', conversation: [{ role: 'assistant', text: 'hi' }] })).status).toBe(400);
  });
});

describe('demo assistant endpoint', () => {
  it('returns the answer and reports an unconfigured AI service clearly', async () => {
    await application?.close();
    const provider = { name: 'Anthropic', model: 'claude-opus-5-5', client: { messages: { create: async () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'Answer.' }] }) } } };
    application = await createDemoServer({ assistantProvider: provider as never });
    await application.listen(0, '127.0.0.1');
    baseUrl = await application.getUrl();
    const body = JSON.stringify({ branch: 'branch-a', conversation: [{ role: 'user', text: 'What sold most this month?' }] });
    const response = await fetch(`${baseUrl}/api/demo/assistant`, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
    expect(await response.json()).toEqual({ demo: true, answer: 'Answer.', chart: null });

    await application.close();
    application = await createDemoServer({ assistantProvider: null });
    await application.listen(0, '127.0.0.1');
    baseUrl = await application.getUrl();
    const unavailable = await fetch(`${baseUrl}/api/demo/assistant`, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).toMatchObject({ code: 'AI_UNAVAILABLE' });
  });
});

describe('demo voice endpoints', () => {
  it('validates recordings and answers, passes them to Sarvam and reports a missing key', async () => {
    await application?.close();
    const received: [number[], string][] = [];
    const spoken: string[] = [];
    application = await createDemoServer({ assistantProvider: null, speech: {
      transcribe: async (audio, mimeType) => { received.push([[...audio], mimeType]); return 'आज किती विक्री झाली?'; },
      speak: async text => { spoken.push(text); return new Uint8Array([73, 68, 51]); },
    } });
    await application.listen(0, '127.0.0.1');
    baseUrl = await application.getUrl();
    const post = (path: string, body: unknown) => fetch(`${baseUrl}/api/demo/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const ok = await post('transcribe', { audio: Buffer.from([1, 2, 3]).toString('base64'), mimeType: 'audio/webm' });
    expect(await ok.json()).toEqual({ demo: true, text: 'आज किती विक्री झाली?' });
    expect(received).toEqual([[[1, 2, 3], 'audio/webm']]);
    // Safari and iPhone record MP4/AAC.
    expect((await post('transcribe', { audio: 'AAAA', mimeType: 'audio/mp4' })).status).toBe(200);
    expect((await post('transcribe', { audio: 'not base64!', mimeType: 'audio/webm' })).status).toBe(400);
    expect((await post('transcribe', { audio: 'AAAA', mimeType: 'video/mp4' })).status).toBe(400);
    // The language is detected by Sarvam, so the client no longer sends one.
    expect((await post('transcribe', { audio: 'AAAA', mimeType: 'audio/webm', locale: 'mr' })).status).toBe(400);
    // Larger than the default 100 KB JSON limit, as a real 20-second recording is.
    expect((await post('transcribe', { audio: Buffer.alloc(200_000).toString('base64'), mimeType: 'audio/webm' })).status).toBe(200);

    const said = await post('speak', { text: 'आज विक्री झाली.' });
    expect(await said.json()).toEqual({ demo: true, audio: Buffer.from('ID3').toString('base64'), mimeType: 'audio/mpeg' });
    expect(spoken).toEqual(['आज विक्री झाली.']);
    expect((await post('speak', { text: '   ' })).status).toBe(400);
    expect((await post('speak', { text: 'x'.repeat(2501) })).status).toBe(400);

    await application.close();
    application = await createDemoServer({ assistantProvider: null, speech: null });
    await application.listen(0, '127.0.0.1');
    baseUrl = await application.getUrl();
    for (const [path, body] of [['transcribe', { audio: 'AAAA', mimeType: 'audio/webm' }], ['speak', { text: 'Hello' }]] as const) {
      const off = await post(path, body);
      expect(off.status).toBe(503);
      expect(await off.json()).toMatchObject({ code: 'SPEECH_UNAVAILABLE' });
    }
  });
});

describe('barcode linking endpoint', () => {
  it('links a new code to a product and rejects a code in use', async () => {
    const generation = await currentGeneration();
    const link = (operationId: string, sku: string, barcode: string) => fetch(`${baseUrl}/api/demo/products/barcodes`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ generation, operationId, sku, barcode }) });
    const linked = await link('link-1', 'DEMO-PHONE-01', '8901234567890');
    expect(linked.status).toBe(200);
    expect((await linked.json() as { result: { barcodes: string[] } }).result.barcodes).toEqual(['2004000000013', '8901234567890']);
    const clash = await link('link-2', 'DEMO-PHONE-02', '8901234567890');
    expect(clash.status).toBe(409);
    expect(await clash.json()).toMatchObject({ message: 'Barcode 8901234567890 is already used by Demo smartphone.' });
  });
});
