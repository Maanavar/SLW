import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../middleware/asyncHandler';
import { getActorFromRequest } from '../services/activityLogService';
import { listRecentlyDeleted, restoreDeleted } from '../services/recycleBinService';
import { parseId } from '../utils/ids';

const listQuerySchema = z.object({
  entityType: z.enum(['JOB', 'PAYMENT', 'EXPENSE']).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

const router = Router();

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const query = listQuerySchema.parse(req.query);
    res.json(await listRecentlyDeleted(query));
  })
);

router.post(
  '/:logId/restore',
  asyncHandler(async (req, res) => {
    const restored = await restoreDeleted(parseId(req.params.logId), getActorFromRequest(req));
    res.status(201).json(restored);
  })
);

export { router as recentlyDeletedRouter };
