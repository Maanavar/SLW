/**
 * Applies each customer's stray `advanceBalance` to their own oldest unpaid job
 * cards, instead of leaving it as an unattributed customer-level credit.
 *
 * Before the card-collection fix (see src/lib/cardCollection.ts on the frontend),
 * any cash collected on a job card above that card's own bill was stuffed into
 * customer.advanceBalance rather than clearing the customer's actual older unpaid
 * cards. The aggregate balance shown on Dashboard/Customers was never wrong
 * (advanceBalance is already subtracted there), but the specific old job cards
 * that money was meant to settle still show as Pending/Partially Paid in Records.
 *
 * This writes directly to job.paidAmount for the oldest outstanding cards (same
 * date-then-id ordering used everywhere else in this codebase). It does NOT
 * create a payment voucher — no new cash was collected today, so recording one
 * would inject a fake "collected today" event into cash-flow reports. This is a
 * balance-sheet reclassification of money already on the books.
 *
 * "Outstanding" is computed the same way calculateVoucherAwareJobOutstanding()
 * does on the frontend (job.paidAmount + payment vouchers already allocated to
 * that job by date-range), so a job already covered by an existing voucher is
 * correctly skipped instead of being double-settled.
 *
 * Any advance that cannot be matched against real outstanding job debt (genuine
 * leftover credit beyond everything the customer owes) is left on advanceBalance
 * untouched.
 *
 * Run with --apply to write. Default is dry-run.
 */

import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();
const APPLY = process.argv.includes('--apply');
const GUARD_KEY = 'strayAdvanceReconciled';

type JobRow = {
  id: number;
  customerId: number;
  date: string;
  amount: number;
  commissionAmount: number;
  paidAmount: number;
};

type PaymentRow = {
  customerId: number;
  date: string;
  amount: number;
  paymentForMonth: string | null;
  paymentForDate: string | null;
  paymentForFromDate: string | null;
};

function getMonthEndDate(monthKey: string): string {
  const [year, month] = monthKey.split('-').map(Number);
  const lastDay = new Date(year, month, 0).getDate();
  return `${monthKey}-${String(lastDay).padStart(2, '0')}`;
}

// Mirrors getPaymentJobAllocationRange() in src/lib/customerBalanceUtils.ts.
function getPaymentJobAllocationRange(payment: PaymentRow): { from: string; to: string } {
  if (payment.paymentForMonth) {
    return { from: `${payment.paymentForMonth}-01`, to: getMonthEndDate(payment.paymentForMonth) };
  }
  if (payment.paymentForDate || payment.paymentForFromDate) {
    const from = payment.paymentForFromDate || payment.paymentForDate!;
    const to = payment.paymentForDate || payment.paymentForFromDate!;
    return from <= to ? { from, to } : { from: to, to: from };
  }
  return { from: '0001-01-01', to: payment.date };
}

// Mirrors calculateVoucherAwareJobOutstanding() in src/lib/customerBalanceUtils.ts —
// job.paidAmount already collected on the card, plus whatever vouchers have been
// allocated to it by date-range, oldest job first within each voucher's range.
function resolvePaidAmounts(jobs: JobRow[], payments: PaymentRow[]): Map<number, number> {
  const finalBill = (j: JobRow) => j.amount + j.commissionAmount;
  const paidByJobId = new Map<number, number>();
  jobs.forEach((j) => paidByJobId.set(j.id, Math.min(finalBill(j), j.paidAmount)));

  const groups = new Map<string, { customerId: number; range: { from: string; to: string }; amount: number }>();
  payments.forEach((p) => {
    const range = getPaymentJobAllocationRange(p);
    const key = `${p.customerId}|${range.from}|${range.to}`;
    const existing = groups.get(key);
    if (existing) existing.amount += p.amount;
    else groups.set(key, { customerId: p.customerId, range, amount: p.amount });
  });

  groups.forEach((group) => {
    const candidateJobs = jobs
      .filter((j) => j.customerId === group.customerId && j.date >= group.range.from && j.date <= group.range.to)
      .sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);

    const jobPaidTotal = candidateJobs.reduce((sum, j) => sum + (paidByJobId.get(j.id) || 0), 0);
    const billTotal = candidateJobs.reduce((sum, j) => sum + finalBill(j), 0);
    const targetPaidTotal = Math.min(billTotal, jobPaidTotal + group.amount);
    let additionalPaid = Math.max(0, targetPaidTotal - jobPaidTotal);

    for (const job of candidateJobs) {
      if (additionalPaid <= 0) break;
      const bill = finalBill(job);
      const currentPaid = paidByJobId.get(job.id) || 0;
      const due = Math.max(0, bill - currentPaid);
      if (due <= 0) continue;
      const allocated = Math.min(due, additionalPaid);
      paidByJobId.set(job.id, currentPaid + allocated);
      additionalPaid -= allocated;
    }
  });

  return paidByJobId;
}

async function main() {
  const alreadyRun = await prisma.systemSetting.findUnique({ where: { key: GUARD_KEY } });
  if (alreadyRun) {
    const when = (alreadyRun.value as { appliedAt?: string })?.appliedAt ?? 'unknown date';
    console.error(`Refusing to run: this reconciliation was already applied on ${when}.`);
    console.error(`To deliberately re-run, delete the '${GUARD_KEY}' row in system_settings.`);
    await prisma.$disconnect();
    process.exit(1);
  }

  const customers = await prisma.customer.findMany({ where: { advanceBalance: { gt: 0 } } });
  if (customers.length === 0) {
    console.log('No customers have a stray advanceBalance. Nothing to do.');
    await prisma.$disconnect();
    return;
  }

  const [allJobsRaw, allPaymentsRaw] = await Promise.all([
    prisma.job.findMany({ orderBy: [{ date: 'asc' }, { id: 'asc' }] }),
    prisma.payment.findMany(),
  ]);

  const allJobs: JobRow[] = allJobsRaw.map((j) => ({
    id: j.id,
    customerId: j.customerId,
    date: j.date,
    amount: Number(j.amount),
    commissionAmount: Number(j.commissionAmount ?? 0),
    paidAmount: Number(j.paidAmount ?? 0),
  }));
  const allPayments: PaymentRow[] = allPaymentsRaw.map((p) => ({
    customerId: p.customerId,
    date: p.date,
    amount: Number(p.amount),
    paymentForMonth: p.paymentForMonth,
    paymentForDate: p.paymentForDate,
    paymentForFromDate: p.paymentForFromDate,
  }));

  const resolvedPaid = resolvePaidAmounts(allJobs, allPayments);

  const jobUpdates: Array<{ id: number; paidAmount: number; paymentStatus: string }> = [];
  const customerUpdates: Array<{ id: number; name: string; advanceBalance: number }> = [];

  console.log('Customer            Advance   Applied  Remaining  Cards touched');
  console.log('-'.repeat(66));

  let totalAdvance = 0;
  let totalApplied = 0;
  let totalRemaining = 0;

  for (const customer of customers) {
    const advance = Number(customer.advanceBalance);
    totalAdvance += advance;

    const customerJobs = allJobs
      .filter((j) => j.customerId === customer.id)
      .sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);

    let remaining = advance;
    let cardsTouched = 0;

    for (const job of customerJobs) {
      if (remaining <= 0.009) break;
      const bill = job.amount + job.commissionAmount;
      const currentResolvedPaid = resolvedPaid.get(job.id) ?? job.paidAmount;
      const due = Math.max(0, bill - currentResolvedPaid);
      if (due <= 0.009) continue;

      const alloc = Math.min(due, remaining);
      const newRawPaid = job.paidAmount + alloc;
      remaining -= alloc;
      cardsTouched += 1;

      jobUpdates.push({
        id: job.id,
        paidAmount: newRawPaid,
        paymentStatus: newRawPaid >= bill - 0.009 ? 'Paid' : 'Partially Paid',
      });
    }

    const applied = advance - remaining;
    totalApplied += applied;
    totalRemaining += remaining;
    customerUpdates.push({ id: customer.id, name: customer.name, advanceBalance: remaining });

    console.log(
      customer.name.padEnd(18) +
        advance.toFixed(0).padStart(9) +
        applied.toFixed(0).padStart(10) +
        remaining.toFixed(0).padStart(11) +
        String(cardsTouched).padStart(15)
    );
  }

  console.log('-'.repeat(66));
  console.log(
    'TOTAL'.padEnd(18) +
      totalAdvance.toFixed(0).padStart(9) +
      totalApplied.toFixed(0).padStart(10) +
      totalRemaining.toFixed(0).padStart(11)
  );

  console.log(`\nJob rows to update: ${jobUpdates.length}`);
  const stillHasAdvance = customerUpdates.filter((c) => c.advanceBalance > 0.009);
  if (stillHasAdvance.length) {
    console.log(`Customers keeping genuine leftover credit (nothing left to settle):`);
    for (const c of stillHasAdvance) {
      console.log(`   ${c.name}: ${c.advanceBalance.toFixed(0)}`);
    }
  }

  if (!APPLY) {
    console.log('\nDRY RUN — nothing written. Re-run with --apply to persist.');
    await prisma.$disconnect();
    return;
  }

  await prisma.$transaction([
    ...jobUpdates.map((j) =>
      prisma.job.update({
        where: { id: j.id },
        data: { paidAmount: j.paidAmount, paymentStatus: j.paymentStatus },
      })
    ),
    ...customerUpdates.map((c) =>
      prisma.customer.update({ where: { id: c.id }, data: { advanceBalance: c.advanceBalance } })
    ),
    prisma.systemSetting.create({
      data: {
        key: GUARD_KEY,
        value: {
          appliedAt: new Date().toISOString(),
          customersReconciled: customerUpdates.length,
          jobRowsUpdated: jobUpdates.length,
        },
      },
    }),
  ]);

  console.log(`\nAPPLIED — ${jobUpdates.length} job rows updated, ${customerUpdates.length} customers reconciled.`);
  await prisma.$disconnect();
}

main().catch(async (e) => {
  console.error(e);
  await prisma.$disconnect();
  process.exit(1);
});
