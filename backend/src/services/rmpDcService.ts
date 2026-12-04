import { prisma } from '../db/prisma';
import { HttpError } from '../middleware/httpError';
import { RMP_CUSTOMER_WHERE, isRmpCustomerRecord } from './rmpBillNoService';

// RMP reuses DC numbers across dates, but one DC number on one date is one vehicle job.
export async function assertRmpDcNotDuplicated(params: {
  customerId: number;
  dcNo: string | null | undefined;
  dcDate: string | null | undefined;
  jobCardId: string | null;
  excludeJobId?: number;
}): Promise<void> {
  const dcNo = params.dcNo?.trim();
  const dcDate = params.dcDate?.trim();
  if (!dcNo || !dcDate) return;

  const customer = await prisma.customer.findUnique({
    where: { id: params.customerId },
    select: { shortCode: true, name: true },
  });
  if (!customer || !isRmpCustomerRecord(customer)) return;

  const duplicate = await prisma.job.findFirst({
    where: {
      customer: RMP_CUSTOMER_WHERE,
      dcNo,
      dcDate,
      ...(params.excludeJobId ? { id: { not: params.excludeJobId } } : {}),
      ...(params.jobCardId
        ? { OR: [{ jobCardId: { not: params.jobCardId } }, { jobCardId: null }] }
        : {}),
    },
    select: { id: true, jobCardId: true },
  });

  if (duplicate) {
    throw new HttpError(
      409,
      `DC ${dcNo} dated ${dcDate} is already on job card ${duplicate.jobCardId ?? `LEGACY-${duplicate.id}`}. ` +
        'A DC number can repeat only on a different date.'
    );
  }
}
