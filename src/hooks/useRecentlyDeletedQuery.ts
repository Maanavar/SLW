import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '@/lib/apiClient';

export const RECENTLY_DELETED_KEY = ['recentlyDeleted'] as const;

export interface DeletedItem {
  logId: number;
  entityType: 'JOB' | 'PAYMENT' | 'EXPENSE';
  entityId: number;
  deletedAt: string;
  deletedBy: string | null;
  summary: string;
}

export function useRecentlyDeletedQuery() {
  return useQuery({
    queryKey: RECENTLY_DELETED_KEY,
    queryFn: () => apiClient.getRecentlyDeleted(),
    staleTime: 30 * 1000,
  });
}

export function useRestoreDeleted() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (logId: number) => apiClient.restoreDeleted(logId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: RECENTLY_DELETED_KEY }),
  });
}
