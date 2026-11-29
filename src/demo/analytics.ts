import type { Branch, DemoProduct, DemoSale } from './store.js';

export type Period = 'today' | 'yesterday' | 'last_7_days' | 'this_month' | 'last_month' | 'last_30_days';
export type BranchScope = Branch | 'both';
export const periods: readonly Period[] = ['today', 'yesterday', 'last_7_days', 'this_month', 'last_month', 'last_30_days'];

const branchLabel: Record<Branch, string> = { 'branch-a': 'Branch A', 'branch-b': 'Branch B' };
const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate());
const addDays = (date: Date, days: number) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
/** Local calendar date as YYYY-MM-DD. */
export const dayKey = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

/** Half-open local-time range [from, to) for a named period. */
export function periodRange(period: Period, now: Date): { from: Date; to: Date; label: string } {
  const today = startOfDay(now);
  const tomorrow = addDays(today, 1);
  switch (period) {
    case 'today': return { from: today, to: tomorrow, label: `today (${dayKey(today)})` };
    case 'yesterday': return { from: addDays(today, -1), to: today, label: `yesterday (${dayKey(addDays(today, -1))})` };
    case 'last_7_days': return { from: addDays(today, -6), to: tomorrow, label: 'the last 7 days including today' };
    case 'last_30_days': return { from: addDays(today, -29), to: tomorrow, label: 'the last 30 days including today' };
    case 'this_month': return { from: new Date(today.getFullYear(), today.getMonth(), 1), to: tomorrow, label: `this month so far (${today.toLocaleString('en-IN', { month: 'long' })})` };
    case 'last_month': {
      const from = new Date(today.getFullYear(), today.getMonth() - 1, 1);
      return { from, to: new Date(today.getFullYear(), today.getMonth(), 1), label: from.toLocaleString('en-IN', { month: 'long', year: 'numeric' }) };
    }
  }
}

function select(sales: readonly DemoSale[], period: Period, branch: BranchScope, now: Date): DemoSale[] {
  const { from, to } = periodRange(period, now);
  return sales.filter(sale => {
    const at = new Date(sale.issuedAt);
    return at >= from && at < to && (branch === 'both' || sale.branch === branch);
  });
}

export function salesSummary(sales: readonly DemoSale[], period: Period, branch: BranchScope, now: Date) {
  const chosen = select(sales, period, branch, now);
  const totalPaise = chosen.reduce((sum, sale) => sum + sale.totalPaise, 0);
  const units = chosen.reduce((sum, sale) => sum + sale.lines.reduce((lineSum, line) => lineSum + line.quantity, 0), 0);
  const byBranch = (['branch-a', 'branch-b'] as const)
    .filter(item => branch === 'both' || item === branch)
    .map(item => {
      const own = chosen.filter(sale => sale.branch === item);
      return { branch: branchLabel[item], totalPaise: own.reduce((sum, sale) => sum + sale.totalPaise, 0), bills: own.length };
    });
  return { period: periodRange(period, now).label, branch: branch === 'both' ? 'Both branches' : branchLabel[branch], totalPaise, bills: chosen.length, units, averageBillPaise: chosen.length ? Math.round(totalPaise / chosen.length) : 0, byBranch };
}

export function dailySales(sales: readonly DemoSale[], branch: BranchScope, now: Date, days = 30) {
  const today = startOfDay(now);
  const totals = new Map<string, { totalPaise: number; bills: number }>();
  for (let back = days - 1; back >= 0; back -= 1) totals.set(dayKey(addDays(today, -back)), { totalPaise: 0, bills: 0 });
  for (const sale of sales) {
    if (branch !== 'both' && sale.branch !== branch) continue;
    const entry = totals.get(dayKey(new Date(sale.issuedAt)));
    if (entry) { entry.totalPaise += sale.totalPaise; entry.bills += 1; }
  }
  return [...totals.entries()].map(([date, value]) => ({ date, ...value }));
}

export function topProducts(sales: readonly DemoSale[], period: Period, branch: BranchScope, now: Date, by: 'units' | 'revenue' = 'units', limit = 5) {
  const totals = new Map<string, { sku: string; name: string; category: string; units: number; revenuePaise: number }>();
  for (const sale of select(sales, period, branch, now)) {
    for (const line of sale.lines) {
      const entry = totals.get(line.sku) ?? { sku: line.sku, name: line.name, category: line.category, units: 0, revenuePaise: 0 };
      entry.units += line.quantity;
      entry.revenuePaise += line.lineTotalPaise;
      totals.set(line.sku, entry);
    }
  }
  return [...totals.values()]
    .sort((first, second) => (by === 'units' ? second.units - first.units || second.revenuePaise - first.revenuePaise : second.revenuePaise - first.revenuePaise))
    .slice(0, Math.max(1, Math.min(limit, 20)));
}

export function salesByCategory(sales: readonly DemoSale[], period: Period, branch: BranchScope, now: Date) {
  const totals = new Map<string, { category: string; units: number; revenuePaise: number }>();
  for (const sale of select(sales, period, branch, now)) {
    for (const line of sale.lines) {
      const entry = totals.get(line.category) ?? { category: line.category, units: 0, revenuePaise: 0 };
      entry.units += line.quantity;
      entry.revenuePaise += line.lineTotalPaise;
      totals.set(line.category, entry);
    }
  }
  return [...totals.values()].sort((first, second) => second.revenuePaise - first.revenuePaise);
}

export function inventory(products: readonly DemoProduct[], branch: BranchScope, filter: 'all' | 'low' | 'out_of_stock' = 'all') {
  const branches = branch === 'both' ? (['branch-a', 'branch-b'] as const) : [branch];
  return products.flatMap(product => branches.map(item => ({
    sku: product.sku,
    name: product.name,
    category: product.category,
    branch: branchLabel[item],
    stock: product.stocks[item],
    reorderLevel: product.reorder,
    pricePaise: product.pricePaise,
    stockValuePaise: product.pricePaise * product.stocks[item],
  }))).filter(row => filter === 'all' || (filter === 'low' ? row.stock <= row.reorderLevel : row.stock === 0));
}

/** Monday-first weekday index (0 = Monday … 6 = Sunday) for a local date. */
const mondayFirst = (date: Date) => (date.getDay() + 6) % 7;

/**
 * Bills per weekday and hour over the last `days` days (local shop time), for the busy-hours heatmap.
 * Hours span the earliest to the latest hour that had a sale, so no opening hours are assumed.
 */
export function busyHours(sales: readonly DemoSale[], branch: Branch, now: Date, days = 28) {
  const from = addDays(startOfDay(now), -(days - 1));
  const to = addDays(startOfDay(now), 1);
  const chosen = sales.filter(sale => {
    const at = new Date(sale.issuedAt);
    return sale.branch === branch && at >= from && at < to;
  });
  if (!chosen.length) return { days, hours: [] as number[], bills: [] as number[][], busiestHour: null, quietestHour: null, busiestDay: null };
  const hourOf = (sale: DemoSale) => new Date(sale.issuedAt).getHours();
  const first = Math.min(...chosen.map(hourOf));
  const hours = Array.from({ length: Math.max(...chosen.map(hourOf)) - first + 1 }, (_, index) => first + index);
  const bills = Array.from({ length: 7 }, () => hours.map(() => 0));
  for (const sale of chosen) bills[mondayFirst(new Date(sale.issuedAt))]![hourOf(sale) - first]! += 1;
  // Headlines use whole hours (all days) and whole days: single squares are too few bills to act on.
  const byHour = hours.map((hour, index) => ({ hour, bills: bills.reduce((sum, row) => sum + row[index]!, 0) }));
  const byDay = bills.map((row, weekday) => ({ weekday, bills: row.reduce((sum, count) => sum + count, 0) }));
  // Ties go to the earliest hour or day, so the sentences are stable.
  const busiestHour = byHour.reduce((best, item) => (item.bills > best.bills ? item : best));
  const quietestHour = byHour.reduce((best, item) => (item.bills < best.bills ? item : best));
  const busiestDay = byDay.reduce((best, item) => (item.bills > best.bills ? item : best));
  return { days, hours, bills, busiestHour, quietestHour, busiestDay };
}

/** Data for the charts on the Insights screen. */
export function dashboard(sales: readonly DemoSale[], products: readonly DemoProduct[], branch: Branch, now: Date) {
  const thisMonth = salesSummary(sales, 'this_month', 'both', now);
  return {
    daily: dailySales(sales, branch, now, 30),
    topThisMonth: topProducts(sales, 'this_month', branch, now, 'units', 5),
    categoriesThisMonth: salesByCategory(sales, 'this_month', branch, now),
    branchesThisMonth: thisMonth.byBranch,
    stockValuePaise: inventory(products, branch).reduce((sum, row) => sum + row.stockValuePaise, 0),
    busyHours: busyHours(sales, branch, now),
  };
}

export type OverviewPeriod = 'today' | 'last_7_days' | 'last_30_days';
export const overviewPeriods: readonly OverviewPeriod[] = ['today', 'last_7_days', 'last_30_days'];
const overviewDays: Record<OverviewPeriod, number> = { today: 1, last_7_days: 7, last_30_days: 30 };

/** Sales totals for sales issued in [from, to], inclusive of `to` so a sale recorded at `now` counts. */
function totalsBetween(sales: readonly DemoSale[], from: Date, to: Date, branch: BranchScope) {
  const chosen = sales.filter(sale => {
    const at = new Date(sale.issuedAt);
    return at >= from && at <= to && (branch === 'both' || sale.branch === branch);
  });
  const totalPaise = chosen.reduce((sum, sale) => sum + sale.totalPaise, 0);
  const units = chosen.reduce((sum, sale) => sum + sale.lines.reduce((lineSum, line) => lineSum + line.quantity, 0), 0);
  return { totalPaise, bills: chosen.length, units, averageBillPaise: chosen.length ? Math.round(totalPaise / chosen.length) : 0 };
}

/**
 * Owner overview for a branch or both branches.
 *
 * The period's figures are compared with the same span immediately before it, cut at the same time of day
 * (today so far vs yesterday up to now; last 7 days vs the 7 days before), so a part-day is never compared
 * with a full day.
 */
export function ownerOverview(sales: readonly DemoSale[], scope: BranchScope, period: OverviewPeriod, now: Date) {
  const days = overviewDays[period];
  const from = addDays(startOfDay(now), -(days - 1));
  const previousTo = new Date(now.getTime());
  previousTo.setDate(previousTo.getDate() - days);
  const branchA = dailySales(sales, 'branch-a', now, 30);
  const branchB = dailySales(sales, 'branch-b', now, 30);
  return {
    period,
    current: totalsBetween(sales, from, now, scope),
    previous: totalsBetween(sales, addDays(from, -days), previousTo, scope),
    byBranch: (['branch-a', 'branch-b'] as const).map(branch => ({ branch, ...totalsBetween(sales, from, now, branch) })),
    daily: branchA.map((day, index) => ({ date: day.date, branchAPaise: day.totalPaise, branchBPaise: branchB[index]?.totalPaise ?? 0, branchABills: day.bills, branchBBills: branchB[index]?.bills ?? 0 })),
    topProducts: topProducts(sales, period, scope, now, 'revenue', 5),
    categories: salesByCategory(sales, period, scope, now),
  };
}
