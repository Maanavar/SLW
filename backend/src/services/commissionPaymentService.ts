import { prisma } from '../db/prisma';
import type {
  CreateCommissionPaymentInput,
  UpdateCommissionPaymentInput,
} from '../domain/commissionSchemas';
import { HttpError } from '../middleware/httpError';
import { createActivityLog, type ActorContext } from './activityLogService';
import { assertDateMutationAllowed } from './monthLockService';

function asJobIds(value: unknown): number[] {
  return Array.isArray(value)
    ? value.filter((id): id is number => typeof id === 'number' && Number.isInteger(id))
    : [];
}

/**
 * A payout is only valid for a real worker of that customer, and any jobs it claims must be
 * that worker's, that customer's, and not already settled by an earlier payout. Without this
 * the same job's commission could be paid twice, or to the wrong person.
 */
async function resolveWorkerForPayout(params: {
  workerId: number;
  customerId: number;
  jobIds: number[];
  excludePaymentId?: number;
}): Promise<{ workerName: string }> {
  const { workerId, customerId, jobIds, excludePaymentId } = params;

  const worker = await prisma.commissionWorker.findUnique({
    where: { id: workerId },
    select: { name: true, customerId: true },
  });
  if (!worker) {
    throw new HttpError(404, 'Commission worker not found');
  }
  if (worker.customerId !== customerId) {
    throw new HttpError(400, 'Commission worker belongs to a different customer.');
  }

  if (jobIds.length === 0) {
    return { workerName: worker.name };
  }

  const uniqueIds = [...new Set(jobIds)];
  if (uniqueIds.length !== jobIds.length) {
    throw new HttpError(400, 'The same job is listed more than once.');
  }

  const jobs = await prisma.job.findMany({
    where: { id: { in: uniqueIds } },
    select: { id: true, customerId: true, commissionWorkerId: true },
  });
  const missing = uniqueIds.filter((id) => !jobs.some((job) => job.id === id));
  if (missing.length > 0) {
    throw new HttpError(400, `Job(s) not found: ${missing.join(', ')}.`);
  }
  const foreign = jobs.filter(
    (job) => job.customerId !== customerId || job.commissionWorkerId !== workerId
  );
  if (foreign.length > 0) {
    throw new HttpError(
      400,
      `Job(s) ${foreign.map((job) => job.id).join(', ')} are not assigned to this worker for this customer.`
    );
  }

  const earlier = await prisma.commissionPayment.findMany({
    where: { workerId, ...(excludePaymentId ? { id: { not: excludePaymentId } } : {}) },
    select: { jobIds: true },
  });
  const alreadyPaid = new Set(earlier.flatMap((payment) => asJobIds(payment.jobIds)));
  const repeated = uniqueIds.filter((id) => alreadyPaid.has(id));
  if (repeated.length > 0) {
    throw new HttpError(
      409,
      `Commission for job(s) ${repeated.join(', ')} was already paid in an earlier payout.`
    );
  }

  return { workerName: worker.name };
}

export async function listCommissionPayments(filter: { workerId?: number; customerId?: number }) {
  return prisma.commissionPayment.findMany({
    where: {
      ...(filter.workerId ? { workerId: filter.workerId } : {}),
      ...(filter.customerId ? { customerId: filter.customerId } : {}),
    },
    orderBy: { date: 'desc' },
  });
}

export async function createCommissionPayment(
  payload: CreateCommissionPaymentInput,
  actor: ActorContext
) {
  await assertDateMutationAllowed(payload.date, 'Commission payment');

  if (payload.paymentType === 'agent') {
    const agentName = payload.agentName ?? '';
    const createdAgent = await prisma.commissionPayment.create({
      data: {
        workerId: 0,
        workerName: agentName,
        customerId: 0,
        jobIds: [],
        amount: payload.amount,
        date: payload.date,
        notes: payload.notes ?? null,
        paymentType: 'agent',
        agentName,
      },
    });
    await createActivityLog({
      actor,
      entityType: 'COMMISSION_PAYMENT',
      action: 'CREATE',
      entityId: String(createdAgent.id),
      message: `Agent payment of ${Number(createdAgent.amount)} recorded for ${agentName}`,
      after: createdAgent,
    });
    return createdAgent;
  }

  const workerId = payload.workerId ?? 0;
  const customerId = payload.customerId ?? 0;
  const { workerName } = await resolveWorkerForPayout({
    workerId,
    customerId,
    jobIds: payload.jobIds,
  });

  const created = await prisma.commissionPayment.create({
    data: {
      workerId,
      workerName,
      customerId,
      jobIds: payload.jobIds,
      amount: payload.amount,
      date: payload.date,
      notes: payload.notes ?? null,
    },
  });

  await createActivityLog({
    actor,
    entityType: 'COMMISSION_PAYMENT',
    action: 'CREATE',
    entityId: String(created.id),
    message: `Commission payment of ${Number(created.amount)} recorded for worker ${created.workerName}`,
    after: created,
  });

  return created;
}

export async function updateCommissionPayment(
  paymentId: number,
  payload: UpdateCommissionPaymentInput,
  actor: ActorContext
) {
  const existing = await prisma.commissionPayment.findUnique({ where: { id: paymentId } });
  if (!existing) {
    throw new HttpError(404, 'Commission payment not found');
  }

  await assertDateMutationAllowed(existing.date, 'Commission payment update');
  if (payload.date !== undefined) {
    await assertDateMutationAllowed(payload.date, 'Commission payment date update');
  }

  const data: {
    workerId?: number;
    workerName?: string;
    customerId?: number;
    jobIds?: number[];
    amount?: number;
    date?: string;
    notes?: string | null;
    agentName?: string;
  } = {};
  if (payload.amount !== undefined) data.amount = payload.amount;
  if (payload.date !== undefined) data.date = payload.date;
  if (payload.notes !== undefined) data.notes = payload.notes;

  if (existing.paymentType === 'agent') {
    // No worker to validate; only the name, amount, date and notes of an agent payout can change.
    if (payload.agentName !== undefined) {
      data.agentName = payload.agentName;
      data.workerName = payload.agentName;
    }
  } else if (
    // Re-checked only when the claim itself changes, so a note can still be edited on a payout
    // whose worker has since been removed.
    payload.workerId !== undefined ||
    payload.customerId !== undefined ||
    payload.jobIds !== undefined
  ) {
    const workerId = payload.workerId ?? existing.workerId;
    const customerId = payload.customerId ?? existing.customerId;
    const jobIds = payload.jobIds ?? asJobIds(existing.jobIds);
    const { workerName } = await resolveWorkerForPayout({
      workerId,
      customerId,
      jobIds,
      excludePaymentId: paymentId,
    });
    data.workerId = workerId;
    data.workerName = workerName;
    data.customerId = customerId;
    data.jobIds = jobIds;
  }

  const updated = await prisma.commissionPayment.update({ where: { id: paymentId }, data });

  await createActivityLog({
    actor,
    entityType: 'COMMISSION_PAYMENT',
    action: 'UPDATE',
    entityId: String(updated.id),
    message: `Commission payment updated for worker ${updated.workerName}`,
    before: existing,
    after: updated,
  });

  return updated;
}

export async function deleteCommissionPayment(paymentId: number, actor: ActorContext) {
  const existing = await prisma.commissionPayment.findUnique({ where: { id: paymentId } });
  if (!existing) {
    throw new HttpError(404, 'Commission payment not found');
  }

  await assertDateMutationAllowed(existing.date, 'Commission payment delete');
  await prisma.commissionPayment.delete({ where: { id: paymentId } });

  await createActivityLog({
    actor,
    entityType: 'COMMISSION_PAYMENT',
    action: 'DELETE',
    entityId: String(existing.id),
    message: `Commission payment deleted for worker ${existing.workerName}`,
    before: existing,
  });
}
