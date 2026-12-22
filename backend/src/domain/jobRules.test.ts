import { describe, expect, it } from 'vitest';
import {
  assertAgentDeductionsWithinAmount,
  assertJobNotAfterDcDate,
  assertRmpHandlerPresent,
  derivePaymentStatus,
  normalizeJobMoney,
} from './jobRules';

const base = {
  amount: 10000,
  commissionAmount: 0,
  paidAmount: null,
  paymentStatus: null,
  jobFlowType: 'slw_work',
};

describe('normalizeJobMoney', () => {
  it('zeroes a stale worker commission on agent work so the bill and P&L foot', () => {
    const result = normalizeJobMoney(
      { ...base, jobFlowType: 'agent_work', commissionAmount: 500 },
      { enforcePaidCap: true }
    );
    expect(result.commissionAmount).toBe(0);
  });

  it('keeps worker commission on SLW work', () => {
    const result = normalizeJobMoney({ ...base, commissionAmount: 500 }, { enforcePaidCap: true });
    expect(result.commissionAmount).toBe(500);
  });

  it('rejects a settlement larger than amount + commission', () => {
    expect(() =>
      normalizeJobMoney({ ...base, commissionAmount: 500, paidAmount: 10600 }, { enforcePaidCap: true })
    ).toThrow(/more than the job's bill/);
  });

  it('tolerates a one-paisa float overshoot', () => {
    expect(() =>
      normalizeJobMoney({ ...base, paidAmount: 10000.004 }, { enforcePaidCap: true })
    ).not.toThrow();
  });

  it('allows an existing over-settlement to stay when the cap is not enforced', () => {
    const result = normalizeJobMoney({ ...base, paidAmount: 12000 }, { enforcePaidCap: false });
    expect(result.paymentStatus).toBe('Paid');
  });

  it('derives the status from the settlement, so "Paid" cannot sit beside nothing paid', () => {
    expect(
      normalizeJobMoney({ ...base, paidAmount: 0, paymentStatus: 'Paid' }, { enforcePaidCap: true })
        .paymentStatus
    ).toBe('Pending');
    expect(
      normalizeJobMoney({ ...base, paidAmount: 4000, paymentStatus: 'Pending' }, { enforcePaidCap: true })
        .paymentStatus
    ).toBe('Partially Paid');
  });

  it('leaves the status alone when no settlement is recorded', () => {
    expect(
      normalizeJobMoney({ ...base, paidAmount: null, paymentStatus: 'Paid' }, { enforcePaidCap: true })
        .paymentStatus
    ).toBe('Paid');
  });
});

describe('derivePaymentStatus', () => {
  it('treats a zero bill as pending', () => {
    expect(derivePaymentStatus(0, 0)).toBe('Pending');
  });
});

describe('assertAgentDeductionsWithinAmount', () => {
  it('rejects commission + TDS above the card amount', () => {
    expect(() =>
      assertAgentDeductionsWithinAmount([{ amount: 1000, agentCommissionAmount: 950, agentTdsAmount: 100 }], 'card')
    ).toThrow(/more than the card amount/);
  });

  it('judges a multi-line card on its total, not line by line', () => {
    expect(() =>
      assertAgentDeductionsWithinAmount(
        [
          { amount: 200, agentCommissionAmount: 1000, agentTdsAmount: 100 },
          { amount: 9800, agentCommissionAmount: 0, agentTdsAmount: 0 },
        ],
        'card'
      )
    ).not.toThrow();
  });
});

describe('assertJobNotAfterDcDate', () => {
  it('accepts a job dated before or on the DC date', () => {
    expect(() => assertJobNotAfterDcDate('2026-11-01', '2026-11-02')).not.toThrow();
    expect(() => assertJobNotAfterDcDate('2026-11-02', '2026-11-02')).not.toThrow();
  });

  it('rejects a job dated after the DC date', () => {
    expect(() => assertJobNotAfterDcDate('2026-11-03', '2026-11-02')).toThrow(/later than the DC date/);
  });

  it('ignores a missing DC date', () => {
    expect(() => assertJobNotAfterDcDate('2026-11-03', null)).not.toThrow();
  });
});

describe('assertRmpHandlerPresent', () => {
  it('requires a handler', () => {
    expect(() => assertRmpHandlerPresent(null)).toThrow(/handler/);
    expect(() => assertRmpHandlerPresent('Raja')).not.toThrow();
  });
});
