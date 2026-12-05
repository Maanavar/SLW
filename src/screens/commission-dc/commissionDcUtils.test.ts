import { describe, expect, it } from 'vitest';
import type { CommissionWorker, Job } from '@/types';
import { buildWorkerCardRows, getPeriodRange, normalizeToken, resolveCommissionWorkerId } from './commissionDcUtils';

const worker = (id: number, customerId: number, name: string): CommissionWorker =>
  ({ id, customerId, name, shareType: 'percentage', shareValue: 100, isActive: true }) as CommissionWorker;

function job(overrides: Partial<Job> = {}): Job {
  return {
    id: 1, customerId: 1, workTypeName: 'Turning', quantity: 1, amount: '1000' as unknown as number,
    commissionAmount: '100' as unknown as number, date: '2026-11-10', ...overrides,
  };
}

const NOW = new Date(2026, 11, 5);

describe('normalizeToken', () => {
  it('keeps letters only, lower-cased', () => {
    expect(normalizeToken('Ramani Motors (RMP)')).toBe('ramanimotorsrmp');
    expect(normalizeToken(undefined)).toBe('');
  });
});

describe('resolveCommissionWorkerId', () => {
  const workers = [worker(10, 1, 'Raja'), worker(11, 2, 'Raja')];

  it('prefers the stored id, even one that points at nobody listed', () => {
    expect(resolveCommissionWorkerId(job({ commissionWorkerId: 99 }), workers)).toBe(99);
  });

  it('falls back to a same-customer worker of that name, ignoring case and padding', () => {
    expect(resolveCommissionWorkerId(job({ customerId: 2, commissionWorkerName: ' raja ' }), workers)).toBe(11);
  });

  it('returns null with no name, or a name that only another customer has', () => {
    expect(resolveCommissionWorkerId(job(), workers)).toBeNull();
    expect(resolveCommissionWorkerId(job({ customerId: 3, commissionWorkerName: 'Raja' }), workers)).toBeNull();
  });
});

describe('getPeriodRange', () => {
  it('returns no bounds for all time', () => {
    expect(getPeriodRange('all', 0, NOW)).toEqual({ start: null, end: null, label: 'All Time' });
  });

  it('gives whole calendar periods, stepping back across years', () => {
    expect(getPeriodRange('month', 0, NOW)).toMatchObject({ start: '2026-12-01', end: '2026-12-31' });
    expect(getPeriodRange('month', -12, NOW)).toMatchObject({ start: '2025-12-01', end: '2025-12-31' });
    expect(getPeriodRange('quarter', -1, NOW)).toMatchObject({ start: '2026-07-01', end: '2026-09-30', label: 'Q3 2026' });
    expect(getPeriodRange('quarter', -4, NOW)).toMatchObject({ label: 'Q4 2025' });
    expect(getPeriodRange('half', 0, NOW)).toMatchObject({ start: '2026-07-01', end: '2026-12-31', label: 'H2 2026' });
    expect(getPeriodRange('half', -2, NOW)).toMatchObject({ label: 'H2 2025' });
  });
});

describe('buildWorkerCardRows', () => {
  const workers = [worker(10, 1, 'Raja')];

  it('groups a card\'s lines into one row per worker and sums bill and commission as numbers', () => {
    const jobs = [
      job({ id: 1, jobCardId: 'C1', commissionWorkerId: 10, jobCardLine: 2 }),
      job({ id: 2, jobCardId: 'C1', commissionWorkerId: 10, jobCardLine: 1, amount: '500.25' as unknown as number, commissionAmount: '50' as unknown as number }),
    ];
    const rows = buildWorkerCardRows(jobs, workers, new Map([[10, 250]]), () => 'Acme');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      workerId: 10, workerName: 'Raja', customerName: 'Acme', jobCardId: 'C1',
      invoice: 1100 + 550.25, commission: 150, workerOutstanding: 250,
    });
  });

  it('skips lines with no commission and lines with no resolvable worker', () => {
    const jobs = [
      job({ id: 1, commissionWorkerId: 10, commissionAmount: 0 }),
      job({ id: 2 }),
      job({ id: 3, commissionWorkerId: 10, jobCardId: 'C3' }),
    ];
    expect(buildWorkerCardRows(jobs, workers, new Map(), () => undefined).map((r) => r.jobCardId)).toEqual(['C3']);
  });

  it('keeps a card per worker when two workers share a card', () => {
    const two = [...workers, worker(11, 1, 'Bhai')];
    const jobs = [
      job({ id: 1, jobCardId: 'C1', commissionWorkerId: 10 }),
      job({ id: 2, jobCardId: 'C1', commissionWorkerId: 11 }),
    ];
    expect(buildWorkerCardRows(jobs, two, new Map(), () => undefined)).toHaveLength(2);
  });
});
