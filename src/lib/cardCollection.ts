import type { Customer, Job, Payment } from '@/types';
import { getJobFinalBillValue, getJobPaidAmount } from './jobUtils';

/**
 * Cash collected on a job card is often more than that card is worth — the customer
 * clears older cards at the same time. The card row itself can only ever hold its own
 * final bill (`job.paidAmount` is capped per line), so the surplus is recorded as a
 * payment voucher instead. `resolveJobPayments` then spreads that voucher across the
 * customer's unpaid cards, oldest first.
 *
 * The voucher is keyed to the card it was collected on so re-saving the card updates
 * the same row rather than recording the money a second time.
 */
const CARD_EXCESS_NOTE_PATTERN = /Excess collected on card\s+([A-Za-z0-9-]+)/i;

export function buildCardExcessNote(cardId: string): string {
  return `Excess collected on card ${cardId} - applied to earlier dues`;
}

export function getCardIdFromExcessNote(notes?: string | null): string | undefined {
  return notes?.match(CARD_EXCESS_NOTE_PATTERN)?.[1];
}

export function findCardExcessPayment(
  payments: Payment[],
  customerId: number,
  cardId: string
): Payment | undefined {
  if (!cardId) return undefined;
  return payments.find(
    (payment) =>
      payment.customerId === customerId && getCardIdFromExcessNote(payment.notes) === cardId
  );
}

export interface CardCollectionSplit {
  /** Total cash entered on the card. */
  collected: number;
  /** Portion this card can absorb — written to job.paidAmount across its lines. */
  paidOnCard: number;
  /** Everything above this card's final bill. Recorded as one voucher. */
  excess: number;
  /** Part of the excess that clears the customer's earlier unpaid cards. */
  appliedToEarlierDues: number;
  /** Part of the excess left over once everything owed is cleared. */
  extraCredit: number;
}

export function splitCardCollection(
  collected: number,
  cardFinalBill: number,
  earlierDues: number
): CardCollectionSplit {
  const safeCollected = Math.max(0, Number(collected) || 0);
  const paidOnCard = Math.min(safeCollected, Math.max(0, Number(cardFinalBill) || 0));
  const excess = safeCollected - paidOnCard;
  const appliedToEarlierDues = Math.min(excess, Math.max(0, Number(earlierDues) || 0));

  return {
    collected: safeCollected,
    paidOnCard,
    excess,
    appliedToEarlierDues,
    extraCredit: excess - appliedToEarlierDues,
  };
}

export interface EarlierDuesInput {
  /** Raw store jobs — these are reconciled against `payments` here, so a resolved list would double-count. */
  jobs: Job[];
  payments: Payment[];
  customer: Pick<Customer, 'id' | 'openingBalance' | 'advanceBalance'>;
  /** Job rows belonging to the card being saved. */
  excludeJobIds?: readonly number[];
  /** Vouchers this card previously produced, so an edit does not count its own money as a due. */
  excludePaymentIds?: readonly number[];
}

/**
 * What the customer owed before the card currently being saved.
 *
 * Mirrors `calculateCustomerBalance` (opening balance + billed - card settlements -
 * vouchers) so the figure matches the outstanding amount shown on the Payments and
 * Customers screens, minus any advance credit already sitting on the customer.
 */
export function getEarlierDues({
  jobs,
  payments,
  customer,
  excludeJobIds,
  excludePaymentIds,
}: EarlierDuesInput): number {
  const skippedJobs = new Set(excludeJobIds ?? []);
  const skippedPayments = new Set(excludePaymentIds ?? []);

  const customerJobs = jobs.filter(
    (job) => job.customerId === customer.id && !skippedJobs.has(job.id)
  );
  const customerPayments = payments.filter(
    (payment) => payment.customerId === customer.id && !skippedPayments.has(payment.id)
  );

  const billed = customerJobs.reduce((sum, job) => sum + getJobFinalBillValue(job), 0);
  const settledOnCards = customerJobs.reduce((sum, job) => sum + getJobPaidAmount(job), 0);
  const vouchers = customerPayments.reduce((sum, payment) => sum + (Number(payment.amount) || 0), 0);

  return Math.max(
    0,
    (Number(customer.openingBalance) || 0) +
      billed -
      settledOnCards -
      vouchers -
      (Number(customer.advanceBalance) || 0)
  );
}
