import type { Dispatch, SetStateAction } from 'react';
import { formatCurrency } from '@/lib/currencyUtils';
import type { CommissionMetrics } from '@/lib/financeUtils';
import type { CommissionPayment, Job } from '@/types';
import { TdsLiabilityPanel } from '../TdsLiabilityPanel';
import { TdsRegisterPanel } from '../TdsRegisterPanel';
import { nextSortState, sortMark, type SortOrder, type WorkerSortKey } from '../financeHelpers';

interface WorkerRow {
  workerId: number;
  workerName: string;
  customerName: string;
  cards: number;
  totalDue: number;
  totalPaid: number;
  outstanding: number;
}

interface CommissionSendTabProps {
  commissionMetrics: CommissionMetrics;
  agentFlowMetrics: {
    agentCards: number;
    agentCommissionIncome: number;
    agentSettlementPending: number;
  };
  sortedWorkerRows: WorkerRow[];
  workerSort: { key: WorkerSortKey; order: SortOrder } | null;
  setWorkerSort: Dispatch<SetStateAction<{ key: WorkerSortKey; order: SortOrder } | null>>;
  commissionPayments: CommissionPayment[];
  /** Full job history — the TDS liability is a running position, not a period figure. */
  allJobs: Job[];
}

export function CommissionSendTab({
  commissionMetrics,
  agentFlowMetrics,
  sortedWorkerRows,
  workerSort,
  setWorkerSort,
  commissionPayments,
  allJobs,
}: CommissionSendTabProps) {
  return (
    <div className="fin-tab-content">
      <div className="fin-stats fin-stats-4">
        <div className="fin-stat">
          <span className="fin-stat-label">Worker Commission Due</span>
          <span className="fin-stat-value">{formatCurrency(commissionMetrics.commissionDue)}</span>
          <span className="fin-stat-sub">
            {commissionMetrics.commissionUnassigned > 0
              ? `Owed to workers · ${formatCurrency(commissionMetrics.commissionUnassigned)} not tagged to anyone`
              : 'Owed to workers'}
          </span>
        </div>
        <div className="fin-stat fin-stat--green">
          <span className="fin-stat-label">Worker Commission Paid</span>
          <span className="fin-stat-value">{formatCurrency(commissionMetrics.commissionPaid)}</span>
          <span className="fin-stat-sub">Already distributed</span>
        </div>
        <div
          className={`fin-stat${commissionMetrics.commissionOutstanding > 0 ? ' fin-stat--red' : ' fin-stat--green'}`}
        >
          <span className="fin-stat-label">Worker Outstanding</span>
          <span className="fin-stat-value">
            {formatCurrency(commissionMetrics.commissionOutstanding)}
          </span>
          <span className="fin-stat-sub">Still to pay workers</span>
        </div>
        <div
          className={`fin-stat${agentFlowMetrics.agentSettlementPending > 0 ? ' fin-stat--red' : ' fin-stat--green'}`}
        >
          <span className="fin-stat-label">Agent Settlement Pending</span>
          <span className="fin-stat-value">
            {formatCurrency(agentFlowMetrics.agentSettlementPending)}
          </span>
          <span className="fin-stat-sub">Need to transfer to agents</span>
        </div>
      </div>

      {sortedWorkerRows.length > 0 ? (
        <div className="fin-table-tile">
          <div className="fin-chart-title">Worker-wise Breakdown</div>
          <div className="fin-table-wrap">
            <table className="fin-table">
              <thead>
                <tr>
                  <th
                    className={`slw-sortable-th${workerSort?.key === 'worker' ? ' is-active' : ''}`}
                    role="button"
                    tabIndex={0}
                    onClick={() => setWorkerSort((prev) => nextSortState(prev, 'worker', 'asc'))}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setWorkerSort((prev) => nextSortState(prev, 'worker', 'asc'));
                      }
                    }}
                  >
                    Worker {sortMark(workerSort, 'worker')}
                  </th>
                  <th
                    className={`slw-sortable-th${workerSort?.key === 'customer' ? ' is-active' : ''}`}
                    role="button"
                    tabIndex={0}
                    onClick={() => setWorkerSort((prev) => nextSortState(prev, 'customer', 'asc'))}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setWorkerSort((prev) => nextSortState(prev, 'customer', 'asc'));
                      }
                    }}
                  >
                    Customer {sortMark(workerSort, 'customer')}
                  </th>
                  <th
                    className={`text-right slw-sortable-th${workerSort?.key === 'cards' ? ' is-active' : ''}`}
                    role="button"
                    tabIndex={0}
                    onClick={() => setWorkerSort((prev) => nextSortState(prev, 'cards', 'desc'))}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setWorkerSort((prev) => nextSortState(prev, 'cards', 'desc'));
                      }
                    }}
                  >
                    Jobs {sortMark(workerSort, 'cards')}
                  </th>
                  <th
                    className={`text-right slw-sortable-th${workerSort?.key === 'earned' ? ' is-active' : ''}`}
                    role="button"
                    tabIndex={0}
                    onClick={() => setWorkerSort((prev) => nextSortState(prev, 'earned', 'desc'))}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setWorkerSort((prev) => nextSortState(prev, 'earned', 'desc'));
                      }
                    }}
                  >
                    Earned {sortMark(workerSort, 'earned')}
                  </th>
                  <th
                    className={`text-right slw-sortable-th${workerSort?.key === 'paid' ? ' is-active' : ''}`}
                    role="button"
                    tabIndex={0}
                    onClick={() => setWorkerSort((prev) => nextSortState(prev, 'paid', 'desc'))}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setWorkerSort((prev) => nextSortState(prev, 'paid', 'desc'));
                      }
                    }}
                  >
                    Paid {sortMark(workerSort, 'paid')}
                  </th>
                  <th
                    className={`text-right slw-sortable-th${workerSort?.key === 'outstanding' ? ' is-active' : ''}`}
                    role="button"
                    tabIndex={0}
                    onClick={() =>
                      setWorkerSort((prev) => nextSortState(prev, 'outstanding', 'desc'))
                    }
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setWorkerSort((prev) => nextSortState(prev, 'outstanding', 'desc'));
                      }
                    }}
                  >
                    Outstanding {sortMark(workerSort, 'outstanding')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {sortedWorkerRows.map((w) => (
                  <tr key={w.workerId}>
                    <td className="fw-600">{w.workerName}</td>
                    <td>{w.customerName}</td>
                    <td className="text-right">{w.cards}</td>
                    <td className="text-right">{formatCurrency(w.totalDue)}</td>
                    <td className="text-right color-green">{formatCurrency(w.totalPaid)}</td>
                    <td
                      className={`text-right${w.outstanding > 0 ? ' color-red' : ' color-green'}`}
                    >
                      {formatCurrency(w.outstanding)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <p className="fin-empty">No commission workers configured</p>
      )}

      <TdsLiabilityPanel jobs={allJobs} />
      <TdsRegisterPanel jobs={allJobs} />

      {commissionPayments.length > 0 && (
        <div className="fin-table-tile">
          <div className="fin-chart-title">Payout History</div>
          <div className="fin-table-wrap">
            <table className="fin-table">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Worker</th>
                  <th className="text-right">Amount</th>
                  <th>Jobs</th>
                  <th>Notes</th>
                </tr>
              </thead>
              <tbody>
                {[...commissionPayments]
                  .sort((a, b) => b.date.localeCompare(a.date))
                  .map((p) => (
                    <tr key={p.id}>
                      <td>{p.date}</td>
                      <td className="fw-600">{p.workerName}</td>
                      <td className="text-right color-green">{formatCurrency(p.amount)}</td>
                      <td className="color-muted">{p.jobIds.length} job{p.jobIds.length !== 1 ? 's' : ''}</td>
                      <td className="color-muted">{p.notes ?? '—'}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
