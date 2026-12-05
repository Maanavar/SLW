import { Router } from 'express';
import { z } from 'zod';
import {
  createBulkJobsSchema,
  createJobSchema,
  updateJobSchema,
} from '../domain/jobSchemas';
import { asyncHandler } from '../middleware/asyncHandler';
import { HttpError } from '../middleware/httpError';
import { parseId } from '../utils/ids';
import { parseOptionalId } from '../utils/dateRange';
import { getPagination } from '../utils/pagination';
import { getActorFromRequest } from '../services/activityLogService';
import {
  createJob,
  createJobsBulk,
  deleteAllJobs,
  deleteJob,
  getJob,
  listJobs,
  pageJobs,
  updateJob,
} from '../services/jobService';
import { RMP_HANDLER_NAMES, getNextRmpBillNo } from '../services/rmpBillNoService';

const router = Router();

function readFilter(query: Record<string, unknown>) {
  return {
    from: typeof query.from === 'string' ? query.from : undefined,
    to: typeof query.to === 'string' ? query.to : undefined,
    customerId: parseOptionalId(query.customerId),
  };
}

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const { rows, cacheHit } = await listJobs(readFilter(req.query));
    if (cacheHit) {
      res.setHeader('X-Cache', 'HIT');
    }
    res.json(rows);
  })
);

router.get(
  '/page',
  asyncHandler(async (req, res) => {
    res.json(await pageJobs(readFilter(req.query), getPagination(req)));
  })
);

const nextBillNoQuerySchema = z.object({
  handler: z.enum(RMP_HANDLER_NAMES),
});

router.get(
  '/next-bill-no',
  asyncHandler(async (req, res) => {
    const { handler } = nextBillNoQuerySchema.parse(req.query);
    const billNo = await getNextRmpBillNo(handler);
    res.json({ billNo });
  })
);

router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    res.json(await getJob(parseId(req.params.id)));
  })
);

router.post(
  '/',
  asyncHandler(async (req, res) => {
    const payload = createJobSchema.parse(req.body);
    res.status(201).json(await createJob(payload, getActorFromRequest(req)));
  })
);

router.post(
  '/bulk',
  asyncHandler(async (req, res) => {
    const payload = createBulkJobsSchema.parse(req.body);
    res.status(201).json(await createJobsBulk(payload.jobs, getActorFromRequest(req)));
  })
);

router.put(
  '/:id',
  asyncHandler(async (req, res) => {
    const jobId = parseId(req.params.id);
    const payload = updateJobSchema.parse(req.body);
    res.json(await updateJob(jobId, payload, getActorFromRequest(req)));
  })
);

router.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    await deleteJob(parseId(req.params.id), getActorFromRequest(req));
    res.status(204).send();
  })
);

router.delete(
  '/',
  asyncHandler(async (req, res) => {
    if (req.query.all !== 'true') {
      throw new HttpError(400, 'To delete all jobs use query parameter: ?all=true');
    }
    const deleted = await deleteAllJobs(getActorFromRequest(req));
    res.json({ deleted });
  })
);

export { router as jobsRouter };
