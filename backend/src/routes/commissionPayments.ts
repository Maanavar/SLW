import { Router } from 'express';
import {
  createCommissionPaymentSchema,
  updateCommissionPaymentSchema,
} from '../domain/commissionSchemas';
import { asyncHandler } from '../middleware/asyncHandler';
import { parseId } from '../utils/ids';
import { parseOptionalId } from '../utils/dateRange';
import { getActorFromRequest } from '../services/activityLogService';
import {
  createCommissionPayment,
  deleteCommissionPayment,
  listCommissionPayments,
  updateCommissionPayment,
} from '../services/commissionPaymentService';

const router = Router();

router.get(
  '/',
  asyncHandler(async (req, res) => {
    res.json(
      await listCommissionPayments({
        workerId: parseOptionalId(req.query.workerId),
        customerId: parseOptionalId(req.query.customerId),
      })
    );
  })
);

router.post(
  '/',
  asyncHandler(async (req, res) => {
    const payload = createCommissionPaymentSchema.parse(req.body);
    res.status(201).json(await createCommissionPayment(payload, getActorFromRequest(req)));
  })
);

router.put(
  '/:id',
  asyncHandler(async (req, res) => {
    const paymentId = parseId(req.params.id);
    const payload = updateCommissionPaymentSchema.parse(req.body);
    res.json(await updateCommissionPayment(paymentId, payload, getActorFromRequest(req)));
  })
);

router.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    await deleteCommissionPayment(parseId(req.params.id), getActorFromRequest(req));
    res.status(204).send();
  })
);

export { router as commissionPaymentsRouter };
