import { describe, expect, it } from 'vitest';
import type { Customer, Job, Payment } from '@/types';
import {
  buildAllocatedCollectionTotals,
  calculateCustomerBalanceAmounts,
  calculateOpeningBalanceForPeriod,
  calculateVoucherAwareJobOutstanding,
  getPaymentAccountingRange,
} from './customerBalanceUtils';

function createCustomer(overrides: Partial<Customer> = {}): Customer {
  return {
    id: 1,
    name: 'WP Customer',
    shortCode: 'WP',
    type: 'Monthly',
    hasCommission: false,
    requiresDc: false,
    notes: '',
    isActive: true,
    ...overrides,
  };
}

function createJob(overrides: Partial<Job> = {}): Job {
  return {
    id: 1,
    customerId: 1,
    workTypeName: 'Turning',
    quantity: 1,
    amount: 0,
    commissionAmount: 0,
    date: '2026-05-01',
    ...overrides,
  };
}

function createPayment(overrides: Partial<Payment> = {}): Payment {
  return {
    id: 1,
    customerId: 1,
    amount: 0,
    date: '2026-06-19',
    paymentMode: 'Cash',
    ...overrides,
  };
}

describe('customerBalanceUtils', () => {
  it('uses the full paymentForMonth as the accounting range', () => {
    expect(getPaymentAccountingRange(createPayment({ paymentForMonth: '2026-05' }))).toEqual({
      from: '2026-05-01',
      to: '2026-05-31',
    });
  });

  it('carries a later-entered May payment before June balance calculation', () => {
    const customers = [createCustomer()];
    // May work is cleared by the voucher below, not on the card — card settlements and
    // vouchers are separate money, so settling it twice here would make the customer
    // 10000 in credit and stop testing what this case is about.
    const jobs = [
      createJob({ id: 1, date: '2026-05-02', amount: 10000, paidAmount: 0 }),
      createJob({ id: 2, date: '2026-06-10', amount: 8000, paidAmount: 0 }),
    ];
    const payments = [
      createPayment({
        id: 10,
        date: '2026-06-19',
        amount: 10000,
        paymentForMonth: '2026-05',
      }),
    ];

    const rows = calculateCustomerBalanceAmounts(customers, jobs, payments, {
      from: '2026-06-01',
      to: '2026-06-18',
    });
    const wp = rows.get(1);

    expect(wp?.openingBalanceAmt).toBe(0);
    expect(wp?.finalBill).toBe(8000);
    expect(wp?.paidAmount).toBe(0);
    expect(wp?.balance).toBe(8000);
  });

  it('adds card settlements to vouchers when carrying the opening balance', () => {
    const customers = [createCustomer()];
    const jobs = [
      // 24250 billed in May, 10000 of it settled on the card itself.
      createJob({ id: 1, date: '2026-05-02', amount: 24250, paidAmount: 10000 }),
      createJob({ id: 2, date: '2026-06-18', amount: 9550, paidAmount: 0 }),
      createJob({ id: 3, date: '2026-06-19', amount: 150, paidAmount: 0 }),
    ];
    const payments = [
      createPayment({
        id: 10,
        date: '2026-06-02',
        amount: 14250,
        paymentForMonth: '2026-05',
      }),
    ];

    const rows = calculateCustomerBalanceAmounts(customers, jobs, payments, {
      from: '2026-06-19',
      to: '2026-06-19',
    });
    const wp = rows.get(1);

    // May is fully cleared by 10000 card + 14250 voucher, leaving only the 18 Jun bill.
    expect(wp?.openingBalanceAmt).toBe(9550);
    expect(wp?.finalBill).toBe(150);
    expect(wp?.balance).toBe(9700);
  });

  it('uses monthly payment vouchers to hide settled month jobs from unpaid job list', () => {
    const jobs = [
      createJob({ id: 1, date: '2026-05-02', amount: 10000, paidAmount: 0 }),
      createJob({ id: 2, date: '2026-05-18', amount: 4250, paidAmount: 0 }),
      createJob({ id: 3, date: '2026-06-19', amount: 9700, paidAmount: 0 }),
    ];
    const payments = [
      createPayment({
        id: 10,
        date: '2026-06-02',
        amount: 14250,
        paymentForMonth: '2026-05',
      }),
    ];

    const outstanding = calculateVoucherAwareJobOutstanding(jobs, payments, 1).filter(
      (row) => row.dueAmount > 0.009
    );

    expect(outstanding).toHaveLength(1);
    expect(outstanding[0].job.id).toBe(3);
    expect(outstanding[0].dueAmount).toBe(9700);
  });

  it('adds a card settlement to a voucher covering the same period', () => {
    // Regression: a card settled directly (400) plus a voucher for the period (3600)
    // are separate collections. Taking max() of the two silently dropped the 400.
    const jobs = [
      createJob({ id: 1, date: '2026-04-29', amount: 1300, paidAmount: 0 }),
      createJob({ id: 2, date: '2026-06-17', amount: 1500, paidAmount: 0 }),
      createJob({ id: 3, date: '2026-06-22', amount: 400, paidAmount: 400 }),
      createJob({ id: 4, date: '2026-06-23', amount: 300, paidAmount: 0 }),
    ];
    const payments = [
      createPayment({
        id: 10,
        date: '2026-06-20',
        amount: 2800,
        paymentForFromDate: '2026-04-01',
        paymentForDate: '2026-06-22',
      }),
    ];

    const outstanding = calculateVoucherAwareJobOutstanding(jobs, payments, 1).filter(
      (row) => row.dueAmount > 0.009
    );

    // 1300 + 1500 + 400 billed through 22 Jun, cleared by 400 card + 2800 voucher.
    expect(outstanding).toHaveLength(1);
    expect(outstanding[0].job.id).toBe(4);
    expect(outstanding[0].dueAmount).toBe(300);
  });

  it('never allocates more than the job card was billed', () => {
    const customers = [createCustomer()];
    const jobs = [
      createJob({ id: 1, date: '2026-05-02', amount: 10000, paidAmount: 4000 }),
    ];
    // Voucher overshoots what is left owing on the card.
    const payments = [createPayment({ id: 10, amount: 9000, paymentForMonth: '2026-05' })];

    const rows = calculateCustomerBalanceAmounts(customers, jobs, payments, {
      from: '2026-05-01',
      to: '2026-05-31',
    });
    const outstanding = calculateVoucherAwareJobOutstanding(jobs, payments, 1);

    // 4000 on the card + a 9000 voucher against a 10000 bill: the job absorbs 10000 and
    // the customer is left 3000 in credit. The balance reports that credit rather than
    // flooring it to zero, so the overpayment stays visible and carries into next period.
    expect(rows.get(1)?.balance).toBe(-3000);
    expect(outstanding[0].paidAmount).toBe(10000);
    expect(outstanding[0].dueAmount).toBe(0);
  });
});

describe('calculateOpeningBalanceForPeriod', () => {
  // April work, settled by a voucher scoped to April but physically collected in May.
  const aprilJob = createJob({ id: 1, date: '2026-04-10', amount: 3650 });
  const aprilVoucher = createPayment({
    id: 10,
    amount: 3650,
    date: '2026-05-24',
    paymentForMonth: '2026-04',
  });
  const mayJob = createJob({ id: 2, date: '2026-05-12', amount: 3100 });

  it('settles a period whose bills and payments are both present', () => {
    const balance = calculateOpeningBalanceForPeriod([aprilJob, mayJob], [aprilVoucher], {
      customerId: 1,
      periodStart: '2026-06-01',
    });

    expect(balance).toBe(3100);
  });

  it('goes negative when older bills are missing but their payment is not', () => {
    // Exactly what a truncated data window produces: the April job never reaches the
    // client, the April voucher does, and the invoice claims a credit that does not exist.
    const balance = calculateOpeningBalanceForPeriod([mayJob], [aprilVoucher], {
      customerId: 1,
      periodStart: '2026-06-01',
    });

    expect(balance).toBe(-550);
  });

  it('lets an unscoped payment settle the oldest work outstanding on its date', () => {
    const unscoped = createPayment({ id: 11, amount: 3300, date: '2026-07-02' });

    // It clears 3300 of the April bill, so both a July and an August invoice open with
    // the same previous balance — the money settled old work either way.
    expect(
      calculateOpeningBalanceForPeriod([aprilJob, mayJob], [unscoped], {
        customerId: 1,
        periodStart: '2026-07-01',
      })
    ).toBe(3450);

    expect(
      calculateOpeningBalanceForPeriod([aprilJob, mayJob], [unscoped], {
        customerId: 1,
        periodStart: '2026-08-01',
      })
    ).toBe(3450);
  });

  it('adds the customer profile opening balance and ignores other customers', () => {
    const otherCustomerJob = createJob({ id: 3, customerId: 2, date: '2026-04-02', amount: 9999 });
    const otherCustomerPayment = createPayment({ id: 12, customerId: 2, amount: 9999 });

    const balance = calculateOpeningBalanceForPeriod(
      [aprilJob, mayJob, otherCustomerJob],
      [aprilVoucher, otherCustomerPayment],
      { customerId: 1, periodStart: '2026-06-01', openingBalance: 500 }
    );

    expect(balance).toBe(3600);
  });

  it('honours a date-range scope narrower than a month', () => {
    const rangeVoucher = createPayment({
      id: 13,
      amount: 3100,
      date: '2026-06-05',
      paymentForFromDate: '2026-05-01',
      paymentForDate: '2026-05-20',
    });

    const balance = calculateOpeningBalanceForPeriod([aprilJob, mayJob], [rangeVoucher], {
      customerId: 1,
      periodStart: '2026-05-21',
    });

    // Both April and May work billed before 21 May; the voucher's range ends 20 May, so it counts.
    expect(balance).toBe(3650);
  });
});

describe('buildAllocatedCollectionTotals', () => {
  const month = (key: string) => {
    const [y, m] = key.split('-').map(Number);
    return { from: `${key}-01`, to: `${key}-${new Date(y, m, 0).getDate()}` };
  };

  it('splits a voucher spanning months across the work it settles, counting it once', () => {
    const jobs = [
      createJob({ id: 1, date: '2026-04-10', amount: 1300 }),
      createJob({ id: 2, date: '2026-05-14', amount: 800 }),
      createJob({ id: 3, date: '2026-06-08', amount: 2200 }),
    ];
    // One 3600 voucher covering 1 Apr – 22 Jun. It used to be counted in full in all three.
    const payments = [
      createPayment({
        id: 20,
        amount: 3600,
        date: '2026-06-20',
        paymentForFromDate: '2026-04-01',
        paymentForDate: '2026-06-22',
      }),
    ];

    const april = buildAllocatedCollectionTotals(jobs, payments, month('2026-04')).get(1) || 0;
    const may = buildAllocatedCollectionTotals(jobs, payments, month('2026-05')).get(1) || 0;
    const june = buildAllocatedCollectionTotals(jobs, payments, month('2026-06')).get(1) || 0;

    expect(april).toBe(1300);
    expect(may).toBe(800);
    expect(june).toBe(1500);
    expect(april + may + june).toBe(3600);
  });

  it('keeps an overpayment on the books instead of discarding it', () => {
    const jobs = [createJob({ id: 1, date: '2026-06-08', amount: 1700 })];
    const payments = [createPayment({ id: 21, amount: 5000, date: '2026-07-11', paymentForMonth: '2026-06' })];

    // 1700 settles the work; the 3300 surplus is credited at the end of the voucher's own scope.
    expect(buildAllocatedCollectionTotals(jobs, payments, month('2026-06')).get(1)).toBe(5000);
    expect(buildAllocatedCollectionTotals(jobs, payments, month('2026-07')).get(1)).toBeUndefined();
    expect(buildAllocatedCollectionTotals(jobs, payments).get(1)).toBe(5000);
  });

  it('adds card settlements and vouchers rather than replacing one with the other', () => {
    const jobs = [
      createJob({ id: 1, date: '2026-06-08', amount: 1000, paidAmount: 400 }),
      createJob({ id: 2, date: '2026-06-18', amount: 600 }),
    ];
    const payments = [createPayment({ id: 22, amount: 500, date: '2026-06-30', paymentForMonth: '2026-06' })];

    expect(buildAllocatedCollectionTotals(jobs, payments, month('2026-06')).get(1)).toBe(900);
  });
});
