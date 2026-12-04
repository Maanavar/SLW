import { z } from 'zod';
import { isLocalDateString } from '../utils/date';

const localDateSchema = z.string().refine(isLocalDateString, {
  message: 'Date must be in YYYY-MM-DD format.',
});

// Challan 281 identifies a deposit by the bank's 7-digit BSR code and a serial number; both go
// on the 26Q, so a mistyped one is worth rejecting here rather than at filing time.
const bsrCodeSchema = z
  .string()
  .trim()
  .regex(/^\d{7}$/, 'BSR code is 7 digits.')
  .nullable()
  .optional();
const challanSerialSchema = z
  .string()
  .trim()
  .regex(/^\d{1,5}$/, 'Challan serial no. is up to 5 digits.')
  .nullable()
  .optional();

export const createRemittanceSchema = z
  .object({
    amount: z.number().positive(),
    date: localDateSchema,
    periodFrom: localDateSchema,
    periodTo: localDateSchema,
    challanNumber: z.string().trim().max(60).nullable().optional(),
    bsrCode: bsrCodeSchema,
    challanSerialNo: challanSerialSchema,
    notes: z.string().nullable().optional(),
  })
  .refine((value) => value.periodFrom <= value.periodTo, {
    message: 'periodFrom must not be after periodTo.',
    path: ['periodFrom'],
  });

// .partial() is unavailable on a refined schema, so the update shape is declared separately
// and carries the same ordering rule, applied only when both ends are supplied.
export const updateRemittanceSchema = z
  .object({
    amount: z.number().positive().optional(),
    date: localDateSchema.optional(),
    periodFrom: localDateSchema.optional(),
    periodTo: localDateSchema.optional(),
    challanNumber: z.string().trim().max(60).nullable().optional(),
    bsrCode: bsrCodeSchema,
    challanSerialNo: challanSerialSchema,
    notes: z.string().nullable().optional(),
  })
  .refine(
    (value) => !value.periodFrom || !value.periodTo || value.periodFrom <= value.periodTo,
    { message: 'periodFrom must not be after periodTo.', path: ['periodFrom'] }
  );

export type CreateRemittanceInput = z.infer<typeof createRemittanceSchema>;
export type UpdateRemittanceInput = z.infer<typeof updateRemittanceSchema>;
