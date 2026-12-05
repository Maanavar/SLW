import type { Prisma } from '@prisma/client';
import { prisma } from '../db/prisma';
import { cacheGet, cacheSet, cacheInvalidatePrefix } from '../lib/cache';
import { EXPENSE_CATEGORIES } from '../domain/constants';
import {
  createExpenseSchema,
  type CreateExpenseInput,
  type UpdateExpenseInput,
} from '../domain/expenseSchemas';
import { HttpError } from '../middleware/httpError';
import { dateRangeWhere } from '../utils/dateRange';
import { snapshotToCreateData } from '../utils/snapshot';
import { createActivityLog, type ActorContext } from './activityLogService';
import { assertBulkMutationAllowed, assertDateMutationAllowed } from './monthLockService';

type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];

export interface ExpenseListFilter {
  from?: string;
  to?: string;
  category?: string;
  isRecurring?: string;
}

function getRecurringDayFromDate(date: string): number {
  const day = Number.parseInt(date.split('-')[2] || '1', 10);
  if (!Number.isFinite(day)) {
    return 1;
  }
  return Math.min(28, Math.max(1, day));
}

function normalizeExpensePayload(payload: CreateExpenseInput) {
  return {
    category: payload.category,
    description: payload.description,
    amount: payload.amount,
    date: payload.date,
    isRecurring: payload.isRecurring,
    recurringDay: payload.isRecurring
      ? (payload.recurringDay ?? getRecurringDayFromDate(payload.date))
      : null,
    notes: payload.notes && payload.notes.trim().length > 0 ? payload.notes.trim() : null,
  };
}

function buildWhere(filter: ExpenseListFilter) {
  const category =
    filter.category && EXPENSE_CATEGORIES.includes(filter.category as ExpenseCategory)
      ? (filter.category as ExpenseCategory)
      : undefined;
  const isRecurring =
    filter.isRecurring === 'true' ? true : filter.isRecurring === 'false' ? false : undefined;

  return {
    category,
    isRecurring,
    where: {
      ...dateRangeWhere(filter.from, filter.to),
      ...(category ? { category } : {}),
      ...(typeof isRecurring === 'boolean' ? { isRecurring } : {}),
    },
  };
}

export async function listExpenses(filter: ExpenseListFilter) {
  const { category, isRecurring, where } = buildWhere(filter);
  const cacheKey = `expenses:${filter.from ?? '*'}:${filter.to ?? '*'}:${category ?? '*'}:${isRecurring ?? '*'}`;
  const cached = await cacheGet(cacheKey);
  if (cached) {
    return { rows: JSON.parse(cached) as unknown, cacheHit: true };
  }

  const expenses = await prisma.expense.findMany({
    where,
    orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
  });

  void cacheSet(cacheKey, JSON.stringify(expenses));
  return { rows: expenses as unknown, cacheHit: false };
}

export async function pageExpenses(
  filter: ExpenseListFilter,
  page: { limit: number; offset: number }
) {
  const { where } = buildWhere(filter);
  const [items, total] = await Promise.all([
    prisma.expense.findMany({
      where,
      orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
      take: page.limit,
      skip: page.offset,
    }),
    prisma.expense.count({ where }),
  ]);

  return { total, limit: page.limit, offset: page.offset, items };
}

export async function getExpense(expenseId: number) {
  const expense = await prisma.expense.findUnique({ where: { id: expenseId } });
  if (!expense) {
    throw new HttpError(404, 'Expense not found');
  }
  return expense;
}

export async function createExpense(payload: CreateExpenseInput, actor: ActorContext) {
  await assertDateMutationAllowed(payload.date, 'Expense creation');

  const created = await prisma.expense.create({ data: normalizeExpensePayload(payload) });

  await createActivityLog({
    actor,
    entityType: 'EXPENSE',
    action: 'CREATE',
    entityId: String(created.id),
    message: `Expense created: ${created.category}`,
    after: created,
  });

  void cacheInvalidatePrefix('expenses');
  return created;
}

export async function updateExpense(
  expenseId: number,
  patch: UpdateExpenseInput,
  actor: ActorContext
) {
  const existing = await getExpense(expenseId);

  await assertDateMutationAllowed(existing.date, 'Expense update');

  // Stored amounts are Decimals; the schema validates plain numbers.
  const merged = createExpenseSchema.parse({
    category: patch.category ?? existing.category,
    description: patch.description ?? existing.description,
    amount: patch.amount ?? Number(existing.amount),
    date: patch.date ?? existing.date,
    isRecurring: patch.isRecurring ?? existing.isRecurring,
    recurringDay:
      patch.recurringDay !== undefined ? patch.recurringDay : (existing.recurringDay ?? undefined),
    notes: patch.notes !== undefined ? patch.notes : (existing.notes ?? undefined),
  });

  if (merged.date !== existing.date) {
    await assertDateMutationAllowed(merged.date, 'Expense date update');
  }

  const updated = await prisma.expense.update({
    where: { id: expenseId },
    data: normalizeExpensePayload(merged),
  });

  await createActivityLog({
    actor,
    entityType: 'EXPENSE',
    action: 'UPDATE',
    entityId: String(updated.id),
    message: `Expense updated: ${updated.category}`,
    before: existing,
    after: updated,
  });

  void cacheInvalidatePrefix('expenses');
  return updated;
}

export async function deleteExpense(expenseId: number, actor: ActorContext) {
  const existing = await getExpense(expenseId);

  await assertDateMutationAllowed(existing.date, 'Expense delete');
  await prisma.expense.delete({ where: { id: expenseId } });

  await createActivityLog({
    actor,
    entityType: 'EXPENSE',
    action: 'DELETE',
    entityId: String(existing.id),
    message: `Expense deleted: ${existing.category}`,
    before: existing,
  });

  void cacheInvalidatePrefix('expenses');
}

export async function deleteAllExpenses(actor: ActorContext) {
  await assertBulkMutationAllowed('expenses', 'Bulk delete of expenses');
  const deleted = await prisma.expense.deleteMany({});

  await createActivityLog({
    actor,
    entityType: 'EXPENSE',
    action: 'BULK_DELETE',
    message: `Deleted all expenses: ${deleted.count}`,
    metadata: { count: deleted.count },
  });

  void cacheInvalidatePrefix('expenses');
  return deleted.count;
}

/** Puts a deleted expense back with its original id, if its month is open. */
export async function restoreExpenseFromSnapshot(snapshot: unknown, actor: ActorContext) {
  const data = snapshotToCreateData('Expense', snapshot) as unknown as Prisma.ExpenseUncheckedCreateInput;
  if (typeof data.id !== 'number') {
    throw new HttpError(400, 'The saved copy of this expense is incomplete.');
  }
  await assertDateMutationAllowed(data.date, 'Expense restore');

  if (await prisma.expense.findUnique({ where: { id: data.id }, select: { id: true } })) {
    throw new HttpError(409, 'This expense already exists.');
  }

  const restored = await prisma.expense.create({ data });
  await createActivityLog({
    actor,
    entityType: 'EXPENSE',
    action: 'RESTORE',
    entityId: String(restored.id),
    message: 'Deleted expense restored',
    after: restored,
  });
  void cacheInvalidatePrefix('expenses');
  return restored;
}
