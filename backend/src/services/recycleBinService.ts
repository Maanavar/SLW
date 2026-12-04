import { prisma } from '../db/prisma';
import { HttpError } from '../middleware/httpError';
import { type ActorContext } from './activityLogService';
import { restoreExpenseFromSnapshot } from './expenseService';
import { restoreJobFromSnapshot } from './jobService';
import { restorePaymentFromSnapshot } from './paymentService';

/**
 * "Recently deleted" without soft-delete columns: every single delete already writes the full
 * row to the activity log, so a deleted job, payment or expense can be put back from that copy.
 * Nothing else in the system had to learn about a `deletedAt` flag.
 */
const RESTORABLE = ['JOB', 'PAYMENT', 'EXPENSE'] as const;
type RestorableEntity = (typeof RESTORABLE)[number];

const RESTORE_WINDOW_DAYS = 30;

export interface DeletedItem {
  logId: number;
  entityType: RestorableEntity;
  entityId: number;
  deletedAt: string;
  deletedBy: string | null;
  summary: string;
}

function isRestorable(entityType: string): entityType is RestorableEntity {
  return (RESTORABLE as readonly string[]).includes(entityType);
}

function text(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

function summarise(entityType: RestorableEntity, before: unknown): string {
  const row = (typeof before === 'object' && before !== null ? before : {}) as Record<string, unknown>;
  const amount = Number(row.amount);
  const money = Number.isFinite(amount) ? `₹${amount.toLocaleString('en-IN')}` : '';
  const parts =
    entityType === 'JOB'
      ? [text(row.date), text(row.workTypeName), money, row.jobCardId ? `card ${text(row.jobCardId)}` : '']
      : entityType === 'PAYMENT'
        ? [text(row.date), money, text(row.paymentMode), row.customerId ? `customer #${text(row.customerId)}` : '']
        : [text(row.date), text(row.category), money, text(row.description)];
  return parts.filter(Boolean).join(' · ');
}

async function existingIds(entityType: RestorableEntity, ids: number[]): Promise<Set<number>> {
  const where = { id: { in: ids } };
  const select = { id: true } as const;
  const rows =
    entityType === 'JOB'
      ? await prisma.job.findMany({ where, select })
      : entityType === 'PAYMENT'
        ? await prisma.payment.findMany({ where, select })
        : await prisma.expense.findMany({ where, select });
  return new Set(rows.map((row) => row.id));
}

export async function listRecentlyDeleted(filter: { entityType?: RestorableEntity; limit: number }) {
  const since = new Date(Date.now() - RESTORE_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  const logs = await prisma.activityLog.findMany({
    where: {
      action: 'DELETE',
      entityType: filter.entityType ?? { in: [...RESTORABLE] },
      createdAt: { gte: since },
    },
    orderBy: { createdAt: 'desc' },
    take: filter.limit * 3,
  });

  // The newest deletion of a record wins; an older one would restore a stale copy.
  const seen = new Set<string>();
  const candidates = logs.filter((log) => {
    const key = `${log.entityType}:${log.entityId}`;
    if (seen.has(key) || !isRestorable(log.entityType) || log.entityId === null || log.before === null) {
      return false;
    }
    seen.add(key);
    return Number.isInteger(Number(log.entityId));
  });

  const stillExisting = new Map<RestorableEntity, Set<number>>();
  for (const type of RESTORABLE) {
    const ids = candidates.filter((log) => log.entityType === type).map((log) => Number(log.entityId));
    stillExisting.set(type, ids.length > 0 ? await existingIds(type, ids) : new Set());
  }

  const items: DeletedItem[] = [];
  for (const log of candidates) {
    const type = log.entityType as RestorableEntity;
    const id = Number(log.entityId);
    if (stillExisting.get(type)?.has(id)) continue; // already restored, or the id was re-used
    items.push({
      logId: log.id,
      entityType: type,
      entityId: id,
      deletedAt: log.createdAt.toISOString(),
      deletedBy: log.actorName,
      summary: summarise(type, log.before),
    });
    if (items.length >= filter.limit) break;
  }
  return items;
}

export async function restoreDeleted(logId: number, actor: ActorContext) {
  const log = await prisma.activityLog.findUnique({ where: { id: logId } });
  if (!log || log.action !== 'DELETE' || !isRestorable(log.entityType) || log.before === null) {
    throw new HttpError(404, 'No restorable deletion found for that entry.');
  }

  // A newer deletion of the same record supersedes this one.
  const newer = await prisma.activityLog.findFirst({
    where: {
      action: 'DELETE',
      entityType: log.entityType,
      entityId: log.entityId,
      id: { gt: log.id },
    },
    select: { id: true },
  });
  if (newer) {
    throw new HttpError(409, 'This record was deleted again later; restore the latest deletion instead.');
  }

  switch (log.entityType) {
    case 'JOB':
      return restoreJobFromSnapshot(log.before, actor);
    case 'PAYMENT':
      return restorePaymentFromSnapshot(log.before, actor);
    default:
      return restoreExpenseFromSnapshot(log.before, actor);
  }
}
