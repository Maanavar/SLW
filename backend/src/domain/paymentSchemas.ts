import { z } from 'zod';
import { PAYMENT_MODES } from './constants';
import { isLocalDateString } from '../utils/date';
import { toUpdateSchema } from './partialUpdate';

const localDateSchema = z.string().refine(isLocalDateString, {
  message: 'Date must be in YYYY-MM-DD format.',
});

export const breakdownSchema = z
  .object({
    cash: z.number().min(0).optional(),
    upi: z.number().min(0).optional(),
    bank: z.number().min(0).optional(),
    cheque: z.number().min(0).optional(),
  })
  .nullable()
  .optional();

export const createPaymentSchema = z.object({
  customerId: z.number().int().positive(),
  // Decimal(14,2) is the storage limit; this keeps a mistyped extra digit from reaching it.
  amount: z.number().positive().max(999_999_999),
  date: localDateSchema,
  paymentMode: z.enum(PAYMENT_MODES),
  breakdown: breakdownSchema,
  referenceNumber: z.string().trim().max(60).nullable().optional(),
  paymentForMonth: z
    .string()
    .trim()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Month must be in YYYY-MM format.')
    .nullable()
    .optional(),
  paymentForDate: localDateSchema.nullable().optional(),
  paymentForFromDate: localDateSchema.nullable().optional(),
  isAdvance: z.boolean().optional(),
  notes: z.string().max(1000).nullable().optional(),
});

export const updatePaymentSchema = toUpdateSchema(createPaymentSchema);

export type CreatePaymentInput = z.infer<typeof createPaymentSchema>;
export type UpdatePaymentInput = z.infer<typeof updatePaymentSchema>;
