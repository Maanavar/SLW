import type { Job, Payment } from '@/types';
import { getJobPaidAmount, groupJobsByCard } from './jobUtils';

export interface JobPaidResidualEvent {
  customerId: number;
  date: string;
  amount: number;
  paymentMode: Payment['paymentMode'];
  notes: string;
  jobCardId: string;
}

export function getCardIdFromPaymentNotes(notes?: string) {
  return notes?.match(/From JobCard\s+([A-Za-z0-9-]+)/i)?.[1];
}

/**
 * One collection event per job card that was settled on the card itself.
 *
 * These used to be netted against the customer's payment vouchers, because
 * recording a voucher also wrote job.paidAmount and the same money would
 * otherwise be counted twice. That writeback is gone (commit d1db5f1) and the
 * historical duplicates were reversed, so every remaining job.paidAmount is a
 * distinct collection and is reported in full.
 */
export function buildJobPaidResidualEvents(jobs: Job[]): JobPaidResidualEvent[] {
  return groupJobsByCard(jobs.filter((job) => getJobPaidAmount(job) > 0))
    .map((group) => {
      const cardId = group.primary.jobCardId || `LEGACY-${group.primary.id}`;
      return {
        customerId: group.primary.customerId,
        date: group.primary.date,
        amount: group.jobs.reduce((sum, job) => sum + getJobPaidAmount(job), 0),
        paymentMode: (group.primary.paymentMode as Payment['paymentMode']) || 'Cash',
        notes: `From JobCard ${cardId}`,
        jobCardId: cardId,
      };
    })
    .filter((event) => event.amount > 0);
}
