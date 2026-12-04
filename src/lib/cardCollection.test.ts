import { describe, expect, it } from 'vitest';
import type { Customer, Job, Payment } from '@/types';
import {
  buildCardExcessNote,
  findCardExcessPayment,
  getCardIdFromExcessNote,
  getEarlierDues,
  splitCardCollection,
} from './cardCollection';
import { getCardIdFromPaymentNotes } from './paymentAttribution';
import { calculateCustomerBalance } from './jobUtils';
import { resolveJobPayments } from './customerBalanceUtils';

function createCustomer(overrides: Partial<Customer> = {}): Customer {
  return {
    id: 1,
    name: 'Customer One',
    shortCode: 'C1',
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
    date: '2026-07-01',
    paidAmount: 0,
    ...overrides,
  };
}

function createPayment(overrides: Partial<Payment> = {}): Payment {
  return {
    id: 1,
    customerId: 1,
    amount: 0,
    date: '2026-07-30',
    paymentMode: 'Cash',
    ...overrides,
  };
}

describe('splitCardCollection', () => {
  it('sends everything above the card bill to the earlier dues, not to advance', () => {
    expect(splitCardCollection(3500, 1000, 2500)).toEqual({
      collected: 3500,
      paidOnCard: 1000,
      excess: 2500,
      appliedToEarlierDues: 2500,
      extraCredit: 0,
    });
  });

  it('keeps only what survives every outstanding bill as credit', () => {
    expect(splitCardCollection(4000, 1000, 2500)).toMatchObject({
      paidOnCard: 1000,
      appliedToEarlierDues: 2500,
      extraCredit: 500,
    });
  });

  it('caps the card portion at its own bill and leaves nothing over on a short payment', () => {
    expect(splitCardCollection(600, 1000, 2500)).toMatchObject({
      paidOnCard: 600,
      excess: 0,
      appliedToEarlierDues: 0,
      extraCredit: 0,
    });
  });

  it('treats a missing or negative amount as nothing collected', () => {
    expect(splitCardCollection(-50, 1000, 2500)).toMatchObject({
      collected: 0,
      paidOnCard: 0,
      excess: 0,
    });
  });
});

describe('getEarlierDues', () => {
  const customer = createCustomer();

  it('matches the outstanding balance the payments screen shows', () => {
    const jobs = [
      createJob({ id: 1, date: '2026-06-10', amount: 2500 }),
      createJob({ id: 2, date: '2026-07-30', amount: 1000 }),
    ];

    expect(getEarlierDues({ jobs, payments: [], customer, excludeJobIds: [2] })).toBe(2500);
    expect(calculateCustomerBalance(jobs, [], customer.id)).toBe(3500);
  });

  it('counts card settlements and vouchers as already collected', () => {
    const jobs = [
      createJob({ id: 1, date: '2026-06-10', amount: 2500, paidAmount: 500 }),
      createJob({ id: 2, date: '2026-06-20', amount: 1500 }),
    ];
    const payments = [createPayment({ id: 9, amount: 1000, date: '2026-06-25' })];

    expect(getEarlierDues({ jobs, payments, customer })).toBe(2500);
  });

  it('includes the opening balance and nets off existing advance credit', () => {
    const withBalances = createCustomer({ openingBalance: 4000, advanceBalance: 1000 });

    expect(getEarlierDues({ jobs: [], payments: [], customer: withBalances })).toBe(3000);
  });

  it("ignores the card's own voucher so re-saving does not inflate the dues", () => {
    const jobs = [
      createJob({ id: 1, date: '2026-06-10', amount: 2500 }),
      createJob({ id: 2, date: '2026-07-30', amount: 1000, paidAmount: 1000 }),
    ];
    const ownVoucher = createPayment({
      id: 9,
      amount: 2500,
      notes: buildCardExcessNote('3007001'),
    });

    expect(
      getEarlierDues({
        jobs,
        payments: [ownVoucher],
        customer,
        excludeJobIds: [2],
        excludePaymentIds: [ownVoucher.id],
      })
    ).toBe(2500);
  });

  it('never reports a negative due', () => {
    const jobs = [createJob({ id: 1, amount: 1000, paidAmount: 1000 })];
    const payments = [createPayment({ id: 9, amount: 5000 })];

    expect(getEarlierDues({ jobs, payments, customer })).toBe(0);
  });
});

describe('card excess voucher tagging', () => {
  it('round-trips the card id through the note', () => {
    expect(getCardIdFromExcessNote(buildCardExcessNote('3007001'))).toBe('3007001');
  });

  it('is not mistaken for a card-linked settlement voucher', () => {
    expect(getCardIdFromPaymentNotes(buildCardExcessNote('3007001'))).toBeUndefined();
  });

  it('finds only this customer and card', () => {
    const payments = [
      createPayment({ id: 1, customerId: 2, notes: buildCardExcessNote('3007001') }),
      createPayment({ id: 2, customerId: 1, notes: buildCardExcessNote('2907001') }),
      createPayment({ id: 3, customerId: 1, notes: buildCardExcessNote('3007001') }),
    ];

    expect(findCardExcessPayment(payments, 1, '3007001')?.id).toBe(3);
    expect(findCardExcessPayment(payments, 1, '2807001')).toBeUndefined();
  });
});

describe('overpayment on a job card settles the older card', () => {
  it('clears the old bill and leaves the customer at zero', () => {
    const customer = createCustomer();
    // 2,500 outstanding from June, a fresh 1,000 card today, customer hands over 3,500.
    const oldJob = createJob({ id: 1, date: '2026-06-10', amount: 2500, paidAmount: 0 });
    const todaysJob = createJob({
      id: 2,
      date: '2026-07-30',
      amount: 1000,
      paidAmount: 1000,
      jobCardId: '3007001',
    });
    const jobs = [oldJob, todaysJob];

    const plan = splitCardCollection(
      3500,
      1000,
      getEarlierDues({ jobs: [oldJob], payments: [], customer })
    );
    expect(plan.appliedToEarlierDues).toBe(2500);

    const excessVoucher = createPayment({
      id: 9,
      amount: plan.excess,
      date: '2026-07-30',
      notes: buildCardExcessNote('3007001'),
    });

    const resolved = resolveJobPayments(jobs, [excessVoucher]);
    expect(resolved.find((j) => j.id === 1)?.paidAmount).toBe(2500);
    expect(resolved.find((j) => j.id === 1)?.paymentStatus).toBe('Paid');
    expect(resolved.find((j) => j.id === 2)?.paidAmount).toBe(1000);

    expect(calculateCustomerBalance(jobs, [excessVoucher], customer.id)).toBe(0);
  });

  it('does not over-credit when the customer pays more than everything owed', () => {
    const customer = createCustomer();
    const oldJob = createJob({ id: 1, date: '2026-06-10', amount: 2500 });
    const todaysJob = createJob({
      id: 2,
      date: '2026-07-30',
      amount: 1000,
      paidAmount: 1000,
      jobCardId: '3007001',
    });
    const jobs = [oldJob, todaysJob];

    const excessVoucher = createPayment({
      id: 9,
      amount: 3000,
      date: '2026-07-30',
      notes: buildCardExcessNote('3007001'),
    });

    const resolved = resolveJobPayments(jobs, [excessVoucher]);
    expect(resolved.find((j) => j.id === 1)?.paidAmount).toBe(2500);
    expect(resolved.find((j) => j.id === 2)?.paidAmount).toBe(1000);
    // Each job is capped at its own bill (above); the 500 beyond everything owed is credit.
    expect(calculateCustomerBalance(jobs, [excessVoucher], customer.id)).toBe(-500);
  });
});
