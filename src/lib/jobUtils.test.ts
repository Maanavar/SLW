import { describe, expect, it } from 'vitest';
import type { Customer, Job } from '@/types';
import {
  buildDcUpdateFields,
  calculateCustomerBalance,
  getJobFinalBillValue,
  getJobNetValue,
  getPaymentStatusFromAmounts,
  isDcApplicableCustomer,
  vehicleNoMatches,
} from './jobUtils';

function createJob(overrides: Partial<Job> = {}): Job {
  return {
    id: 1,
    customerId: 1,
    workTypeName: 'Turning',
    quantity: 1,
    amount: 0,
    commissionAmount: 0,
    date: '2026-05-01',
    ...overrides,
  };
}

describe('buildDcUpdateFields', () => {
  it('sends null for cleared fields so the clear survives JSON', () => {
    const body = JSON.stringify(
      buildDcUpdateFields({ dcNo: ' ', vehicleNo: '', dcDate: '', dcApproval: true })
    );
    expect(JSON.parse(body)).toEqual({ dcNo: null, vehicleNo: null, dcDate: null, dcApproval: true });
  });

  it('trims and upper-cases what was entered', () => {
    expect(
      buildDcUpdateFields({ dcNo: ' 1101 ', vehicleNo: 'tn39cd2866 ', dcDate: '2026-11-30', dcApproval: false })
    ).toEqual({ dcNo: '1101', vehicleNo: 'TN39CD2866', dcDate: '2026-11-30', dcApproval: false });
  });
});

describe('vehicleNoMatches', () => {
  it('ignores spaces and dashes on either side', () => {
    expect(vehicleNoMatches('TN39CD2866', 'tn 39 cd')).toBe(true);
    expect(vehicleNoMatches('TN 39-CD-2866', 'cd2866')).toBe(true);
    expect(vehicleNoMatches('TN39CD2866', '9999')).toBe(false);
  });

  it('never matches on an empty query or a missing number', () => {
    expect(vehicleNoMatches('TN39CD2866', ' - ')).toBe(false);
    expect(vehicleNoMatches(null, 'tn')).toBe(false);
  });
});

describe('jobUtils', () => {
  it('calculates final bill as amount plus commission', () => {
    const job = createJob({ amount: 500, commissionAmount: 50 });
    expect(getJobFinalBillValue(job)).toBe(550);
  });

  it('derives payment status from paid and due amounts', () => {
    expect(getPaymentStatusFromAmounts(0, 100)).toBe('Pending');
    expect(getPaymentStatusFromAmounts(40, 100)).toBe('Partially Paid');
    expect(getPaymentStatusFromAmounts(100, 100)).toBe('Paid');
    expect(getPaymentStatusFromAmounts(120, 100)).toBe('Paid');
  });

  it('computes SLW and agent net values correctly', () => {
    const slwJob = createJob({ amount: 800, jobFlowType: 'slw_work' });
    const agentJob = createJob({
      id: 2,
      amount: 1000,
      jobFlowType: 'agent_work',
      agentCommissionAmount: 180,
      agentTdsAmount: 20,
    });

    expect(getJobNetValue(slwJob)).toBe(800);
    // TDS is a government pass-through — only commission is SLW income
    expect(getJobNetValue(agentJob)).toBe(180);
  });

  it('adds vouchers to card settlements instead of taking the larger', () => {
    const jobs: Job[] = [
      createJob({ id: 1, customerId: 1, amount: 1000, commissionAmount: 100, paidAmount: 400 }),
    ];
    // 400 settled on the card + a 500 voucher = 900 of the 1100 bill collected.
    const payments = [{ customerId: 1, amount: 500 }];
    expect(calculateCustomerBalance(jobs, payments, 1, 0)).toBe(200);
  });

  it('falls back to job-paid amounts when no vouchers exist (legacy data)', () => {
    const jobs: Job[] = [
      createJob({ id: 1, customerId: 1, amount: 1000, commissionAmount: 100, paidAmount: 600 }),
    ];
    // No payment vouchers — use job.paidAmount
    expect(calculateCustomerBalance(jobs, [], 1, 0)).toBe(500);
  });

  it('shows a customer who paid the card in full and then a voucher as in credit', () => {
    const jobs: Job[] = [
      createJob({ id: 1, customerId: 1, amount: 1000, commissionAmount: 0, paidAmount: 1000 }),
    ];
    const payments = [{ customerId: 1, amount: 700 }];
    expect(calculateCustomerBalance(jobs, payments, 1, 0)).toBe(-700);
  });

  it('reports credit as a negative balance instead of flooring it to zero', () => {
    const jobs: Job[] = [
      createJob({ id: 1, customerId: 1, amount: 1000, commissionAmount: 0, paidAmount: 600 }),
    ];
    const payments = [{ customerId: 1, amount: 700 }];
    expect(calculateCustomerBalance(jobs, payments, 1, 0)).toBe(-300);
  });

  it('is negative for bill 1000 paid 1500, and a negative opening balance carries through', () => {
    const jobs: Job[] = [createJob({ id: 1, customerId: 1, amount: '1000' as unknown as number })];
    const payments = [{ customerId: 1, amount: '1500' as unknown as number }];
    expect(calculateCustomerBalance(jobs, payments, 1, 0)).toBe(-500);
    expect(calculateCustomerBalance(jobs, [], 1, -250)).toBe(750);
  });

  it('adds a tagged settlement voucher to the card settlement rather than suppressing it', () => {
    const jobs: Job[] = [
      createJob({
        id: 1,
        customerId: 1,
        jobCardId: 'JC-1',
        amount: 1000,
        paidAmount: 1000,
      }),
    ];
    const payments = [{ customerId: 1, amount: 700, notes: 'From JobCard JC-1' }];

    // Card settlements and vouchers are separate money (CLAUDE.md "Payments and balances").
    expect(calculateCustomerBalance(jobs, payments, 1, 0)).toBe(-700);
  });

  it('matches WP balance from card settlements plus vouchers', () => {
    const jobs: Job[] = [
      // April collected on the cards; May collected by voucher.
      createJob({ id: 1, customerId: 1, amount: 10150, paidAmount: 10150 }),
      createJob({ id: 2, customerId: 1, amount: 14250, paidAmount: 0 }),
      createJob({ id: 3, customerId: 1, amount: 9700, paidAmount: 0 }),
    ];
    const payments = [{ customerId: 1, amount: 14250 }];

    expect(calculateCustomerBalance(jobs, payments, 1, 0)).toBe(9700);
  });

  it('identifies DC-applicable customers from flag or name heuristic', () => {
    const customerByFlag: Customer = {
      id: 1,
      name: 'Any Customer',
      shortCode: 'ANY',
      type: 'Monthly',
      hasCommission: false,
      requiresDc: true,
      notes: '',
      isActive: true,
    };

    const customerByName: Customer = {
      ...customerByFlag,
      id: 2,
      requiresDc: false,
      name: 'Mahalingam Traders',
      shortCode: 'MHL',
    };

    expect(isDcApplicableCustomer(customerByFlag)).toBe(true);
    expect(isDcApplicableCustomer(customerByName)).toBe(true);
  });
});
