import { describe, expect, it } from 'vitest';
import type { Job, Payment } from '@/types';
import { buildCollectionRecords } from './customerBalanceUtils';
import { calculateCustomerBalance, getJobFinalBillValue } from './jobUtils';

// Money is stored to 2 dp, but the allocator splits vouchers across jobs with float arithmetic.
// These checks compare it to exact integer-paise arithmetic over many random books, so drift
// shows up as a failing seed instead of a ₹0.01 mismatch between two screens.

function rng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

const paise = (value: number) => Math.round(value * 100);

function randomBook(seed: number) {
  const next = rng(seed);
  const pick = (max: number) => Math.floor(next() * max);
  const money = (maxRupees: number) => (pick(maxRupees * 100) + 1) / 100;

  const jobs: Job[] = Array.from({ length: 1 + pick(14) }, (_, index) => ({
    id: index + 1,
    customerId: 1,
    workTypeName: 'Turning',
    quantity: 1,
    amount: String(money(9000)) as unknown as number,
    commissionAmount: String(pick(3) === 0 ? money(400) : 0) as unknown as number,
    paidAmount: pick(4) === 0 ? (String(money(300)) as unknown as number) : undefined,
    date: `2026-05-${String(1 + pick(28)).padStart(2, '0')}`,
  }));
  const payments: Payment[] = Array.from({ length: pick(8) }, (_, index) => ({
    id: index + 1,
    customerId: 1,
    amount: String(money(12000)) as unknown as number,
    date: `2026-06-${String(1 + pick(28)).padStart(2, '0')}`,
    paymentMode: 'UPI',
    paymentForMonth: '2026-05',
  }));
  return { jobs, payments };
}

describe('collection ledger arithmetic', () => {
  it('conserves money to the paise and never over-credits a job, over 400 random books', () => {
    for (let seed = 1; seed <= 400; seed += 1) {
      const { jobs, payments } = randomBook(seed);
      const records = buildCollectionRecords(jobs, payments);

      const received = records.reduce((sum, record) => sum + record.amount, 0);
      const expectedCard = jobs.reduce((sum, job) => {
        const bill = paise(getJobFinalBillValue(job));
        const card = Math.max(0, Math.min(bill, paise(Number(job.paidAmount) || 0)));
        return sum + card;
      }, 0);
      const vouchers = payments.reduce((sum, payment) => sum + paise(Number(payment.amount)), 0);

      // Every voucher rupee lands on a job or becomes credit; none appears or vanishes.
      expect(paise(received), `seed ${seed}`).toBe(expectedCard + vouchers);

      const perJob = new Map<number, number>();
      records.forEach((record) => {
        if (record.jobId !== null) perJob.set(record.jobId, (perJob.get(record.jobId) ?? 0) + record.amount);
      });
      jobs.forEach((job) => {
        expect(paise(perJob.get(job.id) ?? 0), `seed ${seed} job ${job.id}`).toBeLessThanOrEqual(
          paise(getJobFinalBillValue(job))
        );
      });
    }
  });

  it('customer balance equals billed minus received in exact paise', () => {
    for (let seed = 1; seed <= 400; seed += 1) {
      const { jobs, payments } = randomBook(seed);
      const billed = jobs.reduce((sum, job) => sum + paise(getJobFinalBillValue(job)), 0);
      const card = jobs.reduce(
        (sum, job) =>
          sum + Math.max(0, Math.min(paise(getJobFinalBillValue(job)), paise(Number(job.paidAmount) || 0))),
        0
      );
      const vouchers = payments.reduce((sum, payment) => sum + paise(Number(payment.amount)), 0);
      const balance = calculateCustomerBalance(jobs, payments, 1, 0, 0);
      expect(paise(balance), `seed ${seed}`).toBe(billed - card - vouchers);
    }
  });
});
