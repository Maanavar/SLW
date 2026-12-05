import { describe, expect, it } from 'vitest';
import { assertBreakdownMatchesAmount, assertScopeIsConsistent, mergeScope } from './paymentRules';

const empty = { paymentForMonth: null, paymentForDate: null, paymentForFromDate: null };

describe('assertBreakdownMatchesAmount', () => {
  it('accepts a breakdown that adds up, within a paisa', () => {
    expect(() => assertBreakdownMatchesAmount({ cash: 600, upi: 400.004 }, 1000)).not.toThrow();
  });

  it('rejects a breakdown that does not add up', () => {
    expect(() => assertBreakdownMatchesAmount({ cash: 600, upi: 300 }, 1000)).toThrow(/totals 900/);
  });

  it('ignores an absent or empty breakdown', () => {
    expect(() => assertBreakdownMatchesAmount(null, 1000)).not.toThrow();
    expect(() => assertBreakdownMatchesAmount({}, 1000)).not.toThrow();
  });
});

describe('assertScopeIsConsistent', () => {
  it('rejects a month scope combined with a date scope', () => {
    expect(() => assertScopeIsConsistent({ ...empty, paymentForMonth: '2026-11', paymentForDate: '2026-11-05' })).toThrow();
  });

  it('rejects a range with only a start', () => {
    expect(() => assertScopeIsConsistent({ ...empty, paymentForFromDate: '2026-11-01' })).toThrow(/both/);
  });

  it('rejects a range that ends before it starts', () => {
    expect(() =>
      assertScopeIsConsistent({ ...empty, paymentForFromDate: '2026-11-09', paymentForDate: '2026-11-01' })
    ).toThrow(/after its end/);
  });

  it('accepts a single day, a range and a month', () => {
    expect(() => assertScopeIsConsistent({ ...empty, paymentForDate: '2026-11-05' })).not.toThrow();
    expect(() =>
      assertScopeIsConsistent({ ...empty, paymentForFromDate: '2026-11-01', paymentForDate: '2026-11-07' })
    ).not.toThrow();
    expect(() => assertScopeIsConsistent({ ...empty, paymentForMonth: '2026-11' })).not.toThrow();
  });
});

describe('mergeScope', () => {
  const range = { paymentForMonth: null, paymentForDate: '2026-11-07', paymentForFromDate: '2026-11-01' };

  it('switching a range payment to a month clears the range', () => {
    expect(mergeScope(range, { paymentForMonth: '2026-11' })).toEqual({
      paymentForMonth: '2026-11',
      paymentForDate: null,
      paymentForFromDate: null,
    });
  });

  it('switching a month payment to a day clears the month', () => {
    expect(
      mergeScope({ ...empty, paymentForMonth: '2026-11' }, { paymentForDate: '2026-11-05' })
    ).toEqual({ paymentForMonth: null, paymentForDate: '2026-11-05', paymentForFromDate: null });
  });

  it('an explicit null clears just that field', () => {
    expect(mergeScope(range, { paymentForFromDate: null }).paymentForFromDate).toBeNull();
  });

  it('keeps the stored scope when the patch says nothing about it', () => {
    expect(mergeScope(range, {})).toEqual(range);
  });

  it('lets the edit modal send all three fields explicitly', () => {
    expect(
      mergeScope(range, { paymentForMonth: null, paymentForFromDate: null, paymentForDate: '2026-11-07' })
    ).toEqual({ paymentForMonth: null, paymentForDate: '2026-11-07', paymentForFromDate: null });
  });
});
