import { Router } from 'express';
import { asyncHandler } from '../middleware/asyncHandler';
import { checkDatabase } from '../services/healthService';

const router = Router();

router.get(
  '/',
  asyncHandler(async (_req, res) => {
    res.json({
      status: 'ok',
      service: 'slw-backend',
      timestamp: new Date().toISOString(),
    });
  })
);

router.get(
  '/db',
  asyncHandler(async (_req, res) => {
    await checkDatabase();
    res.json({
      status: 'ok',
      database: 'connected',
      timestamp: new Date().toISOString(),
    });
  })
);

export { router as healthRouter };
