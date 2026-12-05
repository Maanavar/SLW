import { Router } from 'express';
import { z } from 'zod';
import { createRemittanceSchema, updateRemittanceSchema } from '../domain/tdsSchemas';
import { isLocalDateString } from '../utils/date';
import { asyncHandler } from '../middleware/asyncHandler';
import { parseId } from '../utils/ids';
import { getActorFromRequest } from '../services/activityLogService';
import {
  createRemittance,
  deleteRemittance,
  listRemittances,
  updateRemittance,
} from '../services/tdsRemittanceService';
import { buildTdsRegister } from '../services/tdsRegisterService';

const registerQuerySchema = z
  .object({
    from: z.string().refine(isLocalDateString, 'from must be YYYY-MM-DD'),
    to: z.string().refine(isLocalDateString, 'to must be YYYY-MM-DD'),
  })
  .refine((value) => value.from <= value.to, { message: 'from must not be after to', path: ['from'] });

const router = Router();

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const from = typeof req.query.from === 'string' ? req.query.from : undefined;
    const to = typeof req.query.to === 'string' ? req.query.to : undefined;
    res.json(await listRemittances(from, to));
  })
);

router.get(
  '/register',
  asyncHandler(async (req, res) => {
    const { from, to } = registerQuerySchema.parse(req.query);
    res.json(await buildTdsRegister(from, to));
  })
);

router.post(
  '/',
  asyncHandler(async (req, res) => {
    const payload = createRemittanceSchema.parse(req.body);
    res.status(201).json(await createRemittance(payload, getActorFromRequest(req)));
  })
);

router.put(
  '/:id',
  asyncHandler(async (req, res) => {
    const remittanceId = parseId(req.params.id);
    const payload = updateRemittanceSchema.parse(req.body);
    res.json(await updateRemittance(remittanceId, payload, getActorFromRequest(req)));
  })
);

router.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    await deleteRemittance(parseId(req.params.id), getActorFromRequest(req));
    res.status(204).send();
  })
);

export { router as tdsRemittancesRouter };
