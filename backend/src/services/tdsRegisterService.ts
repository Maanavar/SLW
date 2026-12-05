import { prisma } from '../db/prisma';
import { agentNameKey } from './agentProfileService';

export type TdsRegisterWarning = 'NO_PROFILE' | 'NO_PAN' | 'NO_SECTION' | 'BELOW_NO_PAN_RATE';

export interface TdsRegisterRow {
  jobId: number;
  /** Date of payment or credit, which for SLW is the job date. */
  date: string;
  agentName: string;
  pan: string | null;
  deducteeType: string | null;
  tdsSection: string | null;
  /** What the agent was credited before tax: the job amount less SLW's commission. */
  amountCredited: number;
  tdsDeducted: number;
  ratePercent: number;
  warnings: TdsRegisterWarning[];
}

// Section 206AA: without a PAN the deduction is at the higher of the section rate and 20%.
const NO_PAN_MIN_RATE_PERCENT = 20;

const round2 = (value: number) => Math.round(value * 100) / 100;

/**
 * Every agent-work deduction in a date range, with the agent's PAN and section from the master,
 * plus the challans that cover the same period. Deliberately not shaped like a particular form:
 * the non-salary return is Form 26Q up to FY 2025-26 and Form 140 after, and a CA's software
 * wants the same facts either way.
 */
export async function buildTdsRegister(from: string, to: string) {
  const [jobs, profiles, remittances] = await Promise.all([
    prisma.job.findMany({
      where: { jobFlowType: 'agent_work', agentTdsAmount: { gt: 0 }, date: { gte: from, lte: to } },
      select: {
        id: true,
        date: true,
        agentName: true,
        amount: true,
        agentCommissionAmount: true,
        agentTdsAmount: true,
      },
      orderBy: [{ date: 'asc' }, { id: 'asc' }],
    }),
    prisma.agentProfile.findMany(),
    // A deposit belongs to the return for the period it covers, not the month it was paid in:
    // March deductions are deposited in April but are reported in the January-March return.
    prisma.tdsRemittance.findMany({
      where: { periodFrom: { lte: to }, periodTo: { gte: from } },
      orderBy: [{ date: 'asc' }, { id: 'asc' }],
    }),
  ]);

  const profileByName = new Map(profiles.map((profile) => [agentNameKey(profile.name), profile]));

  const rows: TdsRegisterRow[] = jobs.map((job) => {
    const agentName = (job.agentName ?? '').trim();
    const profile = profileByName.get(agentNameKey(agentName));
    const amountCredited = round2((Number(job.amount) || 0) - (Number(job.agentCommissionAmount) || 0));
    const tdsDeducted = round2(Number(job.agentTdsAmount) || 0);
    const ratePercent = amountCredited > 0 ? round2((tdsDeducted / amountCredited) * 100) : 0;

    const warnings: TdsRegisterWarning[] = [];
    if (!profile) warnings.push('NO_PROFILE');
    if (!profile?.pan) {
      warnings.push('NO_PAN');
      if (ratePercent < NO_PAN_MIN_RATE_PERCENT) warnings.push('BELOW_NO_PAN_RATE');
    }
    if (!profile?.tdsSection) warnings.push('NO_SECTION');

    return {
      jobId: job.id,
      date: job.date,
      agentName: agentName || '(no agent name)',
      pan: profile?.pan ?? null,
      deducteeType: profile?.deducteeType ?? null,
      tdsSection: profile?.tdsSection ?? null,
      amountCredited,
      tdsDeducted,
      ratePercent,
      warnings,
    };
  });

  const totalTds = round2(rows.reduce((sum, row) => sum + row.tdsDeducted, 0));
  const totalDeposited = round2(remittances.reduce((sum, entry) => sum + (Number(entry.amount) || 0), 0));

  return {
    from,
    to,
    rows,
    remittances,
    summary: {
      rowCount: rows.length,
      totalCredited: round2(rows.reduce((sum, row) => sum + row.amountCredited, 0)),
      totalTds,
      totalDeposited,
      // Positive: deducted but not yet shown as deposited against this period.
      undeposited: round2(totalTds - totalDeposited),
      rowsMissingPan: rows.filter((row) => row.warnings.includes('NO_PAN')).length,
      rowsMissingSection: rows.filter((row) => row.warnings.includes('NO_SECTION')).length,
    },
  };
}
