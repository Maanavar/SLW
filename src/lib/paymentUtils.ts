/**
 * Payment Utility Functions
 * Utilities for generating meaningful payment IDs and formatting payment data
 */

import type { Payment, PaymentMode, Customer } from '@/types';

/**
 * Generate a meaningful payment ID based on customer, date and sequence
 * Format: PAY-{CUSTOMER_CODE}-{YYYYMMDD}-{SEQUENCE}
 * Example: PAY-RMP-20250415-001
 */
export function generateMeaningfulPaymentId(
  customer: Customer,
  date: string,
  paymentSequence: number
): string {
  const code = (customer.shortCode || customer.name.substring(0, 3)).toUpperCase();
  const dateStr = date.replace(/-/g, '');
  const seq = String(paymentSequence).padStart(3, '0');
  return `PAY-${code}-${dateStr}-${seq}`;
}

/**
 * Get display ID for payment
 * If payment has a meaningful reference structure, use it; otherwise generate from ID
 */
export function getPaymentDisplayId(payment: Payment, customer?: Customer): string {
  // If we have a reference number, use that
  if (payment.referenceNumber) {
    return payment.referenceNumber;
  }

  // Generate from customer and date if available
  if (customer) {
    const dateStr = payment.date.replace(/-/g, '');
    const code = (customer.shortCode || customer.name.substring(0, 3)).toUpperCase();
    const seq = Math.abs(payment.id % 1000)
      .toString()
      .padStart(3, '0');
    return `PAY-${code}-${dateStr}-${seq}`;
  }

  // Fallback to formatted ID
  return `PAY-${payment.id}`;
}

export type PaymentScopeKind = 'manual' | 'advance' | 'week' | 'month' | 'range';

export const SINGLE_MODE_LABELS: Record<'cash' | 'upi' | 'bank' | 'cheque', PaymentMode> = {
  cash: 'Cash',
  upi: 'UPI',
  bank: 'Bank',
  cheque: 'Cheque',
};

/**
 * Scope is what ties a voucher to the work it settles. Every screen that writes a payment
 * must produce these three fields the same way — a payment filed against the day the cash
 * arrived instead of the period of the work makes revenue and collections disagree.
 */
export function buildPaymentScopeFields(
  scope: PaymentScopeKind,
  input: { month?: string; from?: string; to?: string }
): Pick<Payment, 'paymentForMonth' | 'paymentForFromDate' | 'paymentForDate' | 'isAdvance'> {
  if (scope === 'advance') return { isAdvance: true };
  if (scope === 'month') return { paymentForMonth: input.month };
  if (scope === 'week' || scope === 'range') {
    return { paymentForFromDate: input.from, paymentForDate: input.to };
  }
  return {};
}

/**
 * Format payment breakdown for display
 */
export function formatPaymentBreakdown(payment: Payment): string {
  if (!payment.breakdown || Object.keys(payment.breakdown).length === 0) {
    return payment.paymentMode;
  }

  const parts: string[] = [];
  if (payment.breakdown.cash) parts.push(`Cash: INR ${payment.breakdown.cash.toFixed(2)}`);
  if (payment.breakdown.upi) parts.push(`UPI: INR ${payment.breakdown.upi.toFixed(2)}`);
  if (payment.breakdown.bank) parts.push(`Bank: INR ${payment.breakdown.bank.toFixed(2)}`);
  if (payment.breakdown.cheque) parts.push(`Cheque: INR ${payment.breakdown.cheque.toFixed(2)}`);

  return parts.join(' + ');
}

export interface CollectionDisplay {
  /** What the customer owes before any advance is taken off. */
  outstandingBeforeAdvance: number;
  advance: number;
  /** What is still to be collected today. Never negative. */
  toCollect: number;
  /** How far in credit the customer is, when they are. */
  credit: number;
}

/**
 * `balance` comes from calculateCustomerBalance, which has already taken the advance off.
 * Subtracting the advance again under-states what is owed, so the "before advance" figure is
 * rebuilt by adding it back and "to collect" is the balance itself.
 */
export function getCollectionDisplay(balance: number, advanceBalance: number): CollectionDisplay {
  const advance = Number(advanceBalance) || 0;
  const net = Number(balance) || 0;
  return {
    outstandingBeforeAdvance: Math.max(0, net + advance),
    advance,
    toCollect: Math.max(0, net),
    credit: Math.max(0, -net),
  };
}
