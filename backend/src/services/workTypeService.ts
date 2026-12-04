import { prisma } from '../db/prisma';
import type { CreateWorkTypeInput, UpdateWorkTypeInput } from '../domain/workTypeSchemas';
import { HttpError } from '../middleware/httpError';
import { createActivityLog, type ActorContext } from './activityLogService';

export async function listWorkTypes() {
  return prisma.workType.findMany({ orderBy: [{ category: 'asc' }, { name: 'asc' }] });
}

export async function getWorkType(workTypeId: number) {
  const workType = await prisma.workType.findUnique({ where: { id: workTypeId } });
  if (!workType) {
    throw new HttpError(404, 'Work type not found');
  }
  return workType;
}

export async function createWorkType(payload: CreateWorkTypeInput, actor: ActorContext) {
  const created = await prisma.workType.create({ data: payload });

  await createActivityLog({
    actor,
    entityType: 'WORK_TYPE',
    action: 'CREATE',
    entityId: String(created.id),
    message: `Work type created: ${created.name}`,
    after: created,
  });

  return created;
}

export async function updateWorkType(
  workTypeId: number,
  payload: UpdateWorkTypeInput,
  actor: ActorContext
) {
  const existing = await getWorkType(workTypeId);
  const updated = await prisma.workType.update({ where: { id: workTypeId }, data: payload });

  await createActivityLog({
    actor,
    entityType: 'WORK_TYPE',
    action: 'UPDATE',
    entityId: String(updated.id),
    message: `Work type updated: ${updated.name}`,
    before: existing,
    after: updated,
  });

  return updated;
}

export async function deleteWorkType(workTypeId: number, actor: ActorContext) {
  const existing = await getWorkType(workTypeId);
  await prisma.workType.delete({ where: { id: workTypeId } });

  await createActivityLog({
    actor,
    entityType: 'WORK_TYPE',
    action: 'DELETE',
    entityId: String(existing.id),
    message: `Work type deleted: ${existing.name}`,
    before: existing,
  });
}
