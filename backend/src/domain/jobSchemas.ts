import { z } from 'zod';
import { PAYMENT_MODES, PAYMENT_STATUSES, WORK_MODES } from './constants';
import { isLocalDateString } from '../utils/date';
import { toUpdateSchema } from './partialUpdate';

const localDateSchema = z.string().refine(isLocalDateString, {
  message: 'Date must be in YYYY-MM-DD format.',
});

export const createJobSchema = z.object({
  customerId: z.number().int().positive(),
  workTypeName: z.string().trim().min(1).max(120),
  workName: z.string().trim().max(60).nullable().optional(),
  quantity: z.number().positive(),
  amount: z.number().min(0),
  commissionAmount: z.number().min(0).default(0),
  commissionWorkerId: z.number().int().positive().nullable().optional(),
  commissionWorkerName: z.string().trim().max(120).nullable().optional(),
  date: localDateSchema,
  paymentStatus: z.enum(PAYMENT_STATUSES).nullable().optional(),
  paymentMode: z.enum(PAYMENT_MODES).nullable().optional(),
  paidAmount: z.number().min(0).nullable().optional(),
  workMode: z.enum(WORK_MODES).nullable().optional(),
  isSpotWork: z.boolean().default(false),
  jobCardId: z.string().trim().max(30).nullable().optional(),
  jobCardLine: z.number().int().positive().nullable().optional(),
  billNo: z.string().trim().max(40).nullable().optional(),
  dcNo: z.string().trim().max(40).nullable().optional(),
  vehicleNo: z.string().trim().max(40).nullable().optional(),
  dcDate: localDateSchema.nullable().optional(),
  dcApproval: z.boolean().nullable().optional(),
  rmpHandler: z.enum(['Bhai', 'Raja', 'Boopathy']).nullable().optional(),
  jobFlowType: z.enum(['slw_work', 'agent_work']).nullable().optional(),
  externalDc: z.boolean().nullable().optional(),
  agentName: z.string().trim().max(120).nullable().optional(),
  agentCommissionAmount: z.number().min(0).nullable().optional(),
  agentTdsAmount: z.number().min(0).nullable().optional(),
  agentSettlementPaidAmount: z.number().min(0).nullable().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
});

export const updateJobSchema = toUpdateSchema(createJobSchema);

export const createBulkJobsSchema = z.object({
  jobs: z.array(createJobSchema).min(1),
});

export type CreateJobInput = z.infer<typeof createJobSchema>;
export type UpdateJobInput = z.infer<typeof updateJobSchema>;
