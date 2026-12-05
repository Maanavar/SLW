import { describe, expect, it } from 'vitest';
import type { CollectionRecord } from '@/lib/customerBalanceUtils';
import type { Job, JobGroup, WorkType } from '@/types';
import type { JobLineState } from './JobLine';
import {
  generateJobCardId,
  isJobLineComplete,
  isPristineJobLine,
  sortJobCards,
  summarizeJobCards,
} from './jobFormUtils';

function job(overrides: Partial<Job> = {}): Job {
  return { id: 1, customerId: 1, workTypeName: 'Turning', quantity: 1, amount: 1000, commissionAmount: 0, date: '2026-12-05', ...overrides };
}

function group(jobs: Job[]): JobGroup {
  return { key: `k${jobs[0].id}`, jobs, primary: jobs[0], totalAmount: 0, totalNet: 0, totalCommission: 0, totalQuantity: jobs.length, lineCount: jobs.length };
}

function record(overrides: Partial<CollectionRecord>): CollectionRecord {
  return {
    customerId: 1, jobId: 1, creditDate: '2026-12-05', receivedDate: '2026-12-05', amount: 0,
    paymentMode: 'Cash', source: 'Payment Voucher', ...overrides,
  };
}

const workType = { id: 1, category: 'Turning', name: 'Turning' } as WorkType;
const line = (overrides: Partial<JobLineState> = {}): JobLineState => ({
  id: 'l1', workType: null, quantity: 1, amount: '', commission: '', commissionWorker: null, ...overrides,
});

describe('generateJobCardId', () => {
  it('starts a day at 001 and continues past the highest serial', () => {
    expect(generateJobCardId('2026-12-05', [])).toBe('0512001');
    expect(generateJobCardId('2026-12-05', [job({ jobCardId: '0512001' }), job({ id: 2, jobCardId: '0512007' })])).toBe('0512008');
  });

  it('ignores other days and non-matching ids', () => {
    expect(generateJobCardId('2026-12-05', [job({ jobCardId: '0412009' }), job({ id: 2, jobCardId: 'RMP-1' })])).toBe('0512001');
  });
});

describe('job line state', () => {
  it('is complete only with a work type, a quantity and a positive amount', () => {
    expect(isJobLineComplete(line({ workType, amount: '250' }))).toBe(true);
    expect(isJobLineComplete(line({ workType, amount: '0' }))).toBe(false);
    expect(isJobLineComplete(line({ amount: '250' }))).toBe(false);
  });

  it('is pristine until anything is entered, including a worker or commission', () => {
    expect(isPristineJobLine(line())).toBe(true);
    expect(isPristineJobLine(line({ commission: '  ' }))).toBe(true);
    expect(isPristineJobLine(line({ commission: '5' }))).toBe(false);
    expect(isPristineJobLine(line({ quantity: 2 }))).toBe(false);
  });
});

describe('summarizeJobCards', () => {
  it('splits paid money by the mode it arrived in, not by the card column', () => {
    // A card marked Cash that was in fact settled by a UPI voucher: reading job.paymentMode
    // would have reported this as Cash.
    const cards = [group([job({ id: 1, amount: '1000' as unknown as number, paymentMode: 'Cash', paidAmount: 1000 })])];
    const modes = summarizeJobCards(cards, [record({ jobId: 1, amount: 1000, paymentMode: 'UPI' })]);
    expect(modes).toMatchObject({ byUPI: 1000, byCash: 0, totalPaid: 1000 });
  });

  it('keeps voucher money on a card with no payment mode of its own', () => {
    const cards = [group([job({ id: 1, paymentMode: undefined, paidAmount: 600 })])];
    const result = summarizeJobCards(cards, [record({ jobId: 1, amount: 600, paymentMode: 'Bank' })]);
    expect(result.byBank).toBe(600);
  });

  it('counts only the cards on screen and splits a mixed voucher by its breakdown', () => {
    const cards = [group([job({ id: 1 })])];
    const result = summarizeJobCards(cards, [
      record({ jobId: 1, amount: 400, paymentMode: 'Mixed', breakdown: { cash: 100, upi: 300, bank: 0, cheque: 0 } }),
      record({ jobId: 99, amount: 5000, paymentMode: 'Cash' }),
      record({ jobId: null, amount: 7000, paymentMode: 'Cash' }),
    ]);
    expect(result).toMatchObject({ byCash: 100, byUPI: 300, count: 1 });
  });

  it('adds up string amounts', () => {
    const cards = [group([job({ id: 1, amount: '1000.50' as unknown as number })]), group([job({ id: 2, amount: '250.25' as unknown as number })])];
    expect(summarizeJobCards(cards, []).totalFinal).toBeCloseTo(1250.75);
  });
});

describe('sortJobCards', () => {
  const a = group([job({ id: 1, customerId: 1, amount: 500, jobCardId: 'B' })]);
  const b = group([job({ id: 2, customerId: 2, amount: 900, jobCardId: 'A' }), job({ id: 3, customerId: 2, amount: 100, jobCardId: 'A' })]);
  const names: Record<number, string> = { 1: 'Zed', 2: 'Alpha' };
  const nameOf = (id: number) => names[id];

  it('sorts by card, customer, lines and bill in either direction without mutating the input', () => {
    const input = [a, b];
    expect(sortJobCards(input, { key: 'card', order: 'asc' }, nameOf)[0]).toBe(b);
    expect(sortJobCards(input, { key: 'customer', order: 'asc' }, nameOf)[0]).toBe(b);
    expect(sortJobCards(input, { key: 'lines', order: 'desc' }, nameOf)[0]).toBe(b);
    expect(sortJobCards(input, { key: 'finalBill', order: 'desc' }, nameOf)[0]).toBe(b);
    expect(sortJobCards(input, { key: 'finalBill', order: 'asc' }, nameOf)[0]).toBe(a);
    expect(input).toEqual([a, b]);
  });

  it('puts Pending before Partially Paid before Paid when sorting by status', () => {
    const paid = group([job({ id: 4, amount: 100, paidAmount: 100 })]);
    const pending = group([job({ id: 5, amount: 100, paidAmount: 0 })]);
    expect(sortJobCards([paid, pending], { key: 'status', order: 'asc' }, nameOf)[0]).toBe(pending);
  });
});
