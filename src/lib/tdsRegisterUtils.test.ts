import { describe, expect, it } from 'vitest';
import type { TdsRegister } from '@/types';
import { buildTdsRegisterCsv, getTdsReturnQuarter, listRecentTdsQuarters } from './tdsRegisterUtils';

describe('getTdsReturnQuarter', () => {
  it('places each month in its financial-year quarter with the statutory due date', () => {
    expect(getTdsReturnQuarter('2026-04-01')).toMatchObject({ key: '2026-Q1', from: '2026-04-01', to: '2026-06-30', dueDate: '2026-07-31' });
    expect(getTdsReturnQuarter('2026-09-30')).toMatchObject({ key: '2026-Q2', dueDate: '2026-10-31' });
    expect(getTdsReturnQuarter('2026-12-05')).toMatchObject({ key: '2026-Q3', from: '2026-10-01', to: '2026-12-31', dueDate: '2027-01-31' });
    expect(getTdsReturnQuarter('2027-01-01')).toMatchObject({ key: '2026-Q4', from: '2027-01-01', to: '2027-03-31', dueDate: '2027-05-31' });
  });

  it('labels the quarter by financial year and calendar months', () => {
    expect(getTdsReturnQuarter('2026-12-05').label).toBe('Q3 FY 2026-27 (Oct–Dec 2026)');
    expect(getTdsReturnQuarter('2027-02-10').label).toBe('Q4 FY 2026-27 (Jan–Mar 2027)');
  });

  it('names Form 26Q before 1 April 2026 and Form 140 from then on', () => {
    expect(getTdsReturnQuarter('2026-03-31').formName).toBe('Form 26Q');
    expect(getTdsReturnQuarter('2026-04-01').formName).toBe('Form 140');
  });
});

describe('listRecentTdsQuarters', () => {
  it('walks back one quarter at a time across the year boundary', () => {
    expect(listRecentTdsQuarters('2026-12-05', 4).map((q) => q.key)).toEqual(['2026-Q3', '2026-Q2', '2026-Q1', '2025-Q4']);
  });
});

describe('buildTdsRegisterCsv', () => {
  const register: TdsRegister = {
    from: '2026-10-01',
    to: '2026-12-31',
    rows: [
      {
        jobId: 1, date: '2026-10-05', agentName: '=HYPERLINK("x")', pan: 'ABCPE1234F', deducteeType: 'individual',
        tdsSection: '194C', amountCredited: 9000, tdsDeducted: 90, ratePercent: 1, warnings: [],
      },
      {
        jobId: 2, date: '2026-10-06', agentName: 'Raja, K', pan: null, deducteeType: null,
        tdsSection: null, amountCredited: 5000, tdsDeducted: 50, ratePercent: 1, warnings: ['NO_PAN', 'NO_SECTION'],
      },
    ],
    remittances: [
      { id: 1, amount: 140, date: '2026-11-07', periodFrom: '2026-10-01', periodTo: '2026-10-31', challanNumber: 'C-1', bsrCode: '0510308', challanSerialNo: '00123' },
    ],
    summary: { rowCount: 2, totalCredited: 14000, totalTds: 140, totalDeposited: 140, undeposited: 0, rowsMissingPan: 1, rowsMissingSection: 1 },
  };

  it('writes a BOM, CRLF lines, deduction rows, totals and the challans', () => {
    const csv = buildTdsRegisterCsv(register);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    const lines = csv.slice(1).split('\r\n');
    expect(lines[0]).toBe('Deductee name,PAN,Deductee type,Section,Date of payment/credit,Amount paid/credited,TDS deducted,Rate %,Notes');
    expect(lines[3]).toBe('Total,,,,,14000,140,,');
    expect(lines).toContain('2026-11-07,0510308,00123,C-1,2026-10-01,2026-10-31,140');
  });

  it('quotes commas and neutralises a name that a spreadsheet would run as a formula', () => {
    const lines = buildTdsRegisterCsv(register).slice(1).split('\r\n');
    expect(lines[1].startsWith(`"'=HYPERLINK(""x"")",ABCPE1234F`)).toBe(true);
    expect(lines[2]).toBe('"Raja, K",,,,2026-10-06,5000,50,1,PAN missing; Section missing');
  });
});
