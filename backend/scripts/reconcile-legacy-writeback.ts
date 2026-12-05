/**
 * Reverses the legacy applyPaymentAcrossJobs() writeback.
 *
 * Before commit d1db5f1 (2026-07-04 12:14 IST), recording a payment voucher ALSO
 * stamped job.paidAmount for the jobs in the voucher's scope. That made the same
 * money appear twice, which the reader de-duplicated with max(vouchers, jobPaid).
 *
 * This script replays that allocation in reverse so job.paidAmount retains only
 * money that was genuinely collected at the card level, letting the reader switch
 * to the correct additive rule: paid = vouchers + cardSettlements.
 *
 * Run with --apply to write. Default is dry-run.
 */

import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

// commit d1db5f1, 2026-07-04 12:14:42 +0530
const LEGACY_CUTOFF = new Date('2026-07-04T06:44:42Z');

const APPLY = process.argv.includes('--apply');

// This migration is NOT idempotent: a second pass would reverse each legacy voucher
// against the already-reduced job.paidAmount and destroy genuine card settlements.
const GUARD_KEY = 'legacyWritebackReconciled';

type JobRow = {
  id: number;
  customerId: number;
  date: string;
  jobCardId: string | null;
  workTypeName: string;
  amount: number;
  commissionAmount: number;
  paidAmount: number;
};

function monthRange(monthKey: string): { from: string; to: string } {
  const [year, month] = monthKey.split('-').map(Number);
  const lastDay = new Date(year, month, 0).getDate();
  return { from: `${monthKey}-01`, to: `${monthKey}-${String(lastDay).padStart(2, '0')}` };
}

async function main() {
  const alreadyRun = await prisma.systemSetting.findUnique({ where: { key: GUARD_KEY } });
  if (alreadyRun) {
    const when = (alreadyRun.value as { appliedAt?: string })?.appliedAt ?? 'unknown date';
    console.error(`Refusing to run: this reconciliation was already applied on ${when}.`);
    console.error('Re-running would zero out card settlements that are genuine money.');
    console.error(`To deliberately re-run, delete the '${GUARD_KEY}' row in system_settings.`);
    await prisma.$disconnect();
    process.exit(1);
  }

  const [payments, jobsRaw, customers] = await Promise.all([
    prisma.payment.findMany({ orderBy: { createdAt: 'asc' } }),
    prisma.job.findMany({ orderBy: [{ date: 'asc' }, { id: 'asc' }] }),
    prisma.customer.findMany(),
  ]);

  const customerName = new Map(customers.map((c) => [c.id, c.name]));

  const jobs: JobRow[] = jobsRaw.map((j) => ({
    id: j.id,
    customerId: j.customerId,
    date: j.date,
    jobCardId: j.jobCardId,
    workTypeName: j.workTypeName,
    amount: Number(j.amount),
    commissionAmount: Number(j.commissionAmount ?? 0),
    paidAmount: Number(j.paidAmount ?? 0),
  }));

  const originalPaid = new Map(jobs.map((j) => [j.id, j.paidAmount]));
  const remainingPaid = new Map(jobs.map((j) => [j.id, j.paidAmount]));

  const legacy = payments.filter((p) => p.createdAt < LEGACY_CUTOFF);
  const modern = payments.filter((p) => p.createdAt >= LEGACY_CUTOFF);

  console.log(`Payments total: ${payments.length}`);
  console.log(`  legacy (wrote back to job.paidAmount): ${legacy.length}`);
  console.log(`  modern (voucher only):                 ${modern.length}`);
  console.log(`Cutoff: ${LEGACY_CUTOFF.toISOString()}\n`);

  const unreversed: Array<{ payment: number; customer: string; amount: number; left: number }> = [];

  for (const p of legacy) {
    const amount = Number(p.amount);

    let scope: { from: string; to: string } | null = null;
    if (p.paymentForMonth) {
      scope = monthRange(p.paymentForMonth);
    } else if (p.paymentForFromDate || p.paymentForDate) {
      const from = p.paymentForFromDate || p.paymentForDate!;
      const to = p.paymentForDate || p.paymentForFromDate!;
      scope = from <= to ? { from, to } : { from: to, to: from };
    }

    // Same ordering the forward pass used: date asc, then id asc.
    const scopeJobs = jobs
      .filter(
        (j) =>
          j.customerId === p.customerId &&
          (!scope || (j.date >= scope.from && j.date <= scope.to))
      )
      .sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id);

    let left = amount;
    for (const job of scopeJobs) {
      if (left <= 0.009) break;
      const cur = remainingPaid.get(job.id) || 0;
      if (cur <= 0.009) continue;
      const take = Math.min(cur, left);
      remainingPaid.set(job.id, cur - take);
      left -= take;
    }

    if (left > 0.009) {
      unreversed.push({
        payment: p.id,
        customer: customerName.get(p.customerId) || '?',
        amount,
        left,
      });
    }
  }

  // ---- Report -------------------------------------------------------------

  const changed = jobs.filter(
    (j) => Math.abs((originalPaid.get(j.id) || 0) - (remainingPaid.get(j.id) || 0)) > 0.009
  );

  console.log(`Job rows whose paidAmount changes: ${changed.length}\n`);

  const byCustomer = new Map<
    number,
    { billed: number; paidBefore: number; paidAfter: number; vouchers: number }
  >();

  for (const j of jobs) {
    const e = byCustomer.get(j.customerId) || {
      billed: 0,
      paidBefore: 0,
      paidAfter: 0,
      vouchers: 0,
    };
    e.billed += j.amount + j.commissionAmount;
    e.paidBefore += originalPaid.get(j.id) || 0;
    e.paidAfter += remainingPaid.get(j.id) || 0;
    byCustomer.set(j.customerId, e);
  }
  for (const p of payments) {
    const e = byCustomer.get(p.customerId);
    if (e) e.vouchers += Number(p.amount);
  }

  const rows = [...byCustomer.entries()]
    .map(([id, e]) => {
      const oldRule = Math.max(e.vouchers, e.paidBefore);
      const newRule = e.vouchers + e.paidAfter;
      return {
        name: customerName.get(id) || '?',
        billed: e.billed,
        vouchers: e.vouchers,
        cardBefore: e.paidBefore,
        cardAfter: e.paidAfter,
        outstandingOld: Math.max(0, e.billed - oldRule),
        outstandingNew: Math.max(0, e.billed - newRule),
      };
    })
    .filter((r) => r.vouchers > 0 || r.cardBefore > 0)
    .sort((a, b) => a.name.localeCompare(b.name));

  const pad = (s: string | number, n: number) => String(s).padStart(n);
  console.log(
    'Customer            Billed  Vouchers  Card(old)  Card(new)   Out(old)   Out(new)   Delta'
  );
  console.log('-'.repeat(92));
  for (const r of rows) {
    const delta = r.outstandingNew - r.outstandingOld;
    console.log(
      r.name.padEnd(18) +
        pad(r.billed.toFixed(0), 8) +
        pad(r.vouchers.toFixed(0), 10) +
        pad(r.cardBefore.toFixed(0), 11) +
        pad(r.cardAfter.toFixed(0), 11) +
        pad(r.outstandingOld.toFixed(0), 11) +
        pad(r.outstandingNew.toFixed(0), 11) +
        pad(delta === 0 ? '-' : delta.toFixed(0), 8)
    );
  }

  const totalOld = rows.reduce((s, r) => s + r.outstandingOld, 0);
  const totalNew = rows.reduce((s, r) => s + r.outstandingNew, 0);
  console.log('-'.repeat(92));
  console.log(
    'TOTAL'.padEnd(18) +
      pad(rows.reduce((s, r) => s + r.billed, 0).toFixed(0), 8) +
      pad(rows.reduce((s, r) => s + r.vouchers, 0).toFixed(0), 10) +
      pad(rows.reduce((s, r) => s + r.cardBefore, 0).toFixed(0), 11) +
      pad(rows.reduce((s, r) => s + r.cardAfter, 0).toFixed(0), 11) +
      pad(totalOld.toFixed(0), 11) +
      pad(totalNew.toFixed(0), 11) +
      pad((totalNew - totalOld).toFixed(0), 8)
  );

  if (unreversed.length) {
    console.log('\n!! Vouchers that could NOT be fully reversed (no matching card payment):');
    for (const u of unreversed) {
      console.log(
        `   payment #${u.payment}  ${u.customer}  amount ${u.amount}  unmatched ${u.left.toFixed(2)}`
      );
    }
    console.log('   -> These vouchers were recorded without a writeback echo.');
    console.log('      Treated as genuinely separate money (left additive).');
  }

  if (!APPLY) {
    console.log('\nDRY RUN — nothing written. Re-run with --apply to persist.');
    await prisma.$disconnect();
    return;
  }

  await prisma.$transaction([
    ...changed.map((j) => {
      const paid = remainingPaid.get(j.id) || 0;
      const bill = j.amount + j.commissionAmount;
      return prisma.job.update({
        where: { id: j.id },
        data: {
          paidAmount: paid,
          paymentStatus:
            paid <= 0.009 ? 'Pending' : paid >= bill - 0.009 ? 'Paid' : 'Partially Paid',
        },
      });
    }),
    prisma.systemSetting.create({
      data: {
        key: GUARD_KEY,
        value: { appliedAt: new Date().toISOString(), jobRowsUpdated: changed.length },
      },
    }),
  ]);
  console.log(`\nAPPLIED — ${changed.length} job rows updated.`);
  await prisma.$disconnect();
}

main().catch(async (e) => {
  console.error(e);
  await prisma.$disconnect();
  process.exit(1);
});
