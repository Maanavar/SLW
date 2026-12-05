import { prisma } from '../db/prisma';
import type {
  CreateCommissionWorkerInput,
  UpdateCommissionWorkerInput,
} from '../domain/commissionSchemas';
import { HttpError } from '../middleware/httpError';
import { createActivityLog, type ActorContext } from './activityLogService';

export async function listCommissionWorkers(customerId?: number) {
  return prisma.commissionWorker.findMany({
    where: customerId ? { customerId } : undefined,
    orderBy: [{ customerId: 'asc' }, { name: 'asc' }],
  });
}

export async function createCommissionWorker(
  payload: CreateCommissionWorkerInput,
  actor: ActorContext
) {
  const customer = await prisma.customer.findUnique({
    where: { id: payload.customerId },
    select: { id: true },
  });
  if (!customer) {
    throw new HttpError(404, 'Customer not found');
  }

  const created = await prisma.commissionWorker.create({ data: payload });

  await createActivityLog({
    actor,
    entityType: 'COMMISSION_WORKER',
    action: 'CREATE',
    entityId: String(created.id),
    message: `Commission worker created: ${created.name}`,
    after: created,
  });

  return created;
}

export async function updateCommissionWorker(
  workerId: number,
  payload: UpdateCommissionWorkerInput,
  actor: ActorContext
) {
  const existing = await prisma.commissionWorker.findUnique({ where: { id: workerId } });
  if (!existing) {
    throw new HttpError(404, 'Commission worker not found');
  }

  const updated = await prisma.commissionWorker.update({ where: { id: workerId }, data: payload });

  await createActivityLog({
    actor,
    entityType: 'COMMISSION_WORKER',
    action: 'UPDATE',
    entityId: String(updated.id),
    message: `Commission worker updated: ${updated.name}`,
    before: existing,
    after: updated,
  });

  return updated;
}

export async function deleteCommissionWorker(workerId: number, actor: ActorContext) {
  const existing = await prisma.commissionWorker.findUnique({ where: { id: workerId } });
  if (!existing) {
    throw new HttpError(404, 'Commission worker not found');
  }

  // Jobs and payouts reference the worker by id with no foreign key, so deleting one that has
  // history would leave them pointing at nothing.
  const [jobs, payouts] = await Promise.all([
    prisma.job.count({ where: { commissionWorkerId: workerId } }),
    prisma.commissionPayment.count({ where: { workerId } }),
  ]);
  if (jobs + payouts > 0) {
    throw new HttpError(
      409,
      'This worker has jobs or commission payments on record. Mark the worker inactive instead of deleting.'
    );
  }

  await prisma.commissionWorker.delete({ where: { id: workerId } });

  await createActivityLog({
    actor,
    entityType: 'COMMISSION_WORKER',
    action: 'DELETE',
    entityId: String(existing.id),
    message: `Commission worker deleted: ${existing.name}`,
    before: existing,
  });
}
