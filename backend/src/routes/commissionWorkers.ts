import { Router } from 'express';
import {
  createCommissionWorkerSchema,
  updateCommissionWorkerSchema,
} from '../domain/commissionSchemas';
import { asyncHandler } from '../middleware/asyncHandler';
import { parseId } from '../utils/ids';
import { parseOptionalId } from '../utils/dateRange';
import { getActorFromRequest } from '../services/activityLogService';
import {
  createCommissionWorker,
  deleteCommissionWorker,
  listCommissionWorkers,
  updateCommissionWorker,
} from '../services/commissionWorkerService';

const router = Router();

router.get(
  '/',
  asyncHandler(async (req, res) => {
    res.json(await listCommissionWorkers(parseOptionalId(req.query.customerId)));
  })
);

router.post(
  '/',
  asyncHandler(async (req, res) => {
    const payload = createCommissionWorkerSchema.parse(req.body);
    res.status(201).json(await createCommissionWorker(payload, getActorFromRequest(req)));
  })
);

router.put(
  '/:id',
  asyncHandler(async (req, res) => {
    const workerId = parseId(req.params.id);
    const payload = updateCommissionWorkerSchema.parse(req.body);
    res.json(await updateCommissionWorker(workerId, payload, getActorFromRequest(req)));
  })
);

router.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    await deleteCommissionWorker(parseId(req.params.id), getActorFromRequest(req));
    res.status(204).send();
  })
);

export { router as commissionWorkersRouter };
