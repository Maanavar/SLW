import { describe, expect, it } from 'vitest';
import type { Job, TdsRemittance } from '@/types';
import {
  calculateTdsPosition,
  getTdsDueDate,
  getUnremittedTdsMonths,
} from './tdsUtils';

function agentJob(id: number, date: string, amount: number, tds: number): Job {
  return {
    id,
    customerId: 1,
    workTypeName: 'Turning',
    quantity: 1,
    amount,
    commissionAmount: 0,
    date,
    paidAmount: 0,
    jobFlowType: 'agent_work',
    agentCommissionAmount: 500,
    agentTdsAmount: tds,
  } as Job;
}

function remittance(id: number, date: string, amount: number): TdsRemittance {
  return { id, amount, date, periodFrom: date, periodTo: date };
}

describe('calculateTdsPosition', () => {
  const jobs = [agentJob(1, '2026-06-10', 10000, 200), agentJob(2, '2026-07-12', 8000, 150)];

  it('reports the whole liability when nothing has been deposited', () => {
    expect(calculateTdsPosition(jobs, [])).toEqual({ withheld: 350, remitted: 0, held: 350 });
  });

  it('clears as deposits are made', () => {
    const paid = [remittance(1, '2026-07-05', 200)];
    expect(calculateTdsPosition(jobs, paid)).toEqual({
      withheld: 350,
      remitted: 200,
      held: 150,
    });
  });

  it('ignores non-agent jobs entirely', () => {
    const slwJob = { ...agentJob(3, '2026-06-01', 5000, 999), jobFlowType: 'slw_work' } as Job;
    expect(calculateTdsPosition([slwJob], []).withheld).toBe(0);
  });

  it('drops the held balance in the month the cash actually left', () => {
    const paid = [remittance(1, '2026-08-05', 150)]; // July deductions, deposited in August
    const july = calculateTdsPosition(jobs, paid, { from: '2026-07-01', to: '2026-07-31' });
    const august = calculateTdsPosition(jobs, paid, { from: '2026-08-01', to: '2026-08-31' });

    expect(july).toEqual({ withheld: 150, remitted: 0, held: 150 });
    expect(august).toEqual({ withheld: 0, remitted: 150, held: -150 });
  });

  it('shows an over-deposit rather than clamping it to zero', () => {
    expect(calculateTdsPosition(jobs, [remittance(1, '2026-07-05', 500)]).held).toBe(-150);
  });
});

describe('getTdsDueDate', () => {
  it('is the 7th of the following month', () => {
    expect(getTdsDueDate('2026-06')).toBe('2026-07-07');
  });

  it('rolls over the year end', () => {
    expect(getTdsDueDate('2026-12')).toBe('2027-01-07');
  });

  it('gives March deductions until 30 April, not 7 April', () => {
    expect(getTdsDueDate('2026-03')).toBe('2026-04-30');
  });
});

describe('March deductions are not overdue until 30 April', () => {
  const march = [agentJob(1, '2026-03-12', 10000, 200)];

  it('is not overdue on 8 April', () => {
    expect(getUnremittedTdsMonths(march, [], '2026-04-08')[0]).toMatchObject({
      monthKey: '2026-03',
      dueDate: '2026-04-30',
      isOverdue: false,
    });
  });

  it('is overdue on 1 May', () => {
    expect(getUnremittedTdsMonths(march, [], '2026-05-01')[0].isOverdue).toBe(true);
  });
});

describe('getUnremittedTdsMonths', () => {
  const jobs = [agentJob(1, '2026-06-10', 10000, 200), agentJob(2, '2026-07-12', 8000, 150)];

  it('flags a month past its deposit deadline', () => {
    const rows = getUnremittedTdsMonths(jobs, [], '2026-08-04');

    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      monthKey: '2026-06',
      withheld: 200,
      dueDate: '2026-07-07',
      isOverdue: true,
    });
    expect(rows[1]).toMatchObject({ monthKey: '2026-07', dueDate: '2026-08-07', isOverdue: false });
  });

  it('discharges the oldest month first', () => {
    const rows = getUnremittedTdsMonths(jobs, [remittance(1, '2026-07-05', 200)], '2026-08-04');

    expect(rows).toHaveLength(1);
    expect(rows[0].monthKey).toBe('2026-07');
  });

  it('applies a part payment against the oldest month', () => {
    const rows = getUnremittedTdsMonths(jobs, [remittance(1, '2026-07-05', 120)], '2026-08-04');

    expect(rows[0]).toMatchObject({ monthKey: '2026-06', withheld: 80 });
    expect(rows[1]).toMatchObject({ monthKey: '2026-07', withheld: 150 });
  });

  it('goes quiet once everything is deposited', () => {
    expect(getUnremittedTdsMonths(jobs, [remittance(1, '2026-08-01', 350)], '2026-08-04')).toEqual(
      []
    );
  });

  it('unremitted months always sum to the held balance', () => {
    const paid = [remittance(1, '2026-07-05', 120)];
    const rows = getUnremittedTdsMonths(jobs, paid, '2026-08-04');
    const position = calculateTdsPosition(jobs, paid);

    expect(rows.reduce((sum, r) => sum + r.withheld, 0)).toBeCloseTo(position.held, 6);
  });
});
