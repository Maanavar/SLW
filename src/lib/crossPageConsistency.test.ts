import { describe, expect, it } from 'vitest';
import type { CommissionPayment, CommissionWorker, Customer, Job, Payment } from '@/types';
import {
  buildAllocatedCollectionTotals,
  buildCollectionRecords,
  calculateCustomerBalanceAmounts,
  calculateVoucherAwareJobOutstanding,
} from './customerBalanceUtils';
import {
  calculateCommissionMetrics,
  calculateCustomerAgeing,
  calculateCustomerFinancials,
  calculatePaymentMetrics,
  calculateRevenueMetrics,
  calculateWorkerCommissionSummary,
  splitCollectionsByMode,
} from './financeUtils';
import { calculateMonthlyBalances } from './reportUtils';
import { calculateCustomerBalance, getJobFinalBillValue } from './jobUtils';
import { getEarlierDues } from './cardCollection';

/**
 * Every screen derives its money from the same ledger, so any two screens asked the same
 * question must return the same number. Each case below is a divergence that shipped:
 * the pages disagreed, and the tests that existed at the time all passed because none of
 * them ever compared one page's answer against another's.
 */

const CUSTOMER: Customer = {
  id: 1,
  name: 'Test',
  shortCode: 'T',
  type: 'Monthly',
  hasCommission: false,
  requiresDc: false,
  notes: '',
  isActive: true,
};

function job(id: number, date: string, amount: number, extra: Partial<Job> = {}): Job {
  return {
    id,
    customerId: 1,
    workTypeName: 'Turning',
    quantity: 1,
    amount,
    commissionAmount: 0,
    date,
    paidAmount: 0,
    ...extra,
  } as Job;
}

function payment(id: number, date: string, amount: number, scope: Partial<Payment> = {}): Payment {
  return { id, customerId: 1, amount, date, paymentMode: 'Cash', ...scope };
}

const JUNE = { from: '2026-06-01', to: '2026-06-30' };

describe('a voucher is credited to the period of the work it settles', () => {
  // May work 5000 unpaid; June work 3000. A 5000 voucher banked 15 Jun, scoped to MAY.
  const jobs = [job(1, '2026-05-10', 5000), job(2, '2026-06-10', 3000)];
  const payments = [payment(1, '2026-06-15', 5000, { paymentForMonth: '2026-05' })];

  it('Finance Reports and the Dashboard report the same June collections', () => {
    const finance = calculatePaymentMetrics(jobs, payments, JUNE);
    const dashboard = buildAllocatedCollectionTotals(jobs, payments, JUNE).get(1) || 0;

    expect(finance.totalReceived).toBe(0);
    expect(dashboard).toBe(0);
    expect(finance.totalOutstanding).toBe(3000);
  });

  it('collection rate cannot exceed 100% of the revenue it is measured against', () => {
    expect(calculatePaymentMetrics(jobs, payments, JUNE).collectionRate).toBe(0);
    expect(calculatePaymentMetrics(jobs, payments, { from: '2026-05-01', to: '2026-05-31' })
      .collectionRate).toBe(100);
  });

  it('the Customers tab and the Dashboard agree on outstanding', () => {
    const customersTab = calculateCustomerFinancials(jobs, payments, [CUSTOMER], JUNE)[0];
    const dashboard = calculateCustomerBalanceAmounts([CUSTOMER], jobs, payments, JUNE).get(1)!;

    expect(customersTab.totalOutstanding).toBe(3000);
    expect(dashboard.balance).toBe(3000);
  });
});

describe('ageing files debt under the age it actually is', () => {
  // January bill unpaid; a recent voucher explicitly scoped to August work.
  const jobs = [job(1, '2026-01-10', 5000), job(2, '2026-08-01', 3000)];
  const payments = [payment(1, '2026-08-02', 3000, { paymentForMonth: '2026-08' })];

  it('does not retire an old bill with money scoped to recent work', () => {
    const ageing = calculateCustomerAgeing(jobs, payments, [CUSTOMER])[0];
    const byJob = new Map(
      calculateVoucherAwareJobOutstanding(jobs, payments, 1).map((r) => [r.job.id, r.dueAmount])
    );

    expect(byJob.get(1)).toBe(5000);
    expect(byJob.get(2)).toBe(0);

    // The whole debt is the January bill, so all of it must sit in the oldest band.
    expect(ageing.total).toBe(5000);
    expect(ageing.band4).toBe(5000);
    expect(ageing.current).toBe(0);
  });

  it('the ageing row agrees with the drill-down it opens', () => {
    const ageing = calculateCustomerAgeing(jobs, payments, [CUSTOMER])[0];
    const drillDownTotal = calculateVoucherAwareJobOutstanding(jobs, payments, 1).reduce(
      (sum, row) => sum + row.dueAmount,
      0
    );
    expect(ageing.total).toBe(drillDownTotal);
  });

  it('brought-forward balances age, and advances net off', () => {
    const withOpening: Customer = { ...CUSTOMER, openingBalance: 2000 };
    expect(calculateCustomerAgeing(jobs, payments, [withOpening])[0].band4).toBe(7000);

    const withAdvance: Customer = { ...CUSTOMER, advanceBalance: 1000 };
    expect(calculateCustomerAgeing(jobs, payments, [withAdvance])[0].total).toBe(4000);
  });
});

describe('agent work is billed at the invoice value everywhere', () => {
  const agentJob = job(1, '2026-06-10', 10000, {
    jobFlowType: 'agent_work',
    agentCommissionAmount: 500,
    agentTdsAmount: 200,
  });
  const jobs = [agentJob];

  it('the Dashboard balance row bills what the Invoice bills', () => {
    const row = calculateCustomerBalanceAmounts([CUSTOMER], jobs, [], JUNE).get(1)!;
    expect(getJobFinalBillValue(agentJob)).toBe(10000);
    expect(row.finalBill).toBe(10000);
    expect(row.balance).toBe(10000);
  });

  it('the ageing total matches the dashboard balance', () => {
    expect(calculateCustomerAgeing(jobs, [], [CUSTOMER])[0].total).toBe(
      calculateCustomerBalanceAmounts([CUSTOMER], jobs, [], JUNE).get(1)!.balance
    );
  });

  it('the P&L foots: revenue less what is not ours equals gross profit', () => {
    const m = calculateRevenueMetrics(jobs, [], JUNE);
    expect(m.totalRevenue - m.commissionExpense - m.agentPayout - m.agentTds).toBe(m.grossProfit);
    expect(m.grossProfit).toBe(500);
    expect(m.agentPayout).toBe(9300);
    expect(m.agentTds).toBe(200);
  });
});

describe('every balance function answers the same question the same way', () => {
  const withAdvance: Customer = { ...CUSTOMER, advanceBalance: 1000 };
  const jobs = [job(1, '2026-06-10', 3000)];

  it('dashboard, Record Payment modal and job card overlay agree', () => {
    const dashboard = calculateCustomerBalanceAmounts([withAdvance], jobs, [], JUNE).get(1)!.balance;
    const recordPaymentModal = calculateCustomerBalance(jobs, [], 1, 0, withAdvance.advanceBalance);
    const jobCardOverlay = getEarlierDues({ jobs, payments: [], customer: withAdvance });

    expect(dashboard).toBe(2000);
    expect(recordPaymentModal).toBe(2000);
    expect(jobCardOverlay).toBe(2000);
  });

  it('an overpaying customer shows as in credit rather than settled', () => {
    const overpaid = [payment(1, '2026-06-20', 4000, { paymentForMonth: '2026-06' })];
    expect(calculateCustomerBalanceAmounts([CUSTOMER], jobs, overpaid, JUNE).get(1)!.balance).toBe(
      -1000
    );
  });
});

describe('monthly balances split a voucher across the months it settles', () => {
  const jobs = [job(1, '2026-05-10', 4000), job(2, '2026-06-10', 4000)];
  const payments = [
    payment(1, '2026-06-20', 6000, {
      paymentForFromDate: '2026-05-01',
      paymentForDate: '2026-06-30',
    }),
  ];

  it('follow-up reminders chase the month that is actually unpaid', () => {
    const months = calculateMonthlyBalances(1, jobs, payments);
    const may = months.find((m) => m.monthKey === '2026-05')!;
    const jun = months.find((m) => m.monthKey === '2026-06')!;

    expect(may.paidFromPayments).toBe(4000);
    expect(may.balance).toBe(0);
    expect(jun.paidFromPayments).toBe(2000);
    expect(jun.balance).toBe(2000);
  });

  it('agrees with the allocated totals the Invoice uses', () => {
    const months = calculateMonthlyBalances(1, jobs, payments);
    (['2026-05', '2026-06'] as const).forEach((key) => {
      const month = months.find((m) => m.monthKey === key)!;
      const [y, m] = key.split('-').map(Number);
      const allocated =
        buildAllocatedCollectionTotals(jobs, payments, {
          from: `${key}-01`,
          to: `${key}-${String(new Date(y, m, 0).getDate())}`,
        }).get(1) || 0;
      expect(month.paidFromJobs + month.paidFromPayments).toBeCloseTo(allocated, 6);
    });
  });
});

describe('collected money is reported under the mode it arrived in', () => {
  // Card row says Cash; the money actually came in by UPI voucher.
  const jobs = [job(1, '2026-06-10', 1000, { paymentMode: 'Cash' })];
  const payments = [payment(1, '2026-06-12', 1000, { paymentMode: 'UPI', paymentForMonth: '2026-06' })];

  it('a UPI voucher is not reported as Cash', () => {
    const modes = splitCollectionsByMode(buildCollectionRecords(jobs, payments));
    expect(modes.upi).toBe(1000);
    expect(modes.cash).toBe(0);
  });

  it('the mode split always sums to the money received', () => {
    const records = buildCollectionRecords(jobs, payments);
    const modes = splitCollectionsByMode(records);
    const received = records.reduce((sum, r) => sum + r.amount, 0);
    expect(modes.cash + modes.upi + modes.bank + modes.cheque).toBeCloseTo(received, 6);
  });

  it('a Mixed voucher split across jobs keeps its components proportional', () => {
    const twoJobs = [job(1, '2026-06-10', 600), job(2, '2026-06-11', 400)];
    const mixed = [
      payment(1, '2026-06-12', 1000, {
        paymentMode: 'Mixed',
        breakdown: { cash: 400, upi: 600 },
        paymentForMonth: '2026-06',
      }),
    ];
    const modes = splitCollectionsByMode(buildCollectionRecords(twoJobs, mixed));
    expect(modes.cash).toBeCloseTo(400, 6);
    expect(modes.upi).toBeCloseTo(600, 6);
  });
});

describe('commission reconciles between headline, worker table and owner report', () => {
  const WORKERS: CommissionWorker[] = [
    { id: 10, customerId: 1, name: 'Raja', shareType: 'percentage', shareValue: 100, isActive: true },
  ];
  const commissionJob = (id: number, date: string, commission: number, workerId?: number): Job =>
    job(id, date, 1000, { commissionAmount: commission, commissionWorkerId: workerId });

  it('the headline equals the sum of the worker rows', () => {
    const jobs = [commissionJob(1, '2026-05-10', 2000, 10), commissionJob(2, '2026-06-10', 500, 10)];
    const cp: CommissionPayment[] = [
      { id: 1, workerId: 10, workerName: 'Raja', customerId: 1, jobIds: [], amount: 2000, date: '2026-06-20' } as CommissionPayment,
    ];

    const headline = calculateCommissionMetrics(jobs, cp, JUNE, WORKERS);
    const rows = calculateWorkerCommissionSummary(jobs, cp, WORKERS, JUNE);
    const rowTotal = rows.reduce((sum, r) => sum + r.outstanding, 0);

    expect(headline.commissionOutstanding).toBe(rowTotal);
    expect(headline.commissionOutstanding).toBe(-1500); // a genuine prepayment, not zero
  });

  it('the owner report shows the cash that actually left the till', () => {
    const jobs = [commissionJob(1, '2026-05-10', 2000, 10), commissionJob(2, '2026-06-10', 500, 10)];
    const cp: CommissionPayment[] = [
      { id: 1, workerId: 10, workerName: 'Raja', customerId: 1, jobIds: [], amount: 2000, date: '2026-06-20' } as CommissionPayment,
    ];
    const raja = calculateWorkerCommissionSummary(jobs, cp, WORKERS, JUNE)[0];

    // Owner Report reports totalPaid directly; capping it at `due` hid ₹1,500 of payout.
    expect(Math.max(0, raja.totalPaid)).toBe(2000);
  });

  it('commission with no worker tagged is reported, not silently dropped', () => {
    const jobs = [commissionJob(1, '2026-06-10', 2000, 10), commissionJob(2, '2026-06-11', 800)];
    const headline = calculateCommissionMetrics(jobs, [], JUNE, WORKERS);
    const rowTotal = calculateWorkerCommissionSummary(jobs, [], WORKERS, JUNE).reduce(
      (sum, r) => sum + r.totalDue,
      0
    );

    expect(headline.commissionDue).toBe(2800);
    expect(rowTotal).toBe(2000);
    expect(headline.commissionUnassigned).toBe(800);
    expect(rowTotal + headline.commissionUnassigned).toBe(headline.commissionDue);
  });
});

describe('the ledger never invents or loses money', () => {
  const jobs = [job(1, '2026-05-10', 5000, { paidAmount: 1000 }), job(2, '2026-06-10', 3000)];
  const payments = [
    payment(1, '2026-06-15', 4000, { paymentForMonth: '2026-05' }),
    payment(2, '2026-06-20', 2500),
  ];

  it('allocated records sum to every rupee received', () => {
    const cardMoney = jobs.reduce(
      (sum, j) => sum + Math.min(getJobFinalBillValue(j), Number(j.paidAmount) || 0),
      0
    );
    const voucherMoney = payments.reduce((sum, p) => sum + p.amount, 0);
    const ledger = buildCollectionRecords(jobs, payments).reduce((sum, r) => sum + r.amount, 0);

    expect(ledger).toBeCloseTo(cardMoney + voucherMoney, 6);
  });

  it('no job is ever allocated more than it was billed', () => {
    calculateVoucherAwareJobOutstanding(jobs, payments).forEach((row) => {
      expect(row.paidAmount).toBeLessThanOrEqual(getJobFinalBillValue(row.job) + 1e-9);
    });
  });

  it('period slices sum to the all-time total', () => {
    const all = buildAllocatedCollectionTotals(jobs, payments).get(1) || 0;
    const sliced = ['2026-05', '2026-06', '2026-07'].reduce((sum, key) => {
      const [y, m] = key.split('-').map(Number);
      return (
        sum +
        (buildAllocatedCollectionTotals(jobs, payments, {
          from: `${key}-01`,
          to: `${key}-${String(new Date(y, m, 0).getDate())}`,
        }).get(1) || 0)
      );
    }, 0);

    expect(sliced).toBeCloseTo(all, 6);
  });
});
