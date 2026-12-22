import { z } from 'zod';
import { CUSTOMER_TYPES } from './constants';
import { toUpdateSchema } from './partialUpdate';

export const createCustomerSchema = z.object({
  name: z.string().trim().min(1).max(120),
  shortCode: z.string().trim().min(1).max(20),
  type: z.enum(CUSTOMER_TYPES),
  hasCommission: z.boolean().default(false),
  requiresDc: z.boolean().default(false),
  hasBillNo: z.boolean().default(false),
  advanceBalance: z.number().min(0).default(0),
  // Negative means the customer was already in credit when they were moved onto SLW.
  openingBalance: z.number().default(0),
  invoiceGroup: z.enum(['rmp', 'ww', 'nm']).nullable().optional(),
  notes: z.string().max(1000).default(''),
  isActive: z.boolean().default(true),
});

export const updateCustomerSchema = toUpdateSchema(createCustomerSchema);

export type CreateCustomerInput = z.infer<typeof createCustomerSchema>;
export type UpdateCustomerInput = z.infer<typeof updateCustomerSchema>;
