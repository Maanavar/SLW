import type { Payment } from '@/types';

// -- CSV -----------------------------------------------------------------------

function detectDelimiter(text: string): string {
  const sample = text.split(/\r?\n/).slice(0, 12).join('\n');
  const counts = [',', ';', '\t', '|'].map((d) => ({ d, n: sample.split(d).length - 1 }));
  return counts.sort((a, b) => b.n - a.n)[0].d;
}

/** RFC 4180 style: quoted cells may hold the delimiter, doubled quotes and line breaks. */
export function parseCsv(input: string): string[][] {
  const text = input.replace(/^\uFEFF/, '');
  const delimiter = detectDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(cell);
      cell = '';
      rows.push(row);
      row = [];
    } else {
      cell += ch;
    }
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows.map((r) => r.map((c) => c.trim())).filter((r) => r.some((c) => c !== ''));
}

// -- Values --------------------------------------------------------------------

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

function toIsoDate(year: number, month: number, day: number): string | null {
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) {
    return null;
  }
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** Indian bank formats are day-first. Returns YYYY-MM-DD, or null when it is not a date. */
export function parseBankDate(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;

  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(value);
  if (m) return toIsoDate(Number(m[1]), Number(m[2]), Number(m[3]));

  m = /^(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{2}|\d{4})(?!\d)/.exec(value);
  if (m) {
    const year = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    return toIsoDate(year, Number(m[2]), Number(m[1]));
  }

  m = /^(\d{1,2})[-/. ]([A-Za-z]{3})[a-z]*[-/. ,]*(\d{2}|\d{4})(?!\d)/.exec(value);
  if (m) {
    const month = MONTHS[m[2].toLowerCase()];
    const year = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    return month ? toIsoDate(year, month, Number(m[1])) : null;
  }
  return null;
}

/** "1,25,000.50", "₹ 1,000 Cr", "(500.00)", "-250", "2,000.00 Dr" -> signed number; Dr and brackets are negative. */
export function parseBankAmount(raw: string): number | null {
  let value = raw.trim();
  if (!value) return null;

  let negative = false;
  if (/^\(.*\)$/.test(value)) {
    negative = true;
    value = value.slice(1, -1);
  }
  const suffix = /\b(cr|dr)\.?\s*$/i.exec(value);
  if (suffix) {
    negative = negative || suffix[1].toLowerCase() === 'dr';
    value = value.slice(0, suffix.index);
  }
  value = value.replace(/(?:\u20B9|rs\.?|inr)/gi, '').replace(/[,\s]/g, '');
  if (value.startsWith('-')) {
    negative = !negative;
    value = value.slice(1);
  }
  if (!/^\d+(\.\d+)?$/.test(value)) return null;

  const amount = Number(value);
  return negative ? -amount : amount;
}

// -- Statement layout ----------------------------------------------------------

export interface ColumnMapping {
  date: number | null;
  description: number | null;
  /** A column holding only money in. */
  credit: number | null;
  /** One signed column (credits positive), used when there is no separate credit column. */
  amount: number | null;
  reference: number | null;
}

/** Statements usually begin with account details; the table starts at the first row with a date and an amount heading. */
export function findHeaderRow(rows: string[][]): number {
  const index = rows.slice(0, 40).findIndex(
    (row) =>
      row.some((cell) => /date/i.test(cell)) &&
      row.some((cell) => /(credit|deposit|amount|\bcr\b)/i.test(cell))
  );
  return index === -1 ? 0 : index;
}

export function guessColumnMapping(headers: string[]): ColumnMapping {
  const indexOf = (test: (header: string) => boolean) => {
    const found = headers.findIndex(test);
    return found === -1 ? null : found;
  };
  const date =
    indexOf((h) => /(txn|transaction|posting)\s*date/i.test(h)) ?? indexOf((h) => /date/i.test(h) && !/value/i.test(h)) ?? indexOf((h) => /date/i.test(h));
  const credit = indexOf((h) => /(credit|deposit|\bcr\b)/i.test(h) && !/debit/i.test(h));
  return {
    date,
    description: indexOf((h) => /(narration|description|particulars|remarks|details)/i.test(h)),
    credit,
    amount: credit === null ? indexOf((h) => /^amount/i.test(h)) : null,
    reference: indexOf((h) => /(ref|chq|cheque|utr|instrument)/i.test(h)),
  };
}

export interface BankCredit {
  /** 1-based line in the file, so a user can find it. */
  rowNumber: number;
  date: string;
  amount: number;
  description: string;
  reference: string;
}

export function extractBankCredits(rows: string[][], headerRowIndex: number, mapping: ColumnMapping) {
  const credits: BankCredit[] = [];
  let skipped = 0;
  const amountColumn = mapping.credit ?? mapping.amount;

  if (mapping.date === null || amountColumn === null) {
    return { credits, skipped };
  }

  rows.slice(headerRowIndex + 1).forEach((row, offset) => {
    const date = parseBankDate(row[mapping.date as number] ?? '');
    const amount = parseBankAmount(row[amountColumn] ?? '');
    if (!date || amount === null) {
      // Opening balance lines, totals and page footers; a debit-only line leaves the credit cell blank.
      if ((row[mapping.date as number] ?? '').trim() && (row[amountColumn] ?? '').trim()) skipped += 1;
      return;
    }
    if (amount <= 0) return;
    credits.push({
      rowNumber: headerRowIndex + 2 + offset,
      date,
      amount,
      description: mapping.description === null ? '' : (row[mapping.description] ?? ''),
      reference: mapping.reference === null ? '' : (row[mapping.reference] ?? ''),
    });
  });

  return { credits, skipped };
}

// -- Matching ------------------------------------------------------------------

const paise = (value: number) => Math.round(value * 100);

/** What of a voucher passes through the bank: everything but cash. A Mixed voucher counts its non-cash parts. */
export function bankRoutedAmount(payment: Pick<Payment, 'amount' | 'paymentMode' | 'breakdown'>): number {
  const amount = Number(payment.amount) || 0;
  switch (payment.paymentMode) {
    case 'Bank':
    case 'UPI':
    case 'Cheque':
      return amount;
    case 'Mixed': {
      const parts = payment.breakdown;
      return parts ? (Number(parts.bank) || 0) + (Number(parts.upi) || 0) + (Number(parts.cheque) || 0) : 0;
    }
    default:
      return 0;
  }
}

export interface ReconcilablePayment {
  id: number;
  customerId: number;
  date: string;
  amount: number;
  referenceNumber?: string;
  paymentMode: Payment['paymentMode'];
}

export type MatchReason = 'reference' | 'same day' | 'nearby date';

export interface BankMatch {
  credit: BankCredit;
  payment: ReconcilablePayment;
  reason: MatchReason;
  daysApart: number;
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000);
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const squash = (value: string) => value.toLowerCase().replace(/\s+/g, '');

/**
 * Pairs each bank credit with at most one payment of the same amount within `windowDays`. A
 * reference quoted in the narration is the strongest evidence, then the closest date. A credit
 * that is the sum of several payments (a batched deposit) is left unmatched rather than guessed.
 */
export function reconcileBankStatement(input: {
  credits: BankCredit[];
  payments: Array<Pick<Payment, 'id' | 'customerId' | 'date' | 'amount' | 'referenceNumber' | 'paymentMode' | 'breakdown'>>;
  windowDays?: number;
}) {
  const windowDays = input.windowDays ?? 3;
  const dates = input.credits.map((credit) => credit.date).sort();
  const span = dates.length > 0 ? { from: dates[0], to: dates[dates.length - 1] } : null;

  // Only vouchers inside the statement's span (plus slack for clearing) can be expected on it.
  const candidates: ReconcilablePayment[] = span
    ? input.payments
        .map((payment) => ({
          id: payment.id,
          customerId: payment.customerId,
          date: payment.date,
          amount: bankRoutedAmount(payment),
          referenceNumber: payment.referenceNumber,
          paymentMode: payment.paymentMode,
        }))
        .filter(
          (payment) =>
            payment.amount > 0 &&
            payment.date >= addDays(span.from, -windowDays) &&
            payment.date <= addDays(span.to, windowDays)
        )
    : [];

  type Pair = { creditIndex: number; paymentIndex: number; reason: MatchReason; daysApart: number; score: number };
  const pairs: Pair[] = [];

  input.credits.forEach((credit, creditIndex) => {
    const haystack = squash(`${credit.description} ${credit.reference}`);
    candidates.forEach((payment, paymentIndex) => {
      if (paise(payment.amount) !== paise(credit.amount)) return;
      const daysApart = Math.abs(daysBetween(credit.date, payment.date));
      const ref = squash(payment.referenceNumber ?? '');
      const refMatches = ref.length >= 4 && haystack.includes(ref);
      if (daysApart > windowDays && !refMatches) return;

      const reason: MatchReason = refMatches ? 'reference' : daysApart === 0 ? 'same day' : 'nearby date';
      pairs.push({ creditIndex, paymentIndex, reason, daysApart, score: (refMatches ? 1000 : 0) - daysApart });
    });
  });

  pairs.sort((a, b) => b.score - a.score || a.creditIndex - b.creditIndex || a.paymentIndex - b.paymentIndex);

  const usedCredits = new Set<number>();
  const usedPayments = new Set<number>();
  const matched: BankMatch[] = [];
  pairs.forEach((pair) => {
    if (usedCredits.has(pair.creditIndex) || usedPayments.has(pair.paymentIndex)) return;
    usedCredits.add(pair.creditIndex);
    usedPayments.add(pair.paymentIndex);
    matched.push({
      credit: input.credits[pair.creditIndex],
      payment: candidates[pair.paymentIndex],
      reason: pair.reason,
      daysApart: pair.daysApart,
    });
  });
  matched.sort((a, b) => a.credit.rowNumber - b.credit.rowNumber);

  const unmatchedCredits = input.credits.filter((_, index) => !usedCredits.has(index));
  const unmatchedPayments = candidates.filter((_, index) => !usedPayments.has(index));
  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

  return {
    span,
    matched,
    unmatchedCredits,
    unmatchedPayments,
    totals: {
      bankCredits: sum(input.credits.map((credit) => credit.amount)),
      matched: sum(matched.map((match) => match.credit.amount)),
      unmatchedCredits: sum(unmatchedCredits.map((credit) => credit.amount)),
      unmatchedPayments: sum(unmatchedPayments.map((payment) => payment.amount)),
    },
  };
}
