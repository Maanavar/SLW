import { Router, type Request } from 'express';
import { CONFIRM_TEXT, importLegacySchema, purgeSchema } from '../domain/adminSchemas';
import { asyncHandler } from '../middleware/asyncHandler';
import { HttpError } from '../middleware/httpError';
import { getActorFromRequest } from '../services/activityLogService';
import { getAuthUser } from '../middleware/auth';
import { importLegacyData, purgeData } from '../services/adminService';

const router = Router();

function assertAdminKey(req: Request) {
  const authUser = getAuthUser(req);
  if (!authUser || authUser.role !== 'admin') {
    throw new HttpError(403, 'Admin access required');
  }
}

router.post(
  '/import-legacy',
  asyncHandler(async (req, res) => {
    assertAdminKey(req);
    const payload = importLegacySchema.parse(req.body);
    res.json(await importLegacyData(payload, getActorFromRequest(req)));
  })
);

router.post(
  '/purge',
  asyncHandler(async (req, res) => {
    const payload = purgeSchema.parse(req.body);

    if (payload.confirmText !== CONFIRM_TEXT) {
      throw new HttpError(400, `Invalid confirmText. Expected: ${CONFIRM_TEXT}`);
    }

    assertAdminKey(req);
    res.json(await purgeData(payload, getActorFromRequest(req)));
  })
);

export { router as adminRouter };
