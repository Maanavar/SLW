import { Router } from 'express';
import { createExpenseSchema, updateExpenseSchema } from '../domain/expenseSchemas';
import { asyncHandler } from '../middleware/asyncHandler';
import { HttpError } from '../middleware/httpError';
import { parseId } from '../utils/ids';
import { getPagination } from '../utils/pagination';
import { getActorFromRequest } from '../services/activityLogService';
import {
  createExpense,
  deleteAllExpenses,
  deleteExpense,
  getExpense,
  listExpenses,
  pageExpenses,
  updateExpense,
} from '../services/expenseService';

const router = Router();

function readFilter(query: Record<string, unknown>) {
  return {
    from: typeof query.from === 'string' ? query.from : undefined,
    to: typeof query.to === 'string' ? query.to : undefined,
    category: typeof query.category === 'string' ? query.category : undefined,
    isRecurring: typeof query.isRecurring === 'string' ? query.isRecurring : undefined,
  };
}

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const { rows, cacheHit } = await listExpenses(readFilter(req.query));
    if (cacheHit) {
      res.setHeader('X-Cache', 'HIT');
    }
    res.json(rows);
  })
);

router.get(
  '/page',
  asyncHandler(async (req, res) => {
    res.json(await pageExpenses(readFilter(req.query), getPagination(req)));
  })
);

router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    res.json(await getExpense(parseId(req.params.id)));
  })
);

router.post(
  '/',
  asyncHandler(async (req, res) => {
    const payload = createExpenseSchema.parse(req.body);
    res.status(201).json(await createExpense(payload, getActorFromRequest(req)));
  })
);

router.put(
  '/:id',
  asyncHandler(async (req, res) => {
    const expenseId = parseId(req.params.id);
    const patch = updateExpenseSchema.parse(req.body);
    res.json(await updateExpense(expenseId, patch, getActorFromRequest(req)));
  })
);

router.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    await deleteExpense(parseId(req.params.id), getActorFromRequest(req));
    res.status(204).send();
  })
);

router.delete(
  '/',
  asyncHandler(async (req, res) => {
    if (req.query.all !== 'true') {
      throw new HttpError(400, 'To delete all expenses use query parameter: ?all=true');
    }
    const deleted = await deleteAllExpenses(getActorFromRequest(req));
    res.json({ deleted });
  })
);

export { router as expensesRouter };
