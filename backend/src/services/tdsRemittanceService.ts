import { prisma } from '../db/prisma';
import type { CreateRemittanceInput, UpdateRemittanceInput } from '../domain/tdsSchemas';
import { HttpError } from '../middleware/httpError';
import { dateRangeWhere } from '../utils/dateRange';
import { createActivityLog, type ActorContext } from './activityLogService';
import { assertDateMutationAllowed } from './monthLockService';

export async function listRemittances(from?: string, to?: string) {
  return prisma.tdsRemittance.findMany({
    where: dateRangeWhere(from, to),
    orderBy: { date: 'desc' },
  });
}

// A deposit is cash leaving on its deposit date, so that month is the one the lock protects.
export async function createRemittance(payload: CreateRemittanceInput, actor: ActorContext) {
  await assertDateMutationAllowed(payload.date, 'TDS deposit');

  const created = await prisma.tdsRemittance.create({ data: payload });

  await createActivityLog({
    actor,
    entityType: 'TDS_REMITTANCE',
    action: 'CREATE',
    entityId: String(created.id),
    message: `TDS deposit of ${Number(created.amount)} recorded for ${created.periodFrom} to ${created.periodTo}`,
    after: created,
  });

  return created;
}

export async function updateRemittance(
  remittanceId: number,
  payload: UpdateRemittanceInput,
  actor: ActorContext
) {
  const existing = await prisma.tdsRemittance.findUnique({ where: { id: remittanceId } });
  if (!existing) {
    throw new HttpError(404, 'TDS remittance not found');
  }

  await assertDateMutationAllowed(existing.date, 'TDS deposit update');
  if (payload.date !== undefined) {
    await assertDateMutationAllowed(payload.date, 'TDS deposit date update');
  }

  const updated = await prisma.tdsRemittance.update({ where: { id: remittanceId }, data: payload });

  await createActivityLog({
    actor,
    entityType: 'TDS_REMITTANCE',
    action: 'UPDATE',
    entityId: String(updated.id),
    message: `TDS deposit updated for ${updated.periodFrom} to ${updated.periodTo}`,
    before: existing,
    after: updated,
  });

  return updated;
}

export async function deleteRemittance(remittanceId: number, actor: ActorContext) {
  const existing = await prisma.tdsRemittance.findUnique({ where: { id: remittanceId } });
  if (!existing) {
    throw new HttpError(404, 'TDS remittance not found');
  }

  await assertDateMutationAllowed(existing.date, 'TDS deposit delete');
  await prisma.tdsRemittance.delete({ where: { id: remittanceId } });

  await createActivityLog({
    actor,
    entityType: 'TDS_REMITTANCE',
    action: 'DELETE',
    entityId: String(existing.id),
    message: `TDS deposit deleted for ${existing.periodFrom} to ${existing.periodTo}`,
    before: existing,
  });
}
