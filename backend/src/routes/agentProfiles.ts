import { Router } from 'express';
import { createAgentProfileSchema, updateAgentProfileSchema } from '../domain/agentProfileSchemas';
import { asyncHandler } from '../middleware/asyncHandler';
import { parseId } from '../utils/ids';
import { getActorFromRequest } from '../services/activityLogService';
import {
  createAgentProfile,
  deleteAgentProfile,
  listAgentProfiles,
  updateAgentProfile,
} from '../services/agentProfileService';

const router = Router();

router.get(
  '/',
  asyncHandler(async (_req, res) => {
    res.json(await listAgentProfiles());
  })
);

router.post(
  '/',
  asyncHandler(async (req, res) => {
    const payload = createAgentProfileSchema.parse(req.body);
    res.status(201).json(await createAgentProfile(payload, getActorFromRequest(req)));
  })
);

router.put(
  '/:id',
  asyncHandler(async (req, res) => {
    const payload = updateAgentProfileSchema.parse(req.body);
    res.json(await updateAgentProfile(parseId(req.params.id), payload, getActorFromRequest(req)));
  })
);

router.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    await deleteAgentProfile(parseId(req.params.id), getActorFromRequest(req));
    res.status(204).send();
  })
);

export { router as agentProfilesRouter };
