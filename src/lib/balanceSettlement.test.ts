import { describe, expect, it } from 'vitest';
import type { Customer, Job, Payment } from '@/types';
import { buildBalanceSettlementVouchers } from './balanceSettlement';
import { calculateVoucherAwareJobOutstanding } from './customerBalanceUtils';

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

const settlementInput = {
  customer: createCustomer(),
  date: '2026-07-20',
  paymentMode: 'Cash' as Payment['paymentMode'],
  existingVouchersOnDate: 0,
};

/** Vouchers as they come back from the store once saved. */
function toStoredPayments(
  vouchers: Omit<Payment, 'id' | 'createdAt'>[],
  firstId = 100
): Payment[] {
  return vouchers.map((voucher, index) => ({ ...voucher, id: firstId + index }));
}

describe('buildBalanceSettlementVouchers', () => {
  it('scopes a single-date settlement to that date', () => {
    const job = createJob({ id: 1, amount: 4000, date: '2026-05-04' });
    const rows = calculateVoucherAwareJobOutstanding([job], [], 1);

    const [voucher, ...rest] = buildBalanceSettlementVouchers(rows, settlementInput);

    expect(rest).toHaveLength(0);
    expect(voucher).toMatchObject({
      customerId: 1,
      amount: 4000,
      date: '2026-07-20',
      paymentMode: 'Cash',
      paymentForDate: '2026-05-04',
      referenceNumber: 'PAY-WP-20260720-001',
    });
    expect(voucher.paymentForMonth).toBeUndefined();
  });

  it('writes one voucher per month spanned', () => {
    const jobs = [
      createJob({ id: 1, amount: 1000, date: '2026-05-04' }),
      createJob({ id: 2, amount: 2000, date: '2026-05-19' }),
      createJob({ id: 3, amount: 3000, date: '2026-06-02' }),
    ];
    const rows = calculateVoucherAwareJobOutstanding(jobs, [], 1);

    const vouchers = buildBalanceSettlementVouchers(rows, settlementInput);

    expect(
      vouchers.map((v) => [v.paymentForMonth ?? v.paymentForDate, v.amount])
    ).toEqual([
      ['2026-05', 3000],
      ['2026-06-02', 3000],
    ]);
    expect(vouchers.map((v) => v.referenceNumber)).toEqual([
      'PAY-WP-20260720-001',
      'PAY-WP-20260720-002',
    ]);
  });

  it('continues the reference sequence after vouchers already recorded that day', () => {
    const rows = calculateVoucherAwareJobOutstanding(
      [createJob({ id: 1, amount: 500, date: '2026-05-04' })],
      [],
      1
    );

    const [voucher] = buildBalanceSettlementVouchers(rows, {
      ...settlementInput,
      existingVouchersOnDate: 2,
    });

    expect(voucher.referenceNumber).toBe('PAY-WP-20260720-003');
  });

  it('settles only the residual when a voucher already covers part of the work', () => {
    const jobs = [createJob({ id: 1, amount: 5000, date: '2026-05-04' })];
    const existing: Payment[] = [
      { id: 9, customerId: 1, amount: 2000, date: '2026-05-10', paymentMode: 'UPI', paymentForMonth: '2026-05' },
    ];
    const rows = calculateVoucherAwareJobOutstanding(jobs, existing, 1).filter(
      (row) => row.dueAmount > 0.009
    );

    const vouchers = buildBalanceSettlementVouchers(rows, settlementInput);

    expect(vouchers).toHaveLength(1);
    expect(vouchers[0].amount).toBe(3000);
  });

  it('leaves nothing outstanding once its vouchers are recorded', () => {
    const jobs = [
      createJob({ id: 1, amount: 1000, date: '2026-05-04' }),
      createJob({ id: 2, amount: 2500, date: '2026-05-19', paidAmount: 500 }),
      createJob({ id: 3, amount: 3000, date: '2026-06-02' }),
    ];
    const rows = calculateVoucherAwareJobOutstanding(jobs, [], 1).filter(
      (row) => row.dueAmount > 0.009
    );

    const vouchers = buildBalanceSettlementVouchers(rows, settlementInput);
    const settled = calculateVoucherAwareJobOutstanding(jobs, toStoredPayments(vouchers), 1);

    expect(vouchers.reduce((sum, v) => sum + v.amount, 0)).toBe(6000);
    expect(settled.every((row) => row.dueAmount <= 0.009)).toBe(true);
  });

  it('skips months whose dues round to nothing', () => {
    const rows = calculateVoucherAwareJobOutstanding(
      [createJob({ id: 1, amount: 1000, date: '2026-05-04', paidAmount: 1000 })],
      [],
      1
    );

    expect(buildBalanceSettlementVouchers(rows, settlementInput)).toEqual([]);
  });
});
