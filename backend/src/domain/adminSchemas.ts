import { z } from 'zod';
import {
  CUSTOMER_TYPES,
  EXPENSE_CATEGORIES,
  PAYMENT_MODES,
  PAYMENT_STATUSES,
  WORK_MODES,
} from './constants';
import { isLocalDateString } from '../utils/date';

export const CONFIRM_TEXT = 'DELETE ALL DATA';

const localDateSchema = z.string().refine(isLocalDateString, {
  message: 'Date must be in YYYY-MM-DD format.',
});

export const purgeSchema = z.object({
  confirmText: z.string().trim(),
  scope: z
    .object({
      allData: z.boolean().optional(),
      jobs: z.boolean().optional(),
      payments: z.boolean().optional(),
      expenses: z.boolean().optional(),
      customers: z.boolean().optional(),
      workTypes: z.boolean().optional(),
      logs: z.boolean().optional(),
    })
    .default({}),
});

export const importLegacySchema = z.object({
  overwrite: z.boolean().default(false),
  customers: z
    .array(
      z.object({
        id: z.number().int().positive(),
        name: z.string().trim().min(1).max(120),
        shortCode: z.string().trim().max(20).default(''),
        type: z.enum(CUSTOMER_TYPES),
        hasCommission: z.boolean(),
        requiresDc: z.boolean(),
        hasBillNo: z.boolean().optional().default(false),
        advanceBalance: z.number().min(0).optional(),
        openingBalance: z.number().optional(),
        invoiceGroup: z.enum(['rmp', 'ww', 'nm']).nullable().optional(),
        notes: z.string().max(1000).default(''),
        isActive: z.boolean(),
      })
    )
    .default([]),
  workTypes: z
    .array(
      z.object({
        id: z.number().int().positive(),
        category: z.string().trim().min(1).max(60),
        name: z.string().trim().min(1).max(120),
        shortCode: z.string().trim().max(20).default(''),
        defaultUnit: z.string().trim().min(1).max(30),
        defaultRate: z.number().min(0),
        isActive: z.boolean().optional().default(true),
      })
    )
    .default([]),
  jobs: z
    .array(
      z.object({
        id: z.number().int().positive(),
        customerId: z.number().int().positive(),
        workTypeName: z.string().trim().min(1).max(120),
        workName: z.string().trim().max(60).optional(),
        quantity: z.number().positive(),
        amount: z.number().min(0),
        commissionAmount: z.number().min(0).default(0),
        commissionWorkerId: z.number().int().positive().optional(),
        commissionWorkerName: z.string().trim().max(120).optional(),
        date: localDateSchema,
        paymentStatus: z.enum(PAYMENT_STATUSES).optional(),
        paymentMode: z.enum(PAYMENT_MODES).optional(),
        paidAmount: z.number().min(0).optional(),
        workMode: z.enum(WORK_MODES).optional(),
        isSpotWork: z.boolean().optional(),
        jobCardId: z.string().trim().max(30).optional(),
        jobCardLine: z.number().int().positive().optional(),
        billNo: z.string().trim().max(40).optional(),
        dcNo: z.string().trim().max(40).optional(),
        vehicleNo: z.string().trim().max(40).optional(),
        dcDate: localDateSchema.optional(),
        dcApproval: z.boolean().optional(),
        rmpHandler: z.enum(['Bhai', 'Raja', 'Boopathy']).optional(),
        jobFlowType: z.enum(['slw_work', 'agent_work']).optional(),
        externalDc: z.boolean().optional(),
        agentName: z.string().trim().max(120).optional(),
        agentCommissionAmount: z.number().min(0).optional(),
        agentTdsAmount: z.number().min(0).optional(),
        agentSettlementPaidAmount: z.number().min(0).optional(),
        notes: z.string().max(1000).optional(),
      })
    )
    .default([]),
  payments: z
    .array(
      z.object({
        id: z.number().int().positive(),
        customerId: z.number().int().positive(),
        amount: z.number().positive(),
        date: localDateSchema,
        paymentMode: z.enum(PAYMENT_MODES),
        breakdown: z
          .object({
            cash: z.number().min(0).optional(),
            upi: z.number().min(0).optional(),
            bank: z.number().min(0).optional(),
            cheque: z.number().min(0).optional(),
          })
          .nullable()
          .optional(),
        referenceNumber: z.string().trim().max(60).optional(),
        paymentForMonth: z.string().trim().max(20).optional(),
        paymentForDate: localDateSchema.optional(),
        paymentForFromDate: localDateSchema.optional(),
        isAdvance: z.boolean().optional(),
        notes: z.string().max(1000).optional(),
      })
    )
    .default([]),
  expenses: z
    .array(
      z.object({
        id: z.number().int().positive(),
        category: z.enum(EXPENSE_CATEGORIES),
        description: z.string().trim().min(1).max(255),
        amount: z.number().positive(),
        date: localDateSchema,
        isRecurring: z.boolean().optional().default(false),
        recurringDay: z.number().int().min(1).max(28).optional(),
        notes: z.string().max(1000).optional(),
      })
    )
    .default([]),
});

export type ImportLegacyInput = z.infer<typeof importLegacySchema>;
export type PurgeInput = z.infer<typeof purgeSchema>;
