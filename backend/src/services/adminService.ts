import { Prisma } from '@prisma/client';
import { prisma } from '../db/prisma';
import { cacheInvalidatePrefix } from '../lib/cache';
import type { ImportLegacyInput, PurgeInput } from '../domain/adminSchemas';
import { HttpError } from '../middleware/httpError';
import { createActivityLog, type ActorContext } from './activityLogService';
import { assertBulkMutationAllowed } from './monthLockService';

export async function importLegacyData(payload: ImportLegacyInput, actor: ActorContext) {
  const currentCounts = await Promise.all([
    prisma.customer.count(),
    prisma.workType.count(),
    prisma.job.count(),
    prisma.payment.count(),
    prisma.expense.count(),
  ]);

  const hasExistingData = currentCounts.some((count) => count > 0);
  if (hasExistingData && !payload.overwrite) {
    throw new HttpError(
      409,
      'Database already has data. Set overwrite=true to replace existing records.'
    );
  }

  const summary = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    if (payload.overwrite) {
      await tx.payment.deleteMany({});
      await tx.job.deleteMany({});
      await tx.expense.deleteMany({});
      await tx.customer.deleteMany({});
      await tx.workType.deleteMany({});
    }

    if (payload.customers.length > 0) {
      await tx.customer.createMany({
        data: payload.customers,
        skipDuplicates: true,
      });
    }

    if (payload.workTypes.length > 0) {
      await tx.workType.createMany({
        data: payload.workTypes.map((wt) => ({
          ...wt,
          isActive: wt.isActive ?? true,
        })),
        skipDuplicates: true,
      });
    }

    if (payload.jobs.length > 0) {
      // Legacy exports carry worker ids from another database; keep only those that exist here.
      const knownWorkerIds = new Set(
        (await tx.commissionWorker.findMany({ select: { id: true } })).map((worker) => worker.id)
      );
      await tx.job.createMany({
        data: payload.jobs.map((job) => ({
          ...job,
          workName: job.workName ?? null,
          commissionWorkerId:
            job.commissionWorkerId != null && knownWorkerIds.has(job.commissionWorkerId)
              ? job.commissionWorkerId
              : null,
          commissionWorkerName: job.commissionWorkerName ?? null,
          paymentStatus: job.paymentStatus ?? null,
          paymentMode: job.paymentMode ?? null,
          paidAmount: job.paidAmount ?? null,
          workMode: job.workMode ?? null,
          isSpotWork: job.isSpotWork ?? false,
          jobCardId: job.jobCardId ?? null,
          jobCardLine: job.jobCardLine ?? null,
          billNo: job.billNo ?? null,
          dcNo: job.dcNo ?? null,
          vehicleNo: job.vehicleNo ?? null,
          dcDate: job.dcDate ?? null,
          dcApproval: job.dcApproval ?? null,
          rmpHandler: job.rmpHandler ?? null,
          jobFlowType: job.jobFlowType ?? null,
          externalDc: job.externalDc ?? false,
          agentName: job.agentName ?? null,
          agentCommissionAmount: job.agentCommissionAmount ?? null,
          agentTdsAmount: job.agentTdsAmount ?? null,
          agentSettlementPaidAmount: job.agentSettlementPaidAmount ?? null,
          notes: job.notes ?? null,
        })),
        skipDuplicates: true,
      });
    }

    if (payload.payments.length > 0) {
      await tx.payment.createMany({
        data: payload.payments.map((payment) => ({
          ...payment,
          breakdown: payment.breakdown ?? Prisma.JsonNull,
          referenceNumber: payment.referenceNumber ?? null,
          paymentForMonth: payment.paymentForMonth ?? null,
          paymentForDate: payment.paymentForDate ?? null,
          paymentForFromDate: payment.paymentForFromDate ?? null,
          notes: payment.notes ?? null,
        })),
        skipDuplicates: true,
      });
    }

    if (payload.expenses.length > 0) {
      await tx.expense.createMany({
        data: payload.expenses.map((expense) => ({
          ...expense,
          isRecurring: expense.isRecurring ?? false,
          recurringDay: expense.isRecurring
            ? expense.recurringDay ?? null
            : null,
          notes: expense.notes ?? null,
        })),
        skipDuplicates: true,
      });
    }

    // Keep serial IDs aligned after explicit-ID imports.
    await tx.$executeRawUnsafe(
      `SELECT setval(pg_get_serial_sequence('"customers"', 'id'), COALESCE((SELECT MAX(id) FROM "customers"), 1), true);`
    );
    await tx.$executeRawUnsafe(
      `SELECT setval(pg_get_serial_sequence('"work_types"', 'id'), COALESCE((SELECT MAX(id) FROM "work_types"), 1), true);`
    );
    await tx.$executeRawUnsafe(
      `SELECT setval(pg_get_serial_sequence('"jobs"', 'id'), COALESCE((SELECT MAX(id) FROM "jobs"), 1), true);`
    );
    await tx.$executeRawUnsafe(
      `SELECT setval(pg_get_serial_sequence('"payments"', 'id'), COALESCE((SELECT MAX(id) FROM "payments"), 1), true);`
    );
    await tx.$executeRawUnsafe(
      `SELECT setval(pg_get_serial_sequence('"expenses"', 'id'), COALESCE((SELECT MAX(id) FROM "expenses"), 1), true);`
    );

    return {
      customers: payload.customers.length,
      workTypes: payload.workTypes.length,
      jobs: payload.jobs.length,
      payments: payload.payments.length,
      expenses: payload.expenses.length,
    };
  });

  await Promise.all([cacheInvalidatePrefix('jobs'), cacheInvalidatePrefix('payments')]);

  await createActivityLog({
    actor,
    entityType: 'SYSTEM',
    action: 'SYSTEM',
    message: 'Legacy data import completed',
    metadata: {
      overwrite: payload.overwrite,
      imported: summary,
    },
  });

  return { ok: true, imported: summary };
}

export async function purgeData(payload: PurgeInput, actor: ActorContext) {
  const allData = payload.scope.allData === true;
  const requestedScope = {
    jobs: allData || payload.scope.jobs === true,
    payments: allData || payload.scope.payments === true,
    expenses: allData || payload.scope.expenses === true,
    customers: allData || payload.scope.customers === true,
    workTypes: allData || payload.scope.workTypes === true,
    logs: allData || payload.scope.logs === true,
  };

  // Customer deletion must also remove dependent records.
  const scope = {
    ...requestedScope,
    ...(requestedScope.customers
      ? {
          jobs: true,
          payments: true,
        }
      : {}),
  };

  if (
    !scope.jobs &&
    !scope.payments &&
    !scope.expenses &&
    !scope.customers &&
    !scope.workTypes &&
    !scope.logs
  ) {
    throw new HttpError(400, 'No scope selected for purge');
  }

  if (scope.jobs) {
    await assertBulkMutationAllowed('jobs', 'Admin purge of jobs');
  }
  if (scope.payments) {
    await assertBulkMutationAllowed('payments', 'Admin purge of payments');
  }
  if (scope.expenses) {
    await assertBulkMutationAllowed('expenses', 'Admin purge of expenses');
  }

  const summary = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    const result = {
      jobs: 0,
      payments: 0,
      expenses: 0,
      customers: 0,
      workTypes: 0,
      logs: 0,
    };

    if (scope.jobs) {
      result.jobs = (await tx.job.deleteMany({})).count;
      await tx.jobCardPhoto.deleteMany({});
    }

    if (scope.payments) {
      result.payments = (await tx.payment.deleteMany({})).count;
    }

    if (scope.expenses) {
      result.expenses = (await tx.expense.deleteMany({})).count;
    }

    if (scope.customers) {
      result.customers = (await tx.customer.deleteMany({})).count;
    }

    if (scope.workTypes) {
      result.workTypes = (await tx.workType.deleteMany({})).count;
    }

    if (scope.logs) {
      result.logs = (await tx.activityLog.deleteMany({})).count;
    }

    return result;
  });

  await Promise.all([cacheInvalidatePrefix('jobs'), cacheInvalidatePrefix('payments')]);

  await createActivityLog({
    actor,
    entityType: 'SYSTEM',
    action: 'PURGE',
    message: 'Admin purge executed',
    metadata: {
      requestedScope,
      effectiveScope: scope,
      summary,
    },
  });

  return { ok: true, requestedScope, scope, summary };
}
