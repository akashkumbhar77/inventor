import { describe, expect, it } from 'vitest';
import { busyHours, dailySales, inventory, ownerOverview, periodRange, salesByCategory, salesSummary, topProducts } from './analytics.js';
import { sampleCatalog } from './catalog.js';
import { generateSampleHistory } from './history.js';
import type { DemoSale } from './store.js';

const now = new Date(2026, 10, 24, 15, 0);
const sale = (day: number, branch: 'branch-a' | 'branch-b', sku: string, quantity: number, unitPricePaise: number, category = 'Accessories'): DemoSale => ({
  checkoutId: `${day}-${branch}-${sku}`, invoiceNo: 'X', issuedAt: new Date(2026, 10, day, 12).toISOString(), branch, buyerName: 'x', buyerPhone: '', salespersonName: '', totalPaise: quantity * unitPricePaise,
  lines: [{ sku, name: sku, detail: '', category, quantity, unitPricePaise, discountPaise: 0, lineTotalPaise: quantity * unitPricePaise }],
});

describe('sample history', () => {
  it('is deterministic, covers the 30 days before today and holds no customer details', () => {
    const history = generateSampleHistory(sampleCatalog, now);
    expect(generateSampleHistory(sampleCatalog, now)).toEqual(history);
    const days = new Set(history.map(item => new Date(item.issuedAt).getDate() + 100 * new Date(item.issuedAt).getMonth()));
    expect(days.size).toBe(30);
    expect(history.some(item => new Date(item.issuedAt) >= new Date(2026, 10, 24))).toBe(false);
    expect(new Set(history.map(item => item.buyerName))).toEqual(new Set(['Sample customer']));
    for (const item of history) expect(item.totalPaise).toBe(item.lines.reduce((sum, line) => sum + line.lineTotalPaise, 0));
  });
});

describe('demo analytics', () => {
  const sales = [sale(24, 'branch-a', 'CABLE', 3, 1000), sale(24, 'branch-b', 'PHONE', 1, 50000, 'Smartphones'), sale(23, 'branch-a', 'CABLE', 1, 1000), sale(2, 'branch-a', 'PHONE', 2, 50000, 'Smartphones'), sale(30 - 31, 'branch-a', 'CABLE', 9, 1000)];

  it('summarises a period per branch', () => {
    expect(salesSummary(sales, 'today', 'both', now)).toMatchObject({ totalPaise: 53000, bills: 2, units: 4, byBranch: [{ branch: 'Branch A', totalPaise: 3000, bills: 1 }, { branch: 'Branch B', totalPaise: 50000, bills: 1 }] });
    expect(salesSummary(sales, 'yesterday', 'branch-a', now)).toMatchObject({ totalPaise: 1000, bills: 1 });
    expect(salesSummary(sales, 'this_month', 'branch-a', now).totalPaise).toBe(104000);
    expect(salesSummary(sales, 'last_month', 'branch-a', now).totalPaise).toBe(9000);
  });

  it('ranks products by units or value and groups by category', () => {
    expect(topProducts(sales, 'this_month', 'both', now, 'units').map(item => [item.sku, item.units])).toEqual([['CABLE', 4], ['PHONE', 3]]);
    expect(topProducts(sales, 'this_month', 'both', now, 'revenue')[0]?.sku).toBe('PHONE');
    expect(salesByCategory(sales, 'today', 'both', now).map(item => item.category)).toEqual(['Smartphones', 'Accessories']);
  });

  it('returns one entry per day, ending today', () => {
    const days = dailySales(sales, 'branch-a', now, 30);
    expect(days).toHaveLength(30);
    expect(days[29]).toEqual({ date: '2026-11-24', totalPaise: 3000, bills: 1 });
    expect(periodRange('last_7_days', now).from).toEqual(new Date(2026, 10, 18));
  });

  it('filters inventory to low stock', () => {
    const low = inventory(sampleCatalog, 'branch-a', 'low');
    expect(low.map(row => row.sku).sort()).toEqual(['DEMO-LAPTOP-01', 'DEMO-PHONE-02']);
  });
});

describe('owner overview', () => {
  const at = (item: DemoSale, day: number, hour: number): DemoSale => ({ ...item, checkoutId: `${item.checkoutId}-${hour}`, issuedAt: new Date(2026, 10, day, hour).toISOString() });
  const sales = [
    sale(24, 'branch-a', 'CABLE', 3, 1000),
    sale(24, 'branch-b', 'PHONE', 1, 50000, 'Smartphones'),
    sale(23, 'branch-a', 'CABLE', 1, 1000),
    at(sale(23, 'branch-b', 'CABLE', 5, 1000), 23, 16),
    sale(17, 'branch-a', 'CABLE', 2, 1000),
    sale(16, 'branch-a', 'CABLE', 7, 1000),
  ];

  it('compares today so far with yesterday up to the same time', () => {
    const overview = ownerOverview(sales, 'both', 'today', now);
    expect(overview.current).toEqual({ totalPaise: 53000, bills: 2, units: 4, averageBillPaise: 26500 });
    // The 16:00 sale yesterday is after 15:00, so it is not part of "yesterday up to now".
    expect(overview.previous).toMatchObject({ totalPaise: 1000, bills: 1 });
    expect(overview.byBranch).toEqual([
      { branch: 'branch-a', totalPaise: 3000, bills: 1, units: 3, averageBillPaise: 3000 },
      { branch: 'branch-b', totalPaise: 50000, bills: 1, units: 1, averageBillPaise: 50000 },
    ]);
  });

  it('compares the last 7 days with the 7 days before and filters by branch', () => {
    const overview = ownerOverview(sales, 'branch-a', 'last_7_days', now);
    expect(overview.current.totalPaise).toBe(3000 + 1000); // 18–24 Nov
    expect(overview.previous.totalPaise).toBe(2000 + 7000); // 11–17 Nov up to 15:00
    expect(overview.topProducts.map(item => item.sku)).toEqual(['CABLE']);
    expect(overview.categories.map(item => item.category)).toEqual(['Accessories']);
  });

  it('splits 30 daily totals by branch', () => {
    const overview = ownerOverview(sales, 'both', 'last_30_days', now);
    expect(overview.daily).toHaveLength(30);
    expect(overview.daily[29]).toEqual({ date: '2026-11-24', branchAPaise: 3000, branchBPaise: 50000, branchABills: 1, branchBBills: 1 });
  });
});

describe('busy hours', () => {
  // 24 Nov 2026 is a Tuesday; 21 Nov a Saturday.
  const at = (day: number, hour: number, branch: 'branch-a' | 'branch-b' = 'branch-a', id = ''): DemoSale => ({ ...sale(day, branch, `S${hour}${id}`, 1, 1000), checkoutId: `${day}-${hour}-${branch}${id}`, issuedAt: new Date(2026, 10, day, hour, 30).toISOString() });

  it('counts bills per Monday-first weekday and hour, over the hours that had sales', () => {
    const sales = [at(21, 18), at(21, 18, 'branch-a', 'b'), at(14, 18), at(24, 11), at(24, 14), at(21, 19, 'branch-b'), at(-10, 9)];
    const result = busyHours(sales, 'branch-a', now);
    // The 21 October sale (day -10) is outside the 28 days; Branch B is excluded.
    expect(result.hours).toEqual([11, 12, 13, 14, 15, 16, 17, 18]);
    expect(result.bills[5]![7]).toBe(3);
    expect(result.bills[1]![0]).toBe(1);
    expect(result.bills.flat().reduce((sum, count) => sum + count, 0)).toBe(5);
    expect(result.busiestHour).toEqual({ hour: 18, bills: 3 });
    // 12–1 pm is the first hour with no bills on any day.
    expect(result.quietestHour).toEqual({ hour: 12, bills: 0 });
    expect(result.busiestDay).toEqual({ weekday: 5, bills: 3 });
  });

  it('is empty when the branch has no sales', () => {
    expect(busyHours([], 'branch-a', now)).toMatchObject({ hours: [], busiestHour: null, quietestHour: null, busiestDay: null });
  });

  it('gives the sample history an evening peak to show', () => {
    const result = busyHours(generateSampleHistory(sampleCatalog, now), 'branch-a', now);
    const byHour = result.hours.map((_, index) => result.bills.reduce((sum, row) => sum + row[index]!, 0));
    expect(result.hours).toEqual([10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
    expect(result.busiestHour!.hour).toBeGreaterThanOrEqual(17);
    expect(result.busiestHour!.bills).toBe(Math.max(...byHour));
    // Weekends get more bills in the sample.
    expect([5, 6]).toContain(result.busiestDay!.weekday);
  });
});
