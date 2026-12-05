import { prisma } from '../db/prisma';
import { HttpError } from '../middleware/httpError';
import { assertDateMutationAllowed } from './monthLockService';
import { isRmpCustomerRecord } from './rmpBillNoService';
import { detectImageType } from '../utils/imageBytes';

export interface JobCardPhotoDto {
  jobCardId: string;
  mimeType: string;
  dataBase64: string;
  createdAt: Date;
}

export async function getJobCardPhoto(jobCardId: string): Promise<JobCardPhotoDto | null> {
  const photo = await prisma.jobCardPhoto.findUnique({ where: { jobCardId } });
  if (!photo) return null;
  return {
    jobCardId: photo.jobCardId,
    mimeType: photo.mimeType,
    dataBase64: Buffer.from(photo.data).toString('base64'),
    createdAt: photo.createdAt,
  };
}

export async function saveJobCardPhoto(
  jobCardId: string,
  payload: { dataBase64: string }
): Promise<{ jobCardId: string; bytes: number; replaced: boolean }> {
  const job = await prisma.job.findFirst({
    where: { jobCardId },
    select: { date: true, customer: { select: { shortCode: true, name: true } } },
  });
  if (!job) {
    throw new HttpError(404, `Job card ${jobCardId} not found.`);
  }
  if (!isRmpCustomerRecord(job.customer)) {
    throw new HttpError(400, 'DC photos are kept only for Ramani Motors job cards.');
  }
  await assertDateMutationAllowed(job.date, 'DC photo upload');

  const data = Buffer.from(payload.dataBase64, 'base64');
  const mimeType = detectImageType(data);
  if (!mimeType) {
    throw new HttpError(400, 'That file is not a JPEG or PNG photo.');
  }
  const existing = await prisma.jobCardPhoto.findUnique({
    where: { jobCardId },
    select: { jobCardId: true },
  });
  await prisma.jobCardPhoto.upsert({
    where: { jobCardId },
    create: { jobCardId, mimeType, data },
    update: { mimeType, data },
  });
  return { jobCardId, bytes: data.length, replaced: Boolean(existing) };
}

export async function deleteJobCardPhotoIfCardEmpty(jobCardId: string | null): Promise<void> {
  if (!jobCardId) return;
  const remaining = await prisma.job.count({ where: { jobCardId } });
  if (remaining === 0) {
    await prisma.jobCardPhoto.deleteMany({ where: { jobCardId } });
  }
}

export async function deleteAllJobCardPhotos(): Promise<void> {
  await prisma.jobCardPhoto.deleteMany({});
}
