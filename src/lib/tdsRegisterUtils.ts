import type { TdsRegister, TdsRegisterWarning } from '@/types';

export interface TdsReturnQuarter {
  key: string;
  label: string;
  from: string;
  to: string;
  /** Last date to file the quarterly TDS statement. */
  dueDate: string;
  /** Form 26Q covers periods under the 1961 Act; from 1 April 2026 the same return is Form 140. */
  formName: 'Form 26Q' | 'Form 140';
}

const NEW_ACT_START = '2026-04-01';
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** The Indian-financial-year quarter containing a local date (YYYY-MM-DD). */
export function getTdsReturnQuarter(date: string): TdsReturnQuarter {
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  const fyStart = month >= 4 ? year : year - 1;
  const quarter = month >= 4 && month <= 6 ? 1 : month >= 7 && month <= 9 ? 2 : month >= 10 ? 3 : 4;

  const spans = {
    1: { from: `${fyStart}-04-01`, to: `${fyStart}-06-30`, due: `${fyStart}-07-31`, months: [3, 5] },
    2: { from: `${fyStart}-07-01`, to: `${fyStart}-09-30`, due: `${fyStart}-10-31`, months: [6, 8] },
    3: { from: `${fyStart}-10-01`, to: `${fyStart}-12-31`, due: `${fyStart + 1}-01-31`, months: [9, 11] },
    4: { from: `${fyStart + 1}-01-01`, to: `${fyStart + 1}-03-31`, due: `${fyStart + 1}-05-31`, months: [0, 2] },
  }[quarter];

  const calendarYear = quarter === 4 ? fyStart + 1 : fyStart;
  const fyLabel = `${fyStart}-${String((fyStart + 1) % 100).padStart(2, '0')}`;
  return {
    key: `${fyStart}-Q${quarter}`,
    label: `Q${quarter} FY ${fyLabel} (${MONTH_NAMES[spans.months[0]]}–${MONTH_NAMES[spans.months[1]]} ${calendarYear})`,
    from: spans.from,
    to: spans.to,
    dueDate: spans.due,
    formName: spans.from >= NEW_ACT_START ? 'Form 140' : 'Form 26Q',
  };
}

/** The current quarter and the ones before it, newest first. */
export function listRecentTdsQuarters(today: string, count = 8): TdsReturnQuarter[] {
  const quarters: TdsReturnQuarter[] = [];
  let cursor = getTdsReturnQuarter(today);
  for (let i = 0; i < count; i += 1) {
    quarters.push(cursor);
    const previousEnd = new Date(`${cursor.from}T00:00:00Z`);
    previousEnd.setUTCDate(previousEnd.getUTCDate() - 1);
    cursor = getTdsReturnQuarter(previousEnd.toISOString().slice(0, 10));
  }
  return quarters;
}

export const TDS_WARNING_LABELS: Record<TdsRegisterWarning, string> = {
  NO_PROFILE: 'Agent not in master',
  NO_PAN: 'PAN missing',
  NO_SECTION: 'Section missing',
  BELOW_NO_PAN_RATE: 'Below 20% with no PAN (s.206AA)',
};

// A cell starting with one of these is read as a formula by spreadsheets; an agent name is typed
// by a person, so neutralise it rather than trust it.
const FORMULA_START = /^[=+\-@\t\r]/;

function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return String(value);
  const safe = FORMULA_START.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

const csvLine = (cells: Array<string | number | null | undefined>) => cells.map(csvCell).join(',');

/**
 * The register as CSV for a CA or return-preparation software: one line per deduction, then the
 * challans that cover the period. Not a filing file; the return is prepared and validated in
 * the department's own utility.
 */
export function buildTdsRegisterCsv(register: TdsRegister): string {
  const lines: string[] = [
    csvLine([
      'Deductee name',
      'PAN',
      'Deductee type',
      'Section',
      'Date of payment/credit',
      'Amount paid/credited',
      'TDS deducted',
      'Rate %',
      'Notes',
    ]),
    ...register.rows.map((row) =>
      csvLine([
        row.agentName,
        row.pan,
        row.deducteeType,
        row.tdsSection,
        row.date,
        row.amountCredited,
        row.tdsDeducted,
        row.ratePercent,
        row.warnings.map((warning) => TDS_WARNING_LABELS[warning]).join('; '),
      ])
    ),
    csvLine(['Total', '', '', '', '', register.summary.totalCredited, register.summary.totalTds, '', '']),
    '',
    csvLine(['Challans covering this period']),
    csvLine(['Deposit date', 'BSR code', 'Challan serial no.', 'Challan no.', 'Period from', 'Period to', 'Amount']),
    ...register.remittances.map((entry) =>
      csvLine([
        entry.date,
        entry.bsrCode,
        entry.challanSerialNo,
        entry.challanNumber,
        entry.periodFrom,
        entry.periodTo,
        Number(entry.amount) || 0,
      ])
    ),
    csvLine(['Total deposited', '', '', '', '', '', register.summary.totalDeposited]),
  ];
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}
