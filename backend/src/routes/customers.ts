import { Router } from 'express';
import { createCustomerSchema, updateCustomerSchema } from '../domain/customerSchemas';
import { asyncHandler } from '../middleware/asyncHandler';
import { parseId } from '../utils/ids';
import { getActorFromRequest } from '../services/activityLogService';
import {
  createCustomer,
  deleteCustomer,
  getCustomer,
  listCustomers,
  updateCustomer,
} from '../services/customerService';

const router = Router();

router.get(
  '/',
  asyncHandler(async (_req, res) => {
    res.json(await listCustomers());
  })
);

router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    res.json(await getCustomer(parseId(req.params.id)));
  })
);

router.post(
  '/',
  asyncHandler(async (req, res) => {
    const payload = createCustomerSchema.parse(req.body);
    res.status(201).json(await createCustomer(payload, getActorFromRequest(req)));
  })
);

router.put(
  '/:id',
  asyncHandler(async (req, res) => {
    const customerId = parseId(req.params.id);
    const payload = updateCustomerSchema.parse(req.body);
    res.json(await updateCustomer(customerId, payload, getActorFromRequest(req)));
  })
);

router.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    await deleteCustomer(parseId(req.params.id), getActorFromRequest(req));
    res.status(204).send();
  })
);

export { router as customersRouter };
