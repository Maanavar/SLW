import { mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Prisma, type PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type * as BackupService from './backupService';

// Restore wipes every table, so this suite only runs against a database whose name says it is
// disposable. Against a real database it is skipped rather than risked.
const databaseName = (process.env.DATABASE_URL ?? '').split('?')[0].split('/').pop() ?? '';
const isDisposableDatabase = /test/i.test(databaseName);

// The User table is deliberately not backed up: restoring it could lock everyone out.
const MODELS_NOT_BACKED_UP = new Set(['User']);

function backupKeyForModel(modelName: string): string {
  return `${modelName.charAt(0).toLowerCase()}${modelName.slice(1)}s`;
}

describe.skipIf(!isDisposableDatabase)('backup service', () => {
  let backupDir: string;
  let copyDir: string;
  let svc: typeof BackupService;
  let db: PrismaClient;

  async function readData(fileName: string): Promise<Record<string, unknown[]>> {
    const text = await readFile(path.join(backupDir, fileName), 'utf8');
    return (JSON.parse(text) as { data: Record<string, unknown[]> }).data;
  }

  async function wipe() {
    await db.activityLog.deleteMany({});
    await db.payment.deleteMany({});
    await db.job.deleteMany({});
    await db.expense.deleteMany({});
    await db.commissionPayment.deleteMany({});
    await db.commissionWorker.deleteMany({});
    await db.customerFollowUp.deleteMany({});
    await db.customer.deleteMany({});
    await db.workType.deleteMany({});
    await db.monthLock.deleteMany({});
    await db.systemSetting.deleteMany({});
    await db.tdsRemittance.deleteMany({});
    await db.jobCardPhoto.deleteMany({});
    await db.agentProfile.deleteMany({});
  }

  beforeAll(async () => {
    backupDir = await mkdtemp(path.join(os.tmpdir(), 'slw-backup-test-'));
    copyDir = await mkdtemp(path.join(os.tmpdir(), 'slw-backup-copy-test-'));
    process.env.BACKUP_DIRECTORY = backupDir;
    process.env.BACKUP_COPY_DIRECTORY = copyDir;
    svc = await import('./backupService');
    db = (await import('../db/prisma')).prisma;
    await wipe();
  }, 30_000);

  afterAll(async () => {
    await wipe();
    await rm(backupDir, { recursive: true, force: true });
    await rm(copyDir, { recursive: true, force: true });
  });

  it('also copies each backup to BACKUP_COPY_DIRECTORY, byte for byte', async () => {
    const created = await svc.createBackup({ mode: 'manual', triggeredBy: 'test' });
    expect(await readdir(copyDir)).toContain(created.fileName);
    const [original, copy] = await Promise.all([
      readFile(path.join(backupDir, created.fileName), 'utf8'),
      readFile(path.join(copyDir, created.fileName), 'utf8'),
    ]);
    expect(copy).toBe(original);
  });

  it('writes a key for every Prisma model, so a new model cannot be forgotten', async () => {
    const created = await svc.createBackup({ mode: 'manual', triggeredBy: 'test' });
    const data = await readData(created.fileName);

    const missing = Object.values(Prisma.ModelName)
      .filter((model) => !MODELS_NOT_BACKED_UP.has(model))
      .map(backupKeyForModel)
      .filter((key) => !Array.isArray(data[key]));

    expect(missing).toEqual([]);
  });

  it('expires old backups only when the new one holds data', async () => {
    const oldName = 'slw-backup-20200202T000000Z-scheduled.json';
    const oldPath = path.join(backupDir, oldName);
    const longAgo = new Date('2020-02-02T00:00:00Z');
    await writeFile(oldPath, '{}', 'utf8');
    await utimes(oldPath, longAgo, longAgo);

    await svc.createBackup({ mode: 'scheduled', triggeredBy: 'test' });
    expect(await readdir(backupDir)).toContain(oldName);

    const customer = await db.customer.create({
      data: { name: 'Prune Co', shortCode: 'PRN', type: 'Monthly' },
    });
    await svc.createBackup({ mode: 'scheduled', triggeredBy: 'test' });
    expect(await readdir(backupDir)).not.toContain(oldName);
    await db.customer.delete({ where: { id: customer.id } });
  }, 60_000);

  it('makes up a missed backup, but not when a recent one exists', async () => {
    const latest = await svc.createBackup({ mode: 'manual', triggeredBy: 'test' });
    const takenAt = new Date(latest.createdAt).getTime();
    expect(await svc.runMissedBackup(takenAt + 60 * 60 * 1000)).toBeNull();
    const madeUp = await svc.runMissedBackup(takenAt + 25 * 60 * 60 * 1000);
    expect(madeUp?.mode).toBe('scheduled');
  }, 60_000);

  it('restores every table exactly, including TDS deposits and DC photos', async () => {
    const customer = await db.customer.create({
      data: { name: 'Round Trip Co', shortCode: 'RT', type: 'Monthly' },
    });
    const worker = await db.commissionWorker.create({
      data: { customerId: customer.id, name: 'W', shareType: 'percentage', shareValue: 100 },
    });
    await db.job.create({
      data: {
        customerId: customer.id,
        workTypeName: 'Turning',
        quantity: 2,
        amount: new Prisma.Decimal('1250.50'),
        date: '2026-11-03',
        jobCardId: 'RT-1',
      },
    });
    await db.payment.create({
      data: { customerId: customer.id, amount: new Prisma.Decimal('300'), date: '2026-11-05', paymentMode: 'Cash' },
    });
    await db.expense.create({
      data: { category: 'Rent', description: 'Shop rent', amount: new Prisma.Decimal('8000'), date: '2026-11-01' },
    });
    await db.commissionPayment.create({
      data: { workerId: worker.id, workerName: 'W', customerId: customer.id, jobIds: [1], amount: new Prisma.Decimal('50'), date: '2026-11-06' },
    });
    await db.tdsRemittance.create({
      data: { amount: new Prisma.Decimal('100'), date: '2026-11-07', periodFrom: '2026-10-01', periodTo: '2026-10-31', challanNumber: 'CH-1' },
    });
    await db.jobCardPhoto.create({
      data: { jobCardId: 'RT-1', mimeType: 'image/jpeg', data: Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x10, 0x7f]) },
    });
    await db.agentProfile.create({ data: { name: 'RT Agent', pan: 'ABCPE1234F', tdsSection: '194C' } });
    await db.customerFollowUp.create({ data: { customerId: customer.id, nextFollowUpDate: '2026-12-10' } });
    await db.monthLock.create({ data: { monthKey: '2026-10' } });
    await db.systemSetting.create({ data: { key: 'roundTrip', value: { ok: true } } });
    await db.workType.create({
      data: { category: 'Turning', name: 'Shaft', shortCode: 'SH', defaultUnit: 'pc', defaultRate: new Prisma.Decimal('75') },
    });
    await db.activityLog.create({ data: { entityType: 'SYSTEM', action: 'SYSTEM', message: 'seed' } });

    const original = await svc.createBackup({ mode: 'manual', triggeredBy: 'test' });
    const before = await readData(original.fileName);
    expect(before.tdsRemittances).toHaveLength(1);
    expect(before.jobCardPhotos).toHaveLength(1);
    expect(before.agentProfiles).toHaveLength(1);

    // Changes made after the backup that a restore must undo.
    await db.tdsRemittance.deleteMany({});
    await db.jobCardPhoto.deleteMany({});
    await db.agentProfile.deleteMany({});
    await db.expense.create({
      data: { category: 'Fuel', description: 'Added later', amount: new Prisma.Decimal('10'), date: '2026-11-09' },
    });

    const { safetyBackup } = await svc.restoreBackup(original.fileName, { triggeredBy: 'tester' });

    const after = await readData((await svc.createBackup({ mode: 'manual', triggeredBy: 'test' })).fileName);
    expect(after).toEqual(before);

    const restoredPhoto = await db.jobCardPhoto.findUnique({ where: { jobCardId: 'RT-1' } });
    expect(Buffer.from(restoredPhoto?.data ?? []).equals(Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x10, 0x7f]))).toBe(true);

    // The pre-restore snapshot holds the state that was just overwritten, so the restore is undoable.
    const safety = await readData(safetyBackup.fileName);
    expect(safety.expenses).toHaveLength(2);
    expect(safety.tdsRemittances).toHaveLength(0);
    expect(safety.agentProfiles).toHaveLength(0);
    expect((await svc.listBackups()).find((b) => b.fileName === safetyBackup.fileName)?.triggeredBy).toBe(
      'pre-restore:tester'
    );

    // Sequences were advanced, so new rows do not collide with restored ids.
    const next = await db.tdsRemittance.create({
      data: { amount: new Prisma.Decimal('1'), date: '2026-11-08', periodFrom: '2026-10-01', periodTo: '2026-10-31' },
    });
    expect(next.id).toBeGreaterThan(1);
  }, 60_000);

  it('leaves TDS and photos untouched when restoring a v1 file that predates them', async () => {
    await db.tdsRemittance.deleteMany({});
    await db.tdsRemittance.create({
      data: { amount: new Prisma.Decimal('5'), date: '2026-11-08', periodFrom: '2026-10-01', periodTo: '2026-10-31' },
    });

    const current = await svc.createBackup({ mode: 'manual', triggeredBy: 'test' });
    const text = await readFile(path.join(backupDir, current.fileName), 'utf8');
    const legacy = JSON.parse(text) as { meta: { schemaVersion: number }; data: Record<string, unknown> };
    legacy.meta.schemaVersion = 1;
    delete legacy.data.tdsRemittances;
    delete legacy.data.jobCardPhotos;
    delete legacy.data.agentProfiles;
    const legacyName = 'slw-backup-20200101T000000Z-manual.json';
    await writeFile(path.join(backupDir, legacyName), JSON.stringify(legacy), 'utf8');

    await svc.restoreBackup(legacyName, { triggeredBy: 'tester' });

    expect(await db.tdsRemittance.count()).toBe(1);
    // An older file knows nothing of agent profiles, so the ones already entered survive.
    expect(await db.agentProfile.count()).toBe(1);
  }, 60_000);
});
