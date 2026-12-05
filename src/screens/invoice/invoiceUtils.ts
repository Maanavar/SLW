import { isWagenAutosCustomerLabel } from '@/constants/customers';
import {
  buildAllocatedCollectionTotals,
  calculateVoucherAwareJobOutstanding,
} from '@/lib/customerBalanceUtils';
import { getJobFinalBillValue, isMahalingamCustomer } from '@/lib/jobUtils';
import type { Customer, Job, Payment, WorkType } from '@/types';

export type CustomerGroup = 'rmp' | 'ww' | 'nm' | 'default';

export function getCustomerGroup(customer: Customer): CustomerGroup {
  // Explicit field takes priority over shortCode heuristic
  if (customer.invoiceGroup) return customer.invoiceGroup;
  const code = customer.shortCode.toUpperCase().trim();
  if (code === 'RMP') return 'rmp';
  if (code === 'WW') return 'ww';
  if (isMahalingamCustomer(customer)) return 'nm';
  return 'default';
}

// job.workTypeName = full name (what we want to display)
// job.workName     = shortCode (never use as display text)
//
// resolveWorkTypeName cross-checks against the live workTypes store so that
// any shortCode or legacy abbreviated value is expanded to the current full name.
export function resolveWorkTypeName(rawName: string, workTypes: WorkType[]): string {
  if (!rawName) return '-';
  const lower = rawName.toLowerCase().trim();

  // 1. Exact match on full name (most common path)
  const byName = workTypes.find((wt) => wt.name.toLowerCase() === lower);
  if (byName) return byName.name;

  // 2. Exact match on shortCode (handles legacy entries stored as code)
  const byCode = workTypes.find((wt) => wt.shortCode.toLowerCase() === lower);
  if (byCode) return byCode.name;

  // 3. Partial prefix match: only the first word(s) were stored ("Surface" -> "Surface Grinding")
  const byPrefix = workTypes.find((wt) => wt.name.toLowerCase().startsWith(lower + ' '));
  if (byPrefix) return byPrefix.name;

  // 4. Best effort for truly unknown entries
  return rawName;
}

export function resolveWorkLabel(job: Job, workTypes: WorkType[]): string {
  const base = resolveWorkTypeName(job.workTypeName || job.workName || '', workTypes);
  return job.workMode === 'Spot' || job.isSpotWork ? `${base} (Spot)` : base;
}

export function getMonthRange(month: string): { start: string; end: string } {
  const [year, m] = month.split('-').map(Number);
  const start = `${year}-${String(m).padStart(2, '0')}-01`;
  const lastDay = new Date(year, m, 0).getDate();
  const end = `${year}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
  return { start, end };
}

export function getMonthLabel(month: string): string {
  const [year, m] = month.split('-').map(Number);
  return new Date(year, m - 1, 1).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
}

export function formatDate(dateStr: string): string {
  if (!dateStr) return '-';
  const [year, month, day] = dateStr.split('-').map(Number);
  return new Date(year, month - 1, day).toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

export function formatDateShort(dateStr: string): string {
  if (!dateStr) return '-';
  const [year, month, day] = dateStr.split('-').map(Number);
  return new Date(year, month - 1, day).toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
  });
}

export function isWpCustomer(customer: Customer | null): boolean {
  if (!customer) return false;
  const code = (customer.shortCode || '').trim().toUpperCase();
  const name = (customer.name || '').trim().toUpperCase();
  return code === 'WP' || name === 'WP' || name.startsWith('WP ');
}

export function isWagenAutosCustomer(customer: Customer | null): boolean {
  if (!customer) return false;
  return isWagenAutosCustomerLabel(customer.name, customer.shortCode);
}

export function getBillNumberSortValue(value?: string): number {
  if (!value) return Number.MAX_SAFE_INTEGER;
  const match = value.match(/\d+/);
  if (!match) return Number.MAX_SAFE_INTEGER;
  const parsed = Number.parseInt(match[0], 10);
  return Number.isFinite(parsed) ? parsed : Number.MAX_SAFE_INTEGER;
}

export interface InvoicePeriodFilter {
  periodStart: string;
  periodEnd: string;
  customerGroup: CustomerGroup;
  /** 'all' or an RMP handler name; only honoured for the RMP group. */
  rmpHandlerFilter: string;
}

/** The works to bill in a period, in invoice order (RMP by bill number, others by date). */
export function selectInvoiceJobs(customerJobs: Job[], filter: InvoicePeriodFilter): Job[] {
  const { periodStart, periodEnd, customerGroup, rmpHandlerFilter } = filter;
  const labelCompare = (a?: string, b?: string) =>
    (a ?? '').localeCompare(b ?? '', undefined, { numeric: true, sensitivity: 'base' });

  return customerJobs
    .filter((job) => {
      if (!periodStart || job.date < periodStart || job.date > periodEnd) return false;
      if (customerGroup === 'rmp' && rmpHandlerFilter !== 'all') {
        if ((job.rmpHandler ?? '').toLowerCase() !== rmpHandlerFilter.toLowerCase()) return false;
      }
      return true;
    })
    .sort((a, b) => {
      if (customerGroup === 'rmp') {
        const billDiff = getBillNumberSortValue(a.billNo) - getBillNumberSortValue(b.billNo);
        if (billDiff !== 0) return billDiff;
        const billLabelDiff = labelCompare(a.billNo, b.billNo);
        if (billLabelDiff !== 0) return billLabelDiff;
      }
      const dateDiff = a.date.localeCompare(b.date);
      return dateDiff !== 0 ? dateDiff : labelCompare(a.billNo, b.billNo);
    });
}

/**
 * Money already received against the works on this invoice.
 *
 * Voucher money is credited to the period of the work it settles, so a payment whose scope spans
 * several months is split across them instead of counted whole in each.
 *
 * When a handler filter narrows the invoice, only that handler's works are billed, so only the
 * money settling those works may be deducted. Allocation still runs over the customer's full job
 * list (a voucher settles whatever it settles) and the total is then taken across the invoiced
 * works alone. Deducting the whole period's receipts from a filtered bill understated Balance Due
 * and could drive it negative.
 */
export function calculateInvoicePaid(
  customerId: number,
  customerJobs: Job[],
  customerPayments: Payment[],
  invoicedJobs: Job[],
  period: { from: string; to: string }
): number {
  const periodJobCount = customerJobs.filter((job) => job.date >= period.from && job.date <= period.to).length;
  if (invoicedJobs.length === periodJobCount) {
    return buildAllocatedCollectionTotals(customerJobs, customerPayments, period).get(customerId) || 0;
  }

  const invoicedJobIds = new Set(invoicedJobs.map((job) => job.id));
  return calculateVoucherAwareJobOutstanding(customerJobs, customerPayments, customerId)
    .filter((row) => invoicedJobIds.has(row.job.id))
    .reduce((sum, row) => sum + row.paidAmount, 0);
}

export function calculateInvoiceTotals(input: {
  invoicedJobs: Job[];
  oldBalance: number;
  paymentsReceived: number;
  /** DC-group customers and WP/Wagen Autos are billed per period, with no carried balance. */
  excludePreviousBalance: boolean;
}) {
  const periodTotal = input.invoicedJobs.reduce((sum, job) => sum + getJobFinalBillValue(job), 0);
  const grossTotal = input.excludePreviousBalance ? periodTotal : input.oldBalance + periodTotal;
  return { periodTotal, grossTotal, balanceDue: grossTotal - input.paymentsReceived };
}
