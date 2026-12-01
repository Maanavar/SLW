import { useEffect, useMemo, useState } from 'react';
import { type Job } from '@/types';
import { formatCurrency } from '@/lib/currencyUtils';
import { calculateVoucherAwareJobOutstanding, type JobOutstandingAmount } from '@/lib/customerBalanceUtils';
import { buildBalanceSettlementVouchers } from '@/lib/balanceSettlement';
import { getLocalDateString } from '@/lib/dateUtils';
import { type CustomerBalance } from './CustomerBalancesTable';
import { useDataStore } from '@/stores/dataStore';
import { useToast } from '@/hooks/useToast';

type SettlementMode = 'Cash' | 'UPI' | 'Bank' | 'Cheque';

interface CustomerBillsOverlayProps {
  customer: CustomerBalance;
  jobs: Job[];
  onClose: () => void;
}

export function CustomerBillsOverlay({ customer, jobs, onClose }: CustomerBillsOverlayProps) {
  const { payments, addPayment } = useDataStore();
  const toast = useToast();
  const today = getLocalDateString(new Date());
  const [settlingJobId, setSettlingJobId] = useState<number | null>(null);
  const [isSettlingAll, setIsSettlingAll] = useState(false);
  const [settlementMode, setSettlementMode] = useState<SettlementMode>('Cash');
  const [settlementDate, setSettlementDate] = useState(today);

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [onClose]);

  const unsettledRows = useMemo(
    () =>
      calculateVoucherAwareJobOutstanding(jobs, payments, customer.id).filter(
        (row) => row.dueAmount > 0.009
      ),
    [jobs, payments, customer.id]
  );

  const sorted = useMemo(
    () => [...unsettledRows].sort((a, b) => b.job.date.localeCompare(a.job.date)),
    [unsettledRows]
  );

  const totalDue = useMemo(
    () => sorted.reduce((sum, row) => sum + row.dueAmount, 0),
    [sorted]
  );

  const recordSettlement = async (rows: JobOutstandingAmount[]): Promise<number> => {
    const vouchers = buildBalanceSettlementVouchers(rows, {
      customer,
      date: settlementDate,
      paymentMode: settlementMode,
      existingVouchersOnDate: payments.filter(
        (payment) => payment.date === settlementDate && payment.customerId === customer.id
      ).length,
    });

    let settled = 0;
    for (const voucher of vouchers) {
      await addPayment(voucher);
      settled += voucher.amount;
    }

    return settled;
  };

  const settleJob = async (row: JobOutstandingAmount) => {
    const { job } = row;
    if (row.dueAmount <= 0.009 || settlingJobId !== null || isSettlingAll) return;

    setSettlingJobId(job.id);
    try {
      const settled = await recordSettlement([row]);
      toast.success('Settled', `Settled ${formatCurrency(settled)} via ${settlementMode} for ${job.workTypeName}`);
    } catch (error) {
      toast.error('Error', error instanceof Error ? error.message : 'Failed to settle this work');
    } finally {
      setSettlingJobId(null);
    }
  };

  const settleAll = async () => {
    if (sorted.length === 0 || isSettlingAll || settlingJobId !== null) return;
    const ok = window.confirm(
      `Settle all pending balance for ${customer.name}?\n\nTotal due: ${formatCurrency(totalDue)}`
    );
    if (!ok) return;

    setIsSettlingAll(true);
    try {
      const settled = await recordSettlement(sorted);
      toast.success('Settled', `${formatCurrency(settled)} settled via ${settlementMode} for ${customer.name}`);
    } catch (error) {
      toast.error('Error', error instanceof Error ? error.message : 'Failed to settle all balances');
    } finally {
      setIsSettlingAll(false);
    }
  };

  return (
    <div className="cbo-backdrop" onClick={onClose}>
      <div className="cbo-panel" onClick={(e) => e.stopPropagation()}>
        <div className="cbo-header">
          <div className="cbo-title">
            <span className="cbo-customer-name">{customer.name}</span>
            {customer.shortCode ? <span className="cbo-customer-code">{customer.shortCode}</span> : null}
          </div>
          <button type="button" className="cbo-close" onClick={onClose} aria-label="Close">✕</button>
        </div>
        {sorted.length > 0 ? (
          <div className="cbo-toolbar">
            <div className="cbo-toolbar-meta">
              {sorted.length} unpaid work{sorted.length !== 1 ? 's' : ''} · Due {formatCurrency(totalDue)}
            </div>
            <div className="cbo-toolbar-actions">
              <label className="cbo-mode-label">
                Mode
                <select
                  className="cbo-mode-select"
                  value={settlementMode}
                  onChange={(e) => setSettlementMode(e.target.value as SettlementMode)}
                  disabled={isSettlingAll || settlingJobId !== null}
                >
                  <option value="Cash">Cash</option>
                  <option value="UPI">UPI</option>
                  <option value="Bank">Bank</option>
                  <option value="Cheque">Cheque</option>
                </select>
              </label>
              <label className="cbo-mode-label">
                Received on
                <input
                  type="date"
                  className="cbo-mode-select"
                  value={settlementDate}
                  max={today}
                  onChange={(e) => setSettlementDate(e.target.value || today)}
                  disabled={isSettlingAll || settlingJobId !== null}
                />
              </label>
              <button
                type="button"
                className="cbo-settle-all-btn"
                onClick={() => void settleAll()}
                disabled={isSettlingAll || settlingJobId !== null}
              >
                {isSettlingAll ? 'Settling...' : 'Settle All Balance'}
              </button>
            </div>
          </div>
        ) : null}

        {sorted.length === 0 ? (
          <div className="cbo-empty">No bills for this period.</div>
        ) : (
          <>
            <div className="cbo-table-wrap">
              <table className="cbo-table">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Work Type</th>
                    <th className="numeric">Due Amount</th>
                    <th className="ta-c">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {sorted.map((row) => (
                    <tr key={row.job.id}>
                      <td className="cbo-date">{row.job.date}</td>
                      <td className="cbo-worktype">
                        {row.job.workTypeName}
                        {row.job.workName ? ` - ${row.job.workName}` : ''}
                      </td>
                      <td className="numeric cbo-amount">
                        {formatCurrency(row.dueAmount)}
                      </td>
                      <td className="ta-c">
                        <button
                          type="button"
                          className="cbo-settle-btn"
                          onClick={() => void settleJob(row)}
                          disabled={settlingJobId !== null || isSettlingAll}
                        >
                          {settlingJobId === row.job.id ? 'Settling...' : 'Settle'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <td colSpan={2}>{sorted.length} bill{sorted.length !== 1 ? 's' : ''}</td>
                    <td className="numeric">{formatCurrency(totalDue)}</td>
                    <td />
                  </tr>
                </tfoot>
              </table>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
