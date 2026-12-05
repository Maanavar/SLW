import { useCallback } from 'react';
import { useDataStore } from '@/stores/dataStore';
import { generateMeaningfulPaymentId } from '@/lib/paymentUtils';
import {
  buildCardExcessNote,
  findCardExcessPayment,
  getEarlierDues,
  splitCardCollection,
  type CardCollectionSplit,
} from '@/lib/cardCollection';
import type { Customer, Payment } from '@/types';

const VOUCHER_MODES = ['Cash', 'UPI', 'Bank', 'Cheque', 'Mixed'] as const;
type VoucherMode = (typeof VOUCHER_MODES)[number];

function toVoucherMode(mode?: string | null): VoucherMode {
  return (VOUCHER_MODES as readonly string[]).includes(mode ?? '')
    ? (mode as VoucherMode)
    : 'Cash';
}

export interface CardCollectionPlanInput {
  customer: Customer | null;
  /** Card the money was collected on. Empty while a new card has no id yet. */
  cardId: string;
  cardFinalBill: number;
  collected: number;
  /** Job rows already saved for this card, so its own bill is not counted as an earlier due. */
  cardJobIds?: readonly number[];
}

export interface CardCollectionPlan extends CardCollectionSplit {
  earlierDues: number;
}

export interface CardCollectionCommitInput extends CardCollectionPlanInput {
  cardId: string;
  date: string;
  paymentMode?: string | null;
}

/**
 * Turns the cash entered on a job card into the card's own settlement plus, when the
 * customer hands over more than the card is worth, a payment voucher that clears their
 * older cards. See `src/lib/cardCollection.ts` for why the surplus cannot live on the
 * card row itself.
 */
export function useCardCollection() {
  const rawJobs = useDataStore((state) => state.jobs);
  const payments = useDataStore((state) => state.payments);
  const addPayment = useDataStore((state) => state.addPayment);
  const updatePayment = useDataStore((state) => state.updatePayment);
  const deletePayment = useDataStore((state) => state.deletePayment);

  /**
   * Amount already sitting in this card's excess voucher. Edit forms must seed their
   * paid field with card settlements *plus* this, otherwise saving an untouched card
   * looks like the excess was withdrawn and the voucher gets deleted.
   */
  const getCardExcess = useCallback(
    (customerId: number, cardId: string): number => {
      const existing = findCardExcessPayment(payments, customerId, cardId);
      return existing ? Number(existing.amount) || 0 : 0;
    },
    [payments]
  );

  const planCardCollection = useCallback(
    ({
      customer,
      cardId,
      cardFinalBill,
      collected,
      cardJobIds,
    }: CardCollectionPlanInput): CardCollectionPlan => {
      if (!customer) {
        return { ...splitCardCollection(collected, cardFinalBill, 0), earlierDues: 0 };
      }

      const ownVoucher = findCardExcessPayment(payments, customer.id, cardId);
      const earlierDues = getEarlierDues({
        jobs: rawJobs,
        payments,
        customer,
        excludeJobIds: cardJobIds,
        excludePaymentIds: ownVoucher ? [ownVoucher.id] : undefined,
      });

      return { ...splitCardCollection(collected, cardFinalBill, earlierDues), earlierDues };
    },
    [rawJobs, payments]
  );

  /**
   * Creates, updates or removes this card's excess voucher so saving the same card
   * twice never records the surplus twice.
   */
  const syncCardExcess = useCallback(
    async ({
      customer,
      cardId,
      cardFinalBill,
      collected,
      date,
      paymentMode,
    }: CardCollectionCommitInput): Promise<number> => {
      if (!customer || !cardId) return 0;

      const existing = findCardExcessPayment(payments, customer.id, cardId);
      const excess = Math.max(0, (Number(collected) || 0) - Math.max(0, Number(cardFinalBill) || 0));
      const rounded = Math.round(excess * 100) / 100;

      if (rounded <= 0) {
        if (existing) await deletePayment(existing.id);
        return 0;
      }

      const mode = toVoucherMode(paymentMode);

      if (existing) {
        const unchanged =
          Math.round((Number(existing.amount) || 0) * 100) / 100 === rounded &&
          existing.date === date &&
          existing.paymentMode === mode;
        if (!unchanged) {
          await updatePayment(existing.id, { amount: rounded, date, paymentMode: mode });
        }
        return rounded;
      }

      const sequence =
        payments.filter((p) => p.date === date && p.customerId === customer.id).length + 1;

      const voucher: Omit<Payment, 'id' | 'createdAt'> = {
        customerId: customer.id,
        amount: rounded,
        date,
        paymentMode: mode,
        referenceNumber: generateMeaningfulPaymentId(customer, date, sequence),
        notes: buildCardExcessNote(cardId),
      };

      await addPayment(voucher);
      return rounded;
    },
    [payments, addPayment, updatePayment, deletePayment]
  );

  /** Drops the voucher a card produced. Call when the card itself is deleted. */
  const removeCardExcess = useCallback(
    async (customerId: number, cardId: string) => {
      const existing = findCardExcessPayment(payments, customerId, cardId);
      if (existing) await deletePayment(existing.id);
    },
    [payments, deletePayment]
  );

  return { getCardExcess, planCardCollection, syncCardExcess, removeCardExcess };
}
