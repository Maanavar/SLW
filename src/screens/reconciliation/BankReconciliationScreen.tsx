import { useEffect, useMemo, useState } from 'react';
import { useDataStore } from '@/stores/dataStore';
import { useCustomersQuery } from '@/hooks/useCustomersQuery';
import { useToast } from '@/hooks/useToast';
import { formatCurrency } from '@/lib/currencyUtils';
import {
  extractBankCredits,
  findHeaderRow,
  guessColumnMapping,
  parseCsv,
  reconcileBankStatement,
  type ColumnMapping,
} from '@/lib/bankReconciliationUtils';
import './BankReconciliationScreen.css';

function formatDate(value: string): string {
  const [year, month, day] = value.split('-');
  return year && month && day ? `${day}/${month}/${year}` : value;
}

const REASON_LABEL = { reference: 'Reference matches', 'same day': 'Same day', 'nearby date': 'Nearby date' } as const;

type MappingKey = keyof ColumnMapping;

const MAPPING_FIELDS: Array<{ key: MappingKey; label: string; required: boolean }> = [
  { key: 'date', label: 'Date', required: true },
  { key: 'credit', label: 'Money in (credit / deposit)', required: false },
  { key: 'amount', label: 'Or one signed Amount column', required: false },
  { key: 'description', label: 'Narration', required: false },
  { key: 'reference', label: 'Reference / cheque no.', required: false },
];

/**
 * Checks a bank statement against the Bank, UPI and Cheque vouchers recorded in SLW.
 *
 * Read-only: the file is parsed in the browser and never uploaded or stored, and nothing here
 * changes a payment. It answers two questions: which bank credits have no voucher (money
 * received but not recorded) and which vouchers never reached the bank (recorded but not received).
 */
export function BankReconciliationScreen() {
  const { payments, ensureRangeLoaded } = useDataStore();
  const { data: customers = [] } = useCustomersQuery();
  const toast = useToast();

  const [fileName, setFileName] = useState('');
  const [rows, setRows] = useState<string[][]>([]);
  const [headerRow, setHeaderRow] = useState(0);
  const [mapping, setMapping] = useState<ColumnMapping | null>(null);
  const [windowDays, setWindowDays] = useState(3);
  const [loadedSpan, setLoadedSpan] = useState('');
  const [loadFailed, setLoadFailed] = useState(false);

  const headers = rows[headerRow] ?? [];

  const extraction = useMemo(
    () => (mapping && rows.length > 0 ? extractBankCredits(rows, headerRow, mapping) : null),
    [rows, headerRow, mapping]
  );

  const spanFrom = extraction?.credits.reduce((min, c) => (c.date < min ? c.date : min), '9999-12-31');
  const spanTo = extraction?.credits.reduce((max, c) => (c.date > max ? c.date : max), '0000-01-01');
  const spanKey = extraction && extraction.credits.length > 0 ? `${spanFrom}|${spanTo}` : '';

  // The store may hold only recent payments; make sure the statement's whole period is loaded.
  useEffect(() => {
    if (!spanKey) return;
    const [from, to] = spanKey.split('|');
    let cancelled = false;
    setLoadFailed(false);
    ensureRangeLoaded({ from, to })
      .then(() => {
        if (!cancelled) setLoadedSpan(spanKey);
      })
      .catch(() => {
        // Matching against a partial set of payments would report real receipts as missing.
        if (!cancelled) setLoadFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [spanKey, ensureRangeLoaded]);

  const result = useMemo(
    () =>
      extraction && loadedSpan === spanKey && spanKey
        ? reconcileBankStatement({ credits: extraction.credits, payments, windowDays })
        : null,
    [extraction, loadedSpan, spanKey, payments, windowDays]
  );

  const customerName = (id: number) => customers.find((c) => c.id === id)?.name ?? `Customer #${id}`;

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const parsed = parseCsv(await file.text());
      if (parsed.length < 2) {
        toast.error('Empty file', 'No rows were found. Export the statement as CSV and try again.');
        return;
      }
      const header = findHeaderRow(parsed);
      setFileName(file.name);
      setRows(parsed);
      setHeaderRow(header);
      setMapping(guessColumnMapping(parsed[header]));
      setLoadedSpan('');
    } catch {
      toast.error('Could not read file', 'Choose a CSV export of the bank statement.');
    }
  };

  const changeHeaderRow = (index: number) => {
    setHeaderRow(index);
    setMapping(guessColumnMapping(rows[index] ?? []));
  };

  const setColumn = (key: MappingKey, value: string) =>
    setMapping((prev) => (prev ? { ...prev, [key]: value === '' ? null : Number(value) } : prev));

  const unmappedWarning =
    mapping && (mapping.date === null || (mapping.credit === null && mapping.amount === null))
      ? 'Choose the Date column and a money-in column to continue.'
      : '';

  return (
    <div className="brc-screen">
      <div className="brc-head">
        <h1 className="brc-title">Bank Reconciliation</h1>
        <p className="brc-note">
          Compare a bank statement with the Bank, UPI and Cheque payments recorded here. The file stays in your
          browser: it is not uploaded or saved, and nothing is changed.
        </p>
      </div>

      <div className="brc-controls">
        <label className="brc-file">
          <span className="brc-label">Statement (CSV)</span>
          <input type="file" accept=".csv,.txt,text/csv" onChange={(e) => void handleFile(e.target.files?.[0])} />
        </label>
        <label className="brc-field">
          <span className="brc-label">Days a payment may differ</span>
          <input
            type="number"
            min={0}
            max={10}
            value={windowDays}
            onChange={(e) => setWindowDays(Math.min(10, Math.max(0, Number(e.target.value) || 0)))}
          />
        </label>
      </div>

      {rows.length === 0 && (
        <p className="brc-empty">
          Download the statement from net banking as CSV (Excel files: use Save As, CSV) and choose it above.
        </p>
      )}

      {mapping && rows.length > 0 && (
        <div className="brc-card">
          <div className="brc-card-title">Columns in {fileName}</div>
          <div className="brc-mapping">
            <label className="brc-field">
              <span className="brc-label">Table starts at line</span>
              <select value={headerRow} onChange={(e) => changeHeaderRow(Number(e.target.value))}>
                {rows.slice(0, 40).map((row, index) => (
                  <option key={index} value={index}>
                    {index + 1}: {row.filter(Boolean).slice(0, 4).join(' | ')}
                  </option>
                ))}
              </select>
            </label>
            {MAPPING_FIELDS.map((field) => (
              <label key={field.key} className="brc-field">
                <span className="brc-label">{field.label}</span>
                <select value={mapping[field.key] ?? ''} onChange={(e) => setColumn(field.key, e.target.value)}>
                  <option value="">{field.required ? 'Choose…' : 'None'}</option>
                  {headers.map((header, index) => (
                    <option key={index} value={index}>
                      {header || `Column ${index + 1}`}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
          {unmappedWarning && <p className="brc-warn">{unmappedWarning}</p>}
          {extraction && !unmappedWarning && (
            <p className="brc-note">
              {extraction.credits.length} credit{extraction.credits.length === 1 ? '' : 's'} found
              {extraction.skipped > 0 ? `, ${extraction.skipped} line${extraction.skipped === 1 ? '' : 's'} skipped (unreadable date or amount)` : ''}.
            </p>
          )}
        </div>
      )}

      {loadFailed && (
        <p className="brc-warn">Could not load the payments for this period, so no comparison was made. Try again.</p>
      )}
      {extraction && extraction.credits.length > 0 && !result && !loadFailed && (
        <p className="brc-empty">Loading payments for this period…</p>
      )}

      {result && (
        <>
          <div className="brc-stats">
            <div className="brc-stat">
              <span className="brc-label">Bank credits</span>
              <strong>{formatCurrency(result.totals.bankCredits)}</strong>
              <span className="brc-sub">{extraction?.credits.length} lines</span>
            </div>
            <div className="brc-stat brc-stat--green">
              <span className="brc-label">Matched</span>
              <strong>{formatCurrency(result.totals.matched)}</strong>
              <span className="brc-sub">{result.matched.length} payments</span>
            </div>
            <div className={`brc-stat${result.unmatchedCredits.length ? ' brc-stat--red' : ' brc-stat--green'}`}>
              <span className="brc-label">In the bank, not recorded</span>
              <strong>{formatCurrency(result.totals.unmatchedCredits)}</strong>
              <span className="brc-sub">{result.unmatchedCredits.length} lines</span>
            </div>
            <div className={`brc-stat${result.unmatchedPayments.length ? ' brc-stat--red' : ' brc-stat--green'}`}>
              <span className="brc-label">Recorded, not in the bank</span>
              <strong>{formatCurrency(result.totals.unmatchedPayments)}</strong>
              <span className="brc-sub">{result.unmatchedPayments.length} payments</span>
            </div>
          </div>

          <p className="brc-note">
            Period {result.span ? `${formatDate(result.span.from)} to ${formatDate(result.span.to)}` : '—'}. A single
            deposit covering several payments cannot be matched automatically and appears in both lists below.
          </p>

          <div className="brc-card">
            <div className="brc-card-title">In the bank, no payment recorded</div>
            {result.unmatchedCredits.length === 0 ? (
              <p className="brc-empty">Every bank credit has a matching payment.</p>
            ) : (
              <table className="brc-table">
                <thead>
                  <tr>
                    <th>Line</th>
                    <th>Date</th>
                    <th>Narration</th>
                    <th>Reference</th>
                    <th className="brc-num">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {result.unmatchedCredits.map((credit) => (
                    <tr key={credit.rowNumber}>
                      <td className="brc-muted">{credit.rowNumber}</td>
                      <td>{formatDate(credit.date)}</td>
                      <td>{credit.description || '—'}</td>
                      <td className="brc-muted">{credit.reference || '—'}</td>
                      <td className="brc-num">{formatCurrency(credit.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="brc-card">
            <div className="brc-card-title">Recorded here, not found in the bank</div>
            {result.unmatchedPayments.length === 0 ? (
              <p className="brc-empty">Every Bank, UPI and Cheque payment in this period reached the bank.</p>
            ) : (
              <table className="brc-table">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Customer</th>
                    <th>Mode</th>
                    <th>Reference</th>
                    <th className="brc-num">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {result.unmatchedPayments.map((payment) => (
                    <tr key={payment.id}>
                      <td>{formatDate(payment.date)}</td>
                      <td>{customerName(payment.customerId)}</td>
                      <td className="brc-muted">{payment.paymentMode}</td>
                      <td className="brc-muted">{payment.referenceNumber || '—'}</td>
                      <td className="brc-num">{formatCurrency(payment.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="brc-card">
            <div className="brc-card-title">Matched</div>
            {result.matched.length === 0 ? (
              <p className="brc-empty">Nothing matched yet.</p>
            ) : (
              <table className="brc-table">
                <thead>
                  <tr>
                    <th>Bank date</th>
                    <th>Narration</th>
                    <th>Customer</th>
                    <th>Paid on</th>
                    <th>Basis</th>
                    <th className="brc-num">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {result.matched.map((match) => (
                    <tr key={match.credit.rowNumber}>
                      <td>{formatDate(match.credit.date)}</td>
                      <td>{match.credit.description || '—'}</td>
                      <td>{customerName(match.payment.customerId)}</td>
                      <td>{formatDate(match.payment.date)}</td>
                      <td className={match.reason === 'nearby date' ? 'brc-muted' : undefined}>
                        {REASON_LABEL[match.reason]}
                        {match.daysApart > 0 ? ` (${match.daysApart}d)` : ''}
                      </td>
                      <td className="brc-num">{formatCurrency(match.credit.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </>
      )}
    </div>
  );
}
