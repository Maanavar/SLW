import { useEffect, useMemo, useState } from 'react';
import { useDataStore } from '@/stores/dataStore';
import { useCustomersQuery } from '@/hooks/useCustomersQuery';
import { SearchableSelect } from '@/components/ui/SearchableSelect';
import { formatCurrency } from '@/lib/currencyUtils';
import { getLocalDateString } from '@/lib/dateUtils';
import { buildCustomerStatement } from '@/lib/customerStatementUtils';
import type { Customer } from '@/types';
import './StatementScreen.css';

// Early enough to cover everything the shop has ever recorded; the statement's brought-forward
// figure is only right when the customer's complete history is in memory.
const HISTORY_START = '2000-01-01';

function formatDate(value: string): string {
  const [year, month, day] = value.split('-');
  return year && month && day ? `${day}/${month}/${year}` : value;
}

/** Dr when the customer owes SLW, Cr when they are in credit. */
function formatBalance(value: number): string {
  if (Math.abs(value) < 0.005) return formatCurrency(0);
  return `${formatCurrency(Math.abs(value))} ${value > 0 ? 'Dr' : 'Cr'}`;
}

export function StatementScreen() {
  const { jobs, payments, ensureRangeLoaded } = useDataStore();
  const { data: customers = [] } = useCustomersQuery();
  const today = getLocalDateString();

  const [customer, setCustomer] = useState<Customer | null>(null);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState(today);
  const [historyReady, setHistoryReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void ensureRangeLoaded({ from: HISTORY_START, to: today }).finally(() => {
      if (!cancelled) setHistoryReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, [ensureRangeLoaded, today]);

  const activeCustomers = useMemo(
    () => customers.filter((c) => c.isActive).sort((a, b) => a.name.localeCompare(b.name)),
    [customers]
  );

  const statement = useMemo(
    () =>
      customer && historyReady
        ? buildCustomerStatement(jobs, payments, customer, { from: from || undefined, to: to || undefined })
        : null,
    [customer, historyReady, jobs, payments, from, to]
  );

  const periodLabel = `${from ? formatDate(from) : 'Beginning'} to ${to ? formatDate(to) : formatDate(today)}`;

  return (
    <div className="stmt-screen">
      <div className="stmt-controls stmt-no-print">
        <h1 className="stmt-title">Customer Statement</h1>
        <div className="stmt-field stmt-field-wide">
          <label className="stmt-label">Customer</label>
          <SearchableSelect<Customer>
            items={activeCustomers}
            value={customer}
            onChange={setCustomer}
            getKey={(c) => String(c.id)}
            getLabel={(c) => `${c.name} (${c.shortCode})`}
            getSearchText={(c) => `${c.name} ${c.shortCode} ${c.type}`}
            placeholder="Select customer..."
          />
        </div>
        <div className="stmt-field">
          <label className="stmt-label" htmlFor="stmt-from">From</label>
          <input id="stmt-from" type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
        </div>
        <div className="stmt-field">
          <label className="stmt-label" htmlFor="stmt-to">To</label>
          <input id="stmt-to" type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
        </div>
        <button type="button" className="stmt-print-btn" onClick={() => window.print()} disabled={!statement}>
          Print / Save PDF
        </button>
      </div>

      {!customer && <p className="stmt-empty stmt-no-print">Choose a customer to see the statement.</p>}
      {customer && !historyReady && <p className="stmt-empty stmt-no-print">Loading the full history…</p>}

      {customer && statement && (
        <div className="stmt-doc">
          <div className="stmt-doc-head">
            <div>
              <div className="stmt-company">Siva Lathe Works</div>
              <div className="stmt-doc-title">Statement of Account</div>
            </div>
            <div className="stmt-doc-meta">
              <div className="stmt-customer">{customer.name}</div>
              <div>{periodLabel}</div>
              <div className="stmt-muted">Generated {formatDate(today)}</div>
            </div>
          </div>

          <table className="stmt-table">
            <thead>
              <tr>
                <th>Date</th>
                <th>Particulars</th>
                <th>Reference</th>
                <th className="stmt-num">Debit</th>
                <th className="stmt-num">Credit</th>
                <th className="stmt-num">Balance</th>
              </tr>
            </thead>
            <tbody>
              <tr className="stmt-bf">
                <td colSpan={5}>Balance brought forward</td>
                <td className="stmt-num">{formatBalance(statement.broughtForward)}</td>
              </tr>
              {statement.rows.length === 0 && (
                <tr>
                  <td colSpan={6} className="stmt-muted">No bills or receipts in this period.</td>
                </tr>
              )}
              {statement.rows.map((row, index) => (
                <tr key={`${row.date}-${index}`}>
                  <td>{formatDate(row.date)}</td>
                  <td>{row.description}</td>
                  <td className="stmt-muted">{row.reference || '—'}</td>
                  <td className="stmt-num">{row.debit ? formatCurrency(row.debit) : ''}</td>
                  <td className="stmt-num">{row.credit ? formatCurrency(row.credit) : ''}</td>
                  <td className="stmt-num">{formatBalance(row.balance)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={3}>Totals</td>
                <td className="stmt-num">{formatCurrency(statement.totalDebit)}</td>
                <td className="stmt-num">{formatCurrency(statement.totalCredit)}</td>
                <td className="stmt-num">{formatBalance(statement.closing)}</td>
              </tr>
            </tfoot>
          </table>

          <p className="stmt-note">
            Dr = amount due from the customer; Cr = customer is in credit. Receipts are listed against the
            date of the work they settle, so the closing balance equals the balance due on the invoice.
          </p>
        </div>
      )}
    </div>
  );
}
