import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { asyncHandler } from '../middleware/asyncHandler';
import { createActivityLog, getActorFromRequest } from '../services/activityLogService';
import { getJobCardPhoto, saveJobCardPhoto } from '../services/jobCardPhotoService';
import { getScanMode, scanRmpBill } from '../services/rmpBillScanService';

// Photos are downscaled in the browser to ~200-400 KB; the cap keeps a request under the 2 MB JSON limit.
const MAX_BASE64_LENGTH = 1_900_000;

const imageSchema = z.object({
  mediaType: z.enum(['image/jpeg', 'image/png']),
  dataBase64: z
    .string()
    .min(1)
    .max(MAX_BASE64_LENGTH, 'Photo is too large.')
    .regex(/^[A-Za-z0-9+/]+=*$/, 'Photo data must be base64.'),
});

const jobCardIdSchema = z.string().trim().min(1).max(30);

// Each Claude scan costs money; this stops a stuck button or script from running up a bill.
const scanRateLimit = rateLimit({
  windowMs: 60 * 1000,
  max: 12,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many DC scans in a minute. Wait a moment and try again.' },
});

const router = Router();

router.get(
  '/scan-status',
  asyncHandler(async (_req, res) => {
    res.json({ mode: getScanMode() });
  })
);

router.post(
  '/scan-rmp',
  scanRateLimit,
  asyncHandler(async (req, res) => {
    const image = imageSchema.parse(req.body);
    const result = await scanRmpBill(image);
    res.json(result);
  })
);

router.get(
  '/:jobCardId',
  asyncHandler(async (req, res) => {
    const jobCardId = jobCardIdSchema.parse(req.params.jobCardId);
    const photo = await getJobCardPhoto(jobCardId);
    res.json({ photo });
  })
);

router.put(
  '/:jobCardId',
  asyncHandler(async (req, res) => {
    const jobCardId = jobCardIdSchema.parse(req.params.jobCardId);
    const image = imageSchema.parse(req.body);
    const actor = getActorFromRequest(req);

    const saved = await saveJobCardPhoto(jobCardId, { dataBase64: image.dataBase64 });

    await createActivityLog({
      actor,
      entityType: 'JOB',
      action: 'UPSERT',
      entityId: jobCardId,
      message: `DC photo ${saved.replaced ? 'replaced' : 'attached'} on card ${jobCardId}`,
      metadata: { bytes: saved.bytes, replaced: saved.replaced },
    });

    res.json({ jobCardId, bytes: saved.bytes });
  })
);

export { router as jobCardPhotosRouter };
