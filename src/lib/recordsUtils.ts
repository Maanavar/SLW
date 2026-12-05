import type { Customer, Job, JobGroup } from '@/types';
import { getLocalDateString, getTenDayRange } from './dateUtils';
import {
  getJobAgentCommissionIncome,
  getJobCardPaymentSummary,
  getJobFinalBillValue,
  getJobWorkerCommissionExpense,
  isAgentWorkJob,
} from './jobUtils';

export type PeriodMode =
  | 'day'
  | 'week'
  | 'tenday'
  | 'month'
  | 'quarter'
  | 'halfyear'
  | 'year'
  | 'all'
  | 'range';

export interface RecordRow {
  id: string;
  date: string;
  jobCardId: string;
  billNo?: string;
  dcNo?: string;
  customerName: string;
  customerType: string;
  lineCount: number;
  workSummary: string;
  finalBill: number;
  commission: number;
  ourNet: number;
  paid: number;
  pending: number;
  paymentStatus: 'Paid' | 'Pending' | 'Partially Paid';
}

export interface RecordJobFilters {
  customerId: number | null;
  /** Already gated by the screen: only set when a Ramani Motors customer is selected. */
  rmpHandler: string | null;
  flow: 'all' | 'slw_work' | 'agent_work';
  /** Only applied when `flow` is 'agent_work'. */
  agentWorkName: string | null;
}

export interface AgentWorkSplit {
  slwWorkRevenue: number;
  agentCommissionReceivable: number;
}

// -- Dates ---------------------------------------------------------------------

export function shiftDate(value: string, days: number): string {
  const [year, month, day] = value.split('-').map(Number);
  const d = new Date(year, month - 1, day);
  d.setDate(d.getDate() + days);
  return getLocalDateString(d);
}

export function formatShortDate(dateStr: string): string {
  const d = new Date(`${dateStr}T00:00:00`);
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

/**
 * Period ending in the current one, moved back (negative) or forward by `offset` units.
 * A period still in progress is cut off at today so a month-to-date never shows future days.
 */
export function computeOffsetPeriod(
  mode: Exclude<PeriodMode, 'day' | 'all' | 'range'>,
  offset: number,
  now: Date = new Date()
): { from: string; to: string; label: string } {
  const todayStr = getLocalDateString(now);
  const clampToToday = (date: Date) => {
    const value = getLocalDateString(date);
    return value > todayStr ? todayStr : value;
  };

  if (mode === 'tenday') {
    const range = getTenDayRange(now, offset, true);
    return { from: range.from, to: range.to, label: `${formatShortDate(range.from)} - ${formatShortDate(range.to)}` };
  }

  if (mode === 'week') {
    const daysToMonday = (now.getDay() + 6) % 7;
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysToMonday + offset * 7);
    const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6);
    const from = getLocalDateString(start);
    const to = clampToToday(end);
    return { from, to, label: `${formatShortDate(from)} - ${formatShortDate(to)}` };
  }

  if (mode === 'month') {
    const first = new Date(now.getFullYear(), now.getMonth() + offset, 1);
    const last = new Date(first.getFullYear(), first.getMonth() + 1, 0);
    return {
      from: getLocalDateString(first),
      to: clampToToday(last),
      label: first.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' }),
    };
  }

  if (mode === 'quarter' || mode === 'halfyear') {
    const monthsPerPart = mode === 'quarter' ? 3 : 6;
    const partsPerYear = 12 / monthsPerPart;
    const total = Math.floor(now.getMonth() / monthsPerPart) + offset;
    const part = ((total % partsPerYear) + partsPerYear) % partsPerYear;
    const year = now.getFullYear() + Math.floor(total / partsPerYear);
    const first = new Date(year, part * monthsPerPart, 1);
    const last = new Date(year, part * monthsPerPart + monthsPerPart, 0);
    return {
      from: getLocalDateString(first),
      to: clampToToday(last),
      label: `${mode === 'quarter' ? 'Q' : 'H'}${part + 1} ${year}`,
    };
  }

  const year = now.getFullYear() + offset;
  return {
    from: getLocalDateString(new Date(year, 0, 1)),
    to: clampToToday(new Date(year, 11, 31)),
    label: String(year),
  };
}

export function computeDateRange(
  mode: PeriodMode,
  selectedDate: string,
  rangeFrom: string,
  rangeTo: string,
  offset: number,
  now: Date = new Date()
): { from?: string; to?: string } {
  if (mode === 'day') return { from: selectedDate, to: selectedDate };
  if (mode === 'all') return { from: undefined, to: undefined };
  if (mode === 'range') return { from: rangeFrom || undefined, to: rangeTo || undefined };
  const { from, to } = computeOffsetPeriod(mode, offset, now);
  return { from, to };
}

// -- Trend badge ---------------------------------------------------------------

export function getRecordTrend(
  current: number,
  prev: number,
  higherIsBetter: boolean
): { arrow: string; pct: string; cls: string } | null {
  if (prev === 0 && current === 0) return null;
  if (prev === 0) {
    return { arrow: '↑', pct: 'new', cls: higherIsBetter ? 'rec-trend-pos' : 'rec-trend-neg' };
  }
  const pct = ((current - prev) / prev) * 100;
  if (Math.abs(pct) < 3) {
    return { arrow: '→', pct: `${Math.abs(pct).toFixed(0)}%`, cls: 'rec-trend-neu' };
  }
  const isUp = pct > 0;
  return {
    arrow: isUp ? '↑' : '↓',
    pct: `${Math.abs(pct).toFixed(0)}%`,
    cls: isUp === higherIsBetter ? 'rec-trend-pos' : 'rec-trend-neg',
  };
}

// -- Filtering and totals ------------------------------------------------------

export function filterRecordJobs(jobs: Job[], filters: RecordJobFilters): Job[] {
  let result = filters.customerId ? jobs.filter((job) => job.customerId === filters.customerId) : jobs;
  if (filters.rmpHandler) {
    result = result.filter((job) => job.rmpHandler === filters.rmpHandler);
  }
  if (filters.flow !== 'all') {
    result = result.filter((job) => (job.jobFlowType || 'slw_work') === filters.flow);
  }
  if (filters.flow === 'agent_work' && filters.agentWorkName) {
    result = result.filter((job) => (job.workTypeName || '').trim() === filters.agentWorkName);
  }
  return result;
}

/** Own-work revenue and agent commission, kept apart: agent work bills the customer in full but SLW keeps only the commission. */
export function splitAgentWork(groups: JobGroup[]): AgentWorkSplit {
  const totals: AgentWorkSplit = { slwWorkRevenue: 0, agentCommissionReceivable: 0 };
  groups.forEach((group) =>
    group.jobs.forEach((job) => {
      if (isAgentWorkJob(job)) {
        totals.agentCommissionReceivable += getJobAgentCommissionIncome(job);
      } else {
        totals.slwWorkRevenue += getJobFinalBillValue(job);
      }
    })
  );
  return totals;
}

export function buildRecordRow(group: JobGroup, customer: Pick<Customer, 'name' | 'type'> | undefined): RecordRow {
  const payment = getJobCardPaymentSummary(group.jobs);
  const dcNumbers = [...new Set(group.jobs.map((job) => (job.dcNo || '').trim()).filter(Boolean))];
  return {
    id: group.key,
    date: group.primary.date,
    jobCardId: group.primary.jobCardId || `LEGACY-${group.primary.id}`,
    billNo: group.primary.billNo || undefined,
    dcNo: dcNumbers.join(', ') || undefined,
    customerName: customer?.name || 'Unknown',
    customerType: customer?.type || '',
    lineCount: group.lineCount,
    workSummary: [...new Set(group.jobs.map((job) => job.workTypeName))].join(', '),
    finalBill: payment.finalBill,
    commission: group.jobs.reduce((sum, job) => sum + getJobWorkerCommissionExpense(job), 0),
    ourNet: payment.net,
    paid: payment.paid,
    pending: payment.pending,
    paymentStatus: payment.status,
  };
}

export function buildRecordsSummary(rows: RecordRow[], groups: JobGroup[]) {
  const totalBill = rows.reduce((sum, row) => sum + row.finalBill, 0);
  const totalNet = rows.reduce((sum, row) => sum + row.ourNet, 0);
  const totalCommission = rows.reduce((sum, row) => sum + row.commission, 0);
  const totalAgentCommissionReceived = groups.reduce(
    (sum, group) => sum + group.jobs.reduce((jobSum, job) => jobSum + getJobAgentCommissionIncome(job), 0),
    0
  );
  const totalAgentWorkRevenue = groups.reduce(
    (sum, group) =>
      sum + group.jobs.reduce((jobSum, job) => (isAgentWorkJob(job) ? jobSum + getJobFinalBillValue(job) : jobSum), 0),
    0
  );
  const workDays = new Set(groups.flatMap((group) => group.jobs.map((job) => job.date))).size;

  return {
    totalCards: rows.length,
    totalBill,
    totalNet,
    totalPaid: rows.reduce((sum, row) => sum + row.paid, 0),
    totalPending: rows.reduce((sum, row) => sum + row.pending, 0),
    totalCommission,
    totalAgentWorkRevenue,
    totalAgentCommissionReceived,
    grossProfit: totalBill - totalCommission - totalAgentWorkRevenue + totalAgentCommissionReceived,
    workDays,
    avgPerDay: workDays > 0 ? totalNet / workDays : 0,
    // Cards with at least a partial payment.
    paidCards: rows.filter((row) => row.paymentStatus === 'Paid' || row.paymentStatus === 'Partially Paid').length,
  };
}

/** The comparison figures behind the trend badges, for the period just before the one on screen. */
export function summarizePreviousPeriod(groups: JobGroup[]) {
  const cards = groups.map((group) => getJobCardPaymentSummary(group.jobs));
  const totalBill = cards.reduce((sum, card) => sum + card.finalBill, 0);
  const totalReceived = cards.reduce((sum, card) => sum + card.paid, 0);
  return {
    totalBill,
    grossProfit: cards.reduce((sum, card) => sum + card.net, 0),
    totalReceived,
    outstanding: Math.max(0, totalBill - totalReceived),
    ...splitAgentWork(groups),
  };
}
