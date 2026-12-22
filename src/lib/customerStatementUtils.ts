import type { Job, Payment } from '@/types';
import { buildCollectionRecords, calculateOpeningBalanceForPeriod } from './customerBalanceUtils';
import { getJobFinalBillValue } from './jobUtils';

export interface StatementRow {
  date: string;
  kind: 'debit' | 'credit';
  description: string;
  reference: string;
  debit: number;
  credit: number;
  /** Running balance after this row. Positive = the customer owes SLW; negative = in credit. */
  balance: number;
}

export interface CustomerStatement {
  /** Position at the start of the range: profile opening balance, earlier bills and receipts, less any advance. */
  broughtForward: number;
  rows: StatementRow[];
  totalDebit: number;
  totalCredit: number;
  closing: number;
}

export interface StatementCustomer {
  id: number;
  openingBalance?: number | string | null;
  advanceBalance?: number | string | null;
}

// `|| 0` turns -0 into 0, so a settled balance never prints as "-0.00".
const toPaise = (value: number) => Math.round(value * 100) || 0;
const fromPaise = (value: number) => (value / 100) || 0;

interface DraftRow {
  date: string;
  kind: 'debit' | 'credit';
  description: string;
  reference: string;
  paise: number;
}

/**
 * A dated debit/credit statement with a running balance — what an accountant asks for first.
 *
 * It reads the same ledger as everything else: bills come from `getJobFinalBillValue`, receipts
 * from `buildCollectionRecords`, and receipts are filed on `creditDate` (the date of the work
 * they settle), so the closing balance is the invoice's balance due and the customer balance
 * for the same period. Pass the customer's COMPLETE `jobs` and `payments`; a truncated window
 * would drop old bills while keeping the receipts that settled them.
 *
 * Arithmetic is done in whole paise so a long running balance cannot drift by a rupee-cent.
 */
export function buildCustomerStatement(
  jobs: Job[],
  payments: Payment[],
  customer: StatementCustomer,
  range: { from?: string; to?: string } = {}
): CustomerStatement {
  const customerJobs = jobs.filter((job) => job.customerId === customer.id);
  const customerPayments = payments.filter((payment) => payment.customerId === customer.id);
  const from = range.from || '';
  const to = range.to || '9999-12-31';

  const opening = Number(customer.openingBalance) || 0;
  const advance = Number(customer.advanceBalance) || 0;
  const earlier = from
    ? calculateOpeningBalanceForPeriod(customerJobs, customerPayments, {
        customerId: customer.id,
        periodStart: from,
        openingBalance: opening,
      })
    : opening;
  const broughtForwardPaise = toPaise(earlier) - toPaise(advance);

  const drafts: DraftRow[] = [];

  const cards = new Map<string, { date: string; jobs: Job[] }>();
  customerJobs
    .filter((job) => job.date >= from && job.date <= to)
    .forEach((job) => {
      const key = `${job.date}|${job.jobCardId || `J${job.id}`}`;
      const card = cards.get(key);
      if (card) card.jobs.push(job);
      else cards.set(key, { date: job.date, jobs: [job] });
    });
  cards.forEach(({ date, jobs: cardJobs }) => {
    const paise = cardJobs.reduce((sum, job) => sum + toPaise(getJobFinalBillValue(job)), 0);
    if (paise === 0) return;
    const first = cardJobs[0];
    const works = [...new Set(cardJobs.map((job) => job.workTypeName).filter(Boolean))].join(', ');
    const refs = [first.jobCardId, first.billNo && `Bill ${first.billNo}`, first.dcNo && `DC ${first.dcNo}`]
      .filter(Boolean)
      .join(' · ');
    drafts.push({ date, kind: 'debit', description: works || 'Work', reference: refs, paise });
  });

  const referenceByPayment = new Map(
    customerPayments.map((payment) => [payment.id, payment.referenceNumber || ''])
  );
  const credits = new Map<string, DraftRow>();
  buildCollectionRecords(customerJobs, customerPayments)
    .filter((record) => record.creditDate >= from && record.creditDate <= to)
    .forEach((record) => {
      const fromVoucher = record.source === 'Payment Voucher';
      // An advance reads the same whether or not later work has used it, so a printed
      // statement does not change when new jobs are booked.
      const isCredit = record.jobId === null || Boolean(record.fromAdvance);
      const key = `${record.creditDate}|${fromVoucher ? `P${record.paymentId}` : 'card'}|${record.paymentMode}|${isCredit}`;
      const paise = toPaise(record.amount);
      const existing = credits.get(key);
      if (existing) {
        existing.paise += paise;
        return;
      }
      const received = record.receivedDate !== record.creditDate ? ` (received ${record.receivedDate})` : '';
      const description =
        isCredit
          ? `Advance / overpayment · ${record.paymentMode}${received}`
          : fromVoucher
            ? `Payment · ${record.paymentMode}${received}`
            : `Settled on job card · ${record.paymentMode}`;
      const ref = fromVoucher ? referenceByPayment.get(record.paymentId ?? -1) : '';
      credits.set(key, {
        date: record.creditDate,
        kind: 'credit',
        description,
        reference: fromVoucher ? [`Receipt #${record.paymentId}`, ref].filter(Boolean).join(' · ') : '',
        paise,
      });
    });
  drafts.push(...credits.values());

  // Bills before receipts on the same day, so a same-day settlement never shows a false credit.
  drafts.sort((a, b) => a.date.localeCompare(b.date) || (a.kind === b.kind ? 0 : a.kind === 'debit' ? -1 : 1));

  let running = broughtForwardPaise;
  let totalDebit = 0;
  let totalCredit = 0;
  const rows: StatementRow[] = drafts.map((draft) => {
    if (draft.kind === 'debit') {
      running += draft.paise;
      totalDebit += draft.paise;
    } else {
      running -= draft.paise;
      totalCredit += draft.paise;
    }
    return {
      date: draft.date,
      kind: draft.kind,
      description: draft.description,
      reference: draft.reference,
      debit: draft.kind === 'debit' ? fromPaise(draft.paise) : 0,
      credit: draft.kind === 'credit' ? fromPaise(draft.paise) : 0,
      balance: fromPaise(running),
    };
  });

  return {
    broughtForward: fromPaise(broughtForwardPaise),
    rows,
    totalDebit: fromPaise(totalDebit),
    totalCredit: fromPaise(totalCredit),
    closing: fromPaise(running),
  };
}
