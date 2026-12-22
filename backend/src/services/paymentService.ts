import { Prisma } from '@prisma/client';
import { prisma } from '../db/prisma';
import { cacheGet, cacheSet, cacheInvalidatePrefix } from '../lib/cache';
import {
  assertAdvanceHasNoScope,
  assertBreakdownMatchesAmount,
  assertScopeIsConsistent,
  mergeAdvance,
  mergeScope,
} from '../domain/paymentRules';
import type { CreatePaymentInput, UpdatePaymentInput } from '../domain/paymentSchemas';
import { HttpError } from '../middleware/httpError';
import { dateRangeWhere } from '../utils/dateRange';
import { snapshotToCreateData } from '../utils/snapshot';
import { createActivityLog, type ActorContext } from './activityLogService';
import { assertBulkMutationAllowed, assertDateMutationAllowed } from './monthLockService';

export interface PaymentListFilter {
  from?: string;
  to?: string;
  customerId?: number;
}

function normalizeBreakdown(
  breakdown: CreatePaymentInput['breakdown']
): Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput | undefined {
  if (breakdown === undefined) {
    return undefined;
  }
  if (breakdown === null) {
    return Prisma.JsonNull;
  }
  return breakdown as Prisma.InputJsonValue;
}

async function assertCustomerExists(customerId: number) {
  const customer = await prisma.customer.findUnique({
    where: { id: customerId },
    select: { id: true },
  });
  if (!customer) {
    throw new HttpError(404, 'Customer not found');
  }
}

export async function listPayments(filter: PaymentListFilter) {
  const { from, to, customerId } = filter;
  const cacheKey = `payments:${from ?? '*'}:${to ?? '*'}:${customerId ?? '*'}`;
  const cached = await cacheGet(cacheKey);
  if (cached) {
    return { rows: JSON.parse(cached) as unknown, cacheHit: true };
  }

  const payments = await prisma.payment.findMany({
    where: { ...dateRangeWhere(from, to), ...(customerId ? { customerId } : {}) },
    orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
  });

  void cacheSet(cacheKey, JSON.stringify(payments));
  return { rows: payments as unknown, cacheHit: false };
}

export async function pagePayments(
  filter: PaymentListFilter,
  page: { limit: number; offset: number }
) {
  const where = {
    ...dateRangeWhere(filter.from, filter.to),
    ...(filter.customerId ? { customerId: filter.customerId } : {}),
  };

  const [items, total] = await Promise.all([
    prisma.payment.findMany({
      where,
      orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
      take: page.limit,
      skip: page.offset,
    }),
    prisma.payment.count({ where }),
  ]);

  return { total, limit: page.limit, offset: page.offset, items };
}

export async function getPayment(paymentId: number) {
  const payment = await prisma.payment.findUnique({ where: { id: paymentId } });
  if (!payment) {
    throw new HttpError(404, 'Payment not found');
  }
  return payment;
}

export async function createPayment(payload: CreatePaymentInput, actor: ActorContext) {
  await assertDateMutationAllowed(payload.date, 'Payment creation');
  await assertCustomerExists(payload.customerId);
  assertBreakdownMatchesAmount(payload.breakdown, payload.amount);
  const scope = {
    paymentForMonth: payload.paymentForMonth ?? null,
    paymentForDate: payload.paymentForDate ?? null,
    paymentForFromDate: payload.paymentForFromDate ?? null,
  };
  assertScopeIsConsistent(scope);
  assertAdvanceHasNoScope(payload.isAdvance ?? false, scope);

  const data: Prisma.PaymentUncheckedCreateInput = {
    customerId: payload.customerId,
    amount: payload.amount,
    date: payload.date,
    paymentMode: payload.paymentMode,
    breakdown: normalizeBreakdown(payload.breakdown),
    referenceNumber: payload.referenceNumber ?? null,
    ...scope,
    isAdvance: payload.isAdvance ?? false,
    notes: payload.notes ?? null,
  };

  const created = await prisma.payment.create({ data });

  await createActivityLog({
    actor,
    entityType: 'PAYMENT',
    action: 'CREATE',
    entityId: String(created.id),
    message: 'Payment created',
    after: created,
  });

  void cacheInvalidatePrefix('payments');
  return created;
}

export async function updatePayment(
  paymentId: number,
  payload: UpdatePaymentInput,
  actor: ActorContext
) {
  const existing = await prisma.payment.findUnique({ where: { id: paymentId } });
  if (!existing) {
    throw new HttpError(404, 'Payment not found');
  }

  await assertDateMutationAllowed(existing.date, 'Payment update');
  if (payload.date !== undefined) {
    await assertDateMutationAllowed(payload.date, 'Payment date update');
  }
  if (payload.customerId !== undefined && payload.customerId !== existing.customerId) {
    await assertCustomerExists(payload.customerId);
  }
  if (payload.breakdown !== undefined) {
    assertBreakdownMatchesAmount(payload.breakdown, payload.amount ?? Number(existing.amount));
  }

  const data: Prisma.PaymentUncheckedUpdateInput = {};

  if (payload.customerId !== undefined) data.customerId = payload.customerId;
  if (payload.amount !== undefined) data.amount = payload.amount;
  if (payload.date !== undefined) data.date = payload.date;
  if (payload.paymentMode !== undefined) data.paymentMode = payload.paymentMode;
  if (payload.breakdown !== undefined) data.breakdown = normalizeBreakdown(payload.breakdown);
  if (payload.referenceNumber !== undefined) data.referenceNumber = payload.referenceNumber;
  if (payload.notes !== undefined) data.notes = payload.notes;

  const touchesScope =
    payload.paymentForMonth !== undefined ||
    payload.paymentForDate !== undefined ||
    payload.paymentForFromDate !== undefined ||
    payload.isAdvance !== undefined;
  if (touchesScope) {
    const scope = mergeScope(
      {
        paymentForMonth: existing.paymentForMonth,
        paymentForDate: existing.paymentForDate,
        paymentForFromDate: existing.paymentForFromDate,
      },
      payload
    );
    const isAdvance = mergeAdvance(existing.isAdvance, payload);
    assertScopeIsConsistent(scope);
    assertAdvanceHasNoScope(isAdvance, scope);
    data.isAdvance = isAdvance;
    data.paymentForMonth = scope.paymentForMonth;
    data.paymentForDate = scope.paymentForDate;
    data.paymentForFromDate = scope.paymentForFromDate;
  }

  const updated = await prisma.payment.update({ where: { id: paymentId }, data });

  await createActivityLog({
    actor,
    entityType: 'PAYMENT',
    action: 'UPDATE',
    entityId: String(updated.id),
    message: 'Payment updated',
    before: existing,
    after: updated,
  });

  void cacheInvalidatePrefix('payments');
  return updated;
}

export async function deletePayment(paymentId: number, actor: ActorContext) {
  const existing = await prisma.payment.findUnique({ where: { id: paymentId } });
  if (!existing) {
    throw new HttpError(404, 'Payment not found');
  }

  await assertDateMutationAllowed(existing.date, 'Payment delete');

  await prisma.payment.delete({ where: { id: paymentId } });

  await createActivityLog({
    actor,
    entityType: 'PAYMENT',
    action: 'DELETE',
    entityId: String(existing.id),
    message: 'Payment deleted',
    before: existing,
  });

  void cacheInvalidatePrefix('payments');
}

export async function deleteAllPayments(actor: ActorContext) {
  await assertBulkMutationAllowed('payments', 'Bulk delete of payments');
  // Vouchers only. Job.paidAmount holds card settlements, a separate source of money that
  // adds to vouchers (see "Payments and balances" in CLAUDE.md), so it is left untouched.
  const deleted = await prisma.payment.deleteMany({});

  await createActivityLog({
    actor,
    entityType: 'PAYMENT',
    action: 'BULK_DELETE',
    message: `Deleted all payments: ${deleted.count}`,
    metadata: { deletedPayments: deleted.count },
  });

  void cacheInvalidatePrefix('payments');
  return deleted.count;
}

/** Puts a deleted voucher back with its original id, if its month is open and its customer exists. */
export async function restorePaymentFromSnapshot(snapshot: unknown, actor: ActorContext) {
  const data = snapshotToCreateData('Payment', snapshot) as unknown as Prisma.PaymentUncheckedCreateInput;
  if (typeof data.id !== 'number') {
    throw new HttpError(400, 'The saved copy of this payment is incomplete.');
  }
  await assertDateMutationAllowed(data.date, 'Payment restore');

  if (await prisma.payment.findUnique({ where: { id: data.id }, select: { id: true } })) {
    throw new HttpError(409, 'This payment already exists.');
  }
  const customer = await prisma.customer.findUnique({
    where: { id: data.customerId },
    select: { id: true },
  });
  if (!customer) {
    throw new HttpError(409, 'The customer of this payment no longer exists.');
  }

  const restored = await prisma.payment.create({ data });
  await createActivityLog({
    actor,
    entityType: 'PAYMENT',
    action: 'RESTORE',
    entityId: String(restored.id),
    message: 'Deleted payment restored',
    after: restored,
  });
  void cacheInvalidatePrefix('payments');
  return restored;
}
