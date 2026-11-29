import { afterEach, describe, expect, it, vi } from 'vitest';
import { DemoApiError, fetchDemoCatalog, resetDemoCatalog, submitDemoSale } from './client.js';
import { sampleCatalog } from './catalog.js';

const generation = '550e8400-e29b-41d4-a716-446655440000';

afterEach(() => vi.unstubAllGlobals());

describe('same-machine demo client', () => {
  it('accepts a marked demo catalog and rejects malformed data', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ demo: true, generation, products: sampleCatalog })).mockResolvedValueOnce(Response.json({ demo: true, generation, products: [{ sku: 'broken' }] })));
    expect(await fetchDemoCatalog()).toEqual({ generation, products: sampleCatalog });
    await expect(fetchDemoCatalog()).rejects.toThrow();
  });

  it('sends the same checkout identity and parses the demo sale', async () => {
    const request = { generation, checkoutId: 'demo-1', branch: 'branch-a' as const, buyerName: 'Walk-in Demo', buyerPhone: '90000 00000', lines: [{ sku: 'DEMO-CABLE-01', quantity: 2 }] };
    const salePayload = {
      checkoutId: 'demo-1',
      invoiceNo: 'SR/DEMO/0001',
      issuedAt: '2026-11-21T10:00:00.000Z',
      branch: 'branch-a',
      buyerName: 'Walk-in Demo',
      buyerPhone: '90000 00000',
      salespersonName: '',
      totalPaise: 259800,
      lines: [{ sku: 'DEMO-CABLE-01', name: 'USB-C cable', detail: '1 metre · Black', category: 'Accessories', quantity: 2, unitPricePaise: 129900, discountPaise: 0, lineTotalPaise: 259800 }],
    };
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ demo: true, generation, sale: salePayload, products: sampleCatalog }));
    vi.stubGlobal('fetch', fetchMock);
    const result = await submitDemoSale(request);
    expect(result.sale).toEqual(salePayload);
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual(request);
  });

  it('distinguishes definite rejection from an uncertain server error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ code: 'DEMO_REJECTED' }, { status: 409 })).mockResolvedValueOnce(new Response(null, { status: 500 })).mockResolvedValueOnce(new Response(null, { status: 409 })));
    const request = { generation, checkoutId: 'demo-1', branch: 'branch-a' as const, lines: [{ sku: 'DEMO-CABLE-01', quantity: 1 }] };
    await expect(submitDemoSale(request)).rejects.toMatchObject({ definitive: true });
    await expect(submitDemoSale(request)).rejects.toMatchObject({ definitive: false });
    await expect(submitDemoSale(request)).rejects.toMatchObject({ definitive: false });
    expect(new DemoApiError('failed', false)).toBeInstanceOf(Error);
  });

  it('resets the sample catalog through the demo API', async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ demo: true, generation, products: sampleCatalog }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await resetDemoCatalog()).toEqual({ generation, products: sampleCatalog });
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/demo/reset');
    expect(fetchMock.mock.calls[0]?.[1]?.method).toBe('POST');
  });

  it('identifies a stale checkout after demo data was reset', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ code: 'DEMO_RESET' }, { status: 409 })));
    const request = { generation, checkoutId: 'demo-1', branch: 'branch-a' as const, lines: [{ sku: 'DEMO-CABLE-01', quantity: 1 }] };
    await expect(submitDemoSale(request)).rejects.toMatchObject({ demoReset: true });
  });

  it('keeps network failures and mismatched success responses uncertain', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce(new TypeError('network failure')).mockResolvedValueOnce(Response.json({ demo: true, generation, sale: { checkoutId: 'wrong', branch: 'branch-a', totalPaise: 129900 }, products: sampleCatalog })));
    const request = { generation, checkoutId: 'demo-1', branch: 'branch-a' as const, lines: [{ sku: 'DEMO-CABLE-01', quantity: 1 }] };
    await expect(submitDemoSale(request)).rejects.toMatchObject({ definitive: false });
    await expect(submitDemoSale(request)).rejects.toMatchObject({ definitive: false });
  });
});