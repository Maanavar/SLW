import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../db/prisma';
import { asyncHandler } from '../middleware/asyncHandler';
import { HttpError } from '../middleware/httpError';
import { parseId } from '../utils/ids';
import { isLocalDateString } from '../utils/date';
import { createActivityLog, getActorFromRequest } from '../services/activityLogService';

const localDateSchema = z.string().refine(isLocalDateString, {
  message: 'Date must be in YYYY-MM-DD format.',
});

const createRemittanceSchema = z
  .object({
    amount: z.number().positive(),
    date: localDateSchema,
    periodFrom: localDateSchema,
    periodTo: localDateSchema,
    challanNumber: z.string().trim().max(60).nullable().optional(),
    notes: z.string().nullable().optional(),
  })
  .refine((value) => value.periodFrom <= value.periodTo, {
    message: 'periodFrom must not be after periodTo.',
    path: ['periodFrom'],
  });

// .partial() is unavailable on a refined schema, so the update shape is declared separately
// and carries the same ordering rule, applied only when both ends are supplied.
const updateRemittanceSchema = z
  .object({
    amount: z.number().positive().optional(),
    date: localDateSchema.optional(),
    periodFrom: localDateSchema.optional(),
    periodTo: localDateSchema.optional(),
    challanNumber: z.string().trim().max(60).nullable().optional(),
    notes: z.string().nullable().optional(),
  })
  .refine(
    (value) => !value.periodFrom || !value.periodTo || value.periodFrom <= value.periodTo,
    { message: 'periodFrom must not be after periodTo.', path: ['periodFrom'] }
  );

const router = Router();

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const from = typeof req.query.from === 'string' ? req.query.from : undefined;
    const to = typeof req.query.to === 'string' ? req.query.to : undefined;

    const remittances = await prisma.tdsRemittance.findMany({
      where: {
        ...(from || to
          ? {
              date: {
                ...(from ? { gte: from } : {}),
                ...(to ? { lte: to } : {}),
              },
            }
          : {}),
      },
      orderBy: { date: 'desc' },
    });

    res.json(remittances);
  })
);

router.post(
  '/',
  asyncHandler(async (req, res) => {
    const payload = createRemittanceSchema.parse(req.body);
    const actor = getActorFromRequest(req);

    const created = await prisma.tdsRemittance.create({ data: payload });

    await createActivityLog({
      actor,
      entityType: 'TDS_REMITTANCE',
      action: 'CREATE',
      entityId: String(created.id),
      message: `TDS deposit of ${Number(created.amount)} recorded for ${created.periodFrom} to ${created.periodTo}`,
      after: created,
    });

    res.status(201).json(created);
  })
);

router.put(
  '/:id',
  asyncHandler(async (req, res) => {
    const remittanceId = parseId(req.params.id);
    const payload = updateRemittanceSchema.parse(req.body);
    const actor = getActorFromRequest(req);

    const existing = await prisma.tdsRemittance.findUnique({ where: { id: remittanceId } });
    if (!existing) throw new HttpError(404, 'TDS remittance not found');

    const updated = await prisma.tdsRemittance.update({
      where: { id: remittanceId },
      data: payload,
    });

    await createActivityLog({
      actor,
      entityType: 'TDS_REMITTANCE',
      action: 'UPDATE',
      entityId: String(updated.id),
      message: `TDS deposit updated for ${updated.periodFrom} to ${updated.periodTo}`,
      before: existing,
      after: updated,
    });

    res.json(updated);
  })
);

router.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    const remittanceId = parseId(req.params.id);
    const actor = getActorFromRequest(req);

    const existing = await prisma.tdsRemittance.findUnique({ where: { id: remittanceId } });
    if (!existing) throw new HttpError(404, 'TDS remittance not found');

    await prisma.tdsRemittance.delete({ where: { id: remittanceId } });

    await createActivityLog({
      actor,
      entityType: 'TDS_REMITTANCE',
      action: 'DELETE',
      entityId: String(existing.id),
      message: `TDS deposit deleted for ${existing.periodFrom} to ${existing.periodTo}`,
      before: existing,
    });

    res.status(204).send();
  })
);

export { router as tdsRemittancesRouter };
