import { useRecentlyDeletedQuery, useRestoreDeleted, type DeletedItem } from '@/hooks/useRecentlyDeletedQuery';
import { useToast } from '@/hooks/useToast';
import { useDataStore } from '@/stores/dataStore';

const TYPE_LABEL: Record<DeletedItem['entityType'], string> = {
  JOB: 'Job',
  PAYMENT: 'Payment',
  EXPENSE: 'Expense',
};

function formatWhen(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString('en-IN');
}

export function RecentlyDeleted() {
  const toast = useToast();
  const refreshData = useDataStore((state) => state.refreshData);
  const { data: items = [], isLoading, isError } = useRecentlyDeletedQuery();
  const restore = useRestoreDeleted();

  const handleRestore = (item: DeletedItem) => {
    restore.mutate(item.logId, {
      onSuccess: () => {
        toast.success('Restored', `${TYPE_LABEL[item.entityType]} put back`);
        void refreshData();
      },
      // The server explains why (locked month, number taken, customer gone).
      onError: (error) =>
        toast.error('Could not restore', error instanceof Error ? error.message : 'Restore failed'),
    });
  };

  return (
    <section className="lgr-admin-panel">
      <h3>Recently deleted</h3>
      <p>
        Jobs, payments and expenses deleted in the last 30 days. Restoring puts the record back as it was, if its
        month is still open and nothing has taken its bill number meanwhile.
      </p>
      {isLoading && <p>Loading…</p>}
      {isError && <p>Could not load deleted records.</p>}
      {!isLoading && !isError && items.length === 0 && <p>Nothing has been deleted recently.</p>}
      {items.length > 0 && (
        <ul className="lgr-deleted-list">
          {items.map((item) => (
            <li key={item.logId} className="lgr-deleted-item">
              <span>
                <strong>{TYPE_LABEL[item.entityType]}</strong> {item.summary}
                <span className="lgr-deleted-meta">
                  Deleted {formatWhen(item.deletedAt)}
                  {item.deletedBy ? ` by ${item.deletedBy}` : ''}
                </span>
              </span>
              <button
                type="button"
                className="btn btn-primary"
                disabled={restore.isPending}
                onClick={() => handleRestore(item)}
              >
                Restore
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
