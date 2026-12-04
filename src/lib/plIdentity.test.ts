import { describe, expect, it } from 'vitest';
import type { Job } from '@/types';
import { calculateRevenueMetrics } from './financeUtils';

// Money reaches the browser as Decimal strings, so fixtures use them.
function makeJob(overrides: Record<string, unknown>): Job {
  return {
    id: 1,
    customerId: 1,
    workTypeName: 'Turning',
    quantity: 1,
    amount: '1000',
    commissionAmount: '0',
    date: '2026-11-01',
    ...overrides,
  } as unknown as Job;
}

const shapes: Array<[string, Job]> = [
  ['plain SLW work', makeJob({ amount: '1250.50' })],
  ['SLW work with worker commission', makeJob({ amount: '1000', commissionAmount: '120' })],
  [
    'agent work',
    makeJob({ jobFlowType: 'agent_work', amount: '10000', agentCommissionAmount: '1000', agentTdsAmount: '100' }),
  ],
  [
    'agent work carrying a stale worker commission',
    makeJob({
      jobFlowType: 'agent_work',
      amount: '10000',
      commissionAmount: '500',
      agentCommissionAmount: '1000',
      agentTdsAmount: '100',
    }),
  ],
  [
    'agent work with no TDS',
    makeJob({ jobFlowType: 'agent_work', amount: '4000', agentCommissionAmount: '400', agentTdsAmount: '0' }),
  ],
  [
    'agent work where deductions equal the amount',
    makeJob({ jobFlowType: 'agent_work', amount: '1100', agentCommissionAmount: '1000', agentTdsAmount: '100' }),
  ],
  ['zero-value job', makeJob({ amount: '0' })],
];

describe('the P&L foots for every job shape', () => {
  it.each(shapes)('%s: revenue - commission - agent payout - TDS = gross profit', (_name, job) => {
    const m = calculateRevenueMetrics([job], []);
    expect(m.totalRevenue - m.commissionExpense - m.agentPayout - m.agentTds).toBeCloseTo(
      m.grossProfit,
      6
    );
  });

  it('a stale worker commission on agent work is not billed to the customer', () => {
    const stale = shapes[3][1];
    const m = calculateRevenueMetrics([stale], []);
    expect(m.totalRevenue).toBe(10000);
    expect(m.grossProfit).toBe(1000);
  });
});
