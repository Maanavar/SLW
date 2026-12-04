import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../middleware/asyncHandler';
import { listActivityLogs } from '../services/logService';

const querySchema = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(100),
  offset: z.coerce.number().int().min(0).default(0),
  entityType: z.string().trim().min(1).max(50).optional(),
  action: z.string().trim().min(1).max(50).optional(),
});

const router = Router();

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const parsed = querySchema.parse({
      limit: req.query.limit,
      offset: req.query.offset,
      entityType: req.query.entityType,
      action: req.query.action,
    });

    res.json(await listActivityLogs(parsed));
  })
);

export { router as logsRouter };
