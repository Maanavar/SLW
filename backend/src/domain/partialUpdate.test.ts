import { describe, expect, it } from 'vitest';
import { updateAgentProfileSchema } from './agentProfileSchemas';
import { updateCommissionPaymentSchema, updateCommissionWorkerSchema } from './commissionSchemas';
import { updateCustomerSchema } from './customerSchemas';
import { updateExpenseSchema } from './expenseSchemas';
import { updateJobSchema } from './jobSchemas';
import { updatePaymentSchema } from './paymentSchemas';
import { updateWorkTypeSchema } from './workTypeSchemas';

const schemas = {
  updateAgentProfileSchema,
  updateCommissionPaymentSchema,
  updateCommissionWorkerSchema,
  updateCustomerSchema,
  updateExpenseSchema,
  updateJobSchema,
  updatePaymentSchema,
  updateWorkTypeSchema,
};

describe('update schemas', () => {
  it.each(Object.entries(schemas))('%s adds nothing the request did not send', (_name, schema) => {
    expect(schema.parse({})).toEqual({});
  });

  it('keeps the field rules', () => {
    expect(updateCustomerSchema.parse({ notes: 'x' })).toEqual({ notes: 'x' });
    expect(updateCustomerSchema.safeParse({ advanceBalance: -1 }).success).toBe(false);
    expect(updateJobSchema.safeParse({ commissionAmount: -1 }).success).toBe(false);
  });
});
