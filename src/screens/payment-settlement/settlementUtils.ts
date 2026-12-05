import { RMP_HANDLERS } from '@/constants/domain';
import { getLocalDateString } from '@/lib/dateUtils';
import {
  getJobAgentCommissionIncome,
  getJobAgentSettlementPending,
  getJobCardPaymentSummary,
  getJobWorkerCommissionExpense,
  groupJobsByCard,
  isAgentWorkJob,
} from '@/lib/jobUtils';
import type { Customer, Job } from '@/types';

export type SettlementSortKey =
  | 'date'
  | 'customer'
  | 'card'
  | 'billNo'
  | 'dcNo'
  | 'vehicleNo'
  | 'work'
  | 'flow'
  | 'handler'
  | 'amount'
  | 'commission'
  | 'finalBill'
  | 'paid'
  | 'pending'
  | 'status';

export interface SettlementRow {
  key: string;
  jobs: Job[];
  customerId: number;
  customerName: string;
  customerCode: string;
  date: string;
  cardId: string;
  billNo: string;
  dcNo: string;
  vehicleNo: string;
  workSummary: string;
  lineCount: number;
  flowType: 'slw_work' | 'agent_work';
  handler: string;
  handlerTokens: string[];
  amount: number;
  commission: number;
  finalBill: number;
  paid: number;
  pending: number;
  status: 'Paid' | 'Pending' | 'Partially Paid';
  agentCommissionIncome: number;
  agentSettlementPending: number;
}

export interface SettlementFilters {
  customerId: number;
  /** Only honoured when the selected customer has both kinds of work. */
  flow: 'all' | 'slw_work' | 'agent_work';
  /** Lower-cased handler name; only honoured for Ramani Motors. */
  handler: string;
  search: string;
}

export function normalizeText(value: string | null | undefined): string {
  return (value || '').trim().toLowerCase();
}

function uniqueJoin(values: string[]): string {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))].join(' / ');
}

export function rowSearchText(row: SettlementRow): string {
  return [row.cardId, row.customerName, row.customerCode, row.billNo, row.dcNo, row.vehicleNo, row.workSummary, row.handler, row.flowType]
    .join(' ')
    .toLowerCase();
}

/** Parse a typed amount to paise-accurate rupees. */
export function toMoney(value: string): number {
  return Math.round(((parseFloat(value) || 0) + Number.EPSILON) * 100) / 100;
}

export function sumMoney(values: number[]): number {
  return Math.round((values.reduce((sum, value) => sum + value, 0) + Number.EPSILON) * 100) / 100;
}

export function getJobDateRange(jobs: Job[]): { from: string; to: string } {
  const dates = jobs.map((job) => job.date).filter(Boolean).sort();
  const fallback = getLocalDateString(new Date());
  return { from: dates[0] || fallback, to: dates[dates.length - 1] || fallback };
}

/** One row per job card. Pass resolved jobs so voucher money already counts as paid. */
export function buildSettlementRows(
  jobs: Job[],
  dateRange: { from: string; to: string } | null,
  customerOf: (customerId: number) => Pick<Customer, 'name' | 'shortCode'> | undefined
): SettlementRow[] {
  const scopedJobs = dateRange ? jobs.filter((job) => job.date >= dateRange.from && job.date <= dateRange.to) : jobs;

  return groupJobsByCard(scopedJobs).map((group) => {
    const customer = customerOf(group.primary.customerId);
    const summary = getJobCardPaymentSummary(group.jobs);
    const handlerTokens = [...new Set(group.jobs.map((job) => normalizeText(job.rmpHandler || '')).filter(Boolean))];

    return {
      key: group.key,
      jobs: group.jobs,
      customerId: group.primary.customerId,
      customerName: customer?.name || 'Unknown',
      customerCode: customer?.shortCode || '',
      date: group.primary.date,
      cardId: group.primary.jobCardId || `LEGACY-${group.primary.id}`,
      billNo: uniqueJoin(group.jobs.map((job) => job.billNo || '')),
      dcNo: uniqueJoin(group.jobs.map((job) => job.dcNo || '')),
      vehicleNo: uniqueJoin(group.jobs.map((job) => job.vehicleNo || '')),
      workSummary: group.jobs
        .map((job) => `${job.workTypeName}${job.workName ? ` - ${job.workName}` : ''}`)
        .slice(0, 2)
        .join(', '),
      lineCount: group.lineCount,
      flowType: group.jobs.every((job) => isAgentWorkJob(job)) ? 'agent_work' : 'slw_work',
      handler:
        handlerTokens.map((token) => RMP_HANDLERS.find((name) => name.toLowerCase() === token) ?? token).join(' / ') || '-',
      handlerTokens,
      amount: group.jobs.reduce((sum, job) => sum + (Number(job.amount) || 0), 0),
      commission: group.jobs.reduce((sum, job) => sum + getJobWorkerCommissionExpense(job), 0),
      finalBill: summary.finalBill,
      paid: summary.paid,
      pending: summary.pending,
      status: summary.status,
      agentCommissionIncome: group.jobs.reduce((sum, job) => sum + getJobAgentCommissionIncome(job), 0),
      agentSettlementPending: group.jobs.reduce((sum, job) => sum + getJobAgentSettlementPending(job), 0),
    };
  });
}

export function filterSettlementRows(rows: SettlementRow[], filters: SettlementFilters): SettlementRow[] {
  const query = filters.search.trim().toLowerCase();
  return rows
    .filter((row) => row.customerId === filters.customerId)
    .filter((row) => filters.flow === 'all' || row.flowType === filters.flow)
    .filter((row) => filters.handler === 'all' || row.handlerTokens.includes(filters.handler))
    .filter((row) => !query || rowSearchText(row).includes(query));
}

const STATUS_RANK: Record<SettlementRow['status'], number> = { Pending: 0, 'Partially Paid': 1, Paid: 2 };

export function sortSettlementRows(
  rows: SettlementRow[],
  sort: { key: SettlementSortKey; order: 'asc' | 'desc' } | null
): SettlementRow[] {
  if (!sort) return rows;
  const collator = new Intl.Collator('en-IN', { sensitivity: 'base', numeric: true });
  const direction = sort.order === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    switch (sort.key) {
      case 'date':
        return a.date.localeCompare(b.date) * direction;
      case 'customer':
        return collator.compare(a.customerName, b.customerName) * direction;
      case 'card':
        return collator.compare(a.cardId, b.cardId) * direction;
      case 'billNo':
        return collator.compare(a.billNo, b.billNo) * direction;
      case 'dcNo':
        return collator.compare(a.dcNo, b.dcNo) * direction;
      case 'vehicleNo':
        return collator.compare(a.vehicleNo, b.vehicleNo) * direction;
      case 'work':
        return collator.compare(a.workSummary, b.workSummary) * direction;
      case 'flow':
        return collator.compare(a.flowType, b.flowType) * direction;
      case 'handler':
        return collator.compare(a.handler, b.handler) * direction;
      case 'amount':
        return (a.amount - b.amount) * direction;
      case 'commission':
        return (a.commission - b.commission) * direction;
      case 'finalBill':
        return (a.finalBill - b.finalBill) * direction;
      case 'paid':
        return (a.paid - b.paid) * direction;
      case 'pending':
        return (a.pending - b.pending) * direction;
      case 'status':
        return (STATUS_RANK[a.status] - STATUS_RANK[b.status]) * direction;
      default:
        return 0;
    }
  });
}

export function summarizeSettlementRows(rows: SettlementRow[]) {
  return rows.reduce(
    (acc, row) => {
      acc.cards += 1;
      acc.amount += row.amount;
      acc.commission += row.commission;
      acc.finalBill += row.finalBill;
      acc.paid += row.paid;
      acc.pending += row.pending;
      acc.agentCommissionIncome += row.agentCommissionIncome;
      acc.agentSettlementPending += row.agentSettlementPending;
      return acc;
    },
    { cards: 0, amount: 0, commission: 0, finalBill: 0, paid: 0, pending: 0, agentCommissionIncome: 0, agentSettlementPending: 0 }
  );
}
