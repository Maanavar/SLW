import { useMemo, useState } from 'react';
import { formatCurrency } from '@/lib/currencyUtils';
import { getLocalDateString } from '@/lib/dateUtils';
import { calculateTdsPosition, getUnremittedTdsMonths } from '@/lib/tdsUtils';
import {
  useTdsRemittanceMutations,
  useTdsRemittancesQuery,
} from '@/hooks/useTdsRemittancesQuery';
import { useToast } from '@/hooks/useToast';
import type { Job } from '@/types';

interface TdsLiabilityPanelProps {
  /** Full job history — the liability is a running position, not a period figure. */
  jobs: Job[];
}

function monthLabel(monthKey: string): string {
  const [year, month] = monthKey.split('-').map(Number);
  return new Date(year, month - 1, 1).toLocaleDateString('en-IN', {
    month: 'short',
    year: 'numeric',
  });
}

/**
 * TDS withheld from agent payouts, and what is still owed to the government.
 *
 * This money is collected from the customer, kept back from the agent, and sits in the
 * bank looking exactly like profit until it is deposited. The P&L already excludes it;
 * this is where it is visible as a liability and where deposits are recorded against it.
 */
export function TdsLiabilityPanel({ jobs }: TdsLiabilityPanelProps) {
  const { data: remittances = [] } = useTdsRemittancesQuery();
  const { create, remove } = useTdsRemittanceMutations();
  const toast = useToast();
  const today = getLocalDateString(new Date());

  const [showForm, setShowForm] = useState(false);
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(today);
  const [periodFrom, setPeriodFrom] = useState('');
  const [periodTo, setPeriodTo] = useState('');
  const [challanNumber, setChallanNumber] = useState('');
  const [bsrCode, setBsrCode] = useState('');
  const [challanSerialNo, setChallanSerialNo] = useState('');

  const position = useMemo(() => calculateTdsPosition(jobs, remittances), [jobs, remittances]);
  const unremitted = useMemo(
    () => getUnremittedTdsMonths(jobs, remittances, today),
    [jobs, remittances, today]
  );
  const overdue = unremitted.filter((row) => row.isOverdue);

  // Nothing has ever been withheld and nothing deposited: this shop does not deduct TDS.
  if (position.withheld === 0 && remittances.length === 0) return null;

  const resetForm = () => {
    setAmount('');
    setDate(today);
    setPeriodFrom('');
    setPeriodTo('');
    setChallanNumber('');
    setBsrCode('');
    setChallanSerialNo('');
    setShowForm(false);
  };

  const handleSave = () => {
    const parsedAmount = parseFloat(amount);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      toast.error('Error', 'Enter a deposit amount greater than zero');
      return;
    }
    if (!periodFrom || !periodTo) {
      toast.error('Error', 'Enter the deduction period this deposit covers');
      return;
    }
    if (periodFrom > periodTo) {
      toast.error('Error', 'Period start cannot be after period end');
      return;
    }

    if (bsrCode.trim() && !/^\d{7}$/.test(bsrCode.trim())) {
      toast.error('Error', 'BSR code must be 7 digits');
      return;
    }
    if (challanSerialNo.trim() && !/^\d{1,5}$/.test(challanSerialNo.trim())) {
      toast.error('Error', 'Challan serial no. must be up to 5 digits');
      return;
    }

    create.mutate(
      {
        amount: parsedAmount,
        date,
        periodFrom,
        periodTo,
        challanNumber: challanNumber.trim() || null,
        bsrCode: bsrCode.trim() || null,
        challanSerialNo: challanSerialNo.trim() || null,
        notes: null,
      },
      {
        onSuccess: () => {
          toast.success('Recorded', `TDS deposit of ${formatCurrency(parsedAmount)} saved`);
          resetForm();
        },
        onError: () => toast.error('Error', 'Could not save the TDS deposit'),
      }
    );
  };

  const handleDelete = (id: number) => {
    remove.mutate(id, {
      onSuccess: () => toast.success('Deleted', 'TDS deposit removed'),
      onError: () => toast.error('Error', 'Could not delete the TDS deposit'),
    });
  };

  return (
    <div className="fin-table-tile">
      <div className="tds-head">
        <div className="fin-chart-title">TDS on agent work</div>
        <button type="button" className="fin-export-btn" onClick={() => setShowForm((v) => !v)}>
          {showForm ? 'Cancel' : 'Record deposit'}
        </button>
      </div>

      <div className="fin-stats fin-stats-3">
        <div className="fin-stat">
          <span className="fin-stat-label">Withheld</span>
          <span className="fin-stat-value">{formatCurrency(position.withheld)}</span>
          <span className="fin-stat-sub">Deducted from agent payouts</span>
        </div>
        <div className="fin-stat fin-stat--green">
          <span className="fin-stat-label">Deposited</span>
          <span className="fin-stat-value">{formatCurrency(position.remitted)}</span>
          <span className="fin-stat-sub">Paid to the government</span>
        </div>
        <div className={`fin-stat${position.held > 0 ? ' fin-stat--red' : ' fin-stat--green'}`}>
          <span className="fin-stat-label">Held — owed</span>
          <span className="fin-stat-value">{formatCurrency(position.held)}</span>
          <span className="fin-stat-sub">
            {position.held > 0 ? 'In our bank, not our money' : 'Nothing outstanding'}
          </span>
        </div>
      </div>

      {overdue.length > 0 && (
        <p className="tds-warn">
          {overdue.length} deduction month{overdue.length > 1 ? 's are' : ' is'} past the deposit
          deadline ({formatCurrency(overdue.reduce((s, r) => s + r.withheld, 0))}). TDS is due by
          the 7th of the month after deduction; late deposit attracts interest.
        </p>
      )}

      {showForm && (
        <div className="tds-form">
          <label className="tds-field">
            <span>Amount deposited</span>
            <input
              type="number"
              min="0"
              step="0.01"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="0.00"
            />
          </label>
          <label className="tds-field">
            <span>Deposit date</span>
            <input type="date" value={date} max={today} onChange={(e) => setDate(e.target.value)} />
          </label>
          <label className="tds-field">
            <span>Period from</span>
            <input
              type="date"
              value={periodFrom}
              max={periodTo || today}
              onChange={(e) => setPeriodFrom(e.target.value)}
            />
          </label>
          <label className="tds-field">
            <span>Period to</span>
            <input
              type="date"
              value={periodTo}
              min={periodFrom}
              max={today}
              onChange={(e) => setPeriodTo(e.target.value)}
            />
          </label>
          <label className="tds-field">
            <span>Challan no. (optional)</span>
            <input
              type="text"
              value={challanNumber}
              maxLength={60}
              onChange={(e) => setChallanNumber(e.target.value)}
            />
          </label>
          <label className="tds-field">
            <span>BSR code (optional)</span>
            <input
              type="text"
              inputMode="numeric"
              value={bsrCode}
              maxLength={7}
              onChange={(e) => setBsrCode(e.target.value)}
            />
          </label>
          <label className="tds-field">
            <span>Challan serial no. (optional)</span>
            <input
              type="text"
              inputMode="numeric"
              value={challanSerialNo}
              maxLength={5}
              onChange={(e) => setChallanSerialNo(e.target.value)}
            />
          </label>
          <button
            type="button"
            className="fin-export-btn tds-save"
            onClick={handleSave}
            disabled={create.isPending}
          >
            {create.isPending ? 'Saving…' : 'Save deposit'}
          </button>
        </div>
      )}

      {unremitted.length > 0 && (
        <div className="fin-table-wrap">
          <table className="fin-table">
            <thead>
              <tr>
                <th>Deduction month</th>
                <th className="text-right">Still to deposit</th>
                <th>Due by</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {unremitted.map((row) => (
                <tr key={row.monthKey}>
                  <td className="fw-600">{monthLabel(row.monthKey)}</td>
                  <td className="text-right">{formatCurrency(row.withheld)}</td>
                  <td className="color-muted">{row.dueDate}</td>
                  <td className={row.isOverdue ? 'color-red fw-600' : 'color-muted'}>
                    {row.isOverdue ? 'Overdue' : 'Upcoming'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {remittances.length > 0 && (
        <div className="fin-table-wrap">
          <table className="fin-table">
            <thead>
              <tr>
                <th>Deposited on</th>
                <th className="text-right">Amount</th>
                <th>Period covered</th>
                <th>Challan</th>
                <th>BSR / serial</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {[...remittances]
                .sort((a, b) => b.date.localeCompare(a.date))
                .map((entry) => (
                  <tr key={entry.id}>
                    <td>{entry.date}</td>
                    <td className="text-right color-green">{formatCurrency(entry.amount)}</td>
                    <td className="color-muted">
                      {entry.periodFrom} → {entry.periodTo}
                    </td>
                    <td className="color-muted">{entry.challanNumber || '—'}</td>
                    <td className="color-muted">
                      {entry.bsrCode || entry.challanSerialNo
                        ? `${entry.bsrCode || '—'} / ${entry.challanSerialNo || '—'}`
                        : '—'}
                    </td>
                    <td className="text-right">
                      <button
                        type="button"
                        className="fin-export-btn"
                        onClick={() => handleDelete(entry.id)}
                        disabled={remove.isPending}
                      >
                        Delete
                      </button>
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
