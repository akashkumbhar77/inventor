import type { Overview } from './api.js';

type Scope = 'both' | 'branch-a' | 'branch-b';
type Period = 'today' | 'last_7_days' | 'last_30_days';
type Cell = string | number | boolean;
type Row = readonly Cell[];

const header = ['record_type', 'metric', 'period', 'scope', 'branch', 'date', 'product', 'total_paise', 'bills', 'units', 'average_bill_paise', 'details'];

function csvCell(value: Cell): string {
  const raw = String(value);
  const safe = typeof value === 'string' && /^[\t\r\n ]*[=+\-@]/.test(value) ? `'${value}` : raw;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

export function overviewCsv(overview: Overview, scope: Scope, period: Period): string {
  const metadata: Row[] = [
    ['metadata', 'includes_test_bills', period, scope, '', '', '', '', '', '', '', overview.includesTestBills],
    ...overview.freshness.map(item => ['metadata', 'last_sync', period, scope, item.branchId, '', '', '', '', '', '', item.lastSync ?? 'Never']),
  ];
  const summaries: Row[] = [
    ['summary', 'current', period, scope, '', '', '', overview.current.totalPaise, overview.current.bills, overview.current.units, overview.current.averageBillPaise, ''],
    ['summary', 'previous', period, scope, '', '', '', overview.previous.totalPaise, overview.previous.bills, overview.previous.units, overview.previous.averageBillPaise, ''],
  ];
  const daily: Row[] = overview.daily.flatMap(day => [
    ['daily', 'sales', 'last_30_days', 'both', 'branch-a', day.date, '', day.branchAPaise, day.branchABills, '', '', ''],
    ['daily', 'sales', 'last_30_days', 'both', 'branch-b', day.date, '', day.branchBPaise, day.branchBBills, '', '', ''],
  ]);
  const products: Row[] = overview.topProducts.map(item => [
    'product', 'top_product', period, scope, '', '', item.name, item.revenuePaise, '', item.units, '', item.sku,
  ]);

  return [header, ...metadata, ...summaries, ...daily, ...products].map(row => row.map(csvCell).join(',')).join('\r\n');
}