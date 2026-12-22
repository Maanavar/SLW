import { prisma } from '../db/prisma';
import type { CreateCustomerInput, UpdateCustomerInput } from '../domain/customerSchemas';
import { HttpError } from '../middleware/httpError';
import { createActivityLog, type ActorContext } from './activityLogService';
import { assertCustomerBalanceEditAllowed } from './monthLockService';

export async function listCustomers() {
  return prisma.customer.findMany({ orderBy: { id: 'asc' } });
}

export async function getCustomer(customerId: number) {
  const customer = await prisma.customer.findUnique({ where: { id: customerId } });
  if (!customer) {
    throw new HttpError(404, 'Customer not found');
  }
  return customer;
}

/** An advance with no date rewrites every past balance, so it must be a dated payment instead. */
function assertNoUndatedAdvance(advanceBalance: number | undefined) {
  if (advanceBalance) {
    throw new HttpError(400, 'Record an advance as a payment marked "Advance", so it has a date.');
  }
}

export async function createCustomer(payload: CreateCustomerInput, actor: ActorContext) {
  assertNoUndatedAdvance(payload.advanceBalance);
  const created = await prisma.customer.create({ data: payload });

  await createActivityLog({
    actor,
    entityType: 'CUSTOMER',
    action: 'CREATE',
    entityId: String(created.id),
    message: `Customer created: ${created.name}`,
    after: created,
  });

  return created;
}

export async function updateCustomer(
  customerId: number,
  payload: UpdateCustomerInput,
  actor: ActorContext
) {
  const existing = await getCustomer(customerId);

  // Opening and advance balances feed every historical balance, so changing them rewrites
  // locked months even though no dated row is touched.
  const changesBalance =
    (payload.openingBalance !== undefined &&
      payload.openingBalance !== Number(existing.openingBalance)) ||
    (payload.advanceBalance !== undefined &&
      payload.advanceBalance !== Number(existing.advanceBalance));
  if (payload.advanceBalance !== Number(existing.advanceBalance)) {
    assertNoUndatedAdvance(payload.advanceBalance);
  }
  if (changesBalance) {
    await assertCustomerBalanceEditAllowed(customerId, 'Customer balance edit');
  }

  const updated = await prisma.customer.update({ where: { id: customerId }, data: payload });

  await createActivityLog({
    actor,
    entityType: 'CUSTOMER',
    action: 'UPDATE',
    entityId: String(updated.id),
    message: `Customer updated: ${updated.name}`,
    before: existing,
    after: updated,
  });

  return updated;
}

export async function deleteCustomer(customerId: number, actor: ActorContext) {
  const existing = await getCustomer(customerId);

  if (Number(existing.openingBalance) !== 0 || Number(existing.advanceBalance) !== 0) {
    await assertCustomerBalanceEditAllowed(customerId, 'Customer delete');
  }

  // Commission payouts reference the customer by id with no foreign key; deleting the customer
  // would strand them.
  const payouts = await prisma.commissionPayment.count({ where: { customerId } });
  if (payouts > 0) {
    throw new HttpError(
      409,
      'Customer cannot be deleted because commission payments exist. Mark the customer inactive instead.'
    );
  }

  try {
    await prisma.customer.delete({ where: { id: customerId } });
  } catch (error) {
    const code =
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      typeof (error as { code?: unknown }).code === 'string'
        ? (error as { code: string }).code
        : null;

    if (code === 'P2003') {
      throw new HttpError(
        409,
        'Customer cannot be deleted because related jobs or payments exist.'
      );
    }
    throw error;
  }

  await createActivityLog({
    actor,
    entityType: 'CUSTOMER',
    action: 'DELETE',
    entityId: String(existing.id),
    message: `Customer deleted: ${existing.name}`,
    before: existing,
  });
}
