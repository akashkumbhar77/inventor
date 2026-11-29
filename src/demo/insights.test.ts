import { describe, expect, it } from 'vitest';
import { buildInsights } from './insights.js';
import type { DemoProduct, DemoRecords } from './store.js';

const empty: DemoRecords = { movements: [], sales: [], receipts: [], returns: [], transfers: [] };
const product = (sku: string, a: number, b: number): DemoProduct => ({ sku, name: sku, detail: '', category: 'Audio', pricePaise: 100, stocks: { 'branch-a': a, 'branch-b': b }, reorder: 4, icon: 'audio' });

describe('simulated insights', () => {
  it('suggests a transfer when the other branch has spare stock, otherwise reordering', () => {
    const insights = buildInsights([product('SPARE', 2, 10), product('SHORT', 1, 3), product('FINE', 9, 9)], empty, 'branch-a');
    expect(insights.map(item => [item.rule, item.action])).toEqual([['Branch balance', 'transfers'], ['Low stock', 'receiving']]);
    expect(insights[0]?.evidence).toMatch(/Branch B has 10/);
  });

  it('reports the top seller from recorded sale movements only', () => {
    const records: DemoRecords = { ...empty, movements: [
      { id: 'M1', at: '', kind: 'sale', branch: 'branch-a', sku: 'X', name: 'Cable', change: -3, balanceAfter: 7, reference: 'SR/DEMO/0001', note: '' },
      { id: 'M2', at: '', kind: 'sale', branch: 'branch-b', sku: 'Y', name: 'Phone', change: -9, balanceAfter: 1, reference: 'SR/DEMO/0002', note: '' },
    ] };
    expect(buildInsights([], records, 'branch-a')).toEqual([expect.objectContaining({ id: 'top-seller', title: 'Cable is selling fastest' })]);
  });

  it('presents low-stock evidence in Marathi without changing the product name or action', () => {
    expect(buildInsights([product('SHORT', 1, 3)], empty, 'branch-a', 'mr')).toEqual([
      expect.objectContaining({ rule: 'साठा कमी', title: 'SHORT पुन्हा मागवा', action: 'receiving', evidence: expect.stringContaining('शाखा अ') }),
    ]);
  });
});
