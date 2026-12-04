import { describe, expect, it } from 'vitest';
import type { Job, Payment } from '@/types';
import { buildCustomerStatement } from './customerStatementUtils';
import { calculateCustomerBalance } from './jobUtils';

function rng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}
const paise = (value: number) => Math.round(value * 100) || 0;

function randomBook(seed: number) {
  const next = rng(seed);
  const pick = (max: number) => Math.floor(next() * max);
  const money = (maxRupees: number) => (pick(maxRupees * 100) + 1) / 100;
  const jobs: Job[] = Array.from({ length: 1 + pick(12) }, (_, index) => ({
    id: index + 1,
    customerId: 1,
    workTypeName: 'Turning',
    quantity: 1,
    amount: String(money(8000)) as unknown as number,
    commissionAmount: '0' as unknown as number,
    paidAmount: pick(4) === 0 ? (String(money(200)) as unknown as number) : undefined,
    jobCardId: `JC-${1 + pick(6)}`,
    date: `2026-0${1 + pick(5)}-${String(1 + pick(28)).padStart(2, '0')}`,
  }));
  const payments: Payment[] = Array.from({ length: pick(7) }, (_, index) => ({
    id: index + 1,
    customerId: 1,
    amount: String(money(11000)) as unknown as number,
    date: `2026-0${2 + pick(5)}-${String(1 + pick(28)).padStart(2, '0')}`,
    paymentMode: pick(2) ? 'UPI' : 'Cash',
    ...(pick(2) ? { paymentForMonth: `2026-0${1 + pick(5)}` } : {}),
  }));
  const customer = { id: 1, openingBalance: String(pick(3) ? 0 : money(2000)), advanceBalance: String(pick(4) ? 0 : money(500)) };
  return { jobs, payments, customer };
}

describe('buildCustomerStatement', () => {
  it('closes at the customer balance, to the paise, for 300 random books', () => {
    for (let seed = 1; seed <= 300; seed += 1) {
      const { jobs, payments, customer } = randomBook(seed);
      const statement = buildCustomerStatement(jobs, payments, customer);
      const expected = calculateCustomerBalance(
        jobs, payments, 1, Number(customer.openingBalance), Number(customer.advanceBalance)
      );
      expect(paise(statement.closing), `seed ${seed}`).toBe(paise(expected));
      expect(paise(statement.rows.at(-1)?.balance ?? statement.broughtForward), `seed ${seed} last row`).toBe(paise(statement.closing));
    }
  });

  it('chains periods: one period closes exactly where the next one opens', () => {
    for (let seed = 1; seed <= 300; seed += 1) {
      const { jobs, payments, customer } = randomBook(seed);
      const first = buildCustomerStatement(jobs, payments, customer, { to: '2026-03-31' });
      const second = buildCustomerStatement(jobs, payments, customer, { from: '2026-04-01' });
      const whole = buildCustomerStatement(jobs, payments, customer);
      expect(paise(second.broughtForward), `seed ${seed}`).toBe(paise(first.closing));
      expect(paise(second.closing), `seed ${seed}`).toBe(paise(whole.closing));
    }
  });

  it('lists bills before receipts on the same day and shows a credit for an overpayment', () => {
    const jobs: Job[] = [
      { id: 1, customerId: 1, workTypeName: 'Boring', quantity: 1, amount: '1000.00' as unknown as number, commissionAmount: 0, date: '2026-05-10', jobCardId: 'JC-1', billNo: '77' },
    ];
    const payments: Payment[] = [
      { id: 9, customerId: 1, amount: '1500.00' as unknown as number, date: '2026-05-10', paymentMode: 'UPI', referenceNumber: 'UTR1', paymentForDate: '2026-05-10' },
    ];
    const statement = buildCustomerStatement(jobs, payments, { id: 1 });
    expect(statement.rows.map((row) => row.kind)).toEqual(['debit', 'credit', 'credit']);
    expect(statement.rows[0]).toMatchObject({ debit: 1000, reference: 'JC-1 · Bill 77' });
    expect(statement.rows[1].reference).toContain('UTR1');
    expect(statement.closing).toBe(-500);
  });

  it('ignores other customers', () => {
    const jobs: Job[] = [
      { id: 1, customerId: 2, workTypeName: 'Boring', quantity: 1, amount: 900, commissionAmount: 0, date: '2026-05-10' },
    ];
    expect(buildCustomerStatement(jobs, [], { id: 1 }).rows).toEqual([]);
  });
});
