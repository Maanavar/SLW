import { z } from 'zod';
import { isLocalDateString } from '../utils/date';
import { toUpdateSchema } from './partialUpdate';

const localDateSchema = z.string().refine(isLocalDateString, {
  message: 'Date must be in YYYY-MM-DD format.',
});

const commissionPaymentBaseSchema = z.object({
  paymentType: z.enum(['worker', 'agent']).default('worker'),
  // Worker payouts only. Agent payouts have no worker or customer, so the UI's placeholder
  // values (-1 / 0) are accepted and ignored there.
  workerId: z.number().int().optional(),
  // Accepted for older clients; a worker payout's stored name always comes from the worker record.
  workerName: z.string().trim().max(120).optional(),
  customerId: z.number().int().optional(),
  agentName: z.string().trim().min(1).max(120).optional(),
  jobIds: z.array(z.number().int().positive()).default([]),
  amount: z.number().positive().max(999_999_999),
  date: localDateSchema,
  notes: z.string().nullable().optional(),
});

export const createCommissionPaymentSchema = commissionPaymentBaseSchema.superRefine((value, ctx) => {
  if (value.paymentType === 'agent') {
    if (!value.agentName) {
      ctx.addIssue({ code: 'custom', path: ['agentName'], message: 'Agent name is required.' });
    }
    return;
  }
  if (!value.workerId || value.workerId < 1) {
    ctx.addIssue({ code: 'custom', path: ['workerId'], message: 'Worker is required.' });
  }
  if (!value.customerId || value.customerId < 1) {
    ctx.addIssue({ code: 'custom', path: ['customerId'], message: 'Customer is required.' });
  }
});

// The payout kind is fixed at creation.
export const updateCommissionPaymentSchema = toUpdateSchema(
  commissionPaymentBaseSchema.omit({ paymentType: true })
);

export type CreateCommissionPaymentInput = z.infer<typeof createCommissionPaymentSchema>;
export type UpdateCommissionPaymentInput = z.infer<typeof updateCommissionPaymentSchema>;

export const createCommissionWorkerSchema = z.object({
  customerId: z.number().int().positive(),
  name: z.string().trim().min(1).max(120),
  shareType: z.enum(['percentage', 'fixed']),
  shareValue: z.number().min(0),
  isActive: z.boolean().default(true),
  isAgent: z.boolean().default(false),
});

export const updateCommissionWorkerSchema = toUpdateSchema(createCommissionWorkerSchema);

export type CreateCommissionWorkerInput = z.infer<typeof createCommissionWorkerSchema>;
export type UpdateCommissionWorkerInput = z.infer<typeof updateCommissionWorkerSchema>;
