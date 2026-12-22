import type { Prisma } from '@prisma/client';
import { prisma } from '../db/prisma';
import { cacheGet, cacheSet, cacheInvalidatePrefix } from '../lib/cache';
import {
  assertAgentDeductionsWithinAmount,
  assertJobNotAfterDcDate,
  assertRmpHandlerPresent,
  normalizeJobMoney,
} from '../domain/jobRules';
import type { CreateJobInput, UpdateJobInput } from '../domain/jobSchemas';
import { HttpError } from '../middleware/httpError';
import { dateRangeWhere } from '../utils/dateRange';
import { createActivityLog, type ActorContext } from './activityLogService';
import {
  assertBulkMutationAllowed,
  assertDateMutationAllowed,
  assertDatesMutationAllowed,
} from './monthLockService';
import { RMP_CUSTOMER_WHERE, isRmpCustomerRecord } from './rmpBillNoService';
import { snapshotToCreateData } from '../utils/snapshot';
import { assertRmpDcNotDuplicated } from './rmpDcService';
import { deleteAllJobCardPhotos, deleteJobCardPhotoIfCardEmpty } from './jobCardPhotoService';

type Db = Prisma.TransactionClient;

interface BillCustomer {
  id: number;
  hasBillNo: boolean;
  shortCode: string;
  name: string;
}

export interface JobListFilter {
  from?: string;
  to?: string;
  customerId?: number;
}

// Bill numbers and DC numbers are unique by rule, not by index (they repeat across job-card
// lines and RMP keeps its own book), so the database cannot enforce them. Serialising the
// check and the write behind one advisory lock is what stops two simultaneous saves from
// both passing the check.
const JOB_WRITE_LOCK_KEY = 7_243_001;

async function withJobWriteLock<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${JOB_WRITE_LOCK_KEY}::bigint)`;
      return fn(tx);
    },
    { timeout: 30_000, maxWait: 10_000 }
  );
}

function normalizeOptionalText(value: string | null | undefined): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function toNumber(value: unknown): number {
  return Number(value) || 0;
}

async function loadBillCustomer(db: Db, customerId: number): Promise<BillCustomer> {
  const customer = await db.customer.findUnique({
    where: { id: customerId },
    select: { id: true, hasBillNo: true, shortCode: true, name: true },
  });
  if (!customer) {
    throw new HttpError(404, 'Customer not found');
  }
  return customer;
}

async function assertBillNoConstraints(
  db: Db,
  customer: BillCustomer,
  params: { billNo: string | null; jobCardId: string | null; excludeJobId?: number }
) {
  const { billNo, jobCardId, excludeJobId } = params;

  if (customer.hasBillNo && !billNo) {
    throw new HttpError(400, 'Bill number is required for this customer.');
  }

  if (!billNo) {
    return;
  }

  const duplicate = await db.job.findFirst({
    where: {
      billNo,
      // RMP's bill book is separate: an RMP bill may share a number with another client's.
      customer: isRmpCustomerRecord(customer) ? RMP_CUSTOMER_WHERE : { NOT: RMP_CUSTOMER_WHERE },
      ...(excludeJobId ? { id: { not: excludeJobId } } : {}),
      ...(jobCardId
        ? {
            OR: [{ jobCardId: { not: jobCardId } }, { jobCardId: null }],
          }
        : {}),
    },
    select: {
      id: true,
      jobCardId: true,
    },
  });

  if (duplicate) {
    throw new HttpError(
      409,
      `Bill number "${billNo}" is already used in job card ${duplicate.jobCardId ?? `LEGACY-${duplicate.id}`}.`
    );
  }
}

async function assertWorkerBelongsToCustomer(
  db: Db,
  workerId: number | null | undefined,
  customerId: number
) {
  if (!workerId) {
    return;
  }
  const worker = await db.commissionWorker.findUnique({
    where: { id: workerId },
    select: { customerId: true },
  });
  if (!worker) {
    throw new HttpError(400, 'Commission worker not found.');
  }
  if (worker.customerId !== customerId) {
    throw new HttpError(400, 'Commission worker belongs to a different customer.');
  }
}

export async function listJobs(filter: JobListFilter) {
  const { from, to, customerId } = filter;
  const cacheKey = `jobs:${from ?? '*'}:${to ?? '*'}:${customerId ?? '*'}`;
  const cached = await cacheGet(cacheKey);
  if (cached) {
    return { rows: JSON.parse(cached) as unknown, cacheHit: true };
  }

  const jobs = await prisma.job.findMany({
    where: { ...dateRangeWhere(from, to), ...(customerId ? { customerId } : {}) },
    orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
  });

  void cacheSet(cacheKey, JSON.stringify(jobs));
  return { rows: jobs as unknown, cacheHit: false };
}

export async function pageJobs(filter: JobListFilter, page: { limit: number; offset: number }) {
  const where = {
    ...dateRangeWhere(filter.from, filter.to),
    ...(filter.customerId ? { customerId: filter.customerId } : {}),
  };

  const [items, total] = await Promise.all([
    prisma.job.findMany({
      where,
      orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
      take: page.limit,
      skip: page.offset,
    }),
    prisma.job.count({ where }),
  ]);

  return { total, limit: page.limit, offset: page.offset, items };
}

export async function getJob(jobId: number) {
  const job = await prisma.job.findUnique({ where: { id: jobId } });
  if (!job) {
    throw new HttpError(404, 'Job not found');
  }
  return job;
}

export async function createJob(payload: CreateJobInput, actor: ActorContext) {
  await assertDateMutationAllowed(payload.date, 'Job creation');
  const billNo = normalizeOptionalText(payload.billNo);
  const jobCardId = normalizeOptionalText(payload.jobCardId);

  const created = await withJobWriteLock(async (tx) => {
    const customer = await loadBillCustomer(tx, payload.customerId);
    await assertBillNoConstraints(tx, customer, { billNo, jobCardId });
    await assertRmpDcNotDuplicated({
      customerId: payload.customerId,
      dcNo: payload.dcNo,
      dcDate: payload.dcDate,
      jobCardId,
      db: tx,
    });
    if (isRmpCustomerRecord(customer)) {
      assertRmpHandlerPresent(payload.rmpHandler);
      assertJobNotAfterDcDate(payload.date, payload.dcDate);
    }
    await assertWorkerBelongsToCustomer(tx, payload.commissionWorkerId, payload.customerId);

    const money = normalizeJobMoney(
      {
        amount: payload.amount,
        commissionAmount: payload.commissionAmount,
        paidAmount: payload.paidAmount ?? null,
        paymentStatus: payload.paymentStatus ?? null,
        jobFlowType: payload.jobFlowType ?? null,
      },
      { enforcePaidCap: true }
    );
    if (payload.jobFlowType === 'agent_work') {
      assertAgentDeductionsWithinAmount(
        [
          {
            amount: payload.amount,
            agentCommissionAmount: payload.agentCommissionAmount ?? 0,
            agentTdsAmount: payload.agentTdsAmount ?? 0,
          },
        ],
        'job'
      );
    }

    return tx.job.create({
      data: {
        ...payload,
        billNo,
        jobCardId,
        commissionAmount: money.commissionAmount,
        paymentStatus: money.paymentStatus,
      },
    });
  });

  await createActivityLog({
    actor,
    entityType: 'JOB',
    action: 'CREATE',
    entityId: String(created.id),
    message: `Job created under card ${created.jobCardId ?? 'N/A'}`,
    after: created,
  });

  void cacheInvalidatePrefix('jobs');
  return created;
}

export async function createJobsBulk(jobs: CreateJobInput[], actor: ActorContext) {
  await assertDatesMutationAllowed(
    jobs.map((job) => job.date),
    'Bulk job creation'
  );
  const preparedJobs = jobs.map((job) => ({
    ...job,
    billNo: normalizeOptionalText(job.billNo),
    jobCardId: normalizeOptionalText(job.jobCardId),
  }));

  const created = await withJobWriteLock(async (tx) => {
    const customerIds = [...new Set(preparedJobs.map((job) => job.customerId))];
    const customers = await tx.customer.findMany({
      where: { id: { in: customerIds } },
      select: { id: true, hasBillNo: true, shortCode: true, name: true },
    });
    const customerMap = new Map(customers.map((customer) => [customer.id, customer]));

    preparedJobs.forEach((job, index) => {
      const customer = customerMap.get(job.customerId);
      if (!customer) {
        throw new HttpError(404, `Customer not found for line ${index + 1}.`);
      }
      if (customer.hasBillNo && !job.billNo) {
        throw new HttpError(
          400,
          `Bill number is required for line ${index + 1} (customer with bill-number workflow).`
        );
      }
      if (isRmpCustomerRecord(customer)) {
        assertRmpHandlerPresent(job.rmpHandler);
        assertJobNotAfterDcDate(job.date, job.dcDate);
      }
    });

    for (const job of preparedJobs) {
      await assertWorkerBelongsToCustomer(tx, job.commissionWorkerId, job.customerId);
    }

    // Agent deductions are entered once per card (on its first line), so judge the card's total.
    const agentCards = new Map<string, typeof preparedJobs>();
    preparedJobs.forEach((job, index) => {
      if (job.jobFlowType !== 'agent_work') return;
      const key = job.jobCardId ?? `line-${index}`;
      agentCards.set(key, [...(agentCards.get(key) ?? []), job]);
    });
    for (const [key, lines] of agentCards) {
      assertAgentDeductionsWithinAmount(
        lines.map((line) => ({
          amount: line.amount,
          agentCommissionAmount: line.agentCommissionAmount ?? 0,
          agentTdsAmount: line.agentTdsAmount ?? 0,
        })),
        key.startsWith('line-') ? 'job' : `card ${key}`
      );
    }

    const uniqueBillNos = [
      ...new Set(
        preparedJobs.map((job) => job.billNo).filter((value): value is string => Boolean(value))
      ),
    ];
    for (const billNo of uniqueBillNos) {
      const billRows = preparedJobs.filter((job) => job.billNo === billNo);
      const cardIds = [...new Set(billRows.map((job) => job.jobCardId || ''))];
      const customerIdsForBill = [...new Set(billRows.map((job) => job.customerId))];

      if (cardIds.length > 1) {
        throw new HttpError(
          400,
          `Bill number "${billNo}" is used for multiple job cards in this request.`
        );
      }
      if (customerIdsForBill.length > 1) {
        throw new HttpError(
          400,
          `Bill number "${billNo}" is used for multiple customers in this request.`
        );
      }

      const customer = customerMap.get(billRows[0].customerId);
      if (!customer) {
        throw new HttpError(404, 'Customer not found');
      }
      await assertBillNoConstraints(tx, customer, {
        billNo,
        jobCardId: cardIds[0] || null,
      });
    }

    const checkedDcCards = new Set<string>();
    for (const job of preparedJobs) {
      const key = `${job.jobCardId ?? ''}|${job.dcNo ?? ''}|${job.dcDate ?? ''}`;
      if (checkedDcCards.has(key)) continue;
      checkedDcCards.add(key);
      await assertRmpDcNotDuplicated({
        customerId: job.customerId,
        dcNo: job.dcNo,
        dcDate: job.dcDate,
        jobCardId: job.jobCardId,
        db: tx,
      });
    }

    const rows: Awaited<ReturnType<typeof tx.job.create>>[] = [];
    for (const job of preparedJobs) {
      const money = normalizeJobMoney(
        {
          amount: job.amount,
          commissionAmount: job.commissionAmount,
          paidAmount: job.paidAmount ?? null,
          paymentStatus: job.paymentStatus ?? null,
          jobFlowType: job.jobFlowType ?? null,
        },
        { enforcePaidCap: true }
      );
      rows.push(
        await tx.job.create({
          data: { ...job, commissionAmount: money.commissionAmount, paymentStatus: money.paymentStatus },
        })
      );
    }
    return rows;
  });

  const cardId = created[0]?.jobCardId ?? null;
  await createActivityLog({
    actor,
    entityType: 'JOB',
    action: 'CREATE',
    entityId: cardId ?? null,
    message: `Bulk jobs created: ${created.length} line(s)`,
    metadata: {
      count: created.length,
      jobCardId: cardId,
    },
  });

  void cacheInvalidatePrefix('jobs');
  return created;
}

export async function updateJob(jobId: number, payload: UpdateJobInput, actor: ActorContext) {
  const existing = await prisma.job.findUnique({ where: { id: jobId } });
  if (!existing) {
    throw new HttpError(404, 'Job not found');
  }

  await assertDateMutationAllowed(existing.date, 'Job update');
  if (payload.date !== undefined) {
    await assertDateMutationAllowed(payload.date, 'Job date update');
  }

  const effectiveCustomerId = payload.customerId ?? existing.customerId;
  const effectiveBillNo =
    payload.billNo !== undefined
      ? normalizeOptionalText(payload.billNo)
      : normalizeOptionalText(existing.billNo);
  const effectiveJobCardId =
    payload.jobCardId !== undefined
      ? normalizeOptionalText(payload.jobCardId)
      : normalizeOptionalText(existing.jobCardId);

  const updated = await withJobWriteLock(async (tx) => {
    const customer = await loadBillCustomer(tx, effectiveCustomerId);
    await assertBillNoConstraints(tx, customer, {
      billNo: effectiveBillNo,
      jobCardId: effectiveJobCardId,
      excludeJobId: existing.id,
    });
    // Checked only when the DC changes, so cards saved before this rule stay editable.
    const effectiveDcNo = payload.dcNo !== undefined ? payload.dcNo : existing.dcNo;
    const effectiveDcDate = payload.dcDate !== undefined ? payload.dcDate : existing.dcDate;
    if (
      (effectiveDcNo ?? null) !== (existing.dcNo ?? null) ||
      (effectiveDcDate ?? null) !== (existing.dcDate ?? null)
    ) {
      await assertRmpDcNotDuplicated({
        customerId: effectiveCustomerId,
        dcNo: effectiveDcNo,
        dcDate: effectiveDcDate,
        jobCardId: effectiveJobCardId,
        excludeJobId: existing.id,
        db: tx,
      });
    }

    // Only when the worker or customer changes, so rows saved before this rule stay editable.
    if (
      payload.commissionWorkerId &&
      (payload.commissionWorkerId !== existing.commissionWorkerId ||
        effectiveCustomerId !== existing.customerId)
    ) {
      await assertWorkerBelongsToCustomer(tx, payload.commissionWorkerId, effectiveCustomerId);
    }

    const moneyFields = [
      payload.amount,
      payload.commissionAmount,
      payload.paidAmount,
      payload.paymentStatus,
      payload.jobFlowType,
    ];
    const data: Prisma.JobUncheckedUpdateInput = {
      ...payload,
      ...(payload.billNo !== undefined ? { billNo: effectiveBillNo } : {}),
      ...(payload.jobCardId !== undefined ? { jobCardId: effectiveJobCardId } : {}),
    };

    if (moneyFields.some((value) => value !== undefined)) {
      const mergedPaid =
        payload.paidAmount !== undefined
          ? payload.paidAmount
          : existing.paidAmount === null
            ? null
            : toNumber(existing.paidAmount);
      const money = normalizeJobMoney(
        {
          amount: payload.amount ?? toNumber(existing.amount),
          commissionAmount: payload.commissionAmount ?? toNumber(existing.commissionAmount),
          paidAmount: mergedPaid,
          paymentStatus:
            payload.paymentStatus !== undefined ? payload.paymentStatus : existing.paymentStatus,
          jobFlowType:
            payload.jobFlowType !== undefined ? payload.jobFlowType : existing.jobFlowType,
        },
        // An edit that does not touch the settlement must not be blocked by one recorded earlier.
        { enforcePaidCap: payload.paidAmount !== undefined && payload.paidAmount !== null }
      );
      data.commissionAmount = money.commissionAmount;
      if (mergedPaid !== null) {
        data.paymentStatus = money.paymentStatus;
      }
    }

    return tx.job.update({ where: { id: jobId }, data });
  });

  await createActivityLog({
    actor,
    entityType: 'JOB',
    action: 'UPDATE',
    entityId: String(updated.id),
    message: `Job updated under card ${updated.jobCardId ?? 'N/A'}`,
    before: existing,
    after: updated,
  });

  void cacheInvalidatePrefix('jobs');
  return updated;
}

export async function deleteJob(jobId: number, actor: ActorContext) {
  const existing = await prisma.job.findUnique({ where: { id: jobId } });
  if (!existing) {
    throw new HttpError(404, 'Job not found');
  }

  await assertDateMutationAllowed(existing.date, 'Job delete');

  await prisma.job.delete({ where: { id: jobId } });
  await deleteJobCardPhotoIfCardEmpty(existing.jobCardId);

  await createActivityLog({
    actor,
    entityType: 'JOB',
    action: 'DELETE',
    entityId: String(existing.id),
    message: `Job deleted under card ${existing.jobCardId ?? 'N/A'}`,
    before: existing,
  });

  void cacheInvalidatePrefix('jobs');
}

/**
 * Puts a deleted job back exactly as it was (same id), under the same rules a new job faces:
 * the month must be open, the customer must still exist, and its bill / DC number must not
 * have been taken in the meantime. A commission worker that no longer exists is cleared — the
 * line keeps `commissionWorkerName`. The DC photo is not brought back; it was removed with the
 * card's last line.
 */
export async function restoreJobFromSnapshot(snapshot: unknown, actor: ActorContext) {
  const data = snapshotToCreateData('Job', snapshot) as unknown as Prisma.JobUncheckedCreateInput;
  if (typeof data.id !== 'number') {
    throw new HttpError(400, 'The saved copy of this job is incomplete.');
  }
  await assertDateMutationAllowed(data.date, 'Job restore');

  const restored = await withJobWriteLock(async (tx) => {
    if (await tx.job.findUnique({ where: { id: data.id }, select: { id: true } })) {
      throw new HttpError(409, 'This job already exists.');
    }
    const customer = await loadBillCustomer(tx, data.customerId).catch((error: unknown) => {
      if (error instanceof HttpError && error.statusCode === 404) {
        throw new HttpError(409, 'The customer of this job no longer exists.');
      }
      throw error;
    });
    await assertBillNoConstraints(tx, customer, {
      billNo: data.billNo ?? null,
      jobCardId: data.jobCardId ?? null,
    });
    await assertRmpDcNotDuplicated({
      customerId: data.customerId,
      dcNo: data.dcNo,
      dcDate: data.dcDate,
      jobCardId: data.jobCardId ?? null,
      db: tx,
    });
    if (data.commissionWorkerId) {
      const worker = await tx.commissionWorker.findUnique({
        where: { id: data.commissionWorkerId },
        select: { id: true },
      });
      if (!worker) data.commissionWorkerId = null;
    }
    return tx.job.create({ data });
  });

  await createActivityLog({
    actor,
    entityType: 'JOB',
    action: 'RESTORE',
    entityId: String(restored.id),
    message: `Deleted job restored under card ${restored.jobCardId ?? 'N/A'}`,
    after: restored,
  });
  void cacheInvalidatePrefix('jobs');
  return restored;
}

export async function deleteAllJobs(actor: ActorContext) {
  await assertBulkMutationAllowed('jobs', 'Bulk delete of jobs');
  const deleted = await prisma.job.deleteMany({});
  await deleteAllJobCardPhotos();

  await createActivityLog({
    actor,
    entityType: 'JOB',
    action: 'BULK_DELETE',
    message: `Deleted all jobs: ${deleted.count}`,
    metadata: { count: deleted.count },
  });

  void cacheInvalidatePrefix('jobs');
  return deleted.count;
}
