import type { Job, TdsRemittance } from '@/types';
import { getJobAgentTdsAmount } from './jobUtils';

export interface TdsPosition {
  /** Deducted from agent payouts — the money SLW withheld. */
  withheld: number;
  /** Deposited with the government against those deductions. */
  remitted: number;
  /**
   * Still sitting in the business. Signed: negative means more was deposited than deducted,
   * which is a real state (an over-deposit, or a deduction row edited after the deposit) and
   * should be visible rather than clamped away.
   */
  held: number;
}

/**
 * What SLW owes the government right now.
 *
 * On agent work SLW collects the full job amount from the customer, pays the agent
 * `amount - commission - tds`, and keeps the TDS. That cash is a liability, not income —
 * the P&L excludes it correctly, but until it is deposited it sits in the bank looking
 * exactly like profit. This is the figure that says otherwise.
 *
 * Pass unfiltered history for the true position. A date range answers the narrower
 * question "what happened in this period", which is not the same as what is owed.
 */
export function calculateTdsPosition(
  jobs: Job[],
  remittances: TdsRemittance[],
  filterByDate?: { from: string; to: string }
): TdsPosition {
  const inRange = (date: string) =>
    !filterByDate || (date >= filterByDate.from && date <= filterByDate.to);

  const withheld = jobs.reduce(
    (sum, job) => (inRange(job.date) ? sum + getJobAgentTdsAmount(job) : sum),
    0
  );

  // Matched on the deposit date, not the period covered: a deposit made in August for July
  // deductions leaves the business in August, and the held balance must drop then.
  const remitted = remittances.reduce(
    (sum, entry) => (inRange(entry.date) ? sum + (Number(entry.amount) || 0) : sum),
    0
  );

  return { withheld, remitted, held: withheld - remitted };
}

/**
 * Statutory deposit deadline (Income-tax Rules, Rule 30) for a non-government deductor: the
 * 7th of the month after the deduction — except March, whose deadline is 30 April because
 * the financial year is closing.
 */
export function getTdsDueDate(deductionMonthKey: string): string {
  const [year, month] = deductionMonthKey.split('-').map(Number);
  if (month === 3) {
    return `${year}-04-30`;
  }
  const dueYear = month === 12 ? year + 1 : year;
  const dueMonth = month === 12 ? 1 : month + 1;
  return `${dueYear}-${String(dueMonth).padStart(2, '0')}-07`;
}

export interface TdsMonthPosition {
  monthKey: string;
  withheld: number;
  dueDate: string;
  isOverdue: boolean;
}

/**
 * Deduction months that still look undeposited, oldest first.
 *
 * Remittances are applied oldest-month-first rather than matched to their stated period:
 * a deposit is a discharge of the oldest outstanding liability, and relying on the period
 * fields would let a mislabelled entry leave an old month permanently flagged.
 */
export function getUnremittedTdsMonths(
  jobs: Job[],
  remittances: TdsRemittance[],
  today: string
): TdsMonthPosition[] {
  const byMonth = new Map<string, number>();
  jobs.forEach((job) => {
    const tds = getJobAgentTdsAmount(job);
    if (tds <= 0) return;
    const monthKey = job.date.substring(0, 7);
    byMonth.set(monthKey, (byMonth.get(monthKey) || 0) + tds);
  });

  let credit = remittances.reduce((sum, entry) => sum + (Number(entry.amount) || 0), 0);

  return [...byMonth.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([monthKey, withheld]) => {
      const applied = Math.min(credit, withheld);
      credit -= applied;
      const dueDate = getTdsDueDate(monthKey);
      return {
        monthKey,
        withheld: withheld - applied,
        dueDate,
        isOverdue: today > dueDate,
      };
    })
    .filter((row) => row.withheld > 0.009);
}
