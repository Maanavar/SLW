import { describe, expect, it } from 'vitest';
import type { Customer, Job, Payment } from '@/types';
import {
  buildCollectionRecords,
  calculateCustomerBalanceAmounts,
  getUnusedAdvances,
  resolveJobPayments,
} from './customerBalanceUtils';
import { buildCustomerStatement } from './customerStatementUtils';
import { calculateCustomerBalance } from './jobUtils';

const CUSTOMER = { id: 1, name: 'Test', shortCode: 'T', type: 'Monthly', isActive: true } as Customer;

// String amounts, as older backends sent them.
const job = (id: number, date: string, amount: number, paidAmount = 0) =>
  ({
    id,
    customerId: 1,
    workTypeName: 'Turning',
    quantity: 1,
    amount: String(amount),
    commissionAmount: '0',
    date,
    paidAmount: String(paidAmount),
  }) as unknown as Job;

const pay = (id: number, date: string, amount: number, extra: Partial<Payment> = {}) =>
  ({ id, customerId: 1, amount: String(amount), date, paymentMode: 'Cash', ...extra }) as unknown as Payment;

const advance = (id: number, date: string, amount: number) => pay(id, date, amount, { isAdvance: true });

const paidOf = (jobs: Job[], payments: Payment[]) =>
  resolveJobPayments(jobs, payments).map((row) => Number(row.paidAmount) || 0);

const APRIL = { from: '2026-04-01', to: '2026-04-30' };
const MAY = { from: '2026-05-01', to: '2026-05-31' };
const balance = (jobs: Job[], payments: Payment[], range?: { from: string; to: string }) =>
  calculateCustomerBalanceAmounts([CUSTOMER], jobs, payments, range).get(1)!.balance;

describe('dated advances', () => {
  const april = [job(1, '2026-04-05', 300)];
  const later = [job(2, '2026-05-14', 800), job(3, '2026-06-08', 1200)];
  const payments = [advance(10, '2026-04-10', 1500)];

  it('clears older dues, then later job cards, oldest first', () => {
    expect(paidOf([...april, ...later], payments)).toEqual([300, 800, 400]);
  });

  it('leaves an ordinary unscoped payment behaving as before', () => {
    expect(paidOf([...april, ...later], [pay(10, '2026-04-10', 1500)])).toEqual([300, 0, 0]);
  });

  it('does not change a past month when later work uses the advance', () => {
    const before = balance(april, payments, APRIL);
    expect(before).toBe(-1200);
    expect(balance([...april, ...later], payments, APRIL)).toBe(before);
    expect(balance([...april, ...later], payments, MAY)).toBe(-400);
  });

  it('keeps the statement for a past month word for word the same', () => {
    const before = buildCustomerStatement(april, payments, CUSTOMER, APRIL);
    expect(before.closing).toBe(-1200);
    expect(buildCustomerStatement([...april, ...later], payments, CUSTOMER, APRIL)).toEqual(before);
  });

  it('counts the money exactly once', () => {
    const jobs = [...april, ...later];
    const total = buildCollectionRecords(jobs, payments).reduce((sum, r) => sum + r.amount, 0);
    expect(total).toBe(1500);
    expect(balance(jobs, payments)).toBe(800);
    expect(calculateCustomerBalance(jobs, payments, 1)).toBe(800);
  });

  it('gives way to a payment made for that month, and to money taken on the card', () => {
    const jobs = [job(2, '2026-05-14', 800, 100), job(3, '2026-06-08', 1200)];
    const mixed = [advance(10, '2026-04-10', 500), pay(11, '2026-05-31', 700, { paymentForMonth: '2026-05' })];
    expect(paidOf(jobs, mixed)).toEqual([800, 500]);
  });

  it('never uses one customer\'s advance for another', () => {
    const other = { ...job(9, '2026-05-01', 500), customerId: 2 } as Job;
    expect(paidOf([other], payments)).toEqual([0]);
  });

  it('reports only what is still unused', () => {
    expect(getUnusedAdvances(april, payments).get(1)).toBe(1200);
    expect(getUnusedAdvances([...april, later[0]], payments).get(1)).toBe(400);
    expect(getUnusedAdvances([...april, ...later], payments).get(1)).toBeUndefined();
  });

  it('splits a mixed-mode advance without losing money', () => {
    const mixed = [
      pay(10, '2026-04-10', 1500, {
        isAdvance: true,
        paymentMode: 'Mixed',
        breakdown: { cash: 1000, upi: 500 },
      }),
    ];
    const records = buildCollectionRecords([...april, ...later], mixed);
    expect(records.reduce((sum, r) => sum + (r.breakdown?.cash || 0), 0)).toBeCloseTo(1000, 6);
    expect(records.reduce((sum, r) => sum + (r.breakdown?.upi || 0), 0)).toBeCloseTo(500, 6);
  });
});
