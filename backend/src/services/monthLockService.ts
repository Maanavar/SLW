import type { Request } from 'express';
import type { Prisma } from '@prisma/client';
import { prisma } from '../db/prisma';
import { getAuthUser } from '../middleware/auth';
import { HttpError } from '../middleware/httpError';
import { isLocalDateString } from '../utils/date';

const OVERRIDE_SETTING_KEY = 'monthLockOverride';
const MONTH_KEY_REGEX = /^\d{4}-(0[1-9]|1[0-2])$/;

interface MonthLockOverridePayload {
  until: string;
  /** Months the override lifts; absent means every locked month. */
  monthKeys?: string[];
  reason?: string;
  setByUserId?: number | null;
  setByName?: string;
}

export function normalizeMonthKey(monthKeyRaw: string): string {
  const monthKey = monthKeyRaw.trim();
  if (!MONTH_KEY_REGEX.test(monthKey)) {
    throw new HttpError(400, 'Month key must be in YYYY-MM format.');
  }
  return monthKey;
}

export function monthKeyFromDate(localDate: string): string {
  if (!isLocalDateString(localDate)) {
    throw new HttpError(400, `Invalid local date: ${localDate}`);
  }
  return localDate.slice(0, 7);
}

function normalizeOverridePayload(value: unknown): MonthLockOverridePayload | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const payload = value as {
    until?: unknown;
    monthKeys?: unknown;
    reason?: unknown;
    setByUserId?: unknown;
    setByName?: unknown;
  };
  if (typeof payload.until !== 'string') {
    return null;
  }
  const untilMs = Date.parse(payload.until);
  if (!Number.isFinite(untilMs)) {
    return null;
  }
  return {
    until: new Date(untilMs).toISOString(),
    monthKeys: Array.isArray(payload.monthKeys)
      ? payload.monthKeys.filter((key): key is string => typeof key === 'string')
      : undefined,
    reason: typeof payload.reason === 'string' ? payload.reason : undefined,
    setByUserId:
      typeof payload.setByUserId === 'number' ? payload.setByUserId : undefined,
    setByName: typeof payload.setByName === 'string' ? payload.setByName : undefined,
  };
}

export async function getMonthLockOverrideStatus() {
  const setting = await prisma.systemSetting.findUnique({
    where: { key: OVERRIDE_SETTING_KEY },
  });
  const normalized = normalizeOverridePayload(setting?.value);
  if (!normalized) {
    return {
      active: false,
      until: null as string | null,
      monthKeys: null as string[] | null,
      reason: null as string | null,
      setByName: null as string | null,
      remainingMinutes: 0,
    };
  }

  const untilMs = Date.parse(normalized.until);
  const nowMs = Date.now();
  const active = untilMs > nowMs;
  const remainingMinutes = active
    ? Math.max(1, Math.ceil((untilMs - nowMs) / 60000))
    : 0;

  return {
    active,
    until: normalized.until,
    monthKeys: normalized.monthKeys?.length ? normalized.monthKeys : null,
    reason: normalized.reason ?? null,
    setByName: normalized.setByName ?? null,
    remainingMinutes,
  };
}

/** True when an active override lifts every one of these locked months. */
async function overrideCovers(lockedMonthKeys: string[]): Promise<boolean> {
  const status = await getMonthLockOverrideStatus();
  if (!status.active) {
    return false;
  }
  if (!status.monthKeys) {
    return true;
  }
  const scope = new Set(status.monthKeys);
  return lockedMonthKeys.every((key) => scope.has(key));
}

export async function setMonthLockOverride(
  req: Request,
  minutes: number,
  reason?: string,
  monthKeysRaw?: string[]
) {
  if (!Number.isFinite(minutes) || minutes < 1 || minutes > 240) {
    throw new HttpError(400, 'Override minutes must be between 1 and 240.');
  }
  const authUser = getAuthUser(req);
  if (!authUser || authUser.role !== 'admin') {
    throw new HttpError(403, 'Admin access required');
  }

  const monthKeys = monthKeysRaw?.length
    ? [...new Set(monthKeysRaw.map((key) => normalizeMonthKey(key)))].sort()
    : undefined;
  const until = new Date(Date.now() + minutes * 60000).toISOString();
  const value: Prisma.InputJsonValue = {
    until,
    monthKeys,
    reason: reason?.trim() || undefined,
    setByUserId: authUser.id,
    setByName: authUser.name,
  } as unknown as Prisma.InputJsonValue;

  await prisma.systemSetting.upsert({
    where: { key: OVERRIDE_SETTING_KEY },
    create: {
      key: OVERRIDE_SETTING_KEY,
      value,
    },
    update: {
      value,
    },
  });

  return getMonthLockOverrideStatus();
}

export async function clearMonthLockOverride() {
  await prisma.systemSetting.deleteMany({
    where: { key: OVERRIDE_SETTING_KEY },
  });
}

export async function listMonthLocks() {
  return prisma.monthLock.findMany({
    orderBy: { monthKey: 'desc' },
  });
}

export async function lockMonth(req: Request, monthKeyRaw: string, notes?: string) {
  const monthKey = normalizeMonthKey(monthKeyRaw);
  const authUser = getAuthUser(req);
  if (!authUser || authUser.role !== 'admin') {
    throw new HttpError(403, 'Admin access required');
  }
  return prisma.monthLock.upsert({
    where: { monthKey },
    create: {
      monthKey,
      notes: notes?.trim() || null,
      lockedByUserId: authUser.id,
      lockedByName: authUser.name,
    },
    update: {
      notes: notes?.trim() || null,
      lockedByUserId: authUser.id,
      lockedByName: authUser.name,
    },
  });
}

export async function unlockMonth(monthKeyRaw: string) {
  const monthKey = normalizeMonthKey(monthKeyRaw);
  await prisma.monthLock.deleteMany({
    where: { monthKey },
  });
}

async function getLockedMonthsIn(monthKeys: string[]) {
  if (monthKeys.length === 0) {
    return [];
  }
  return prisma.monthLock.findMany({
    where: {
      monthKey: {
        in: monthKeys,
      },
    },
    select: { monthKey: true },
  });
}

async function assertUnlockedMonths(monthKeys: string[], contextLabel: string) {
  const locks = await getLockedMonthsIn(monthKeys);
  if (locks.length === 0) {
    return;
  }

  const lockedKeys = locks.map((lock) => lock.monthKey).sort();
  if (await overrideCovers(lockedKeys)) {
    return;
  }

  throw new HttpError(
    423,
    `${contextLabel} is blocked because month ${lockedKeys.join(', ')} is locked. Enable admin override for ${lockedKeys.length > 1 ? 'those months' : 'that month'} to continue.`
  );
}

export async function assertDateMutationAllowed(
  localDate: string,
  contextLabel: string
) {
  const monthKey = monthKeyFromDate(localDate);
  await assertUnlockedMonths([monthKey], contextLabel);
}

export async function assertDatesMutationAllowed(
  localDates: string[],
  contextLabel: string
) {
  const monthKeys = [...new Set(localDates.map((date) => monthKeyFromDate(date)))];
  await assertUnlockedMonths(monthKeys, contextLabel);
}

/**
 * Opening and advance balances feed every historical balance, invoice and carry-forward for a
 * customer, so editing one rewrites locked months even though no dated row is touched.
 */
export async function assertCustomerBalanceEditAllowed(customerId: number, contextLabel: string) {
  const locks = await prisma.monthLock.findMany({ select: { monthKey: true } });
  if (locks.length === 0) {
    return;
  }

  const affected: string[] = [];
  for (const { monthKey } of locks) {
    const where = { customerId, date: { startsWith: `${monthKey}-` } };
    const [jobs, payments] = await Promise.all([
      prisma.job.count({ where }),
      prisma.payment.count({ where }),
    ]);
    if (jobs + payments > 0) {
      affected.push(monthKey);
    }
  }
  if (affected.length === 0 || (await overrideCovers(affected))) {
    return;
  }

  throw new HttpError(
    423,
    `${contextLabel} is blocked because this customer has records in locked month ${affected.sort().join(', ')}. Enable admin override for ${affected.length > 1 ? 'those months' : 'that month'} to continue.`
  );
}

async function lockedMonthsWithRows(
  entity: 'jobs' | 'payments' | 'expenses'
): Promise<string[]> {
  const locks = await prisma.monthLock.findMany({
    select: { monthKey: true },
  });

  const affected: string[] = [];
  for (const { monthKey } of locks) {
    const where = { date: { startsWith: `${monthKey}-` } };
    const count =
      entity === 'jobs'
        ? await prisma.job.count({ where })
        : entity === 'payments'
          ? await prisma.payment.count({ where })
          : await prisma.expense.count({ where });
    if (count > 0) {
      affected.push(monthKey);
    }
  }
  return affected.sort();
}

export async function assertBulkMutationAllowed(
  entity: 'jobs' | 'payments' | 'expenses',
  contextLabel: string
) {
  const affected = await lockedMonthsWithRows(entity);
  if (affected.length === 0 || (await overrideCovers(affected))) {
    return;
  }

  throw new HttpError(
    423,
    `${contextLabel} is blocked because locked month data exists (${affected.join(', ')}). Enable admin override for ${affected.length > 1 ? 'those months' : 'that month'} to continue.`
  );
}
