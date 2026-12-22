import { HttpError } from '../middleware/httpError';

export const PAYMENT_TOLERANCE = 0.01;

export interface PaymentScope {
  paymentForMonth: string | null;
  paymentForDate: string | null;
  paymentForFromDate: string | null;
}

export function assertBreakdownMatchesAmount(
  breakdown: Partial<Record<'cash' | 'upi' | 'bank' | 'cheque', number>> | null | undefined,
  amount: number
): void {
  if (!breakdown) return;
  const total = Object.values(breakdown).reduce((sum, value) => sum + (value ?? 0), 0);
  if (total > 0 && Math.abs(total - amount) > PAYMENT_TOLERANCE) {
    throw new HttpError(400, `Payment breakdown totals ${total} but the amount is ${amount}.`);
  }
}

/**
 * A voucher is scoped to one month, one day, or a from–to range — never a mix. Mixed scopes
 * make the accounting range ambiguous, so which one wins would depend on the reader.
 */
export function assertScopeIsConsistent(scope: PaymentScope): void {
  const { paymentForMonth, paymentForDate, paymentForFromDate } = scope;

  if (paymentForMonth && (paymentForDate || paymentForFromDate)) {
    throw new HttpError(
      400,
      'A payment can be scoped to a month or to a date range, not both.'
    );
  }
  if (paymentForFromDate && !paymentForDate) {
    throw new HttpError(400, 'A date-range payment needs both its start and end date.');
  }
  if (paymentForFromDate && paymentForDate && paymentForFromDate > paymentForDate) {
    throw new HttpError(400, 'The payment scope start date is after its end date.');
  }
}

const hasScope = (scope: Partial<Record<keyof PaymentScope, string | null | undefined>>) =>
  Boolean(scope.paymentForMonth || scope.paymentForDate || scope.paymentForFromDate);

/** An advance has no work period yet: it settles whatever is booked next. */
export function assertAdvanceHasNoScope(isAdvance: boolean, scope: PaymentScope): void {
  if (isAdvance && hasScope(scope)) {
    throw new HttpError(400, 'An advance cannot also be tied to a month or date range.');
  }
}

/**
 * Applies a partial update to the advance flag. Giving an advance a work period turns it into an
 * ordinary payment, unless the request insists on both, which is then refused.
 */
export function mergeAdvance(
  existing: boolean,
  patch: { isAdvance?: boolean } & Partial<Record<keyof PaymentScope, string | null | undefined>>
): boolean {
  if (patch.isAdvance !== undefined) return patch.isAdvance;
  return existing && !hasScope(patch);
}

/**
 * Applies a partial update to the stored scope. Setting one kind of scope clears the others
 * unless the request also sets them, so switching a payment from a range to a month works
 * without the client having to null the old fields.
 */
export function mergeScope(
  existing: PaymentScope,
  patch: Partial<Record<keyof PaymentScope, string | null | undefined>>
): PaymentScope {
  const next: PaymentScope = { ...existing };
  for (const key of ['paymentForMonth', 'paymentForDate', 'paymentForFromDate'] as const) {
    if (patch[key] !== undefined) next[key] = patch[key] ?? null;
  }

  const setsMonth = Boolean(patch.paymentForMonth);
  const setsDates = Boolean(patch.paymentForDate) || Boolean(patch.paymentForFromDate);
  if (setsMonth && !setsDates) {
    if (patch.paymentForDate === undefined) next.paymentForDate = null;
    if (patch.paymentForFromDate === undefined) next.paymentForFromDate = null;
  }
  if (setsDates && !setsMonth && patch.paymentForMonth === undefined) {
    next.paymentForMonth = null;
  }
  return next;
}
