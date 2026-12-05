import type { Prisma } from '@prisma/client';
import { prisma } from '../db/prisma';
import { HttpError } from '../middleware/httpError';

export const RMP_HANDLER_NAMES = ['Bhai', 'Raja', 'Boopathy'] as const;
export type RmpHandlerName = (typeof RMP_HANDLER_NAMES)[number];

// Each handler group moves to its next thousand-block once the current one is full.
// Bhai and Boopathy share one counter: a Boopathy bill after Bhai's 3014 is 3015.
const RMP_BILL_SERIES: Record<RmpHandlerName, readonly string[]> = {
  Raja: ['2', '4', '6'],
  Bhai: ['3', '5', '7'],
  Boopathy: ['3', '5', '7'],
};

const SERIES_DIGITS = 4;

// Mirrors isRmpCustomer() on the frontend (src/constants/customers.ts).
export const RMP_CUSTOMER_WHERE: Prisma.CustomerWhereInput = {
  OR: [
    { shortCode: { equals: 'rmp', mode: 'insensitive' } },
    { name: { contains: 'ramani motors', mode: 'insensitive' } },
  ],
};

export function isRmpCustomerRecord(customer: { shortCode: string; name: string }): boolean {
  const code = customer.shortCode.trim().toLowerCase().replace(/\s/g, '');
  return code === 'rmp' || customer.name.trim().toLowerCase().includes('ramani motors');
}

export function pickNextBillNo(
  existingBillNos: Iterable<string>,
  prefixes: readonly string[]
): string | null {
  const usedByPrefix = prefixes.map(() => [] as number[]);
  const pattern = new RegExp(`^\\d{${SERIES_DIGITS}}$`);
  for (const value of existingBillNos) {
    const trimmed = value.trim();
    if (!pattern.test(trimmed)) continue;
    const index = prefixes.indexOf(trimmed[0]);
    if (index >= 0) usedByPrefix[index].push(Number(trimmed));
  }

  const firstOf = (prefix: string) => `${prefix}${'0'.repeat(SERIES_DIGITS - 2)}1`;
  const lastOf = (prefix: string) => Number(`${prefix}${'9'.repeat(SERIES_DIGITS - 1)}`);

  let active = -1;
  for (let i = prefixes.length - 1; i >= 0; i -= 1) {
    if (usedByPrefix[i].length > 0) {
      active = i;
      break;
    }
  }
  if (active === -1) return firstOf(prefixes[0]);

  const next = Math.max(...usedByPrefix[active]) + 1;
  if (next <= lastOf(prefixes[active])) return String(next);
  return active + 1 < prefixes.length ? firstOf(prefixes[active + 1]) : null;
}

export async function getNextRmpBillNo(handler: RmpHandlerName): Promise<string> {
  const prefixes = RMP_BILL_SERIES[handler];

  // RMP numbers its bills on its own; other customers' bill numbers never count here.
  const rows = await prisma.job.findMany({
    where: {
      customer: RMP_CUSTOMER_WHERE,
      OR: prefixes.map((prefix) => ({ billNo: { startsWith: prefix } })),
    },
    select: { billNo: true },
    distinct: ['billNo'],
  });

  const next = pickNextBillNo(
    rows.map((row) => row.billNo ?? ''),
    prefixes
  );

  if (!next) {
    throw new HttpError(
      409,
      `All bill series for ${handler} (${prefixes.map((p) => `${p}xxx`).join(', ')}) are full. Enter the bill number manually.`
    );
  }
  return next;
}
