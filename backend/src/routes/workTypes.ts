import { Router } from 'express';
import { createWorkTypeSchema, updateWorkTypeSchema } from '../domain/workTypeSchemas';
import { asyncHandler } from '../middleware/asyncHandler';
import { parseId } from '../utils/ids';
import { getActorFromRequest } from '../services/activityLogService';
import {
  createWorkType,
  deleteWorkType,
  getWorkType,
  listWorkTypes,
  updateWorkType,
} from '../services/workTypeService';

const router = Router();

router.get(
  '/',
  asyncHandler(async (_req, res) => {
    res.json(await listWorkTypes());
  })
);

router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    res.json(await getWorkType(parseId(req.params.id)));
  })
);

router.post(
  '/',
  asyncHandler(async (req, res) => {
    const payload = createWorkTypeSchema.parse(req.body);
    res.status(201).json(await createWorkType(payload, getActorFromRequest(req)));
  })
);

router.put(
  '/:id',
  asyncHandler(async (req, res) => {
    const workTypeId = parseId(req.params.id);
    const payload = updateWorkTypeSchema.parse(req.body);
    res.json(await updateWorkType(workTypeId, payload, getActorFromRequest(req)));
  })
);

router.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    await deleteWorkType(parseId(req.params.id), getActorFromRequest(req));
    res.status(204).send();
  })
);

export { router as workTypesRouter };
