import { describe, expect, it } from 'vitest';
import type { Job, JobGroup } from '@/types';
import {
  buildRecordRow,
  buildRecordsSummary,
  computeDateRange,
  computeOffsetPeriod,
  filterRecordJobs,
  getRecordTrend,
  shiftDate,
  splitAgentWork,
  summarizePreviousPeriod,
} from './recordsUtils';

// Amounts are strings because the API used to send money that way; totals must still add up.
function job(overrides: Partial<Job> = {}): Job {
  return {
    id: 1,
    customerId: 1,
    workTypeName: 'Turning',
    quantity: 1,
    amount: '1000.50' as unknown as number,
    commissionAmount: '100' as unknown as number,
    date: '2026-11-10',
    ...overrides,
  };
}

function group(jobs: Job[]): JobGroup {
  return {
    key: `card-${jobs[0].id}`,
    jobs,
    primary: jobs[0],
    totalAmount: 0,
    totalNet: 0,
    totalCommission: 0,
    totalQuantity: jobs.length,
    lineCount: jobs.length,
  };
}

const NOW = new Date(2026, 11, 5, 12, 0, 0); // 5 Dec 2026

describe('period helpers', () => {
  it('shifts a date across a month boundary', () => {
    expect(shiftDate('2026-12-01', -1)).toBe('2026-11-30');
    expect(shiftDate('2026-12-31', 1)).toBe('2027-01-01');
  });

  it('cuts the period in progress off at today', () => {
    expect(computeOffsetPeriod('month', 0, NOW)).toMatchObject({ from: '2026-12-01', to: '2026-12-05', label: 'December 2026' });
    expect(computeOffsetPeriod('year', 0, NOW)).toMatchObject({ from: '2026-01-01', to: '2026-12-05', label: '2026' });
  });

  it('gives whole past periods', () => {
    expect(computeOffsetPeriod('month', -1, NOW)).toMatchObject({ from: '2026-11-01', to: '2026-11-30' });
    expect(computeOffsetPeriod('quarter', -1, NOW)).toMatchObject({ from: '2026-07-01', to: '2026-09-30', label: 'Q3 2026' });
    expect(computeOffsetPeriod('halfyear', -1, NOW)).toMatchObject({ from: '2026-01-01', to: '2026-06-30', label: 'H1 2026' });
  });

  it('crosses a year when stepping back past the first quarter or half', () => {
    expect(computeOffsetPeriod('quarter', -4, NOW)).toMatchObject({ from: '2025-10-01', to: '2025-12-31', label: 'Q4 2025' });
    expect(computeOffsetPeriod('halfyear', -2, NOW)).toMatchObject({ from: '2025-07-01', to: '2025-12-31', label: 'H2 2025' });
  });

  it('starts the week on Monday', () => {
    // 5 Dec 2026 is a Saturday.
    expect(computeOffsetPeriod('week', 0, NOW).from).toBe('2026-11-30');
  });

  it('resolves a date range from the chosen mode', () => {
    expect(computeDateRange('day', '2026-11-02', '', '', 0, NOW)).toEqual({ from: '2026-11-02', to: '2026-11-02' });
    expect(computeDateRange('all', '2026-11-02', '', '', 0, NOW)).toEqual({ from: undefined, to: undefined });
    expect(computeDateRange('range', '', '2026-01-01', '', 0, NOW)).toEqual({ from: '2026-01-01', to: undefined });
    expect(computeDateRange('month', '', '', '', -1, NOW)).toEqual({ from: '2026-11-01', to: '2026-11-30' });
  });
});

describe('getRecordTrend', () => {
  it('says nothing when both periods are empty, and "new" when only the earlier one is', () => {
    expect(getRecordTrend(0, 0, true)).toBeNull();
    expect(getRecordTrend(500, 0, true)).toMatchObject({ pct: 'new', cls: 'rec-trend-pos' });
    expect(getRecordTrend(500, 0, false)).toMatchObject({ pct: 'new', cls: 'rec-trend-neg' });
  });

  it('treats a move under 3% as neutral and colours by whether higher is better', () => {
    expect(getRecordTrend(101, 100, true)).toMatchObject({ cls: 'rec-trend-neu' });
    expect(getRecordTrend(150, 100, true)).toMatchObject({ pct: '50%', cls: 'rec-trend-pos' });
    expect(getRecordTrend(150, 100, false)).toMatchObject({ cls: 'rec-trend-neg' });
    expect(getRecordTrend(50, 100, false)).toMatchObject({ arrow: '↓', cls: 'rec-trend-pos' });
  });
});

describe('filterRecordJobs', () => {
  const jobs = [
    job({ id: 1, customerId: 1 }),
    job({ id: 2, customerId: 2, rmpHandler: 'Raja' as Job['rmpHandler'] }),
    job({ id: 3, customerId: 2, jobFlowType: 'agent_work', workTypeName: ' Boring ' }),
    job({ id: 4, customerId: 2, jobFlowType: 'agent_work', workTypeName: 'Turning' }),
  ];
  const none = { customerId: null, rmpHandler: null, flow: 'all' as const, agentWorkName: null };

  it('passes everything through with no filters', () => {
    expect(filterRecordJobs(jobs, none)).toHaveLength(4);
  });

  it('narrows by customer, handler and flow, treating a missing flow as own work', () => {
    expect(filterRecordJobs(jobs, { ...none, customerId: 2 }).map((j) => j.id)).toEqual([2, 3, 4]);
    expect(filterRecordJobs(jobs, { ...none, rmpHandler: 'Raja' }).map((j) => j.id)).toEqual([2]);
    expect(filterRecordJobs(jobs, { ...none, flow: 'slw_work' }).map((j) => j.id)).toEqual([1, 2]);
  });

  it('applies the work-name filter only to agent work', () => {
    expect(filterRecordJobs(jobs, { ...none, flow: 'agent_work', agentWorkName: 'Boring' }).map((j) => j.id)).toEqual([3]);
    expect(filterRecordJobs(jobs, { ...none, flow: 'slw_work', agentWorkName: 'Boring' }).map((j) => j.id)).toEqual([1, 2]);
  });
});

describe('totals', () => {
  const own = job({ id: 1, amount: '1000' as unknown as number, commissionAmount: '100' as unknown as number });
  const agent = job({
    id: 2, jobFlowType: 'agent_work', amount: '5000' as unknown as number, commissionAmount: '0' as unknown as number,
    agentCommissionAmount: '400' as unknown as number, agentTdsAmount: '50' as unknown as number, date: '2026-11-11',
  });
  const groups = [group([own]), group([agent])];

  it('keeps own-work revenue apart from agent commission', () => {
    // Own work bills amount + commission; agent work bills the full amount but SLW keeps only its commission.
    expect(splitAgentWork(groups)).toEqual({ slwWorkRevenue: 1100, agentCommissionReceivable: 400 });
  });

  it('builds a card row and a summary that foot', () => {
    const rows = groups.map((g) => buildRecordRow(g, { name: 'Acme', type: 'Monthly' }));
    expect(rows[0]).toMatchObject({ customerName: 'Acme', finalBill: 1100, commission: 100, jobCardId: 'LEGACY-1' });

    const summary = buildRecordsSummary(rows, groups);
    expect(summary.totalCards).toBe(2);
    expect(summary.totalBill).toBe(6100);
    expect(summary.totalAgentWorkRevenue).toBe(5000);
    expect(summary.totalAgentCommissionReceived).toBe(400);
    // Bill, less worker commission, less agent work billed, plus the commission SLW keeps on it.
    expect(summary.grossProfit).toBe(6100 - 100 - 5000 + 400);
    expect(summary.workDays).toBe(2);
  });

  it('labels a missing customer "Unknown"', () => {
    expect(buildRecordRow(groups[0], undefined)).toMatchObject({ customerName: 'Unknown', customerType: '' });
  });

  it('summarises the previous period with the same split', () => {
    expect(summarizePreviousPeriod(groups)).toMatchObject({
      totalBill: 6100,
      totalReceived: 0,
      outstanding: 6100,
      slwWorkRevenue: 1100,
      agentCommissionReceivable: 400,
    });
  });
});
