import { getLocalDateString } from '@/lib/dateUtils';
import { getJobFinalBillValue, getJobWorkerCommissionExpense } from '@/lib/jobUtils';
import type { CommissionWorker, Job } from '@/types';

export type PeriodType = 'month' | 'quarter' | 'half' | 'all';

export interface WorkerCardRow {
  key: string;
  workerId: number;
  workerName: string;
  customerId: number;
  customerName: string;
  date: string;
  jobCardId: string;
  workTypeName: string;
  dcNo: string;
  dcDate: string;
  billNo: string;
  invoice: number;
  commission: number;
  workerOutstanding: number;
}

export function normalizeToken(value?: string): string {
  return String(value || '').toLowerCase().replace(/[^a-z]/g, '');
}

/** The worker a job's commission belongs to: the stored id, else a same-customer worker of that name. */
export function resolveCommissionWorkerId(job: Job, workers: CommissionWorker[]): number | null {
  if (typeof job.commissionWorkerId === 'number') return job.commissionWorkerId;
  const name = job.commissionWorkerName?.trim();
  if (!name) return null;
  const norm = name.toLowerCase();
  return workers.find((w) => w.customerId === job.customerId && w.name.toLowerCase() === norm)?.id ?? null;
}

export function getPeriodRange(
  period: PeriodType,
  offset: number,
  now: Date = new Date()
): { start: string | null; end: string | null; label: string } {
  if (period === 'all') return { start: null, end: null, label: 'All Time' };
  if (period === 'month') {
    let m = now.getMonth() + offset;
    const y = now.getFullYear() + Math.floor(m / 12);
    m = ((m % 12) + 12) % 12;
    const from = new Date(y, m, 1);
    const to = new Date(y, m + 1, 0);
    return {
      start: getLocalDateString(from),
      end: getLocalDateString(to),
      label: from.toLocaleString('en-IN', { month: 'long', year: 'numeric' }),
    };
  }
  if (period === 'quarter') {
    let q = Math.floor(now.getMonth() / 3) + offset;
    const y = now.getFullYear() + Math.floor(q / 4);
    q = ((q % 4) + 4) % 4;
    const from = new Date(y, q * 3, 1);
    const to = new Date(y, q * 3 + 3, 0);
    return { start: getLocalDateString(from), end: getLocalDateString(to), label: `Q${q + 1} ${y}` };
  }
  let h = (now.getMonth() < 6 ? 0 : 1) + offset;
  const y = now.getFullYear() + Math.floor(h / 2);
  h = ((h % 2) + 2) % 2;
  const from = new Date(y, h * 6, 1);
  const to = new Date(y, h * 6 + 6, 0);
  return { start: getLocalDateString(from), end: getLocalDateString(to), label: `H${h + 1} ${y}` };
}

/**
 * One row per (worker, job card) that carries worker commission. Cards without a resolvable
 * worker are left out, since there is nobody to pay.
 */
export function buildWorkerCardRows(
  jobs: Job[],
  workers: CommissionWorker[],
  outstandingByWorker: Map<number, number>,
  customerNameOf: (customerId: number) => string | undefined
): WorkerCardRow[] {
  const grouped = new Map<string, Job[]>();
  jobs.forEach((job) => {
    if (getJobWorkerCommissionExpense(job) <= 0) return;
    const workerId = resolveCommissionWorkerId(job, workers);
    if (workerId === null) return;
    const cardKey = job.jobCardId ? `card:${job.jobCardId}` : `legacy:${job.id}`;
    const key = `${workerId}:${cardKey}`;
    const list = grouped.get(key) ?? [];
    list.push(job);
    grouped.set(key, list);
  });

  return Array.from(grouped.entries()).map(([key, groupJobs]) => {
    const sorted = [...groupJobs].sort((a, b) => (a.jobCardLine || a.id) - (b.jobCardLine || b.id));
    const primary = sorted[0];
    const workerId = resolveCommissionWorkerId(primary, workers) ?? -1;
    return {
      key,
      workerId,
      workerName: workers.find((w) => w.id === workerId)?.name || primary.commissionWorkerName || 'Worker',
      customerId: primary.customerId,
      customerName: customerNameOf(primary.customerId) || '—',
      date: primary.date,
      jobCardId: primary.jobCardId || `LEGACY-${primary.id}`,
      workTypeName: primary.workTypeName || '—',
      dcNo: primary.dcNo || '',
      dcDate: primary.dcDate || '',
      billNo: primary.billNo || '',
      invoice: sorted.reduce((sum, j) => sum + getJobFinalBillValue(j), 0),
      commission: sorted.reduce((sum, j) => sum + getJobWorkerCommissionExpense(j), 0),
      workerOutstanding: outstandingByWorker.get(workerId) ?? 0,
    };
  });
}
