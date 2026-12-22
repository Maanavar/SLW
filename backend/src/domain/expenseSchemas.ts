import { z } from 'zod';
import { EXPENSE_CATEGORIES } from './constants';
import { isLocalDateString } from '../utils/date';
import { toUpdateSchema } from './partialUpdate';

const localDateSchema = z.string().refine(isLocalDateString, {
  message: 'Date must be in YYYY-MM-DD format.',
});

export const createExpenseSchema = z.object({
  category: z.enum(EXPENSE_CATEGORIES),
  description: z.string().trim().min(1).max(255),
  amount: z.number().positive(),
  date: localDateSchema,
  isRecurring: z.boolean().default(false),
  recurringDay: z.number().int().min(1).max(28).nullable().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
});

export const updateExpenseSchema = toUpdateSchema(createExpenseSchema);

export type CreateExpenseInput = z.infer<typeof createExpenseSchema>;
export type UpdateExpenseInput = z.infer<typeof updateExpenseSchema>;
