import { describe, expect, it } from 'vitest';
import type { Job } from '@/types';
import {
  buildSettlementRows,
  filterSettlementRows,
  sortSettlementRows,
  sumMoney,
  summarizeSettlementRows,
  toMoney,
} from './settlementUtils';

function job(overrides: Partial<Job> = {}): Job {
  return {
    id: 1, customerId: 1, workTypeName: 'Turning', quantity: 1, amount: '1000' as unknown as number,
    commissionAmount: '0' as unknown as number, date: '2026-11-10', jobCardId: 'C1', ...overrides,
  };
}

const customers: Record<number, { name: string; shortCode: string }> = {
  1: { name: 'Acme', shortCode: 'AC' },
  2: { name: 'Beta', shortCode: 'BT' },
};
const customerOf = (id: number) => customers[id];

describe('money helpers', () => {
  it('rounds typed amounts to paise and sums without float drift', () => {
    expect(toMoney('10.005')).toBe(10.01);
    expect(toMoney('abc')).toBe(0);
    expect(sumMoney([0.1, 0.2])).toBe(0.3);
  });
});

describe('buildSettlementRows', () => {
  it('builds one row per card with bill, paid and pending as numbers', () => {
    const rows = buildSettlementRows(
      [job({ id: 1, paidAmount: '400' as unknown as number }), job({ id: 2, amount: '500.50' as unknown as number })],
      null,
      customerOf
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ cardId: 'C1', customerName: 'Acme', finalBill: 1500.5, paid: 400, pending: 1100.5, status: 'Partially Paid', lineCount: 2 });
  });

  it('respects the date range, and labels an unknown customer', () => {
    const jobs = [job({ id: 1, date: '2026-11-01' }), job({ id: 2, jobCardId: 'C2', date: '2026-12-01', customerId: 9 })];
    const rows = buildSettlementRows(jobs, { from: '2026-12-01', to: '2026-12-31' }, customerOf);
    expect(rows.map((r) => r.cardId)).toEqual(['C2']);
    expect(rows[0].customerName).toBe('Unknown');
  });

  it('treats a card as agent work only when every line is, and reports what is still owed to the agent', () => {
    const agent = (id: number) =>
      job({ id, jobFlowType: 'agent_work', amount: 1000, agentCommissionAmount: 100, agentTdsAmount: 10, agentSettlementPaidAmount: 300 });
    const rows = buildSettlementRows([agent(1), agent(2)], null, customerOf);
    expect(rows[0]).toMatchObject({ flowType: 'agent_work', agentCommissionIncome: 200, agentSettlementPending: 2 * (1000 - 100 - 10 - 300) });
    expect(buildSettlementRows([agent(1), job({ id: 2 })], null, customerOf)[0].flowType).toBe('slw_work');
  });

  it('never reports a negative amount owed to the agent', () => {
    const over = job({ jobFlowType: 'agent_work', amount: 100, agentCommissionAmount: 90, agentTdsAmount: 20, agentSettlementPaidAmount: 0 });
    expect(buildSettlementRows([over], null, customerOf)[0].agentSettlementPending).toBe(0);
  });

  it('maps RMP handlers to their display names', () => {
    const rows = buildSettlementRows([job({ rmpHandler: 'raja' as Job['rmpHandler'] })], null, customerOf);
    expect(rows[0].handlerTokens).toEqual(['raja']);
    expect(rows[0].handler.toLowerCase()).toBe('raja');
  });
});

describe('filter, sort and totals', () => {
  const rows = buildSettlementRows(
    [
      job({ id: 1, jobCardId: 'C1', amount: 300, date: '2026-11-01' }),
      job({ id: 2, jobCardId: 'C2', amount: 900, date: '2026-11-03', billNo: 'B-10', paidAmount: 900 }),
      job({ id: 3, jobCardId: 'C3', customerId: 2, amount: 50 }),
    ],
    null,
    customerOf
  );
  const open = { customerId: 1, flow: 'all' as const, handler: 'all', search: '' };

  it('keeps only the selected customer and matches search text', () => {
    expect(filterSettlementRows(rows, open)).toHaveLength(2);
    expect(filterSettlementRows(rows, { ...open, search: 'b-10' }).map((r) => r.cardId)).toEqual(['C2']);
    expect(filterSettlementRows(rows, { ...open, flow: 'agent_work' })).toHaveLength(0);
  });

  it('sorts numerically and by status, leaving the input alone', () => {
    const mine = filterSettlementRows(rows, open);
    expect(sortSettlementRows(mine, { key: 'amount', order: 'desc' })[0].cardId).toBe('C2');
    expect(sortSettlementRows(mine, { key: 'status', order: 'asc' })[0].cardId).toBe('C1');
    expect(sortSettlementRows(mine, null)).toBe(mine);
    expect(mine[0].cardId).toBe('C1');
  });

  it('totals the rows it is given', () => {
    expect(summarizeSettlementRows(filterSettlementRows(rows, open))).toMatchObject({ cards: 2, amount: 1200, finalBill: 1200, paid: 900, pending: 300 });
  });
});
