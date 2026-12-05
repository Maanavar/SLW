import { z } from 'zod';

export const createWorkTypeSchema = z.object({
  category: z.string().trim().min(1).max(60),
  name: z.string().trim().min(1).max(120),
  shortCode: z.string().trim().min(1).max(20),
  defaultUnit: z.string().trim().min(1).max(30),
  defaultRate: z.number().min(0),
  isActive: z.boolean().default(true),
});

export const updateWorkTypeSchema = createWorkTypeSchema.partial();

export type CreateWorkTypeInput = z.infer<typeof createWorkTypeSchema>;
export type UpdateWorkTypeInput = z.infer<typeof updateWorkTypeSchema>;
