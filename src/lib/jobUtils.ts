/**
 * Job Utility Functions
 * Ported from src/js/data.js and src/js/dashboard.js
 */

import type { Job, Customer, JobGroup, JobSummary } from '@/types';
import { isMahalingamCustomerLabel } from '@/constants/customers';

export type PaymentStatus = 'Paid' | 'Pending' | 'Partially Paid';

export function isMahalingamCustomer(customer?: Customer | null): boolean {
  if (!customer) return false;
  return isMahalingamCustomerLabel(customer.shortCode, customer.name);
}

/**
 * Check if a customer requires DC (Delivery Challan) fields
 */
export function isDcApplicableCustomer(customer?: Customer | null): boolean {
  return customer?.requiresDc === true || isMahalingamCustomer(customer);
}

/**
 * Check if a customer has commission to pay workers
 */
export function isCommissionApplicableCustomer(customer?: Customer | null): boolean {
  return customer?.hasCommission === true;
}

/**
 * Get work mode for job (Workshop or Spot)
 */
export function getJobWorkMode(job: Job): string {
  return job.workMode || (job.isSpotWork ? 'Spot' : 'Workshop');
}

/**
 * Get unique group key for job (card-based or legacy)
 */
export function getJobGroupKey(job: Job): string {
  if (job.jobCardId) {
    return `card:${job.jobCardId}`;
  }
  return `legacy:${job.id}`;
}

/**
 * Get work name for job
 */
export function getJobWorkName(job: Job): string {
  return job.workName || job.workTypeName || '';
}

/**
 * Get final bill value for a job line.
 * Business rule: Final Bill = Amount + worker Commission (agent work bills the amount alone).
 */
export function getJobFinalBillValue(job: Job): number {
  // Agent work bills the amount alone. A worker commission left on such a row (the server
  // now zeroes it, but older rows may carry one) is not billed, or it would be revenue that
  // belongs to nobody in the P&L.
  return (Number(job.amount) || 0) + getJobWorkerCommissionExpense(job);
}

export function isAgentWorkJob(job: Job): boolean {
  return job.jobFlowType === 'agent_work';
}

export function getJobWorkerCommissionExpense(job: Job): number {
  if (isAgentWorkJob(job)) return 0;
  return Number(job.commissionAmount) || 0;
}

export function getJobAgentCommissionIncome(job: Job): number {
  if (!isAgentWorkJob(job)) return 0;
  return Number(job.agentCommissionAmount) || 0;
}

export function getJobAgentTdsAmount(job: Job): number {
  if (!isAgentWorkJob(job)) return 0;
  return Number(job.agentTdsAmount) || 0;
}

export function getJobAgentNetPayable(job: Job): number {
  if (!isAgentWorkJob(job)) return 0;
  return Math.max(0, (Number(job.amount) || 0) - getJobAgentCommissionIncome(job) - getJobAgentTdsAmount(job));
}

export function getJobAgentSettlementPaid(job: Job): number {
  if (!isAgentWorkJob(job)) return 0;
  return Number(job.agentSettlementPaidAmount) || 0;
}

export function getJobAgentSettlementPending(job: Job): number {
  if (!isAgentWorkJob(job)) return 0;
  return Math.max(0, getJobAgentNetPayable(job) - getJobAgentSettlementPaid(job));
}

/**
 * Get payment status for job
 */
export function getJobPaymentStatus(job: Job): string {
  return getPaymentStatusFromAmounts(getJobPaidAmount(job), getJobFinalBillValue(job));
}

/**
 * Get payment mode for job
 */
export function getJobPaymentMode(job: Job): string {
  return job.paymentMode || '-';
}

/**
 * Get paid amount for job
 */
export function getJobPaidAmount(job: Job): number {
  // paidAmount arrives as a Prisma Decimal string from the API â€” use Number() not typeof check
  if (job.paidAmount != null) {
    return Number(job.paidAmount) || 0;
  }

  if ((job.paymentStatus || '').toLowerCase() === 'paid') {
    return getJobFinalBillValue(job);
  }

  return 0;
}

/**
 * Derive payment status from paid and due values
 */
/** Half a paisa. Below this a residue is float drift, not money the customer still owes. */
const SETTLEMENT_EPSILON = 0.005;

export function getPaymentStatusFromAmounts(paid: number, due: number): PaymentStatus {
  const normalizedPaid = Number(paid) || 0;
  const normalizedDue = Number(due) || 0;

  if (normalizedPaid <= 0 || normalizedDue <= 0) {
    return 'Pending';
  }

  // Tolerance, not `>=`: a card settled by several vouchers can land on 499.99999 against a
  // 500 bill and would otherwise read "Partially Paid" beside a pending amount of â‚¹0.00.
  if (normalizedPaid >= normalizedDue - SETTLEMENT_EPSILON) {
    return 'Paid';
  }

  return 'Partially Paid';
}

/**
 * Get our net income for a job line.
 * For SLW work: job.amount is the net income.
 * For agent work: SLW retains only the commission â€” TDS is a government pass-through, not income.
 */
export function getJobNetValue(job: Job): number {
  if (!isAgentWorkJob(job)) {
    return Number(job.amount) || 0;
  }
  return getJobAgentCommissionIncome(job);
}

/**
 * Get DC (Delivery Challan) status for job
 */
export function getJobDcStatus(job: Job, customer?: Customer): string {
  if (!isDcApplicableCustomer(customer)) {
    return 'Not Required';
  }

  const hasDcDetails = job.dcNo || job.vehicleNo || job.dcDate;
  if (hasDcDetails) {
    return 'DC Received';
  }
  if (job.dcApproval === true) {
    return 'DC Pending (Waived)';
  }
  return 'DC Missing';
}

/**
 * All-time customer balance.
 * Balance = openingBalance + Total Final Bill - Total Paid - unapplied advance.
 * Negative means the customer is in credit.
 *
 * Vouchers and card-level settlements are separate records of separate money,
 * so they add. See buildCollectionRecords for why this is not max().
 *
 * Payment scope is irrelevant here because nothing is sliced by period â€” every bill and
 * every receipt is in view. For a balance *as at* a date, use
 * `calculateCustomerBalanceAmounts`, which allocates receipts to the work they settle.
 *
 * `advanceBalance` must be passed: omitting it showed the Record Payment modal a larger
 * debt than the dashboard the user had just come from.
 */
export function calculateCustomerBalance(
  jobs: Job[],
  payments: Array<{ customerId: number; amount: number; notes?: string }>,
  customerId: number,
  openingBalance = 0,
  advanceBalance = 0
): number {
  const customerJobs = jobs.filter((j) => j.customerId === customerId);
  const customerPayments = payments.filter((p) => p.customerId === customerId);

  const totalDue = customerJobs.reduce((sum, j) => sum + getJobFinalBillValue(j), 0);
  const totalPaidFromPayments = customerPayments.reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
  // Capped per line: a card can only ever settle its own bill, and anything above that was
  // recorded as a separate voucher, so counting the raw column would take the excess twice.
  const totalPaidFromJobs = customerJobs.reduce(
    (sum, job) => sum + Math.min(getJobFinalBillValue(job), getJobPaidAmount(job)),
    0
  );

  // Not floored: a customer who has overpaid is in credit (negative). Flooring hid that and
  // made this screen disagree with calculateCustomerBalanceAmounts, which does not floor.
  return (
    (openingBalance || 0) +
    totalDue -
    totalPaidFromPayments -
    totalPaidFromJobs -
    (advanceBalance || 0)
  );
}

/**
 * Group jobs by card/job group
 */
export function groupJobsByCard(jobs: Job[]): JobGroup[] {
  const groups = new Map<string, Job[]>();

  jobs.forEach((job) => {
    const key = getJobGroupKey(job);
    if (!groups.has(key)) {
      groups.set(key, []);
    }
    groups.get(key)!.push(job);
  });

  return [...groups.entries()].map(([key, groupJobs]) => {
    const sortedJobs = [...groupJobs].sort(
      (a, b) => (a.jobCardLine || a.id) - (b.jobCardLine || b.id)
    );
    return {
      key,
      jobs: sortedJobs,
      primary: sortedJobs[0],
      totalAmount: sortedJobs.reduce((sum, job) => sum + (Number(job.amount) || 0), 0),
      totalNet: sortedJobs.reduce((sum, job) => sum + getJobNetValue(job), 0),
      totalCommission: sortedJobs.reduce(
        (sum, job) => sum + getJobWorkerCommissionExpense(job),
        0
      ),
      totalQuantity: sortedJobs.reduce((sum, job) => sum + (Number(job.quantity) || 0), 0),
      lineCount: sortedJobs.length,
    };
  });
}

/**
 * Get summary statistics for jobs
 */
export function getJobSummary(jobs: Job[]): JobSummary {
  const billed = jobs.reduce((sum, job) => sum + getJobFinalBillValue(job), 0);
  const commission = jobs.reduce((sum, job) => sum + getJobWorkerCommissionExpense(job), 0);
  const net = jobs.reduce((sum, job) => sum + getJobNetValue(job), 0);
  // Capped per line and floored, matching getJobCardPaymentSummary â€” otherwise an overpaid
  // card made this list total disagree in sign with the card totals it is summarising.
  const received = jobs.reduce(
    (sum, job) => sum + Math.min(getJobFinalBillValue(job), getJobPaidAmount(job)),
    0
  );
  const pending = Math.max(0, billed - received);
  const jobCards = groupJobsByCard(jobs).length;

  return {
    jobs: jobCards,
    billed,
    commission,
    net,
    received,
    pending,
  };
}

/**
 * Compute payment summary for a grouped JobCard
 */
export function getJobCardPaymentSummary(jobs: Job[]) {
  const finalBill = jobs.reduce((sum, job) => sum + getJobFinalBillValue(job), 0);
  const net = jobs.reduce((sum, job) => sum + getJobNetValue(job), 0);
  const workerCommissionExpense = jobs.reduce((sum, job) => sum + getJobWorkerCommissionExpense(job), 0);
  const agentCommissionIncome = jobs.reduce((sum, job) => sum + getJobAgentCommissionIncome(job), 0);
  const agentTdsIncome = jobs.reduce((sum, job) => sum + getJobAgentTdsAmount(job), 0);
  const agentNetPayable = jobs.reduce((sum, job) => sum + getJobAgentNetPayable(job), 0);
  const agentSettlementPaid = jobs.reduce((sum, job) => sum + getJobAgentSettlementPaid(job), 0);
  const agentSettlementPending = Math.max(0, agentNetPayable - agentSettlementPaid);
  const paid = jobs.reduce((sum, job) => sum + getJobPaidAmount(job), 0);
  const pending = Math.max(0, finalBill - paid);

  return {
    finalBill,
    net,
    workerCommissionExpense,
    agentCommissionIncome,
    agentTdsIncome,
    agentNetPayable,
    agentSettlementPaid,
    agentSettlementPending,
    paid,
    pending,
    status: getPaymentStatusFromAmounts(paid, finalBill),
  };
}

/**
 * DC columns for an edit. A cleared field has to be sent as null: undefined drops out of the
 * JSON body and the old value silently survives the save.
 */
export function buildDcUpdateFields(fields: {
  dcNo: string;
  vehicleNo: string;
  dcDate: string;
  dcApproval: boolean;
}): Pick<Job, 'dcNo' | 'vehicleNo' | 'dcDate' | 'dcApproval'> {
  return {
    dcNo: fields.dcNo.trim() || null,
    vehicleNo: fields.vehicleNo.trim().toUpperCase() || null,
    dcDate: fields.dcDate || null,
    dcApproval: fields.dcApproval,
  };
}

/** Finds "TN39CD2866" whether it was typed with spaces, dashes or neither. */
export function vehicleNoMatches(vehicleNo: string | null | undefined, query: string): boolean {
  const compact = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');
  const needle = compact(query);
  return needle.length > 0 && compact(vehicleNo ?? '').includes(needle);
}
