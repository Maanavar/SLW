import { access, copyFile, mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { prisma } from '../db/prisma';
import { env } from '../config/env';
import { HttpError } from '../middleware/httpError';
import { cacheInvalidatePrefix } from '../lib/cache';

const BACKUP_FILE_PREFIX = 'slw-backup-';
const BACKUP_FILE_SUFFIX = '.json';
// v2 added tdsRemittances and jobCardPhotos, v3 agentProfiles. Older files lack those keys;
// restore leaves the live tables alone rather than wiping data the file never knew about.
const BACKUP_SCHEMA_VERSION = 3;
const META_PEEK_BYTES = 4096;

export interface BackupListItem {
  fileName: string;
  sizeBytes: number;
  createdAt: string;
  mode: 'manual' | 'scheduled';
  triggeredBy: string | null;
}

interface BackupPayload {
  meta: {
    schemaVersion: number;
    createdAt: string;
    mode: 'manual' | 'scheduled';
    triggeredBy: string | null;
  };
  data: {
    customers: unknown[];
    workTypes: unknown[];
    jobs: unknown[];
    payments: unknown[];
    expenses: unknown[];
    commissionWorkers: unknown[];
    commissionPayments: unknown[];
    activityLogs: unknown[];
    monthLocks: unknown[];
    customerFollowUps: unknown[];
    systemSettings: unknown[];
    tdsRemittances?: unknown[];
    jobCardPhotos?: unknown[];
    agentProfiles?: unknown[];
  };
}

export interface RestoreResult {
  safetyBackup: BackupListItem;
}

export function getBackupDirectoryPath(): string {
  return path.resolve(process.cwd(), env.backupDirectory);
}

async function ensureBackupDirectory() {
  const dir = getBackupDirectoryPath();
  await mkdir(dir, { recursive: true });
  return dir;
}

function buildBackupFileName(mode: 'manual' | 'scheduled', createdAt: string): string {
  const stamp = createdAt
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z')
    .replace('T', 'T');
  return `${BACKUP_FILE_PREFIX}${stamp}-${mode}${BACKUP_FILE_SUFFIX}`;
}

function extractCreatedAtFromFileName(fileName: string): string | null {
  if (!fileName.startsWith(BACKUP_FILE_PREFIX) || !fileName.endsWith(BACKUP_FILE_SUFFIX)) {
    return null;
  }
  const tail = fileName
    .slice(BACKUP_FILE_PREFIX.length, -BACKUP_FILE_SUFFIX.length)
    .split('-')[0];
  const match = /^(\d{8})T(\d{6})Z$/.exec(tail);
  if (!match) {
    return null;
  }
  const y = match[1].slice(0, 4);
  const m = match[1].slice(4, 6);
  const d = match[1].slice(6, 8);
  const hh = match[2].slice(0, 2);
  const mm = match[2].slice(2, 4);
  const ss = match[2].slice(4, 6);
  return `${y}-${m}-${d}T${hh}:${mm}:${ss}Z`;
}

function extractModeFromFileName(fileName: string): 'manual' | 'scheduled' {
  return fileName.includes('-scheduled') ? 'scheduled' : 'manual';
}

// `meta` is serialised first, so the label can be read without loading a file that may now
// carry every DC photo.
async function readTriggeredBy(fullPath: string): Promise<string | null> {
  try {
    const handle = await open(fullPath, 'r');
    try {
      const buffer = Buffer.alloc(META_PEEK_BYTES);
      const { bytesRead } = await handle.read(buffer, 0, META_PEEK_BYTES, 0);
      const head = buffer.subarray(0, bytesRead).toString('utf8');
      const match = /"triggeredBy"\s*:\s*(null|"(?:[^"\\]|\\.)*")/.exec(head);
      if (!match) {
        return null;
      }
      const parsed: unknown = JSON.parse(match[1]);
      return typeof parsed === 'string' ? parsed : null;
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

export async function listBackups(): Promise<BackupListItem[]> {
  const dir = await ensureBackupDirectory();
  const fileNames = await readdir(dir);

  const items = await Promise.all(
    fileNames
      .filter(
        (fileName) =>
          fileName.startsWith(BACKUP_FILE_PREFIX) &&
          fileName.endsWith(BACKUP_FILE_SUFFIX)
      )
      .map(async (fileName) => {
        const fullPath = path.join(dir, fileName);
        const fileStat = await stat(fullPath);
        const triggeredBy = await readTriggeredBy(fullPath);

        return {
          fileName,
          sizeBytes: fileStat.size,
          createdAt:
            extractCreatedAtFromFileName(fileName) ??
            fileStat.mtime.toISOString(),
          mode: extractModeFromFileName(fileName),
          triggeredBy,
        } as BackupListItem;
      })
  );

  return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function copyDirectory(): string | null {
  return env.backupCopyDirectory ? path.resolve(process.cwd(), env.backupCopyDirectory) : null;
}

/**
 * A backup that sits on the same disk as the database dies with it. When BACKUP_COPY_DIRECTORY is
 * set, each backup is also copied there. A failed copy never fails the backup itself — the primary
 * file is already safe — but it is logged so a dead share is noticed.
 */
async function mirrorBackup(fileName: string, fullPath: string, options: { prune: boolean }) {
  const target = copyDirectory();
  if (!target) {
    return;
  }
  try {
    await mkdir(target, { recursive: true });
    const tempPath = path.join(target, `${fileName}.tmp`);
    await copyFile(fullPath, tempPath);
    await rename(tempPath, path.join(target, fileName));
    if (options.prune) {
      await pruneExpiredBackups(target);
    }
  } catch (error) {
    console.error(
      `[backup] Could not copy ${fileName} to BACKUP_COPY_DIRECTORY:`,
      error instanceof Error ? error.message : error
    );
  }
}

async function pruneExpiredBackups(directory?: string) {
  if (env.backupRetentionDays <= 0) {
    return;
  }

  const thresholdMs = Date.now() - env.backupRetentionDays * 24 * 60 * 60 * 1000;
  const dir = directory ?? (await ensureBackupDirectory());
  const files = await readdir(dir);

  await Promise.all(
    files
      .filter(
        (fileName) =>
          fileName.startsWith(BACKUP_FILE_PREFIX) &&
          fileName.endsWith(BACKUP_FILE_SUFFIX)
      )
      .map(async (fileName) => {
        const fullPath = path.join(dir, fileName);
        try {
          const fileStat = await stat(fullPath);
          if (fileStat.mtime.getTime() < thresholdMs) {
            await rm(fullPath, { force: true });
          }
        } catch {
          // ignore stale race conditions
        }
      })
  );
}

async function fileExists(fullPath: string): Promise<boolean> {
  try {
    await access(fullPath);
    return true;
  } catch {
    return false;
  }
}

export async function createBackup(options: {
  mode: 'manual' | 'scheduled';
  triggeredBy?: string | null;
}): Promise<BackupListItem> {
  const dir = await ensureBackupDirectory();

  // File names resolve to the second. Two backups in one second (a pre-restore snapshot right
  // after a manual one) would silently overwrite each other, so step forward until it is free.
  let createdMs = Date.now();
  let createdAt = new Date(createdMs).toISOString();
  let fileName = buildBackupFileName(options.mode, createdAt);
  while (await fileExists(path.join(dir, fileName))) {
    createdMs += 1000;
    createdAt = new Date(createdMs).toISOString();
    fileName = buildBackupFileName(options.mode, createdAt);
  }
  const fullPath = path.join(dir, fileName);

  // One REPEATABLE READ transaction so every table is read at the same instant; separate
  // queries could capture a payment without the job it was just recorded against.
  const [
    customers,
    workTypes,
    jobs,
    payments,
    expenses,
    commissionWorkers,
    commissionPayments,
    activityLogs,
    monthLocks,
    customerFollowUps,
    systemSettings,
    tdsRemittances,
    jobCardPhotoRows,
    agentProfiles,
  ] = await prisma.$transaction(
    [
      prisma.customer.findMany({ orderBy: { id: 'asc' } }),
      prisma.workType.findMany({ orderBy: { id: 'asc' } }),
      prisma.job.findMany({ orderBy: { id: 'asc' } }),
      prisma.payment.findMany({ orderBy: { id: 'asc' } }),
      prisma.expense.findMany({ orderBy: { id: 'asc' } }),
      prisma.commissionWorker.findMany({ orderBy: { id: 'asc' } }),
      prisma.commissionPayment.findMany({ orderBy: { id: 'asc' } }),
      prisma.activityLog.findMany({ orderBy: { id: 'asc' } }),
      prisma.monthLock.findMany({ orderBy: { monthKey: 'asc' } }),
      prisma.customerFollowUp.findMany({ orderBy: { customerId: 'asc' } }),
      prisma.systemSetting.findMany({ orderBy: { key: 'asc' } }),
      prisma.tdsRemittance.findMany({ orderBy: { id: 'asc' } }),
      prisma.jobCardPhoto.findMany({ orderBy: { jobCardId: 'asc' } }),
      prisma.agentProfile.findMany({ orderBy: { id: 'asc' } }),
    ],
    { isolationLevel: 'RepeatableRead' }
  );

  // Buffers would serialise as a number array several times the size of the image.
  const jobCardPhotos = jobCardPhotoRows.map((photo) => ({
    ...photo,
    data: Buffer.from(photo.data).toString('base64'),
  }));

  const payload: BackupPayload = {
    meta: {
      schemaVersion: BACKUP_SCHEMA_VERSION,
      createdAt,
      mode: options.mode,
      triggeredBy: options.triggeredBy ?? null,
    },
    data: {
      customers,
      workTypes,
      jobs,
      payments,
      expenses,
      commissionWorkers,
      commissionPayments,
      activityLogs,
      monthLocks,
      customerFollowUps,
      systemSettings,
      tdsRemittances,
      jobCardPhotos,
      agentProfiles,
    },
  };

  // Write-then-rename so a crash mid-write never leaves a truncated file that looks restorable.
  const tempPath = `${fullPath}.tmp`;
  await writeFile(tempPath, JSON.stringify(payload), 'utf8');
  await rename(tempPath, fullPath);
  // A backup of an empty database must never push out the older ones that hold the books.
  const holdsData = customers.length > 0 || jobs.length > 0;
  if (holdsData) {
    await pruneExpiredBackups();
  }
  await mirrorBackup(fileName, fullPath, { prune: holdsData });

  const fileStat = await stat(fullPath);
  return {
    fileName,
    sizeBytes: fileStat.size,
    createdAt,
    mode: options.mode,
    triggeredBy: options.triggeredBy ?? null,
  };
}

function ensureSafeBackupFileName(fileNameRaw: string): string {
  const fileName = path.basename(fileNameRaw.trim());
  if (
    !fileName.startsWith(BACKUP_FILE_PREFIX) ||
    !fileName.endsWith(BACKUP_FILE_SUFFIX)
  ) {
    throw new HttpError(400, 'Invalid backup file name.');
  }
  return fileName;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

async function resetSequences() {
  await prisma.$executeRawUnsafe(
    `SELECT setval(pg_get_serial_sequence('"customers"', 'id'), COALESCE((SELECT MAX(id) FROM "customers"), 1), true);`
  );
  await prisma.$executeRawUnsafe(
    `SELECT setval(pg_get_serial_sequence('"work_types"', 'id'), COALESCE((SELECT MAX(id) FROM "work_types"), 1), true);`
  );
  await prisma.$executeRawUnsafe(
    `SELECT setval(pg_get_serial_sequence('"jobs"', 'id'), COALESCE((SELECT MAX(id) FROM "jobs"), 1), true);`
  );
  await prisma.$executeRawUnsafe(
    `SELECT setval(pg_get_serial_sequence('"payments"', 'id'), COALESCE((SELECT MAX(id) FROM "payments"), 1), true);`
  );
  await prisma.$executeRawUnsafe(
    `SELECT setval(pg_get_serial_sequence('"expenses"', 'id'), COALESCE((SELECT MAX(id) FROM "expenses"), 1), true);`
  );
  await prisma.$executeRawUnsafe(
    `SELECT setval(pg_get_serial_sequence('"commission_workers"', 'id'), COALESCE((SELECT MAX(id) FROM "commission_workers"), 1), true);`
  );
  await prisma.$executeRawUnsafe(
    `SELECT setval(pg_get_serial_sequence('"commission_payments"', 'id'), COALESCE((SELECT MAX(id) FROM "commission_payments"), 1), true);`
  );
  await prisma.$executeRawUnsafe(
    `SELECT setval(pg_get_serial_sequence('"activity_logs"', 'id'), COALESCE((SELECT MAX(id) FROM "activity_logs"), 1), true);`
  );
  await prisma.$executeRawUnsafe(
    `SELECT setval(pg_get_serial_sequence('"tds_remittances"', 'id'), COALESCE((SELECT MAX(id) FROM "tds_remittances"), 1), true);`
  );
  await prisma.$executeRawUnsafe(
    `SELECT setval(pg_get_serial_sequence('"agent_profiles"', 'id'), COALESCE((SELECT MAX(id) FROM "agent_profiles"), 1), true);`
  );
}

function decodePhotoRows(rows: unknown[]): never[] {
  return rows.map((row) => {
    const photo = row as { data?: unknown };
    if (typeof photo.data !== 'string') {
      throw new HttpError(400, 'Backup file contains a DC photo without image data.');
    }
    return { ...photo, data: Buffer.from(photo.data, 'base64') };
  }) as never[];
}

export async function restoreBackup(
  fileNameRaw: string,
  options: { triggeredBy?: string | null } = {}
): Promise<RestoreResult> {
  const fileName = ensureSafeBackupFileName(fileNameRaw);
  const dir = await ensureBackupDirectory();
  const fullPath = path.join(dir, fileName);

  let payload: BackupPayload;
  try {
    const text = await readFile(fullPath, 'utf8');
    payload = JSON.parse(text) as BackupPayload;
  } catch {
    throw new HttpError(400, 'Unable to read backup file.');
  }

  const data = payload?.data;
  if (!data || typeof data !== 'object') {
    throw new HttpError(400, 'Backup file format is invalid.');
  }

  // Decoded before anything is deleted so a corrupt photo cannot fail the restore halfway.
  const restoresTds = Array.isArray(data.tdsRemittances);
  const restoresPhotos = Array.isArray(data.jobCardPhotos);
  const restoresAgents = Array.isArray(data.agentProfiles);
  const jobCardPhotos = restoresPhotos ? decodePhotoRows(asArray(data.jobCardPhotos)) : [];

  // Restore replaces every table, so keep an undo point. If the snapshot fails we stop here:
  // restoring without one is exactly the irreversible case this guards against.
  const safetyBackup = await createBackup({
    mode: 'manual',
    triggeredBy: `pre-restore:${options.triggeredBy ?? 'unknown'}`,
  });

  await prisma.$transaction(
    async (tx) => {
      await tx.activityLog.deleteMany({});
      await tx.payment.deleteMany({});
      await tx.job.deleteMany({});
      await tx.expense.deleteMany({});
      await tx.commissionPayment.deleteMany({});
      await tx.commissionWorker.deleteMany({});
      await tx.customerFollowUp.deleteMany({});
      await tx.customer.deleteMany({});
      await tx.workType.deleteMany({});
      await tx.monthLock.deleteMany({});
      await tx.systemSetting.deleteMany({});
      if (restoresTds) {
        await tx.tdsRemittance.deleteMany({});
      }
      if (restoresPhotos) {
        await tx.jobCardPhoto.deleteMany({});
      }
      if (restoresAgents) {
        await tx.agentProfile.deleteMany({});
      }

      const customers = asArray(data.customers);
      if (customers.length > 0) {
        await tx.customer.createMany({ data: customers as never[] });
      }
      const workTypes = asArray(data.workTypes);
      if (workTypes.length > 0) {
        await tx.workType.createMany({ data: workTypes as never[] });
      }
      const commissionWorkers = asArray(data.commissionWorkers);
      if (commissionWorkers.length > 0) {
        await tx.commissionWorker.createMany({ data: commissionWorkers as never[] });
      }
      // Jobs now have a foreign key to their worker. A backup taken before that existed may hold
      // ids of workers that were already gone; the job keeps `commissionWorkerName`, so clear
      // the id rather than refuse the whole restore.
      const restoredWorkerIds = new Set(
        commissionWorkers.map((worker) => (worker as { id?: unknown }).id)
      );
      const jobs = asArray(data.jobs).map((job) => {
        const row = job as { commissionWorkerId?: unknown };
        return row.commissionWorkerId != null && !restoredWorkerIds.has(row.commissionWorkerId)
          ? { ...row, commissionWorkerId: null }
          : row;
      });
      if (jobs.length > 0) {
        await tx.job.createMany({ data: jobs as never[] });
      }
      const payments = asArray(data.payments);
      if (payments.length > 0) {
        await tx.payment.createMany({ data: payments as never[] });
      }
      const expenses = asArray(data.expenses);
      if (expenses.length > 0) {
        await tx.expense.createMany({ data: expenses as never[] });
      }
      const commissionPayments = asArray(data.commissionPayments);
      if (commissionPayments.length > 0) {
        await tx.commissionPayment.createMany({ data: commissionPayments as never[] });
      }
      const activityLogs = asArray(data.activityLogs);
      if (activityLogs.length > 0) {
        await tx.activityLog.createMany({ data: activityLogs as never[] });
      }
      const monthLocks = asArray(data.monthLocks);
      if (monthLocks.length > 0) {
        await tx.monthLock.createMany({ data: monthLocks as never[] });
      }
      const customerFollowUps = asArray(data.customerFollowUps);
      if (customerFollowUps.length > 0) {
        await tx.customerFollowUp.createMany({ data: customerFollowUps as never[] });
      }
      const systemSettings = asArray(data.systemSettings);
      if (systemSettings.length > 0) {
        await tx.systemSetting.createMany({ data: systemSettings as never[] });
      }
      const tdsRemittances = asArray(data.tdsRemittances);
      if (tdsRemittances.length > 0) {
        await tx.tdsRemittance.createMany({ data: tdsRemittances as never[] });
      }
      if (jobCardPhotos.length > 0) {
        await tx.jobCardPhoto.createMany({ data: jobCardPhotos });
      }
      const agentProfiles = asArray(data.agentProfiles);
      if (agentProfiles.length > 0) {
        await tx.agentProfile.createMany({ data: agentProfiles as never[] });
      }
    },
    { timeout: 120_000, maxWait: 10_000 }
  );

  await resetSequences();
  await Promise.all([cacheInvalidatePrefix('jobs'), cacheInvalidatePrefix('payments')]);

  return { safetyBackup };
}

let backupScheduler: NodeJS.Timeout | null = null;

function getNextBackupDelayMs(scheduleTime: string): number {
  const [hourRaw, minuteRaw] = scheduleTime.split(':');
  const hour = Number.parseInt(hourRaw, 10);
  const minute = Number.parseInt(minuteRaw, 10);

  const now = new Date();
  const next = new Date(now);
  next.setHours(hour, minute, 0, 0);
  if (next.getTime() <= now.getTime()) {
    next.setDate(next.getDate() + 1);
  }

  return Math.max(next.getTime() - now.getTime(), 1_000);
}

function queueNextScheduledBackup() {
  if (env.backupScheduleHours <= 0) {
    return;
  }

  const delayMs = getNextBackupDelayMs(env.backupScheduleTime);
  backupScheduler = setTimeout(() => {
    void createBackup({
      mode: 'scheduled',
      triggeredBy: 'backup-scheduler',
    })
      .catch((error) => {
        console.error('Scheduled backup failed:', error);
      })
      .finally(() => {
        queueNextScheduledBackup();
      });
  }, delayMs);
}

const CATCH_UP_AFTER_MS = 24 * 60 * 60 * 1000;

/** The shop PC is often off at the scheduled time, so a missed day is made up at the next start. */
export async function runMissedBackup(now = Date.now()): Promise<BackupListItem | null> {
  const [latest] = await listBackups();
  if (latest && now - new Date(latest.createdAt).getTime() < CATCH_UP_AFTER_MS) {
    return null;
  }
  return createBackup({ mode: 'scheduled', triggeredBy: 'backup-catch-up' });
}

export function startBackupScheduler() {
  if (backupScheduler || env.backupScheduleHours <= 0) {
    return;
  }
  void runMissedBackup().catch((error) => {
    console.error('Catch-up backup failed:', error);
  });
  queueNextScheduledBackup();
}

export function stopBackupScheduler() {
  if (!backupScheduler) {
    return;
  }
  clearTimeout(backupScheduler);
  backupScheduler = null;
}
