import { describe, expect, it } from 'vitest';
import type { Customer, Job, Payment } from '@/types';
import {
  buildAllocatedCollectionTotals,
  calculateCustomerBalanceAmounts,
  calculateOpeningBalanceForPeriod,
  resolveJobPayments,
} from './customerBalanceUtils';
import { calculateCustomerBalance, getJobFinalBillValue, getJobPaidAmount } from './jobUtils';

/**
 * Every screen that takes money writes one of the shapes below:
 *   Payments page          -> voucher, scope manual / week / month / range
 *   Payment settlement     -> voucher, scope month (same-month card) or from/to range
 *   Customer bills overlay -> voucher per month, scope month or single date
 *   Job card overlay       -> job.paidAmount, plus an unscoped voucher for card excess
 *   Job form ("pay now")   -> job.paidAmount at creation
 *
 * Whatever the shape, the books must agree: the money is counted once, it lands in the
 * period of the work it settles, and every surface derives the same balance from it.
 */

const CUSTOMER: Customer = {
  id: 1,
  name: 'Test',
  shortCode: 'T',
  type: 'Monthly',
  hasCommission: false,
  requiresDc: false,
  notes: '',
  isActive: true,
};

const MONTHS = ['2026-04', '2026-05', '2026-06', '2026-07'];

function job(id: number, date: string, amount: number, paidAmount = 0): Job {
  return {
    id,
    customerId: 1,
    workTypeName: 'Turning',
    quantity: 1,
    amount,
    commissionAmount: 0,
    date,
    paidAmount,
  } as Job;
}

function payment(id: number, date: string, amount: number, scope: Partial<Payment> = {}): Payment {
  return { id, customerId: 1, amount, date, paymentMode: 'Cash', ...scope };
}

function monthRange(key: string) {
  const [y, m] = key.split('-').map(Number);
  return { from: `${key}-01`, to: `${key}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}` };
}

/** Money the shop actually holds: card settlements (capped at the bill) plus every voucher. */
function moneyReceived(jobs: Job[], payments: Payment[]): number {
  const card = jobs.reduce(
    (sum, j) => sum + Math.min(getJobFinalBillValue(j), getJobPaidAmount(j)),
    0
  );
  return card + payments.reduce((sum, p) => sum + Number(p.amount), 0);
}

const BASE_JOBS = [
  job(1, '2026-04-10', 1000),
  job(2, '2026-05-14', 800),
  job(3, '2026-06-08', 1200),
];

const SHAPES: Array<{ name: string; jobs: Job[]; payments: Payment[] }> = [
  {
    name: 'job card settlement only (job card page / job form pay-now)',
    jobs: [job(1, '2026-04-10', 1000, 1000), job(2, '2026-05-14', 800), job(3, '2026-06-08', 1200)],
    payments: [],
  },
  {
    name: 'voucher scoped to a month, paid inside that month',
    jobs: BASE_JOBS,
    payments: [payment(10, '2026-04-28', 1000, { paymentForMonth: '2026-04' })],
  },
  {
    name: 'voucher scoped to a month, paid months later',
    jobs: BASE_JOBS,
    payments: [payment(10, '2026-07-11', 1000, { paymentForMonth: '2026-04' })],
  },
  {
    name: 'voucher scoped to a range inside one month',
    jobs: BASE_JOBS,
    payments: [
      payment(10, '2026-06-01', 800, {
        paymentForFromDate: '2026-05-01',
        paymentForDate: '2026-05-31',
      }),
    ],
  },
  {
    name: 'voucher scoped to a range spanning months',
    jobs: BASE_JOBS,
    payments: [
      payment(10, '2026-06-20', 2400, {
        paymentForFromDate: '2026-04-01',
        paymentForDate: '2026-06-22',
      }),
    ],
  },
  {
    name: 'voucher scoped to a single date (one-day job card settlement)',
    jobs: BASE_JOBS,
    payments: [payment(10, '2026-06-30', 1200, { paymentForDate: '2026-06-08' })],
  },
  {
    name: 'voucher with no scope at all (manual entry)',
    jobs: BASE_JOBS,
    payments: [payment(10, '2026-06-15', 1500)],
  },
  {
    name: 'card settlement and voucher against the same work',
    jobs: [job(1, '2026-04-10', 1000, 400), job(2, '2026-05-14', 800), job(3, '2026-06-08', 1200)],
    payments: [payment(10, '2026-05-02', 600, { paymentForMonth: '2026-04' })],
  },
  {
    name: 'card excess voucher (unscoped, dated on the card day)',
    jobs: [job(1, '2026-04-10', 1000, 1000), job(2, '2026-05-14', 800), job(3, '2026-06-08', 1200)],
    payments: [payment(10, '2026-04-10', 500)],
  },
  {
    name: 'several vouchers of mixed shapes on one customer',
    jobs: [job(1, '2026-04-10', 1000, 250), job(2, '2026-05-14', 800), job(3, '2026-06-08', 1200)],
    payments: [
      payment(10, '2026-05-02', 750, { paymentForMonth: '2026-04' }),
      payment(11, '2026-06-05', 400, {
        paymentForFromDate: '2026-05-01',
        paymentForDate: '2026-05-31',
      }),
      payment(12, '2026-07-01', 300),
    ],
  },
];

describe.each(SHAPES)('$name', ({ jobs, payments }) => {
  const billed = jobs.reduce((sum, j) => sum + getJobFinalBillValue(j), 0);
  const received = moneyReceived(jobs, payments);

  it('counts the money exactly once across all periods', () => {
    const perPeriod = MONTHS.reduce(
      (sum, key) => sum + (buildAllocatedCollectionTotals(jobs, payments, monthRange(key)).get(1) || 0),
      0
    );

    expect(perPeriod).toBeCloseTo(received, 6);
  });

  it('reports the same outstanding balance on the customers list as billed minus received', () => {
    const balance = calculateCustomerBalanceAmounts([CUSTOMER], jobs, payments).get(1)?.balance;

    expect(balance).toBeCloseTo(Math.max(0, billed - received), 6);
  });

  it('agrees with the balance shown while recording a payment', () => {
    const amounts = calculateCustomerBalanceAmounts([CUSTOMER], jobs, payments).get(1)?.balance ?? 0;

    expect(calculateCustomerBalance(jobs, payments, 1, 0)).toBeCloseTo(amounts, 6);
  });

  it('never marks job cards as settled by more money than came in', () => {
    const resolvedPaid = resolveJobPayments(jobs, payments).reduce(
      (sum, j) => sum + Math.min(getJobFinalBillValue(j), getJobPaidAmount(j)),
      0
    );

    expect(resolvedPaid).toBeLessThanOrEqual(received + 1e-6);
  });

  it('rolls each invoice period forward into the next without losing or repeating money', () => {
    for (const key of MONTHS) {
      const range = monthRange(key);
      const opening = calculateOpeningBalanceForPeriod(jobs, payments, {
        customerId: 1,
        periodStart: range.from,
      });
      const periodBilled = jobs
        .filter((j) => j.date >= range.from && j.date <= range.to)
        .reduce((sum, j) => sum + getJobFinalBillValue(j), 0);
      const periodReceived = buildAllocatedCollectionTotals(jobs, payments, range).get(1) || 0;

      const nextMonth = MONTHS[MONTHS.indexOf(key) + 1];
      const closing = nextMonth
        ? calculateOpeningBalanceForPeriod(jobs, payments, {
            customerId: 1,
            periodStart: monthRange(nextMonth).from,
          })
        : billed - received;

      // What the invoice prints: previous balance + this period's work - what came in.
      expect(opening + periodBilled - periodReceived).toBeCloseTo(closing, 6);
    }
  });
});

describe('advance paid before the work exists', () => {
  // A customer overpays a card on 10 Apr. The excess is written as an unscoped voucher
  // dated that day (useCardCollection.syncCardExcess), so its allocation window ends on
  // 10 Apr and cannot reach work booked afterwards.
  const jobs = [
    job(1, '2026-04-10', 1000, 1000),
    job(2, '2026-05-14', 800),
    job(3, '2026-06-08', 1200),
  ];
  const payments = [payment(10, '2026-04-10', 500)];

  it('counts the advance in the customer balance', () => {
    // Billed 3000, received 1500 -> 1500 still owed, the advance included.
    expect(calculateCustomerBalanceAmounts([CUSTOMER], jobs, payments).get(1)?.balance).toBe(1500);
  });

  it('leaves the advance unapplied to later job cards', () => {
    const due = resolveJobPayments(jobs, payments).reduce(
      (sum, j) => sum + Math.max(0, getJobFinalBillValue(j) - getJobPaidAmount(j)),
      0
    );

    // The cards still show 2000 outstanding while the customer only owes 1500: the 500
    // advance sits against no work. Balances are right, the card list overstates by 500.
    expect(due).toBe(2000);
  });
});
