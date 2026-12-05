import { describe, expect, it } from 'vitest';
import type { Job, Payment } from '@/types';
import { buildMonthCloseChecklist, listOpenMonths } from './monthCloseUtils';

const job = (overrides: Partial<Job>): Job => ({
  id: 1, customerId: 1, workTypeName: 'Turning', quantity: 1, amount: '1000' as unknown as number, commissionAmount: 0, date: '2026-05-10', ...overrides,
});
const payment = (overrides: Partial<Payment>): Payment => ({
  id: 1, customerId: 1, amount: '400' as unknown as number, date: '2026-05-12', paymentMode: 'UPI', paymentForMonth: '2026-05', ...overrides,
});
const base = {
  remittances: [], lockedMonthKeys: [] as string[], today: '2026-06-20',
  nowMs: Date.parse('2026-06-20T10:00:00Z'), latestBackupAt: '2026-06-20T04:00:00Z',
};
const byId = (result: ReturnType<typeof buildMonthCloseChecklist>) => Object.fromEntries(result.items.map((i) => [i.id, i]));

describe('buildMonthCloseChecklist', () => {
  it('reports receipts by mode and what is still unpaid', () => {
    const r = byId(buildMonthCloseChecklist({ ...base, monthKey: '2026-05', jobs: [job({})], payments: [payment({})] }));
    expect(r.collections.detail).toContain('UPI ₹400');
    expect(r.unpaid.detail).toContain('₹600');
  });

  it('is ready when the month is over, the backup is fresh and no TDS is overdue', () => {
    const result = buildMonthCloseChecklist({ ...base, monthKey: '2026-05', jobs: [job({})], payments: [] });
    expect(result.ready).toBe(true);
  });

  it('warns about an unfinished month, a stale backup and overdue TDS', () => {
    const agentJob = job({ id: 2, jobFlowType: 'agent_work', agentCommissionAmount: 100, agentTdsAmount: 50, date: '2026-04-10' } as Partial<Job>);
    const result = buildMonthCloseChecklist({
      ...base, monthKey: '2026-06', jobs: [agentJob], payments: [], latestBackupAt: '2026-06-18T04:00:00Z',
    });
    const items = byId(result);
    expect(items.period.status).toBe('warn');
    expect(items.backup.status).toBe('warn');
    expect(items.tds.status).toBe('warn');
    expect(result.ready).toBe(false);
  });

  it('is never "ready" once locked', () => {
    const result = buildMonthCloseChecklist({ ...base, monthKey: '2026-05', jobs: [job({})], payments: [], lockedMonthKeys: ['2026-05'] });
    expect(result.isLocked).toBe(true);
    expect(result.ready).toBe(false);
  });
});

describe('listOpenMonths', () => {
  it('lists finished, unlocked months that have activity, newest first', () => {
    const jobs = [job({ date: '2026-03-02' }), job({ id: 2, date: '2026-05-02' }), job({ id: 3, date: '2026-06-02' })];
    expect(listOpenMonths(jobs, [payment({ date: '2026-04-09' })], ['2026-03'], '2026-06-20')).toEqual(['2026-05', '2026-04']);
  });
});
