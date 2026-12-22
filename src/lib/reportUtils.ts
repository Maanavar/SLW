/**
 * Report Utility Functions
 * Ported from src/js/utils.js
 */

import type { Job, Payment, Customer, JobGroup, PeriodRange } from '@/types';
import { getReportRange as getDateReportRange, isDateInRange, formatDate as formatDateUtil } from './dateUtils';
import { getJobFinalBillValue, groupJobsByCard } from './jobUtils';
import { buildCollectionRecords } from './customerBalanceUtils';
import { buildJobPaidResidualEvents, getCardIdFromPaymentNotes } from './paymentAttribution';

// Re-export for convenience
export function getReportRange(period: string): PeriodRange {
  return getDateReportRange(period);
}

/**
 * Resolve which accounting month-key (YYYY-MM) a payment belongs to.
 * Explicit scope fields take priority over the physical payment date so that a
 * payment recorded on June 1 *for May* is attributed to May, not June.
 */
export function getPaymentEffectivePeriodKey(p: Pick<Payment, 'date' | 'paymentForMonth' | 'paymentForDate' | 'paymentForFromDate'>): string {
  if (p.paymentForMonth) return p.paymentForMonth;
  if (p.paymentForDate) return p.paymentForDate.substring(0, 7);
  if (p.paymentForFromDate) return p.paymentForFromDate.substring(0, 7);
  return p.date.substring(0, 7);
}

export { groupJobsByCard };

export type PaymentEventSource = 'Payment Voucher' | 'Job Paid Entry';

export interface PaymentEvent {
  id: string;
  customerId: number;
  amount: number;
  date: string;
  paymentMode: Payment['paymentMode'];
  breakdown?: Payment['breakdown'];
  notes?: string;
  source: PaymentEventSource;
  jobCardId?: string;
  /** Accounting scope of a voucher. Absent on job-paid entries, which are dated by the card. */
  paymentForMonth?: Payment['paymentForMonth'];
  paymentForDate?: Payment['paymentForDate'];
  paymentForFromDate?: Payment['paymentForFromDate'];
  isAdvance?: boolean;
}

/**
 * Filter jobs within date range
 */
export function getJobsInRange(
  jobs: Job[],
  startDate?: string,
  endDate?: string
): Job[] {
  return jobs.filter((job) => isDateInRange(job.date, startDate, endDate));
}

/**
 * Filter payments within date range
 */
export function getPaymentsInRange(
  payments: Payment[],
  startDate?: string,
  endDate?: string
): Payment[] {
  return payments.filter((payment) => isDateInRange(payment.date, startDate, endDate));
}

/**
 * Get payment events in range (vouchers + job-paid fallbacks).
 *
 * Notes:
 * - Payment vouchers are always included by `payment.date`.
 * - Job-paid entries are grouped by JobCard and included by `job.date`.
 * - Linked settlement vouchers subtract from matching JobCard paid entries, so
 *   voucher payments and legacy job-paid amounts do not double-count.
 */
export function getPaymentEventsInRange(
  jobs: Job[],
  payments: Payment[],
  startDate?: string,
  endDate?: string
): PaymentEvent[] {
  const paymentsInRange = getPaymentsInRange(payments, startDate, endDate);
  const jobsInRange = getJobsInRange(jobs, startDate, endDate);

  const voucherEvents: PaymentEvent[] = paymentsInRange.map((p) => {
    const linkedCardId = getCardIdFromPaymentNotes(p.notes);
    return {
      id: `payment:${p.id}`,
      customerId: p.customerId,
      amount: Number(p.amount) || 0,
      date: p.date,
      paymentMode: p.paymentMode,
      breakdown: p.breakdown,
      notes: p.notes,
      source: 'Payment Voucher',
      jobCardId: linkedCardId || undefined,
      paymentForMonth: p.paymentForMonth,
      paymentForDate: p.paymentForDate,
      paymentForFromDate: p.paymentForFromDate,
      isAdvance: p.isAdvance,
    };
  });

  // Vouchers and card-level settlements are separate collections, so both are listed.
  const jobPaidEvents: PaymentEvent[] = buildJobPaidResidualEvents(jobsInRange).map(
    (event) => ({
      id: `job:${event.jobCardId}`,
      customerId: event.customerId,
      amount: event.amount,
      date: event.date,
      paymentMode: event.paymentMode,
      notes: event.notes,
      source: 'Job Paid Entry',
      jobCardId: event.jobCardId,
    })
  );

  return [...voucherEvents, ...jobPaidEvents].filter((e) => (e.amount || 0) > 0);
}

/**
 * Get report period range
 */
export function getReportPeriodRange(period: string): PeriodRange {
  return getDateReportRange(period);
}

/**
 * Calculate monthly balances for a customer
 */
export interface MonthBalance {
  monthKey: string;
  monthLabel: string;
  totalNet: number;
  paidFromJobs: number;
  paidFromPayments: number;
  balance: number;
  jobs: Job[];
}

/**
 * Per-month bill and settlement for one customer. Drives follow-up reminders and the
 * overdue notifications, so a month credited with money it never received sends the shop
 * chasing a settled month while a genuinely unpaid one goes quiet.
 *
 * Money is filed under the month of the **work it settles**, not the month named on the
 * voucher. Reading the scope fields directly put a whole voucher into a single month — and
 * because `paymentForDate` was checked before `paymentForFromDate`, a voucher scoped across
 * a date range landed entirely on its end month.
 */
export function calculateMonthlyBalances(
  customerId: number,
  jobs: Job[],
  payments: Payment[]
): MonthBalance[] {
  const customerJobs = jobs.filter((j) => j.customerId === customerId);
  const customerPayments = payments.filter((p) => p.customerId === customerId);

  const monthMap: Record<string, MonthBalance> = {};

  const ensureMonth = (monthKey: string): MonthBalance => {
    if (!monthMap[monthKey]) {
      monthMap[monthKey] = {
        monthKey,
        monthLabel: formatDateUtil(monthKey + '-01').substring(0, 7), // Just month-year
        totalNet: 0,
        paidFromJobs: 0,
        paidFromPayments: 0,
        balance: 0,
        jobs: [],
      };
    }
    return monthMap[monthKey];
  };

  customerJobs.forEach((job) => {
    // `totalNet` is a legacy field name; value represents customer bill due for the month.
    const month = ensureMonth(job.date.substring(0, 7));
    month.totalNet += getJobFinalBillValue(job);
    month.jobs.push(job);
  });

  buildCollectionRecords(customerJobs, customerPayments).forEach((record) => {
    const month = ensureMonth(record.creditDate.substring(0, 7));
    if (record.source === 'Job Paid Entry') month.paidFromJobs += record.amount;
    else month.paidFromPayments += record.amount;
  });

  Object.values(monthMap).forEach((month) => {
    month.balance = Math.max(0, month.totalNet - month.paidFromJobs - month.paidFromPayments);
  });

  // Sort descending by month
  return Object.values(monthMap).sort((a, b) => b.monthKey.localeCompare(a.monthKey));
}

/**
 * Get filtered report groups based on period, mode, and customer
 */
export interface FilteredReport {
  groups: JobGroup[];
  fromDate: string;
  toDate: string;
  period: string;
  reportMode: string;
  reportCustomer?: Customer;
}

export function getFilteredReportGroups(
  period: string,
  reportMode: string,
  reportCustomerId: string,
  jobs: Job[],
  _payments: Payment[],
  customers: Customer[]
): FilteredReport {
  const reportCustomer = reportCustomerId
    ? customers.find((c) => c.id === parseInt(reportCustomerId, 10))
    : undefined;

  const range = getDateReportRange(period);
  let filteredJobs = getJobsInRange(jobs, range.from, range.to);

  if (reportCustomer) {
    filteredJobs = filteredJobs.filter((j) => j.customerId === reportCustomer.id);
  }

  const groups = groupJobsByCard(filteredJobs);

  return {
    groups,
    fromDate: range.from,
    toDate: range.to,
    period,
    reportMode,
    reportCustomer,
  };
}
