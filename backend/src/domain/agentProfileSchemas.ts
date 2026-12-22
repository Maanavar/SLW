import { z } from 'zod';
import { toUpdateSchema } from './partialUpdate';

export const DEDUCTEE_TYPES = ['individual', 'huf', 'company', 'firm', 'other'] as const;
export type DeducteeType = (typeof DEDUCTEE_TYPES)[number];

const PAN_REGEX = /^[A-Z]{5}[0-9]{4}[A-Z]$/;

// The 4th character of a PAN encodes the holder's status (P person, H HUF, C company, F firm ...).
const DEDUCTEE_TYPE_BY_PAN_LETTER: Record<string, DeducteeType> = {
  P: 'individual',
  H: 'huf',
  C: 'company',
  F: 'firm',
};

export function deducteeTypeFromPan(pan: string | null | undefined): DeducteeType | null {
  if (!pan || !PAN_REGEX.test(pan)) {
    return null;
  }
  return DEDUCTEE_TYPE_BY_PAN_LETTER[pan[3]] ?? 'other';
}

const panSchema = z
  .string()
  .trim()
  .transform((value) => value.toUpperCase())
  .pipe(z.string().regex(PAN_REGEX, 'PAN is 5 letters, 4 digits, 1 letter (e.g. ABCDE1234F).'))
  .nullable()
  .optional();

const sectionSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[0-9]{3}[A-Z]{0,2}$/, 'Section looks like 194C or 194H.')
  .nullable()
  .optional();

export const createAgentProfileSchema = z.object({
  name: z.string().trim().min(1).max(120),
  pan: panSchema,
  deducteeType: z.enum(DEDUCTEE_TYPES).optional(),
  tdsSection: sectionSchema,
  notes: z.string().trim().max(1000).nullable().optional(),
});

export const updateAgentProfileSchema = toUpdateSchema(createAgentProfileSchema);

export type CreateAgentProfileInput = z.infer<typeof createAgentProfileSchema>;
export type UpdateAgentProfileInput = z.infer<typeof updateAgentProfileSchema>;
