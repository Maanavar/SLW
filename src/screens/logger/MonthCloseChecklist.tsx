import { useEffect, useMemo, useState } from 'react';
import { useTdsRemittancesQuery } from '@/hooks/useTdsRemittancesQuery';
import { getLocalDateString } from '@/lib/dateUtils';
import { buildMonthCloseChecklist, listOpenMonths } from '@/lib/monthCloseUtils';
import { useDataStore } from '@/stores/dataStore';

const HISTORY_START = '2000-01-01';

interface Props {
  /** `YYYY-MM` chosen in the lock control; empty means "not chosen yet". */
  monthKey: string;
  lockedMonthKeys: readonly string[];
  latestBackupAt: string | null;
  onPickMonth: (monthKey: string) => void;
}

const STATUS_MARK = { ok: '✔', warn: '⚠', info: '•' } as const;

export function MonthCloseChecklist({ monthKey, lockedMonthKeys, latestBackupAt, onPickMonth }: Props) {
  const { jobs, payments, ensureRangeLoaded } = useDataStore();
  const { data: remittances = [] } = useTdsRemittancesQuery();
  const [historyReady, setHistoryReady] = useState(false);
  const today = getLocalDateString();

  useEffect(() => {
    let cancelled = false;
    void ensureRangeLoaded({ from: HISTORY_START, to: today }).finally(() => {
      if (!cancelled) setHistoryReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, [ensureRangeLoaded, today]);

  const openMonths = useMemo(
    () => (historyReady ? listOpenMonths(jobs, payments, lockedMonthKeys, today) : []),
    [historyReady, jobs, payments, lockedMonthKeys, today]
  );

  const checklist = useMemo(
    () =>
      historyReady && monthKey
        ? buildMonthCloseChecklist({
            monthKey,
            jobs,
            payments,
            remittances,
            lockedMonthKeys,
            latestBackupAt,
            today,
            nowMs: Date.now(),
          })
        : null,
    [historyReady, monthKey, jobs, payments, remittances, lockedMonthKeys, latestBackupAt, today]
  );

  return (
    <div className="lgr-close">
      <h4>Month-end close</h4>
      {!historyReady ? (
        <p>Loading the full history…</p>
      ) : (
        <>
          <p>
            {openMonths.length === 0
              ? 'Every finished month is locked.'
              : `Finished but still open: ${openMonths.length} month(s). Pick one to review:`}
          </p>
          {openMonths.length > 0 && (
            <div className="lgr-close-months">
              {openMonths.map((month) => (
                <button
                  key={month}
                  type="button"
                  className={`lgr-close-chip${month === monthKey ? ' is-active' : ''}`}
                  onClick={() => onPickMonth(month)}
                >
                  {month}
                </button>
              ))}
            </div>
          )}
          {checklist && (
            <ul className="lgr-close-list">
              {checklist.items.map((item) => (
                <li key={item.id} className={`lgr-close-item is-${item.status}`}>
                  <span className="lgr-close-mark" aria-hidden="true">{STATUS_MARK[item.status]}</span>
                  <span>
                    <strong>{item.label}</strong>
                    <span className="lgr-close-detail">{item.detail}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
          {checklist && (
            <p className="lgr-close-verdict">
              {checklist.isLocked
                ? `${monthKey} is locked.`
                : checklist.ready
                  ? `${monthKey} is ready to lock.`
                  : `Resolve the ⚠ items before locking ${monthKey}.`}
            </p>
          )}
        </>
      )}
    </div>
  );
}
