import type { Customer, Payment } from '@/types';
import type { JobOutstandingAmount } from './customerBalanceUtils';
import { generateMeaningfulPaymentId } from './paymentUtils';

export interface BalanceSettlementInput {
  customer: Customer;
  /** Day the cash was actually collected — the voucher's own date. */
  date: string;
  paymentMode: Payment['paymentMode'];
  /** Vouchers this customer already has on `date`, so reference numbers stay unique. */
  existingVouchersOnDate: number;
}

function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/**
 * Vouchers that clear the given outstanding works.
 *
 * Settling from the customer balance writes payment vouchers rather than
 * `job.paidAmount`, so the money appears in payment history, can be edited or reversed
 * from the Payments screen, and is dated when it was collected instead of when the work
 * was done. Each voucher is scoped to the dates of the works it clears, so
 * `resolveJobPayments` allocates it back onto exactly those works.
 *
 * One voucher per accounting month: a settlement spanning several months must still be
 * attributed to the month whose work it clears, or invoices and monthly reports drift.
 */
export function buildBalanceSettlementVouchers(
  rows: JobOutstandingAmount[],
  { customer, date, paymentMode, existingVouchersOnDate }: BalanceSettlementInput
): Omit<Payment, 'id' | 'createdAt'>[] {
  const byMonth = new Map<string, JobOutstandingAmount[]>();
  rows.forEach((row) => {
    const monthKey = row.job.date.substring(0, 7);
    const existing = byMonth.get(monthKey);
    if (existing) existing.push(row);
    else byMonth.set(monthKey, [row]);
  });

  let sequence = existingVouchersOnDate;

  return [...byMonth.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([monthKey, monthRows]) => {
      const amount = roundMoney(monthRows.reduce((sum, row) => sum + row.dueAmount, 0));
      const dates = monthRows.map((row) => row.job.date).sort();
      const from = dates[0];
      const to = dates[dates.length - 1];
      const singleDay = from === to;
      sequence += 1;

      return {
        customerId: customer.id,
        amount,
        date,
        paymentMode,
        referenceNumber: generateMeaningfulPaymentId(customer, date, sequence),
        paymentForMonth: singleDay ? undefined : monthKey,
        paymentForDate: singleDay ? from : undefined,
        notes: `Balance settlement for ${singleDay ? from : monthKey} works`,
      };
    })
    .filter((voucher) => voucher.amount > 0.009);
}
