import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import './decimalJson';

describe('Decimal JSON serialisation', () => {
  it('serialises Prisma.Decimal as a number, not a string', () => {
    const body = JSON.parse(JSON.stringify({ amount: new Prisma.Decimal('1250.50') })) as { amount: number };
    expect(body.amount).toBe(1250.5);
  });

  it('keeps nested decimals numeric so client-side sums never concatenate', () => {
    const rows = JSON.parse(
      JSON.stringify([{ amount: new Prisma.Decimal('1250.50') }, { amount: new Prisma.Decimal('300') }])
    ) as Array<{ amount: number }>;
    expect(rows.reduce((sum, row) => sum + row.amount, 0)).toBe(1550.5);
  });
});
