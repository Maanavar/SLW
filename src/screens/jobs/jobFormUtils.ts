import type { CollectionRecord } from '@/lib/customerBalanceUtils';
import { splitCollectionsByMode } from '@/lib/financeUtils';
import { getJobCardPaymentSummary } from '@/lib/jobUtils';
import type { Job, JobGroup, RmpBillScanResult } from '@/types';
import type { JobLineState } from './JobLine';

export type SubmittedSortKey =
  | 'card'
  | 'customer'
  | 'lines'
  | 'finalBill'
  | 'commission'
  | 'paid'
  | 'status';

export interface SubmittedSort {
  key: SubmittedSortKey;
  order: 'asc' | 'desc';
}

const PAYMENT_STATUS_ORDER: Record<'Paid' | 'Pending' | 'Partially Paid', number> = {
  Pending: 0,
  'Partially Paid': 1,
  Paid: 2,
};

/** DDMM plus a three-digit serial, one past the highest already used that day. */
export function generateJobCardId(jobDate: string, existingJobs: Job[]): string {
  const [, month = '', day = ''] = jobDate.split('-');
  const prefix = `${day}${month}`;
  let maxSerial = 0;

  existingJobs.forEach((job) => {
    const match = (job.jobCardId || '').match(new RegExp(`^${prefix}(\\d{3})$`));
    if (match) {
      maxSerial = Math.max(maxSerial, Number(match[1]));
    }
  });

  return `${prefix}${String(maxSerial + 1).padStart(3, '0')}`;
}

export function isJobLineComplete(line: JobLineState): boolean {
  return Boolean(line.workType) && line.quantity > 0 && (parseFloat(line.amount) || 0) > 0;
}

/** A line the user has not touched, so it can be dropped silently on save. */
export function isPristineJobLine(line: JobLineState): boolean {
  const commissionRaw = (line.commission || '').trim();
  const commissionValue = commissionRaw === '' ? 0 : parseFloat(commissionRaw) || 0;
  return (
    !line.workType &&
    line.quantity === 1 &&
    (line.amount || '').trim() === '' &&
    commissionValue === 0 &&
    !line.commissionWorker
  );
}

export function buildScanNote(scan: RmpBillScanResult | null): string {
  if (!scan) return '';
  return [scan.vehicleModel && `Model: ${scan.vehicleModel}`, scan.roNo && `RO: ${scan.roNo}`]
    .filter(Boolean)
    .join(' · ');
}

/**
 * Totals for the cards on screen.
 *
 * Bill, paid and pending come from the resolved jobs (voucher money already allocated onto
 * them). The mode split cannot: `job.paymentMode` describes how a *card* was settled, so reading
 * it files voucher money under the card's mode and drops it when the column is empty. The split
 * is taken from the collection records of exactly these jobs instead, which carry the mode the
 * money actually arrived in.
 */
export function summarizeJobCards(groups: JobGroup[], collectionRecords: CollectionRecord[]) {
  let totalFinal = 0;
  let totalPaid = 0;
  let totalPending = 0;
  const visibleJobIds = new Set<number>();

  groups.forEach((group) => {
    const payment = getJobCardPaymentSummary(group.jobs);
    totalFinal += payment.finalBill;
    totalPaid += payment.paid;
    totalPending += payment.pending;
    group.jobs.forEach((job) => visibleJobIds.add(job.id));
  });

  const modes = splitCollectionsByMode(
    collectionRecords.filter((record) => record.jobId !== null && visibleJobIds.has(record.jobId))
  );

  return {
    count: groups.length,
    totalFinal,
    totalPaid,
    totalPending,
    byCash: modes.cash,
    byBank: modes.bank,
    byUPI: modes.upi,
    byCheque: modes.cheque,
  };
}

export function sortJobCards(
  groups: JobGroup[],
  sort: SubmittedSort,
  customerNameOf: (customerId: number) => string | undefined
): JobGroup[] {
  const collator = new Intl.Collator('en-IN', { sensitivity: 'base' });
  const direction = sort.order === 'asc' ? 1 : -1;
  const cardIdOf = (group: JobGroup) => group.primary.jobCardId || `LEGACY-${group.primary.id}`;
  const workerCommissionOf = (group: JobGroup) =>
    group.jobs.reduce((sum, job) => sum + (Number(job.commissionAmount) || 0), 0);

  return [...groups].sort((a, b) => {
    switch (sort.key) {
      case 'card':
        return collator.compare(cardIdOf(a), cardIdOf(b)) * direction;
      case 'customer':
        return (
          collator.compare(
            customerNameOf(a.primary.customerId) || 'Unknown',
            customerNameOf(b.primary.customerId) || 'Unknown'
          ) * direction
        );
      case 'lines':
        return (a.jobs.length - b.jobs.length) * direction;
      case 'finalBill':
        return (getJobCardPaymentSummary(a.jobs).finalBill - getJobCardPaymentSummary(b.jobs).finalBill) * direction;
      case 'commission':
        return (workerCommissionOf(a) - workerCommissionOf(b)) * direction;
      case 'paid':
        return (getJobCardPaymentSummary(a.jobs).paid - getJobCardPaymentSummary(b.jobs).paid) * direction;
      default:
        return (
          (PAYMENT_STATUS_ORDER[getJobCardPaymentSummary(a.jobs).status] -
            PAYMENT_STATUS_ORDER[getJobCardPaymentSummary(b.jobs).status]) *
          direction
        );
    }
  });
}
