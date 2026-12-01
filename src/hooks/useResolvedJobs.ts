import { useMemo } from 'react';
import type { Job } from '@/types';
import { useDataStore } from '@/stores/dataStore';
import { resolveJobPayments } from '@/lib/customerBalanceUtils';

/**
 * Jobs with paidAmount/paymentStatus reflecting the full payment ledger.
 *
 * Any screen that displays paid, pending or payment status must read jobs through
 * this hook. Reading `useDataStore().jobs` directly yields the raw column, which
 * holds card-level settlements only and makes voucher payments look unpaid.
 */
export function useResolvedJobs(): Job[] {
  const jobs = useDataStore((state) => state.jobs);
  const payments = useDataStore((state) => state.payments);

  return useMemo(() => resolveJobPayments(jobs, payments), [jobs, payments]);
}
