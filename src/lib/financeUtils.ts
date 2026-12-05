/**
 * Finance Reporting Utilities
 * Accounting-standard calculations for financial analysis
 */

import type { Job, Payment, Customer, CommissionPayment, CommissionWorker, Expense } from '@/types';
import { getJobFinalBillValue, getJobNetValue, getJobPaidAmount, getJobWorkerCommissionExpense, groupJobsByCard, isAgentWorkJob, getJobAgentSettlementPending, getJobAgentCommissionIncome, getJobAgentNetPayable, getJobAgentTdsAmount } from './jobUtils';
import { getLocalDateString } from './dateUtils';
import { getCardIdFromPaymentNotes } from './paymentAttribution';
import {
  buildCollectionRecords,
  calculateVoucherAwareJobOutstanding,
  resolveJobPayments,
  type CollectionRecord,
} from './customerBalanceUtils';

// ============================================================================
// ACCOUNTING STANDARD TYPES
// ============================================================================

/**
 * A period's P&L. The figures reconcile in one direction:
 *
 *   grossProfit = totalRevenue - commissionExpense - agentPayout - agentTds
 *   netProfit   = grossProfit - totalExpenses
 *
 * `agentPayout` and `agentTds` exist to close that first line. On agent work SLW bills the
 * customer the full job amount but keeps only the commission, so without those two
 * deductions revenue minus commission overstated profit by everything owed back to the
 * agent — and the owner's monthly report showed three numbers that could not be reconciled.
 */
export interface RevenueMetrics {
  totalRevenue: number;      // Gross billed to customers (amount + commission)
  commissionExpense: number; // Commission owed to our own workers
  agentPayout: number;       // Owed back to the agent on agent work — never our money
  agentTds: number;          // Withheld on agent work for remittance — never our money
  grossProfit: number;       // What SLW keeps, before operating expenses
  totalExpenses: number;     // Sum of operational expenses in period
  netProfit: number;         // grossProfit - totalExpenses
  jobCount: number;          // Number of unique jobs/cards
}

export function sumExpenses(expenses: Expense[], filterByDate?: { from: string; to: string }): number {
  const filtered = filterByDate
    ? expenses.filter((e) => e.date >= filterByDate.from && e.date <= filterByDate.to)
    : expenses;
  return filtered.reduce((sum, e) => sum + (Number(e.amount) || 0), 0);
}

export interface PaymentMetrics {
  totalReceived: number;           // Total cash collected
  totalOutstanding: number;        // Total still to be collected
  collectionRate: number;          // % of revenue collected
  averagePaymentDays: number;      // Days from job creation to payment
}

export interface CommissionMetrics {
  commissionDue: number;      // Total commission from completed jobs
  commissionPaid: number;     // Total commission already paid
  /**
   * commissionDue - commissionPaid. Deliberately signed: paying a worker this month for
   * last month's work leaves a genuine prepayment, and clamping it to zero made the
   * headline disagree with the worker table sitting directly beneath it.
   */
  commissionOutstanding: number;
  /**
   * Commission on jobs with no worker tagged. Not attributable to anyone, so it never
   * reaches the per-worker table — reported here so the two figures reconcile.
   */
  commissionUnassigned: number;
}

export interface WorkerCommissionSummary {
  workerId: number;
  workerName: string;
  customerId: number;
  totalDue: number;           // Sum of tagged commission amounts for this worker
  totalPaid: number;          // Sum of commission payments to this worker
  outstanding: number;        // totalDue - totalPaid
}

export interface CustomerFinancials {
  customerId: number;
  customerName: string;
  totalRevenue: number;
  commissionExpense: number;
  grossProfit: number;
  totalReceived: number;
  totalOutstanding: number;
  jobCount: number;
  paymentRate: number; // % collected
  daysOutstanding: number; // Avg days to collect
}

export interface PaymentMethodBreakdown {
  method: 'Cash' | 'UPI' | 'Bank' | 'Cheque';
  amount: number;
  percentage: number;
  count: number;
}

type DirectPaymentMethod = PaymentMethodBreakdown['method'];

function isDirectPaymentMethod(value: unknown): value is DirectPaymentMethod {
  return value === 'Cash' || value === 'UPI' || value === 'Bank' || value === 'Cheque';
}

export interface AgeingBucket {
  range: string; // "0-7 days", "7-14 days", etc.
  amount: number;
  percentage: number;
  jobCount: number;
  customerCount: number;
}

export interface CustomerAgeingRow {
  customerId: number;
  customerName: string;
  current: number;
  band1: number;
  band2: number;
  band3: number;
  band4: number;
  total: number;
  oldestInvoiceDays: number;
}

// ============================================================================
// REVENUE & PROFIT CALCULATIONS
// ============================================================================

export function calculateRevenueMetrics(
  jobs: Job[],
  expenses: Expense[],
  filterByDate?: { from: string; to: string }
): RevenueMetrics {
  const filtered = filterByDate
    ? jobs.filter((j) => j.date >= filterByDate.from && j.date <= filterByDate.to)
    : jobs;

  const totalRevenue = filtered.reduce((sum, job) => sum + getJobFinalBillValue(job), 0);
  const commissionExpense = filtered.reduce(
    (sum, job) => sum + getJobWorkerCommissionExpense(job),
    0
  );
  // Gross profit = SLW net income + agent commission only (TDS excluded — it's a pass-through tax)
  const grossProfit = filtered.reduce((sum, job) => {
    if (isAgentWorkJob(job)) return sum + getJobAgentCommissionIncome(job);
    return sum + (Number(job.amount) || 0);
  }, 0);
  const agentPayout = filtered.reduce((sum, job) => sum + getJobAgentNetPayable(job), 0);
  const agentTds = filtered.reduce((sum, job) => sum + getJobAgentTdsAmount(job), 0);
  const totalExpenses = sumExpenses(expenses, filterByDate);

  return {
    totalRevenue,
    commissionExpense,
    agentPayout,
    agentTds,
    grossProfit,
    totalExpenses,
    netProfit: grossProfit - totalExpenses,
    jobCount: groupJobsByCard(filtered).length,
  };
}

// ============================================================================
// PAYMENT & COLLECTION CALCULATIONS
// ============================================================================

type CollectionEvent = {
  customerId: number;
  date: string;
  amount: number;
  paymentMode: Payment['paymentMode'];
  breakdown?: Payment['breakdown'];
  notes?: string;
  source: 'Payment Voucher' | 'Job Paid Entry';
  jobCardId?: string;
};

/**
 * Which date a collection is filed under.
 *
 * `credit` — the date of the work the money settles. Use this whenever the figure sits
 * next to revenue, because `outstanding = revenue - received` is only coherent when both
 * sides are measured over the same work.
 *
 * `received` — the day the cash physically arrived. Use this only for cash-flow reporting.
 *
 * Filing collections by `received` next to revenue by job date is what let a voucher
 * scoped to May report June as 167% collected.
 */
export type CollectionBasis = 'credit' | 'received';

export function buildCollectionEvents(
  jobs: Job[],
  payments: Payment[],
  filterByDate?: { from: string; to: string },
  basis: CollectionBasis = 'credit'
): CollectionEvent[] {
  return buildCollectionRecords(jobs, payments)
    .map((record) => ({
      customerId: record.customerId,
      date: basis === 'credit' ? record.creditDate : record.receivedDate,
      amount: record.amount,
      paymentMode: record.paymentMode,
      breakdown: record.breakdown,
      notes: record.notes,
      source: record.source,
      jobCardId: record.jobCardId ?? getCardIdFromPaymentNotes(record.notes),
    }))
    .filter(
      (event) =>
        event.amount > 0 &&
        (!filterByDate || (event.date >= filterByDate.from && event.date <= filterByDate.to))
    );
}

export function calculatePaymentMetrics(
  jobs: Job[],
  payments: Payment[],
  filterByDate?: { from: string; to: string }
): PaymentMetrics {
  const filtered = filterByDate
    ? jobs.filter((j) => j.date >= filterByDate.from && j.date <= filterByDate.to)
    : jobs;

  const totalRevenue = filtered.reduce((sum, job) => sum + getJobFinalBillValue(job), 0);

  // Collections are credited to the work they settle, so this is the money brought in by
  // the same jobs that produced totalRevenue. Filing them by the day cash arrived instead
  // let a voucher scoped to May report June as 167% collected with nothing outstanding.
  const records = buildCollectionRecords(jobs, payments).filter(
    (record) =>
      !filterByDate ||
      (record.creditDate >= filterByDate.from && record.creditDate <= filterByDate.to)
  );
  const totalReceived = records.reduce((sum, record) => sum + record.amount, 0);
  const totalOutstanding = Math.max(0, totalRevenue - totalReceived);

  // Days to collect, weighted by rupee: every allocated receipt knows both the date of the
  // work and the day the cash landed. The old pass only matched vouchers whose notes carried
  // a "From JobCard X" tag, so it averaged card settlements and almost nothing else.
  const jobDateById = new Map(jobs.map((job) => [job.id, job.date]));
  let weightedDays = 0;
  let weightedAmount = 0;
  records.forEach((record) => {
    if (record.jobId === null) return;
    const jobDate = jobDateById.get(record.jobId);
    if (!jobDate) return;
    const days = Math.max(
      0,
      Math.round(
        (new Date(`${record.receivedDate}T00:00:00`).getTime() -
          new Date(`${jobDate}T00:00:00`).getTime()) /
          86400000
      )
    );
    weightedDays += days * record.amount;
    weightedAmount += record.amount;
  });

  return {
    totalReceived,
    totalOutstanding,
    collectionRate: totalRevenue > 0 ? (totalReceived / totalRevenue) * 100 : 0,
    averagePaymentDays: weightedAmount > 0 ? Math.round(weightedDays / weightedAmount) : 0,
  };
}

// ============================================================================
// COMMISSION CALCULATIONS
// ============================================================================

export function calculateCommissionMetrics(
  jobs: Job[],
  commissionPayments: CommissionPayment[],
  filterByDate?: { from: string; to: string },
  workers: CommissionWorker[] = []
): CommissionMetrics {
  const filtered = filterByDate
    ? jobs.filter((j) => j.date >= filterByDate.from && j.date <= filterByDate.to)
    : jobs;

  const commissionDue = filtered.reduce((sum, job) => sum + getJobWorkerCommissionExpense(job), 0);

  // Agent payouts are cash paid to an agent on agent work, not worker commission.
  const workerPayments = commissionPayments.filter((p) => p.paymentType !== 'agent');
  const paymentsInRange = filterByDate
    ? workerPayments.filter((p) => p.date >= filterByDate.from && p.date <= filterByDate.to)
    : workerPayments;

  const commissionPaid = paymentsInRange.reduce((sum, p) => sum + (Number(p.amount) || 0), 0);

  const commissionUnassigned = filtered.reduce((sum, job) => {
    const commission = getJobWorkerCommissionExpense(job);
    if (commission <= 0) return sum;
    return resolveTaggedWorkerId(job, workers) === null ? sum + commission : sum;
  }, 0);

  return {
    commissionDue,
    commissionPaid,
    commissionOutstanding: commissionDue - commissionPaid,
    commissionUnassigned,
  };
}

/**
 * The worker a job's commission belongs to, by id or by name within the same customer.
 * `null` when nothing matches — that commission is owed to someone, but the data does not
 * say who, so it cannot appear in a per-worker table.
 */
function resolveTaggedWorkerId(job: Job, workers: CommissionWorker[]): number | null {
  if (typeof job.commissionWorkerId === 'number') return job.commissionWorkerId;

  const workerName = job.commissionWorkerName?.trim() || '';
  if (!workerName) return null;

  const match = workers.find(
    (worker) =>
      worker.customerId === job.customerId &&
      worker.name.toLowerCase() === workerName.toLowerCase()
  );
  return match ? match.id : null;
}

export function calculateWorkerCommissionSummary(
  jobs: Job[],
  commissionPayments: CommissionPayment[],
  workers: CommissionWorker[],
  filterByDate?: { from: string; to: string }
): WorkerCommissionSummary[] {
  const filteredJobs = filterByDate
    ? jobs.filter((j) => j.date >= filterByDate.from && j.date <= filterByDate.to)
    : jobs;
  const filteredPayments = filterByDate
    ? commissionPayments.filter((p) => p.date >= filterByDate.from && p.date <= filterByDate.to)
    : commissionPayments;

  const summaryMap = new Map<number, WorkerCommissionSummary>();
  const workerById = new Map<number, CommissionWorker>();
  workers.forEach((worker) => workerById.set(worker.id, worker));

  // Initialize summaries for all workers
  workers.forEach((worker) => {
    summaryMap.set(worker.id, {
      workerId: worker.id,
      workerName: worker.name,
      customerId: worker.customerId,
      totalDue: 0,
      totalPaid: 0,
      outstanding: 0,
    });
  });

  // Calculate total due from tagged commission worker on each job line
  filteredJobs.forEach((job) => {
    const commission = getJobWorkerCommissionExpense(job);
    if (commission <= 0) {
      return;
    }

    const workerName = job.commissionWorkerName?.trim() || '';
    const workerId = resolveTaggedWorkerId(job, workers);

    // Untagged commission is real money owed, but to nobody this table can name.
    // calculateCommissionMetrics reports it as `commissionUnassigned` so the headline
    // and this table reconcile instead of silently differing.
    if (workerId === null) {
      return;
    }

    if (!summaryMap.has(workerId)) {
      const knownWorker = workerById.get(workerId);
      summaryMap.set(workerId, {
        workerId,
        workerName: knownWorker?.name || workerName || `Worker #${workerId}`,
        customerId: knownWorker?.customerId || job.customerId,
        totalDue: 0,
        totalPaid: 0,
        outstanding: 0,
      });
    }

    const summary = summaryMap.get(workerId);
    if (summary) {
      summary.totalDue += commission;
    }
  });

  // Calculate total paid from commission payments (skip agent payment records)
  filteredPayments.filter(p => !p.paymentType || p.paymentType === 'worker').forEach((payment) => {
    if (!summaryMap.has(payment.workerId)) {
      const knownWorker = workerById.get(payment.workerId);
      summaryMap.set(payment.workerId, {
        workerId: payment.workerId,
        workerName: knownWorker?.name || payment.workerName,
        customerId: knownWorker?.customerId || payment.customerId,
        totalDue: 0,
        totalPaid: 0,
        outstanding: 0,
      });
    }

    const paymentSummary = summaryMap.get(payment.workerId);
    if (paymentSummary) {
      paymentSummary.totalPaid += Number(payment.amount) || 0;
    }
  });

  // Calculate outstanding for each worker
  summaryMap.forEach((summary) => {
    summary.outstanding = summary.totalDue - summary.totalPaid;
  });

  return Array.from(summaryMap.values()).sort((a, b) => b.outstanding - a.outstanding);
}

// ============================================================================
// CUSTOMER-WISE ANALYSIS
// ============================================================================

export function calculateCustomerFinancials(
  jobs: Job[],
  payments: Payment[],
  customers: Customer[],
  filterByDate?: { from: string; to: string }
): CustomerFinancials[] {
  const filteredJobs = filterByDate
    ? jobs.filter((j) => j.date >= filterByDate.from && j.date <= filterByDate.to)
    : jobs;

  const customerMap = new Map<number, CustomerFinancials>();
  const customerCardSets = new Map<number, Set<string>>();

  // Process jobs
  filteredJobs.forEach((job) => {
    const existing = customerMap.get(job.customerId) || {
      customerId: job.customerId,
      customerName: customers.find((c) => c.id === job.customerId)?.name || 'Unknown',
      totalRevenue: 0,
      commissionExpense: 0,
      grossProfit: 0,
      totalReceived: 0, // resolved after comparing jobs vs vouchers to avoid double counting
      totalOutstanding: 0,
      jobCount: 0,
      paymentRate: 0,
      daysOutstanding: 0,
    };

    const finalBill = getJobFinalBillValue(job);
    const commission = getJobWorkerCommissionExpense(job);

    existing.totalRevenue += finalBill;
    existing.commissionExpense += commission;
    existing.grossProfit += getJobNetValue(job);

    const cardId = job.jobCardId || `LEGACY-${job.id}`;
    const cardSet = customerCardSets.get(job.customerId) || new Set<string>();
    cardSet.add(cardId);
    customerCardSets.set(job.customerId, cardSet);

    customerMap.set(job.customerId, existing);
  });

  const receivedByCustomer = new Map<number, number>();
  buildCollectionEvents(jobs, payments, filterByDate).forEach((e) => {
    receivedByCustomer.set(e.customerId, (receivedByCustomer.get(e.customerId) || 0) + (e.amount || 0));
  });

  // Calculate derived metrics
  const results: CustomerFinancials[] = [];
  customerMap.forEach((customer) => {
    customer.totalReceived = receivedByCustomer.get(customer.customerId) || 0;
    customer.totalOutstanding = Math.max(0, customer.totalRevenue - customer.totalReceived);
    customer.paymentRate =
      customer.totalRevenue > 0 ? (customer.totalReceived / customer.totalRevenue) * 100 : 0;
    customer.jobCount = customerCardSets.get(customer.customerId)?.size || 0;
    results.push(customer);
  });

  return results.sort((a, b) => b.totalOutstanding - a.totalOutstanding);
}

// ============================================================================
// PAYMENT METHOD ANALYSIS
// ============================================================================

export function calculatePaymentMethodBreakdown(
  payments: Payment[],
  filterByDate?: { from: string; to: string }
): PaymentMethodBreakdown[] {
  const filtered = filterByDate
    ? payments.filter((p) => p.date >= filterByDate.from && p.date <= filterByDate.to)
    : payments;

  const breakdown = new Map<string, { amount: number; count: number }>();
  const methods: Array<'Cash' | 'UPI' | 'Bank' | 'Cheque'> = ['Cash', 'UPI', 'Bank', 'Cheque'];

  methods.forEach((method) => {
    breakdown.set(method, { amount: 0, count: 0 });
  });

  filtered.forEach((payment) => {
    if (payment.paymentMode === 'Mixed' && payment.breakdown) {
      // Handle mixed payments
      if (payment.breakdown.cash) {
        const method = breakdown.get('Cash')!;
        method.amount += payment.breakdown.cash;
        method.count += 1;
      }
      if (payment.breakdown.upi) {
        const method = breakdown.get('UPI')!;
        method.amount += payment.breakdown.upi;
        method.count += 1;
      }
      if (payment.breakdown.bank) {
        const method = breakdown.get('Bank')!;
        method.amount += payment.breakdown.bank;
        method.count += 1;
      }
      if (payment.breakdown.cheque) {
        const method = breakdown.get('Cheque')!;
        method.amount += payment.breakdown.cheque;
        method.count += 1;
      }
    } else if (isDirectPaymentMethod(payment.paymentMode)) {
      const existing = breakdown.get(payment.paymentMode)!;
      existing.amount += Number(payment.amount) || 0;
      existing.count += 1;
    }
  });

  const totalAmount = Array.from(breakdown.values()).reduce((sum, v) => sum + v.amount, 0);

  return methods
    .map((method) => {
      const data = breakdown.get(method)!;
      return {
        method,
        amount: data.amount,
        percentage: totalAmount > 0 ? (data.amount / totalAmount) * 100 : 0,
        count: data.count,
      };
    })
    .filter((item) => item.amount > 0)
    .sort((a, b) => b.amount - a.amount);
}

export interface PaymentModeTotals {
  cash: number;
  upi: number;
  bank: number;
  cheque: number;
}

/**
 * Splits collected money by how it actually arrived.
 *
 * Reads the mode off each collection record rather than off `job.paymentMode`. The job
 * column describes how a card was settled, so screens that used it reported a UPI voucher
 * as Cash whenever the card row said Cash — and dropped the money entirely when the column
 * was empty, leaving the mode strip short of the Received figure printed beside it.
 */
export function splitCollectionsByMode(records: CollectionRecord[]): PaymentModeTotals {
  const totals: PaymentModeTotals = { cash: 0, upi: 0, bank: 0, cheque: 0 };

  records.forEach((record) => {
    if (record.paymentMode === 'Mixed' && record.breakdown) {
      totals.cash += record.breakdown.cash || 0;
      totals.upi += record.breakdown.upi || 0;
      totals.bank += record.breakdown.bank || 0;
      totals.cheque += record.breakdown.cheque || 0;
      return;
    }

    if (record.paymentMode === 'UPI') totals.upi += record.amount;
    else if (record.paymentMode === 'Bank') totals.bank += record.amount;
    else if (record.paymentMode === 'Cheque') totals.cheque += record.amount;
    else totals.cash += record.amount;
  });

  return totals;
}

export function calculateCollectionMethodBreakdown(
  jobs: Job[],
  payments: Payment[],
  filterByDate?: { from: string; to: string }
): PaymentMethodBreakdown[] {
  const events = buildCollectionEvents(jobs, payments, filterByDate);

  const breakdown = new Map<string, { amount: number; count: number }>();
  const methods: Array<'Cash' | 'UPI' | 'Bank' | 'Cheque'> = ['Cash', 'UPI', 'Bank', 'Cheque'];

  methods.forEach((method) => {
    breakdown.set(method, { amount: 0, count: 0 });
  });

  events.forEach((entry) => {
    if (entry.paymentMode === 'Mixed' && entry.breakdown) {
      if (entry.breakdown.cash) {
        const method = breakdown.get('Cash')!;
        method.amount += entry.breakdown.cash;
        method.count += 1;
      }
      if (entry.breakdown.upi) {
        const method = breakdown.get('UPI')!;
        method.amount += entry.breakdown.upi;
        method.count += 1;
      }
      if (entry.breakdown.bank) {
        const method = breakdown.get('Bank')!;
        method.amount += entry.breakdown.bank;
        method.count += 1;
      }
      if (entry.breakdown.cheque) {
        const method = breakdown.get('Cheque')!;
        method.amount += entry.breakdown.cheque;
        method.count += 1;
      }
      return;
    }

    if (isDirectPaymentMethod(entry.paymentMode)) {
      const existing = breakdown.get(entry.paymentMode)!;
      existing.amount += entry.amount || 0;
      existing.count += 1;
    }
  });

  const totalAmount = Array.from(breakdown.values()).reduce((sum, v) => sum + v.amount, 0);

  return methods
    .map((method) => {
      const data = breakdown.get(method)!;
      return {
        method,
        amount: data.amount,
        percentage: totalAmount > 0 ? (data.amount / totalAmount) * 100 : 0,
        count: data.count,
      };
    })
    .filter((item) => item.amount > 0)
    .sort((a, b) => b.amount - a.amount);
}

// ============================================================================
// OUTSTANDING BALANCE AGEING
// ============================================================================

/**
 * Ages each job by what the payment ledger actually allocated to it.
 *
 * The old FIFO pass consumed a customer's whole receipts total oldest-bill-first, which
 * ignored payment scope entirely: a voucher explicitly recorded against August work would
 * silently retire a January bill, moving debt out of the 90+ band and inventing fresh debt
 * in its place. The total came out right and the ageing — the entire point of the report —
 * came out wrong, and it contradicted the drill-down modal, which was already scope-aware.
 */
function getAgeInDays(date: string, today: Date): number {
  return Math.max(0, Math.floor((today.getTime() - new Date(`${date}T00:00:00`).getTime()) / 86400000));
}

function getAgeBandIndex(days: number): number {
  if (days <= 7) return 0;
  if (days <= 30) return 1;
  if (days <= 60) return 2;
  if (days <= 90) return 3;
  return 4;
}

export function calculateOutstandingAgeing(
  jobs: Job[],
  payments: Payment[],
  customers: Customer[] = []
): AgeingBucket[] {
  const today = new Date();
  const buckets: AgeingBucket[] = [
    { range: '0-7 days',   amount: 0, percentage: 0, jobCount: 0, customerCount: 0 },
    { range: '8-30 days',  amount: 0, percentage: 0, jobCount: 0, customerCount: 0 },
    { range: '31-60 days', amount: 0, percentage: 0, jobCount: 0, customerCount: 0 },
    { range: '61-90 days', amount: 0, percentage: 0, jobCount: 0, customerCount: 0 },
    { range: '90+ days',   amount: 0, percentage: 0, jobCount: 0, customerCount: 0 },
  ];

  const customerBuckets = new Map<number, Set<number>>();
  const noteBand = (customerId: number, index: number, amount: number, isJob: boolean) => {
    buckets[index].amount += amount;
    if (isJob) buckets[index].jobCount += 1;
    const seen = customerBuckets.get(customerId) ?? new Set<number>();
    seen.add(index);
    customerBuckets.set(customerId, seen);
  };

  calculateVoucherAwareJobOutstanding(jobs, payments).forEach(({ job, dueAmount }) => {
    if (dueAmount <= 0) return;
    noteBand(job.customerId, getAgeBandIndex(getAgeInDays(job.date, today)), dueAmount, true);
  });

  // Brought-forward balances predate every recorded job, so they age into the oldest band.
  // Unapplied advances are a credit against the oldest debt, mirroring how receipts settle.
  applyCarriedPositions(customers, (customerId, opening, advance) => {
    if (opening > 0) noteBand(customerId, 4, opening, false);
    if (advance > 0) {
      let credit = advance;
      for (let index = 4; index >= 0 && credit > 0; index--) {
        const applied = Math.min(credit, buckets[index].amount);
        buckets[index].amount -= applied;
        credit -= applied;
      }
    }
  });

  const totalOutstanding = buckets.reduce((sum, b) => sum + b.amount, 0);
  buckets.forEach((bucket, index) => {
    bucket.percentage = totalOutstanding > 0 ? (bucket.amount / totalOutstanding) * 100 : 0;
    bucket.customerCount = Array.from(customerBuckets.values()).filter((seen) =>
      seen.has(index)
    ).length;
  });

  return buckets.filter((b) => b.amount > 0);
}

/** Runs `visit` for every customer carrying an opening balance or an unapplied advance. */
function applyCarriedPositions(
  customers: Customer[],
  visit: (customerId: number, openingBalance: number, advance: number) => void
): void {
  customers.forEach((customer) => {
    const opening = Number(customer.openingBalance) || 0;
    const advance = Number(customer.advanceBalance) || 0;
    if (opening === 0 && advance === 0) return;
    visit(customer.id, opening, advance);
  });
}

export function calculateCustomerAgeing(
  jobs: Job[],
  payments: Payment[],
  customers: Customer[]
): CustomerAgeingRow[] {
  const today = new Date();
  const rows = new Map<number, CustomerAgeingRow>();
  const BANDS = ['current', 'band1', 'band2', 'band3', 'band4'] as const;

  const rowFor = (customerId: number): CustomerAgeingRow => {
    const existing = rows.get(customerId);
    if (existing) return existing;
    const created: CustomerAgeingRow = {
      customerId,
      customerName: customers.find((c) => c.id === customerId)?.name || 'Unknown',
      current: 0,
      band1: 0,
      band2: 0,
      band3: 0,
      band4: 0,
      total: 0,
      oldestInvoiceDays: 0,
    };
    rows.set(customerId, created);
    return created;
  };

  calculateVoucherAwareJobOutstanding(jobs, payments).forEach(({ job, dueAmount }) => {
    if (dueAmount <= 0) return;
    const row = rowFor(job.customerId);
    const days = getAgeInDays(job.date, today);
    row[BANDS[getAgeBandIndex(days)]] += dueAmount;
    row.oldestInvoiceDays = Math.max(row.oldestInvoiceDays, days);
  });

  applyCarriedPositions(customers, (customerId, opening, advance) => {
    const row = rowFor(customerId);
    if (opening > 0) row.band4 += opening;
    if (advance > 0) {
      let credit = advance;
      for (let index = BANDS.length - 1; index >= 0 && credit > 0; index--) {
        const applied = Math.min(credit, row[BANDS[index]]);
        row[BANDS[index]] -= applied;
        credit -= applied;
      }
    }
  });

  rows.forEach((row) => {
    row.total = BANDS.reduce((sum, band) => sum + row[band], 0);
  });

  return Array.from(rows.values())
    .filter((row) => row.total > 0)
    .sort((a, b) => b.total - a.total);
}

// ============================================================================
// TEN-DAY PERIOD ANALYSIS
// ============================================================================

export interface TenDayDayData {
  date: string;
  dayNum: number;
  revenue: number;
  commission: number;
  slwNetProfit: number;
  agentNetProfit: number;   // agent commission income only (TDS excluded)
  agentTds: number;         // TDS collected — pass-through, not SLW income
  agentSettlementPending: number;
  expenses: number;
  netProfit: number;        // slwNetProfit + agentNetProfit - expenses
  cards: number;
}

export interface TenDaySet {
  setNumber: 1 | 2 | 3;
  label: string;
  fromDate: string;
  toDate: string;
  days: TenDayDayData[];
  totalRevenue: number;
  totalCommission: number;
  totalSlwNetProfit: number;
  totalAgentNetProfit: number;  // commission only
  totalAgentTds: number;
  totalAgentSettlementPending: number;
  totalExpenses: number;
  totalNetProfit: number;       // totalSlwNetProfit + totalAgentNetProfit - totalExpenses
  totalCards: number;
}

function toCanonicalLocalDate(dateValue: string | null | undefined): string | null {
  const raw = String(dateValue || '').trim();
  if (!raw) return null;

  const ymd = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(raw);
  if (ymd) {
    const year = ymd[1];
    const month = String(Number(ymd[2])).padStart(2, '0');
    const day = String(Number(ymd[3])).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  const dmy = /^(\d{1,2})-(\d{1,2})-(\d{4})/.exec(raw);
  if (dmy) {
    const day = String(Number(dmy[1])).padStart(2, '0');
    const month = String(Number(dmy[2])).padStart(2, '0');
    const year = dmy[3];
    return `${year}-${month}-${day}`;
  }

  return null;
}

export function calculateTenDayBreakdown(
  jobs: Job[],
  expenses: Expense[],
  year: number,
  month: number  // 1-indexed: 1=Jan, 12=Dec
): TenDaySet[] {
  const daysInMonth = new Date(year, month, 0).getDate();
  const MONTH_NAMES = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  const monthName = MONTH_NAMES[month - 1];
  const monthStr = `${year}-${String(month).padStart(2, '0')}`;
  const jobsByDate = new Map<string, Job[]>();
  const expensesByDate = new Map<string, number>();

  jobs.forEach((job) => {
    const normalized = toCanonicalLocalDate(job.date);
    if (!normalized || !normalized.startsWith(monthStr)) return;
    if (!jobsByDate.has(normalized)) jobsByDate.set(normalized, []);
    jobsByDate.get(normalized)!.push(job);
  });

  expenses.forEach((expense) => {
    const normalized = toCanonicalLocalDate(expense.date);
    if (!normalized || !normalized.startsWith(monthStr)) return;
    expensesByDate.set(normalized, (expensesByDate.get(normalized) || 0) + (Number(expense.amount) || 0));
  });

  const sets: Array<{ setNumber: 1 | 2 | 3; from: number; to: number }> = [
    { setNumber: 1, from: 1,  to: 10 },
    { setNumber: 2, from: 11, to: 20 },
    { setNumber: 3, from: 21, to: daysInMonth },
  ];

  return sets.map(({ setNumber, from, to }) => {
    const fromDate = `${monthStr}-${String(from).padStart(2, '0')}`;
    const toDate   = `${monthStr}-${String(to).padStart(2, '0')}`;
    const label    = `Set ${setNumber} - ${monthName} ${from}-${to}`;

    const days: TenDayDayData[] = [];
    for (let d = from; d <= to; d++) {
      const dateStr = `${monthStr}-${String(d).padStart(2, '0')}`;
      const dayJobs = jobsByDate.get(dateStr) || [];
      const slwNetProfit   = dayJobs.filter(j => !isAgentWorkJob(j)).reduce((s, j) => s + getJobNetValue(j), 0);
      const agentNetProfit = dayJobs.filter(j =>  isAgentWorkJob(j)).reduce((s, j) => s + getJobAgentCommissionIncome(j), 0);
      const agentTds       = dayJobs.filter(j =>  isAgentWorkJob(j)).reduce((s, j) => s + getJobAgentTdsAmount(j), 0);
      const agentSettlementPending = dayJobs.reduce((s, j) => s + getJobAgentSettlementPending(j), 0);
      const dayExpenses    = expensesByDate.get(dateStr) || 0;
      days.push({
        date: dateStr,
        dayNum: d,
        revenue:    dayJobs.reduce((s, j) => s + getJobFinalBillValue(j), 0),
        commission: dayJobs.reduce((s, j) => s + getJobWorkerCommissionExpense(j), 0),
        slwNetProfit,
        agentNetProfit,
        agentTds,
        agentSettlementPending,
        expenses:   dayExpenses,
        netProfit:  slwNetProfit + agentNetProfit - dayExpenses,
        cards:      groupJobsByCard(dayJobs).length,
      });
    }

    return {
      setNumber,
      label,
      fromDate,
      toDate,
      days,
      totalRevenue:              days.reduce((s, d) => s + d.revenue, 0),
      totalCommission:           days.reduce((s, d) => s + d.commission, 0),
      totalSlwNetProfit:         days.reduce((s, d) => s + d.slwNetProfit, 0),
      totalAgentNetProfit:       days.reduce((s, d) => s + d.agentNetProfit, 0),
      totalAgentTds:             days.reduce((s, d) => s + d.agentTds, 0),
      totalAgentSettlementPending: days.reduce((s, d) => s + d.agentSettlementPending, 0),
      totalExpenses:             days.reduce((s, d) => s + d.expenses, 0),
      totalNetProfit:            days.reduce((s, d) => s + d.netProfit, 0),
      totalCards:                days.reduce((s, d) => s + d.cards, 0),
    };
  });
}

// ============================================================================
// CASH FLOW ANALYSIS
// ============================================================================

export interface DailyCashFlow {
  date: string;
  revenue: number;
  commission: number;
  netIncome: number;
  expenses: number;
  netProfit: number;
  received: number;
  outstanding: number;
}

export function calculateDailyCashFlow(
  jobs: Job[],
  payments: Payment[],
  expenses: Expense[],
  days: number = 30
): DailyCashFlow[] {
  const today = new Date();
  const todayStr = getLocalDateString(today);
  const cashFlows: Map<string, DailyCashFlow> = new Map();

  // Initialize all days
  for (let i = 0; i < days; i++) {
    const date = new Date(today);
    date.setDate(date.getDate() - i);
    const dateStr = getLocalDateString(date);

    cashFlows.set(dateStr, {
      date: dateStr,
      revenue: 0,
      commission: 0,
      netIncome: 0,
      expenses: 0,
      netProfit: 0,
      received: 0,
      outstanding: 0,
    });
  }

  // Add job revenues and commissions. Outstanding needs the full ledger, not the
  // raw job.paidAmount column, or voucher-settled jobs still read as unpaid.
  resolveJobPayments(jobs, payments).forEach((job) => {
    const flow = cashFlows.get(job.date);
    if (flow) {
      flow.revenue += getJobFinalBillValue(job);
      flow.commission += getJobWorkerCommissionExpense(job);
      flow.netIncome += getJobNetValue(job);
      flow.outstanding += Math.max(0, getJobFinalBillValue(job) - (getJobPaidAmount(job) || 0));
    }
  });

  // Add expenses per day
  expenses.forEach((expense) => {
    const flow = cashFlows.get(expense.date);
    if (flow) {
      flow.expenses += Number(expense.amount) || 0;
    }
  });

  // Compute net profit = net income - expenses for each day
  cashFlows.forEach((flow) => {
    flow.netProfit = flow.netIncome - flow.expenses;
  });

  // Add receipts (vouchers + job-paid entries) for the window
  // Cash flow asks when money came through the door, so this is the one report that
  // files collections by the day they were received rather than the work they settle.
  const fromStr = Array.from(cashFlows.keys()).sort()[0] || todayStr;
  const events = buildCollectionEvents(jobs, payments, { from: fromStr, to: todayStr }, 'received');
  events.forEach((entry) => {
    const flow = cashFlows.get(entry.date);
    if (flow) {
      flow.received += entry.amount || 0;
    }
  });

  return Array.from(cashFlows.values())
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, days);
}
