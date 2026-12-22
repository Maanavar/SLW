import { z } from 'zod';

/**
 * The update version of a create schema: every field optional, and no defaults.
 *
 * Zod 4's own `.partial()` still fills in defaults for missing keys, so changing only a customer's
 * notes would also have reset their opening balance to 0.
 */
export function toUpdateSchema<Shape extends z.ZodRawShape>(schema: z.ZodObject<Shape>) {
  const shape = Object.fromEntries(
    Object.entries(schema.shape).map(([key, field]) => [
      key,
      z.optional(field instanceof z.ZodDefault ? field.unwrap() : field),
    ])
  );
  return z.object(shape) as unknown as z.ZodObject<{
    [Key in keyof Shape]: z.ZodOptional<Shape[Key]>;
  }>;
}
