import type { Job, Payment, TdsRemittance } from '@/types';
import { buildCollectionRecords, calculateVoucherAwareJobOutstanding } from './customerBalanceUtils';
import { getUnremittedTdsMonths } from './tdsUtils';

export type MonthCloseStatus = 'ok' | 'warn' | 'info';

export interface MonthCloseItem {
  id: 'period' | 'collections' | 'unpaid' | 'tds' | 'backup' | 'lock';
  label: string;
  detail: string;
  status: MonthCloseStatus;
}

export interface MonthCloseInput {
  /** `YYYY-MM` being closed. */
  monthKey: string;
  /** The customers' complete history — TDS deposits clear the oldest month first. */
  jobs: Job[];
  payments: Payment[];
  remittances: TdsRemittance[];
  lockedMonthKeys: readonly string[];
  /** ISO timestamp of the newest backup, if any. */
  latestBackupAt: string | null;
  /** Local `YYYY-MM-DD`. */
  today: string;
  /** Current time in ms (injected so the backup-age check is testable). */
  nowMs: number;
}

export const BACKUP_FRESH_HOURS = 24;

const inr = (value: number) => `₹${value.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

export function buildMonthCloseChecklist(input: MonthCloseInput) {
  const { monthKey, jobs, payments, remittances, lockedMonthKeys, latestBackupAt, today, nowMs } = input;
  const items: MonthCloseItem[] = [];
  const isLocked = lockedMonthKeys.includes(monthKey);

  const monthOver = monthKey < today.substring(0, 7);
  items.push({
    id: 'period',
    label: 'Month is over',
    detail: monthOver ? `${monthKey} has ended.` : `${monthKey} has not ended yet — more bills or receipts can still arrive.`,
    status: monthOver ? 'ok' : 'warn',
  });

  // Cash that physically arrived in the month, to be matched against cash in hand and the bank.
  const byMode = new Map<string, number>();
  buildCollectionRecords(jobs, payments)
    .filter((record) => record.receivedDate.startsWith(monthKey))
    .forEach((record) => byMode.set(record.paymentMode, (byMode.get(record.paymentMode) ?? 0) + record.amount));
  const collectionTotal = [...byMode.values()].reduce((sum, value) => sum + value, 0);
  items.push({
    id: 'collections',
    label: 'Match receipts to cash and bank',
    detail:
      byMode.size === 0
        ? 'No receipts were recorded in this month.'
        : `${inr(collectionTotal)} received: ${[...byMode.entries()].map(([mode, amount]) => `${mode} ${inr(amount)}`).join(' · ')}`,
    status: 'info',
  });

  const unpaid = calculateVoucherAwareJobOutstanding(jobs, payments).filter(
    (row) => row.job.date.startsWith(monthKey) && row.dueAmount > 0.005
  );
  const unpaidTotal = unpaid.reduce((sum, row) => sum + row.dueAmount, 0);
  items.push({
    id: 'unpaid',
    label: 'Unpaid bills carried forward',
    detail: unpaid.length === 0 ? 'Everything billed in this month is paid.' : `${unpaid.length} job line(s), ${inr(unpaidTotal)} still due.`,
    status: 'info',
  });

  const tdsOpen = getUnremittedTdsMonths(jobs, remittances, today).filter((row) => row.monthKey <= monthKey);
  const tdsOverdue = tdsOpen.filter((row) => row.isOverdue);
  items.push({
    id: 'tds',
    label: 'TDS deposited',
    detail:
      tdsOpen.length === 0
        ? 'No TDS is waiting to be deposited up to this month.'
        : `${tdsOpen.map((row) => `${row.monthKey}: ${inr(row.withheld)} (due ${row.dueDate})`).join(' · ')}`,
    status: tdsOverdue.length > 0 ? 'warn' : tdsOpen.length > 0 ? 'info' : 'ok',
  });

  const backupAgeHours = latestBackupAt ? (nowMs - new Date(latestBackupAt).getTime()) / 3_600_000 : null;
  const backupFresh = backupAgeHours !== null && backupAgeHours <= BACKUP_FRESH_HOURS;
  items.push({
    id: 'backup',
    label: 'Fresh backup taken',
    detail: backupFresh
      ? 'A backup was taken in the last 24 hours.'
      : latestBackupAt
        ? 'The newest backup is more than 24 hours old — create one before locking.'
        : 'No backup exists yet — create one before locking.',
    status: backupFresh ? 'ok' : 'warn',
  });

  items.push({
    id: 'lock',
    label: 'Month locked',
    detail: isLocked ? 'Edits to this month are blocked.' : 'Not locked yet.',
    status: isLocked ? 'ok' : 'info',
  });

  return {
    items,
    isLocked,
    /** Nothing needs attention: safe to lock. */
    ready: !isLocked && items.every((item) => item.status !== 'warn'),
  };
}

/** Months that have ended, hold activity, and are still editable — newest first. */
export function listOpenMonths(
  jobs: Job[],
  payments: Payment[],
  lockedMonthKeys: readonly string[],
  today: string
): string[] {
  const currentMonth = today.substring(0, 7);
  const months = new Set<string>();
  jobs.forEach((job) => months.add(job.date.substring(0, 7)));
  payments.forEach((payment) => months.add(payment.date.substring(0, 7)));
  return [...months]
    .filter((month) => /^\d{4}-\d{2}$/.test(month) && month < currentMonth && !lockedMonthKeys.includes(month))
    .sort((a, b) => b.localeCompare(a));
}
