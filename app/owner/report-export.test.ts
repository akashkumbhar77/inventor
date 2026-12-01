import { describe, expect, it } from 'vitest';
import { overviewCsv } from './report-export.js';
import type { Overview } from './api.js';

const overview: Overview = {
  freshness: [
    { branchId: 'branch-a', lastSync: '2026-11-30T06:30:00.000Z', counters: 1 },
    { branchId: 'branch-b', lastSync: null, counters: 0 },
  ],
  includesTestBills: true,
  current: { totalPaise: 105846, bills: 2, units: 3, averageBillPaise: 52923 },
  previous: { totalPaise: 10000, bills: 1, units: 1, averageBillPaise: 10000 },
  byBranch: [
    { branch: 'branch-a', totalPaise: 70564, bills: 1, units: 2, averageBillPaise: 70564 },
    { branch: 'branch-b', totalPaise: 35282, bills: 1, units: 1, averageBillPaise: 35282 },
  ],
  daily: [{ date: '2026-11-30', branchAPaise: 70564, branchBPaise: 35282, branchABills: 1, branchBBills: 1 }],
  topProducts: [{ sku: 'A-000001', name: '=2+2,"Cable"', units: 3, revenuePaise: 105846 }],
};

describe('owner overview CSV export', () => {
  it('exports the selected overview aggregates, freshness, and test-bill disclosure', () => {
    const csv = overviewCsv(overview, 'branch-a', 'today');

    expect(csv).toContain('record_type,metric,period,scope,branch,date,product,total_paise,bills,units,average_bill_paise,details');
    expect(csv).toContain('summary,current,today,branch-a,,,,105846,2,3,52923,');
    expect(csv).toContain('daily,sales,last_30_days,both,branch-a,2026-11-30,,70564,1,,,');
    expect(csv).toContain('daily,sales,last_30_days,both,branch-b,2026-11-30,,35282,1,,,');
    expect(csv).toContain('metadata,includes_test_bills,today,branch-a,,,,,,,,true');
    expect(csv).toContain('metadata,last_sync,today,branch-a,branch-b,,,,,,,Never');
  });

  it('quotes CSV cells and neutralizes spreadsheet formulas in product names', () => {
    const csv = overviewCsv(overview, 'both', 'today');

    expect(csv).toContain('"\'=2+2,""Cable"""');
  });
});