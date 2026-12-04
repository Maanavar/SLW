import { Router } from 'express';
import { createPaymentSchema, updatePaymentSchema } from '../domain/paymentSchemas';
import { asyncHandler } from '../middleware/asyncHandler';
import { HttpError } from '../middleware/httpError';
import { parseId } from '../utils/ids';
import { parseOptionalId } from '../utils/dateRange';
import { getPagination } from '../utils/pagination';
import { getActorFromRequest } from '../services/activityLogService';
import {
  createPayment,
  deleteAllPayments,
  deletePayment,
  getPayment,
  listPayments,
  pagePayments,
  updatePayment,
} from '../services/paymentService';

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
    const { rows, cacheHit } = await listPayments(readFilter(req.query));
    if (cacheHit) {
      res.setHeader('X-Cache', 'HIT');
    }
    res.json(rows);
  })
);

router.get(
  '/page',
  asyncHandler(async (req, res) => {
    res.json(await pagePayments(readFilter(req.query), getPagination(req)));
  })
);

router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    res.json(await getPayment(parseId(req.params.id)));
  })
);

router.post(
  '/',
  asyncHandler(async (req, res) => {
    const payload = createPaymentSchema.parse(req.body);
    res.status(201).json(await createPayment(payload, getActorFromRequest(req)));
  })
);

router.put(
  '/:id',
  asyncHandler(async (req, res) => {
    const paymentId = parseId(req.params.id);
    const payload = updatePaymentSchema.parse(req.body);
    res.json(await updatePayment(paymentId, payload, getActorFromRequest(req)));
  })
);

router.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    await deletePayment(parseId(req.params.id), getActorFromRequest(req));
    res.status(204).send();
  })
);

router.delete(
  '/',
  asyncHandler(async (req, res) => {
    if (req.query.all !== 'true') {
      throw new HttpError(400, 'To delete all payments use query parameter: ?all=true');
    }
    const deleted = await deleteAllPayments(getActorFromRequest(req));
    res.json({ deleted });
  })
);

export { router as paymentsRouter };
