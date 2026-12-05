import { describe, expect, it } from 'vitest';
import type { Customer, Job, Payment, WorkType } from '@/types';
import {
  calculateInvoicePaid,
  calculateInvoiceTotals,
  getBillNumberSortValue,
  getCustomerGroup,
  getMonthRange,
  isWpCustomer,
  resolveWorkLabel,
  resolveWorkTypeName,
  selectInvoiceJobs,
} from './invoiceUtils';

const customer = (overrides: Partial<Customer> = {}): Customer =>
  ({ id: 1, name: 'Acme', shortCode: 'AC', type: 'Monthly', hasCommission: false, requiresDc: false, notes: '', isActive: true, ...overrides }) as Customer;

function job(overrides: Partial<Job> = {}): Job {
  return {
    id: 1, customerId: 1, workTypeName: 'Turning', quantity: 1, amount: '1000' as unknown as number,
    commissionAmount: '0' as unknown as number, date: '2026-11-10', ...overrides,
  };
}

const payment = (overrides: Partial<Payment> = {}): Payment =>
  ({ id: 1, customerId: 1, amount: '0' as unknown as number, date: '2026-11-20', paymentMode: 'Cash', ...overrides }) as Payment;

describe('customer group', () => {
  it('prefers the explicit invoice group, then the short code, else default', () => {
    expect(getCustomerGroup(customer({ invoiceGroup: 'nm', shortCode: 'RMP' }))).toBe('nm');
    expect(getCustomerGroup(customer({ shortCode: ' rmp ' }))).toBe('rmp');
    expect(getCustomerGroup(customer({ shortCode: 'WW' }))).toBe('ww');
    expect(getCustomerGroup(customer())).toBe('default');
  });

  it('recognises WP by code or name', () => {
    expect(isWpCustomer(customer({ shortCode: 'WP' }))).toBe(true);
    expect(isWpCustomer(customer({ name: 'WP Motors', shortCode: 'X' }))).toBe(true);
    expect(isWpCustomer(customer({ name: 'WPX', shortCode: 'X' }))).toBe(false);
    expect(isWpCustomer(null)).toBe(false);
  });
});

describe('work labels', () => {
  const workTypes = [{ name: 'Surface Grinding', shortCode: 'SG' }, { name: 'Boring', shortCode: 'BR' }] as WorkType[];

  it('expands a short code or a leading word to the full name', () => {
    expect(resolveWorkTypeName('sg', workTypes)).toBe('Surface Grinding');
    expect(resolveWorkTypeName('Surface', workTypes)).toBe('Surface Grinding');
    expect(resolveWorkTypeName('Polishing', workTypes)).toBe('Polishing');
    expect(resolveWorkTypeName('', workTypes)).toBe('-');
  });

  it('marks spot work', () => {
    expect(resolveWorkLabel(job({ workTypeName: 'boring', isSpotWork: true }), workTypes)).toBe('Boring (Spot)');
  });
});

describe('getMonthRange', () => {
  it('ends on the real last day, including a leap February', () => {
    expect(getMonthRange('2026-11')).toEqual({ start: '2026-11-01', end: '2026-11-30' });
    expect(getMonthRange('2028-02').end).toBe('2028-02-29');
  });
});

describe('selectInvoiceJobs', () => {
  const base = { periodStart: '2026-11-01', periodEnd: '2026-11-30', customerGroup: 'default' as const, rmpHandlerFilter: 'all' };

  it('keeps jobs in the period, oldest first, without touching the input', () => {
    const jobs = [job({ id: 1, date: '2026-11-20' }), job({ id: 2, date: '2026-11-05' }), job({ id: 3, date: '2026-12-01' })];
    expect(selectInvoiceJobs(jobs, base).map((j) => j.id)).toEqual([2, 1]);
    expect(jobs.map((j) => j.id)).toEqual([1, 2, 3]);
  });

  it('orders RMP by bill number and filters by handler, ignoring case', () => {
    const jobs = [
      job({ id: 1, billNo: '2010', rmpHandler: 'Raja' as Job['rmpHandler'] }),
      job({ id: 2, billNo: '2002', rmpHandler: 'Raja' as Job['rmpHandler'] }),
      job({ id: 3, billNo: '3001', rmpHandler: 'Bhai' as Job['rmpHandler'] }),
    ];
    const rmp = { ...base, customerGroup: 'rmp' as const };
    expect(selectInvoiceJobs(jobs, rmp).map((j) => j.id)).toEqual([2, 1, 3]);
    expect(selectInvoiceJobs(jobs, { ...rmp, rmpHandlerFilter: 'raja' }).map((j) => j.id)).toEqual([2, 1]);
  });

  it('puts jobs with no bill number last and ignores the handler filter outside RMP', () => {
    expect(getBillNumberSortValue(undefined)).toBe(Number.MAX_SAFE_INTEGER);
    expect(getBillNumberSortValue('RMP-2045/A')).toBe(2045);
    const jobs = [job({ id: 1, rmpHandler: 'Bhai' as Job['rmpHandler'] })];
    expect(selectInvoiceJobs(jobs, { ...base, rmpHandlerFilter: 'Raja' })).toHaveLength(1);
  });
});

describe('calculateInvoicePaid', () => {
  const period = { from: '2026-11-01', to: '2026-11-30' };

  it('credits a voucher to the period of the work it settles, as a number', () => {
    const jobs = [job({ id: 1, amount: '1000' as unknown as number, date: '2026-11-10' })];
    const payments = [payment({ id: 1, amount: '600.50' as unknown as number, paymentForMonth: '2026-11' })];
    expect(calculateInvoicePaid(1, jobs, payments, jobs, period)).toBeCloseTo(600.5);
  });

  it('counts only money settling the invoiced works when a handler filter narrows the bill', () => {
    const raja = job({ id: 1, rmpHandler: 'Raja' as Job['rmpHandler'], amount: '1000' as unknown as number, date: '2026-11-05' });
    const bhai = job({ id: 2, rmpHandler: 'Bhai' as Job['rmpHandler'], amount: '1000' as unknown as number, date: '2026-11-06' });
    const jobs = [raja, bhai];
    // The card settlement on Bhai's work must not be deducted from Raja's invoice.
    const bhaiPaid = { ...bhai, paidAmount: 1000 };
    const customerJobs = [raja, bhaiPaid];

    expect(calculateInvoicePaid(1, customerJobs, [], [raja], period)).toBe(0);
    expect(calculateInvoicePaid(1, customerJobs, [], [raja, bhaiPaid], period)).toBe(1000);
    expect(jobs).toHaveLength(2);
  });
});

describe('calculateInvoiceTotals', () => {
  const jobs = [job({ id: 1, amount: '1000.50' as unknown as number }), job({ id: 2, amount: '250' as unknown as number })];

  it('adds the old balance to the period and subtracts what was received', () => {
    expect(calculateInvoiceTotals({ invoicedJobs: jobs, oldBalance: 500, paymentsReceived: 300, excludePreviousBalance: false })).toEqual({
      periodTotal: 1250.5, grossTotal: 1750.5, balanceDue: 1450.5,
    });
  });

  it('leaves the old balance out for per-period customers, and keeps a credit as a negative due', () => {
    const result = calculateInvoiceTotals({ invoicedJobs: jobs, oldBalance: 500, paymentsReceived: 2000, excludePreviousBalance: true });
    expect(result.grossTotal).toBe(1250.5);
    expect(result.balanceDue).toBe(-749.5);
  });
});
