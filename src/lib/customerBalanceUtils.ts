import type { Customer, Job, Payment, PeriodRange } from '@/types';
import {
  getJobFinalBillValue,
  getJobNetValue,
  getJobPaidAmount,
  getJobWorkerCommissionExpense,
  getPaymentStatusFromAmounts,
} from './jobUtils';

export interface CustomerBalanceAmounts {
  customerId: number;
  ourIncome: number;
  commission: number;
  finalBill: number;
  paidAmount: number;
  openingBalanceAmt: number;
  advance: number;
  balance: number;
}

export interface JobOutstandingAmount {
  job: Job;
  paidAmount: number;
  dueAmount: number;
}

function getMonthEndDate(monthKey: string): string {
  const [year, month] = monthKey.split('-').map(Number);
  const lastDay = new Date(year, month, 0).getDate();
  return `${monthKey}-${String(lastDay).padStart(2, '0')}`;
}

export function getPaymentAccountingRange(
  payment: Pick<Payment, 'date' | 'paymentForMonth' | 'paymentForDate' | 'paymentForFromDate'>
): PeriodRange {
  if (payment.paymentForMonth) {
    return {
      from: `${payment.paymentForMonth}-01`,
      to: getMonthEndDate(payment.paymentForMonth),
    };
  }

  const from = payment.paymentForFromDate || payment.paymentForDate || payment.date;
  const to = payment.paymentForDate || payment.paymentForFromDate || payment.date;
  return from <= to ? { from, to } : { from: to, to: from };
}

function getPaymentJobAllocationRange(
  payment: Pick<Payment, 'date' | 'paymentForMonth' | 'paymentForDate' | 'paymentForFromDate'>
): PeriodRange {
  if (payment.paymentForMonth || payment.paymentForDate || payment.paymentForFromDate) {
    return getPaymentAccountingRange(payment);
  }
  return { from: '0001-01-01', to: payment.date };
}

function rangesOverlap(left: PeriodRange, right: PeriodRange): boolean {
  return left.from <= right.to && left.to >= right.from;
}

export function getAccountingPaymentsInRange(payments: Payment[], range?: PeriodRange): Payment[] {
  if (!range) return payments;
  return payments.filter((payment) => rangesOverlap(getPaymentAccountingRange(payment), range));
}

export function getAccountingPaymentsBefore(payments: Payment[], beforeDate: string): Payment[] {
  return payments.filter((payment) => getPaymentAccountingRange(payment).to < beforeDate);
}

function previousDay(dateStr: string): string {
  const [year, month, day] = dateStr.split('-').map(Number);
  const date = new Date(year, month - 1, day - 1);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * Money collected per customer for the work done inside `range`.
 *
 * Collections are two disjoint records that add up: payment vouchers and card-level
 * settlements (`job.paidAmount`). Before 2026-07-04 recording a voucher also stamped
 * `job.paidAmount`, so the same rupee appeared in both and the totals had to be
 * de-duplicated with max(); that writeback is gone, so the sources are now strictly
 * additive and max() would silently discard the smaller one.
 *
 * A voucher is credited to the periods of the **work it settles**, not to every period its
 * scope happens to touch. Summing whole voucher amounts per period counted a range
 * spanning three months three times over — once per overlapping invoice. Voucher money
 * that no job in scope can absorb (a genuine overpayment) is credited once, at the end of
 * its own scope, so the split across periods still adds up to the money actually received.
 */
export function buildAllocatedCollectionTotals(
  jobs: Job[],
  payments: Payment[],
  range?: PeriodRange
): Map<number, number> {
  const totals = new Map<number, number>();

  buildCollectionRecords(jobs, payments).forEach((record) => {
    if (range && (record.creditDate < range.from || record.creditDate > range.to)) return;
    totals.set(record.customerId, (totals.get(record.customerId) || 0) + record.amount);
  });

  return totals;
}

/** One settled piece of money: which job it cleared, when it was earned, when it arrived. */
export interface CollectionRecord {
  customerId: number;
  /** Job this money settles. `null` for voucher money no job in its scope could absorb. */
  jobId: number | null;
  /**
   * Date of the work being settled — use this to match collections against a period's revenue.
   * Money from an advance that settled later work keeps the advance's own date (see `fromAdvance`).
   */
  creditDate: string;
  /** Date the cash physically arrived — use this for cash-flow reporting. */
  receivedDate: string;
  amount: number;
  paymentMode: Payment['paymentMode'];
  /** Pro-rated to `amount` when a Mixed-mode voucher is split across several jobs. */
  breakdown?: Payment['breakdown'];
  source: 'Payment Voucher' | 'Job Paid Entry';
  jobCardId?: string;
  paymentId?: number;
  notes?: string;
  /** Advance money not used by any work dated on or before the day it was paid. */
  fromAdvance?: boolean;
}

/** Money below this is rounding noise, not a real residue worth reporting. */
const ALLOCATION_EPSILON = 0.009;

function scaleBreakdown(
  breakdown: Payment['breakdown'],
  ratio: number
): Payment['breakdown'] | undefined {
  if (!breakdown || ratio >= 1) return breakdown;
  return {
    cash: (breakdown.cash || 0) * ratio,
    upi: (breakdown.upi || 0) * ratio,
    bank: (breakdown.bank || 0) * ratio,
    cheque: (breakdown.cheque || 0) * ratio,
  };
}

/**
 * The single ledger every screen reads: each rupee collected, tied to the job it settles.
 *
 * Collections arrive as two disjoint records that add up — payment vouchers and card-level
 * settlements (`job.paidAmount`) — and this is the one place they are reconciled. Vouchers
 * are applied oldest-job-first within their own scope, never beyond a job's own bill, and
 * always on top of what the card already collected.
 *
 * An advance (`Payment.isAdvance`) also settles work booked after its date, once every other
 * voucher has been applied. That money stays credited on the day it was paid: moving it to the
 * later job's date would change balances already reported for the months in between.
 *
 * Each record keeps both dates because they answer different questions. "How much did this
 * month's work bring in?" is `creditDate`; "how much cash came through the door on the 14th?"
 * is `receivedDate`. Reporting collections by `receivedDate` against revenue by job date is
 * what let a May-scoped voucher mark June as fully collected.
 */
export function buildCollectionRecords(jobs: Job[], payments: Payment[]): CollectionRecord[] {
  const { records } = allocateCollections(jobs, payments);
  return records;
}

export interface PeriodOpeningBalanceInput {
  customerId: number;
  /** First day of the invoice period. Everything strictly before it is "previous". */
  periodStart: string;
  openingBalance?: number;
}

/**
 * What the customer owed before the invoice period opened:
 * profile opening balance + everything billed before `periodStart` − everything collected for it.
 *
 * `jobs` and `payments` must cover the customer's **complete** history. Feeding a truncated
 * window drops old bills while keeping payments that were physically dated inside the window,
 * which drives the result negative and makes the invoice claim a credit the customer never had.
 */
export function calculateOpeningBalanceForPeriod(
  jobs: Job[],
  payments: Payment[],
  { customerId, periodStart, openingBalance = 0 }: PeriodOpeningBalanceInput
): number {
  if (!periodStart) return 0;

  const billedBefore = jobs
    .filter((job) => job.customerId === customerId && job.date < periodStart)
    .reduce((sum, job) => sum + getJobFinalBillValue(job), 0);

  const paidBefore =
    buildAllocatedCollectionTotals(jobs, payments, {
      from: '0001-01-01',
      to: previousDay(periodStart),
    }).get(customerId) || 0;

  return (Number(openingBalance) || 0) + billedBefore - paidBefore;
}

interface VoucherAllocation {
  /** Card settlements plus whatever vouchers could be applied, per job id. */
  paidByJobId: Map<number, number>;
  /** Every settled piece of money, tied to the job it cleared. */
  records: CollectionRecord[];
}

/**
 * Spreads voucher money over the jobs each voucher was recorded against — oldest first,
 * never beyond a job's own bill, and always on top of what the card already collected.
 *
 * Vouchers are applied one at a time in date order rather than pooled per scope, so each
 * resulting record keeps the mode and date of the voucher it came from. Pooling produced
 * the same per-job totals but lost that attribution, which is why the payment-mode strips
 * had to fall back to guessing from `job.paymentMode`.
 */
function allocateCollections(jobs: Job[], payments: Payment[]): VoucherAllocation {
  const paidByJobId = new Map<number, number>();
  const records: CollectionRecord[] = [];
  const jobsByCustomer = new Map<number, Job[]>();

  jobs.forEach((job) => {
    const capped = Math.max(0, Math.min(getJobFinalBillValue(job), getJobPaidAmount(job)));
    paidByJobId.set(job.id, capped);

    if (capped > 0) {
      records.push({
        customerId: job.customerId,
        jobId: job.id,
        creditDate: job.date,
        receivedDate: job.date,
        amount: capped,
        paymentMode: (job.paymentMode as Payment['paymentMode']) || 'Cash',
        source: 'Job Paid Entry',
        jobCardId: job.jobCardId || `LEGACY-${job.id}`,
      });
    }

    const list = jobsByCustomer.get(job.customerId);
    if (list) list.push(job);
    else jobsByCustomer.set(job.customerId, [job]);
  });

  jobsByCustomer.forEach((list) =>
    list.sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id)
  );

  const ordered = [...payments].sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);

  /** Applies `available` to the customer's jobs in `range`, oldest first; returns what is left. */
  const settleJobs = (
    payment: Payment,
    range: PeriodRange,
    available: number,
    advanceDate?: string
  ): number => {
    const total = Number(payment.amount) || 0;
    const candidates = (jobsByCustomer.get(payment.customerId) || []).filter(
      (job) => job.date >= range.from && job.date <= range.to
    );

    let remaining = available;
    for (const job of candidates) {
      if (remaining <= ALLOCATION_EPSILON) break;
      const currentPaid = paidByJobId.get(job.id) || 0;
      const due = getJobFinalBillValue(job) - currentPaid;
      if (due <= 0) continue;

      const applied = Math.min(due, remaining);
      paidByJobId.set(job.id, currentPaid + applied);
      remaining -= applied;

      records.push({
        customerId: payment.customerId,
        jobId: job.id,
        creditDate: advanceDate ?? job.date,
        receivedDate: payment.date,
        amount: applied,
        paymentMode: payment.paymentMode,
        breakdown: scaleBreakdown(payment.breakdown, applied / total),
        source: 'Payment Voucher',
        jobCardId: job.jobCardId || `LEGACY-${job.id}`,
        paymentId: payment.id,
        notes: payment.notes,
        ...(advanceDate && { fromAdvance: true }),
      });
    }
    return remaining;
  };

  const recordUnapplied = (payment: Payment, remaining: number, creditDate: string) => {
    // Genuine overpayment: credited once, at the end of its own scope, so the split
    // across periods still adds up to the money actually received.
    if (remaining > ALLOCATION_EPSILON) {
      records.push({
        customerId: payment.customerId,
        jobId: null,
        creditDate,
        receivedDate: payment.date,
        amount: remaining,
        paymentMode: payment.paymentMode,
        breakdown: scaleBreakdown(payment.breakdown, remaining / Number(payment.amount)),
        source: 'Payment Voucher',
        paymentId: payment.id,
        notes: payment.notes,
        ...(payment.isAdvance && { fromAdvance: true }),
      });
    }
  };

  const unusedAdvances: Array<{ payment: Payment; remaining: number }> = [];

  ordered.forEach((payment) => {
    const total = Number(payment.amount) || 0;
    if (total <= 0) return;

    const range = getPaymentJobAllocationRange(payment);
    const remaining = settleJobs(payment, range, total);
    if (payment.isAdvance) unusedAdvances.push({ payment, remaining });
    else recordUnapplied(payment, remaining, range.to);
  });

  unusedAdvances.forEach(({ payment, remaining }) => {
    const later = { from: payment.date, to: '9999-12-31' };
    recordUnapplied(payment, settleJobs(payment, later, remaining, payment.date), payment.date);
  });

  return { paidByJobId, records };
}

/** Advance money per customer that no job card has used yet. */
export function getUnusedAdvances(jobs: Job[], payments: Payment[]): Map<number, number> {
  const unused = new Map<number, number>();
  buildCollectionRecords(jobs, payments).forEach((record) => {
    if (!record.fromAdvance || record.jobId !== null) return;
    unused.set(record.customerId, (unused.get(record.customerId) || 0) + record.amount);
  });
  return unused;
}

export function calculateVoucherAwareJobOutstanding(
  jobs: Job[],
  payments: Payment[],
  customerId?: number
): JobOutstandingAmount[] {
  const scopedJobs = customerId
    ? jobs.filter((job) => job.customerId === customerId)
    : jobs;
  const scopedPayments = customerId
    ? payments.filter((payment) => payment.customerId === customerId)
    : payments;

  const { paidByJobId } = allocateCollections(scopedJobs, scopedPayments);

  return scopedJobs.map((job) => {
    const finalBill = getJobFinalBillValue(job);
    const paidAmount = Math.min(finalBill, paidByJobId.get(job.id) || 0);
    return {
      job,
      paidAmount,
      dueAmount: Math.max(0, finalBill - paidAmount),
    };
  });
}

/**
 * Returns the job list with paidAmount/paymentStatus resolved to what the payment
 * ledger actually says, rather than the raw job.paidAmount column.
 *
 * Recording a payment voucher no longer writes back to job.paidAmount, so the raw
 * column only holds card-level settlements. Any screen that reads paid/pending must
 * go through this — reading job.paidAmount directly makes voucher payments invisible.
 * Screens that *edit* the stored column (JobCardEditOverlay) must keep using raw jobs.
 */
export function resolveJobPayments(jobs: Job[], payments: Payment[]): Job[] {
  const resolved = calculateVoucherAwareJobOutstanding(jobs, payments);
  const paidByJobId = new Map(resolved.map((row) => [row.job.id, row.paidAmount]));

  return jobs.map((job) => {
    const paidAmount = paidByJobId.get(job.id) ?? getJobPaidAmount(job);
    if (paidAmount === getJobPaidAmount(job)) return job;
    return {
      ...job,
      paidAmount,
      paymentStatus: getPaymentStatusFromAmounts(paidAmount, getJobFinalBillValue(job)),
    };
  });
}

export function calculateCustomerBalanceAmounts(
  customers: Customer[],
  jobs: Job[],
  payments: Payment[],
  dateRange?: PeriodRange
): Map<number, CustomerBalanceAmounts> {
  const scopedJobs = dateRange
    ? jobs.filter((job) => job.date >= dateRange.from && job.date <= dateRange.to)
    : jobs;
  const scopedCollections = buildAllocatedCollectionTotals(jobs, payments, dateRange);

  const carriedOpening = new Map<number, number>();
  customers.forEach((customer) => {
    carriedOpening.set(customer.id, Number(customer.openingBalance) || 0);
  });

  if (dateRange) {
    // Carry forward what the customer was *billed*, not our share of it. Using
    // net + worker commission valued an agent-work job at the agent commission alone,
    // while the collection side capped at the full bill — so the two halves of the
    // balance disagreed and agent-work customers looked all but settled.
    const priorJobs = jobs.filter((job) => job.date < dateRange.from);
    priorJobs.forEach((job) => {
      const current = carriedOpening.get(job.customerId) || 0;
      carriedOpening.set(job.customerId, current + getJobFinalBillValue(job));
    });

    buildAllocatedCollectionTotals(jobs, payments, {
      from: '0001-01-01',
      to: previousDay(dateRange.from),
    }).forEach((amount, customerId) => {
      carriedOpening.set(customerId, (carriedOpening.get(customerId) || 0) - amount);
    });
  }

  const rows = new Map<number, CustomerBalanceAmounts>();
  customers.forEach((customer) => {
    const customerJobs = scopedJobs.filter((job) => job.customerId === customer.id);
    // ourIncome/commission are the P&L split; finalBill is the receivable. They only
    // coincide for SLW work — on agent work we bill the customer far more than we keep.
    const ourIncome = customerJobs.reduce((sum, job) => sum + getJobNetValue(job), 0);
    const commission = customerJobs.reduce((sum, job) => sum + getJobWorkerCommissionExpense(job), 0);
    const finalBill = customerJobs.reduce((sum, job) => sum + getJobFinalBillValue(job), 0);
    const paidAmount = scopedCollections.get(customer.id) || 0;
    const openingBalanceAmt = carriedOpening.get(customer.id) || 0;
    const advance = Number(customer.advanceBalance) || 0;
    // Not floored at zero: a customer who has overpaid is in credit, and flooring both
    // this and the carried opening broke period-to-period continuity.
    const balance = openingBalanceAmt + finalBill - paidAmount - advance;

    rows.set(customer.id, {
      customerId: customer.id,
      ourIncome,
      commission,
      finalBill,
      paidAmount,
      openingBalanceAmt,
      advance,
      balance,
    });
  });

  return rows;
}
