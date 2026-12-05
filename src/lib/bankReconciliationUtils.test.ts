import { describe, expect, it } from 'vitest';
import {
  bankRoutedAmount,
  extractBankCredits,
  findHeaderRow,
  guessColumnMapping,
  parseBankAmount,
  parseBankDate,
  parseCsv,
  reconcileBankStatement,
  type BankCredit,
} from './bankReconciliationUtils';

describe('parseCsv', () => {
  it('handles quotes, doubled quotes, embedded commas and line breaks, and a BOM', () => {
    const rows = parseCsv('﻿Date,Narration,Amount\r\n05/12/2026,"UPI/ACME, ""Ltd""",1000\r\n06/12/2026,"two\nlines",250\r\n');
    expect(rows).toEqual([
      ['Date', 'Narration', 'Amount'],
      ['05/12/2026', 'UPI/ACME, "Ltd"', '1000'],
      ['06/12/2026', 'two\nlines', '250'],
    ]);
  });

  it('detects a semicolon or tab delimiter and drops blank lines', () => {
    expect(parseCsv('a;b;c\n\n1;2;3\n')).toEqual([['a', 'b', 'c'], ['1', '2', '3']]);
    expect(parseCsv('a\tb\n1\t2')).toEqual([['a', 'b'], ['1', '2']]);
  });
});

describe('parseBankDate', () => {
  it('reads day-first formats and ISO', () => {
    expect(parseBankDate('05/12/2026')).toBe('2026-12-05');
    expect(parseBankDate('5-12-26')).toBe('2026-12-05');
    expect(parseBankDate('05.12.2026')).toBe('2026-12-05');
    expect(parseBankDate('2026-12-05')).toBe('2026-12-05');
    expect(parseBankDate('05-Dec-2026')).toBe('2026-12-05');
    expect(parseBankDate('5 December 2026')).toBe('2026-12-05');
    expect(parseBankDate('05/12/2026 14:30:00')).toBe('2026-12-05');
  });

  it('rejects things that are not dates, including impossible ones', () => {
    expect(parseBankDate('')).toBeNull();
    expect(parseBankDate('Opening Balance')).toBeNull();
    expect(parseBankDate('31/02/2026')).toBeNull();
    expect(parseBankDate('13/13/2026')).toBeNull();
    expect(parseBankDate('12345')).toBeNull();
  });
});

describe('parseBankAmount', () => {
  it('strips currency marks and Indian digit grouping', () => {
    expect(parseBankAmount('1,25,000.50')).toBe(125000.5);
    expect(parseBankAmount('₹ 1,000')).toBe(1000);
    expect(parseBankAmount('Rs. 250.00')).toBe(250);
    expect(parseBankAmount('INR 75')).toBe(75);
  });

  it('treats Dr, brackets and a minus sign as negative, and Cr as positive', () => {
    expect(parseBankAmount('2,000.00 Dr')).toBe(-2000);
    expect(parseBankAmount('2,000.00 Cr')).toBe(2000);
    expect(parseBankAmount('(500.00)')).toBe(-500);
    expect(parseBankAmount('-250')).toBe(-250);
  });

  it('returns null for blanks and text', () => {
    expect(parseBankAmount('')).toBeNull();
    expect(parseBankAmount('  ')).toBeNull();
    expect(parseBankAmount('N/A')).toBeNull();
    expect(parseBankAmount('12abc')).toBeNull();
  });
});

describe('statement layout', () => {
  const file = [
    ['Account Statement'],
    ['Account No', 'XXXX1234'],
    ['Txn Date', 'Value Date', 'Narration', 'Chq/Ref No', 'Withdrawal Amt', 'Deposit Amt', 'Balance'],
    ['05/12/2026', '05/12/2026', 'UPI/ACME/PAYMENT', 'UPI123456', '', '1,000.00', '5,000.00'],
    ['06/12/2026', '06/12/2026', 'ATM WDL', '', '500.00', '', '4,500.00'],
    ['07/12/2026', '07/12/2026', 'NEFT-BETA-INV9', 'N987654321', '', '2,500.50', '7,000.50'],
    ['Closing Balance', '', '', '', '', '', '7,000.50'],
  ];

  it('skips the preamble to find the table and picks the right columns', () => {
    const header = findHeaderRow(file);
    expect(header).toBe(2);
    expect(guessColumnMapping(file[header])).toEqual({ date: 0, description: 2, credit: 5, amount: null, reference: 3 });
  });

  it('extracts credits only, with their line numbers, ignoring debits and the closing line', () => {
    const header = findHeaderRow(file);
    const { credits } = extractBankCredits(file, header, guessColumnMapping(file[header]));
    expect(credits.map((c) => [c.rowNumber, c.date, c.amount, c.reference])).toEqual([
      [4, '2026-12-05', 1000, 'UPI123456'],
      [6, '2026-12-07', 2500.5, 'N987654321'],
    ]);
  });

  it('uses a single signed Amount column when there is no credit column', () => {
    const rows = [['Date', 'Description', 'Amount'], ['05/12/2026', 'In', '300'], ['06/12/2026', 'Out', '-100']];
    const mapping = guessColumnMapping(rows[0]);
    expect(mapping.amount).toBe(2);
    expect(extractBankCredits(rows, 0, mapping).credits).toHaveLength(1);
  });

  it('returns nothing when date or amount is unmapped', () => {
    expect(extractBankCredits(file, 2, { date: null, description: null, credit: 5, amount: null, reference: null }).credits).toEqual([]);
  });
});

describe('bankRoutedAmount', () => {
  it('counts bank, UPI and cheque but never cash, and only the non-cash part of Mixed', () => {
    expect(bankRoutedAmount({ amount: 100, paymentMode: 'UPI' })).toBe(100);
    expect(bankRoutedAmount({ amount: '100' as unknown as number, paymentMode: 'Bank' })).toBe(100);
    expect(bankRoutedAmount({ amount: 100, paymentMode: 'Cash' })).toBe(0);
    expect(bankRoutedAmount({ amount: 500, paymentMode: 'Mixed', breakdown: { cash: 200, upi: 100, bank: 150, cheque: 50 } })).toBe(300);
    expect(bankRoutedAmount({ amount: 500, paymentMode: 'Mixed' })).toBe(0);
  });
});

describe('reconcileBankStatement', () => {
  const credit = (rowNumber: number, date: string, amount: number, extra: Partial<BankCredit> = {}): BankCredit => ({
    rowNumber, date, amount, description: '', reference: '', ...extra,
  });
  const pay = (id: number, date: string, amount: number, extra: Record<string, unknown> = {}) => ({
    id, customerId: id, date, amount, paymentMode: 'UPI' as const, ...extra,
  });

  it('matches a same-amount payment on the same day', () => {
    const result = reconcileBankStatement({ credits: [credit(1, '2026-12-05', 1000)], payments: [pay(1, '2026-12-05', 1000)] });
    expect(result.matched).toHaveLength(1);
    expect(result.matched[0]).toMatchObject({ reason: 'same day', daysApart: 0 });
    expect(result.unmatchedCredits).toHaveLength(0);
  });

  it('allows a few days for a cheque to clear but not more', () => {
    const credits = [credit(1, '2026-12-08', 1000)];
    expect(reconcileBankStatement({ credits, payments: [pay(1, '2026-12-05', 1000, { paymentMode: 'Cheque' })] }).matched[0].reason).toBe('nearby date');
    expect(reconcileBankStatement({ credits, payments: [pay(1, '2026-12-01', 1000)] }).matched).toHaveLength(0);
    expect(reconcileBankStatement({ credits, payments: [pay(1, '2026-12-01', 1000)], windowDays: 10 }).matched).toHaveLength(1);
  });

  it('pairs two identical amounts one-to-one, nearest date first', () => {
    const result = reconcileBankStatement({
      credits: [credit(1, '2026-12-05', 500), credit(2, '2026-12-07', 500)],
      payments: [pay(1, '2026-12-07', 500), pay(2, '2026-12-05', 500)],
    });
    expect(result.matched.map((m) => [m.credit.rowNumber, m.payment.id])).toEqual([[1, 2], [2, 1]]);
  });

  it('prefers the payment whose reference appears in the narration over a closer date', () => {
    const result = reconcileBankStatement({
      credits: [credit(1, '2026-12-05', 500, { description: 'NEFT UTR ABC123456 from customer' })],
      payments: [pay(1, '2026-12-05', 500), pay(2, '2026-12-03', 500, { referenceNumber: 'abc 123456' })],
    });
    expect(result.matched[0].payment.id).toBe(2);
    expect(result.matched[0].reason).toBe('reference');
  });

  it('ignores cash vouchers and payments outside the statement period', () => {
    const result = reconcileBankStatement({
      credits: [credit(1, '2026-12-05', 1000)],
      payments: [pay(1, '2026-12-05', 1000, { paymentMode: 'Cash' }), pay(2, '2026-06-01', 1000), pay(3, '2026-12-05', 777)],
    });
    expect(result.matched).toHaveLength(0);
    expect(result.unmatchedPayments.map((p) => p.id)).toEqual([3]);
  });

  it('reports a batched deposit as unmatched rather than guessing', () => {
    const result = reconcileBankStatement({
      credits: [credit(1, '2026-12-05', 1500)],
      payments: [pay(1, '2026-12-05', 1000), pay(2, '2026-12-05', 500)],
    });
    expect(result.matched).toHaveLength(0);
    expect(result.unmatchedCredits).toHaveLength(1);
    expect(result.unmatchedPayments).toHaveLength(2);
  });

  it('compares in paise so float noise does not break a match, and totals foot', () => {
    const result = reconcileBankStatement({
      credits: [credit(1, '2026-12-05', 0.1 + 0.2), credit(2, '2026-12-05', 40)],
      payments: [pay(1, '2026-12-05', 0.3)],
    });
    expect(result.matched).toHaveLength(1);
    expect(result.totals.unmatchedCredits).toBe(40);
    expect(result.totals.bankCredits).toBeCloseTo(40.3);
  });

  it('handles an empty statement', () => {
    expect(reconcileBankStatement({ credits: [], payments: [pay(1, '2026-12-05', 10)] })).toMatchObject({ span: null, matched: [], unmatchedPayments: [] });
  });
});
